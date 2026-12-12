"use strict";
/*
 * 墨间 · 一键排版工具纯函数模块（format-tools）
 * 浏览器中挂到 window.MojianFormatTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改原文。
 *
 * API：
 *   formatText(text, options?) -> { text, changes: [{ type, label, count }], totalChanges }
 *     一键排版并返回改动统计（供 UI 预览「将修改 N 处」）。changes 只列 count > 0 的项，
 *     顺序固定（见 CHANGE_LABELS）；totalChanges 恒等于各 count 之和。
 *   detectLongParagraphs(text, maxChars = 500)
 *     -> [{ index, lineIndex, lineNumber, start, end, length, maxChars, text, preview,
 *           splitPoints: [{ offset, paragraphOffset, charsBefore, charsAfter }],
 *           segmentLengths, suggestion }]
 *     只给建议、不自动拆段。maxChars 也可传 { maxChars }；非法值（<=0 / 非数字）回退 500。
 *   DEFAULT_OPTIONS / CHANGE_LABELS 辅助导出。
 *
 * options（每项可开关；除数字/字母宽度外默认全开）：
 *   punctuation = true        英文标点转全角（，。？！：；（）及方括号），中文语境才转（见下）
 *   ellipsis = true           省略号规范：... / 。。。 / … -> ……
 *   dash = true               破折号规范：-- / — / --- -> ——（单个 - 保留，如 well-known、1-2）
 *   repeatPunctuation = true  重复标点合并：。。->。，，->，；；->；！！！->！！（上限保留 2），
 *                             ？？？->？？；？！/！？ 合法组合保留
 *   quotes = true             直引号转弯引号配对："..." -> “...”，'...' -> ‘...’；
 *                             don't 一类词内撇号不动，12" 英寸 / 6'2" 英尺不动
 *   punctuationSpaces = true  删除标点旁多余空格（「你好 ， 世界」->「你好，世界」）
 *   blankLines = true         空行整理：去掉首尾空行，段间空行统一（见 blankLineBetweenParagraphs）
 *   blankLineBetweenParagraphs = true
 *                             true 段间空一行（\n\n），false 段间单换行（\n）；
 *                             blankLines=false 时此项不生效（原样保留空行结构）。
 *                             别名 blankLine: 'one' | 'none' | 'keep'（keep = blankLines:false）
 *   trimLines = true          去除行尾空格；行首空格在 indent='none' 时一并去除
 *                             （indent='fullwidth' 时行首归 indent 统计，不重复计数；
 *                              indent='keep' 时行首原样保留，trimLines 只管行尾）
 *   indent = 'fullwidth'      段首缩进：'fullwidth' 两全角空格 / 'none' 无缩进 / 'keep' 保留原样
 *                             （true = fullwidth，false = none）
 *   toFullWidthDigits = false 中文语境数字转全角（第3章 -> 第３章）；默认关，保守：
 *                             小数 / 千分位 / 时间 / 日期 / 版本号 / 英文词旁的数字不转
 *   toFullWidthLetters = false 中文语境单个字母转全角（A座 -> Ａ座）；英文单词不转。默认关
 *   toHalfWidthAlphanumerics = false  全角数字/字母转半角（１２３Ａ -> 123A）。默认关；
 *                             与上面两项同时开时以半角为准
 *   width                     'keep'（默认）| 'fullwidth'（= 数字+字母转全角）| 'halfwidth'；
 *                             显式布尔开关优先于 width
 *   别名：normalizePunctuation / normalizeEllipsis / normalizeDash /
 *         deduplicatePunctuation / normalizeQuotes / normalizeBlankLines / trimWhitespace
 *
 * 段落口径：每个非空行是一段（与 publish-tools 一致，单换行也分段）。
 *   标题行（# …）、列表行（- … / 1. …）、引用行（> …）、分隔线（---）不加缩进，
 *   列表标记本身不被标点转换破坏；行内代码、Markdown 链接、URL、邮箱、HTML 标签
 *   原样保护，内部标点不转换。
 *
 * 中文语境判定（与 publish-tools 口径一致并加强英文整句保护，独立实现）：
 *   小数 3.14、千分位 1,000、时间 12:30、比例 3:2、域名 example.com、文件 report.pdf、
 *   缩略词 U.S.A. / e.g.、函数 foo(bar)、数组 arr[1] 中的半角标点保留；
 *   英文整句（Hello, world. How are you?）的 , . ? ! : ; ( ) 保留——
 *   判定看标点两侧：两侧英文词、或句末标点前是至少两个英文词的英文分句、或整段无中文。
 *   中英混排时贴着中文的标点转全角（Tom,今年 -> Tom，今年；他说:Hello -> 他说：Hello），
 *   只带一个英文词的中文句句末也转（他说 Hello. -> 他说 Hello。）。
 *   省略号 / 破折号 / 重复标点 / 弯引号是中文排版规范化，英文句中也照常规范
 *   （Wait... -> Wait……），可分别关掉对应开关。
 *
 * 改动计数口径（count = 处数）：
 *   punctuation 每个被转的标点 1 处（相邻重复串如 ,, 归 repeatPunctuation，只计 1 处）；
 *   ellipsis / dash / repeatPunctuation 每个被规范的标点串 1 处；
 *   quotes 每个被转的引号 1 处；punctuationSpaces 每段被删空格 1 处；
 *   blankLines 每处被改的段间分隔 / 首尾空行 1 处；trimLines 每行 1 处；
 *   indent 每段缩进变化 1 处；width 每个被转的数字/字母 1 处。
 *
 * 幂等性：formatText(formatText(x, o).text, o).text === formatText(x, o).text，
 *   且第二次 totalChanges === 0（同一组 options 下）。已规范的 …… / —— / “” / ！！ /
 *   全角缩进 / 段间空行都不会被重复计数；不确定的情形一律保守保留原文。
 *
 * detectLongParagraphs 口径：
 *   段落 = 非空行；length = 去空白后的字符数（与 core.js 字数口径一致）。
 *   index 是非空段落序号（0 起），lineIndex/lineNumber 是原文行号（0 起 / 1 起），
 *   start/end 是段落正文（去首尾空白后）在原文中的 JS 字符串下标区间。
 *   splitPoints 在句末标点（。！？……，含其后闭引号/闭括号）处给出，
 *   offset 是原文下标，paragraphOffset 是段内下标（text.slice(paragraphOffset) 即拆分后半段），
 *   charsBefore/charsAfter 是拆分点前后的去空白字数。拆分点按「尽量等分且每段 <= maxChars」
 *   挑选；整段没有句末标点时 splitPoints 为空、suggestion 提示人工拆分。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianFormatTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 常量与选项 ================= */

  const FULLWIDTH_INDENT = "　　"; // 两个全角空格

  const CHANGE_LABELS = {
    punctuation: "英文标点转全角",
    ellipsis: "省略号规范",
    dash: "破折号规范",
    repeatPunctuation: "重复标点合并",
    quotes: "直引号转弯引号",
    punctuationSpaces: "删除标点旁多余空格",
    blankLines: "空行整理",
    trimLines: "去除行首尾空格",
    indent: "段首缩进",
    width: "全角/半角数字字母统一",
  };
  const CHANGE_ORDER = Object.keys(CHANGE_LABELS);

  const DEFAULT_OPTIONS = {
    punctuation: true,
    ellipsis: true,
    dash: true,
    repeatPunctuation: true,
    quotes: true,
    punctuationSpaces: true,
    blankLines: true,
    blankLineBetweenParagraphs: true,
    trimLines: true,
    indent: "fullwidth",
    toFullWidthDigits: false,
    toFullWidthLetters: false,
    toHalfWidthAlphanumerics: false,
  };

  function asText(v) { return v == null ? "" : String(v); }

  function boolOpt(opts, primary, aliases, fallback) {
    if (opts[primary] != null) return !!opts[primary];
    for (const name of aliases) if (opts[name] != null) return !!opts[name];
    return fallback;
  }

  function resolveOptions(options) {
    const opts = options && typeof options === "object" ? options : {};
    const out = {
      punctuation: boolOpt(opts, "punctuation", ["normalizePunctuation", "fullWidthPunctuation"], true),
      ellipsis: boolOpt(opts, "ellipsis", ["normalizeEllipsis"], true),
      dash: boolOpt(opts, "dash", ["normalizeDash"], true),
      repeatPunctuation: boolOpt(opts, "repeatPunctuation", ["deduplicatePunctuation", "mergeRepeatPunctuation"], true),
      quotes: boolOpt(opts, "quotes", ["normalizeQuotes", "curlyQuotes"], true),
      punctuationSpaces: boolOpt(opts, "punctuationSpaces", ["trimPunctuationSpaces"], true),
      blankLines: boolOpt(opts, "blankLines", ["normalizeBlankLines"], true),
      blankLineBetweenParagraphs: boolOpt(opts, "blankLineBetweenParagraphs", [], true),
      trimLines: boolOpt(opts, "trimLines", ["trimWhitespace"], true),
      indent: "fullwidth",
      toFullWidthDigits: boolOpt(opts, "toFullWidthDigits", [], false),
      toFullWidthLetters: boolOpt(opts, "toFullWidthLetters", [], false),
      toHalfWidthAlphanumerics: boolOpt(opts, "toHalfWidthAlphanumerics", ["toHalfWidthDigitsLetters"], false),
    };
    if (opts.blankLine === "one") out.blankLineBetweenParagraphs = true;
    else if (opts.blankLine === "none") out.blankLineBetweenParagraphs = false;
    else if (opts.blankLine === "keep" && opts.blankLines == null && opts.normalizeBlankLines == null) {
      out.blankLines = false;
    }
    if (opts.indent === true || opts.indent === "fullwidth" || opts.indent === "full") out.indent = "fullwidth";
    else if (opts.indent === false || opts.indent === "none") out.indent = "none";
    else if (opts.indent === "keep") out.indent = "keep";
    // width 是数字/字母宽度的总开关，显式布尔项优先。
    if (opts.width === "fullwidth" || opts.width === "full") {
      if (opts.toFullWidthDigits == null) out.toFullWidthDigits = true;
      if (opts.toFullWidthLetters == null) out.toFullWidthLetters = true;
    } else if (opts.width === "halfwidth" || opts.width === "half") {
      if (opts.toHalfWidthAlphanumerics == null) out.toHalfWidthAlphanumerics = true;
    }
    // 全角与半角同时要求时以半角为准，避免来回翻转破坏幂等。
    if (out.toHalfWidthAlphanumerics) {
      out.toFullWidthDigits = false;
      out.toFullWidthLetters = false;
    }
    return out;
  }

  function makeCounter() {
    const counts = {};
    return {
      add(type, n) { if (n > 0) counts[type] = (counts[type] || 0) + n; },
      result() {
        const changes = CHANGE_ORDER
          .filter(type => counts[type] > 0)
          .map(type => ({ type, label: CHANGE_LABELS[type], count: counts[type] }));
        return { changes, totalChanges: changes.reduce((s, c) => s + c.count, 0) };
      },
    };
  }

  /* ================= 字符判定 ================= */

  const CJK_RE = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]/;
  const FULL_PUNCT = "，。！？；：、（）\u3010\u3011《》「」『』“”‘’……——·～";
  function isCJK(ch) { return !!ch && CJK_RE.test(ch); }
  function isAsciiLetter(ch) { return !!ch && /[A-Za-z]/.test(ch); }
  function isDigit(ch) { return !!ch && /[0-9０-９]/.test(ch); } // 含全角，保证转全角后仍幂等
  function isAsciiAlnum(ch) { return isAsciiLetter(ch) || isDigit(ch); }
  // 语境判定用：全角字母与半角字母等价（A座转 Ａ座后，相邻标点判定不翻转）。
  function isLetter(ch) { return !!ch && /[A-Za-zＡ-Ｚａ-ｚ]/.test(ch); }
  function isAlnum(ch) { return isLetter(ch) || isDigit(ch); }
  function hasCJK(s) { return CJK_RE.test(s); }

  function prevNonSpace(s, i) {
    for (let j = i - 1; j >= 0; j--) if (s[j] !== " " && s[j] !== "\t" && s[j] !== "\u3000") return s[j];
    return "";
  }
  function nextNonSpace(s, i) {
    for (let j = i; j < s.length; j++) if (s[j] !== " " && s[j] !== "\t" && s[j] !== "\u3000") return s[j];
    return "";
  }

  // 标点 i 之前、到上一个中文/句末标点为止的分句里有几个英文词。
  function englishWordsBefore(s, i) {
    let j = i - 1;
    while (j >= 0 && !isCJK(s[j]) && "。！？.!?“‘「『（\u3010\n".indexOf(s[j]) < 0) j--;
    const segment = s.slice(j + 1, i);
    const words = segment.match(/[A-Za-zＡ-Ｚａ-ｚ]+(?:['’][A-Za-zＡ-Ｚａ-ｚ]+)?/g);
    return words ? words.length : 0;
  }

  /* ================= 受保护片段 ================= */

  // 行内代码 / Markdown 链接 / URL / 邮箱 / HTML 标签：内部标点一律不动。
  const PROTECTED_RE = new RegExp(
    "`[^`\\n]+`" +
    "|!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)" +
    "|https?:\\/\\/[A-Za-z0-9\\-._~:/?#\\[\\]@!$&'()*+,;=%]+" +
    "|www\\.[A-Za-z0-9\\-._~:/?#\\[\\]@!$&'()*+,;=%]+" +
    "|[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}" +
    "|<\\/?[A-Za-z][^>\\n]*>",
    "g"
  );

  function protectedRanges(core, prefixLength) {
    const ranges = new Map(); // start -> end
    if (prefixLength > 0) ranges.set(0, prefixLength);
    PROTECTED_RE.lastIndex = 0;
    let m;
    while ((m = PROTECTED_RE.exec(core)) !== null) {
      let start = m.index, end = m.index + m[0].length;
      // URL / www 后面紧跟的句末标点多半是句子标点，不算 URL 的一部分。
      if (/^(https?:\/\/|www\.)/.test(m[0])) {
        while (end > start && ".,;:!?".indexOf(core[end - 1]) >= 0) end--;
        while (end > start && core[end - 1] === ")" &&
               core.slice(start, end).split(")").length > core.slice(start, end).split("(").length) end--;
      }
      if (end > start && ![...ranges.keys()].some(s => start >= s && start < ranges.get(s))) {
        ranges.set(start, end);
      }
      if (m[0].length === 0) PROTECTED_RE.lastIndex++;
    }
    return ranges;
  }

  /* ================= 中文语境判定 ================= */

  const PUNCT_MAP = { ",": "，", ".": "。", ":": "：", ";": "；", "!": "！", "?": "？",
                      "(": "（", ")": "）", "[": "\u3010", "]": "\u3011" };

  // 括号内容（不含括号本身）；找不到配对返回 null。
  function bracketContent(s, i, open, close) {
    if (s[i] === open) {
      let depth = 0;
      for (let j = i; j < s.length; j++) {
        if (s[j] === open) depth++;
        else if (s[j] === close && --depth === 0) return { content: s.slice(i + 1, j), before: prevNonSpace(s, i) };
      }
      return null;
    }
    let depth = 0;
    for (let j = i; j >= 0; j--) {
      if (s[j] === close) depth++;
      else if (s[j] === open && --depth === 0) {
        return { content: s.slice(j + 1, i), before: prevNonSpace(s, j) };
      }
    }
    return null;
  }

  /*
   * 半角标点 s[i..end)（end 为标点串结束位置，单标点时 end=i+1）是否应转全角。
   * 保留：数字之间（小数/千分位/时间/比例）、字母之间（域名/文件名）、
   * 英文词两侧（Hello, world / Note: hello）、英文整句句末、函数/数组括号。
   */
  function shouldConvertPunct(s, i, end) {
    const ch = s[i];
    const prevImm = i > 0 ? s[i - 1] : "";
    const nextImm = end < s.length ? s[end] : "";
    const prev = prevNonSpace(s, i);
    const next = nextNonSpace(s, end);

    if (isDigit(prevImm) && isDigit(nextImm)) return false;        // 3.14 / 1,000 / 12:30
    if (isLetter(prevImm) && isLetter(nextImm)) return false;      // example.com / a,b
    if (ch === ":" && (nextImm === "/" || nextImm === "\\")) return false; // http:// / C:\
    if (ch === "." && isDigit(nextImm) && (!prev || "（\u3010《「『“‘(".indexOf(prev) >= 0)) {
      return false; // .5 一类小数
    }
    if (ch === "." && isLetter(prevImm) && s[i - 2] === "." && isLetter(s[i - 3] || "")) {
      return false; // U.S.A. / e.g. 缩略词末尾的点
    }

    if (ch === "(" || ch === "[" || ch === ")" || ch === "]") {
      const open = (ch === "(" || ch === ")") ? "(" : "[";
      const close = open === "(" ? ")" : "]";
      const pair = bracketContent(s, i, open, close);
      if (pair) {
        if (hasCJK(pair.content) || /[，。！？；：、]/.test(pair.content)) return true;
        // foo(bar) / arr[1] / 3(2+1)：括号紧贴英文标识符或数字，是代码/公式，保留。
        if (isAlnum(pair.before)) return false;
        if (isCJK(prev) || isCJK(next)) return true;   // 他说(hello)了
        return hasCJK(s);                                // 纯英文段保留，中文段里的孤括号转
      }
      if (isCJK(prev) || isCJK(next)) return true;
      return hasCJK(s) && !isLetter(prev) && !isLetter(next);
    }

    // 有效上下文：跳过引号/破折号/全角标点串看再前一个实字，使判定在
    // -- 转 ——、直引号转弯引号前后一致（world---! 与 world——! 同判，他---! 转全角）。
    let effPrev = prev;
    if (prev && ('"\'-—–'.indexOf(prev) >= 0 || FULL_PUNCT.indexOf(prev) >= 0)) {
      let j = i - 1;
      while (j >= 0 && (s[j] === " " || s[j] === "\t" || '"\'-—–'.indexOf(s[j]) >= 0 ||
             FULL_PUNCT.indexOf(s[j]) >= 0)) j--;
      effPrev = j >= 0 ? s[j] : "";
    }
    let effNext = next;
    if (next && '"\'“‘「『('.indexOf(next) >= 0) {
      let j = end;
      while (j < s.length && (s[j] === " " || s[j] === "\t" ||
             '"\'“‘「『('.indexOf(s[j]) >= 0)) j++;
      effNext = j < s.length ? s[j] : "";
    }
    if (".!?".indexOf(ch) >= 0 && isAlnum(effPrev) && englishWordsBefore(s, i) >= 2) {
      return false; // 英文整句句末，后接中文叙述也不转（Hello world. 然后……）
    }
    if (isCJK(effPrev) || isCJK(effNext)) return true;              // 贴着中文，转
    if (isAlnum(effPrev) && isAlnum(effNext)) return false;         // Hello, world / Note: 12
    if (isAlnum(effPrev)) {
      // 英文词后的句末/停顿标点：英文整句（>=2 个英文词）或整段无中文时保留；
      // 中文句里只带一个英文词时转（他说 Hello. -> 他说 Hello。）。
      return englishWordsBefore(s, i) < 2 && hasCJK(s);
    }
    if (isAlnum(effNext)) return hasCJK(s);
    return hasCJK(s);
  }

  /* ================= 段内扫描 ================= */

  function processCore(core, opts, counter) {
    const prefixMatch = core.match(/^(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d{1,3}[.)][ \t]+)/);
    const ranges = protectedRanges(core, prefixMatch ? prefixMatch[0].length : 0);
    const paragraphHasCJK = hasCJK(core);
    let out = "";
    let doubleDepth = 0, singleDepth = 0;
    let i = 0;

    const lastOut = () => (out.length ? out[out.length - 1] : "");

    while (i < core.length) {
      if (ranges.has(i)) {
        const end = ranges.get(i);
        out += core.slice(i, end);
        i = end;
        continue;
      }
      const ch = core[i];

      /* ---- 标点旁空格 ---- */
      if (ch === " " || ch === "\t") {
        let j = i;
        while (j < core.length && (core[j] === " " || core[j] === "\t")) j++;
        const next = j < core.length ? core[j] : "";
        const prev = lastOut();
        const remove = opts.punctuationSpaces && next && (
          "，。！？；：、）\u3011》」』”’".indexOf(next) >= 0 ||          // 标点前不留空格
          ",.!?;:)]".indexOf(next) >= 0 ||
          "（\u3010《「『“‘".indexOf(prev) >= 0 ||                        // 开括号/开引号后不留空格
          prev === "(" || prev === "[" ||
          ((isCJK(prev) || "，。！？；：、）\u3011》」』”’".indexOf(prev) >= 0) &&
            "“‘「『《\u3010（\"'(".indexOf(next) >= 0) ||                  // 中文后接开引号/开括号
          ("，。！？；：、）\u3011》」』”’".indexOf(prev) >= 0 && isCJK(next)) // 全角标点后接中文
        );
        if (remove) counter.add("punctuationSpaces", 1);
        else out += core.slice(i, j);
        i = j;
        continue;
      }

      /* ---- 省略号 / 句号串 ---- */
      if (".。…".indexOf(ch) >= 0) {
        let j = i;
        while (j < core.length && ".。…".indexOf(core[j]) >= 0) j++;
        const run = core.slice(i, j);
        if (run === "。") {
          out += run;
        } else if (run === ".") {
          if (opts.punctuation && shouldConvertPunct(core, i, j)) {
            out += "。"; counter.add("punctuation", 1);
          } else out += run;
        } else if (/^…+$/.test(run) || /^\.{3,}$/.test(run) || /^。{3,}$/.test(run) ||
                   /^[.。]{3,}$/.test(run)) {
          // 省略号串：归 ellipsis 管，关闭时原样保留（不被重复合并吞掉）。
          if (opts.ellipsis) {
            out += "……";
            if (run !== "……") counter.add("ellipsis", 1);
          } else out += run;
        } else if (run.length === 2 && run.indexOf("…") < 0) {
          // .. / 。。 / .。 / 。.：重复句号
          if (opts.repeatPunctuation) {
            out += (run.indexOf("。") >= 0 || shouldConvertPunct(core, i, j)) ? "。" : ".";
            counter.add("repeatPunctuation", 1);
          } else if (opts.punctuation && shouldConvertPunct(core, i, j)) {
            out += "。。";
            counter.add("punctuation", (run.match(/\./g) || []).length);
          } else out += run;
        } else {
          out += run; // 。…… / ……。一类已规范组合，原样保留
        }
        i = j;
        continue;
      }

      /* ---- 破折号串 ---- */
      if ("-—–".indexOf(ch) >= 0) {
        let j = i;
        while (j < core.length && "-—–".indexOf(core[j]) >= 0) j++;
        const run = core.slice(i, j);
        if (run === "-" || run === "–" || run === "——") {
          out += run; // 单个连字符/连接号保留（well-known、1-2、2026-12-11）
        } else if (opts.dash) {
          out += "——"; counter.add("dash", 1);
        } else out += run;
        i = j;
        continue;
      }

      /* ---- 逗号 / 分号 / 冒号 / 顿号串 ---- */
      if (",，;；:：、".indexOf(ch) >= 0) {
        const family = { ",": ",，", "，": ",，", ";": ";；", "；": ";；",
                         ":": ":：", "：": ":：", "、": "、" }[ch];
        let j = i;
        while (j < core.length && family.indexOf(core[j]) >= 0) j++;
        const run = core.slice(i, j);
        const full = { ",": "，", "，": "，", ";": "；", "；": "；", ":": "：", "：": "：", "、": "、" }[ch];
        const half = { "，": ",", "；": ";", "：": ":" }[ch] || ch;
        if (run.length === 1) {
          if (ch === full) out += run;
          else if (opts.punctuation && shouldConvertPunct(core, i, j)) {
            out += full; counter.add("punctuation", 1);
          } else out += run;
        } else if (ch === ":" && isAsciiAlnum(prevNonSpace(core, i)) &&
                   isAsciiAlnum(nextNonSpace(core, j))) {
          out += run; // std::cout 一类代码，不合并
        } else if (opts.repeatPunctuation) {
          const useFull = run.indexOf(full) >= 0 || shouldConvertPunct(core, i, j);
          out += useFull ? full : half;
          counter.add("repeatPunctuation", 1);
        } else if (opts.punctuation && shouldConvertPunct(core, i, j)) {
          out += full.repeat(run.length);
          counter.add("punctuation", [...run].filter(c => c === half).length);
        } else out += run;
        i = j;
        continue;
      }

      /* ---- 叹号 / 问号串 ---- */
      if ("!！?？".indexOf(ch) >= 0) {
        let j = i;
        while (j < core.length && "!！?？".indexOf(core[j]) >= 0) j++;
        const run = core.slice(i, j);
        const toFull = c => (c === "!" ? "！" : c === "?" ? "？" : c);
        const convert = opts.punctuation && shouldConvertPunct(core, i, j);
        if (run.length >= 3 && opts.repeatPunctuation) {
          // 上限保留 2：！！！->！！，？？？->？？，？！？->？！
          const kept = run.slice(0, 2);
          out += convert ? [...kept].map(toFull).join("") : kept;
          counter.add("repeatPunctuation", 1);
        } else if (convert) {
          out += [...run].map(toFull).join("");
          counter.add("punctuation", [...run].filter(c => c === "!" || c === "?").length);
        } else out += run;
        i = j;
        continue;
      }

      /* ---- 引号 ---- */
      if (ch === '"' || ch === "'") {
        const prevImm = i > 0 ? core[i - 1] : "";
        const nextImm = i + 1 < core.length ? core[i + 1] : "";
        if (!opts.quotes) {
          out += ch;
        } else if (ch === '"') {
          if (doubleDepth > 0) {
            out += "”"; doubleDepth--; counter.add("quotes", 1);
          } else if (isDigit(prevImm) && (!nextImm || " \t".indexOf(nextImm) >= 0 || isCJK(nextImm))) {
            out += ch; // 12" 英寸标记，不动
          } else {
            out += "“"; doubleDepth++; counter.add("quotes", 1);
          }
        } else if (isAsciiAlnum(prevImm) && isAsciiAlnum(nextImm)) {
          out += ch; // don't / 6'2，不动
        } else if (singleDepth > 0) {
          out += "’"; singleDepth--; counter.add("quotes", 1);
        } else if (isDigit(prevImm) && (!nextImm || " \t".indexOf(nextImm) >= 0 || isCJK(nextImm))) {
          out += ch; // 6' 英尺标记，不动
        } else if (isAsciiLetter(prevImm) && (!nextImm || " \t,.!?;:，。！？；：、)）]\u3011".indexOf(nextImm) >= 0)) {
          out += "’"; counter.add("quotes", 1); // dogs' 所有格
        } else {
          out += "‘"; singleDepth++; counter.add("quotes", 1);
        }
        i++;
        continue;
      }

      /* ---- 括号 ---- */
      if ("()[]".indexOf(ch) >= 0) {
        if (opts.punctuation && shouldConvertPunct(core, i, i + 1)) {
          out += PUNCT_MAP[ch]; counter.add("punctuation", 1);
        } else out += ch;
        i++;
        continue;
      }

      /* ---- 全角数字/字母转半角 ---- */
      if (opts.toHalfWidthAlphanumerics && /[０-９Ａ-Ｚａ-ｚ]/.test(ch)) {
        out += String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
        counter.add("width", 1);
        i++;
        continue;
      }

      /* ---- 数字转全角（保守） ---- */
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < core.length && /[0-9]/.test(core[j])) j++;
        const run = core.slice(i, j);
        const prevImm = i > 0 ? core[i - 1] : "";
        const nextImm = j < core.length ? core[j] : "";
        const prev = prevNonSpace(core, i);
        const next = nextNonSpace(core, j);
        // 小数/千分位/时间/日期/版本号/英文词旁的数字不转（3.14、1,000、12:30、MP3、Room 101）。
        const convertible = opts.toFullWidthDigits && paragraphHasCJK &&
          !/[A-Za-z0-9.,:/\-_%]/.test(prevImm) && !/[A-Za-z0-9.,:/\-_%]/.test(nextImm) &&
          !isAsciiLetter(prev) && !isAsciiLetter(next) &&
          (isCJK(prev) || isCJK(next) || FULL_PUNCT.indexOf(prev) >= 0 || FULL_PUNCT.indexOf(next) >= 0);
        if (convertible) {
          out += [...run].map(d => String.fromCharCode(d.charCodeAt(0) + 0xFEE0)).join("");
          counter.add("width", run.length);
        } else out += run;
        i = j;
        continue;
      }

      /* ---- 单个字母转全角（保守） ---- */
      if (isAsciiLetter(ch)) {
        let j = i;
        while (j < core.length && isAsciiLetter(core[j])) j++;
        const run = core.slice(i, j);
        const prevImm = i > 0 ? core[i - 1] : "";
        const nextImm = j < core.length ? core[j] : "";
        if (opts.toFullWidthLetters && run.length === 1 &&
            (isCJK(prevImm) || isCJK(nextImm) || FULL_PUNCT.indexOf(prevImm) >= 0)) {
          out += String.fromCharCode(ch.charCodeAt(0) + 0xFEE0);
          counter.add("width", 1);
        } else out += run;
        i = j;
        continue;
      }

      /* ---- 其余字符原样；已有弯引号参与配对深度 ---- */
      if (ch === "“") doubleDepth++;
      else if (ch === "”") doubleDepth = Math.max(0, doubleDepth - 1);
      else if (ch === "‘") singleDepth++;
      else if (ch === "’") {
        const prevImm = i > 0 ? core[i - 1] : "";
        const nextImm = i + 1 < core.length ? core[i + 1] : "";
        if (!(isAsciiLetter(prevImm) && isAsciiLetter(nextImm))) {
          singleDepth = Math.max(0, singleDepth - 1); // don’t 的撇号不算闭引号
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  /* ================= formatText ================= */

  const LEADING_WS_RE = /^[ \t\u3000\u00a0]+/;
  const TRAILING_WS_RE = /[ \t\u3000\u00a0]+$/;
  const HR_RE = /^([-*_])\1{2,}$/;

  function formatOnce(raw, opts, counter) {

    // 按行切分并保留分隔符（\n / \r\n / \r），blankLines=false 时可逐字还原。
    const parts = raw.split(/(\r\n|\r|\n)/);
    const lines = []; // { raw, sepAfter }
    for (let k = 0; k < parts.length; k += 2) {
      lines.push({ raw: parts[k], sepAfter: parts[k + 1] || "" });
    }
    const contentIdx = [];
    lines.forEach((line, idx) => { if (line.raw.trim() !== "") contentIdx.push(idx); });

    if (!contentIdx.length) {
      if (opts.blankLines) {
        if (raw.length) counter.add("blankLines", 1);
        return "";
      }
      const kept = lines.map(line => {
        if (opts.trimLines && line.raw !== "") { counter.add("trimLines", 1); return ""; }
        return line.raw;
      });
      const textOut = kept.map((s, idx) => s + lines[idx].sepAfter).join("");
      return textOut;
    }

    // 逐段处理：缩进 / 行尾空格 / 段内标点。
    const processed = new Map(); // lineIdx -> 处理后整行
    for (const idx of contentIdx) {
      const lineRaw = lines[idx].raw;
      const leading = (lineRaw.match(LEADING_WS_RE) || [""])[0];
      const rest = lineRaw.slice(leading.length);
      const trailing = (rest.match(TRAILING_WS_RE) || [""])[0];
      const core = rest.slice(0, rest.length - trailing.length);
      const isHr = HR_RE.test(core);
      const isStructural = isHr ||
        /^(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d{1,3}[.)][ \t]+)/.test(core);

      const newCore = isHr ? core : processCore(core, opts, counter);

      let newLeading, trimThisLine = false;
      if (isStructural || opts.indent === "keep") {
        newLeading = leading; // 标题/列表/引用/分隔线与 keep 模式：行首原样
      } else if (opts.indent === "fullwidth") {
        newLeading = FULLWIDTH_INDENT;
        if (leading !== FULLWIDTH_INDENT) counter.add("indent", 1);
      } else { // indent === 'none'
        newLeading = "";
        if (leading.indexOf("\u3000") >= 0) counter.add("indent", 1);
        else if (leading !== "") {
          if (opts.trimLines) trimThisLine = true;
          else counter.add("indent", 1); // 显式要求无缩进
        }
      }
      let newTrailing = trailing;
      if (opts.trimLines && trailing !== "") {
        newTrailing = "";
        trimThisLine = true;
      }
      if (trimThisLine) counter.add("trimLines", 1);
      processed.set(idx, newLeading + newCore + newTrailing);
    }

    let textOut;
    if (opts.blankLines) {
      const sepTarget = opts.blankLineBetweenParagraphs ? "\n\n" : "\n";
      if (contentIdx[0] > 0) counter.add("blankLines", 1);              // 首部空行
      if (contentIdx[contentIdx.length - 1] < lines.length - 1) {
        counter.add("blankLines", 1);                                   // 尾部空行（含结尾换行）
      }
      const chunks = [];
      contentIdx.forEach((idx, n) => {
        if (n > 0) {
          const prevIdx = contentIdx[n - 1];
          let originalSep = "";
          for (let k = prevIdx; k < idx; k++) {
            originalSep += lines[k].sepAfter;
            if (k + 1 < idx) originalSep += lines[k + 1].raw;
          }
          if (originalSep !== sepTarget) counter.add("blankLines", 1);
          chunks.push(sepTarget);
        }
        chunks.push(processed.get(idx));
      });
      textOut = chunks.join("");
    } else {
      textOut = lines.map((line, idx) => {
        let s;
        if (processed.has(idx)) s = processed.get(idx);
        else if (opts.trimLines && line.raw !== "") { counter.add("trimLines", 1); s = ""; }
        else s = line.raw;
        return s + line.sepAfter;
      }).join("");
    }

    return textOut;
  }

  function formatText(text, options) {
    const opts = resolveOptions(options);
    const counter = makeCounter();
    let current = asText(text);
    // 迭代到固定点：相邻标点的转换可能改变彼此语境（如直引号转弯后句末标点的判定），
    // 多跑一遍保证幂等；计数跨遍累加，每遍只计真正发生的改动。
    for (let pass = 0; pass < 4; pass++) {
      const next = formatOnce(current, opts, counter);
      if (next === current) break;
      current = next;
    }
    return Object.assign({ text: current }, counter.result());
  }

  /* ================= detectLongParagraphs ================= */

  function nonSpaceLength(s) { return Array.from(s.replace(/\s/g, "")).length; }

  function detectLongParagraphs(text, maxCharsOrOptions) {
    const raw = asText(text);
    const maxRaw = maxCharsOrOptions && typeof maxCharsOrOptions === "object"
      ? maxCharsOrOptions.maxChars : maxCharsOrOptions;
    const maxNum = Math.floor(Number(maxRaw));
    const maxChars = Number.isFinite(maxNum) && maxNum > 0 ? maxNum : 500;

    // 切行并记录每行在原文中的起始下标。
    const rawLines = [];
    let start = 0;
    const sepRe = /\r\n|\r|\n/g;
    let m;
    while ((m = sepRe.exec(raw)) !== null) {
      rawLines.push({ raw: raw.slice(start, m.index), start });
      start = m.index + m[0].length;
    }
    rawLines.push({ raw: raw.slice(start), start });

    const results = [];
    let paragraphIndex = -1;
    rawLines.forEach((line, lineIndex) => {
      const leading = (line.raw.match(LEADING_WS_RE) || [""])[0];
      const rest = line.raw.slice(leading.length);
      const trailing = (rest.match(TRAILING_WS_RE) || [""])[0];
      const core = rest.slice(0, rest.length - trailing.length);
      if (core === "") return;
      paragraphIndex++;
      const length = nonSpaceLength(core);
      if (length <= maxChars) return;

      // 候选拆分点：句末标点之后（闭引号/闭括号跟随前一句）。
      const candidates = [];
      for (let i = 0; i < core.length; i++) {
        const ch = core[i];
        const isSentenceEnd = "。！？".indexOf(ch) >= 0 ||
          (ch === "…" && core[i - 1] === "…" && core[i + 1] !== "…");
        if (!isSentenceEnd) continue;
        let boundary = i + 1;
        while (boundary < core.length && "”’」』）\u3011》\"')]".indexOf(core[boundary]) >= 0) boundary++;
        if (boundary >= core.length) continue; // 段尾句号不是拆分点
        const charsBefore = nonSpaceLength(core.slice(0, boundary));
        if (charsBefore <= 0 || charsBefore >= length) continue;
        if (!candidates.length || candidates[candidates.length - 1].paragraphOffset !== boundary) {
          candidates.push({ paragraphOffset: boundary, charsBefore });
        }
      }

      // 按「尽量等分、每段尽量 <= maxChars」贪心挑拆分点。
      const segmentsNeeded = Math.ceil(length / maxChars);
      const minSegment = Math.max(1, Math.min(20, Math.floor(maxChars / 2) || 1));
      const chosen = [];
      let prevBefore = 0;
      for (let k = 1; k < segmentsNeeded; k++) {
        const ideal = (length * k) / segmentsNeeded;
        const remainingSegments = segmentsNeeded - k;
        let best = null, bestScore = Infinity;
        for (const cand of candidates) {
          if (cand.charsBefore <= prevBefore) continue;
          if (cand.charsBefore - prevBefore < minSegment) continue;
          if (length - cand.charsBefore < minSegment) continue;
          let score = Math.abs(cand.charsBefore - ideal);
          if (cand.charsBefore - prevBefore > maxChars) score += length;      // 本段超限，重罚
          if (length - cand.charsBefore > maxChars * remainingSegments) score += length;
          if (score < bestScore) { bestScore = score; best = cand; }
        }
        if (!best) break;
        chosen.push(best);
        prevBefore = best.charsBefore;
      }

      const paraStart = line.start + leading.length;
      const segmentLengths = [];
      let prev = 0;
      for (const point of chosen) {
        segmentLengths.push(point.charsBefore - prev);
        prev = point.charsBefore;
      }
      segmentLengths.push(length - prev);

      results.push({
        index: paragraphIndex,
        lineIndex,
        lineNumber: lineIndex + 1,
        start: paraStart,
        end: paraStart + core.length,
        length,
        maxChars,
        text: core,
        preview: core.length > 80 ? core.slice(0, 80) + "…" : core,
        splitPoints: chosen.map(point => ({
          offset: paraStart + point.paragraphOffset,
          paragraphOffset: point.paragraphOffset,
          charsBefore: point.charsBefore,
          charsAfter: length - point.charsBefore,
        })),
        segmentLengths,
        suggestion: chosen.length
          ? "建议在句号处拆成 " + segmentLengths.length + " 段（约 " + segmentLengths.join(" / ") + " 字）"
          : "整段没有句号等句末标点，建议人工找语义停顿处拆分",
      });
    });
    return results;
  }

  return {
    formatText,
    detectLongParagraphs,
    DEFAULT_OPTIONS,
    CHANGE_LABELS,
  };
});
