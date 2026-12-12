"use strict";
/*
 * 墨间 · 全书搜索 / 替换预览 / 高亮分段纯函数模块（search-tools）
 * 浏览器中挂到 window.MojianSearchTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，不修改入参，
 * 非法入参一律容忍（返回空结果），不抛错。文案为简体中文。
 *
 * 约定（与 app 其它模块一致）：
 * - 已删章节 = chapter.trashed 为真值，一律跳过；chapterIndex 始终是原 chapters 数组下标，
 *   方便 UI 跳章定位（被跳过的章节不会出现在结果里，结果仍按书序）。
 * - 章节字段：title 标题、content 正文、outline 章纲、summary 摘要；
 *   设定卡 notes = [{ id?, type, title, content }]。
 * - 字数口径与 core.js 一致：去掉全部空白后的字符数（replacePreview 的 wordDelta 用此口径）。
 *
 * 与 core.js 的分工（不重复其函数名）：
 * - core.countMatches / core.findReplace 是简单版：字面量匹配、只看正文 content，
 *   findReplace 真正产出替换后的章节数组，实际全书替换应走现有查找替换 + 快照流程，
 *   以便可撤销 / 可回滚。
 * - 本模块是增强版「只读」搜索层：多关键词与 / 或、正则、英文大小写与整词、
 *   标题 / 章纲 / 摘要字段、命中上下文与上限、设定卡搜索、高亮分段、搜索历史。
 *   replacePreview 只做预览统计（命中数、字数变化、示例），绝不改数据，
 *   确认替换时仍应调用 core.findReplace 并走快照流程。
 *
 * 查询口径：
 * - 普通模式：query 按空白拆成关键词（单个词即普通子串搜索；含空格即多关键词，
 *   故普通模式不支持带空格的短语精确匹配，需要短语时可用正则模式）。
 *   options.mode 'and'（默认）= 章节级与：每个关键词都须在该章被纳入的字段中出现，
 *   章节才入选，命中按词列出（hit.keyword 标明来自哪个词）；
 *   'or' = 任一关键词命中即入选。重复关键词去重，不重复计数。
 * - 正则模式 options.regex=true：query 整体作为一个正则（不拆词），
 *   非法正则返回 { error: '正则表达式无效', results: [] }（searchBook），不抛错。
 * - caseSensitive 默认 false（中文不受影响）；wholeWord 只对英文单词字符
 *   [A-Za-z0-9_] 的边缘加边界，中文关键词不受 wholeWord 影响。
 * - 防灾难性回溯（JS 正则无超时机制，只能做缓解，不能保证）：
 *   正则长度上限、嵌套量词等高风险写法直接拒绝、单个字段扫描长度上限、
 *   全书累计扫描长度上限、命中数上限。超限时 truncated=true（或返回 error）。
 *
 * API：
 * searchBook(chapters, query, options?) ->
 *   { totalHits, chapterCount, truncated, results: [{ chapterIndex, chapterTitle,
 *     hits: [{ field: 'title'|'content'|'outline'|'summary', index, match, before, after, keyword? }] }] }
 *   totalHits / chapterCount 只统计实际返回的命中 / 章节；truncated=true 表示还有命中被上限截掉。
 *   options: mode, regex, caseSensitive, wholeWord, includeTitle（默认 true）、
 *     includeOutline（默认 false，同时纳入 outline 与 summary；includeSummary 可单独覆盖）、
 *     includeContent（默认 true）、contextLength（默认 30）、
 *     maxHitsPerChapter（默认 50）、maxTotalHits（默认 500）。
 * searchNotes(notes, query, options?) ->
 *   [{ noteId, title, type, hits: [{ field: 'title'|'content'|'type', index, match, before, after, keyword? }] }]
 *   口径同 searchBook（and 为设定卡级与）；上限可用 maxHitsPerNote（或 maxHitsPerChapter）/ maxTotalHits。
 *   空查询 / 非法正则返回 []。
 * replacePreview(chapters, find, replace, options?) ->
 *   { totalHits, chapterCount, truncated, chapters: [{ chapterIndex, chapterTitle,
 *     hits（命中数）, wordDelta, sample: { before, after } }] }
 *   只预览正文 content（与 core.findReplace 的替换范围一致）；find 是单个字面量或正则，
 *   不拆多关键词。字面量模式下 replace 按原文插入（$ 不展开）；正则模式下支持
 *   $$、$&、$`、$'、$1..$99、$<name> 展开，与 String.replace 一致。
 *   options: regex, caseSensitive, wholeWord, contextLength（默认 30）。
 * highlightSegments(text, query, options?) -> [{ text, hit }]
 *   按命中切段供 UI 高亮，拼接各段 text 保证还原原文；多关键词高亮全部词的并集
 *   （mode 不影响高亮），重叠命中合并，零宽正则命中不高亮。
 *   空查询 / 非法正则返回单段 [{ text, hit: false }]（空文本返回 []）。
 * pushSearchHistory(history, query, max=20) -> 新数组（去重置顶、截断，不改入参）
 * clearSearchHistory() -> []
 * SEARCH_LIMITS 常量（各项上限，供 UI 提示）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianSearchTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const SEARCH_LIMITS = {
    maxKeywords: 20,            // 多关键词最多取前 20 个词
    maxRegexLength: 500,        // 正则模式 query 长度上限
    maxRegexTextLength: 100000, // 正则模式单个字段最多扫描的字数
    maxRegexScanTotal: 2000000, // 正则模式一次搜索全书累计扫描字数上限
    maxContextLength: 500,
    maxHitsCap: 10000,          // maxHitsPerChapter / maxTotalHits 的硬上限
    maxHighlightHits: 5000,     // 高亮最多切出的命中段数
    maxReplaceHitsPerChapter: 200000 // 替换预览单章计数迭代上限（防零宽正则死循环式膨胀）
  };

  const FIELD_ORDER = { title: 0, content: 1, outline: 2, summary: 3, type: 4 };

  /* ---------- 基础工具 ---------- */
  function str(v) { return v == null ? "" : String(v); }
  function isObj(v) { return !!v && typeof v === "object"; }
  function optsOf(options) { return isObj(options) ? options : {}; }
  // 整数选项：非法（非有限数）回落默认值；合法则取整并夹到 [min, max]。
  function intOpt(value, def, min, max) {
    const n = Number(value);
    if (value == null || !Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }
  // 与 core.wordCount 同口径：去掉全部空白后计字符数。
  function wordCount(text) { return str(text).replace(/\s/g, "").length; }
  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  const WORD_CHAR = /[A-Za-z0-9_]/;

  /*
   * 高风险正则启发式检测（缓解灾难性回溯，非完备判定）：
   * - 嵌套量词：(a+)+、(\w+\s?)*、(a*)* 这类「组内有量词、组外又被量词修饰」；
   * - 连续的 .* / .+ 重复：.*.*、.+.+ 这类重叠贪婪。
   * 命中则拒绝执行，返回 error，避免页面卡死；正常写法（(ab)+、a{2,3}、\d+）不受影响。
   */
  function isRiskyRegex(pattern) {
    if (/(\.\*){2,}|(\.\+){2,}/.test(pattern)) return true;
    // 扫描每个 '(' 开始的组：组内（不含嵌套组内部）出现 + * {n,} 且组后紧跟 + * {n,}。
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i] === "\\") { i++; continue; }
      if (pattern[i] !== "(") continue;
      let depth = 0, innerQuantifier = false, j = i;
      for (; j < pattern.length; j++) {
        const c = pattern[j];
        if (c === "\\") { j++; continue; }
        if (c === "(") depth++;
        else if (c === ")") { depth--; if (depth === 0) break; }
        else if (depth === 1 && (c === "+" || c === "*" || (c === "{" && /^\{\d+(,\d*)?\}/.test(pattern.slice(j))))) {
          innerQuantifier = true;
        }
      }
      if (j >= pattern.length) break; // 括号不配平，交给 RegExp 构造报错
      if (!innerQuantifier) continue;
      const after = pattern.slice(j + 1);
      if (/^[+*]/.test(after) || /^\{\d+(,\d*)?\}/.test(after)) return true;
    }
    return false;
  }

  /*
   * 把 query 编译成匹配器列表 [{ keyword?, regex }]。
   * 返回 { matchers, keywords, isRegex, error? , empty? }。
   * literalAsWhole=true 时不拆词（replacePreview 的 find 用）。
   */
  function buildMatchers(query, options, literalAsWhole) {
    const q = str(query);
    if (!q.trim()) return { matchers: [], keywords: [], isRegex: !!options.regex, empty: true };
    const flags = "g" + (options.caseSensitive ? "" : "i");

    if (options.regex) {
      if (q.length > SEARCH_LIMITS.maxRegexLength) {
        return { matchers: [], keywords: [], isRegex: true, error: "正则表达式过长" };
      }
      if (isRiskyRegex(q)) {
        return { matchers: [], keywords: [], isRegex: true, error: "正则表达式过于复杂" };
      }
      // wholeWord：用前后断言包住整体（非捕获组不改变 $1 等分组编号）。
      const pattern = options.wholeWord
        ? "(?<![A-Za-z0-9_])(?:" + q + ")(?![A-Za-z0-9_])"
        : q;
      try {
        return { matchers: [{ regex: new RegExp(pattern, flags) }], keywords: [], isRegex: true };
      } catch (e) {
        return { matchers: [], keywords: [], isRegex: true, error: "正则表达式无效" };
      }
    }

    let keywords = literalAsWhole ? [q] : q.trim().split(/\s+/).filter(Boolean);
    // 去重（不区分大小写时按小写去重），保留首次出现顺序，并截断词数。
    const seen = new Set();
    keywords = keywords.filter(k => {
      const key = options.caseSensitive ? k : k.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, SEARCH_LIMITS.maxKeywords);

    const matchers = keywords.map(keyword => {
      let pattern = escapeRegExp(keyword);
      if (options.wholeWord) {
        // 只在边缘是英文单词字符时加边界，避免 \b 误伤中文关键词。
        if (WORD_CHAR.test(keyword[0])) pattern = "(?<![A-Za-z0-9_])" + pattern;
        if (WORD_CHAR.test(keyword[keyword.length - 1])) pattern = pattern + "(?![A-Za-z0-9_])";
      }
      return { keyword, regex: new RegExp(pattern, flags) };
    });
    return { matchers, keywords, isRegex: false };
  }

  /*
   * 在一段文本里找命中。每个匹配器最多收集 limitPerMatcher 条（多收集 1 条用于判断截断，
   * 调用方传 cap+1）。正则模式下超长文本只扫描前 maxRegexTextLength 字并标记 scanTruncated。
   * 返回 { hits: [{index, match, keyword?}], scanTruncated, scannedLength }，hits 已按位置排序。
   */
  function findInText(text, built, limitPerMatcher) {
    const raw = str(text);
    let scan = raw, scanTruncated = false;
    if (built.isRegex && raw.length > SEARCH_LIMITS.maxRegexTextLength) {
      scan = raw.slice(0, SEARCH_LIMITS.maxRegexTextLength);
      scanTruncated = true;
    }
    const hits = [];
    for (const matcher of built.matchers) {
      const re = matcher.regex;
      re.lastIndex = 0;
      let collected = 0, m;
      while (collected < limitPerMatcher && (m = re.exec(scan)) !== null) {
        const hit = { index: m.index, match: m[0] };
        if (matcher.keyword !== undefined) hit.keyword = matcher.keyword;
        hits.push(hit);
        collected++;
        if (m[0] === "") {
          // 零宽命中：手动推进，避免死循环。
          re.lastIndex++;
          if (re.lastIndex > scan.length) break;
        }
      }
      re.lastIndex = 0;
    }
    hits.sort((a, b) => a.index - b.index || b.match.length - a.match.length);
    return { hits, scanTruncated, scannedLength: scan.length };
  }

  function withContext(text, hit, field, contextLength) {
    const out = {
      field,
      index: hit.index,
      match: hit.match,
      before: text.slice(Math.max(0, hit.index - contextLength), hit.index),
      after: text.slice(hit.index + hit.match.length, hit.index + hit.match.length + contextLength)
    };
    if (hit.keyword !== undefined) out.keyword = hit.keyword;
    return out;
  }

  function normalizeSearchOptions(options) {
    const o = optsOf(options);
    return {
      mode: o.mode === "or" ? "or" : "and",
      regex: !!o.regex,
      caseSensitive: !!o.caseSensitive,
      wholeWord: !!o.wholeWord,
      includeTitle: o.includeTitle !== false,
      includeContent: o.includeContent !== false,
      includeOutline: !!o.includeOutline,
      includeSummary: o.includeSummary !== undefined ? !!o.includeSummary : !!o.includeOutline,
      contextLength: intOpt(o.contextLength, 30, 0, SEARCH_LIMITS.maxContextLength),
      maxHitsPerChapter: intOpt(o.maxHitsPerChapter, 50, 0, SEARCH_LIMITS.maxHitsCap),
      maxHitsPerNote: intOpt(
        o.maxHitsPerNote !== undefined ? o.maxHitsPerNote : o.maxHitsPerChapter,
        50, 0, SEARCH_LIMITS.maxHitsCap),
      maxTotalHits: intOpt(o.maxTotalHits, 500, 0, SEARCH_LIMITS.maxHitsCap)
    };
  }

  // and 模式：每个关键词都须在已收集命中中出现（收集上限 >=1 时，出现过就至少收集到一条）。
  function passesMode(hits, built, mode) {
    if (!hits.length) return false;
    if (built.isRegex || built.keywords.length <= 1 || mode === "or") return true;
    const present = new Set(hits.map(h => h.keyword));
    return built.keywords.every(k => present.has(k));
  }

  function sortHits(hits) {
    hits.sort((a, b) =>
      (FIELD_ORDER[a.field] - FIELD_ORDER[b.field]) ||
      (a.index - b.index) ||
      (b.match.length - a.match.length));
    return hits;
  }

  /* ---------- 1. 全书搜索 ---------- */
  function searchBook(chapters, query, options) {
    const o = normalizeSearchOptions(options);
    const built = buildMatchers(query, o, false);
    const empty = { totalHits: 0, chapterCount: 0, truncated: false, results: [] };
    if (built.empty) return empty;
    if (built.error) return { error: built.error, totalHits: 0, chapterCount: 0, truncated: false, results: [] };

    const list = Array.isArray(chapters) ? chapters : [];
    const fields = [];
    if (o.includeTitle) fields.push("title");
    if (o.includeContent) fields.push("content");
    if (o.includeOutline) fields.push("outline");
    if (o.includeSummary) fields.push("summary");

    // 先逐章收集（每章已按 maxHitsPerChapter 截断），再统一应用全书上限，
    // 这样 truncated 能准确表示「确有命中被截掉」，而非仅是刚好达到上限。
    const perChapter = [];
    let truncated = false;
    let regexScannedTotal = 0;
    let collectedHits = 0; // 已收集（每章截断后）的命中数，超过全书上限即可停扫
    for (let i = 0; i < list.length; i++) {
      const chapter = list[i];
      if (!isObj(chapter) || chapter.trashed) continue;
      if (built.isRegex && regexScannedTotal >= SEARCH_LIMITS.maxRegexScanTotal) {
        // 累计扫描超限：后续章节不再扫描，若其纳入字段非空则视为可能有命中被截。
        if (fields.some(f => str(chapter[f]).length > 0)) truncated = true;
        continue;
      }
      const hits = [];
      let chapterTruncated = false;
      for (const field of fields) {
        const text = str(chapter[field]);
        if (!text) continue;
        const found = findInText(text, built, o.maxHitsPerChapter + 1);
        regexScannedTotal += found.scannedLength;
        if (found.scanTruncated) chapterTruncated = true;
        for (const h of found.hits) hits.push(withContext(text, h, field, o.contextLength));
      }
      if (!passesMode(hits, built, o.mode)) continue;
      sortHits(hits);
      if (hits.length > o.maxHitsPerChapter) chapterTruncated = true;
      const keptHits = hits.slice(0, o.maxHitsPerChapter);
      perChapter.push({
        chapterIndex: i,
        chapterTitle: str(chapter.title),
        hits: keptHits,
        chapterTruncated: chapterTruncated || keptHits.length < hits.length
      });
      collectedHits += keptHits.length;
      // 已确知有命中会被全书上限截掉时无需再扫后续章节。
      if (collectedHits > o.maxTotalHits) { truncated = true; break; }
    }

    const results = [];
    let totalHits = 0;
    for (const entry of perChapter) {
      if (totalHits >= o.maxTotalHits) {
        if (entry.hits.length) truncated = true;
        continue;
      }
      const room = o.maxTotalHits - totalHits;
      const kept = entry.hits.slice(0, room);
      if (kept.length < entry.hits.length) truncated = true;
      if (entry.chapterTruncated) truncated = true;
      if (!kept.length) continue;
      results.push({ chapterIndex: entry.chapterIndex, chapterTitle: entry.chapterTitle, hits: kept });
      totalHits += kept.length;
    }
    return { totalHits, chapterCount: results.length, truncated, results };
  }

  /* ---------- 2. 设定卡搜索 ---------- */
  function searchNotes(notes, query, options) {
    const o = normalizeSearchOptions(options);
    const built = buildMatchers(query, o, false);
    if (built.empty || built.error) return [];
    const list = Array.isArray(notes) ? notes : [];
    const fields = ["title", "content", "type"];
    const out = [];
    let totalHits = 0;
    let regexScannedTotal = 0;
    for (const note of list) {
      if (!isObj(note) || note.trashed) continue;
      if (totalHits >= o.maxTotalHits) break;
      if (built.isRegex && regexScannedTotal >= SEARCH_LIMITS.maxRegexScanTotal) break;
      const hits = [];
      for (const field of fields) {
        const text = str(note[field]);
        if (!text) continue;
        const found = findInText(text, built, o.maxHitsPerNote + 1);
        regexScannedTotal += found.scannedLength;
        for (const h of found.hits) hits.push(withContext(text, h, field, o.contextLength));
      }
      if (!passesMode(hits, built, o.mode)) continue;
      sortHits(hits);
      const kept = hits.slice(0, Math.min(o.maxHitsPerNote, o.maxTotalHits - totalHits));
      if (!kept.length) continue;
      out.push({
        noteId: note.id !== undefined ? note.id : null,
        title: str(note.title),
        type: str(note.type),
        hits: kept
      });
      totalHits += kept.length;
    }
    return out;
  }

  /* ---------- 3. 全书替换预览（只统计，不改数据） ---------- */
  // 按 String.replace 的规则展开正则替换模板（$$ $& $` $' $n $nn $<name>）。
  function expandReplacement(template, m, text) {
    return template.replace(/\$(\$|&|`|'|<[^>]*>|\d{1,2})/g, (whole, token) => {
      if (token === "$") return "$";
      if (token === "&") return m[0];
      if (token === "`") return text.slice(0, m.index);
      if (token === "'") return text.slice(m.index + m[0].length);
      if (token[0] === "<") {
        const name = token.slice(1, -1);
        return m.groups && m.groups[name] !== undefined ? m.groups[name] : whole;
      }
      const num = Number(token);
      if (num >= 1 && num < m.length && m[num] !== undefined) return m[num];
      // 两位数分组不存在时退回一位数分组（如 $12 在只有 1 个分组时 = $1 + "2"），同原生行为。
      if (token.length === 2) {
        const first = Number(token[0]);
        if (first >= 1 && first < m.length && m[first] !== undefined) return m[first] + token[1];
      }
      return whole;
    });
  }

  function replacePreview(chapters, find, replace, options) {
    const raw = optsOf(options);
    const o = {
      regex: !!raw.regex,
      caseSensitive: !!raw.caseSensitive,
      wholeWord: !!raw.wholeWord,
      contextLength: intOpt(raw.contextLength, 30, 0, SEARCH_LIMITS.maxContextLength)
    };
    const replacement = str(replace);
    // find 不拆多关键词；空 find 直接返回空预览。
    const built = buildMatchers(find, o, true);
    if (built.empty) return { totalHits: 0, chapterCount: 0, truncated: false, chapters: [] };
    if (built.error) return { error: built.error, totalHits: 0, chapterCount: 0, truncated: false, chapters: [] };

    const list = Array.isArray(chapters) ? chapters : [];
    const matcher = built.matchers[0];
    const out = [];
    let totalHits = 0;
    let truncated = false;
    let regexScannedTotal = 0;

    for (let i = 0; i < list.length; i++) {
      const chapter = list[i];
      if (!isObj(chapter) || chapter.trashed) continue;
      const content = str(chapter.content);
      if (!content) continue;
      if (built.isRegex && regexScannedTotal >= SEARCH_LIMITS.maxRegexScanTotal) {
        truncated = true;
        continue;
      }
      let scan = content;
      if (built.isRegex && content.length > SEARCH_LIMITS.maxRegexTextLength) {
        scan = content.slice(0, SEARCH_LIMITS.maxRegexTextLength);
        truncated = true;
      }
      regexScannedTotal += scan.length;

      // 计数并记录首个命中（供示例）；不保存全部命中，单章迭代设上限防膨胀。
      const re = matcher.regex;
      re.lastIndex = 0;
      let hits = 0, first = null, m;
      while ((m = re.exec(scan)) !== null) {
        if (!first) {
          first = {
            index: m.index,
            match: m[0],
            expanded: built.isRegex ? expandReplacement(replacement, m, scan) : replacement
          };
        }
        hits++;
        if (hits >= SEARCH_LIMITS.maxReplaceHitsPerChapter) { truncated = true; break; }
        if (m[0] === "") {
          re.lastIndex++;
          if (re.lastIndex > scan.length) break;
        }
      }
      re.lastIndex = 0;
      if (!hits) continue;

      // 字数变化：真正构造替换后文本再按字数口径相减（仅扫描范围内的部分参与替换）。
      let replacedScan;
      if (built.isRegex) {
        replacedScan = scan.replace(re, replacement);
      } else {
        // 字面量模式用函数返回替换串，避免 $ 被当作模板展开（与 core.split/join 口径一致）。
        replacedScan = scan.replace(re, () => replacement);
      }
      re.lastIndex = 0;
      const wordDelta = wordCount(replacedScan) - wordCount(scan);

      const beforeCtx = scan.slice(Math.max(0, first.index - o.contextLength), first.index);
      const afterCtx = scan.slice(
        first.index + first.match.length,
        first.index + first.match.length + o.contextLength);
      out.push({
        chapterIndex: i,
        chapterTitle: str(chapter.title),
        hits,
        wordDelta,
        sample: {
          before: beforeCtx + first.match + afterCtx,
          after: beforeCtx + first.expanded + afterCtx
        }
      });
      totalHits += hits;
    }
    return { totalHits, chapterCount: out.length, truncated, chapters: out };
  }

  /* ---------- 4. 高亮分段 ---------- */
  function highlightSegments(text, query, options) {
    const raw = str(text);
    if (!raw) return [];
    const o = normalizeSearchOptions(options);
    const built = buildMatchers(query, o, false);
    if (built.empty || built.error) return [{ text: raw, hit: false }];

    const found = findInText(raw, built, SEARCH_LIMITS.maxHighlightHits + 1);
    // 零宽命中无法高亮，跳过；其余区间按位置合并重叠 / 相邻段。
    const intervals = found.hits
      .filter(h => h.match.length > 0)
      .map(h => [h.index, h.index + h.match.length])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .slice(0, SEARCH_LIMITS.maxHighlightHits);
    if (!intervals.length) return [{ text: raw, hit: false }];

    const merged = [];
    for (const [start, end] of intervals) {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    const segments = [];
    let pos = 0;
    for (const [start, end] of merged) {
      if (start > pos) segments.push({ text: raw.slice(pos, start), hit: false });
      segments.push({ text: raw.slice(start, end), hit: true });
      pos = end;
    }
    if (pos < raw.length) segments.push({ text: raw.slice(pos), hit: false });
    return segments;
  }

  /* ---------- 5. 搜索历史（纯数据） ---------- */
  function pushSearchHistory(history, query, max) {
    const limit = intOpt(max, 20, 0, 1000);
    const q = str(query).trim();
    const prev = Array.isArray(history) ? history : [];
    const cleaned = [];
    const seen = new Set();
    for (const item of prev) {
      if (typeof item !== "string") continue;
      const v = item.trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      cleaned.push(v);
    }
    if (!q) return cleaned.slice(0, limit);
    return [q].concat(cleaned.filter(v => v !== q)).slice(0, limit);
  }

  function clearSearchHistory() { return []; }

  return {
    searchBook,
    searchNotes,
    replacePreview,
    highlightSegments,
    pushSearchHistory,
    clearSearchHistory,
    SEARCH_LIMITS
  };
});
