"use strict";
/*
 * 墨间 · 整书阅读工具纯函数模块（reader-tools）
 * 浏览器中挂到 window.MojianReaderTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库；书签只做序列化/校验，存取由调用方负责。
 *
 * 提供：
 *   buildReadingBook(novel)          小说 -> 阅读书（过滤回收站、清洗段落、目录、总字数）
 *   paginateChapter(paragraphs, n)   按字数分页（段落不拆，超长段按句/分句拆）
 *   readingProgress(book, ...)       全书进度百分比 / 已读字数 / 预计剩余分钟
 *   splitForSpeech(text, maxLen)     朗读分句（供 speechSynthesis 逐句朗读）
 *   bookmarkKey / serializeBookmark / parseBookmark   阅读书签
 *   searchInBook(book, query)        全书查找（大小写不敏感）
 *
 * 计数口径：
 *   - words / chars 与 core.js 的 wordCount 一致：去掉所有空白（\s，含全角空格）
 *     后计 UTF-16 长度，中文每字计 1。这样阅读模式的总字数与编辑器显示一致。
 *   - splitForSpeech 的 maxLen 是例外：它约束的是交给 speechSynthesis 的
 *     原始字符串长度（含空格标点），保证每句 .length <= maxLen，避免长文本被截断
 *     （单个码点本身就超过 maxLen 时除外，例如 maxLen=1 时的 emoji）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianReaderTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }

  function numOr(v, fallback) {
    const n = typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : fallback;
  }

  // 与 core.js wordCount 同口径：去空白后计长。
  function countWords(text) {
    return toStr(text).replace(/\s/g, "").length;
  }

  const DEFAULT_CHARS_PER_PAGE = 800;
  const DEFAULT_WORDS_PER_MINUTE = 400;
  const DEFAULT_SPEECH_MAX_LEN = 180;
  const SPEECH_SHORT_LEN = 12; // 朗读时短于此长度的句子尽量与相邻句合并
  const DEFAULT_MAX_SNIPPETS = 3;
  const DEFAULT_SNIPPET_CONTEXT = 20;

  /* ================================================================
   * 句子 / 分句切分（paginateChapter 与 splitForSpeech 共用）
   * ================================================================
   * 句末标点：。！？!?；;… 以及英文句号 .（小数 3.14、域名 example.com 中的
   * 点不切；点后紧跟字母数字也不切）。连续句末标点（？！、……、。。。）归同一句，
   * 紧跟的闭合引号/括号（」』”’"'）)】》〉）也归入本句，所以对话
   * 「你来了吗？」他问。 会切成「你来了吗？」与「他问。」两句。
   * 换行视为句子边界（段落结束即使没有标点也断句）。
   * 返回的句子已去除首尾空白，空句丢弃。
   */
  const SENTENCE_ENDERS = "。！？!?；;…";
  const CLOSERS = "」』”’\"'）)】》〉〕］]｝}";

  function splitSentences(text) {
    const s = toStr(text).replace(/\r\n?/g, "\n");
    const out = [];
    let start = 0;
    function push(end) {
      const piece = s.slice(start, end).trim();
      if (piece) out.push(piece);
    }
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\n") {
        push(i);
        i += 1;
        start = i;
        continue;
      }
      const isDot = ch === ".";
      if (SENTENCE_ENDERS.indexOf(ch) === -1 && !isDot) { i += 1; continue; }
      if (isDot) {
        const prev = i > 0 ? s[i - 1] : "";
        const next = i + 1 < s.length ? s[i + 1] : "";
        // 小数点 / 域名 / 缩写内部的点不切：点后紧跟字母或数字。
        if (/[0-9A-Za-z]/.test(next)) { i += 1; continue; }
        if (/[0-9]/.test(prev) && next === ".") { /* 省略号 .. 继续走切分 */ }
      }
      // 吞掉连续句末标点（？！、……、... 等）。
      let j = i + 1;
      while (j < s.length && (SENTENCE_ENDERS.indexOf(s[j]) !== -1 || s[j] === ".")) j += 1;
      // 吞掉紧跟的闭合引号/括号。
      while (j < s.length && CLOSERS.indexOf(s[j]) !== -1) j += 1;
      push(j);
      i = j;
      start = j;
    }
    push(s.length);
    return out;
  }

  /*
   * 按分句标点（，、：:, 及破折号 ——）切分，标点保留在前一段末尾。
   * 用于超长句的二次切分。返回片段已去首尾空白。
   */
  const CLAUSE_DELIMS = "，、：:,";
  function splitClauses(text) {
    const s = toStr(text);
    const out = [];
    let start = 0;
    let i = 0;
    function push(end) {
      const piece = s.slice(start, end).trim();
      if (piece) out.push(piece);
    }
    while (i < s.length) {
      const ch = s[i];
      if (CLAUSE_DELIMS.indexOf(ch) !== -1) {
        // 英文逗号/冒号后紧跟数字（如 1,000、12:30）不切。
        const next = i + 1 < s.length ? s[i + 1] : "";
        if ((ch === "," || ch === ":") && /[0-9]/.test(next)) { i += 1; continue; }
        push(i + 1);
        i += 1;
        start = i;
        continue;
      }
      if (ch === "—") {
        let j = i + 1;
        while (j < s.length && s[j] === "—") j += 1;
        push(j);
        i = j;
        start = j;
        continue;
      }
      i += 1;
    }
    push(s.length);
    return out;
  }

  // 按原始字符串长度硬切（朗读用）：不拆代理对，每片 .length <= limit
  // （单个码点本身超限时该片只能超限，保证能推进）。
  function hardSplitByLength(text, limit) {
    const out = [];
    let cur = "";
    for (const cp of toStr(text)) { // 按码点迭代，emoji 不拆开
      if (cur && cur.length + cp.length > limit) {
        out.push(cur);
        cur = cp;
      } else {
        cur += cp;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  // 按去空白字数硬切（分页用）：每片 countWords <= limit，空白不占额度但保留。
  function hardSplitByWords(text, limit) {
    const out = [];
    let cur = "";
    let curWords = 0;
    for (const cp of toStr(text)) {
      const w = /\s/.test(cp) ? 0 : cp.length;
      if (cur && curWords + w > limit) {
        const piece = cur.trim();
        if (piece) out.push(piece);
        cur = /\s/.test(cp) ? "" : cp; // 片首空白丢弃
        curWords = /\s/.test(cp) ? 0 : w;
      } else {
        cur += cp;
        curWords += w;
      }
    }
    const piece = cur.trim();
    if (piece) out.push(piece);
    return out;
  }

  /* ================================================================
   * 1. buildReadingBook：小说 -> 阅读书
   * ================================================================
   * novel = { title, chapters: [{ id, title, content, status, trashed }] }
   * 返回 {
   *   title,                                   // 空标题回退「未命名」
   *   chapters: [{ id, title, paragraphs, words }],
   *   totalWords,
   *   toc: [{ index, title, words }],          // index 是过滤后的章节下标
   * }
   * - trashed 为真值的章节（回收站）不进入阅读书；非对象章节跳过。
   * - 段落清洗：统一换行、去掉空行（纯空白行）、去掉行尾空白；
   *   段首原样保留（作者写的全角空格缩进「　　」不剥掉，渲染时照常缩进）。
   * - 章节标题去首尾空白，空标题回退「未命名章节」；字数只计正文，不计标题。
   * - id 原样保留（字符串/数字）；缺失或其它类型记为 null。
   */
  function cleanParagraphs(content) {
    return toStr(content)
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map(line => line.replace(/\s+$/, "")) // 去行尾空白，保留段首
      .filter(line => line.trim() !== "");
  }

  function chapterTitle(ch) {
    return toStr(ch && ch.title).trim() || "未命名章节";
  }

  function buildReadingBook(novel) {
    const n = novel && typeof novel === "object" ? novel : {};
    const rawChapters = Array.isArray(n.chapters) ? n.chapters : [];
    const chapters = [];
    for (const ch of rawChapters) {
      if (!ch || typeof ch !== "object" || ch.trashed) continue;
      const paragraphs = cleanParagraphs(ch.content);
      const words = paragraphs.reduce((sum, p) => sum + countWords(p), 0);
      chapters.push({
        id: (typeof ch.id === "string" || typeof ch.id === "number") ? ch.id : null,
        title: chapterTitle(ch),
        paragraphs,
        words,
      });
    }
    return {
      title: toStr(n.title).trim() || "未命名",
      chapters,
      totalWords: chapters.reduce((sum, c) => sum + c.words, 0),
      toc: chapters.map((c, index) => ({ index, title: c.title, words: c.words })),
    };
  }

  // 容错取章节字数：阅读书章节用 words；原始章节则按 paragraphs/content 现算。
  function chapterWords(ch) {
    if (!ch || typeof ch !== "object") return 0;
    if (Number.isFinite(ch.words) && ch.words >= 0) return Math.floor(ch.words);
    if (Array.isArray(ch.paragraphs)) {
      return ch.paragraphs.reduce((sum, p) => sum + countWords(p), 0);
    }
    return countWords(ch.content);
  }

  function bookChapters(book) {
    if (!book || typeof book !== "object" || !Array.isArray(book.chapters)) return [];
    // 阅读书已过滤 trashed；若误传原始 novel，这里也顺手过滤。
    return book.chapters.filter(ch => ch && typeof ch === "object" && !ch.trashed);
  }

  /* ================================================================
   * 2. paginateChapter：按字数分页
   * ================================================================
   * paginateChapter(paragraphs, charsPerPage = 800)
   *   paragraphs   段落数组（buildReadingBook 的 chapter.paragraphs）；
   *                传字符串则按行拆段；其它类型返回 []。
   *   charsPerPage 每页字数上限（去空白口径）；非法或 <1 回退默认 800。
   * 返回 pages: [{ paragraphs: [...], chars }]，空章返回 []。
   *
   * 规则：
   * - 段落不拆：整段放得下当前页就放，放不下整段移到下一页（贪心装箱）。
   * - 超长段（单段字数 > charsPerPage）才拆：先按句拆，单句仍超限再按
   *   分句标点（，、：——）拆，仍超限最后按字数硬切。拆出的片段作为独立
   *   的 paragraphs 条目参与装箱，第一片保留原段首缩进，其余片不带缩进；
   *   按顺序拼回所有页的 paragraphs 即原文（句间空白可能被去掉）。
   * - 每页 chars 是该页各段去空白字数之和，且恒 <= charsPerPage。
   */
  function splitLongParagraph(paragraph, limit) {
    const indentMatch = paragraph.match(/^\s+/);
    const indent = indentMatch ? indentMatch[0] : "";
    const pieces = [];
    for (const sentence of splitSentences(paragraph)) {
      if (countWords(sentence) <= limit) { pieces.push(sentence); continue; }
      for (const clause of splitClauses(sentence)) {
        if (countWords(clause) <= limit) { pieces.push(clause); continue; }
        for (const hard of hardSplitByWords(clause, limit)) pieces.push(hard);
      }
    }
    if (!pieces.length) return [paragraph];
    if (indent) pieces[0] = indent + pieces[0];
    return pieces;
  }

  function paginateChapter(paragraphs, charsPerPage) {
    const rawLimit = Math.floor(numOr(charsPerPage, DEFAULT_CHARS_PER_PAGE));
    const limit = rawLimit >= 1 ? rawLimit : DEFAULT_CHARS_PER_PAGE;
    const list = typeof paragraphs === "string"
      ? cleanParagraphs(paragraphs)
      : Array.isArray(paragraphs)
        ? paragraphs.map(p => toStr(p).replace(/\s+$/, "")).filter(p => p.trim() !== "")
        : [];
    if (!list.length) return [];

    const fragments = [];
    for (const p of list) {
      if (countWords(p) <= limit) fragments.push(p);
      else fragments.push(...splitLongParagraph(p, limit));
    }

    const pages = [];
    let cur = [];
    let curChars = 0;
    for (const frag of fragments) {
      const w = countWords(frag);
      if (cur.length && curChars + w > limit) {
        pages.push({ paragraphs: cur, chars: curChars });
        cur = [];
        curChars = 0;
      }
      cur.push(frag);
      curChars += w;
    }
    if (cur.length) pages.push({ paragraphs: cur, chars: curChars });
    return pages;
  }

  /* ================================================================
   * 3. readingProgress：全书阅读进度
   * ================================================================
   * readingProgress(book, chapterIndex, pageIndex, pagesInChapter, options?)
   *   book           buildReadingBook 的返回值（也容错原始 novel）
   *   chapterIndex   当前章下标（过滤回收站后的下标，与 toc.index 一致）
   *   pageIndex      当前章内页下标（0 起）
   *   pagesInChapter 当前章总页数（paginateChapter(...).length）
   *   options        { wordsPerMinute = 400 } 或直接传数字（字/分）
   * 返回 { percent, readWords, totalWords, remainingWords,
   *        remainingMinutes, wordsPerMinute, chapterIndex, pageIndex, pagesInChapter }
   *
   * 口径：当前页计入已读——本章已读比例 = (pageIndex + 1) / pagesInChapter，
   * 所以翻到最后一章最后一页正好 100%，第一章第一页则略大于 0。
   * 下标会被钳制到合法范围；空书/全书 0 字时 percent=0、剩余 0 分钟。
   * percent 保留 1 位小数；remainingMinutes 向上取整（「约还剩 X 分钟」，
   * 只要还有剩余字数就至少 1 分钟）。
   */
  function readingProgress(book, chapterIndex, pageIndex, pagesInChapter, options) {
    const chapters = bookChapters(book);
    const wordsList = chapters.map(chapterWords);
    const totalWords = wordsList.reduce((a, b) => a + b, 0);

    const speedRaw = typeof options === "number"
      ? options
      : options && typeof options === "object"
        ? numOr(options.wordsPerMinute, numOr(options.wpm, NaN))
        : NaN;
    const wordsPerMinute = Number.isFinite(speedRaw) && speedRaw > 0
      ? speedRaw
      : DEFAULT_WORDS_PER_MINUTE;

    if (!chapters.length) {
      return {
        percent: 0, readWords: 0, totalWords: 0, remainingWords: 0,
        remainingMinutes: 0, wordsPerMinute,
        chapterIndex: 0, pageIndex: 0, pagesInChapter: 0,
      };
    }

    const ci = Math.min(chapters.length - 1,
      Math.max(0, Math.floor(numOr(chapterIndex, 0))));
    const pages = Math.max(1, Math.floor(numOr(pagesInChapter, 1)));
    const pi = Math.min(pages - 1, Math.max(0, Math.floor(numOr(pageIndex, 0))));

    let before = 0;
    for (let k = 0; k < ci; k += 1) before += wordsList[k];
    const readWords = Math.min(totalWords,
      Math.round(before + wordsList[ci] * ((pi + 1) / pages)));
    const remainingWords = totalWords - readWords;

    return {
      percent: totalWords ? Math.round((readWords / totalWords) * 1000) / 10 : 0,
      readWords,
      totalWords,
      remainingWords,
      remainingMinutes: remainingWords > 0
        ? Math.max(1, Math.ceil(remainingWords / wordsPerMinute))
        : 0,
      wordsPerMinute,
      chapterIndex: ci,
      pageIndex: pi,
      pagesInChapter: pages,
    };
  }

  /* ================================================================
   * 4. splitForSpeech：朗读分句
   * ================================================================
   * splitForSpeech(text, maxLen = 180) -> string[]
   * 供 speechSynthesis 逐句朗读，避免一整段长文本被浏览器截断/无声。
   *
   * 规则：
   * - 先按句末标点切分（对话闭合引号归本句，省略号 …… 断句给停顿，
   *   小数点不切），换行也断句；句子去首尾空白、内部空白折叠为单个空格。
   * - 单句超过 maxLen 时按分句标点（，、：——）再切，仍超限按长度硬切
   *   （不拆代理对）。每句原始长度恒 <= maxLen（单码点超限除外）。
   * - 过短句（< 12 字）与相邻句合并，只要合并后不超过 maxLen，避免
   *   「好。」「嗯。」这种碎句让朗读一顿一顿；正常长度的句子不合并。
   * - maxLen 非法或 <1 回退 180。空文本返回 []。
   */
  function splitForSpeech(text, maxLen) {
    const rawLimit = Math.floor(numOr(maxLen, DEFAULT_SPEECH_MAX_LEN));
    const limit = rawLimit >= 1 ? rawLimit : DEFAULT_SPEECH_MAX_LEN;

    const units = [];
    for (const sentence of splitSentences(text)) {
      const clean = sentence.replace(/\s+/g, " ").trim();
      if (!clean) continue;
      if (clean.length <= limit) { units.push(clean); continue; }
      for (const clause of splitClauses(clean)) {
        if (clause.length <= limit) { units.push(clause); continue; }
        for (const hard of hardSplitByLength(clause, limit)) {
          const piece = hard.trim();
          if (piece) units.push(piece);
        }
      }
    }

    // 合并过短句：当前积累或下一句任一过短、且合并后不超限才合并。
    const out = [];
    for (const unit of units) {
      const last = out[out.length - 1];
      if (last != null &&
          (last.length < SPEECH_SHORT_LEN || unit.length < SPEECH_SHORT_LEN) &&
          last.length + unit.length <= limit) {
        out[out.length - 1] = last + unit;
      } else {
        out.push(unit);
      }
    }
    return out;
  }

  /* ================================================================
   * 5. 阅读书签
   * ================================================================
   * 书签形状：{ novelId, chapterId, page, updatedAt }
   *   novelId / chapterId  非空字符串（去首尾空白）或有限数字，原样保留类型
   *   page                 >= 0 的页下标（小数向下取整）
   *   updatedAt            >= 0 的毫秒时间戳
   *
   * bookmarkKey(novelId)   localStorage 键名；novelId 非法返回 null，
   *                        避免多本书共用同一个空键互相覆盖。
   * serializeBookmark(bm)  校验通过返回 JSON 字符串；updatedAt 缺省时
   *                        自动填 Date.now()；非法返回 null。多余字段丢弃。
   * parseBookmark(str)     解析并校验（也接受已解析的对象）；updatedAt
   *                        必填。非法 JSON / 字段不合法一律返回 null。
   */
  function validId(v) {
    if (typeof v === "string") {
      const t = v.trim();
      return t ? t : null;
    }
    if (typeof v === "number" && Number.isFinite(v)) return v;
    return null;
  }

  function bookmarkKey(novelId) {
    const id = validId(novelId);
    if (id === null) return null;
    return "mojian-reader-bookmark-v1:" + encodeURIComponent(String(id));
  }

  function normalizeBookmark(input, requireUpdatedAt) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const novelId = validId(input.novelId);
    const chapterId = validId(input.chapterId);
    if (novelId === null || chapterId === null) return null;
    if (!Number.isFinite(input.page) || input.page < 0) return null;
    let updatedAt;
    if (input.updatedAt == null) {
      if (requireUpdatedAt) return null;
      updatedAt = Date.now();
    } else if (Number.isFinite(input.updatedAt) && input.updatedAt >= 0) {
      updatedAt = Math.floor(input.updatedAt);
    } else {
      return null;
    }
    return { novelId, chapterId, page: Math.floor(input.page), updatedAt };
  }

  function serializeBookmark(bookmark) {
    const bm = normalizeBookmark(bookmark, false);
    return bm ? JSON.stringify(bm) : null;
  }

  function parseBookmark(raw) {
    let obj = raw;
    if (typeof raw === "string") {
      if (!raw.trim()) return null;
      try { obj = JSON.parse(raw); } catch (e) { return null; }
    }
    return normalizeBookmark(obj, true);
  }

  /* ================================================================
   * 6. searchInBook：全书查找
   * ================================================================
   * searchInBook(book, query, options?) ->
   *   [{ chapterIndex, chapterTitle, count, snippets: [...] }]
   * - 只返回有命中的章节，顺序与阅读书章节顺序一致；空查询返回 []。
   * - 大小写不敏感；查找范围含章节标题与正文段落，count 是不重叠
   *   出现次数总和（"aaa" 里找 "aa" 计 1 次）。
   * - snippets 每章最多 options.maxSnippets 条（默认 3，传 0 则只要计数），
   *   每条是命中处前后各 options.contextChars 字（默认 20）的上下文，
   *   截断处以 … 标记，内部空白折叠。标题命中时 snippet 即标题本身。
   * - book 传阅读书或原始 novel 均可（原始章节按 content 拆段、过滤回收站）。
   */
  function searchInBook(book, query, options) {
    const q = toStr(query).trim();
    if (!q) return [];
    const opts = options && typeof options === "object" ? options : {};
    const maxSnippets = Math.max(0,
      Math.floor(numOr(opts.maxSnippets, DEFAULT_MAX_SNIPPETS)));
    const context = Math.max(0,
      Math.floor(numOr(opts.contextChars, DEFAULT_SNIPPET_CONTEXT)));
    const needle = q.toLowerCase();

    const results = [];
    bookChapters(book).forEach((ch, chapterIndex) => {
      const title = chapterTitle(ch);
      const paragraphs = Array.isArray(ch.paragraphs)
        ? ch.paragraphs.map(p => toStr(p))
        : cleanParagraphs(ch.content);
      let count = 0;
      const snippets = [];

      function scan(text, isTitle) {
        const hay = text.toLowerCase();
        let from = 0;
        for (;;) {
          const idx = hay.indexOf(needle, from);
          if (idx === -1) break;
          count += 1;
          if (snippets.length < maxSnippets) {
            if (isTitle) {
              snippets.push(title);
            } else {
              const start = Math.max(0, idx - context);
              const end = Math.min(text.length, idx + q.length + context);
              const body = text.slice(start, end).replace(/\s+/g, " ").trim();
              snippets.push((start > 0 ? "…" : "") + body + (end < text.length ? "…" : ""));
            }
          }
          from = idx + needle.length;
        }
      }

      scan(title, true);
      for (const p of paragraphs) scan(p, false);

      if (count > 0) {
        results.push({ chapterIndex, chapterTitle: title, count, snippets });
      }
    });
    return results;
  }

  return {
    buildReadingBook,
    paginateChapter,
    readingProgress,
    splitForSpeech,
    bookmarkKey,
    serializeBookmark,
    parseBookmark,
    searchInBook,
    DEFAULTS: Object.freeze({
      charsPerPage: DEFAULT_CHARS_PER_PAGE,
      wordsPerMinute: DEFAULT_WORDS_PER_MINUTE,
      speechMaxLen: DEFAULT_SPEECH_MAX_LEN,
      speechShortLen: SPEECH_SHORT_LEN,
      maxSnippets: DEFAULT_MAX_SNIPPETS,
      snippetContext: DEFAULT_SNIPPET_CONTEXT,
    }),
  };
});
