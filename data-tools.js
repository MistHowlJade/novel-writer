"use strict";
/*
 * 墨间 · 数据安全层纯函数模块（data-tools）
 * 浏览器中挂到 window.MojianDataTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage，不读写任何存储；所有函数都不修改入参。
 *
 * 背景：纯静态 PWA，稿件存 localStorage（key: mojian-novel-writer-v1），
 * state 形如 { novels, daily, settings, ai, conversations, ... }。
 * 本模块只做「校验 / 估算 / 瘦身 / 迁移 / 报告」的纯计算，真正落盘由调用方负责。
 *
 * API：
 *   validateState(state, options?)   结构校验 + 修复建议
 *       options: { idFactory?: (kind) => string, now?: number }
 *       -> { ok, issues: [{ level, path, message }], repairedState, errorCount, warningCount }
 *       level: "error" | "warn" | "info"；ok 表示原数据无 error 级问题（warn 可自动修复）。
 *       绝不丢正文：无法识别的作品/章节/设定卡会被包装保留并打上 _unrecognized 标记，
 *       未知字段一律原样保留；只有 daily 的非法键/非法值会被清理（不含正文）。
 *       重复或缺失 id 会重生成：优先用注入的 idFactory（便于测试与确定性），
 *       未注入时用与 app.js uid() 同风格的随机 id。引用（lastChapterId 等）
 *       指向重复 id 时保留指向第一个出现者，不擅自改指。
 *   estimateStorageSize(state, options?)  存储占用估算
 *       options: { quotaBytes?: number（默认 5MB）, storageKey?: string }
 *       -> { bytes, quotaBytes, quotaRatio, quotaPercent, level, warning, message,
 *            novels: [{ id, title, bytes, percentOfTotal, percentOfQuota,
 *                       chapterCount, snapshotCount, snapshotBytes }],
 *            snapshotBytes, snapshotCount, snapshotRatio, breakdown, ... }
 *       bytes 为 JSON.stringify(state) 的 UTF-8 字节数（估算口径，见下方注释）；
 *       level: "ok" | "warn"（>=75%）| "critical"（>=90%）| "over"（>=100%），
 *       warning 为超限/接近超限时的中文提示文案，未达阈值时为 null。
 *   pruneSnapshots(state, options?)  快照瘦身（纯函数）
 *       options: { maxPerChapter = 30, maxAgeDays?, now?, keepLatest = true,
 *                  dedupeIdentical = false }
 *       -> { state（新 state）, removedCount, keptCount, freedBytes,
 *            beforeBytes, afterBytes, details }
 *       每章保留最新 maxPerChapter 份；maxAgeDays 给定时再删掉过旧快照；
 *       keepLatest 时每章至少保留最新 1 份（即使它已超龄或 maxPerChapter=0）。
 *   migrateState(state, fromVersion?, options?)  版本迁移框架
 *       -> { state, fromVersion, toVersion, applied: string[], warnings: string[] }
 *       当前版本 CURRENT_VERSION = 2；含 v1 -> v2 示例迁移（补 conversations /
 *       unlockedAchievements / challenge 等默认值、章节 outline/summary 默认空）。
 *       幂等：对已迁移结果再次迁移，state 深相等、applied 为空。
 *       fromVersion 缺省时取 state.version / state.schemaVersion，再缺省按 1 处理；
 *       高于当前版本时不降级、原样返回并在 warnings 中说明。
 *   integrityReport(state)  数据完整性报告
 *       -> { ok, counts, emptyChapters, orphanReferences, duplicateIds, issues, novels }
 *       ok 表示无 error 级问题（空章等 warn 不影响 ok）。
 *
 * 字节数口径：localStorage 配额各浏览器不一（常见约 5MB，且按 UTF-16 码元计），
 * 这里以「JSON 的 UTF-8 字节数 / 5MB」做保守估算（中文 UTF-8 每字 3 字节，
 * 比 UTF-16 的 2 字节更保守），另附 utf16Bytes 供参考。估算只用于预警，不保证精确。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianDataTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const STORAGE_KEY = "mojian-novel-writer-v1";
  const QUOTA_BYTES = 5 * 1024 * 1024; // 5MB 参考配额
  const CURRENT_VERSION = 2;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const DEFAULT_SETTINGS = Object.freeze({
    theme: "paper", fontSize: 19, lineHeight: 1.9, indent: false,
    sensitiveWords: "", lastBackupAt: null, reminderEnabled: false,
    reminderTime: "21:00", lastRemindedKey: "", swipeChapter: true,
    deviceName: "", webdavUrl: "", webdavUsername: "",
  });
  const DEFAULT_AI = Object.freeze({
    baseUrl: "https://api.openai.com/v1", model: "", apiKey: "",
  });

  /* ---------------- 基础工具 ---------------- */

  function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  // 深拷贝（处理循环引用：以占位字符串代替，避免栈溢出；正常 JSON 数据不会触发）。
  function deepClone(value, seen) {
    if (value == null || typeof value !== "object") return value;
    seen = seen || new WeakMap();
    if (seen.has(value)) return "[循环引用]";
    if (value instanceof Date) return new Date(value.getTime());
    const out = Array.isArray(value) ? [] : {};
    seen.set(value, out);
    for (const key of Object.keys(value)) out[key] = deepClone(value[key], seen);
    return out;
  }

  function safeStringify(value) {
    const seen = new WeakSet();
    try {
      const s = JSON.stringify(value, function (k, v) {
        if (v && typeof v === "object") {
          if (seen.has(v)) return "[循环引用]";
          seen.add(v);
        }
        return v;
      });
      return s == null ? "" : s;
    } catch {
      return "";
    }
  }

  // UTF-8 字节数。优先 TextEncoder，缺失时手动计算（代理对按 4 字节）。
  function utf8ByteLength(str) {
    const s = String(str == null ? "" : str);
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s).length;
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function jsonBytes(value) {
    return utf8ByteLength(safeStringify(value));
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return "未知";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function isValidDateKey(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    const d = new Date(key + "T00:00:00Z");
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === key;
  }

  function wordCount(text) {
    return String(text == null ? "" : text).replace(/\s/g, "").length;
  }

  let fallbackCounter = 0;
  function defaultIdFactory() {
    fallbackCounter++;
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 9) + fallbackCounter.toString(36);
  }

  // 生成一个不与 used 冲突的 id。注入的 factory 若返回空/重复值，追加后缀兜底，
  // 保证修复结果里的 id 一定唯一（factory 本身仍会被优先采纳）。
  function freshId(idFactory, kind, used) {
    let candidate = "";
    try { candidate = idFactory ? idFactory(kind) : defaultIdFactory(); } catch { candidate = ""; }
    candidate = candidate == null ? "" : String(candidate);
    if (!candidate) candidate = defaultIdFactory();
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
    let i = 2;
    while (used.has(candidate + "-" + i)) i++;
    const unique = candidate + "-" + i;
    used.add(unique);
    return unique;
  }

  function defaultState() {
    return {
      novels: [], activeNovelId: null, activeChapterId: null, daily: {},
      sprintSessions: [], conversations: {}, unlockedAchievements: [],
      challenge: null, settings: { ...DEFAULT_SETTINGS }, ai: { ...DEFAULT_AI },
    };
  }

  // 把任意值转成「正文字符串」而不丢信息：字符串原样，数字/布尔转文本，
  // 对象/数组 JSON 化（保留全部内容，只是换了载体）。
  function toBodyText(value) {
    if (typeof value === "string") return value;
    if (value == null) return "";
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return safeStringify(value);
  }

  /* ================================================================
   * 1. validateState：结构校验与修复
   * ================================================================ */
  function validateState(state, options) {
    const opts = typeof options === "function" ? { idFactory: options } : (options || {});
    const idFactory = typeof opts.idFactory === "function" ? opts.idFactory : null;
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const issues = [];
    const issue = (level, path, message) => issues.push({ level, path, message });

    // ---- 顶层 ----
    let repaired;
    if (isPlainObject(state)) {
      repaired = deepClone(state);
    } else if (Array.isArray(state)) {
      issue("error", "$", "state 是数组而非对象，已按作品列表（novels）保留全部条目");
      repaired = { ...defaultState(), novels: deepClone(state) };
    } else if (typeof state === "string" && state.trim()) {
      issue("error", "$", "state 是字符串而非对象，已把全文保留为一部待整理作品的正文");
      repaired = defaultState();
      repaired.novels = [{ _unrecognized: true, _originalType: "string", chapters: [{ content: state }] }];
    } else {
      issue("error", "$", "state 不是对象（" + (state == null ? "为空" : typeof state) + "），已回退为默认空状态");
      repaired = defaultState();
    }

    const usedNovelIds = new Set();
    const usedChapterIds = new Set(); // 章节 id 全局唯一（activeChapterId 是全局引用）
    const usedNoteIds = new Set();
    const usedSnapshotIds = new Set();
    const usedAllIds = new Set(); // 新生成的 id 避开所有已用 id（跨类型也唯一）

    // 通用 id 修复：缺失/类型错误/重复 -> 重生成；数字 id 转字符串保留原值。
    function repairId(obj, path, kind, used) {
      const raw = obj.id;
      if (typeof raw === "number" && Number.isFinite(raw)) {
        obj.id = String(raw);
        issue("warn", path + ".id", kind + " id 是数字，已转为字符串 \"" + obj.id + "\"");
      }
      if (typeof obj.id !== "string" || !obj.id) {
        obj.id = freshId(idFactory, kind, usedAllIds); used.add(obj.id);
        issue("warn", path + ".id", kind + " 缺失或非法 id，已重生成为 \"" + obj.id + "\"");
        return;
      }
      if (used.has(obj.id)) {
        const old = obj.id;
        obj.id = freshId(idFactory, kind, usedAllIds); used.add(obj.id);
        issue("error", path + ".id", kind + " id \"" + old + "\" 重复，已重生成为 \"" + obj.id + "\"（指向旧 id 的引用保留指向第一个出现者）");
        return;
      }
      used.add(obj.id);
      usedAllIds.add(obj.id);
    }

    function repairStringField(obj, field, path, fallback, label) {
      if (obj[field] === undefined) {
        obj[field] = fallback;
        issue("warn", path + "." + field, label + "缺失，已补默认值");
      } else if (typeof obj[field] !== "string") {
        const kept = toBodyText(obj[field]);
        obj[field] = kept;
        issue("error", path + "." + field, label + "类型错误（" + typeof obj[field] + "），已转为文本保留原内容");
      }
    }

    function repairNumberField(obj, field, path, fallback, label, min) {
      const v = obj[field];
      if (v === undefined) {
        obj[field] = fallback;
        issue("warn", path + "." + field, label + "缺失，已补默认值 " + fallback);
      } else if (typeof v !== "number" || !Number.isFinite(v)) {
        const n = Number(v);
        obj[field] = Number.isFinite(n) ? n : fallback;
        issue("error", path + "." + field, label + "不是有效数字，已修复为 " + obj[field]);
      }
      if (min != null && obj[field] < min) {
        issue("warn", path + "." + field, label + "小于下限 " + min + "，已钳制");
        obj[field] = min;
      }
    }

    function repairSnapshot(raw, path) {
      let snap = raw;
      if (!isPlainObject(snap)) {
        issue("error", path, "快照不是对象，已把原内容保留为快照正文并标注 _unrecognized");
        snap = { _unrecognized: true, content: toBodyText(raw), time: 0, title: "" };
      }
      repairId(snap, path, "快照", usedSnapshotIds);
      repairStringField(snap, "title", path, "", "快照标题");
      repairStringField(snap, "content", path, "", "快照正文");
      repairNumberField(snap, "time", path, 0, "快照时间", 0);
      return snap;
    }

    function repairChapter(raw, path, index) {
      let chapter = raw;
      if (typeof raw === "string" || typeof raw === "number") {
        issue("error", path, "章节不是对象，已把原内容保留为章节正文并标注 _unrecognized");
        chapter = { _unrecognized: true, content: String(raw) };
      } else if (!isPlainObject(raw)) {
        issue("error", path, "章节无法识别（" + (raw == null ? "为空" : typeof raw) + "），已保留为带标注的空章，原内容写入正文");
        chapter = { _unrecognized: true, content: toBodyText(raw) };
      }
      repairId(chapter, path, "章节", usedChapterIds);
      const cnNums = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
      const defaultTitle = "第" + (cnNums[index] || (index + 1)) + "章";
      repairStringField(chapter, "title", path, defaultTitle, "章节标题");
      if (!chapter.title) chapter.title = defaultTitle;
      // 正文：content 缺失时尝试 text/body 等别名字段，避免丢稿。
      if (chapter.content === undefined) {
        const alias = ["text", "body"].find(k => typeof chapter[k] === "string" && chapter[k]);
        if (alias) {
          chapter.content = chapter[alias];
          issue("warn", path + ".content", "章节正文在 " + alias + " 字段，已复制到 content（原字段保留）");
        }
      }
      repairStringField(chapter, "content", path, "", "章节正文");
      repairStringField(chapter, "status", path, "draft", "章节状态");
      if (!chapter.status) chapter.status = "draft";
      repairStringField(chapter, "outline", path, "", "章节大纲 outline");
      repairStringField(chapter, "summary", path, "", "章节摘要 summary");
      repairNumberField(chapter, "updatedAt", path, now, "章节更新时间", 0);
      if (chapter.trashed !== undefined && typeof chapter.trashed !== "boolean") {
        chapter.trashed = !!chapter.trashed;
        issue("warn", path + ".trashed", "章节 trashed 不是布尔值，已转为 " + chapter.trashed);
      }
      if (chapter.snapshots === undefined) {
        chapter.snapshots = [];
        issue("warn", path + ".snapshots", "章节快照列表缺失，已补空数组");
      } else if (!Array.isArray(chapter.snapshots)) {
        issue("error", path + ".snapshots", "章节快照不是数组，已把原内容保留为一份快照");
        chapter.snapshots = [repairSnapshot(chapter.snapshots, path + ".snapshots[0]")];
        return chapter;
      }
      chapter.snapshots = chapter.snapshots.map((s, i) => repairSnapshot(s, path + ".snapshots[" + i + "]"));
      return chapter;
    }

    function repairNote(raw, path) {
      let note = raw;
      if (!isPlainObject(raw)) {
        issue("error", path, "设定卡不是对象，已把原内容保留为设定卡正文并标注 _unrecognized");
        note = { _unrecognized: true, content: toBodyText(raw) };
      }
      repairId(note, path, "设定卡", usedNoteIds);
      repairStringField(note, "type", path, "灵感", "设定卡类型");
      if (!note.type) note.type = "灵感";
      repairStringField(note, "title", path, "未命名设定", "设定卡标题");
      if (!note.title) note.title = "未命名设定";
      if (note.content === undefined && typeof note.text === "string" && note.text) {
        note.content = note.text;
        issue("warn", path + ".content", "设定卡正文在 text 字段，已复制到 content（原字段保留）");
      }
      repairStringField(note, "content", path, "", "设定卡正文");
      repairNumberField(note, "updatedAt", path, now, "设定卡更新时间", 0);
      return note;
    }

    function repairNovel(raw, path) {
      let novel = raw;
      if (!isPlainObject(raw)) {
        issue("error", path, "作品无法识别（" + (raw == null ? "为空" : typeof raw) + "），已包装保留：原内容写入章节正文并标注 _unrecognized，绝不丢弃");
        novel = {
          _unrecognized: true,
          _originalType: raw == null ? "null" : typeof raw,
          title: "未命名作品（待整理）",
          chapters: [{ content: toBodyText(raw) }],
          notes: [],
        };
      } else {
        const recognizable = ["title", "chapters", "notes", "content", "text", "id", "genre", "intro"]
          .some(k => novel[k] !== undefined);
        if (!recognizable && !novel._unrecognized) {
          issue("error", path, "作品对象无任何可识别字段，已保留全部原字段、标注 _unrecognized，并把原内容复制到一章正文以便找回");
          novel._unrecognized = true;
          novel.chapters = [{ content: safeStringify(raw) }];
        } else if (novel._unrecognized) {
          issue("warn", path, "作品带有 _unrecognized 标注（此前无法识别而保留），请人工整理");
        }
      }

      repairId(novel, path, "作品", usedNovelIds);
      repairStringField(novel, "title", path, "未命名作品", "作品标题");
      if (!novel.title) novel.title = "未命名作品";
      repairStringField(novel, "genre", path, "", "作品分类");
      repairStringField(novel, "intro", path, "", "作品简介");
      repairStringField(novel, "status", path, "连载中", "作品状态");
      if (!novel.status) novel.status = "连载中";
      repairStringField(novel, "coverColor", path, "#7c4a2d", "封面颜色");
      repairStringField(novel, "coverStyle", path, "classic", "封面样式");
      repairNumberField(novel, "dailyGoal", path, 2000, "每日目标", 0);
      repairNumberField(novel, "targetWords", path, 0, "目标字数", 0);
      repairNumberField(novel, "createdAt", path, now, "作品创建时间", 0);
      repairNumberField(novel, "updatedAt", path, now, "作品更新时间", 0);

      // 章节：缺失时尝试把作品级 content/text 收成一章；非数组时包装保留。
      if (novel.chapters === undefined) {
        const body = typeof novel.content === "string" && novel.content ? novel.content
          : typeof novel.text === "string" && novel.text ? novel.text : "";
        novel.chapters = body ? [{ content: body }] : [];
        issue("warn", path + ".chapters", body
          ? "作品章节列表缺失，已把作品级正文收为一章（原字段保留）"
          : "作品章节列表缺失，已补空数组");
      } else if (!Array.isArray(novel.chapters)) {
        issue("error", path + ".chapters", "作品章节不是数组，已把原内容保留为一章正文");
        novel.chapters = [{ _unrecognized: true, content: toBodyText(novel.chapters) }];
      }
      novel.chapters = novel.chapters.map((c, i) => repairChapter(c, path + ".chapters[" + i + "]", i));

      // 设定卡：notes 缺失时尝试 cards 别名。
      if (novel.notes === undefined && Array.isArray(novel.cards)) {
        novel.notes = novel.cards;
        issue("warn", path + ".notes", "设定卡在 cards 字段，已复制到 notes（原字段保留）");
      }
      if (novel.notes === undefined) {
        novel.notes = [];
        issue("warn", path + ".notes", "设定卡列表缺失，已补空数组");
      } else if (!Array.isArray(novel.notes)) {
        issue("error", path + ".notes", "设定卡不是数组，已把原内容保留为一张设定卡");
        novel.notes = [novel.notes];
      }
      novel.notes = novel.notes.map((n, i) => repairNote(n, path + ".notes[" + i + "]"));

      // lastChapterId 孤儿引用：指向不存在/已回收章节时改指首个未删章节（或 null）。
      const live = novel.chapters.filter(c => !c.trashed);
      if (novel.lastChapterId === undefined) {
        novel.lastChapterId = live.length ? live[0].id : null;
        issue("warn", path + ".lastChapterId", "lastChapterId 缺失，已补为首个未删章节或 null");
      } else if (novel.lastChapterId !== null &&
                 !live.some(c => c.id === novel.lastChapterId)) {
        issue("error", path + ".lastChapterId",
          "lastChapterId \"" + novel.lastChapterId + "\" 指向不存在或已回收的章节，已改指首个未删章节或 null");
        novel.lastChapterId = live.length ? live[0].id : null;
      }
      return novel;
    }

    // ---- novels ----
    if (repaired.novels === undefined) {
      repaired.novels = [];
      issue("warn", "novels", "作品列表缺失，已补空数组");
    } else if (!Array.isArray(repaired.novels)) {
      if (isPlainObject(repaired.novels)) {
        issue("error", "novels", "作品列表是对象而非数组，已按其值保留全部作品");
        repaired.novels = Object.values(repaired.novels);
      } else {
        issue("error", "novels", "作品列表类型错误，已把原内容保留为一部待整理作品");
        repaired.novels = [repaired.novels];
      }
    }
    repaired.novels = repaired.novels.map((n, i) => repairNovel(n, "novels[" + i + "]"));
    const novelIds = new Set(repaired.novels.map(n => n.id));

    // ---- daily：非法键/非法值清理（不含正文，清理是安全的）----
    if (repaired.daily === undefined) {
      repaired.daily = {};
      issue("warn", "daily", "每日字数记录缺失，已补空对象");
    } else if (!isPlainObject(repaired.daily)) {
      issue("error", "daily", "每日字数记录不是对象，已重置为空对象");
      repaired.daily = {};
    } else {
      for (const key of Object.keys(repaired.daily)) {
        const path = "daily." + key;
        if (!isValidDateKey(key)) {
          issue("warn", path, "daily 键 \"" + key + "\" 不是合法日期（YYYY-MM-DD），已清理");
          delete repaired.daily[key];
          continue;
        }
        let v = repaired.daily[key];
        if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
          v = Number(v);
          repaired.daily[key] = v;
          issue("warn", path, "daily 值是数字字符串，已转为数字");
        }
        if (typeof v !== "number" || !Number.isFinite(v)) {
          issue("warn", path, "daily 值不是有效数字，已清理该日记录");
          delete repaired.daily[key];
        } else if (v < 0) {
          issue("warn", path, "daily 值为负数，已清理该日记录");
          delete repaired.daily[key];
        }
      }
    }

    // ---- settings / ai ----
    if (!isPlainObject(repaired.settings)) {
      if (repaired.settings !== undefined) issue("error", "settings", "settings 不是对象，已重置为默认设置");
      else issue("warn", "settings", "settings 缺失，已补默认设置");
      repaired.settings = { ...DEFAULT_SETTINGS };
    } else {
      const s = repaired.settings;
      for (const [field, fallback] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[field] === undefined) {
          s[field] = fallback;
          issue("warn", "settings." + field, "设置项缺失，已补默认值");
        }
      }
      if (typeof s.theme !== "string" || !s.theme) { s.theme = "paper"; issue("warn", "settings.theme", "主题非法，已重置为 paper"); }
      if (typeof s.fontSize !== "number" || !Number.isFinite(s.fontSize)) { s.fontSize = 19; issue("error", "settings.fontSize", "字号不是数字，已重置为 19"); }
      else if (s.fontSize < 10 || s.fontSize > 40) { s.fontSize = Math.min(40, Math.max(10, s.fontSize)); issue("warn", "settings.fontSize", "字号超出 10~40，已钳制"); }
      if (typeof s.lineHeight !== "number" || !Number.isFinite(s.lineHeight)) { s.lineHeight = 1.9; issue("error", "settings.lineHeight", "行高不是数字，已重置为 1.9"); }
      else if (s.lineHeight < 1 || s.lineHeight > 3) { s.lineHeight = Math.min(3, Math.max(1, s.lineHeight)); issue("warn", "settings.lineHeight", "行高超出 1~3，已钳制"); }
      for (const f of ["sensitiveWords", "lastRemindedKey", "deviceName", "webdavUrl", "webdavUsername"]) {
        if (typeof s[f] !== "string") { s[f] = ""; issue("warn", "settings." + f, "设置项不是字符串，已重置为空"); }
      }
      if (s.lastBackupAt !== null && (typeof s.lastBackupAt !== "number" || !Number.isFinite(s.lastBackupAt))) {
        s.lastBackupAt = null;
        issue("warn", "settings.lastBackupAt", "上次备份时间非法，已重置为 null");
      }
      if (typeof s.indent !== "boolean") { s.indent = !!s.indent; issue("warn", "settings.indent", "indent 不是布尔值，已转换"); }
      if (typeof s.reminderEnabled !== "boolean") { s.reminderEnabled = !!s.reminderEnabled; issue("warn", "settings.reminderEnabled", "reminderEnabled 不是布尔值，已转换"); }
      if (typeof s.swipeChapter !== "boolean") { s.swipeChapter = true; issue("warn", "settings.swipeChapter", "swipeChapter 不是布尔值，已重置为 true"); }
      if (!/^\d{1,2}:\d{2}$/.test(s.reminderTime || "")) { s.reminderTime = "21:00"; issue("warn", "settings.reminderTime", "提醒时间格式非法，已重置为 21:00"); }
    }

    if (!isPlainObject(repaired.ai)) {
      if (repaired.ai !== undefined) issue("error", "ai", "ai 配置不是对象，已重置为默认配置");
      else issue("warn", "ai", "ai 配置缺失，已补默认配置");
      repaired.ai = { ...DEFAULT_AI };
    } else {
      for (const [field, fallback] of Object.entries(DEFAULT_AI)) {
        if (repaired.ai[field] === undefined) {
          repaired.ai[field] = fallback;
          issue("warn", "ai." + field, "AI 配置项缺失，已补默认值");
        } else if (typeof repaired.ai[field] !== "string") {
          repaired.ai[field] = fallback;
          issue("error", "ai." + field, "AI 配置项不是字符串，已重置为默认值");
        }
      }
    }

    // ---- conversations / unlockedAchievements / challenge / sprintSessions ----
    if (repaired.conversations === undefined) {
      repaired.conversations = {};
      issue("warn", "conversations", "AI 对话记录缺失，已补空对象");
    } else if (!isPlainObject(repaired.conversations)) {
      issue("error", "conversations", "AI 对话记录不是对象，已把原内容保留在 __legacy 键下");
      repaired.conversations = { __legacy: toBodyText(repaired.conversations) };
    } else {
      for (const key of Object.keys(repaired.conversations)) {
        if (typeof repaired.conversations[key] !== "string") {
          repaired.conversations[key] = toBodyText(repaired.conversations[key]);
          issue("warn", "conversations." + key, "对话记录不是字符串，已转为文本保留");
        }
        if (key !== "__legacy" && !novelIds.has(key)) {
          issue("warn", "conversations." + key, "对话记录指向不存在的作品 \"" + key + "\"（孤儿引用），已保留不删除，以免丢失内容");
        }
      }
    }

    if (repaired.unlockedAchievements === undefined) {
      repaired.unlockedAchievements = [];
      issue("warn", "unlockedAchievements", "成就记录缺失，已补空数组");
    } else if (!Array.isArray(repaired.unlockedAchievements)) {
      issue("error", "unlockedAchievements", "成就记录不是数组，已重置为空数组");
      repaired.unlockedAchievements = [];
    } else {
      const cleaned = [...new Set(repaired.unlockedAchievements.filter(id => typeof id === "string" && id))];
      if (cleaned.length !== repaired.unlockedAchievements.length) {
        issue("warn", "unlockedAchievements", "成就记录含非法或重复条目，已清理去重");
      }
      repaired.unlockedAchievements = cleaned;
    }

    if (repaired.challenge === undefined) {
      repaired.challenge = null;
      issue("warn", "challenge", "写作挑战缺失，已补 null");
    } else if (repaired.challenge !== null) {
      const c = repaired.challenge;
      const valid = isPlainObject(c) &&
        Number.isFinite(Math.floor(Number(c.days))) && Math.floor(Number(c.days)) >= 1 && Math.floor(Number(c.days)) <= 3660 &&
        Number.isFinite(Math.floor(Number(c.totalWords))) && Math.floor(Number(c.totalWords)) >= 1 &&
        isValidDateKey(c.startKey);
      if (!valid) {
        issue("error", "challenge", "写作挑战数据非法，已重置为 null（不影响稿件）");
        repaired.challenge = null;
      } else {
        repaired.challenge = {
          days: Math.floor(Number(c.days)),
          totalWords: Math.floor(Number(c.totalWords)),
          startKey: c.startKey,
        };
      }
    }

    if (repaired.sprintSessions === undefined) {
      repaired.sprintSessions = [];
      issue("warn", "sprintSessions", "冲刺记录缺失，已补空数组");
    } else if (!Array.isArray(repaired.sprintSessions)) {
      issue("error", "sprintSessions", "冲刺记录不是数组，已重置为空数组");
      repaired.sprintSessions = [];
    }

    // ---- active 引用 ----
    if (repaired.activeNovelId === undefined) {
      repaired.activeNovelId = null;
      issue("warn", "activeNovelId", "activeNovelId 缺失，已补 null");
    } else if (repaired.activeNovelId !== null && !novelIds.has(repaired.activeNovelId)) {
      issue("error", "activeNovelId", "activeNovelId \"" + repaired.activeNovelId + "\" 指向不存在的作品，已重置为 null");
      repaired.activeNovelId = null;
    }
    if (repaired.activeChapterId === undefined) {
      repaired.activeChapterId = null;
      issue("warn", "activeChapterId", "activeChapterId 缺失，已补 null");
    } else if (repaired.activeChapterId !== null) {
      const activeNovel = repaired.novels.find(n => n.id === repaired.activeNovelId);
      const inActive = activeNovel && activeNovel.chapters.some(c => c.id === repaired.activeChapterId && !c.trashed);
      const existsSomewhere = repaired.novels.some(n => n.chapters.some(c => c.id === repaired.activeChapterId));
      if (!existsSomewhere) {
        issue("error", "activeChapterId", "activeChapterId \"" + repaired.activeChapterId + "\" 指向不存在的章节，已重置为 null");
        repaired.activeChapterId = null;
      } else if (activeNovel && !inActive) {
        issue("warn", "activeChapterId", "activeChapterId 不属于当前作品（或已回收），已重置为 null，打开作品时将按 lastChapterId 定位");
        repaired.activeChapterId = null;
      }
    }

    const errorCount = issues.filter(i => i.level === "error").length;
    const warningCount = issues.filter(i => i.level === "warn").length;
    return { ok: errorCount === 0, issues, repairedState: repaired, errorCount, warningCount };
  }

  /* ================================================================
   * 2. estimateStorageSize：存储占用估算
   * ================================================================ */
  function snapshotStatsOfNovel(novel) {
    let count = 0, bytes = 0;
    const chapters = novel && Array.isArray(novel.chapters) ? novel.chapters : [];
    for (const chapter of chapters) {
      const snaps = chapter && Array.isArray(chapter.snapshots) ? chapter.snapshots : [];
      count += snaps.length;
      for (const snap of snaps) bytes += jsonBytes(snap);
    }
    return { count, bytes };
  }

  function estimateStorageSize(state, options) {
    const opts = options || {};
    const quotaBytes = Number.isFinite(opts.quotaBytes) && opts.quotaBytes > 0
      ? opts.quotaBytes : QUOTA_BYTES;
    const storageKey = typeof opts.storageKey === "string" && opts.storageKey
      ? opts.storageKey : STORAGE_KEY;

    const json = safeStringify(state == null ? null : state);
    const bytes = utf8ByteLength(json);
    const utf16Bytes = json.length * 2;
    const keyBytes = utf8ByteLength(storageKey);
    const quotaRatio = quotaBytes ? bytes / quotaBytes : 0;
    const quotaPercent = Math.round(quotaRatio * 1000) / 10;

    let level = "ok", warning = null;
    if (quotaRatio >= 1) {
      level = "over";
      warning = "本地存储已超出约 " + formatBytes(quotaBytes) + " 的参考配额（当前估算 " +
        formatBytes(bytes) + "，约 " + quotaPercent + "%），保存可能失败！请立即导出 JSON 备份，并清理历史快照或删除不需要的作品。";
    } else if (quotaRatio >= 0.9) {
      level = "critical";
      warning = "本地存储已用约 " + quotaPercent + "%（估算 " + formatBytes(bytes) + " / " +
        formatBytes(quotaBytes) + "），非常接近上限。请尽快导出 JSON 备份，并考虑清理历史快照。";
    } else if (quotaRatio >= 0.75) {
      level = "warn";
      warning = "本地存储已用约 " + quotaPercent + "%（估算 " + formatBytes(bytes) + " / " +
        formatBytes(quotaBytes) + "），建议导出 JSON 备份，并留意历史快照占用。";
    }

    const novelsRaw = state && Array.isArray(state.novels) ? state.novels : [];
    let snapshotBytes = 0, snapshotCount = 0;
    const novels = novelsRaw.map((novel, i) => {
      const snap = snapshotStatsOfNovel(novel);
      snapshotBytes += snap.bytes;
      snapshotCount += snap.count;
      const novelBytes = jsonBytes(novel == null ? null : novel);
      return {
        id: novel && typeof novel.id === "string" ? novel.id : null,
        title: novel && typeof novel.title === "string" && novel.title ? novel.title : "未命名作品",
        index: i,
        bytes: novelBytes,
        percentOfTotal: bytes ? Math.round((novelBytes / bytes) * 1000) / 10 : 0,
        percentOfQuota: quotaBytes ? Math.round((novelBytes / quotaBytes) * 1000) / 10 : 0,
        chapterCount: novel && Array.isArray(novel.chapters) ? novel.chapters.length : 0,
        noteCount: novel && Array.isArray(novel.notes) ? novel.notes.length : 0,
        snapshotCount: snap.count,
        snapshotBytes: snap.bytes,
      };
    }).sort((a, b) => b.bytes - a.bytes);

    const breakdown = {};
    if (isPlainObject(state)) {
      for (const field of ["novels", "daily", "settings", "ai", "conversations",
                           "unlockedAchievements", "challenge", "sprintSessions"]) {
        if (state[field] !== undefined) breakdown[field] = jsonBytes(state[field]);
      }
    }

    return {
      bytes,
      utf16Bytes,
      keyBytes,
      totalWithKeyBytes: bytes + keyBytes,
      quotaBytes,
      quotaRatio,
      quotaPercent,
      remainingBytes: Math.max(0, quotaBytes - bytes),
      level,
      warning,
      message: warning || ("本地存储估算 " + formatBytes(bytes) + "，约占 " +
        formatBytes(quotaBytes) + " 参考配额的 " + quotaPercent + "%，空间充足。"),
      novels,
      snapshotBytes,
      snapshotCount,
      snapshotRatio: bytes ? snapshotBytes / bytes : 0,
      snapshotPercent: bytes ? Math.round((snapshotBytes / bytes) * 1000) / 10 : 0,
      breakdown,
    };
  }

  /* ================================================================
   * 3. pruneSnapshots：快照瘦身
   * ================================================================ */
  function pruneSnapshots(state, options) {
    const opts = options || {};
    const maxPerChapter = Number.isFinite(opts.maxPerChapter)
      ? Math.max(0, Math.floor(opts.maxPerChapter)) : 30;
    const maxAgeDays = Number.isFinite(opts.maxAgeDays) && opts.maxAgeDays >= 0
      ? opts.maxAgeDays : null;
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const keepLatest = opts.keepLatest !== false;
    const dedupeIdentical = opts.dedupeIdentical === true;
    const cutoff = maxAgeDays == null ? null : now - maxAgeDays * DAY_MS;

    const beforeBytes = jsonBytes(state == null ? null : state);
    const next = isPlainObject(state) ? deepClone(state) : state;
    let removedCount = 0, keptCount = 0;
    const details = [];

    const novels = next && Array.isArray(next.novels) ? next.novels : [];
    for (const novel of novels) {
      const chapters = novel && Array.isArray(novel.chapters) ? novel.chapters : [];
      for (const chapter of chapters) {
        if (!chapter || !Array.isArray(chapter.snapshots) || !chapter.snapshots.length) continue;
        const snaps = chapter.snapshots;
        // 新旧排序：time 大者新；time 缺失/非法视为最旧；同 time 时靠后者新（追加顺序）。
        const ranked = snaps.map((snap, index) => ({
          snap, index,
          time: snap && Number.isFinite(snap.time) ? snap.time : -Infinity,
        })).sort((a, b) => (b.time - a.time) || (b.index - a.index));

        const keep = new Set();
        ranked.forEach((entry, rank) => {
          if (rank >= maxPerChapter) return;                    // 超出每章上限
          if (cutoff != null && entry.time !== -Infinity && entry.time < cutoff) return; // 超龄（时间未知不按年龄删）
          keep.add(entry.index);
        });
        if (keepLatest && ranked.length && keep.size === 0) keep.add(ranked[0].index);

        let kept = snaps.filter((_, i) => keep.has(i));
        if (dedupeIdentical && kept.length > 1) {
          // 只去掉与「更新的保留快照」正文完全相同的旧快照，最新一份永远保留。
          const seenContents = new Set();
          const deduped = [];
          for (let i = kept.length - 1; i >= 0; i--) {
            const content = kept[i] && typeof kept[i].content === "string" ? kept[i].content : null;
            if (content != null && seenContents.has(content)) continue;
            if (content != null) seenContents.add(content);
            deduped.unshift(kept[i]);
          }
          kept = deduped;
        }

        const removed = snaps.length - kept.length;
        removedCount += removed;
        keptCount += kept.length;
        if (removed > 0) {
          details.push({
            novelId: novel && typeof novel.id === "string" ? novel.id : null,
            novelTitle: novel && typeof novel.title === "string" ? novel.title : "",
            chapterId: typeof chapter.id === "string" ? chapter.id : null,
            chapterTitle: typeof chapter.title === "string" ? chapter.title : "",
            before: snaps.length, after: kept.length, removed,
          });
        }
        chapter.snapshots = kept;
      }
    }

    const afterBytes = jsonBytes(next == null ? null : next);
    return {
      state: next,
      removedCount,
      keptCount,
      freedBytes: Math.max(0, beforeBytes - afterBytes),
      beforeBytes,
      afterBytes,
      maxPerChapter,
      maxAgeDays,
      details,
    };
  }

  /* ================================================================
   * 4. migrateState：版本迁移框架
   * ================================================================ */
  // v1 -> v2：补齐后续版本新增字段的默认值；已有值一律保留（哪怕类型可疑，
  // 也只做最小包装不丢弃，细粒度修复交给 validateState）。不生成时间戳，保证幂等。
  function migrateV1ToV2(state) {
    const next = deepClone(state);
    if (!Array.isArray(next.novels)) next.novels = next.novels == null ? [] : [next.novels];
    if (next.daily === undefined) next.daily = {};
    if (!Array.isArray(next.sprintSessions)) next.sprintSessions = next.sprintSessions == null ? [] : [next.sprintSessions];
    if (next.conversations === undefined) next.conversations = {};
    else if (!isPlainObject(next.conversations)) next.conversations = { __legacy: toBodyText(next.conversations) };
    if (next.unlockedAchievements === undefined) next.unlockedAchievements = [];
    else if (typeof next.unlockedAchievements === "string") next.unlockedAchievements = [next.unlockedAchievements];
    else if (!Array.isArray(next.unlockedAchievements)) next.unlockedAchievements = [];
    if (next.challenge === undefined) next.challenge = null;
    if (next.activeNovelId === undefined) next.activeNovelId = null;
    if (next.activeChapterId === undefined) next.activeChapterId = null;
    next.settings = { ...DEFAULT_SETTINGS, ...(isPlainObject(next.settings) ? next.settings : {}) };
    next.ai = { ...DEFAULT_AI, ...(isPlainObject(next.ai) ? next.ai : {}) };

    for (const novel of next.novels) {
      if (!isPlainObject(novel)) continue; // 无法识别的作品原样保留，交给 validateState 包装
      if (!Array.isArray(novel.chapters)) novel.chapters = novel.chapters == null ? [] : [novel.chapters];
      if (!Array.isArray(novel.notes)) novel.notes = novel.notes == null ? [] : [novel.notes];
      if (novel.lastChapterId === undefined) novel.lastChapterId = null;
      for (const chapter of novel.chapters) {
        if (!isPlainObject(chapter)) continue;
        if (chapter.outline === undefined) chapter.outline = "";
        if (chapter.summary === undefined) chapter.summary = "";
        if (chapter.status === undefined) chapter.status = "draft";
        if (!Array.isArray(chapter.snapshots)) chapter.snapshots = chapter.snapshots == null ? [] : [chapter.snapshots];
      }
    }
    next.version = 2;
    return next;
  }

  const MIGRATIONS = Object.freeze({
    1: Object.freeze({ to: 2, name: "v1->v2", migrate: migrateV1ToV2 }),
  });

  function migrateState(state, fromVersion, options) {
    const warnings = [];
    let base;
    if (isPlainObject(state)) base = deepClone(state);
    else if (Array.isArray(state)) {
      warnings.push("state 是数组，已按作品列表保留后迁移");
      base = { novels: deepClone(state) };
    } else if (typeof state === "string" && state.trim()) {
      warnings.push("state 是字符串，已把全文保留为一部待整理作品后迁移");
      base = { novels: [{ _unrecognized: true, _originalType: "string", chapters: [{ content: state }] }] };
    } else {
      warnings.push("state 不是对象，已从默认空状态迁移");
      base = {};
    }

    let version = Number.isFinite(fromVersion) ? Math.floor(fromVersion)
      : Number.isFinite(base.version) ? Math.floor(base.version)
      : Number.isFinite(base.schemaVersion) ? Math.floor(base.schemaVersion)
      : 1;
    if (version < 1) version = 1;
    const detectedFrom = version;

    if (version > CURRENT_VERSION) {
      warnings.push("数据版本 v" + version + " 高于当前支持的 v" + CURRENT_VERSION + "，不降级，原样返回");
      return { state: base, fromVersion: detectedFrom, toVersion: version, applied: [], warnings };
    }

    const applied = [];
    let current = base;
    while (version < CURRENT_VERSION) {
      const step = MIGRATIONS[version];
      if (!step) {
        warnings.push("缺少 v" + version + " 的迁移路径，已停止迁移");
        break;
      }
      current = step.migrate(current);
      applied.push(step.name);
      version = step.to;
    }
    // 已是当前版本时仍补齐缺失默认值（旧数据可能没写 version 却缺字段），
    // 但不计入 applied；补齐动作本身幂等，第二次调用结果深相等。
    if (!applied.length && version === CURRENT_VERSION) {
      current = migrateV1ToV2(current);
    }
    void options;
    return { state: current, fromVersion: detectedFrom, toVersion: version, applied, warnings };
  }

  /* ================================================================
   * 5. integrityReport：数据完整性报告（只读，不修复）
   * ================================================================ */
  function integrityReport(state) {
    const issues = [];
    const issue = (level, path, message) => issues.push({ level, path, message });
    const counts = {
      novels: 0, chapters: 0, liveChapters: 0, trashedChapters: 0,
      notes: 0, snapshots: 0, emptyChapters: 0, totalWords: 0,
      dailyDays: 0, conversations: 0, unlockedAchievements: 0,
    };
    const emptyChapters = [];
    const orphanReferences = [];
    const duplicateIds = [];
    const novelSummaries = [];

    if (!isPlainObject(state)) {
      issue("error", "$", "state 不是对象，无法做完整性检查");
      return { ok: false, counts, emptyChapters, orphanReferences, duplicateIds, issues, novels: novelSummaries };
    }

    const novels = Array.isArray(state.novels) ? state.novels : [];
    if (!Array.isArray(state.novels)) issue("error", "novels", "作品列表缺失或不是数组");
    counts.novels = novels.length;

    const seenIds = { novel: new Map(), chapter: new Map(), note: new Map(), snapshot: new Map() };
    function trackId(kind, id, path) {
      if (typeof id !== "string" || !id) {
        issue("error", path, kind + " 缺失或非法 id");
        return;
      }
      const seen = seenIds[kind];
      if (seen.has(id)) {
        duplicateIds.push({ kind, id, firstPath: seen.get(id), path });
        issue("error", path, kind + " id \"" + id + "\" 与 " + seen.get(id) + " 重复");
      } else {
        seen.set(id, path);
      }
    }

    const novelIds = new Set();
    novels.forEach((novel, ni) => {
      const nPath = "novels[" + ni + "]";
      if (!isPlainObject(novel)) {
        issue("error", nPath, "作品无法识别（不是对象），正文可能被包装保留，请用 validateState 修复");
        novelSummaries.push({ id: null, title: "（无法识别）", chapters: 0, liveChapters: 0, notes: 0, snapshots: 0, emptyChapters: 0, words: 0 });
        return;
      }
      trackId("novel", novel.id, nPath + ".id");
      if (typeof novel.id === "string") novelIds.add(novel.id);
      if (novel._unrecognized) issue("warn", nPath, "作品带有 _unrecognized 标注，待人工整理");

      const chapters = Array.isArray(novel.chapters) ? novel.chapters : [];
      if (!Array.isArray(novel.chapters)) issue("error", nPath + ".chapters", "章节列表缺失或不是数组");
      const notes = Array.isArray(novel.notes) ? novel.notes : [];
      if (!Array.isArray(novel.notes)) issue("warn", nPath + ".notes", "设定卡列表缺失或不是数组");

      let liveCount = 0, trashedCount = 0, snapCount = 0, emptyCount = 0, words = 0;
      const liveChapterIds = new Set();
      chapters.forEach((chapter, ci) => {
        const cPath = nPath + ".chapters[" + ci + "]";
        counts.chapters++;
        if (!isPlainObject(chapter)) {
          issue("error", cPath, "章节无法识别（不是对象）");
          return;
        }
        trackId("chapter", chapter.id, cPath + ".id");
        const trashed = !!chapter.trashed;
        if (trashed) { trashedCount++; counts.trashedChapters++; }
        else {
          liveCount++; counts.liveChapters++;
          if (typeof chapter.id === "string") liveChapterIds.add(chapter.id);
          const w = wordCount(chapter.content);
          words += w;
          if (w === 0) {
            emptyCount++; counts.emptyChapters++;
            emptyChapters.push({
              novelId: typeof novel.id === "string" ? novel.id : null,
              novelTitle: typeof novel.title === "string" ? novel.title : "",
              chapterId: typeof chapter.id === "string" ? chapter.id : null,
              title: typeof chapter.title === "string" ? chapter.title : "",
              path: cPath,
            });
            issue("warn", cPath, "空章（正文为空）：《" + (novel.title || "未命名") + "》" + (chapter.title || ""));
          }
        }
        const snaps = Array.isArray(chapter.snapshots) ? chapter.snapshots : [];
        if (chapter.snapshots !== undefined && !Array.isArray(chapter.snapshots)) {
          issue("error", cPath + ".snapshots", "快照列表不是数组");
        }
        snaps.forEach((snap, si) => {
          counts.snapshots++; snapCount++;
          if (isPlainObject(snap)) trackId("snapshot", snap.id, cPath + ".snapshots[" + si + "].id");
          else issue("error", cPath + ".snapshots[" + si + "]", "快照无法识别（不是对象）");
        });
      });

      notes.forEach((note, i) => {
        counts.notes++;
        if (isPlainObject(note)) trackId("note", note.id, nPath + ".notes[" + i + "].id");
        else issue("error", nPath + ".notes[" + i + "]", "设定卡无法识别（不是对象）");
      });

      if (novel.lastChapterId != null && !liveChapterIds.has(novel.lastChapterId)) {
        orphanReferences.push({
          type: "lastChapterId", path: nPath + ".lastChapterId",
          referencedId: novel.lastChapterId,
          message: "《" + (novel.title || "未命名") + "》的 lastChapterId 指向不存在或已回收的章节",
        });
        issue("error", nPath + ".lastChapterId", "lastChapterId 指向不存在或已回收的章节（孤儿引用）");
      }

      counts.totalWords += words;
      novelSummaries.push({
        id: typeof novel.id === "string" ? novel.id : null,
        title: typeof novel.title === "string" && novel.title ? novel.title : "未命名作品",
        chapters: chapters.length, liveChapters: liveCount, trashedChapters: trashedCount,
        notes: notes.length, snapshots: snapCount, emptyChapters: emptyCount, words,
      });
    });

    // 顶层引用
    if (state.activeNovelId != null && !novelIds.has(state.activeNovelId)) {
      orphanReferences.push({
        type: "activeNovelId", path: "activeNovelId", referencedId: state.activeNovelId,
        message: "activeNovelId 指向不存在的作品",
      });
      issue("error", "activeNovelId", "activeNovelId 指向不存在的作品（孤儿引用）");
    }
    if (state.activeChapterId != null) {
      const activeNovel = novels.find(n => isPlainObject(n) && n.id === state.activeNovelId);
      const existsSomewhere = novels.some(n => isPlainObject(n) && Array.isArray(n.chapters) &&
        n.chapters.some(c => isPlainObject(c) && c.id === state.activeChapterId));
      const inActive = activeNovel && Array.isArray(activeNovel.chapters) &&
        activeNovel.chapters.some(c => isPlainObject(c) && c.id === state.activeChapterId && !c.trashed);
      if (!existsSomewhere) {
        orphanReferences.push({
          type: "activeChapterId", path: "activeChapterId", referencedId: state.activeChapterId,
          message: "activeChapterId 指向不存在的章节",
        });
        issue("error", "activeChapterId", "activeChapterId 指向不存在的章节（孤儿引用）");
      } else if (activeNovel && !inActive) {
        orphanReferences.push({
          type: "activeChapterId", path: "activeChapterId", referencedId: state.activeChapterId,
          message: "activeChapterId 不属于当前作品（或已回收）",
        });
        issue("warn", "activeChapterId", "activeChapterId 不属于当前作品（或已回收）");
      }
    }
    if (isPlainObject(state.conversations)) {
      counts.conversations = Object.keys(state.conversations).length;
      for (const key of Object.keys(state.conversations)) {
        if (key !== "__legacy" && !novelIds.has(key)) {
          orphanReferences.push({
            type: "conversation", path: "conversations." + key, referencedId: key,
            message: "AI 对话记录指向不存在的作品",
          });
          issue("warn", "conversations." + key, "AI 对话记录指向不存在的作品（孤儿引用）");
        }
      }
    }
    if (isPlainObject(state.daily)) {
      for (const key of Object.keys(state.daily)) {
        if (!isValidDateKey(key) || typeof state.daily[key] !== "number" ||
            !Number.isFinite(state.daily[key]) || state.daily[key] < 0) {
          issue("warn", "daily." + key, "daily 记录非法（键或值），建议用 validateState 清理");
        } else {
          counts.dailyDays++;
        }
      }
    }
    if (Array.isArray(state.unlockedAchievements)) {
      counts.unlockedAchievements = state.unlockedAchievements.length;
    }

    const ok = !issues.some(i => i.level === "error");
    return { ok, counts, emptyChapters, orphanReferences, duplicateIds, issues, novels: novelSummaries };
  }

  return {
    STORAGE_KEY, QUOTA_BYTES, CURRENT_VERSION, MIGRATIONS,
    DEFAULT_SETTINGS, DEFAULT_AI,
    validateState, estimateStorageSize, pruneSnapshots, migrateState, integrityReport,
    // 辅助（供 UI 显示/测试复用）
    formatBytes, utf8ByteLength, isValidDateKey, defaultState,
  };
});
