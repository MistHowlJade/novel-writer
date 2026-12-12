"use strict";
/*
 * 墨间 · 打印 / 分享 / 阅读时长纯函数模块（print-tools）
 * 浏览器中挂到 window.MojianPrintTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改 novel。
 *
 * 数据结构：
 *   novel = { title, genre, intro, coverColor?, status?, author?,
 *             volumes?: [{ id, title, intro? }],
 *             chapters: [{ title, content, status, volumeId?, trashed? }] }
 *             // status: "done" 为完成章；打印稿只含未删章，有卷时带卷标题分隔
 *
 * API：
 *   buildPrintableHtml(novel, options?) -> 完整 HTML 文档字符串
 *     options: { includeToc = true, includeIntro = true, includeCover = true,
 *                fontSize = 12（pt，数字或 "14pt"/"16px"）, lineHeight = 1.8,
 *                onlyDone = false, pageSize = "A4"|"A5"|"Letter" }
 *     UI 可用 Blob 打开新窗口后打印 / 另存 PDF。
 *   buildShareCardData(novel, stats?) -> 分享卡片数据
 *     stats: { totalWords?, chapterCount?, todayWords?, streakDays?, coverColor?,
 *              introMaxLength = 90 }（别名 wordCount / today / streak 等亦可）
 *   renderShareCardSvg(data, options?) -> 1200x630 SVG 字符串
 *     options: { coverColor?, brand?, footer? }，可下载为分享图。
 *   wrapText(text, maxChars) -> string[]（按中文字符宽度估算换行）
 *   estimateReadingTime(novel, charsPerMinute = 400 | { charsPerMinute, onlyDone })
 *     -> { totalChars, totalMinutes, durationText, chapters: [...] }
 *   escapeHtml(text) / formatWordCount(n) / formatDuration(minutes) 辅助函数
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianPrintTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 通用小工具 ================= */

  function asText(v) { return v == null ? "" : String(v); }
  function chaptersOf(novel) { return novel && Array.isArray(novel.chapters) ? novel.chapters : []; }
  function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章"); }

  // 与 core.js wordCount 同口径：去掉全部空白后的字符数。
  function countChars(text) { return asText(text).replace(/\s/g, "").length; }

  function clampNumber(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function nonNegInt(v, fallback) {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n) || n < 0) return fallback;
    return n;
  }

  // HTML / XML 共用转义（& 必须最先）。
  function escapeHtml(v) {
    return asText(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isDoneChapter(ch) {
    const s = asText(ch && ch.status).trim().toLowerCase();
    return s === "done" || s === "completed" || s === "finished" ||
      s === "完成" || s === "已完成" || s === "完结";
  }

  // 选出要导出的章节，保留原序号（标题缺失时按原序号生成「第X章」）。
  // 回收站章（trashed 为真）不导出，与全站导出口径一致。
  function selectChapters(novel, onlyDone) {
    return chaptersOf(novel)
      .map((ch, index) => ({ ch: ch || {}, index }))
      .filter(item => !item.ch.trashed && (!onlyDone || isDoneChapter(item.ch)));
  }

  /* 分卷分组（与 volume-tools.js 同口径，print-tools 不依赖它故在此复刻）：
   * 卷表非对象项、id 非法项丢弃，id 重复保留第一项（数字与数字字符串等值，
   * 字符串 id 去首尾空白），卷名空白补「第N卷」，卷简介只保留非空字符串。
   * 对已选章节分组：未分卷在前、逐卷按卷序、空卷省略（onlyDone 后变空的卷同样省略）、
   * 孤儿 volumeId 按未分卷，组内保持书序。 */
  function groupSelectedByVolume(selected, volumes) {
    const cleaned = [];
    const seen = new Set();
    (Array.isArray(volumes) ? volumes : []).forEach(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return;
      const id = item.id;
      const valid = (typeof id === "string" && id.trim() !== "") ||
        (typeof id === "number" && Number.isFinite(id));
      if (!valid) return;
      const key = typeof id === "string" ? id.trim() : String(id);
      if (seen.has(key)) return;
      seen.add(key);
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const intro = typeof item.intro === "string" ? item.intro.trim() : "";
      cleaned.push({ id: typeof id === "string" ? id.trim() : id,
        title: title || ("第" + (cleaned.length + 1) + "卷"), intro });
    });
    const byKey = new Map(cleaned.map(v =>
      [typeof v.id === "string" ? v.id.trim() : String(v.id), { volume: v, items: [] }]));
    const unassigned = { volume: null, items: [] };
    selected.forEach(item => {
      const vid = item.ch.volumeId;
      const valid = (typeof vid === "string" && vid.trim() !== "") ||
        (typeof vid === "number" && Number.isFinite(vid));
      const group = (valid && byKey.get(typeof vid === "string" ? vid.trim() : String(vid))) || unassigned;
      group.items.push(item);
    });
    return [unassigned, ...cleaned.map(v =>
      byKey.get(typeof v.id === "string" ? v.id.trim() : String(v.id)))]
      .filter(g => g.items.length);
  }

  function paragraphsOf(text) {
    return asText(text).split(/\n+/).map(p => p.trim()).filter(Boolean);
  }

  // 截断到 cap 个字符（含省略号本身）。
  function truncateChars(text, cap) {
    const chars = Array.from(asText(text));
    if (cap == null || chars.length <= cap) return asText(text);
    if (cap <= 0) return "";
    if (cap === 1) return "…";
    return chars.slice(0, cap - 1).join("") + "…";
  }

  function formatWordCount(n) {
    const v = nonNegInt(n, 0);
    if (v >= 10000) {
      const wan = Math.round((v / 10000) * 10) / 10;
      return (Number.isInteger(wan) ? String(wan) : wan.toFixed(1)) + " 万字";
    }
    return v.toLocaleString("en-US") + " 字";
  }

  /* ================= 文本宽度与换行 ================= */

  // 字符宽度估算（单位 = 一个中文字符宽）：全角/宽字符 1，其余 0.5。
  function charWidth(ch) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x1100 && code <= 0x115f) || // 谚文
      (code >= 0x2e80 && code <= 0xa4cf) || // CJK 部首/汉字/假名等
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) || // CJK 兼容形式/全角标点
      (code >= 0xff00 && code <= 0xff60) || // 全角 ASCII
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff) || // emoji
      (code >= 0x20000 && code <= 0x3fffd) // CJK 扩展区
    ) return 1;
    return 0.5;
  }
  function textWidth(text) {
    let w = 0;
    for (const ch of asText(text)) w += charWidth(ch);
    return w;
  }

  // 切成不可拆的 token：英文/数字单词整体、空白串、其余逐字。
  function tokenize(line) {
    const tokens = [];
    const chars = Array.from(line);
    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if (/[A-Za-z0-9]/.test(ch)) {
        let j = i + 1;
        while (j < chars.length && /[A-Za-z0-9'’-]/.test(chars[j])) j++;
        // 词尾的 ' / - 不并入单词
        while (j > i + 1 && /['’-]$/.test(chars[j - 1])) j--;
        tokens.push(chars.slice(i, j).join(""));
        i = j;
      } else if (/\s/.test(ch)) {
        let j = i + 1;
        while (j < chars.length && /\s/.test(chars[j])) j++;
        tokens.push(" ");
        i = j;
      } else {
        tokens.push(ch);
        i++;
      }
    }
    return tokens;
  }

  const NO_LINE_START = "，。！？；：、）】》」』”’·…—,.!?;:%)]}";

  /*
   * wrapText(text, maxChars)：按中文字符宽度换行，maxChars 为每行最大宽度
   * （中文字符记 1，英文/数字/空格记 0.5）。英文单词不拆行（单词本身超宽时硬拆），
   * 句读标点不落行首，显式换行保留。空文本返回 []。
   */
  function wrapText(text, maxChars) {
    const max = clampNumber(maxChars, 20, 1, 10000);
    const source = asText(text).replace(/\r\n?/g, "\n");
    if (!source.trim()) return [];
    const lines = [];

    for (const segment of source.split("\n")) {
      if (!segment.trim()) { lines.push(""); continue; }
      let current = "";
      let currentWidth = 0;
      const flush = () => {
        const line = current.replace(/\s+$/, "");
        if (line) lines.push(line);
        current = "";
        currentWidth = 0;
      };

      for (const token of tokenize(segment)) {
        if (token === " ") {
          if (!current) continue; // 行首空格丢弃
          if (currentWidth + 0.5 > max) { flush(); continue; }
          current += " ";
          currentWidth += 0.5;
          continue;
        }
        const w = textWidth(token);
        // 标点不落行首：宁可让上一行略超宽也并过去。
        if (token.length === 1 && NO_LINE_START.indexOf(token) >= 0 && current.trim()) {
          current += token;
          currentWidth += w;
          continue;
        }
        if (currentWidth + w <= max) {
          current += token;
          currentWidth += w;
          continue;
        }
        flush();
        if (w <= max) {
          current = token;
          currentWidth = w;
        } else {
          // 超宽单词硬拆
          for (const ch of token) {
            const cw = charWidth(ch);
            if (currentWidth + cw > max) flush();
            current += ch;
            currentWidth += cw;
          }
        }
      }
      flush();
    }
    // 去掉首尾空行，保留中间段落空行
    while (lines.length && lines[0] === "") lines.shift();
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines;
  }

  // wrapText + 限行数：超出时最后一行截断加省略号。
  function wrapLimited(text, maxChars, maxLines) {
    const lines = wrapText(text, maxChars);
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last && textWidth(last) + 1 > maxChars) last = Array.from(last).slice(0, -1).join("");
    kept[maxLines - 1] = last.replace(/\s+$/, "") + "…";
    return kept;
  }

  /* ================= 1. 可打印 HTML ================= */

  function normalizeFontSize(v) {
    if (typeof v === "string") {
      const m = v.trim().match(/^([\d.]+)\s*(pt|px|em|rem)?$/i);
      if (m) {
        const unit = (m[2] || "pt").toLowerCase();
        const ranges = { pt: [8, 28], px: [11, 40], em: [0.7, 2.2], rem: [0.7, 2.2] };
        const num = clampNumber(m[1], 12, ranges[unit][0], ranges[unit][1]);
        return num + unit;
      }
      return "12pt";
    }
    return clampNumber(v, 12, 8, 28) + "pt";
  }

  // CSS content 字符串转义（页眉书名）；< 用 CSS 转义防 </style> 破出样式块。
  function cssString(text) {
    return '"' + asText(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      .replace(/</g, "\\3C ").replace(/>/g, "\\3E ")
      .replace(/[\n\r\f]/g, " ") + '"';
  }

  function buildPrintableHtml(novel, options) {
    const opts = options || {};
    const n = novel || {};
    const title = asText(n.title).trim() || "未命名";
    const genre = asText(n.genre).trim();
    const author = asText(n.author).trim();
    const status = asText(n.status).trim();
    const includeToc = opts.includeToc !== false;
    const includeIntro = opts.includeIntro !== false;
    const includeCover = opts.includeCover !== false;
    const onlyDone = !!opts.onlyDone;
    const fontSize = normalizeFontSize(opts.fontSize);
    const lineHeight = clampNumber(opts.lineHeight, 1.8, 1.1, 3.5);
    const pageSize = ["A4", "A5", "Letter"].indexOf(opts.pageSize) >= 0 ? opts.pageSize : "A4";

    const selected = selectChapters(n, onlyDone);
    const totalChars = selected.reduce((s, it) => s + countChars(it.ch.content), 0);
    // 有卷时按卷重排（未分卷在前）；无卷时分组只有未分卷组，顺序与旧版一致。
    const groups = groupSelectedByVolume(selected, n.volumes);
    const hasVolumes = groups.some(g => g.volume);
    let exportSeq = 0, volumeSeq = 0;
    groups.forEach(g => {
      if (g.volume) g.volumeSeq = ++volumeSeq;
      g.items.forEach(it => { it.exportSeq = ++exportSeq; });
    });

    const metaParts = [];
    if (genre) metaParts.push(genre);
    if (status) metaParts.push(status);
    metaParts.push("共 " + selected.length + " 章");
    metaParts.push(formatWordCount(totalChars));

    const toolbar = '<div class="no-print toolbar">打印提示：点「打印 / 另存 PDF」，或按 Ctrl/Cmd + P。' +
      '<button type="button" onclick="window.print()">打印 / 另存 PDF</button></div>\n';
    let body = "";

    if (includeCover) {
      body += '<section class="cover">\n' +
        '<h1 class="book-title">' + escapeHtml(title) + "</h1>\n" +
        (author ? '<p class="author">' + escapeHtml(author) + "</p>\n" : "") +
        '<p class="cover-meta">' + escapeHtml(metaParts.join(" · ")) + "</p>\n" +
        "</section>\n";
    }

    const introParas = paragraphsOf(n.intro);
    if (includeIntro && introParas.length) {
      body += '<section class="intro-page">\n<h2 class="section-title">简介</h2>\n' +
        introParas.map(p => "<p>" + escapeHtml(p) + "</p>").join("\n") +
        "\n</section>\n";
    }

    if (includeToc && selected.length) {
      const tocLis = [];
      groups.forEach(g => {
        if (g.volume) {
          tocLis.push('<li class="toc-volume"><a href="#volume-' + g.volumeSeq + '">' +
            '<span class="toc-title">' + escapeHtml(g.volume.title) + "</span>" +
            '<span class="toc-words">' + g.items.length + " 章</span></a></li>");
        }
        g.items.forEach(it => {
          tocLis.push("<li" + (g.volume ? ' class="toc-in-volume"' : "") +
            '><a href="#chapter-' + it.exportSeq + '">' +
            '<span class="toc-title">' + escapeHtml(chapterTitle(it.ch, it.index)) + "</span>" +
            '<span class="toc-words">' + countChars(it.ch.content).toLocaleString("en-US") + " 字</span>" +
            "</a></li>");
        });
      });
      body += '<nav class="toc">\n<h2 class="section-title">目录</h2>\n<ol>\n' +
        tocLis.join("\n") +
        "\n</ol>\n</nav>\n";
    }

    if (!selected.length) {
      body += '<section class="chapter"><p class="empty">' +
        (onlyDone ? "暂无已完成的章节。" : "暂无章节内容。") + "</p></section>\n";
    }
    groups.forEach(g => {
      if (g.volume) {
        const introParas = paragraphsOf(g.volume.intro);
        body += '<section class="volume" id="volume-' + g.volumeSeq + '">\n' +
          '<h2 class="volume-title">' + escapeHtml(g.volume.title) + "</h2>\n" +
          (introParas.length
            ? introParas.map(p => '<p class="volume-intro">' + escapeHtml(p) + "</p>").join("\n") + "\n"
            : "") +
          "</section>\n";
      }
      g.items.forEach(it => {
        const paras = paragraphsOf(it.ch.content);
        body += '<section class="chapter" id="chapter-' + it.exportSeq + '">\n' +
          '<h2 class="chapter-title">' + escapeHtml(chapterTitle(it.ch, it.index)) + "</h2>\n" +
          (paras.length
            ? paras.map(p => "<p>" + escapeHtml(p) + "</p>").join("\n")
            : '<p class="empty">（本章暂无内容）</p>') +
          "\n</section>\n";
      });
    });

    const css = [
      "@page { size: " + pageSize + "; margin: 2.2cm 2cm 2.4cm;",
      "  @top-center { content: " + cssString("《" + title + "》") + "; font-size: 9pt; color: #888; }",
      '  @bottom-center { content: counter(page) " / " counter(pages); font-size: 9pt; color: #888; } }',
      "* { box-sizing: border-box; }",
      "body { margin: 0; background: #e8e4dc; color: #1a1a1a;",
      '  font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif;',
      "  font-size: " + fontSize + "; line-height: " + lineHeight + "; }",
      ".toolbar { position: sticky; top: 0; padding: 10px 16px; background: #2b2620; color: #f3ede2;",
      "  font-size: 13px; text-align: center; }",
      ".toolbar button { margin-left: 12px; padding: 5px 14px; border: 0; border-radius: 6px;",
      "  background: #c98f4e; color: #fff; cursor: pointer; font-size: 13px; }",
      "main { max-width: 210mm; margin: 24px auto; padding: 2.2cm 2cm; background: #fff;",
      "  box-shadow: 0 2px 18px rgba(0,0,0,.18); }",
      ".cover { text-align: center; padding: 22vh 0 10vh; page-break-after: always; break-after: page; }",
      ".book-title { font-size: 30pt; letter-spacing: .12em; margin: 0 0 .6em; font-weight: 700; }",
      ".author { font-size: 14pt; color: #444; margin: 0 0 1.2em; }",
      ".cover-meta { color: #777; font-size: 11pt; letter-spacing: .08em; }",
      ".intro-page, .toc { page-break-after: always; break-after: page; }",
      ".section-title { text-align: center; font-size: 16pt; letter-spacing: .3em; margin: 1.5em 0 1.2em; }",
      ".toc ol { list-style: none; margin: 0; padding: 0; }",
      ".toc li { margin: .45em 0; }",
      ".toc a { display: flex; justify-content: space-between; gap: 1em; color: inherit;",
      "  text-decoration: none; border-bottom: 1px dotted #bbb; padding-bottom: .2em; }",
      ".toc-words { color: #888; font-size: .85em; white-space: nowrap; }",
      ".chapter { page-break-before: always; break-before: page; }",
      ".chapter-title { text-align: center; font-size: 17pt; margin: 1.2em 0 1.4em;",
      "  page-break-after: avoid; break-after: avoid; }",
      "p { margin: 0 0 .55em; text-indent: 2em; text-align: justify; }",
      ".cover p, .empty { text-indent: 0; text-align: center; }",
      ...(hasVolumes ? [
        ".volume { page-break-before: always; break-before: page; text-align: center; padding: 18vh 0 6vh; }",
        ".volume-title { font-size: 20pt; letter-spacing: .18em; margin: 0 0 1em; font-weight: 700;",
        "  page-break-after: avoid; break-after: avoid; }",
        ".volume-intro { text-align: justify; color: #444; }",
        ".toc-volume { margin-top: 1.1em; font-weight: 700; }",
        ".toc-in-volume a { padding-left: 1.6em; }"
      ] : []),
      ".empty { color: #999; }",
      "@media print {",
      "  body { background: #fff; }",
      "  .no-print { display: none !important; }",
      "  main { max-width: none; margin: 0; padding: 0; box-shadow: none; }",
      "  a { color: inherit; text-decoration: none; }",
      "}"
    ].join("\n");

    return "<!DOCTYPE html>\n" +
      '<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      "<title>" + escapeHtml(title) + "</title>\n" +
      "<style>\n" + css + "\n</style>\n</head>\n<body>\n" +
      toolbar +
      "<main>\n" + body + "</main>\n" +
      "</body>\n</html>\n";
  }

  /* ================= 2. 分享卡片 ================= */

  function normalizeColor(v, fallback) {
    const s = asText(v).trim();
    const m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return fallback || "#7c4a2d";
    let hex = m[1].toLowerCase();
    if (hex.length === 3) hex = hex.split("").map(c => c + c).join("");
    return "#" + hex;
  }

  // 按比例把颜色调亮（amount>0）或调暗（amount<0），amount 取 -1..1。
  function shadeColor(hex, amount) {
    const c = normalizeColor(hex);
    const num = parseInt(c.slice(1), 16);
    const mix = (channel) => {
      const target = amount >= 0 ? 255 : 0;
      return Math.round(channel + (target - channel) * Math.abs(amount));
    };
    const r = mix((num >> 16) & 255), g = mix((num >> 8) & 255), b = mix(num & 255);
    return "#" + [r, g, b].map(x => x.toString(16).padStart(2, "0")).join("");
  }

  function buildShareCardData(novel, stats) {
    const n = novel || {};
    const s = stats || {};
    const chapters = chaptersOf(n);
    const computedWords = chapters.reduce((sum, ch) => sum + countChars(ch && ch.content), 0);
    const totalWords = nonNegInt(
      s.totalWords != null ? s.totalWords : (s.wordCount != null ? s.wordCount : s.words),
      computedWords);
    const chapterCount = nonNegInt(s.chapterCount, chapters.length);
    const doneChapterCount = chapters.filter(isDoneChapter).length;
    const todayWords = nonNegInt(
      s.todayWords != null ? s.todayWords : s.today, 0);
    const streakDays = nonNegInt(
      s.streakDays != null ? s.streakDays :
        (s.streak != null ? s.streak : s.continuousDays), 0);
    const introCap = Math.floor(clampNumber(s.introMaxLength, 90, 10, 500));
    const introRaw = paragraphsOf(n.intro).join(" ");

    return {
      title: asText(n.title).trim() || "未命名",
      genre: asText(n.genre).trim() || "未分类",
      status: asText(n.status).trim(),
      intro: truncateChars(introRaw, introCap),
      totalWords,
      totalWordsText: formatWordCount(totalWords),
      chapterCount,
      doneChapterCount,
      todayWords,
      todayWordsText: formatWordCount(todayWords),
      streakDays,
      streakText: "连续写作 " + streakDays + " 天",
      coverColor: normalizeColor(s.coverColor != null ? s.coverColor : n.coverColor)
    };
  }

  function renderShareCardSvg(data, options) {
    const opts = options || {};
    const d = data || {};
    // 既接受 buildShareCardData 的结果，也接受近似 novel 的原始对象。
    const card = buildShareCardData(
      {
        title: d.title, genre: d.genre, intro: d.intro,
        status: d.status, coverColor: d.coverColor,
        chapters: Array.isArray(d.chapters) ? d.chapters : []
      },
      {
        totalWords: d.totalWords, chapterCount: d.chapterCount,
        todayWords: d.todayWords, streakDays: d.streakDays,
        coverColor: opts.coverColor != null ? opts.coverColor : d.coverColor,
        introMaxLength: 500 // 已截断过的不再二次截断，排版时按行数收尾
      });
    if (d.doneChapterCount != null) card.doneChapterCount = nonNegInt(d.doneChapterCount, card.doneChapterCount);

    const base = card.coverColor;
    const light = shadeColor(base, 0.28);
    const dark = shadeColor(base, -0.42);
    const brand = asText(opts.brand).trim() || "墨间 · 写小说";
    const footer = asText(opts.footer).trim();

    const W = 1200, H = 630, X = 90, CONTENT_W = W - X * 2;
    const titleLines = wrapLimited(card.title, 15, 2);
    const titleFont = titleLines.length > 1 ? 54 : 66;
    const introLines = card.intro
      ? wrapLimited(card.intro, 33, titleLines.length > 1 ? 2 : 3) : [];
    const genreLabel = card.status ? card.genre + " · " + card.status : card.genre;
    const pillW = Math.min(CONTENT_W, Math.round(textWidth(genreLabel) * 27 + 44));

    let y = 92;
    const parts = [];
    parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H +
      '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' +
      escapeHtml("《" + card.title + "》分享卡片") + '">');
    parts.push("<defs>",
      '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0" stop-color="' + light + '"/>',
      '<stop offset="0.55" stop-color="' + base + '"/>',
      '<stop offset="1" stop-color="' + dark + '"/>',
      "</linearGradient></defs>");
    parts.push('<rect width="' + W + '" height="' + H + '" fill="url(#bg)"/>');
    parts.push('<circle cx="1080" cy="40" r="230" fill="#ffffff" opacity="0.08"/>');
    parts.push('<circle cx="90" cy="620" r="190" fill="#000000" opacity="0.10"/>');
    parts.push('<rect x="28" y="28" width="' + (W - 56) + '" height="' + (H - 56) +
      '" rx="18" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="2"/>');

    const serif = "'Noto Serif SC','Songti SC','SimSun',serif";
    const sans = "'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";

    parts.push('<text x="' + X + '" y="' + y + '" font-family="' + sans +
      '" font-size="26" letter-spacing="4" fill="#ffffff" opacity="0.85">' +
      escapeHtml(brand) + "</text>");
    y += 34;
    parts.push('<rect x="' + X + '" y="' + y + '" width="72" height="5" rx="2.5" fill="#ffffff" opacity="0.8"/>');

    y += 84; // 书名首行基线
    const titleLeading = Math.round(titleFont * 1.24);
    for (const line of titleLines) {
      parts.push('<text x="' + X + '" y="' + y + '" font-family="' + serif +
        '" font-size="' + titleFont + '" font-weight="700" fill="#ffffff">' + escapeHtml(line) + "</text>");
      y += titleLeading;
    }
    y = y - titleLeading + 30; // 类型标签上沿
    parts.push('<rect x="' + X + '" y="' + y + '" width="' + pillW +
      '" height="46" rx="23" fill="#ffffff" opacity="0.18"/>');
    parts.push('<text x="' + (X + 22) + '" y="' + (y + 32) + '" font-family="' + sans +
      '" font-size="25" fill="#ffffff">' + escapeHtml(genreLabel) + "</text>");
    y += 46 + 52;

    for (const line of introLines) {
      parts.push('<text x="' + X + '" y="' + y + '" font-family="' + sans +
        '" font-size="29" fill="#ffffff" opacity="0.92">' + escapeHtml(line) + "</text>");
      y += 44;
    }

    // 底部数据行：四格
    const stats = [
      [card.totalWordsText, "全书字数"],
      [card.chapterCount + " 章", "章节"],
      [card.todayWordsText, "今日字数"],
      [card.streakDays + " 天", "连续写作"]
    ];
    const boxY = H - 148, boxH = 92, gap = 20;
    const boxW = (CONTENT_W - gap * (stats.length - 1)) / stats.length;
    stats.forEach(([value, label], i) => {
      const bx = Math.round(X + i * (boxW + gap));
      parts.push('<rect x="' + bx + '" y="' + boxY + '" width="' + Math.round(boxW) +
        '" height="' + boxH + '" rx="14" fill="#000000" opacity="0.22"/>');
      parts.push('<text x="' + (bx + 24) + '" y="' + (boxY + 44) + '" font-family="' + sans +
        '" font-size="33" font-weight="700" fill="#ffffff">' + escapeHtml(value) + "</text>");
      parts.push('<text x="' + (bx + 24) + '" y="' + (boxY + 76) + '" font-family="' + sans +
        '" font-size="21" fill="#ffffff" opacity="0.75">' + escapeHtml(label) + "</text>");
    });

    if (footer) {
      parts.push('<text x="' + (W - X) + '" y="' + (H - 44) + '" text-anchor="end" font-family="' +
        sans + '" font-size="20" fill="#ffffff" opacity="0.7">' + escapeHtml(footer) + "</text>");
    }
    parts.push("</svg>");
    return parts.join("\n");
  }

  /* ================= 3. 阅读时长 ================= */

  function formatDuration(totalMinutes) {
    const m = nonNegInt(totalMinutes, 0);
    if (m <= 0) return "0 分钟";
    const hours = Math.floor(m / 60);
    const mins = m % 60;
    if (!hours) return mins + " 分钟";
    if (!mins) return hours + " 小时";
    return hours + " 小时 " + mins + " 分";
  }

  function estimateReadingTime(novel, charsPerMinute) {
    let cpm = 400;
    let onlyDone = false;
    if (charsPerMinute != null && typeof charsPerMinute === "object") {
      cpm = charsPerMinute.charsPerMinute;
      onlyDone = !!charsPerMinute.onlyDone;
    } else if (charsPerMinute != null) {
      cpm = charsPerMinute;
    }
    cpm = clampNumber(cpm, 400, 1, 10000);
    if (!(cpm > 0)) cpm = 400;

    const selected = selectChapters(novel, onlyDone);
    let totalChars = 0;
    const chapters = selected.map(it => {
      const chars = countChars(it.ch.content);
      totalChars += chars;
      const exact = chars / cpm;
      const minutes = chars === 0 ? 0 : Math.max(1, Math.ceil(exact));
      return {
        index: it.index,
        chapterIndex: it.index,
        title: chapterTitle(it.ch, it.index),
        chars,
        wordCount: chars,
        minutes,
        minutesExact: Math.round(exact * 100) / 100,
        durationText: formatDuration(minutes)
      };
    });

    const totalMinutes = totalChars === 0 ? 0 : Math.max(1, Math.ceil(totalChars / cpm));
    const durationText = formatDuration(totalMinutes);
    return {
      charsPerMinute: cpm,
      chapterCount: chapters.length,
      totalChars,
      totalWords: totalChars,
      totalMinutes,
      totalHours: Math.round((totalMinutes / 60) * 10) / 10,
      durationText,
      totalDurationText: durationText,
      chapters
    };
  }

  return {
    buildPrintableHtml,
    buildShareCardData,
    renderShareCardSvg,
    wrapText,
    estimateReadingTime,
    escapeHtml,
    formatWordCount,
    formatDuration
  };
});
