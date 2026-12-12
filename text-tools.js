"use strict";
/*
 * 墨间 · 文本工具纯函数模块（text-tools）
 * 浏览器中挂到 window.MojianTextTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库。
 *
 * 提供：
 *   cleanPlatformText(text, options)              清洗从小说平台复制/导出的文本
 *   checkSensitiveWords(text, wordList, options)  敏感词/违禁词检测（词表由用户维护）
 *   parseWordList(text)                           解析用户粘贴的词表
 *   repeatedPhrases(text, options)                高频重复短语（口头禅自查）
 *   readabilityHints(text, options)               可读性提示（长句/长段/标点密度）
 *   readabilityStats(text)                        上述提示背后的原始指标
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianTextTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }
  function nonSpaceLen(s) { return s.replace(/\s/g, "").length; }

  /* ================================================================
   * 1. 平台文本清洗
   * ================================================================ */

  // 广告/水印整行模式：保守匹配——只删「整行就是广告」的行。
  // 强模式：正文里几乎不会整行出现，长一点也删（上限 100 字）。
  // 弱模式：正文句子里也可能出现这些词，只删短行（上限 50 字），
  // 避免把「他盯着纸条上的最新网址看了很久……」这类正文误删。
  const AD_STRONG_PATTERNS = [
    /本章未完[，,、]?\s*(请)?点击下一页/,
    /^\(?（?本章未完[）)]?$/,
    /请记住(本书)?(首发)?(域名|网址)/,
    /记住(本书)?(首发)?(域名|网址)/,
    /(本书)?首发域名/,
    /一秒记住/,
    /手机(用户|阅读|端)?请(浏览|访问|打开|用浏览器)/,
    /请用浏览器(打开|访问|阅读)/,
    /加入书签[，,、]?\s*方便下次阅读/,
    // 整行只是一个网址
    /^(https?:\/\/)?(www\.)?[a-z0-9-]+\.(com|net|cn|org|cc|io|xyz|top|vip)(\/\S*)?$/i,
    /^https?:\/\/\S+$/i,
  ];
  const AD_WEAK_PATTERNS = [
    /点击下一页(继续)?(阅读|观看)?[。.…]*$/,
    /下一页更精彩/,
    /(最新|永久|本站)(域名|网址|地址)/,
    /m\.[a-z0-9-]+\.(com|net|cn|org|cc|io)\b/i,
    /(请)?收藏本站/,
    /方便下次(阅读|打开)/,
    /更新最快[，,、]?\s*(无弹窗|最快更新)/,
    /无弹窗(阅读|小说|更新)/,
    /(笔趣阁|新笔趣阁|顶点小说|飘天文学|69书吧|书旗小说|快眼看书)/,
  ];

  function isAdLine(trimmed) {
    if (!trimmed || trimmed.length > 100) return false;
    // 去掉行首尾的括号/装饰再匹配，如带方括号包裹的域名水印行
    const core = trimmed
      .replace(/^[【\[（(《<「『\s]+/, "")
      .replace(/[】\]）)》>」』\s]+$/, "");
    if (AD_STRONG_PATTERNS.some(re => re.test(core))) return true;
    if (core.length > 50) return false;
    return AD_WEAK_PATTERNS.some(re => re.test(core));
  }

  const NAMED_ENTITIES = {
    nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", copy: "©",
    hellip: "…", mdash: "—", ndash: "–", ldquo: "“", rdquo: "”",
    lsquo: "‘", rsquo: "’", laquo: "《", raquo: "》", middot: "·",
    deg: "°", reg: "®", trade: "™", times: "×", divide: "÷",
  };

  function decodeEntities(s) {
    let count = 0;
    const out = s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
      let decoded = null;
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
          try { decoded = String.fromCodePoint(code); } catch (e) { decoded = null; }
        }
      } else if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body.toLowerCase())) {
        decoded = NAMED_ENTITIES[body.toLowerCase()];
      }
      if (decoded == null) return whole; // 未知实体原样保留，不臆测
      count++;
      return decoded;
    });
    return { text: out, count };
  }

  function normalizeQuotes(s, mode) {
    if (mode === "straight") {
      return s
        .replace(/[“”「」『』]/g, '"')
        .replace(/[‘’]/g, "'");
    }
    // "chinese"：成对英文引号转中文弯引号；落单的不动，避免误伤英文缩写里的撇号。
    return s
      .replace(/"([^"\n]*)"/g, "“$1”")
      .replace(/(^|[^A-Za-z])'([^'\n]*)'(?![A-Za-z])/g, "$1‘$2’");
  }

  /**
   * 清洗从起点/晋江/番茄等平台复制或导出的文本。
   * @param {string} text
   * @param {object} [options]
   * @param {boolean} [options.keepIndent=false] 保留段首缩进（统一为两个全角空格）；默认去除段首全角空格/空格缩进。
   * @param {boolean|string} [options.normalizeQuotes=false] false=不改；true/"chinese"=英文引号转中文弯引号；"straight"=中文引号转英文直引号。
   * @param {boolean} [options.removeAds=true] 是否删除广告/水印整行。
   * @param {boolean} [options.stripHtml=true] 是否去除 HTML 标签并解码实体。
   * @returns {{text:string, removedLines:string[], stats:object}}
   */
  function cleanPlatformText(text, options) {
    const opts = options || {};
    const keepIndent = !!opts.keepIndent;
    const removeAds = opts.removeAds !== false;
    const stripHtml = opts.stripHtml !== false;
    const quoteMode = opts.normalizeQuotes === true ? "chinese"
      : (opts.normalizeQuotes === "chinese" || opts.normalizeQuotes === "straight")
        ? opts.normalizeQuotes : null;

    const original = toStr(text);
    const stats = {
      originalLength: original.length,
      cleanedLength: 0,
      originalLines: original ? original.replace(/\r\n?/g, "\n").split("\n").length : 0,
      cleanedLines: 0,
      removedLineCount: 0,
      htmlTagsRemoved: 0,
      entitiesDecoded: 0,
      zeroWidthRemoved: 0,
    };
    if (!original) return { text: "", removedLines: [], stats };

    let s = original;

    // BOM 与零宽字符
    s = s.replace(/[\uFEFF\u200B\u200C\u200D\u2060\u00AD]/g, () => { stats.zeroWidthRemoved++; return ""; });

    // HTML：块级标签转换行，其余标签直接去掉，再解码实体
    if (stripHtml && /<[a-zA-Z/][^>]*>/.test(s)) {
      s = s.replace(/<\s*br\s*\/?\s*>/gi, () => { stats.htmlTagsRemoved++; return "\n"; });
      s = s.replace(/<\/\s*(p|div|li|tr|h[1-6]|blockquote|section|article)\s*>/gi,
        () => { stats.htmlTagsRemoved++; return "\n\n"; });
      s = s.replace(/<[^>]+>/g, () => { stats.htmlTagsRemoved++; return ""; });
    }
    if (stripHtml && s.indexOf("&") !== -1) {
      const dec = decodeEntities(s);
      s = dec.text;
      stats.entitiesDecoded = dec.count;
    }

    if (quoteMode) s = normalizeQuotes(s, quoteMode);

    const removedLines = [];
    const outLines = [];
    for (const rawLine of s.replace(/\r\n?/g, "\n").split("\n")) {
      // 全角空格先统一为普通空格，便于判断缩进与广告行
      const line = rawLine.replace(/\u3000/g, " ").replace(/\t/g, " ");
      const trimmed = line.trim();
      if (!trimmed) { outLines.push(""); continue; }
      if (removeAds && isAdLine(trimmed)) { removedLines.push(trimmed); continue; }
      const hadIndent = /^\s/.test(line);
      // 行内连续空格压成一个；行首行尾空白去掉
      const body = trimmed.replace(/ {2,}/g, " ");
      outLines.push(keepIndent && hadIndent ? "\u3000\u3000" + body : body);
    }

    // 多余空行：段落间最多保留一个空行；首尾空行去掉
    const collapsed = [];
    for (const line of outLines) {
      if (line === "" && (collapsed.length === 0 || collapsed[collapsed.length - 1] === "")) continue;
      collapsed.push(line);
    }
    while (collapsed.length && collapsed[collapsed.length - 1] === "") collapsed.pop();

    const cleaned = collapsed.join("\n");
    stats.cleanedLength = cleaned.length;
    stats.cleanedLines = cleaned ? collapsed.length : 0;
    stats.removedLineCount = removedLines.length;
    return { text: cleaned, removedLines, stats };
  }

  /* ================================================================
   * 2. 敏感词 / 违禁词检测
   *
   * 内置词表刻意为空：各平台违禁规则不同且经常变动，内置一份
   * 「大而全」的词库既容易误报、也容易过时。请作者按目标平台的
   * 最新规则自行维护词表（用 parseWordList 解析粘贴进来的词表，
   * 再传给 checkSensitiveWords）。机制本身与具体词表无关。
   * ================================================================ */
  const DEFAULT_WORDS = Object.freeze([]);

  /**
   * 解析用户粘贴的词表：换行 / 逗号（中英文）/ 分号 / 顿号 / 竖线 / 制表符分隔。
   * 去空、去重（大小写不敏感，保留首次出现的写法）；以 # 开头的行视为注释。
   * 也接受字符串数组（逐项再拆分）。
   */
  function parseWordList(input) {
    const chunks = Array.isArray(input) ? input.map(toStr) : [toStr(input)];
    const seen = new Set();
    const words = [];
    for (const chunk of chunks) {
      for (const rawLine of chunk.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line[0] === "#") continue;
        for (const part of line.split(/[,，;；、|\t]+/)) {
          const word = part.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
          if (!word) continue;
          const key = word.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          words.push(word);
        }
      }
    }
    return words;
  }

  /**
   * 敏感词检测。
   * @param {string} text
   * @param {string[]|string} [wordList] 词表数组，或可被 parseWordList 解析的字符串；省略则用 DEFAULT_WORDS（空）。
   * @param {object} [options]
   * @param {boolean} [options.caseSensitive=false]
   * @param {number} [options.contextLength=12] 命中处上下文各取多少字。
   * @returns {Array<{word:string, count:number, positions:Array<{index:number, context:string}>}>}
   *   只返回有命中的词，按命中次数降序、首次出现位置升序排列。
   *   重叠处理：从左到右扫描，同一位置优先匹配最长的词，命中后跳过该词
   *   覆盖的区间——嵌套词（如「敏感词」与「敏感」）不会重复计数。
   */
  function checkSensitiveWords(text, wordList, options) {
    const opts = options || {};
    const caseSensitive = !!opts.caseSensitive;
    const contextLength = Math.max(0, opts.contextLength == null ? 12 : opts.contextLength | 0);
    const raw = toStr(text);
    const words = parseWordList(wordList == null ? DEFAULT_WORDS : wordList);
    if (!raw || !words.length) return [];

    const haystack = caseSensitive ? raw : raw.toLowerCase();
    // 最长优先，保证嵌套词取最长匹配；同长度保持词表顺序
    const needles = words
      .map((word, order) => ({ word, order, needle: caseSensitive ? word : word.toLowerCase() }))
      .filter(n => n.needle.length > 0)
      .sort((a, b) => b.needle.length - a.needle.length || a.order - b.order);

    const byWord = new Map();
    let i = 0;
    while (i < raw.length) {
      let hit = null;
      for (const n of needles) {
        if (haystack.startsWith(n.needle, i)) { hit = n; break; }
      }
      if (!hit) { i++; continue; }
      let entry = byWord.get(hit.word);
      if (!entry) { entry = { word: hit.word, count: 0, positions: [] }; byWord.set(hit.word, entry); }
      entry.count++;
      const start = Math.max(0, i - contextLength);
      const end = Math.min(raw.length, i + hit.word.length + contextLength);
      entry.positions.push({
        index: i,
        context: (start > 0 ? "…" : "") + raw.slice(start, end).replace(/\s+/g, " ") + (end < raw.length ? "…" : ""),
      });
      i += hit.word.length; // 跳过已命中区间，避免重叠重复计数
    }

    return Array.from(byWord.values()).sort((a, b) =>
      b.count - a.count || a.positions[0].index - b.positions[0].index);
  }

  /* ================================================================
   * 3. 高频重复短语
   * ================================================================ */

  // 纯虚词组合没有自查价值；首尾是弱虚词的组合多半是切分噪声。
  const STOP_CHARS = new Set("的了是在和与就都也而但却把被让给对从到之其此这那个们着过地得吗呢吧啊呀哦嗯");
  const WEAK_EDGE = new Set("的了着过地得和与就都也");

  function isNoisePhrase(p) {
    let allStop = true;
    for (const ch of p) if (!STOP_CHARS.has(ch)) { allStop = false; break; }
    if (allStop) return true;
    if (WEAK_EDGE.has(p[0]) || WEAK_EDGE.has(p[p.length - 1])) return true;
    return false;
  }

  /**
   * 高频重复短语检测（作者自查口头禅）：统计连续中文串里的 2–4 字词组频次。
   * @param {string} text
   * @param {object} [options]
   * @param {number} [options.minCount=3] 最低出现次数。
   * @param {number} [options.limit=20] 返回条数上限。
   * @param {number} [options.minLength=2]
   * @param {number} [options.maxLength=4]
   * @returns {Array<{phrase:string, count:number}>} 按次数降序、长度降序排列。
   *   若短词组只作为某个同频长词组的一部分出现（如「冷笑一声」与「冷笑」同频），
   *   只保留长词组，避免榜单被同一短语的碎片占满。
   */
  function repeatedPhrases(text, options) {
    const opts = options || {};
    const minCount = Math.max(2, opts.minCount == null ? 3 : opts.minCount | 0);
    const limit = Math.max(1, opts.limit == null ? 20 : opts.limit | 0);
    const minLength = Math.min(4, Math.max(2, opts.minLength == null ? 2 : opts.minLength | 0));
    const maxLength = Math.min(6, Math.max(minLength, opts.maxLength == null ? 4 : opts.maxLength | 0));

    const raw = toStr(text);
    if (!raw) return [];

    const counts = new Map();
    const runs = raw.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of runs) {
      for (let len = minLength; len <= maxLength; len++) {
        for (let i = 0; i + len <= run.length; i++) {
          const phrase = run.slice(i, i + len);
          counts.set(phrase, (counts.get(phrase) || 0) + 1);
        }
      }
    }

    let candidates = [];
    for (const [phrase, count] of counts) {
      if (count >= minCount && !isNoisePhrase(phrase)) candidates.push({ phrase, count });
    }
    // 碎片抑制：短词组被同频长词组完全覆盖时丢弃
    candidates = candidates.filter(c => !candidates.some(other =>
      other.phrase.length > c.phrase.length &&
      other.count === c.count &&
      other.phrase.indexOf(c.phrase) !== -1));

    candidates.sort((a, b) =>
      b.count - a.count ||
      b.phrase.length - a.phrase.length ||
      (a.phrase < b.phrase ? -1 : a.phrase > b.phrase ? 1 : 0));
    return candidates.slice(0, limit);
  }

  /* ================================================================
   * 4. 可读性提示（长句 / 长段 / 标点密度；对话统计见 core.analyzeText）
   * ================================================================ */

  function readabilityStats(text) {
    const raw = toStr(text);
    const chars = nonSpaceLen(raw);
    const paragraphs = raw.split(/\n+/).map(p => p.trim()).filter(Boolean);
    const paragraphLengths = paragraphs.map(nonSpaceLen);
    const sentences = raw
      .split(/[。！？!?…]+/)
      .map(s => nonSpaceLen(s.replace(/[，、；：,.·—\-「」『』“”"'‘’()（）《》]/g, "")))
      .filter(n => n > 0);
    const longSentences = sentences.filter(n => n > 60).length;
    const exclamations = (raw.match(/[！!]/g) || []).length;
    const ellipses = (raw.match(/…+|\.{3,}|。{3,}/g) || []).length;
    const per1000 = n => (chars ? Math.round((n / chars) * 1000 * 10) / 10 : 0);
    return {
      chars,
      paragraphCount: paragraphs.length,
      longestParagraph: paragraphLengths.reduce((m, n) => Math.max(m, n), 0),
      longParagraphs: paragraphLengths.filter(n => n > 300).length,
      sentenceCount: sentences.length,
      avgSentenceLength: sentences.length
        ? Math.round((sentences.reduce((a, b) => a + b, 0) / sentences.length) * 10) / 10 : 0,
      longSentences,
      longSentenceRatio: sentences.length ? Math.round((longSentences / sentences.length) * 1000) / 1000 : 0,
      exclamations,
      exclamationsPer1000: per1000(exclamations),
      ellipses,
      ellipsesPer1000: per1000(ellipses),
    };
  }

  /**
   * 基于阈值的可读性提示，每条都带具体数据；无问题（或文本太短）返回空数组。
   * @param {object} [options] 可覆盖阈值：longSentenceRatio(0.3)、avgSentenceLength(40)、
   *   longParagraphChars(300)、exclamationsPer1000(15)、ellipsesPer1000(10)。
   * @returns {string[]}
   */
  function readabilityHints(text, options) {
    const opts = options || {};
    const t = {
      longSentenceRatio: opts.longSentenceRatio == null ? 0.3 : opts.longSentenceRatio,
      avgSentenceLength: opts.avgSentenceLength == null ? 40 : opts.avgSentenceLength,
      longParagraphChars: opts.longParagraphChars == null ? 300 : opts.longParagraphChars,
      exclamationsPer1000: opts.exclamationsPer1000 == null ? 15 : opts.exclamationsPer1000,
      ellipsesPer1000: opts.ellipsesPer1000 == null ? 10 : opts.ellipsesPer1000,
    };
    const st = readabilityStats(text);
    const hints = [];
    if (st.chars < 200 || st.sentenceCount < 5) return hints; // 样本太少，指标不稳定

    if (st.longSentenceRatio > t.longSentenceRatio) {
      hints.push("长句偏多：" + st.sentenceCount + " 句中有 " + st.longSentences +
        " 句超过 60 字（占 " + Math.round(st.longSentenceRatio * 100) +
        "%），可考虑在转折处断句。");
    } else if (st.avgSentenceLength > t.avgSentenceLength) {
      hints.push("平均句长 " + st.avgSentenceLength + " 字，整体偏长，可适当拆分长句。");
    }

    if (st.longestParagraph > t.longParagraphChars * 2) {
      hints.push("最长段落达 " + st.longestParagraph + " 字，手机上会是一整屏，建议分段。");
    } else if (st.paragraphCount >= 5 && st.longParagraphs / st.paragraphCount > 0.3) {
      hints.push(st.paragraphCount + " 段中有 " + st.longParagraphs + " 段超过 " +
        t.longParagraphChars + " 字，段落整体偏长。");
    }

    if (st.exclamationsPer1000 > t.exclamationsPer1000) {
      hints.push("感叹号密度偏高：全文 " + st.exclamations + " 个（每千字 " +
        st.exclamationsPer1000 + " 个），情绪标点用多了会稀释力度。");
    }
    if (st.ellipsesPer1000 > t.ellipsesPer1000) {
      hints.push("省略号密度偏高：全文 " + st.ellipses + " 处（每千字 " +
        st.ellipsesPer1000 + " 处），可改用动作或停顿描写替代一部分。");
    }
    return hints;
  }

  return {
    cleanPlatformText,
    checkSensitiveWords,
    parseWordList,
    repeatedPhrases,
    readabilityHints,
    readabilityStats,
    DEFAULT_WORDS,
  };
});
