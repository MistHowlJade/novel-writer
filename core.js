"use strict";
/*
 * 墨间 · 纯函数核心模块
 * 浏览器中挂到 window.MojianCore；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianCore = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ---------- 字数 ---------- */
  // 与旧版一致：去掉所有空白后计字符数（中文按字计）。
  function wordCount(text = "") {
    return String(text == null ? "" : text).replace(/\s/g, "").length;
  }

  /* ---------- 切章 / 切卷（TXT 导入） ---------- */
  // 识别：第X章/节/回/卷/集/部/篇（阿拉伯或中文数字）、Chapter N、序章/楔子/引子/尾声/后记/番外。
  // 标题行可带 Markdown 的 # 前缀；整行不超过 60 字才算标题，避免把正文句子误判为章名。
  const CHAPTER_TITLE_RE = /^\s*#{0,3}\s*(第[0-9一二三四五六七八九十百千零两]+[章节回卷集部篇].{0,40}|Chapter\s+\d+.{0,40}|序章.{0,40}|楔子.{0,40}|引子.{0,40}|尾声.{0,40}|后记.{0,40}|番外.{0,40})\s*$/i;

  /*
   * 卷行启发式（与 import-tools.js / docx.js 同口径，三处零依赖各自复刻）：
   * 「第X卷 卷名」单独成行才切卷，且整行 ≤40 字、卷字后不接「里/中/的」
   * （「第一卷里记载…」「第一卷的故事…」是正文提及）、卷名部分不含句读标点
   * （，。！？；、…），「第一卷完/终/结束」是卷末标记不当新卷。
   * 正文里提到「第一卷」只要不在行首单独成行、或带句读/超长，都不会误切；
   * 代价是卷名不以「第X卷」开头、超 40 字或含句读的卷行识别不到（按旧行为切章/正文）。
   */
  const VOLUME_TITLE_RE = /^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?![里中的])(.*)$/;
  function isVolumeTitle(text) {
    const t = String(text == null ? "" : text).trim();
    if (!t || t.length > 40) return false;
    const m = t.match(VOLUME_TITLE_RE);
    if (!m) return false;
    if (/[，。！？!?；;、…]/.test(m[1])) return false;
    if (/^[ \t　:：·・\-—_]*(?:完|终|结束)$/.test(m[1])) return false;
    return true;
  }

  // 章标题行判定：卷行先于章行（「第一卷 风起」是卷不是章）；
  // 「第X卷里/中/的…」及带句读的「第X卷…，…」是正文提及，连章也不切。
  function chapterTitleOfLine(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 60 || isVolumeTitle(trimmed)) return null;
    const m = line.match(CHAPTER_TITLE_RE);
    if (!m) return null;
    const title = m[1].trim();
    if (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷[ \t　:：·・\-—_]*(?:完|终|结束)$/.test(title) ||
        /^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?:[里中的]|[，。！？!?；;、…])/.test(title) ||
        (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷/.test(title) && /[，。！？!?；;、…]/.test(title))) {
      return null;
    }
    return title;
  }

  /*
   * splitChaptersWithVolumes(text) -> { chapters, volumes }
   * volumes: [{ id: "volume-1", title, intro }]（顺序即卷序，intro 可为 ""）；
   * chapters: [{ title, content, volumeId? }]，未分卷章不带 volumeId（缺省即未分卷）。
   * 卷行之后、卷内第一章之前的文字归 volume.intro；首卷/首章之前的前言与旧版一致
   * （有正式章名时单独成未分卷「序章」，全篇无章名时整篇为第一章）。
   * 全篇只有卷行 + 正文、没有任何章名时，正文合成一章归入最后一卷（不把正文吞进卷简介）。
   */
  function splitChaptersWithVolumes(text = "") {
    const lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
    const volumes = [];
    const segments = [];
    let current = null; // { title: string|null, lines: [], volumeId }，title 为 null 表示前言段
    let currentVolume = null;
    let volumeIntroLines = null; // 当前卷已开始、卷内第一章未开始时的文字
    const flushVolumeIntro = () => {
      if (currentVolume && volumeIntroLines) {
        currentVolume.intro = volumeIntroLines.join("\n").trim();
      }
      volumeIntroLines = null;
    };
    for (const line of lines) {
      const trimmed = line.trim().replace(/^#{1,3}\s+/, "");
      if (isVolumeTitle(trimmed)) {
        flushVolumeIntro();
        currentVolume = { id: "volume-" + (volumes.length + 1), title: trimmed, intro: "" };
        volumes.push(currentVolume);
        current = null;
        volumeIntroLines = [];
        continue;
      }
      const chapterTitle = chapterTitleOfLine(line);
      if (chapterTitle) {
        flushVolumeIntro();
        current = { title: chapterTitle, lines: [], volumeId: currentVolume ? currentVolume.id : null };
        segments.push(current);
      } else if (volumeIntroLines) {
        volumeIntroLines.push(line);
      } else {
        if (!current) { current = { title: null, lines: [], volumeId: null }; segments.push(current); }
        current.lines.push(line);
      }
    }
    flushVolumeIntro();
    const hasTitled = segments.some(s => s.title !== null);
    const chapters = [];
    for (const seg of segments) {
      const content = seg.lines.join("\n").trim();
      if (seg.title === null) {
        if (!content) continue; // 标题前的空白丢弃
        // 有正式章名时，前言单独成「序章」；全篇无章名时整篇就是第一章。
        chapters.push({ title: hasTitled ? "序章" : "第一章", content });
      } else {
        const chapter = { title: seg.title, content };
        if (seg.volumeId) chapter.volumeId = seg.volumeId;
        chapters.push(chapter);
      }
    }
    if (!chapters.length && volumes.length) {
      // 只有卷行与正文：最后一卷的「简介」实为正文，合成一章归入该卷。
      const last = volumes[volumes.length - 1];
      chapters.push({ title: "第一章", content: last.intro, volumeId: last.id });
      last.intro = "";
    }
    if (!chapters.length) chapters.push({ title: "第一章", content: "" });
    // 丢弃空的序章/前言，但保留空的正式章节（作者可能预留了章名）；只剩一章时也保留。
    return {
      chapters: chapters.filter((c, i, arr) => c.content || arr.length === 1 || c.title !== "序章"),
      volumes
    };
  }

  // 兼容旧调用：只返回章节数组（卷行不再切成章，卷内章带 volumeId）。
  function splitChapters(text = "") {
    return splitChaptersWithVolumes(text).chapters;
  }

  /* ---------- 整书导出文本 ---------- */
  /*
   * novelToText(novel, markdown?) -> string
   * 平铺整书导出（投稿平台常用）：按书序逐章输出、不带卷名行（带卷名走
   * volume-tools 的 exportWithVolumes，界面有「带分卷 TXT/Markdown」按钮）。
   * 回收站章不导出、畸形章节项跳过不崩；无标题章补「第X章」（X 为原序号），
   * 避免正文在导入/投稿时并入上一章。Markdown 且有作者/类型/标签时在文件头
   * 写 YAML front matter（导入层可原样读回，外部工具也认），否则署名在
   * Markdown 往返中丢失；无元数据与 TXT 输出与旧版逐字一致。
   */
  function markdownFrontMatter(n) {
    const clean = v => (typeof v === "string" ? v.trim() : "");
    const author = clean(n.author);
    const genre = clean(n.genre);
    const tags = [];
    if (Array.isArray(n.tags)) n.tags.forEach(t => { const s = clean(t); if (s && !tags.includes(s)) tags.push(s); });
    if (!author && !genre && !tags.length) return "";
    const lines = ["---"];
    if (clean(n.title)) lines.push(`title: ${JSON.stringify(clean(n.title))}`);
    if (author) lines.push(`author: ${JSON.stringify(author)}`);
    if (genre) lines.push(`genre: ${JSON.stringify(genre)}`);
    if (tags.length) lines.push(`tags: [${tags.map(t => JSON.stringify(t)).join(", ")}]`);
    lines.push("---", "");
    return lines.join("\n") + "\n";
  }
  function novelToText(novel, markdown = false) {
    const n = novel || {};
    const chapters = Array.isArray(n.chapters) ? n.chapters : [];
    const head = (markdown ? markdownFrontMatter(n) : "") +
      (markdown ? `# ${n.title || ""}\n\n${n.intro || ""}\n` : `${n.title || ""}\n\n${n.intro || ""}\n`);
    const blocks = [];
    chapters.forEach((chapter, index) => {
      if (!chapter || typeof chapter !== "object" || Array.isArray(chapter)) return;
      if (chapter.trashed) return;
      const title = (typeof chapter.title === "string" && chapter.title.trim())
        ? chapter.title : `第${index + 1}章`;
      blocks.push(`\n${markdown ? "## " : ""}${title}\n\n${chapter.content || ""}\n`);
    });
    return head + blocks.join("\n");
  }


  /*
   * prepareTxtDownload(text) -> string
   * TXT 导出编码兼容：补 UTF-8 BOM 并把换行统一为 CRLF。无 BOM 的
   * UTF-8 中文 TXT 在 Windows 老记事本、部分投稿后台、微信/网盘预览
   * 里会被按 ANSI(GBK) 解码成乱码，LF 换行在老记事本里挤成一行。
   * 已有 BOM 不重复添加；导回墨间时导入层会去 BOM/归一换行，往返无损。
   * 只用于 .txt 下载，JSON/Markdown 不走这里。
   */
  function prepareTxtDownload(text) {
    const s = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    return "\uFEFF" + s.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
  }

  /* ---------- 文本分析 ---------- */
  // 返回：字数、段落数、句子数、平均句长（字/句）、对话字数、对话占比（0~1）、最长段落字数。
  function analyzeText(text = "") {
    const raw = String(text == null ? "" : text);
    const words = wordCount(raw);
    const paragraphs = raw.split(/\n+/).map(p => p.trim()).filter(Boolean);
    const paragraphCount = paragraphs.length;
    const longestParagraph = paragraphs.reduce((max, p) => Math.max(max, wordCount(p)), 0);
    // 句子：按中英文句末标点切分，含实际文字的片段才计一句。
    const sentenceParts = raw.split(/[。！？!?…]+/).filter(s => wordCount(s.replace(/[，、；：,.·—\-「」『』“”"'‘’()（）《》\s]/g, "")) > 0);
    const sentenceCount = sentenceParts.length;
    // 对话：成对引号内的文字（中文弯引号、直角引号、英文双引号）。
    let dialogueWords = 0;
    const dialogueRe = /“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"\n]*)"/g;
    let m;
    while ((m = dialogueRe.exec(raw)) !== null) {
      dialogueWords += wordCount(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "");
    }
    return {
      wordCount: words,
      paragraphCount,
      sentenceCount,
      avgSentenceLength: sentenceCount ? Math.round((words / sentenceCount) * 10) / 10 : 0,
      dialogueWords,
      dialogueRatio: words ? dialogueWords / words : 0,
      longestParagraph
    };
  }

  /* ---------- 查找替换（纯函数，字面量匹配，不使用正则） ---------- */
  function countOccurrences(text, find) {
    if (!find) return 0;
    const s = String(text == null ? "" : text);
    let count = 0, idx = 0;
    while ((idx = s.indexOf(find, idx)) !== -1) { count++; idx += find.length; }
    return count;
  }

  // 统计匹配数。input 为字符串，或章节数组（options.scope: "chapter"|"book"，options.chapterId / chapterIndex 指定本章）。
  function countMatches(input, find, options = {}) {
    if (!find) return 0;
    if (typeof input === "string" || input == null) return countOccurrences(input || "", find);
    const chapters = Array.isArray(input) ? input : [];
    const targets = pickChapters(chapters, options);
    return targets.reduce((sum, i) => sum + countOccurrences(chapters[i] && chapters[i].content, find), 0);
  }

  function pickChapters(chapters, options = {}) {
    const scope = options.scope || "book";
    if (scope === "chapter") {
      let i = -1;
      if (options.chapterId != null) i = chapters.findIndex(c => c && c.id === options.chapterId);
      else if (Number.isInteger(options.chapterIndex)) i = options.chapterIndex;
      else i = 0;
      return i >= 0 && i < chapters.length ? [i] : [];
    }
    return chapters.map((_, i) => i);
  }

  /*
   * findReplace(input, find, replace, options)
   * - input 为字符串：返回 { text, count }（count 为替换次数）。
   * - input 为章节数组：options.scope 为 "chapter"（本章，需 chapterId 或 chapterIndex）或 "book"（全书，默认）。
   *   只替换章节正文 content，不动标题；不修改原数组/原章节对象。
   *   返回 { chapters, count, chapterCounts, affectedIndexes }。
   * find 为空时不做任何替换，count 为 0。
   */
  function findReplace(input, find, replace, options = {}) {
    const needle = find == null ? "" : String(find);
    const replacement = replace == null ? "" : String(replace);
    if (typeof input === "string" || input == null) {
      const text = input == null ? "" : String(input);
      if (!needle) return { text, count: 0 };
      const count = countOccurrences(text, needle);
      return { text: count ? text.split(needle).join(replacement) : text, count };
    }
    const chapters = Array.isArray(input) ? input : [];
    const targets = new Set(pickChapters(chapters, options));
    const chapterCounts = chapters.map(() => 0);
    let count = 0;
    const next = chapters.map((chapter, i) => {
      if (!needle || !targets.has(i) || !chapter) return chapter;
      const c = countOccurrences(chapter.content, needle);
      chapterCounts[i] = c;
      count += c;
      if (!c) return chapter;
      return { ...chapter, content: String(chapter.content || "").split(needle).join(replacement) };
    });
    return {
      chapters: next,
      count,
      chapterCounts,
      affectedIndexes: chapterCounts.map((c, i) => (c > 0 ? i : -1)).filter(i => i >= 0)
    };
  }

  /* ---------- CRC32（IEEE 802.3，ZIP 使用的多项式） ---------- */
  const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    return table;
  })();

  function toBytes(data) {
    if (data == null) return new Uint8Array(0);
    if (typeof data === "string") return new TextEncoder().encode(data);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new TextEncoder().encode(String(data));
  }

  function crc32(data) {
    const bytes = toBytes(data);
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------- ZIP（store 无压缩） ---------- */
  function dosDateTime(date) {
    const d = date instanceof Date && !isNaN(date) ? date : new Date();
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { dosTime, dosDate };
  }

  /*
   * createZip(files) -> Uint8Array
   * files: [{ name, data（string|Uint8Array|ArrayBuffer）, date? }]，全部以 store（无压缩）写入，
   * 文件名按 UTF-8 编码并设置 UTF-8 标志位。文件顺序与传入一致（EPUB 要求 mimetype 在最前）。
   */
  function createZip(files) {
    const list = Array.isArray(files) ? files : [];
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;

    for (const file of list) {
      const nameBytes = encoder.encode(String(file.name || ""));
      const data = toBytes(file.data);
      const crc = crc32(data);
      const { dosTime, dosDate } = dosDateTime(file.date);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);   // local file header signature
      local.setUint16(4, 20, true);           // version needed
      local.setUint16(6, 0x0800, true);       // flags: UTF-8 filename
      local.setUint16(8, 0, true);            // method: store
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true); // compressed size
      local.setUint32(22, data.length, true); // uncompressed size
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);           // extra length
      chunks.push(new Uint8Array(local.buffer), nameBytes, data);

      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);     // central directory signature
      cen.setUint16(4, 20, true);             // version made by
      cen.setUint16(6, 20, true);             // version needed
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);             // store
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      // 30 extra / 32 comment / 34 disk start / 36 internal attrs 均为 0
      cen.setUint32(38, 0, true);             // external attrs
      cen.setUint32(42, offset, true);        // local header offset
      central.push(new Uint8Array(cen.buffer), nameBytes);

      offset += 30 + nameBytes.length + data.length;
    }

    const centralSize = central.reduce((s, c) => s + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);       // end of central directory
    end.setUint16(8, list.length, true);      // entries on this disk
    end.setUint16(10, list.length, true);     // total entries
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);          // central directory offset

    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const total = all.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of all) { out.set(c, pos); pos += c.length; }
    return out;
  }

  /* ---------- EPUB 3 ---------- */
  // 剥 XML 1.0 非法字符：粘贴稿常带 U+000B/U+000C 等控制字符，
  // 原样进 EPUB 会让整包 XML 不良构、阅读器拒开。合法字符
  // （制表/换行/回车/emoji 代理对）逐字保留；孤立代理一并剥。
  function cleanXmlText(s) {
    if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\uD800-\uDFFF]/.test(s)) return s;
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) continue;
      if (c === 0xFFFE || c === 0xFFFF) continue;
      if (c >= 0xD800 && c <= 0xDBFF) {
        const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (next < 0xDC00 || next > 0xDFFF) continue;
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        const prev = i > 0 ? s.charCodeAt(i - 1) : 0;
        if (prev < 0xD800 || prev > 0xDBFF) continue;
      }
      out += s[i];
    }
    return out;
  }

  function escXml(v = "") {
    return cleanXmlText(String(v == null ? "" : v)).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
  }

  function paragraphsToXhtml(content) {
    const paras = String(content || "").split(/\n+/).map(p => p.trim()).filter(Boolean);
    if (!paras.length) return "<p></p>";
    return paras.map(p => `<p>${escXml(p)}</p>`).join("\n");
  }

  function chapterFileName(i) {
    return `chapter-${String(i + 1).padStart(4, "0")}.xhtml`;
  }

  // 由书名+章节生成稳定的 UUID 形状标识（同一本书重复导出标识不变）。
  function stableUuid(seed) {
    const bytes = new Uint8Array(16);
    let h1 = crc32(seed), h2 = crc32(seed + "#2"), h3 = crc32(seed + "#3"), h4 = crc32(seed + "#4");
    [h1, h2, h3, h4].forEach((h, i) => {
      bytes[i * 4] = (h >>> 24) & 0xFF; bytes[i * 4 + 1] = (h >>> 16) & 0xFF;
      bytes[i * 4 + 2] = (h >>> 8) & 0xFF; bytes[i * 4 + 3] = h & 0xFF;
    });
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  /* ---------- 分卷分组（导出用，与 volume-tools.js 同口径） ---------- */
  // core 不依赖 volume-tools，故在此复刻其清洗/分组口径：
  // 卷表非对象项、id 非法项丢弃，id 重复保留第一项（数字与数字字符串等值，
  // 字符串 id 去首尾空白），卷名空白补「第N卷」（N 为清洗后卷序），卷简介只保留非空字符串。
  function isValidVolumeId(id) {
    return (typeof id === "string" && id.trim() !== "") ||
      (typeof id === "number" && Number.isFinite(id));
  }
  function volumeIdKey(id) { return typeof id === "string" ? id.trim() : String(id); }

  function cleanVolumes(volumes) {
    const cleaned = [];
    const seen = new Set();
    (Array.isArray(volumes) ? volumes : []).forEach(item => {
      if (!item || typeof item !== "object" || Array.isArray(item) || !isValidVolumeId(item.id)) return;
      const key = volumeIdKey(item.id);
      if (seen.has(key)) return;
      seen.add(key);
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const intro = typeof item.intro === "string" ? item.intro.trim() : "";
      cleaned.push({
        id: typeof item.id === "string" ? item.id.trim() : item.id,
        title: title || `第${cleaned.length + 1}卷`,
        intro
      });
    });
    return cleaned;
  }

  /*
   * groupChaptersForExport(chapters, volumes)
   * -> [{ volume: {id,title,intro}|null, items: [{ chapter, index }] }]
   * 未分卷组在前，其后逐卷按卷序；空卷省略；孤儿 volumeId（指向不存在的卷）按未分卷；
   * 只收未删章（trashed 为真排除），非对象章节项跳过，组内保持书序，
   * index 为章节在原数组中的下标（标题缺失时按原序号生成「第X章」）。
   */
  function groupChaptersForExport(chapters, volumes) {
    const cleaned = cleanVolumes(volumes);
    const byKey = new Map(cleaned.map(v => [volumeIdKey(v.id), { volume: v, items: [] }]));
    const unassigned = { volume: null, items: [] };
    (Array.isArray(chapters) ? chapters : []).forEach((chapter, index) => {
      if (!chapter || typeof chapter !== "object" || Array.isArray(chapter)) return;
      if (chapter.trashed) return;
      const group = (isValidVolumeId(chapter.volumeId) && byKey.get(volumeIdKey(chapter.volumeId))) || unassigned;
      group.items.push({ chapter, index });
    });
    return [unassigned, ...cleaned.map(v => byKey.get(volumeIdKey(v.id)))]
      .filter(g => g.items.length);
  }

  function volumeFileName(i) {
    return `volume-${String(i + 1).padStart(4, "0")}.xhtml`;
  }

  // 封面 SVG 校验：只接受本地生成的自包含 SVG。带脚本/事件/外链引用的
  // 一律拒绝（宁可无封面，不把可执行/联网内容塞进导出的书里）。
  function validCoverSvg(svg) {
    if (typeof svg !== "string") return null;
    const s = svg.trim();
    if (!/^<svg[\s>]/.test(s) || !/<\/svg>\s*$/.test(s)) return null;
    if (/<script|<foreignObject|javascript:|\son\w+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|data:|file:|\/\/)/i.test(s)) return null;
    return s;
  }

  // 类型 + 标签 -> dc:subject 列表：去空白、去重、封顶，畸形项跳过。
  function epubSubjects(n) {
    const out = [];
    const seen = new Set();
    const push = v => {
      const s = typeof v === "string" ? v.trim() : "";
      if (s && !seen.has(s) && out.length < 20) { seen.add(s); out.push(s); }
    };
    push(n.genre);
    if (Array.isArray(n.tags)) n.tags.forEach(push);
    return out;
  }

  /*
   * buildEpub(novel, options?) -> Uint8Array
   * novel: { title, intro?, author?, genre?, tags?, volumes?: [{ id, title, intro? }],
   *          chapters: [{ title, content, volumeId?, trashed? }] }
   * options: { identifier?, language?, modified?（Date）, coverSvg?（本地封面 SVG 字符串） }
   * 生成合法 EPUB 3：mimetype 第一个且不压缩、container.xml、content.opf、nav.xhtml、每章 xhtml、CSS。
   * 只导出未删章。无卷（或卷全为空）时结构与旧版一致；有卷时未分卷章在前，
   * 每卷在卷首插入卷标题页（含卷简介），nav 目录按「卷 → 章」嵌套。
   * 元数据带作者（去空白）与类型/标签（dc:subject）；传入合法 coverSvg 时
   * 封面图入包并标 cover-image、封面页排 spine 最前，阅读器书架能显示封面；
   * 无封面或封面不合法时结构与旧版一致。
   */
  function buildEpub(novel, options = {}) {
    const n = novel || {};
    const title = String(n.title || "未命名作品");
    let groups = groupChaptersForExport(n.chapters, n.volumes);
    if (!groups.length) {
      groups = [{ volume: null, items: [{ chapter: { title: "第一章", content: "" }, index: 0 }] }];
    }
    const hasVolumes = groups.some(g => g.volume);
    // 展开为 spine 顺序的条目序列：卷标题页条目 + 章节条目。
    const sequence = [];
    let chapSeq = 0, volSeq = 0;
    for (const group of groups) {
      group.chapterEntries = [];
      if (group.volume) {
        group.volumeEntry = { kind: "volume", volume: group.volume, seq: volSeq++ };
        sequence.push(group.volumeEntry);
      }
      for (const item of group.items) {
        const entry = { kind: "chapter", chapter: item.chapter, index: item.index, seq: chapSeq++ };
        group.chapterEntries.push(entry);
        sequence.push(entry);
      }
    }
    const chapterTitleOf = entry => entry.chapter.title || `第${entry.index + 1}章`;
    const language = options.language || "zh-CN";
    const identifier = options.identifier || `urn:uuid:${stableUuid(
      title + "\n" + sequence.filter(e => e.kind === "chapter").map(e => e.chapter.title || "").join("\n") +
      (hasVolumes ? "\n" + groups.filter(g => g.volume).map(g => g.volume.title).join("\n") : "")
    )}`;
    const modified = (options.modified instanceof Date ? options.modified : new Date())
      .toISOString().replace(/\.\d{3}Z$/, "Z");

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;

    const coverSvgChecked = validCoverSvg(options.coverSvg);
    const coverSvg = coverSvgChecked ? cleanXmlText(coverSvgChecked) : null;
    const author = typeof n.author === "string" ? n.author.trim() : "";
    const subjects = epubSubjects(n);

    const entryId = entry => entry.kind === "volume" ? `vol-${entry.seq + 1}` : `chap-${entry.seq + 1}`;
    const entryFile = entry => entry.kind === "volume" ? volumeFileName(entry.seq) : chapterFileName(entry.seq);
    const manifestItems = [
      `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
      `<item id="css" href="style.css" media-type="text/css"/>`,
      ...(coverSvg ? [
        `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
        `<item id="cover-image" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>`
      ] : []),
      `<item id="titlepage" href="title.xhtml" media-type="application/xhtml+xml"/>`,
      ...sequence.map(entry => `<item id="${entryId(entry)}" href="${entryFile(entry)}" media-type="application/xhtml+xml"/>`)
    ].join("\n    ");
    const spineItems = [
      ...(coverSvg ? [`<itemref idref="cover"/>`] : []),
      `<itemref idref="titlepage"/>`,
      ...sequence.map(entry => `<itemref idref="${entryId(entry)}"/>`)
    ].join("\n    ");

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escXml(identifier)}</dc:identifier>
    <dc:title>${escXml(title)}</dc:title>
    <dc:language>${escXml(language)}</dc:language>
${author ? `    <dc:creator>${escXml(author)}</dc:creator>\n` : ""}${subjects.map(s => `    <dc:subject>${escXml(s)}</dc:subject>\n`).join("")}${n.intro ? `    <dc:description>${escXml(n.intro)}</dc:description>\n` : ""}${coverSvg ? `    <meta name="cover" content="cover-image"/>\n` : ""}    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    ${manifestItems}
  </manifest>
  <spine>
    ${spineItems}
  </spine>
</package>
`;

    // nav：无卷时平铺（与旧版一致）；有卷时卷为一级、章嵌套其下，未分卷章仍平铺在前。
    const navItems = [];
    for (const group of groups) {
      const chapterLis = group.chapterEntries.map(entry =>
        `<li><a href="${chapterFileName(entry.seq)}">${escXml(chapterTitleOf(entry))}</a></li>`);
      if (group.volume) {
        navItems.push(`<li><a href="${volumeFileName(group.volumeEntry.seq)}">${escXml(group.volume.title)}</a>\n<ol>\n${chapterLis.join("\n")}\n</ol></li>`);
      } else {
        navItems.push(...chapterLis);
      }
    }

    const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escXml(language)}" xml:lang="${escXml(language)}">
<head><title>${escXml(title)} · 目录</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<nav epub:type="toc">
<h1>目录</h1>
<ol>
${navItems.join("\n")}
</ol>
</nav>
</body>
</html>
`;

    const titlePage = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${escXml(language)}" xml:lang="${escXml(language)}">
<head><title>${escXml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<div class="titlepage">
<h1>${escXml(title)}</h1>
${author ? `<p class="author">${escXml(author)}</p>\n` : ""}${n.intro ? paragraphsToXhtml(n.intro) : ""}
</div>
</body>
</html>
`;

    const css = `body { font-family: "Songti SC", "STSong", "SimSun", serif; line-height: 1.9; margin: 5%; }
h1 { font-size: 1.5em; text-align: center; margin: 1em 0; }
p { text-indent: 2em; margin: 0.4em 0; }
.titlepage { text-align: center; margin-top: 20%; }
.titlepage p { text-indent: 0; }
nav ol { line-height: 2; }
` + (hasVolumes ? `.volumepage { text-align: center; margin-top: 20%; }
.volumepage p { text-indent: 0; text-align: left; }
nav ol ol { line-height: 1.8; }
` : "");

    const entryXhtml = entry => entry.kind === "volume"
      ? `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escXml(language)}" xml:lang="${escXml(language)}">
<head><title>${escXml(entry.volume.title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<section class="volumepage" epub:type="part">
<h1>${escXml(entry.volume.title)}</h1>
${entry.volume.intro ? paragraphsToXhtml(entry.volume.intro) + "\n" : ""}</section>
</body>
</html>
`
      : `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${escXml(language)}" xml:lang="${escXml(language)}">
<head><title>${escXml(chapterTitleOf(entry))}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<h1>${escXml(chapterTitleOf(entry))}</h1>
${paragraphsToXhtml(entry.chapter.content)}
</body>
</html>
`;

    const coverPage = coverSvg ? `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escXml(language)}" xml:lang="${escXml(language)}">
<head><title>${escXml(title)} · 封面</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<section epub:type="cover" style="text-align:center">
<img src="cover.svg" alt="《${escXml(title)}》封面" style="max-width:100%;height:auto"/>
</section>
</body>
</html>
` : "";

    const files = [
      { name: "mimetype", data: "application/epub+zip" },
      { name: "META-INF/container.xml", data: containerXml },
      { name: "OEBPS/content.opf", data: opf },
      { name: "OEBPS/nav.xhtml", data: nav },
      { name: "OEBPS/style.css", data: css },
      ...(coverSvg ? [
        { name: "OEBPS/cover.xhtml", data: coverPage },
        { name: "OEBPS/cover.svg", data: coverSvg }
      ] : []),
      { name: "OEBPS/title.xhtml", data: titlePage },
      ...sequence.map(entry => ({ name: `OEBPS/${entryFile(entry)}`, data: entryXhtml(entry) }))
    ];
    return createZip(files);
  }
  return {
    wordCount,
    splitChapters,
    splitChaptersWithVolumes,
    isVolumeTitle,
    novelToText,
    prepareTxtDownload,
    analyzeText,
    countMatches,
    findReplace,
    crc32,
    createZip,
    buildEpub
  };
});
