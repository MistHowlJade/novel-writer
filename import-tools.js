"use strict";
/*
 * 墨间 · 多格式导入解析纯函数模块（import-tools）
 * 浏览器中挂到 window.MojianImportTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库；只做纯文本层解析，不读文件、不碰 DOMParser。
 *
 * 提供：
 *   parseMarkdownNovel(mdText, fallbackTitle)    Markdown 小说 → { title, author, genre, tags, intro, volumes, chapters }
 *   parseHtmlNovel(htmlText, fallbackTitle)      HTML 导出文件 → 同上结构
 *   parseEpub(bytes, fallbackTitle)              EPUB 文件字节 → 同上结构（异步，卷页还原分卷）
 *                                                volumes: [{ id, title, intro }]，章带 volumeId 表示归卷
 *                                                （兼容新增：无卷时 volumes=[]、章不带 volumeId）
 *   detectEncodingHint(bytes)                    BOM / 字节特征 → { encoding, confidence, reason }
 *   decodeTextBytes(bytes, encodingLabel)        用 TextDecoder 解码并去 BOM
 *   mergeImportedChapters(existing, imported, strategy)
 *                                                导入合并策略 → { chapters, stats }，不修改入参
 *
 * chapters 元素为 { title, content, volumeId? }（merge 时保留入参章节的其它字段，如 id/volumeId）。
 * title 优先级：front matter / <title>·<h1> 等文档内标题 > fallbackTitle > 「未命名小说」。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianImportTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }
  function normalizeNewlines(s) { return toStr(s).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"); }

  /* ================================================================
   * 通用：章节标题识别与纯文本切章
   * ================================================================ */

  // 与 core.js 的切章口径一致：第X章/节/回/卷/集/部/篇、Chapter N、序章/楔子/引子/尾声/后记/番外。
  // 整行不超过 60 字才算标题，避免把正文句子误判为章名。
  const CHAPTER_TITLE_RE = /^(第[0-9一二三四五六七八九十百千零两]+[章节回卷集部篇].{0,40}|Chapter\s+\d+.{0,40}|序章.{0,40}|楔子.{0,40}|引子.{0,40}|尾声.{0,40}|后记.{0,40}|番外.{0,40})$/i;

  function isChapterTitle(text) {
    const t = toStr(text).trim();
    if (!(t.length > 0 && t.length <= 60 && CHAPTER_TITLE_RE.test(t))) return false;
    // 「第一卷里…」「第一卷 风起，他…」是正文提及，连章也不切（卷行判定见下）
    if (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷[ \t　:：·・\-—_]*(?:完|终|结束)$/.test(t)) return false;
    if (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?:[里中的]|[，。！？!?；;、…])/.test(t)) return false;
    if (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷/.test(t) && /[，。！？!?；;、…]/.test(t)) return false;
    return true;
  }

  /*
   * 卷行启发式（与 core.js / docx.js 同口径，三处零依赖各自复刻）：
   * 「第X卷 卷名」单独成行（Markdown 的 ## 第X卷 同理）才切卷，且整行 ≤40 字、
   * 卷字后不接「里/中/的」、卷名不含句读标点（，。！？；、…），
   * 「第一卷完/终/结束」是卷末标记不当新卷。正文提到「第一卷」只要不在行首
   * 单独成行、或带句读/超长，都不会误切；代价是卷名不以「第X卷」开头、
   * 超 40 字或含句读的卷标题识别不到（按旧行为切章/正文）。
   */
  const VOLUME_TITLE_RE = /^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?![里中的])(.*)$/;
  function isVolumeTitle(text) {
    const t = toStr(text).trim();
    if (!t || t.length > 40) return false;
    const m = t.match(VOLUME_TITLE_RE);
    if (!m) return false;
    if (/[，。！？!?；;、…]/.test(m[1])) return false;
    if (/^[ \t　:：·・\-—_]*(?:完|终|结束)$/.test(m[1])) return false;
    return true;
  }

  // 纯文本按「第X章」等标题行切分。没有标题行时返回 null（由调用方整篇成一章）；
  // 首个标题之前的内容作为 intro 返回（与 Markdown 导出「书名 + 简介 + 章节」的版式对应）。
  function splitPlainChapters(text) {
    const lines = normalizeNewlines(text).split("\n");
    const chapters = [];
    const volumes = [];
    const preface = [];
    let current = null;
    let currentVolume = null;
    let volumeIntroLines = null; // 卷行后、卷内第一章前的文字归 volume.intro
    const flushVolumeIntro = () => {
      if (currentVolume && volumeIntroLines) {
        currentVolume.intro = normalizeBlock(volumeIntroLines.join("\n"));
      }
      volumeIntroLines = null;
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (isVolumeTitle(trimmed)) {
        flushVolumeIntro();
        currentVolume = { id: "volume-" + (volumes.length + 1), title: trimmed, intro: "" };
        volumes.push(currentVolume);
        current = null;
        volumeIntroLines = [];
      } else if (isChapterTitle(trimmed)) {
        flushVolumeIntro();
        current = { title: trimmed, lines: [], volumeId: currentVolume ? currentVolume.id : null };
        chapters.push(current);
      } else if (current) {
        current.lines.push(line);
      } else if (volumeIntroLines) {
        volumeIntroLines.push(line);
      } else {
        preface.push(line);
      }
    }
    flushVolumeIntro();
    if (!chapters.length) return null;
    return {
      intro: normalizeBlock(preface.join("\n")),
      volumes,
      chapters: chapters.map((c) => {
        const chapter = { title: c.title, content: normalizeBlock(c.lines.join("\n")) };
        if (c.volumeId) chapter.volumeId = c.volumeId;
        return chapter;
      }),
    };
  }

  // 段落规范化：行尾空白去掉、连续空行最多保留一个（即段落间 \n\n）、首尾空白去掉。
  // 行内的全角空格缩进（　　）保留，那是中文小说的段首缩进。
  function normalizeBlock(text) {
    return toStr(text)
      .split("\n")
      .map((line) => line.replace(/[ \t]+$/, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function mergeIntro(metaIntro, preface) {
    const a = normalizeBlock(metaIntro);
    const b = normalizeBlock(preface);
    if (!a) return b;
    if (!b || a === b || a.indexOf(b) !== -1) return a;
    if (b.indexOf(a) !== -1) return b;
    return a + "\n\n" + b;
  }

  /* ================================================================
   * 通用：HTML 实体反转义（Markdown 里也可能混有实体）
   * ================================================================ */

  const NAMED_ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
    ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
    hellip: "…", mdash: "—", ndash: "–", middot: "·",
    copy: "©", reg: "®", trade: "™", deg: "°", times: "×", divide: "÷",
    laquo: "«", raquo: "»", bull: "•", dagger: "†", permil: "‰",
    lsaquo: "‹", rsaquo: "›", euro: "€", pound: "£", yen: "¥", cent: "¢",
    sect: "§", para: "¶", plusmn: "±", frac12: "½", sup2: "²", sup3: "³",
    alpha: "α", beta: "β", pi: "π", omega: "ω", infin: "∞", ne: "≠", le: "≤", ge: "≥",
    larr: "←", uarr: "↑", rarr: "→", darr: "↓", harr: "↔",
    hearts: "♥", spades: "♠", clubs: "♣", diams: "♦", check: "✓", cross: "✗",
  };

  function decodeHtmlEntities(text) {
    return toStr(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body) => {
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        if (!isFinite(code) || code <= 0 || code > 0x10FFFF) return whole;
        try { return String.fromCodePoint(code); } catch (e) { return whole; }
      }
      const named = NAMED_ENTITIES[body] != null ? NAMED_ENTITIES[body] : NAMED_ENTITIES[body.toLowerCase()];
      return named != null ? named : whole;
    });
  }

  /* ================================================================
   * 结构化行装配：Markdown 与 HTML 共用
   * 输入 lines 中，标题行用哨兵表示：\u0001H1\u0002书名 / \u0001H2\u0002章名，
   * 其余为已清洗的纯文本行（空行 = 段落分隔）。
   * ================================================================ */

  const H1_MARK = "\u0001H1\u0002";
  const H2_MARK = "\u0001H2\u0002";
  const H3_MARK = "\u0001H3\u0002"; // 仅 Markdown 的 ###（HTML 的 h3 仍按 H2 章节）

  function assembleNovel(lines, meta, fallbackTitle, options) {
    // HTML 的目录/列表纯文本行可能形似卷行（如打印稿 TOC 的「第一卷 风起 1 章」），
    // 故 HTML 只认 h2 卷标题、不认纯文本卷行；Markdown 认纯文本卷行。
    const plainVolumeLines = !options || options.plainVolumeLines !== false;
    const headings = [];
    lines.forEach((line, index) => {
      if (line.indexOf(H1_MARK) === 0) headings.push({ index, level: 1, text: line.slice(H1_MARK.length).trim() });
      else if (line.indexOf(H2_MARK) === 0) headings.push({ index, level: 2, text: line.slice(H2_MARK.length).trim() });
      else if (line.indexOf(H3_MARK) === 0) headings.push({ index, level: 3, text: line.slice(H3_MARK.length).trim() });
    });
    const h1s = headings.filter((h) => h.level === 1);
    const h2s = headings.filter((h) => h.level === 2);
    // 卷标题：#/## 的「第X卷…」（带分卷 Markdown 导出为 # 书名 / ## 卷名 / ### 章名；
    // HTML 打印稿卷名与章名同为 h2，靠卷名模式区分）。纯文本卷行在主循环里识别。
    const volumeIndexes = new Set(
      headings.filter((h) => h.level <= 2 && isVolumeTitle(h.text)).map((h) => h.index)
    );
    const hasVolumeHeadings = volumeIndexes.size > 0;
    // ### 当章仅限带卷导出形态（有卷标题且没有 ## 章）：否则 ### 仍是小节段落（旧行为）。
    const h3AsChapters = hasVolumeHeadings &&
      !headings.some((h) => h.level === 2 && !volumeIndexes.has(h.index));

    // 判定哪一行是书名、哪些行是章节：
    // - 有卷标题：## 非卷标题与（h3AsChapters 时）### 是章节；首个结构标题之前
    //   非章名的 # 是书名，其余 # 按章节切分（归入当前卷）。
    // - 无卷标题时与旧版一致：有 ## 时第一个 ## 之前的首个 # 是书名、## 是章节，
    //   章节开始之后再出现的 # 也按章节切分；只有 # 时首个是章名则全部是章节，
    //   多个 # 且首个不是章名则首个书名其余章节，只有一个 # 是书名
    //   （除非 front matter 已有书名且该 # 与之不同，此时它是章节）。
    let bookHeading = null;
    const chapterIndexes = new Set();
    if (hasVolumeHeadings) {
      const firstStructural = Math.min(
        ...headings.filter((h) => volumeIndexes.has(h.index) || h.level === 2 ||
          (h3AsChapters && h.level === 3)).map((h) => h.index)
      );
      for (const h of headings) {
        if (volumeIndexes.has(h.index)) continue;
        if (h.level === 2 || (h.level === 3 && h3AsChapters)) chapterIndexes.add(h.index);
        else if (h.level === 1) {
          if (!bookHeading && h.index < firstStructural && !isChapterTitle(h.text)) bookHeading = h;
          else chapterIndexes.add(h.index);
        }
      }
    } else if (h2s.length) {
      const firstH2 = h2s[0].index;
      for (const h of headings) {
        if (h.level === 2) chapterIndexes.add(h.index);
        else if (h.level === 1 && h.index < firstH2 && !bookHeading) bookHeading = h;
        else if (h.level === 1) chapterIndexes.add(h.index);
      }
    } else if (h1s.length) {
      const first = h1s[0];
      if (isChapterTitle(first.text)) {
        h1s.forEach((h) => chapterIndexes.add(h.index));
      } else if (h1s.length >= 2 && !(meta.title && first.text !== meta.title)) {
        bookHeading = first;
        h1s.slice(1).forEach((h) => chapterIndexes.add(h.index));
      } else if (h1s.length === 1 && meta.title && first.text !== meta.title) {
        chapterIndexes.add(first.index);
      } else if (h1s.length >= 2) {
        h1s.forEach((h) => chapterIndexes.add(h.index));
      } else {
        bookHeading = first;
      }
    }

    const prefaceLines = [];
    const rawChapters = [];
    const volumes = [];
    let current = null;
    let currentVolume = null;
    let volumeIntroLines = null;
    let headingChapterSeen = false;
    const flushVolumeIntro = () => {
      if (currentVolume && volumeIntroLines) {
        currentVolume.intro = normalizeBlock(volumeIntroLines.join("\n"));
      }
      volumeIntroLines = null;
    };
    const startVolume = (titleText) => {
      flushVolumeIntro();
      currentVolume = { id: "volume-" + (volumes.length + 1), title: titleText, intro: "" };
      volumes.push(currentVolume);
      current = null;
      volumeIntroLines = [];
    };
    const startChapter = (titleText) => {
      flushVolumeIntro();
      current = {
        title: titleText || ("第" + (rawChapters.length + 1) + "章"),
        lines: [],
        volumeId: currentVolume ? currentVolume.id : null,
      };
      rawChapters.push(current);
    };
    lines.forEach((line, index) => {
      if (bookHeading && index === bookHeading.index) return;
      if (volumeIndexes.has(index)) {
        startVolume(headings.find((h) => h.index === index).text);
        return;
      }
      if (chapterIndexes.has(index)) {
        headingChapterSeen = true;
        startChapter(headings.find((h) => h.index === index).text);
        return;
      }
      if (line.indexOf(H1_MARK) === 0 || line.indexOf(H2_MARK) === 0) return; // 理论上不会走到
      if (line.indexOf(H3_MARK) === 0) {
        // 非章节的 ### 小节标题作为段落保留（旧行为）
        const text = line.slice(H3_MARK.length);
        if (current) current.lines.push(text);
        else if (volumeIntroLines) volumeIntroLines.push(text);
        else prefaceLines.push(text);
        return;
      }
      const trimmed = line.trim();
      // 纯文本卷行（TXT 式「第X卷 卷名」单独成行，Markdown/HTML 正文里同理）
      if (plainVolumeLines && isVolumeTitle(trimmed)) {
        startVolume(trimmed);
        return;
      }
      // 卷内纯文本章行：仅当还没出现标题章节时切（如 ## 卷名 后跟「第一章」纯文本行）；
      // 已有标题章节后，章名式行按正文处理，避免正文提及被误切。
      if (currentVolume && !headingChapterSeen && isChapterTitle(trimmed)) {
        startChapter(trimmed);
        return;
      }
      if (current) current.lines.push(line);
      else if (volumeIntroLines) volumeIntroLines.push(line);
      else prefaceLines.push(line);
    });
    flushVolumeIntro();

    const title = (meta.title || "").trim()
      || (bookHeading ? bookHeading.text : "")
      || toStr(fallbackTitle).trim()
      || "未命名小说";
    const preface = normalizeBlock(prefaceLines.join("\n"));

    let chapters;
    let intro;
    if (rawChapters.length) {
      chapters = rawChapters.map((c) => {
        const chapter = { title: c.title, content: normalizeBlock(c.lines.join("\n")) };
        if (c.volumeId) chapter.volumeId = c.volumeId;
        return chapter;
      });
      intro = mergeIntro(meta.intro, preface);
    } else {
      // 没有章节标题：正文里再按「第X章」纯文本行切分；仍没有则整篇一章。
      const split = splitPlainChapters(preface);
      if (split) {
        chapters = split.chapters;
        intro = mergeIntro(meta.intro, split.intro);
        // 纯文本卷行已在主循环消费，split.volumes 通常为空；防御性合并并重排 id 引用
        if (split.volumes.length && !volumes.length) volumes.push(...split.volumes);
      } else if (volumes.length && volumes[volumes.length - 1].intro && !preface) {
        // 只有卷标题 + 正文：正文合成一章归入最后一卷，不吞进卷简介
        const last = volumes[volumes.length - 1];
        chapters = [{ title: "第一章", content: last.intro, volumeId: last.id }];
        last.intro = "";
        intro = normalizeBlock(meta.intro);
      } else {
        chapters = [{ title: "第一章", content: preface }];
        intro = normalizeBlock(meta.intro);
      }
    }

    return {
      title,
      author: (meta.author || "").trim(),
      genre: (meta.genre || "").trim(),
      tags: Array.isArray(meta.tags) ? meta.tags.slice() : [],
      intro,
      volumes,
      chapters,
    };
  }

  /* ================================================================
   * 1. Markdown 解析
   * ================================================================ */

  const FRONT_MATTER_KEYS = {
    title: "title", name: "title", "书名": "title",
    author: "author", writer: "author", "作者": "author",
    genre: "genre", category: "genre", type: "genre", "类型": "genre", "分类": "genre",
    tags: "tags", tag: "tags", keywords: "tags", "标签": "tags",
    intro: "intro", description: "intro", summary: "intro", synopsis: "intro", "简介": "intro",
  };

  function stripQuotes(v) {
    const s = toStr(v).trim();
    if (s.length >= 2 && s[0] === "\"" && s[s.length - 1] === "\"") {
      // 双引号标量按 YAML/JSON 转义还原（墨间导出用 JSON.stringify 写
      // front matter，作者名里的引号/冒号靠转义保真）；解析不了退回剥引号。
      try { const parsed = JSON.parse(s); if (typeof parsed === "string") return parsed.trim(); } catch { /* 退回旧口径 */ }
      return s.slice(1, -1).trim();
    }
    if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
      return s.slice(1, -1).replace(/''/g, "'").trim(); // YAML 单引号 '' 转义
    }
    return s;
  }

  function parseTagList(value) {
    let s = toStr(value).trim();
    if (s[0] === "[" && s[s.length - 1] === "]") s = s.slice(1, -1);
    // 按分隔符切分，但引号内的逗号是标签本身的一部分（如 "热血,燃"），不切。
    const parts = [];
    let cur = "";
    let quote = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quote === "\"" && ch === "\\" && i + 1 < s.length) { cur += ch + s[++i]; continue; }
      if (quote && ch === quote) { quote = ""; cur += ch; continue; }
      if (!quote && (ch === "\"" || ch === "'") && cur.trim() === "") { quote = ch; cur += ch; continue; }
      if (!quote && /[,，、;；|/]/.test(ch)) { parts.push(cur); cur = ""; continue; }
      cur += ch;
    }
    parts.push(cur);
    return parts.map((t) => stripQuotes(t)).filter(Boolean);
  }

  // 解析文件头 YAML front matter（--- ... --- 或 --- ... ...），只取小说相关字段，
  // 支持 tags 的 [a, b] / 逗号分隔 / 缩进「- item」列表，以及 intro 的 | > 块标量。
  function extractFrontMatter(text) {
    const meta = { title: "", author: "", genre: "", tags: [], intro: "" };
    const lines = text.split("\n");
    if (!lines.length || lines[0].trim() !== "---") return { meta, body: text };
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === "---" || t === "...") { end = i; break; }
    }
    if (end === -1) return { meta, body: text }; // 没有闭合就不是 front matter，别吞正文

    let listKey = null;   // 当前正在收集「- item」的字段
    let blockKey = null;  // 当前正在收集块标量（| 或 >）的字段
    const blockLines = [];
    const flushBlock = () => {
      if (blockKey) meta[blockKey] = normalizeBlock(blockLines.join("\n"));
      blockKey = null;
      blockLines.length = 0;
    };

    for (let i = 1; i < end; i++) {
      const line = lines[i];
      const item = line.match(/^\s*-\s+(.*)$/);
      if (item && listKey && !blockKey) {
        const value = stripQuotes(item[1]);
        if (value) {
          if (listKey === "tags") meta.tags.push(value);
          else if (!meta[listKey]) meta[listKey] = value;
        }
        continue;
      }
      if (blockKey && (/^\s+\S/.test(line) || line.trim() === "")) {
        blockLines.push(line.replace(/^\s{1,4}/, ""));
        continue;
      }
      flushBlock();
      listKey = null;
      const kv = line.match(/^([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff-]*)\s*[:：]\s*(.*)$/);
      if (!kv) continue;
      const field = FRONT_MATTER_KEYS[kv[1].toLowerCase()] || FRONT_MATTER_KEYS[kv[1]];
      if (!field) continue;
      const value = kv[2].trim();
      if (value === "|" || value === ">" || value === "|-" || value === ">-") {
        blockKey = field === "tags" ? null : field;
        continue;
      }
      if (value === "") { listKey = field; continue; }
      if (field === "tags") meta.tags = meta.tags.concat(parseTagList(value));
      else meta[field] = stripQuotes(value);
    }
    flushBlock();
    meta.tags = Array.from(new Set(meta.tags));
    return { meta, body: lines.slice(end + 1).join("\n") };
  }

  // 行内 Markdown 清洗：图片删掉、链接留文字、代码/加粗/斜体/删除线去标记留内容、
  // 内嵌 HTML 标签去掉（<br> 换行）、转义符还原、实体反转义。
  function cleanInlineMarkdown(text) {
    let s = toStr(text);
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "");            // ![alt](url) 图片整段删除
    s = s.replace(/!\[([^\]]*)\]\[[^\]]*\]/g, "");           // ![alt][ref]
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");           // [文字](url) → 文字
    s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");          // [文字][ref] → 文字
    s = s.replace(/<((?:https?|ftp):\/\/[^>\s]+)>/g, "$1");  // <https://…> 自动链接留地址
    s = s.replace(/<br\s*\/?>/gi, "\n");
    s = s.replace(/<\/?[a-zA-Z][^>]*>/g, "");                 // 其余内嵌 HTML 标签
    s = s.replace(/``([^`]+)``/g, "$1");                      // ``code``
    s = s.replace(/`([^`]+)`/g, "$1");                        // `code`
    // 强调标记重复剥两轮，处理 ***粗斜体***、**粗 *斜* 体** 这类嵌套
    for (let i = 0; i < 2; i++) {
      s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "$1");
      s = s.replace(/___([^_]+)___/g, "$1");
      s = s.replace(/\*\*([^*]+)\*\*/g, "$1");
      s = s.replace(/__([^_]+)__/g, "$1");
      s = s.replace(/~~([^~]+)~~/g, "$1");
      s = s.replace(/==([^=]+)==/g, "$1");
      s = s.replace(/\*([^*\n]+)\*/g, "$1");
      s = s.replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, "$1$2");
    }
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, "$1");     // \* 等转义还原
    s = decodeHtmlEntities(s);
    return s;
  }

  // 一行 Markdown → 纯文本行（可能含 \n，如 <br>）；返回 null 表示整行删除（分隔线、链接定义、表格分隔行）。
  function cleanMarkdownLine(line) {
    let s = toStr(line);
    if (/^\s{0,3}\[[^\]]+\]:\s*\S+/.test(s)) return null;      // [ref]: url 链接定义
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(s)) return null; // --- *** ___ 分隔线
    s = s.replace(/^(\s*>\s?)+/, "");                          // 引用块 > 前缀（含嵌套 >>）
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(s) && s.indexOf("-") !== -1 && s.indexOf("|") !== -1) return null; // 表格分隔行
    if (/^\s*\|.*\|\s*$/.test(s)) {                            // 表格行 → 单元格以空格连接
      s = s.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(" ");
    }
    s = s.replace(/^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, ""); // 列表 / 任务列表标记
    s = s.replace(/^\s{4}/, "");                               // 缩进代码块的四空格
    return cleanInlineMarkdown(s);
  }

  function parseMarkdownNovel(mdText, fallbackTitle) {
    const text = normalizeNewlines(mdText).replace(/[\u0001-\u0003]/g, "");
    const extracted = extractFrontMatter(text);
    const meta = extracted.meta;
    const lines = [];
    let inFence = false;
    for (const rawLine of extracted.body.split("\n")) {
      if (/^\s{0,3}(```|~~~)/.test(rawLine)) { inFence = !inFence; continue; }
      if (inFence) { lines.push(rawLine); continue; } // 代码块内容原样保留，只去围栏
      const heading = rawLine.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (heading) {
        const level = heading[1].length;
        const headingText = cleanInlineMarkdown(heading[2]).trim();
        if (level === 1) lines.push(H1_MARK + headingText);
        else if (level === 2) lines.push(H2_MARK + headingText);
        else if (level === 3) lines.push(H3_MARK + headingText); // 带卷导出时 ### 是章名，否则小节段落
        else lines.push(headingText); // #### 及以下小节标题作为段落保留
        continue;
      }
      const cleaned = cleanMarkdownLine(rawLine);
      if (cleaned === null) continue;
      // <br> 清洗后一行可能变成多行，逐行入列
      for (const part of cleaned.split("\n")) lines.push(part);
    }
    return assembleNovel(lines, meta, fallbackTitle);
  }

  /* ================================================================
   * 2. HTML 解析（正则，不用 DOMParser；容忍属性、嵌套标签、Word 导出杂质）
   * ================================================================ */

  function stripTags(html) {
    return toStr(html).replace(/<[^>]*>/g, "");
  }

  function parseTagAttrs(tagText) {
    const attrs = {};
    const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m;
    while ((m = re.exec(tagText)) !== null) {
      attrs[m[1].toLowerCase()] = m[2] != null ? m[2] : (m[3] != null ? m[3] : m[4]);
    }
    return attrs;
  }

  function parseHtmlNovel(htmlText, fallbackTitle) {
    let html = normalizeNewlines(htmlText).replace(/[\u0001-\u0003]/g, "");
    const meta = { title: "", author: "", genre: "", tags: [], intro: "" };

    // <title> 与 <meta> 先提取（随后整个 <head> 会被删掉）
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
    if (titleMatch) meta.title = decodeHtmlEntities(stripTags(titleMatch[1])).trim();
    const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
    for (const tag of metaTags) {
      const attrs = parseTagAttrs(tag);
      const name = (attrs.name || attrs.property || "").toLowerCase();
      const content = decodeHtmlEntities(attrs.content || "").trim();
      if (!content) continue;
      if (name === "author" && !meta.author) meta.author = content;
      else if ((name === "description" || name === "og:description") && !meta.intro) meta.intro = content;
      else if (name === "keywords" && !meta.tags.length) meta.tags = parseTagList(content);
    }

    // 去注释（含 Word 条件注释）、脚本/样式/头等非正文块、XML/DOCTYPE 声明
    html = html.replace(/<!--[\s\S]*?-->/g, "");
    html = html.replace(/<\?[\s\S]*?\?>/g, "");
    html = html.replace(/<!DOCTYPE[^>]*>/gi, "");
    html = html.replace(/<(script|style|noscript|iframe|svg|head|xml)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    html = html.replace(/<(script|style|link|meta|base)\b[^>]*\/?>/gi, "");

    // 标题标签 → 哨兵行；内层嵌套标签（span/b/a 等）剥掉后取纯文本
    const headingToMark = (mark) => (whole, inner) =>
      "\n\n" + mark + decodeHtmlEntities(stripTags(inner)).replace(/\s+/g, " ").trim() + "\n\n";
    html = html.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi, headingToMark(H1_MARK));
    html = html.replace(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]\s*>/gi, headingToMark(H2_MARK));
    html = html.replace(/<h[456]\b[^>]*>([\s\S]*?)<\/h[456]\s*>/gi,
      (whole, inner) => "\n\n" + decodeHtmlEntities(stripTags(inner)).trim() + "\n\n");

    // 块级标签 → 段落分隔；<br> → 换行；<hr> → 段落分隔；图片整段删除
    html = html.replace(/<br\s*\/?>/gi, "\n");
    html = html.replace(/<hr\b[^>]*\/?>/gi, "\n\n");
    html = html.replace(/<img\b[^>]*\/?>/gi, "");
    html = html.replace(/<\/?(p|div|li|ul|ol|blockquote|pre|table|thead|tbody|tr|section|article|header|footer|main|figure|figcaption|dl|dt|dd|address|fieldset|form)\b[^>]*>/gi, "\n\n");
    html = html.replace(/<\/?(td|th)\b[^>]*>/gi, " ");

    // 其余行内标签（span/b/i/a/font/o:p 等 Word 杂质）全部剥掉，实体反转义
    const text = decodeHtmlEntities(stripTags(html));
    const lines = text.split("\n").map((line) => {
      if (line.indexOf(H1_MARK) === 0 || line.indexOf(H2_MARK) === 0 || line.indexOf(H3_MARK) === 0) return line.trim();
      return line.replace(/[ \t\u00a0]+/g, " ").trim();
    });
    // <h1> 书名与 <title> 冲突时 assembleNovel 以 meta.title 为准；
    // 但网页另存的 <title> 常带站点后缀，h1 更可信——两者都有且不同时让 h1 赢。
    const h1Line = lines.find((l) => l.indexOf(H1_MARK) === 0);
    if (h1Line && meta.title) {
      const h1Text = h1Line.slice(H1_MARK.length).trim();
      if (h1Text && h1Text !== meta.title && !isChapterTitle(h1Text)) meta.title = "";
    }
    return assembleNovel(lines, meta, fallbackTitle, { plainVolumeLines: false });
  }

  /* ================================================================
   * 3. 编码提示与解码
   * ================================================================ */

  function toBytes(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(bytes)) {
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    if (Array.isArray(bytes)) return Uint8Array.from(bytes);
    throw new TypeError("bytes 需要 Uint8Array / ArrayBuffer / 字节数组");
  }

  // 严格扫描 UTF-8：统计合法多字节序列与非法字节（含过长编码、代理区、超 U+10FFFF）。
  function scanUtf8(bytes) {
    let multibyte = 0;
    let invalid = 0;
    let nonAscii = 0;
    let i = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b < 0x80) { i++; continue; }
      nonAscii++;
      let need = 0;
      let minSecond = 0x80;
      let maxSecond = 0xBF;
      if (b >= 0xC2 && b <= 0xDF) need = 1;
      else if (b === 0xE0) { need = 2; minSecond = 0xA0; }
      else if (b >= 0xE1 && b <= 0xEC) need = 2;
      else if (b === 0xED) { need = 2; maxSecond = 0x9F; }
      else if (b >= 0xEE && b <= 0xEF) need = 2;
      else if (b === 0xF0) { need = 3; minSecond = 0x90; }
      else if (b >= 0xF1 && b <= 0xF3) need = 3;
      else if (b === 0xF4) { need = 3; maxSecond = 0x8F; }
      if (!need || i + need > bytes.length - 1) {
        invalid++;
        i++;
        continue;
      }
      let ok = bytes[i + 1] >= minSecond && bytes[i + 1] <= maxSecond;
      for (let k = 2; ok && k <= need; k++) {
        ok = bytes[i + k] >= 0x80 && bytes[i + k] <= 0xBF;
      }
      if (ok) {
        multibyte++;
        nonAscii += need;
        i += need + 1;
      } else {
        invalid++;
        i++;
      }
    }
    return { multibyte, invalid, nonAscii };
  }

  // GBK 结构扫描：ASCII 单字节 + 双字节（首字节 0x81–0xFE，尾字节 0x40–0xFE 且非 0x7F）。
  function scanGbk(bytes) {
    let pairs = 0;
    let invalid = 0;
    let i = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b < 0x80) { i++; continue; }
      const trail = i + 1 < bytes.length ? bytes[i + 1] : -1;
      if (b >= 0x81 && b <= 0xFE && trail >= 0x40 && trail <= 0xFE && trail !== 0x7F) {
        pairs++;
        i += 2;
      } else {
        invalid++;
        i++;
      }
    }
    return { pairs, invalid };
  }

  /*
   * 编码提示（供 TXT 导入时选 TextDecoder 标签）：
   * - BOM 是确证：EF BB BF → utf-8，FF FE → utf-16le，FE FF → utf-16be，confidence 0.99。
   * - 无 BOM 的 UTF-16 只能靠 NUL 分布启发：ASCII/换行在 UTF-16 里一侧字节为 0，
   *   奇数位（LE）或偶数位（BE）NUL 占比明显占优时提示；纯中文无 BOM 时不保证识别。
   * - 合法 UTF-8（含多字节）→ utf-8 高置信；纯 ASCII 与 GBK 兼容，置信放低。
   * - UTF-8 非法字节比例高 → 疑似 GBK（旧版中文 TXT 常见），再用 GBK 双字节结构
   *   吻合度调置信；这只是启发式，confidence 不会给满。
   */
  function detectEncodingHint(bytes) {
    const b = toBytes(bytes);
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
      return { encoding: "utf-8", confidence: 0.99, reason: "检测到 UTF-8 BOM（EF BB BF）" };
    }
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
      return { encoding: "utf-16le", confidence: 0.99, reason: "检测到 UTF-16LE BOM（FF FE）" };
    }
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
      return { encoding: "utf-16be", confidence: 0.99, reason: "检测到 UTF-16BE BOM（FE FF）" };
    }
    if (!b.length) {
      return { encoding: "utf-8", confidence: 0.5, reason: "空文件，默认按 UTF-8" };
    }

    // 无 BOM 的 UTF-16：看 NUL 落在奇数位还是偶数位
    const pairs = Math.floor(b.length / 2);
    if (pairs >= 4) {
      let zeroOdd = 0;
      let zeroEven = 0;
      for (let i = 0; i < pairs * 2; i++) {
        if (b[i] === 0) { if (i % 2) zeroOdd++; else zeroEven++; }
      }
      if (zeroOdd / pairs >= 0.2 && zeroOdd >= zeroEven * 3 + 2) {
        return { encoding: "utf-16le", confidence: 0.85, reason: "无 BOM，但奇数位 NUL 字节占比高，疑似 UTF-16LE" };
      }
      if (zeroEven / pairs >= 0.2 && zeroEven >= zeroOdd * 3 + 2) {
        return { encoding: "utf-16be", confidence: 0.85, reason: "无 BOM，但偶数位 NUL 字节占比高，疑似 UTF-16BE" };
      }
    }

    const utf8 = scanUtf8(b);
    if (utf8.invalid === 0) {
      if (utf8.multibyte > 0) {
        return { encoding: "utf-8", confidence: 0.97, reason: "字节序列完全符合 UTF-8（含多字节字符）" };
      }
      return { encoding: "utf-8", confidence: 0.65, reason: "纯 ASCII 字节，UTF-8 与 GBK 均可解码，默认 UTF-8" };
    }

    const invalidRatio = utf8.invalid / Math.max(1, utf8.nonAscii);
    const gbk = scanGbk(b);
    const pct = Math.round(invalidRatio * 100);
    if (gbk.pairs > 0 && gbk.invalid <= Math.max(2, gbk.pairs * 0.1)) {
      const confidence = Math.min(0.9, 0.6 + invalidRatio * 0.3);
      return {
        encoding: "gbk",
        confidence: Math.round(confidence * 100) / 100,
        reason: "UTF-8 非法字节比例约 " + pct + "%，且字节结构符合 GBK 双字节编码，疑似 GBK",
      };
    }
    return {
      encoding: "gbk",
      confidence: 0.4,
      reason: "UTF-8 非法字节比例约 " + pct + "%，GBK 结构也不典型，疑似 GBK 或其它旧编码，建议人工确认",
    };
  }

  const ENCODING_LABELS = {
    "utf8": "utf-8", "utf-8": "utf-8",
    "utf-16": "utf-16le", "utf16le": "utf-16le", "utf-16le": "utf-16le",
    "utf16be": "utf-16be", "utf-16be": "utf-16be",
    "gbk": "gbk", "gb2312": "gbk", "gb-2312": "gbk", "gb18030": "gb18030",
    "ascii": "utf-8", "us-ascii": "utf-8",
  };

  // 用 TextDecoder 解码（Node 与浏览器全局都有）并去掉 BOM 字符。
  // encodingLabel 省略或不认识时，先用 detectEncodingHint 猜。
  function decodeTextBytes(bytes, encodingLabel) {
    const b = toBytes(bytes);
    let label = ENCODING_LABELS[toStr(encodingLabel).trim().toLowerCase()];
    if (!label) label = detectEncodingHint(b).encoding;
    let text;
    try {
      text = new TextDecoder(label).decode(b);
    } catch (e) {
      text = new TextDecoder("utf-8").decode(b);
    }
    return text.replace(/^\uFEFF/, "");
  }

  /* ================================================================
   * 4. 导入合并策略
   * ================================================================ */

  const MERGE_STRATEGIES = ["append", "replace-empty", "skip-duplicate-title"];

  function cloneChapter(chapter) {
    const c = chapter && typeof chapter === "object" ? chapter : {};
    const copy = {};
    for (const key of Object.keys(c)) copy[key] = c[key];
    copy.title = toStr(c.title);
    copy.content = toStr(c.content);
    return copy;
  }

  function normalizeTitleKey(title) {
    return toStr(title).replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
  }

  /*
   * 把导入章节合并进现有章节，返回 { chapters, stats }，不修改入参（章节浅拷贝）。
   * stats: { strategy, existingCount, importedCount, added, filled, skipped, total }
   * - append：全部追加（同名也保留）。
   * - skip-duplicate-title：与现有（或本批已加入）章节同名（去空白后比较）则跳过，其余追加；
   *   无标题的导入章不参与去重，照常追加。
   * - replace-empty：同名且现有章为空 → 填入内容（保留现有章的 id 等字段）；
   *   同名且现有章非空 → 跳过，绝不覆盖已有正文；
   *   新名章节优先填入第一个尚未被填的空章（标题与内容一并换成导入的，保留 id），
   *   没有空章可填时追加。适合「新书只有一个空的第一章，导入整本」的场景。
   * 未知 strategy 直接抛错，避免拼写错误时静默用错策略把正文弄乱。
   */
  function mergeImportedChapters(existing, imported, strategy) {
    const mode = strategy == null || strategy === "" ? "append" : toStr(strategy);
    if (MERGE_STRATEGIES.indexOf(mode) === -1) {
      throw new Error("未知的导入合并策略：" + mode + "（可选：" + MERGE_STRATEGIES.join(" / ") + "）");
    }
    const existingList = Array.isArray(existing) ? existing : [];
    const importedList = Array.isArray(imported) ? imported : [];
    const chapters = existingList.map(cloneChapter);
    const stats = {
      strategy: mode,
      existingCount: existingList.length,
      importedCount: importedList.length,
      added: 0,
      filled: 0,
      skipped: 0,
      total: chapters.length,
    };
    const filledIndexes = new Set();

    for (const rawImported of importedList) {
      const incoming = cloneChapter(rawImported);
      if (mode === "append") {
        chapters.push(incoming);
        stats.added++;
        continue;
      }
      const key = normalizeTitleKey(incoming.title);
      const sameTitleIndex = key
        ? chapters.findIndex((c) => normalizeTitleKey(c.title) === key)
        : -1;

      if (mode === "skip-duplicate-title") {
        if (sameTitleIndex !== -1) stats.skipped++;
        else { chapters.push(incoming); stats.added++; }
        continue;
      }

      // replace-empty
      if (sameTitleIndex !== -1) {
        const target = chapters[sameTitleIndex];
        if (!target.content.trim() && !filledIndexes.has(sameTitleIndex)) {
          target.content = incoming.content;
          filledIndexes.add(sameTitleIndex);
          stats.filled++;
        } else {
          stats.skipped++;
        }
        continue;
      }
      const emptyIndex = chapters.findIndex(
        (c, i) => !c.content.trim() && !filledIndexes.has(i)
      );
      if (emptyIndex !== -1) {
        chapters[emptyIndex].title = incoming.title;
        chapters[emptyIndex].content = incoming.content;
        filledIndexes.add(emptyIndex);
        stats.filled++;
      } else {
        chapters.push(incoming);
        stats.added++;
      }
    }
    stats.total = chapters.length;
    return { chapters, stats };
  }

  /* ================================================================
   * 3. EPUB 解析：ZIP 中央目录 → container.xml → OPF（元数据/manifest/spine）
   *    → 按 spine 顺序把 XHTML 转纯文本章节。封面/标题页/目录页不算章，
   *    epub:type="part" 卷标题页还原为分卷（墨间自己导出的 EPUB 可往返）。
   *    只解 store/deflate 两类条目；带 DRM 加密正文的 EPUB 明示拒绝，
   *    字体混淆（encryption.xml 只列字体文件）不影响正文导入。
   * ================================================================ */

  function epubZipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    const minPos = Math.max(0, bytes.length - 22 - 65535);
    for (let i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("不是有效的 EPUB 文件（找不到 ZIP 中央目录）");
    const count = view.getUint16(eocd + 10, true);
    if (count > 10000) throw new Error("EPUB 条目过多，已拒绝导入");
    let pos = view.getUint32(eocd + 16, true);
    const entries = new Map();
    for (let n = 0; n < count; n++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error("EPUB 中央目录损坏");
      }
      const method = view.getUint16(pos + 10, true);
      const compressedSize = view.getUint32(pos + 20, true);
      const uncompressedSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const name = decodeTextBytes(bytes.subarray(pos + 46, pos + 46 + nameLen))
        .replace(/\\/g, "/").replace(/^\.\//, "");
      if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error("EPUB 条目头损坏：" + name);
      }
      const dataStart = localOffset + 30 +
        view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      if (!entries.has(name)) {
        entries.set(name, {
          name, method, uncompressedSize,
          compressed: bytes.subarray(dataStart, dataStart + compressedSize)
        });
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function epubInflate(bytes) {
    if (typeof require === "function") {
      try {
        const zlib = require("zlib");
        if (zlib && typeof zlib.inflateRawSync === "function") {
          return Promise.resolve(new Uint8Array(zlib.inflateRawSync(bytes)));
        }
      } catch (e) { /* 落到浏览器路径 */ }
    }
    if (typeof DecompressionStream !== "undefined" &&
        typeof Blob !== "undefined" && typeof Response !== "undefined") {
      const stream = new Blob([bytes]).stream()
        .pipeThrough(new DecompressionStream("deflate-raw"));
      return new Response(stream).arrayBuffer().then(buf => new Uint8Array(buf));
    }
    return Promise.reject(new Error("当前环境不支持 EPUB 解压（需要 DecompressionStream）"));
  }

  // 单条目解压上限 32MB，防 zip 炸弹把页面撑爆；正常章节 XHTML 远小于此。
  async function epubEntryText(entry) {
    if (!entry) return null;
    if (entry.uncompressedSize > 32 * 1024 * 1024) {
      throw new Error("EPUB 里有条目过大（" + entry.name + "），已拒绝导入");
    }
    let data;
    if (entry.method === 0) data = entry.compressed;
    else if (entry.method === 8) data = await epubInflate(entry.compressed);
    else throw new Error("EPUB 用了不支持的压缩方式：" + entry.method);
    if (data.length > 32 * 1024 * 1024) throw new Error("EPUB 条目解压后过大，已拒绝导入");
    return decodeTextBytes(data);
  }

  function epubAttr(tagText, name) {
    const m = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(tagText);
    return m ? decodeHtmlEntities(m[1] != null ? m[1] : m[2]) : "";
  }

  function epubResolveHref(opfDir, href) {
    let h = toStr(href).split("#")[0].trim();
    try { h = decodeURIComponent(h); } catch (e) { /* 坏百分号编码按原文 */ }
    const parts = (opfDir ? opfDir.split("/") : []).concat(h.split("/"));
    const out = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return out.join("/");
  }

  function epubDocToText(xhtml) {
    let html = normalizeNewlines(xhtml);
    const headTitleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
    const headTitle = headTitleMatch
      ? decodeHtmlEntities(stripTags(headTitleMatch[1])).replace(/\s+/g, " ").trim() : "";
    const isPart = /epub:type\s*=\s*(?:"[^"]*\bpart\b[^"]*"|'[^']*\bpart\b[^']*')/i.test(html);
    const isCover = /epub:type\s*=\s*(?:"[^"]*\bcover\b[^"]*"|'[^']*\bcover\b[^']*')/i.test(html);
    const isTitlePage = /epub:type\s*=\s*(?:"[^"]*\btitlepage\b[^"]*"|'[^']*\btitlepage\b[^']*')/i.test(html);
    const isToc = /<nav\b[^>]*epub:type\s*=\s*(?:"[^"]*\btoc\b[^"]*"|'[^']*\btoc\b[^']*')/i.test(html);
    html = html.replace(/<!--[\s\S]*?-->/g, "");
    html = html.replace(/<\?[\s\S]*?\?>/g, "");
    html = html.replace(/<(script|style|noscript|iframe|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    let heading = "";
    html = html.replace(/<h[123]\b[^>]*>([\s\S]*?)<\/h[123]\s*>/i, (whole, inner) => {
      heading = decodeHtmlEntities(stripTags(inner)).replace(/\s+/g, " ").trim();
      return "\n\n";
    });
    html = html.replace(/<br\s*\/?>/gi, "\n");
    html = html.replace(/<\/(p|div|li|blockquote|h[1-6]|tr|section|article)\s*>/gi, "\n\n");
    const text = decodeHtmlEntities(stripTags(html))
      .split("\n").map(line => line.replace(/[ \t　]+/g, " ").trim()).join("\n")
      .replace(/\n{3,}/g, "\n\n").trim();
    return { heading, headTitle, text, isPart, isCover, isTitlePage, isToc };
  }

  async function parseEpub(input, fallbackTitle) {
    let bytes;
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else if (Object.prototype.toString.call(input) === "[object ArrayBuffer]") {
      bytes = new Uint8Array(input);
    } else {
      throw new TypeError("parseEpub 需要 ArrayBuffer 或 Uint8Array");
    }
    const entries = epubZipEntries(bytes);

    const encryption = await epubEntryText(entries.get("META-INF/encryption.xml"));
    if (encryption) {
      const uris = Array.from(encryption.matchAll(/CipherReference[^>]*URI\s*=\s*(?:"([^"]*)"|'([^']*)')/gi))
        .map(m => m[1] != null ? m[1] : m[2]);
      const contentEncrypted = uris.some(uri => !/\.(ttf|otf|woff2?|eot)$/i.test(uri));
      if (contentEncrypted || (!uris.length && /EncryptedData/i.test(encryption))) {
        throw new Error("这本 EPUB 带 DRM 加密，无法导入；请换无加密的 EPUB，或先转成 TXT 再导入");
      }
    }

    const container = await epubEntryText(entries.get("META-INF/container.xml"));
    if (!container) throw new Error("EPUB 缺少 META-INF/container.xml，不是有效的 EPUB");
    const rootfile = container.match(/<rootfile\b[^>]*>/i);
    const opfPath = rootfile ? epubResolveHref("", epubAttr(rootfile[0], "full-path")) : "";
    const opf = opfPath ? await epubEntryText(entries.get(opfPath)) : null;
    if (!opf) throw new Error("EPUB 里找不到 OPF 包文件，不是有效的 EPUB");
    const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : "";

    const dcText = (tag) => {
      const m = opf.match(new RegExp("<dc:" + tag + "\\b[^>]*>([\\s\\S]*?)<\\/dc:" + tag + "\\s*>", "i"));
      return m ? decodeHtmlEntities(stripTags(m[1])).replace(/\s+/g, " ").trim() : "";
    };
    const subjects = Array.from(opf.matchAll(/<dc:subject\b[^>]*>([\s\S]*?)<\/dc:subject\s*>/gi))
      .map(m => decodeHtmlEntities(stripTags(m[1])).replace(/\s+/g, " ").trim()).filter(Boolean);
    const title = dcText("title") || toStr(fallbackTitle).trim() || "导入的作品";

    const manifest = new Map();
    for (const m of opf.matchAll(/<item\b[^>]*>/gi)) {
      const id = epubAttr(m[0], "id");
      if (id) manifest.set(id, {
        href: epubAttr(m[0], "href"),
        mediaType: epubAttr(m[0], "media-type").toLowerCase(),
        properties: epubAttr(m[0], "properties").toLowerCase()
      });
    }
    const spineIds = Array.from(opf.matchAll(/<itemref\b[^>]*>/gi))
      .filter(m => epubAttr(m[0], "linear").toLowerCase() !== "no")
      .map(m => epubAttr(m[0], "idref")).filter(Boolean);
    if (!spineIds.length) throw new Error("EPUB 的阅读顺序（spine）为空，找不到正文章节");

    const volumes = [];
    const chapters = [];
    let currentVolumeId = null;
    for (const idref of spineIds) {
      const item = manifest.get(idref);
      if (!item || !item.href) continue;
      if (item.mediaType && !/xhtml|html/.test(item.mediaType)) continue;
      if (/\bnav\b/.test(item.properties)) continue;
      const entryPath = epubResolveHref(opfDir, item.href);
      const xhtml = await epubEntryText(entries.get(entryPath));
      if (xhtml == null) continue;
      const doc = epubDocToText(xhtml);
      const base = entryPath.split("/").pop().toLowerCase();
      if (doc.isCover || doc.isTitlePage || doc.isToc) continue;
      if (/^(cover|frontcover|title|titlepage)\.(x?html?)$/.test(base)) continue;
      if (doc.isPart || (isVolumeTitle(doc.heading) && !doc.text)) {
        const volume = { id: "volume-" + (volumes.length + 1), title: doc.heading || ("第" + (volumes.length + 1) + "卷") };
        if (doc.text) volume.intro = doc.text;
        volumes.push(volume);
        currentVolumeId = volume.id;
        continue;
      }
      if (!doc.heading && !doc.text) continue;
      const chapter = {
        title: doc.heading || (doc.headTitle && doc.headTitle !== title ? doc.headTitle : "") ||
          ("第" + (chapters.length + 1) + "章"),
        content: doc.text
      };
      if (currentVolumeId) chapter.volumeId = currentVolumeId;
      chapters.push(chapter);
    }
    if (!chapters.length) throw new Error("EPUB 里没找到正文章节，无法导入");
    return {
      title,
      author: dcText("creator"),
      genre: subjects[0] || "",
      tags: subjects.slice(1),
      intro: dcText("description"),
      volumes,
      chapters
    };
  }

  return {
    parseMarkdownNovel,
    parseHtmlNovel,
    parseEpub,
    detectEncodingHint,
    decodeTextBytes,
    mergeImportedChapters,
    isVolumeTitle,
    MERGE_STRATEGIES: MERGE_STRATEGIES.slice(),
  };
});
