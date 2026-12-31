"use strict";
/*
 * 墨间 · 历史工具纯函数模块（history-tools）
 * 浏览器中挂到 window.MojianHistoryTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库。
 *
 * 提供：
 *   createUndoStack(options)  编辑器撤销/重做栈（typing 合并、limit 截断）
 *   diffSummary(before, after) 改动量摘要（供 UI 显示「+x / -y 字」）
 *   shouldAutoSnapshot(...)   自动快照策略（纯函数，调用方负责真正存快照）
 *   normalizeEditorPosition(pos, contentLength) 每章光标/滚动位置规范化
 *   normalizeSnapshots(raw)    历史快照列表清洗（坏条目丢弃、防渲染崩溃）
 *   mergeExternalState(local, external, opts) 多窗口保存合并（防整包覆盖丢稿）
 *
 * 计数口径（重要）：
 *   - diffSummary 按 Unicode 码点计数（Array.from 迭代），不是 UTF-16 单元：
 *     一个 emoji（如 😀，UTF-16 占 2 单元）计 1；中文每字计 1。
 *     注意：组合型 emoji（ZWJ 序列 👨‍👩‍👧、国旗、肤色修饰、组合音标）
 *     由多个码点组成，会计为多个——这是码点口径，不是字素簇（grapheme）口径。
 *   - 状态里的 selectionStart / selectionEnd 是 DOM textarea 的选区下标，
 *     即 UTF-16 单元偏移，原样保存（仅做取整与钳制），与上面的码点口径不同，
 *     这样恢复时可直接赋给 textarea.selectionStart / selectionEnd。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianHistoryTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }

  // 有限数值才采纳，否则用 fallback。
  function numOr(v, fallback) {
    const n = typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : fallback;
  }

  const DEFAULT_LIMIT = 100;
  const DEFAULT_MERGE_WINDOW_MS = 800;
  const DEFAULT_SNAPSHOT = Object.freeze({
    minIntervalMs: 10 * 60 * 1000, // 距上次快照 >= 10 分钟
    minWordDelta: 200,             // 且字数变化 >= 200
    largeWordDelta: 1000,          // 或字数变化 >= 1000（不看时间）
  });

  /* ================================================================
   * 1. 撤销 / 重做栈
   * ================================================================
   * 模型：栈里存的是「编辑后的状态」序列，内部指针指向当前状态。
   * 调用方应在打开章节时先 push 一次初始状态，之后每次编辑 push 新状态：
   *
   *   const stack = createUndoStack();
   *   stack.push({ value: chapterText, selectionStart: 0, selectionEnd: 0 }, { type: "init" });
   *   textarea.addEventListener("input", () => {
   *     stack.push(
   *       { value: textarea.value, selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd },
   *       { type: isPaste ? "paste" : "typing" }
   *     );
   *   });
   *   const prev = stack.undo(); // 返回要恢复的状态（副本）或 null
   *
   * 合并规则：仅 type === "typing" 的连续 push 会合并——距上一次 push
   * 不超过 mergeWindowMs（滑动窗口，每次合并都刷新计时）时，不新增一步，
   * 而是把当前状态替换为最新状态；合并前那一步仍在栈里，所以一次 undo
   * 直接回到这一串打字之前的状态。paste / replace / format / init 等
   * 其它 type 永不合并，且会打断后续 typing 的合并（下一次 typing 另起一步）。
   * undo / redo / clear 之后同样打断合并。meta.merge === false 可强制另起
   * 一步；meta.breakAfter === true 表示这一步到此为止（刚敲完句号/回车
   * 分段），本次 push 照常合并或入栈，下一次 typing 另起一步。
   *
   * options:
   *   limit          最多保留的状态数（含当前状态），默认 100，最小 1；
   *                  超出时丢弃最旧的状态。limit = 1 即实际禁用撤销。
   *   mergeWindowMs  typing 合并窗口，默认 800；设为 0 表示不合并。
   *   maxMergeDurationMs 可选：一串 typing 合并的总时长上限，默认不限（0）。
   *                  设为如 5000 可避免「一口气打十分钟、一次撤销全没」。
   *   now            时钟函数，默认 Date.now；测试时注入假时钟。
   *
   * 返回对象：
   *   push(state, meta) -> { pushed, merged, depth }
   *        pushed=false 表示与当前状态完全相同（value 与选区都一样），已忽略，
   *        此时 redo 分支保持不变；merged=true 表示并入了上一步。
   *        新 push（非忽略）会清空 redo 分支。
   *   undo() / redo()   -> 状态副本，或 null（已到头，指针不变）
   *   canUndo / canRedo 布尔属性（不是方法）
   *   current           当前状态副本或 null（属性，每次取都是新副本）
   *   clear(seedState?) 清空；给了 seedState 则以它作为新的初始状态
   *                     （切换章节时用，避免跨章撤销）
   *   getState()        调试信息 { depth, index, undoDepth, redoDepth,
   *                     canUndo, canRedo, limit, mergeWindowMs,
   *                     lastType, lastPushTime, current }；
   *                     其中 current 是副本，改它不影响栈内状态。
   *
   * 状态只保留 value / selectionStart / selectionEnd 三个字段，其它字段忽略；
   * push 进去的对象与 undo/redo/current 返回的对象都是副本，互不影响。
   * selection 缺省时取文末（value.length）；只给 start 时 end = start；
   * 下标会被取整并钳制到 [0, value.length]，end < start 时自动交换。
   */
  function normalizeState(state) {
    const value = toStr(state && state.value);
    const len = value.length; // UTF-16 长度，与 textarea 选区下标同口径
    function clampSel(v, fallback) {
      const n = numOr(v, NaN);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(len, Math.max(0, Math.floor(n)));
    }
    let start = clampSel(state && state.selectionStart, len);
    let end = clampSel(state && state.selectionEnd, start);
    if (end < start) { const t = start; start = end; end = t; }
    return { value, selectionStart: start, selectionEnd: end };
  }

  function sameState(a, b) {
    return a.value === b.value &&
      a.selectionStart === b.selectionStart &&
      a.selectionEnd === b.selectionEnd;
  }

  function cloneState(s) {
    return s == null ? null : {
      value: s.value,
      selectionStart: s.selectionStart,
      selectionEnd: s.selectionEnd,
    };
  }

  function createUndoStack(options) {
    const opts = options || {};
    const limit = Math.max(1, Math.floor(numOr(opts.limit, DEFAULT_LIMIT)));
    const mergeWindowMs = Math.max(0, numOr(opts.mergeWindowMs, DEFAULT_MERGE_WINDOW_MS));
    const maxMergeDurationMs = Math.max(0, numOr(opts.maxMergeDurationMs, 0));
    const nowFn = typeof opts.now === "function" ? opts.now : Date.now;

    let entries = [];      // 状态序列（内部对象，永不直接外泄）
    let index = -1;        // 当前状态在 entries 中的位置；-1 表示空栈
    let lastType = null;   // 上一次有效 push 的 type；undo/redo/clear 后为 null
    let lastPushTime = null;
    let mergeGroupStart = null; // 当前 typing 合并串第一步的 push 时刻

    function push(state, meta) {
      const next = normalizeState(state);
      const type = meta && typeof meta.type === "string" && meta.type ? meta.type : "edit";
      const t = numOr(nowFn(), Date.now());

      // 与当前状态完全相同：忽略，不动 redo 分支，也不刷新合并计时。
      if (index >= 0 && sameState(entries[index], next)) {
        return { pushed: false, merged: false, depth: entries.length };
      }

      const canMerge =
        type === "typing" &&
        lastType === "typing" &&
        mergeWindowMs > 0 &&
        !(meta && meta.merge === false) &&
        index >= 0 &&
        index === entries.length - 1 && // 有 redo 分支时不合并（undo 已打断，此为双保险）
        lastPushTime != null &&
        t - lastPushTime >= 0 &&
        t - lastPushTime <= mergeWindowMs &&
        (maxMergeDurationMs === 0 ||
          mergeGroupStart == null ||
          t - mergeGroupStart <= maxMergeDurationMs);

      if (canMerge) {
        // 并入上一步：只更新当前状态，合并前状态仍是 undo 的落点。
        entries[index] = next;
        lastPushTime = t;
        // meta.breakAfter：这一步到此为止（如刚敲完句号/回车分段），
        // 下一次 typing 另起一步，撤销粒度落在句/段边界而不是只靠停顿。
        if (meta && meta.breakAfter) { lastType = null; mergeGroupStart = null; }
        return { pushed: true, merged: true, depth: entries.length };
      }

      // 新的一步：先截断 redo 分支，再入栈，最后按 limit 丢最旧。
      entries.length = index + 1;
      entries.push(next);
      index = entries.length - 1;
      while (entries.length > limit) {
        entries.shift();
        index -= 1;
      }
      lastType = type;
      lastPushTime = t;
      mergeGroupStart = type === "typing" ? t : null;
      if (meta && meta.breakAfter) { lastType = null; mergeGroupStart = null; }
      return { pushed: true, merged: false, depth: entries.length };
    }

    function undo() {
      if (index <= 0) return null;
      index -= 1;
      lastType = null; // 撤销后重新打字另起一步，不与撤销前的串合并
      mergeGroupStart = null;
      return cloneState(entries[index]);
    }

    function redo() {
      if (index < 0 || index >= entries.length - 1) return null;
      index += 1;
      lastType = null;
      mergeGroupStart = null;
      return cloneState(entries[index]);
    }

    function clear(seedState) {
      entries = [];
      index = -1;
      lastType = null;
      lastPushTime = null;
      mergeGroupStart = null;
      if (seedState != null) push(seedState, { type: "init" });
    }

    function getState() {
      return {
        depth: entries.length,
        index,
        undoDepth: Math.max(0, index),
        redoDepth: Math.max(0, entries.length - 1 - index),
        canUndo: index > 0,
        canRedo: index >= 0 && index < entries.length - 1,
        limit,
        mergeWindowMs,
        lastType,
        lastPushTime,
        current: index >= 0 ? cloneState(entries[index]) : null,
      };
    }

    return {
      push,
      undo,
      redo,
      clear,
      getState,
      get canUndo() { return index > 0; },
      get canRedo() { return index >= 0 && index < entries.length - 1; },
      get current() { return index >= 0 ? cloneState(entries[index]) : null; },
    };
  }

  /* ================================================================
   * 2. 改动量摘要
   * ================================================================
   * 用「公共前缀 + 公共后缀」夹出中间变化段，适合 UI 显示 +x / -y 字，
   * 不是完整的 LCS/Myers diff：中间段内部的挪动、重排会被算成删+增。
   * 四个数字均为码点计数（口径见文件头）。null / undefined 按空串处理。
   *
   *   diffSummary("你好世界", "你好呀世界")
   *   // { addedChars: 1, removedChars: 0, commonPrefix: 2, commonSuffix: 2 }
   */
  function diffSummary(before, after) {
    const a = Array.from(toStr(before)); // 按码点切分，代理对不拆开
    const b = Array.from(toStr(after));
    const minLen = Math.min(a.length, b.length);

    let prefix = 0;
    while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;

    let suffix = 0;
    // 后缀不能与前缀重叠，否则 "aaa" -> "aa" 之类会重复计数。
    while (
      suffix < minLen - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix += 1;

    return {
      addedChars: b.length - prefix - suffix,
      removedChars: a.length - prefix - suffix,
      commonPrefix: prefix,
      commonSuffix: suffix,
    };
  }

  /* ================================================================
   * 3. 自动快照策略
   * ================================================================
   * shouldAutoSnapshot(lastSnapshotTime, lastSnapshotWords, now, nowWords, options)
   *   lastSnapshotTime  上次快照时刻（毫秒时间戳或 Date）；null 表示从未快照
   *   lastSnapshotWords 上次快照时的字数
   *   now               当前时刻（毫秒时间戳或 Date；由调用方传入，便于测试）
   *   nowWords          当前字数
   *   options           { minIntervalMs = 600000, minWordDelta = 200,
   *                       largeWordDelta = 1000 }
   *
   * 规则（字数变化取绝对值，删掉很多字同样值得快照）：
   *   - 字数变化 >= largeWordDelta            -> 快照（不等时间）
   *   - 距上次 >= minIntervalMs 且变化 >= minWordDelta -> 快照
   *   - 从未快照且已有内容                     -> 快照（先留个底）
   *   - 其余                                   -> 不快照
   *
   * 返回 { should, reason, message, elapsedMs, wordDelta }：
   *   reason 是稳定代码（large-change / interval-and-change / no-snapshot /
   *   too-soon / insufficient-change / waiting / empty），message 是可直接
   *   显示的中文说明，elapsedMs / wordDelta 供 UI 或调试展示。
   * 时钟回拨（now 早于上次快照）时 elapsedMs 按 0 计，不会误触发。
   */
  function toTimeMs(v) {
    if (v instanceof Date) return v.getTime();
    return numOr(v, NaN);
  }

  function shouldAutoSnapshot(lastSnapshotTime, lastSnapshotWords, now, nowWords, options) {
    const opts = options || {};
    const minIntervalMs = Math.max(0, numOr(opts.minIntervalMs, DEFAULT_SNAPSHOT.minIntervalMs));
    const minWordDelta = Math.max(0, numOr(opts.minWordDelta, DEFAULT_SNAPSHOT.minWordDelta));
    const largeWordDelta = Math.max(0, numOr(opts.largeWordDelta, DEFAULT_SNAPSHOT.largeWordDelta));

    const nowMs = toTimeMs(now);
    const currentWords = Math.max(0, numOr(nowWords, 0));
    const lastMs = lastSnapshotTime == null ? NaN : toTimeMs(lastSnapshotTime);
    const hasSnapshot = Number.isFinite(lastMs) && lastMs > 0;

    if (!hasSnapshot) {
      if (currentWords > 0) {
        return {
          should: true, reason: "no-snapshot",
          message: "尚无快照，先保存一份",
          elapsedMs: null, wordDelta: currentWords,
        };
      }
      return {
        should: false, reason: "empty",
        message: "内容为空，无需快照",
        elapsedMs: null, wordDelta: 0,
      };
    }

    const elapsedMs = Number.isFinite(nowMs) ? Math.max(0, nowMs - lastMs) : 0;
    const wordDelta = Math.abs(currentWords - Math.max(0, numOr(lastSnapshotWords, 0)));

    if (wordDelta >= largeWordDelta) {
      return {
        should: true, reason: "large-change",
        message: "字数变化已达 " + wordDelta + " 字，立即快照",
        elapsedMs, wordDelta,
      };
    }
    if (elapsedMs >= minIntervalMs && wordDelta >= minWordDelta) {
      return {
        should: true, reason: "interval-and-change",
        message: "距上次快照已久且字数变化 " + wordDelta + " 字，快照",
        elapsedMs, wordDelta,
      };
    }
    if (wordDelta >= minWordDelta) {
      return {
        should: false, reason: "too-soon",
        message: "字数变化够了，但距上次快照还不到间隔",
        elapsedMs, wordDelta,
      };
    }
    if (elapsedMs >= minIntervalMs) {
      return {
        should: false, reason: "insufficient-change",
        message: "距上次快照已久，但字数变化还不够",
        elapsedMs, wordDelta,
      };
    }
    return {
      should: false, reason: "waiting",
      message: "时间和字数变化都还没到快照条件",
      elapsedMs, wordDelta,
    };
  }

  /* ================================================================
   * 4. 每章编辑位置（光标 / 滚动）规范化
   * ================================================================
   * 章节对象上的兼容新增字段 cursorPos（UTF-16 偏移，与 textarea
   * selectionStart 同口径）与 scrollTop（像素）。旧数据/同步/导入可能
   * 缺失或畸形：两者都无合法记录时返回 null（调用方保持章首旧行为）；
   * 有记录则钳制——光标不超过当前正文长度（正文被同步改短时落文末），
   * 滚动不为负。cursorPos=0 是合法记录（用户停在章首），与缺失不同。
   */
  function normalizeEditorPosition(pos, contentLength) {
    if (!pos || typeof pos !== "object") return null;
    const len = Math.max(0, Math.floor(numOr(contentLength, 0)));
    const rawCursor = typeof pos.cursorPos === "number" ? pos.cursorPos : NaN;
    const rawScroll = typeof pos.scrollTop === "number" ? pos.scrollTop : NaN;
    const hasCursor = Number.isFinite(rawCursor) && rawCursor >= 0;
    const hasScroll = Number.isFinite(rawScroll) && rawScroll >= 0;
    if (!hasCursor && !hasScroll) return null;
    return {
      cursor: hasCursor ? Math.min(Math.floor(rawCursor), len) : 0,
      scroll: hasScroll ? rawScroll : 0,
    };
  }

  /* ================================================================
   * 5. 多窗口保存合并
   * ================================================================
   * 整包 state 存一个 localStorage key：两个窗口/标签页（或 PWA+浏览器）
   * 同开时，后保存的旧窗口会把先保存窗口的新章整包覆盖。调用方在保存前
   * 发现盘上已被别的窗口改过、且本窗口有未落盘修改时，用这里合并而不是
   * 覆盖：作品/章节/设定卡/收件箱按 id 并集；同章取 updatedAt 新者，
   * 但正在编辑的章（opts.activeChapterId）以本窗口为准（未落盘打字不能
   * 被另一窗口的旧时间戳判定吃掉）；今日字数逐日取大不回退；本窗口的
   * 视图（active*）、设置与 AI 配置不被另一窗口带走。代价：另一窗口的
   * 删除在合并路径下不传播（被删章可能复活）——复活可再删，丢稿找不回，
   * 取舍偏向不丢稿；本窗口无未落盘修改时调用方应直接采纳外部状态，
   * 删除照常生效。畸形外部数据一律按空处理，绝不清空本窗口稿件。
   */
  function mergeExternalState(local, external, opts) {
    const isObj = v => v && typeof v === "object" && !Array.isArray(v);
    const loc = isObj(local) ? local : {};
    const ext = isObj(external) ? external : {};
    const activeChapterId = opts && typeof opts.activeChapterId === "string" ? opts.activeChapterId : null;
    const ts = v => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    const byId = arr => {
      const map = new Map();
      (Array.isArray(arr) ? arr : []).forEach(item => {
        if (isObj(item) && typeof item.id === "string" && item.id && !map.has(item.id)) map.set(item.id, item);
      });
      return map;
    };
    // 按 id 并集：本窗口顺序在前，外部独有项按外部顺序追加；同 id 由 pick 定胜负
    function unionById(localArr, extArr, pick) {
      const extMap = byId(extArr);
      const seen = new Set();
      const out = [];
      (Array.isArray(localArr) ? localArr : []).forEach(item => {
        if (!isObj(item)) return;
        if (typeof item.id === "string" && item.id) {
          if (seen.has(item.id)) return;
          seen.add(item.id);
          const other = extMap.get(item.id);
          out.push(other ? pick(item, other) : item);
        } else out.push(item);
      });
      (Array.isArray(extArr) ? extArr : []).forEach(item => {
        if (isObj(item) && typeof item.id === "string" && item.id && !seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
        }
      });
      return out;
    }
    const pickNewer = (a, b) => (ts(b.updatedAt) > ts(a.updatedAt) ? b : a);
    function mergeNovel(a, b) {
      const newer = pickNewer(a, b);
      const chapters = unionById(a.chapters, b.chapters, (ca, cb) =>
        ca.id === activeChapterId ? ca : pickNewer(ca, cb));
      const notes = unionById(a.notes, b.notes, pickNewer);
      return { ...newer, chapters, notes, updatedAt: Math.max(ts(a.updatedAt), ts(b.updatedAt)) };
    }
    const daily = {};
    [ext.daily, loc.daily].forEach(d => {
      if (!isObj(d)) return;
      Object.entries(d).forEach(([k, v]) => {
        if (typeof v === "number" && Number.isFinite(v)) daily[k] = Math.max(daily[k] || 0, v);
      });
    });
    const conversations = { ...(isObj(ext.conversations) ? ext.conversations : {}),
      ...(isObj(loc.conversations) ? loc.conversations : {}) };
    const achievements = [...new Set([...(Array.isArray(ext.unlockedAchievements) ? ext.unlockedAchievements : []),
      ...(Array.isArray(loc.unlockedAchievements) ? loc.unlockedAchievements : [])]
      .filter(id => typeof id === "string" && id))];
    return {
      ...ext, ...loc,
      novels: unionById(loc.novels, ext.novels, mergeNovel),
      daily,
      inbox: unionById(loc.inbox, ext.inbox, a => a),
      conversations,
      unlockedAchievements: achievements,
    };
  }

  /* ================================================================
   * 历史快照清洗
   * ================================================================
   * 同步包 / JSON 备份 / 旧数据里 snapshots 条目可能畸形（null、字符串、
   * 缺 content）：渲染列表时 s.content.slice 直接抛错，整本书打不开；
   * 恢复缺 content 的快照还会把 undefined 写进正文。这里只留「对象且
   * content 为字符串」的快照（正文为空字符串是合法快照，保留）；
   * id 缺失/重复时补唯一 id（恢复/删除按 id 找，不串）；title/time/
   * label 类型兜底；未知字段不带入（防脏数据随快照长期驻留）。
   * 顺序与正文逐字保留，不改入参。 */
  function normalizeSnapshots(raw) {
    if (!Array.isArray(raw)) return [];
    const used = new Set();
    const out = [];
    raw.forEach((snap, index) => {
      if (!snap || typeof snap !== "object" || Array.isArray(snap)) return;
      if (typeof snap.content !== "string") return;
      let id = (typeof snap.id === "string" && snap.id) ? snap.id
        : (typeof snap.id === "number" && Number.isFinite(snap.id)) ? String(snap.id)
        : "restored-snapshot-" + (index + 1);
      if (used.has(id)) {
        let n = 2;
        while (used.has(id + "-" + n)) n++;
        id = id + "-" + n;
      }
      used.add(id);
      const clean = {
        id,
        time: (typeof snap.time === "number" && Number.isFinite(snap.time) && snap.time > 0) ? snap.time : 0,
        title: typeof snap.title === "string" ? snap.title : "",
        content: snap.content,
      };
      if (typeof snap.label === "string" && snap.label) clean.label = snap.label;
      out.push(clean);
    });
    return out;
  }

  return {
    createUndoStack,
    diffSummary,
    shouldAutoSnapshot,
    normalizeEditorPosition,
    normalizeSnapshots,
    mergeExternalState,
    DEFAULTS: Object.freeze({
      limit: DEFAULT_LIMIT,
      mergeWindowMs: DEFAULT_MERGE_WINDOW_MS,
      snapshot: DEFAULT_SNAPSHOT,
    }),
  };
});
