"use strict";
/*
 * 墨间 · 版本对比工具纯函数模块（diff-tools）
 * 浏览器中挂到 window.MojianDiffTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库。
 *
 * 提供：
 *   diffParagraphs(before, after, options?) 段落级 LCS diff（章节历史快照对比的主入口）
 *   diffLines(before, after, options?)      行级 LCS diff（保留空行、不 trim）
 *   diffWords(before, after, options?)      词级 diff：中文按字、英文按词，适合短文本细看
 *   similarity(a, b, options?)              0~1 相似度
 *   similarityDetail(a, b, options?)        相似度分项（段落 Jaccard / 字符 Dice / 综合分）
 *   mergeTexts(base, mine, theirs, options?) 段落级三方合并（diff3 式分块）
 *   splitParagraphs / splitLines / tokenizeWords  切分口径本身也导出，供 UI 复用
 *
 * diff 返回结构（三者一致）：
 *   {
 *     parts: [{ type: "same" | "added" | "removed", text }],
 *     stats: { added, removed, same, addedChars, removedChars },
 *     approximate: boolean,
 *   }
 *   - parts 顺序即阅读顺序：替换处先 removed 后 added。
 *   - stats.added / removed / same 是「单位」个数（段 / 行 / 词），不是 parts 长度的
 *     另一种算法——两者恒相等（每个单位一个 part，不合并相邻同类 part）。
 *   - addedChars / removedChars 按 Unicode 码点计数（Array.from 迭代），与
 *     history-tools 的 diffSummary 口径一致：中文每字计 1，emoji 计 1（组合型
 *     emoji 由多个码点组成，会计多个，这是码点口径而非字素簇口径）。
 *   - 重构性质：diffLines / diffWords 的 same+removed 拼接 === before（行级为
 *     以 "\n" 连接）、same+added 拼接 === after。段落级先做规范化（见下），
 *     拼接得到的是规范化后的段落序列以 "\n\n" 连接，不保证与原文逐字相等。
 *
 * 切分口径：
 *   - 段落：与 core.js / text-tools.js 一致——按 /\n+/ 切分、每段 trim、去掉空段。
 *     因此仅空行数量 / 段首尾空白的变化在段落级 diff 里不可见（视为无变化）。
 *   - 行：\r\n / \r 先统一为 \n，再按 "\n" 切；保留空行与行内空白；
 *     空文本 => []，"a\n" => ["a"]（结尾换行不产生额外空行），"a\n\nb" => ["a","","b"]。
 *   - 词：英文/数字连续串为一个词（含词内 ' ’ -，如 don't、well-known）；
 *     空白连续串为一个 token；其余每个码点一个 token——即中文按字、标点逐个。
 *     token 拼接可逐字还原原文。
 *
 * 性能保护（大文本降级）：
 *   LCS 用动态规划，代价 O(n*m)。先剥掉公共前缀 / 后缀（整章只改几段时
 *   中段通常很小），剩余中段的 n*m 超过上限（options.maxCells 可调，
 *   默认见 DEFAULTS）时降级为「多重集（multiset）对比」：
 *     - stats 的增 / 删 / 同计数与字数仍然精确（按出现次数抵扣，重复段落算得对）；
 *     - 但 parts 中 added 段落统一排在中段末尾，位置是近似的，LCS 的最优对齐
 *       也不保证——此时 approximate: true，UI 应提示「大文本近似对比」。
 *   mergeTexts 超限时不做近似合并（宁可整段冲突也不悄悄合错）：退化为
 *   「整篇一个块」的三方判定，一方未改则取另一方，双方都改且不同则整篇冲突，
 *   同样标注 approximate: true。
 *
 * similarity 口径：
 *   score = 0.5 * 段落集合 Jaccard + 0.5 * 字符二元组 Dice（权重可用
 *   options.paragraphWeight 调整，Dice 权重为 1 - 该值）。
 *   - 段落 Jaccard：规范化段落的「集合」（去重）交并比，对段落增删 / 搬移敏感、
 *     对段内小改不敏感（改一个字整段就不算交集）。
 *   - 字符 Dice：去掉全部空白后的文本，按相邻两码点切二元组做多重集 Dice
 *     （2*|交| / (|A|+|B|)），对段内改字平滑敏感、对段落顺序基本不敏感。
 *     两者互补，故取平均。文本不足 2 个码点时二元组为空，退化为单码点多重集 Dice。
 *   - 边界：两边规范化后都为空 => 1；只有一边为空 => 0；完全相同 => 1。
 *
 * mergeTexts 口径（段落级 diff3）：
 *   以 base 为锚，分别与 mine / theirs 做 LCS 对齐，两边都对齐上的 base 段落
 *   是稳定锚点；锚点之间的块（base / mine / theirs 三段序列）逐块判定：
 *     mine 与 base 相同 => 取 theirs；theirs 与 base 相同 => 取 mine；
 *     mine 与 theirs 相同 => 取该份；否则冲突。
 *   因此：改不同段落、不同位置插入、删 vs 未动 都自动合并；
 *   改同一段落且结果不同、同位置插入不同内容、删 vs 改 都报冲突。
 *   返回 {
 *     merged: string,          // 段落以 "\n\n" 连接；冲突块用 git 式标记包裹
 *     conflicts: [{ conflict: true, index, base, mine, theirs }],
 *     parts: [...],            // 供 UI 渲染：{ conflict:false, text } 或冲突对象
 *     approximate: boolean,
 *     stats: { conflictCount, paragraphCount },
 *   }
 *   冲突对象的 base / mine / theirs 是该块段落以 "\n\n" 连接的字符串，
 *   某一方删空时为 ""。index 是冲突在 parts 中的下标。
 *   merged 中的冲突标记（options.mineLabel / theirsLabel 可改标签）：
 *     <<<<<<< 我的版本
 *     <mine>
 *     =======
 *     <theirs>
 *     >>>>>>> 对方版本
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianDiffTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }

  // 有限数值才采纳，否则用 fallback。
  function numOr(v, fallback) {
    const n = typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : fallback;
  }

  // 码点数（与 history-tools 的 diffSummary 同口径）。
  function charLen(s) { return Array.from(s).length; }

  const DEFAULT_MAX_PARAGRAPH_CELLS = 400000; // 约 632x632 段
  const DEFAULT_MAX_LINE_CELLS = 400000;
  const DEFAULT_MAX_WORD_CELLS = 250000;      // 词级只用于短文本，约 500x500 token
  const DEFAULT_PARAGRAPH_WEIGHT = 0.5;

  /* ================================================================
   * 切分
   * ================================================================ */

  function splitParagraphs(text) {
    return toStr(text).split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
  }

  function splitLines(text) {
    const s = toStr(text).replace(/\r\n?/g, "\n");
    if (s === "") return [];
    const lines = s.split("\n");
    if (lines[lines.length - 1] === "") lines.pop(); // 结尾换行不产生空行
    return lines;
  }

  const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|\s+|./gsu;
  function tokenizeWords(text) {
    return toStr(text).match(WORD_RE) || [];
  }

  /* ================================================================
   * LCS 对齐引擎
   * 返回 ops：[{ type, aIndex, bIndex }]（same 时两者都有，removed 只有
   * aIndex，added 只有 bIndex）。approximate 时 ops 来自多重集对比，
   * added 统一排在中段末尾。
   * ================================================================ */

  function lcsOps(a, b, maxCells) {
    // 剥公共前缀 / 后缀：整章只改几段时中段很小，也让大文本常可精确对齐。
    let start = 0;
    const minLen = Math.min(a.length, b.length);
    while (start < minLen && a[start] === b[start]) start++;
    let endA = a.length, endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

    const ops = [];
    for (let i = 0; i < start; i++) ops.push({ type: "same", aIndex: i, bIndex: i });

    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);
    let approximate = false;

    if (midA.length === 0 || midB.length === 0) {
      for (let i = 0; i < midA.length; i++) ops.push({ type: "removed", aIndex: start + i, bIndex: -1 });
      for (let j = 0; j < midB.length; j++) ops.push({ type: "added", aIndex: -1, bIndex: start + j });
    } else if (midA.length * midB.length > maxCells) {
      approximate = true;
      // 多重集对比：计数精确，added 位置近似（排中段末尾）。
      const remaining = new Map();
      for (const unit of midB) remaining.set(unit, (remaining.get(unit) || 0) + 1);
      const usedB = new Array(midB.length).fill(false);
      // 先为每个 midA 单位找一个未用的相同 midB 单位（顺序扫描，重复单位逐个抵扣）。
      const bQueues = new Map();
      midB.forEach(function (unit, j) {
        if (!bQueues.has(unit)) bQueues.set(unit, []);
        bQueues.get(unit).push(j);
      });
      for (let i = 0; i < midA.length; i++) {
        const q = bQueues.get(midA[i]);
        if (q && q.length > 0) {
          const j = q.shift();
          usedB[j] = true;
          remaining.set(midA[i], remaining.get(midA[i]) - 1);
          ops.push({ type: "same", aIndex: start + i, bIndex: start + j });
        } else {
          ops.push({ type: "removed", aIndex: start + i, bIndex: -1 });
        }
      }
      for (let j = 0; j < midB.length; j++) {
        if (!usedB[j]) ops.push({ type: "added", aIndex: -1, bIndex: start + j });
      }
    } else {
      // 动态规划 LCS。dp[i*(m+1)+j] = midA 前 i 个与 midB 前 j 个的 LCS 长度。
      const n = midA.length, m = midB.length;
      const dp = new Uint32Array((n + 1) * (m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i * (m + 1) + j] = midA[i] === midB[j]
            ? dp[(i + 1) * (m + 1) + j + 1] + 1
            : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
        }
      }
      // 回溯：平局时优先 removed，使替换处呈现「先删后增」。
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (midA[i] === midB[j]) {
          ops.push({ type: "same", aIndex: start + i, bIndex: start + j });
          i++; j++;
        } else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) {
          ops.push({ type: "removed", aIndex: start + i, bIndex: -1 });
          i++;
        } else {
          ops.push({ type: "added", aIndex: -1, bIndex: start + j });
          j++;
        }
      }
      while (i < n) { ops.push({ type: "removed", aIndex: start + i, bIndex: -1 }); i++; }
      while (j < m) { ops.push({ type: "added", aIndex: -1, bIndex: start + j }); j++; }
    }

    for (let i = endA, j = endB; i < a.length; i++, j++) {
      ops.push({ type: "same", aIndex: i, bIndex: j });
    }
    return { ops, approximate };
  }

  function diffUnits(a, b, maxCells) {
    const result = lcsOps(a, b, maxCells);
    const parts = [];
    const stats = { added: 0, removed: 0, same: 0, addedChars: 0, removedChars: 0 };
    for (const op of result.ops) {
      const text = op.type === "added" ? b[op.bIndex] : a[op.aIndex];
      parts.push({ type: op.type, text });
      stats[op.type]++;
      if (op.type === "added") stats.addedChars += charLen(text);
      else if (op.type === "removed") stats.removedChars += charLen(text);
    }
    return { parts, stats, approximate: result.approximate };
  }

  function maxCellsOf(options, fallback) {
    const v = options ? numOr(options.maxCells, NaN) : NaN;
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  }

  /* ================================================================
   * 三种粒度的 diff
   * ================================================================ */

  function diffParagraphs(beforeText, afterText, options) {
    return diffUnits(
      splitParagraphs(beforeText),
      splitParagraphs(afterText),
      maxCellsOf(options, DEFAULT_MAX_PARAGRAPH_CELLS)
    );
  }

  function diffLines(beforeText, afterText, options) {
    return diffUnits(
      splitLines(beforeText),
      splitLines(afterText),
      maxCellsOf(options, DEFAULT_MAX_LINE_CELLS)
    );
  }

  function diffWords(beforeText, afterText, options) {
    return diffUnits(
      tokenizeWords(beforeText),
      tokenizeWords(afterText),
      maxCellsOf(options, DEFAULT_MAX_WORD_CELLS)
    );
  }

  /* ================================================================
   * 相似度
   * ================================================================ */

  function paragraphJaccard(aParas, bParas) {
    const setA = new Set(aParas), setB = new Set(bParas);
    if (setA.size === 0 && setB.size === 0) return 1;
    if (setA.size === 0 || setB.size === 0) return 0;
    let inter = 0;
    for (const p of setA) if (setB.has(p)) inter++;
    return inter / (setA.size + setB.size - inter);
  }

  // 去空白后的码点序列。
  function compactChars(text) {
    return Array.from(toStr(text).replace(/\s+/g, ""));
  }

  function ngramCounts(chars, n) {
    const counts = new Map();
    for (let i = 0; i + n <= chars.length; i++) {
      const gram = chars.slice(i, i + n).join("");
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
    return counts;
  }

  function charDice(aText, bText) {
    const a = compactChars(aText), b = compactChars(bText);
    if (a.length === 0 && b.length === 0) return 1;
    if (a.length === 0 || b.length === 0) return 0;
    // 任一边不足 2 码点时二元组为空，退化为单码点多重集 Dice。
    const n = Math.min(a.length, b.length) < 2 ? 1 : 2;
    const countsA = ngramCounts(a, n), countsB = ngramCounts(b, n);
    let inter = 0, totalA = 0, totalB = 0;
    for (const c of countsA.values()) totalA += c;
    for (const c of countsB.values()) totalB += c;
    for (const entry of countsA) {
      const inB = countsB.get(entry[0]) || 0;
      inter += Math.min(entry[1], inB);
    }
    return (2 * inter) / (totalA + totalB);
  }

  function similarityDetail(a, b, options) {
    const weight = options ? numOr(options.paragraphWeight, DEFAULT_PARAGRAPH_WEIGHT) : DEFAULT_PARAGRAPH_WEIGHT;
    const w = Math.min(1, Math.max(0, weight));
    const jaccard = paragraphJaccard(splitParagraphs(a), splitParagraphs(b));
    const dice = charDice(a, b);
    const score = Math.min(1, Math.max(0, w * jaccard + (1 - w) * dice));
    return { score, paragraphJaccard: jaccard, charDice: dice, paragraphWeight: w };
  }

  function similarity(a, b, options) {
    return similarityDetail(a, b, options).score;
  }

  /* ================================================================
   * 三方合并（段落级 diff3）
   * ================================================================ */

  function seqEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // base 下标 -> side 下标 的对齐表（仅 same）；approximate 时返回 null。
  function matchMap(base, side, maxCells) {
    const result = lcsOps(base, side, maxCells);
    if (result.approximate) return null;
    const map = new Map();
    for (const op of result.ops) {
      if (op.type === "same") map.set(op.aIndex, op.bIndex);
    }
    return map;
  }

  function mergeTexts(baseText, mineText, theirsText, options) {
    const opts = options || {};
    const maxCells = maxCellsOf(opts, DEFAULT_MAX_PARAGRAPH_CELLS);
    const mineLabel = toStr(opts.mineLabel) || "我的版本";
    const theirsLabel = toStr(opts.theirsLabel) || "对方版本";

    const base = splitParagraphs(baseText);
    const mine = splitParagraphs(mineText);
    const theirs = splitParagraphs(theirsText);

    const mineMatch = matchMap(base, mine, maxCells);
    const theirsMatch = matchMap(base, theirs, maxCells);

    // 块列表：{ base: [], mine: [], theirs: [] }，稳定锚点单独成块（三边同段）。
    const chunks = [];
    let approximate = false;
    if (mineMatch === null || theirsMatch === null) {
      // 超限不做近似合并：整篇一个块，一方未改取另一方，双方都改则整篇冲突。
      approximate = true;
      chunks.push({ base, mine, theirs });
    } else {
      let bi = 0, mi = 0, ti = 0;
      // 末尾加一个哨兵锚点（base.length），把尾部块也收进来。
      const anchors = [];
      for (let i = 0; i < base.length; i++) {
        if (mineMatch.has(i) && theirsMatch.has(i)) anchors.push(i);
      }
      anchors.push(base.length);
      for (const anchor of anchors) {
        const mEnd = anchor === base.length ? mine.length : mineMatch.get(anchor);
        const tEnd = anchor === base.length ? theirs.length : theirsMatch.get(anchor);
        if (anchor > bi || mEnd > mi || tEnd > ti) {
          chunks.push({
            base: base.slice(bi, anchor),
            mine: mine.slice(mi, mEnd),
            theirs: theirs.slice(ti, tEnd),
          });
        }
        if (anchor < base.length) {
          chunks.push({ base: [base[anchor]], mine: [base[anchor]], theirs: [base[anchor]] });
          bi = anchor + 1; mi = mEnd + 1; ti = tEnd + 1;
        }
      }
    }

    const parts = [];
    const conflicts = [];
    const mergedBlocks = [];
    let paragraphCount = 0;

    for (const chunk of chunks) {
      let chosen = null;
      if (seqEqual(chunk.mine, chunk.base)) chosen = chunk.theirs;
      else if (seqEqual(chunk.theirs, chunk.base)) chosen = chunk.mine;
      else if (seqEqual(chunk.mine, chunk.theirs)) chosen = chunk.mine;

      if (chosen !== null) {
        for (const text of chosen) {
          parts.push({ conflict: false, text });
          mergedBlocks.push(text);
          paragraphCount++;
        }
      } else {
        const conflict = {
          conflict: true,
          index: parts.length,
          base: chunk.base.join("\n\n"),
          mine: chunk.mine.join("\n\n"),
          theirs: chunk.theirs.join("\n\n"),
        };
        parts.push(conflict);
        conflicts.push(conflict);
        mergedBlocks.push(
          "<<<<<<< " + mineLabel +
          (conflict.mine ? "\n" + conflict.mine : "") +
          "\n=======" +
          (conflict.theirs ? "\n" + conflict.theirs : "") +
          "\n>>>>>>> " + theirsLabel
        );
        paragraphCount += Math.max(chunk.mine.length, chunk.theirs.length);
      }
    }

    return {
      merged: mergedBlocks.join("\n\n"),
      conflicts,
      parts,
      approximate,
      stats: { conflictCount: conflicts.length, paragraphCount },
    };
  }

  return {
    diffParagraphs,
    diffLines,
    diffWords,
    similarity,
    similarityDetail,
    mergeTexts,
    splitParagraphs,
    splitLines,
    tokenizeWords,
    DEFAULTS: Object.freeze({
      maxParagraphCells: DEFAULT_MAX_PARAGRAPH_CELLS,
      maxLineCells: DEFAULT_MAX_LINE_CELLS,
      maxWordCells: DEFAULT_MAX_WORD_CELLS,
      paragraphWeight: DEFAULT_PARAGRAPH_WEIGHT,
    }),
  };
});
