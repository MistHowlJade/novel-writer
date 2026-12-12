"use strict";
/*
 * 墨间 · 发布工具纯函数模块（publish-tools）
 * 浏览器中挂到 window.MojianPublishTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改 novel / chapter。
 *
 * 数据形态：
 *   chapter = { title, content }（content 也可叫 body / text；也可直接传字符串当正文）
 *   novel   = { title, intro, status, chapters: [chapter, ...] }
 *   daily   = { '2026-12-11': 字数 }（与 planner-tools 相同的日期键映射）
 * 字数口径与 core.js wordCount 一致：去掉全部空白后的字符数。
 *
 * API：
 *   formatChapterForPublish(chapter, options?) -> string
 *     options: { platform = 'generic' | 'qidian' | 'jinjiang' | 'fanqie',
 *                indent = 'fullwidth' | 'none'（缺省按平台预设；fullwidth = 段首两个全角空格）,
 *                blankLineBetweenParagraphs（缺省按平台预设；true 段间空一行，false 段间单换行）,
 *                normalizePunctuation = true（英文标点转中文；false 关闭，
 *                  别名 punctuation: false 亦可）,
 *                includeTitle = true,
 *                authorNote（附在末尾并加平台分隔标记；空则不附） }
 *     平台预设（只是粘贴排版习惯的近似，不是各平台官方规则，平台后台可能再自动排版）：
 *       generic  全角缩进 + 段间空行，分隔标记「—— 作者的话 ——」
 *       qidian   全角缩进 + 段间不空行（后台自动分段），标记「作者的话：」
 *       jinjiang 全角缩进 + 段间空行，标记「作者有话要说：」
 *       fanqie   无缩进 + 段间空行（移动端阅读习惯），标记「【作者的话】」
 *     未知 platform 按 generic 处理。标题与正文首段相同时不重复输出标题。
 *   splitChapterForPublish(chapter, maxChars = 2000)
 *     -> [{ title, content, words }]
 *     总字数 <= maxChars 时原样返回一份（content 不做任何清洗，标题不加后缀）。
 *     超长时按段落贪心装箱：每份尽量接近 maxChars，段落边界优先；加入下一段
 *     只超出 maxChars 不多（<=10%）且更接近 maxChars 时才并入。单个段落本身
 *     超过 maxChars 时退而按句子切，单句仍超长则硬切。切出多份时标题加
 *     （1）（2）… 后缀（已有同类后缀先去掉）。content 段间以空行连接、不加缩进，
 *     可再喂给 formatChapterForPublish。maxChars 非法（<=0 / 非数字）时回退 2000。
 *   publishChecklist(novel, chapter?) -> [{ level: 'ok'|'warn'|'error', item, detail }]
 *     chapter 缺省时取 novel.chapters 的最后一章。固定六项，顺序为：
 *     章节标题 / 章节字数 / 敏感占位符 / 段落长度 / 作品简介 / 更新状态。
 *   updateScheduleStats(daily, todayKey, goal?) -> 更新节奏统计
 *     goal 为数字或 { goal } / { dailyGoal }。聚焦近 7 天更新天数、断更与月度汇总，
 *     不重复 planner-tools 的连续天数（streak）实现。todayKey 之后的未来记录忽略。
 *   introVariants(intro) -> { oneLiner, short, long, hook }
 *     oneLiner <= 30 字，short <= 100 字，long 为原文（仅去首尾空白），
 *     hook 为首句。纯规则截断：优先在句读 / 逗号等标点处断开，实在不行硬切加省略号。
 *   countWords(text) / PLATFORM_PRESETS 辅助导出。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianPublishTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 通用小工具 ================= */

  function asText(v) { return v == null ? "" : String(v); }

  // 与 core.js wordCount 同口径：去掉全部空白后的字符数。
  function countWords(text) { return asText(text).replace(/\s/g, "").length; }

  function chapterParts(chapter) {
    if (typeof chapter === "string") return { title: "", content: chapter };
    const ch = chapter && typeof chapter === "object" ? chapter : {};
    const content = ch.content != null ? ch.content : (ch.body != null ? ch.body : ch.text);
    return { title: asText(ch.title).trim(), content: asText(content) };
  }

  // 拆段落：统一换行、去掉零宽字符、逐段去首尾空白（含全角空格）并丢弃空段，
  // 段内连续空白压成一个半角空格。
  function paragraphsOf(text) {
    return asText(text)
      .replace(/\r\n?/g, "\n")
      .replace(/[​﻿]/g, "")
      .split(/\n+/)
      .map(p => p.replace(/[ \t　]+/g, " ").trim())
      .filter(Boolean);
  }

  /* ================= 标点统一 ================= */

  /*
   * 英文标点转中文。保留明显是数字 / 英文语境的半角标点：
   *   小数点与千分位逗号（3.14 / 1,000）、时间冒号（12:30）、
   *   字母之间的点（example.com）、英文缩略词里的撇号（don't -> don’t）。
   * 引号按出现顺序配对开 / 闭；括号 () -> （），方括号 [] -> 【】；
   * ... -> ……，-- -> ——。最后去掉中文标点前、开括号后的多余空格
   * （段内 / 标题内的正常空格保留，如「第一章 雪夜」）。
   */
  function normalizePunctuation(text) {
    let s = asText(text);
    s = s.replace(/\.{3,}/g, "……").replace(/…{3,}/g, "……");
    s = s.replace(/-{2,}/g, "——");

    let out = "";
    let doubleOpen = true, singleOpen = true;
    const chars = Array.from(s);
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const prev = i > 0 ? chars[i - 1] : "";
      const next = i + 1 < chars.length ? chars[i + 1] : "";
      const digitAround = /\d/.test(prev) && /\d/.test(next);
      switch (ch) {
        case ",": out += digitAround ? "," : "，"; break;
        case ".": out += digitAround || (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) ? "." : "。"; break;
        case ":": out += digitAround || next === "/" ? ":" : "："; break;
        case ";": out += "；"; break;
        case "!": out += "！"; break;
        case "?": out += "？"; break;
        case "(": out += "（"; break;
        case ")": out += "）"; break;
        case "[": out += "【"; break;
        case "]": out += "】"; break;
        case '"':
          out += doubleOpen ? "“" : "”";
          doubleOpen = !doubleOpen;
          break;
        case "'":
          if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) {
            out += "’"; // don't 一类，不参与配对
          } else {
            out += singleOpen ? "‘" : "’";
            singleOpen = !singleOpen;
          }
          break;
        default: out += ch;
      }
    }
    return out
      .replace(/ +([，。！？；：、）】》」』”’])/g, "$1")   // 标点前不留空格
      .replace(/([（【《「『“‘]) +/g, "$1");              // 开括号 / 开引号后不留空格
  }

  /* ================= 1. 发布格式 ================= */

  const PLATFORM_PRESETS = {
    generic:  { indent: "fullwidth", blankLineBetweenParagraphs: true,  authorNoteMarker: "—— 作者的话 ——" },
    qidian:   { indent: "fullwidth", blankLineBetweenParagraphs: false, authorNoteMarker: "作者的话：" },
    jinjiang: { indent: "fullwidth", blankLineBetweenParagraphs: true,  authorNoteMarker: "作者有话要说：" },
    fanqie:   { indent: "none",      blankLineBetweenParagraphs: true,  authorNoteMarker: "【作者的话】" },
  };
  const FULLWIDTH_INDENT = "　　"; // 两个全角空格

  function formatChapterForPublish(chapter, options) {
    const opts = options && typeof options === "object" ? options : {};
    const preset = PLATFORM_PRESETS[opts.platform] || PLATFORM_PRESETS.generic;
    const indent = opts.indent === "none" || opts.indent === false ? ""
      : opts.indent === "fullwidth" || opts.indent === true ? FULLWIDTH_INDENT
      : preset.indent === "fullwidth" ? FULLWIDTH_INDENT : "";
    const blank = opts.blankLineBetweenParagraphs != null
      ? !!opts.blankLineBetweenParagraphs
      : preset.blankLineBetweenParagraphs;
    const sep = blank ? "\n\n" : "\n";
    const fixPunct = opts.normalizePunctuation != null
      ? !!opts.normalizePunctuation
      : opts.punctuation !== false;
    const maybeFix = t => (fixPunct ? normalizePunctuation(t) : t);

    const { title, content } = chapterParts(chapter);
    let paras = paragraphsOf(content);
    // 正文首段就是标题时去掉，避免标题出现两次。
    if (title && paras.length && paras[0] === title) paras = paras.slice(1);
    paras = paras.map(p => indent + maybeFix(p));

    const blocks = [];
    if (opts.includeTitle !== false && title) blocks.push(maybeFix(title));
    if (paras.length) blocks.push(paras.join(sep));

    const noteParas = paragraphsOf(opts.authorNote).map(p => indent + maybeFix(p));
    if (noteParas.length) {
      blocks.push(preset.authorNoteMarker + "\n" + noteParas.join(sep));
    }
    // 标题与正文、作者的话之间始终空一行分隔，正文内部按 sep。
    return blocks.join("\n\n");
  }

  /* ================= 2. 长章切分 ================= */

  // 按句末标点切句，闭引号 / 闭括号跟随前一句。
  function sentencesOf(paragraph) {
    const sentences = [];
    let current = "";
    const chars = Array.from(paragraph);
    for (let i = 0; i < chars.length; i++) {
      current += chars[i];
      if ("。！？!?".indexOf(chars[i]) >= 0 || (chars[i] === "…" && chars[i + 1] !== "…")) {
        while (i + 1 < chars.length && "”’」』）】》".indexOf(chars[i + 1]) >= 0) {
          current += chars[++i];
        }
        sentences.push(current);
        current = "";
      }
    }
    if (current.trim()) sentences.push(current);
    return sentences.filter(s => s.trim());
  }

  // 单句仍超 maxChars 时按字数硬切（尽量不在标点前断开）。
  function hardSplit(text, maxChars) {
    const pieces = [];
    let current = "", words = 0;
    for (const ch of text) {
      const w = /\s/.test(ch) ? 0 : 1;
      if (words + w > maxChars && current && "，。！？；：、）】》」』”’".indexOf(ch) < 0) {
        pieces.push(current);
        current = "";
        words = 0;
      }
      current += ch;
      words += w;
    }
    if (current) pieces.push(current);
    return pieces;
  }

  /*
   * 把正文拆成装箱单元 { text, words, joiner }：joiner 是与前一单元同份时的连接符
   * （新段落为 "\n\n"，同一段落拆出的句子为 ""）。普通段落整段是一个单元；
   * 超长段落拆成句子单元，超长句子再硬切，保证每个单元 <= maxChars。
   */
  function splitUnits(content, maxChars) {
    const units = [];
    for (const para of paragraphsOf(content)) {
      if (countWords(para) <= maxChars) {
        units.push({ text: para, words: countWords(para), joiner: "\n\n" });
        continue;
      }
      let first = true;
      for (const sentence of sentencesOf(para)) {
        const pieces = countWords(sentence) <= maxChars ? [sentence] : hardSplit(sentence, maxChars);
        for (const piece of pieces) {
          units.push({ text: piece, words: countWords(piece), joiner: first ? "\n\n" : "" });
          first = false;
        }
      }
    }
    return units;
  }

  function splitChapterForPublish(chapter, maxChars) {
    const max = Math.floor(Number(maxChars));
    const limit = Number.isFinite(max) && max > 0 ? max : 2000;
    const { title, content } = chapterParts(chapter);
    const baseTitle = title || "未命名章节";
    const total = countWords(content);

    if (total <= limit) {
      return [{ title: baseTitle, content, words: total }];
    }

    const units = splitUnits(content, limit);
    const parts = []; // 每份是 unit 数组
    let current = [], currentWords = 0;
    units.forEach((unit, index) => {
      if (!current.length) {
        current = [unit];
        currentWords = unit.words;
        return;
      }
      const merged = currentWords + unit.words;
      // 并入后不超限直接并入；略超限（<=10%）且比现在更接近 limit 时也并入，
      // 但不能把整章又并回一份（total > limit 时至少切出两份）。
      const slightOverflow = merged <= limit * 1.1 &&
        Math.abs(merged - limit) < Math.abs(currentWords - limit) &&
        (parts.length > 0 || index < units.length - 1);
      if (merged <= limit || slightOverflow) {
        current.push(unit);
        currentWords = merged;
      } else {
        parts.push(current);
        current = [unit];
        currentWords = unit.words;
      }
    });
    if (current.length) parts.push(current);

    // 尾巴太短且并回上一份只略超限时合并，避免出现几十字的一「章」
    // （合并后仍须至少剩两份）。
    const partWords = p => p.reduce((s, u) => s + u.words, 0);
    if (parts.length >= 3) {
      const lastWords = partWords(parts[parts.length - 1]);
      const prevWords = partWords(parts[parts.length - 2]);
      if (lastWords < limit * 0.25 && prevWords + lastWords <= limit * 1.15) {
        parts[parts.length - 2] = parts[parts.length - 2].concat(parts.pop());
      }
    }

    const stem = baseTitle.replace(/[（(]\d+[）)]\s*$/, "").trim() || baseTitle;
    return parts.map((part, i) => {
      const text = part.map((u, j) => (j === 0 ? u.text : u.joiner + u.text)).join("");
      return {
        title: parts.length > 1 ? stem + "（" + (i + 1) + "）" : baseTitle,
        content: text,
        words: countWords(text),
      };
    });
  }

  /* ================= 3. 发布前检查清单 ================= */

  const PLACEHOLDER_PATTERNS = [
    /TODO|TBD|FIXME/i,
    /X{3,}/i,
    /待补|待填|待定|占位符|此处省略|未完待续[？?]/,
    /\{\{[^}]*\}\}/,
    /【\s*】|\[\s*\]/,
    /□{2,}|\*{3,}/,
    /lorem\s+ipsum/i,
  ];

  function findPlaceholders(text) {
    const found = [];
    for (const pattern of PLACEHOLDER_PATTERNS) {
      const m = asText(text).match(new RegExp(pattern.source, pattern.flags + "g"));
      if (m) for (const hit of m) if (found.indexOf(hit) < 0) found.push(hit);
    }
    return found;
  }

  const CHAPTER_TITLE_RE = /^第[0-9一二三四五六七八九十百千万零〇两]+章([:：、\s\-—].*)?$/;
  const SPECIAL_TITLE_RE = /^(序章|楔子|引子|番外|尾声|终章|后记)([:：、\s\-—].*)?$/;

  function publishChecklist(novel, chapter) {
    const n = novel && typeof novel === "object" ? novel : {};
    const chapters = Array.isArray(n.chapters) ? n.chapters : [];
    const ch = chapter && typeof chapter === "object"
      ? chapter
      : chapters.length ? chapters[chapters.length - 1] : null;
    const { title, content } = chapterParts(ch || {});
    const words = countWords(content);
    const paras = paragraphsOf(content);
    const intro = asText(n.intro).trim();
    const introWords = countWords(intro);
    const items = [];
    const push = (level, item, detail) => items.push({ level, item, detail });

    // 章节标题
    if (!ch) {
      push("error", "章节标题", "还没有章节，无法发布。");
    } else if (!title) {
      push("error", "章节标题", "章节标题为空，建议用「第X章 标题」的格式。");
    } else if (CHAPTER_TITLE_RE.test(title) || SPECIAL_TITLE_RE.test(title)) {
      if (countWords(title) > 30) {
        push("warn", "章节标题", "标题「" + title + "」偏长（" + countWords(title) + " 字），平台列表里可能被截断。");
      } else {
        push("ok", "章节标题", "标题「" + title + "」符合「第X章」格式。");
      }
    } else {
      push("warn", "章节标题", "标题「" + title + "」不是「第X章 标题」格式，平台目录里可能显得不规范。");
    }

    // 章节字数（2000 为各平台常见单章下限参考）
    if (!ch || words === 0) {
      push("error", "章节字数", "本章还没有正文。");
    } else if (words < 1000) {
      push("error", "章节字数", "本章只有 " + words + " 字，远低于常见单章下限 2000 字。");
    } else if (words < 2000) {
      push("warn", "章节字数", "本章 " + words + " 字，低于常见单章下限 2000 字，可能影响推荐 / 全勤统计。");
    } else if (words > 8000) {
      push("warn", "章节字数", "本章 " + words + " 字偏长，可考虑用切分功能拆成多章再发。");
    } else {
      push("ok", "章节字数", "本章 " + words + " 字，达到常见单章下限 2000 字。");
    }

    // 敏感占位符（TODO / XXX / 待补 / {{}} / 空括号等未清理痕迹）
    const placeholders = findPlaceholders(title + "\n" + content);
    if (placeholders.length) {
      push("error", "敏感占位符",
        "发现未清理的占位符：" + placeholders.slice(0, 5).join("、") +
        (placeholders.length > 5 ? " 等共 " + placeholders.length + " 处" : "") + "，发布前请替换或删除。");
    } else {
      push("ok", "敏感占位符", "未发现 TODO / XXX / 待补等占位符。");
    }

    // 段落长度
    if (!paras.length) {
      push("error", "段落长度", "本章没有段落。");
    } else {
      const longest = Math.max.apply(null, paras.map(countWords));
      if (longest > 800) {
        push("error", "段落长度", "最长一段 " + longest + " 字，手机上会是一整面墙，建议拆段。");
      } else if (longest > 500) {
        push("warn", "段落长度", "最长一段 " + longest + " 字偏长，建议拆成两三段更易读。");
      } else {
        push("ok", "段落长度", "共 " + paras.length + " 段，最长一段 " + longest + " 字。");
      }
    }

    // 作品简介
    if (!intro) {
      push("error", "作品简介", "简介为空，平台书页没有卖点文案。");
    } else if (introWords < 50) {
      push("warn", "作品简介", "简介只有 " + introWords + " 字偏短，建议补到 50 字以上讲清卖点。");
    } else if (introWords > 300) {
      push("warn", "作品简介", "简介 " + introWords + " 字偏长，部分平台会截断，建议压到 300 字以内。");
    } else {
      push("ok", "作品简介", "简介 " + introWords + " 字，长度适中。");
    }

    // 更新状态
    const novelStatus = asText(n.status).trim();
    const chapterStatus = asText(ch && ch.status).trim().toLowerCase();
    const chapterDraft = chapterStatus === "draft" || chapterStatus === "草稿" || chapterStatus === "未完成";
    if (chapterDraft) {
      push("warn", "更新状态", "本章仍标记为草稿，发布前确认已定稿。");
    } else if (/暂停|断更|停更|休刊/.test(novelStatus)) {
      push("warn", "更新状态", "作品状态为「" + novelStatus + "」，恢复更新记得同步改状态。");
    } else if (/完结|已完成|completed|finished/i.test(novelStatus)) {
      push("ok", "更新状态", "作品已标记完结，发布后记得在平台同步完结状态。");
    } else if (/连载|更新中|ongoing|serial/i.test(novelStatus)) {
      push("ok", "更新状态", "作品连载中，可正常更新。");
    } else if (!novelStatus) {
      push("warn", "更新状态", "未设置作品状态（连载 / 完结），平台书页信息不完整。");
    } else {
      push("warn", "更新状态", "作品状态「" + novelStatus + "」不在常见取值内，发布前确认一下。");
    }

    return items;
  }

  /* ================= 4. 更新节奏统计 ================= */

  const DAY_MS = 24 * 60 * 60 * 1000;

  function parseDateKey(key) {
    if (typeof key !== "string") return null;
    const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const utc = Date.UTC(year, month - 1, day);
    const d = new Date(utc);
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return { year, month, day, utc };
  }
  function keyFromUtc(utc) {
    const d = new Date(utc);
    const pad = n => String(n).padStart(2, "0");
    return String(d.getUTCFullYear()).padStart(4, "0") + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
  }
  function toWords(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  }
  function round1(n) { return Math.round(n * 10) / 10; }

  /*
   * updateScheduleStats(daily, todayKey, goal?)
   * 返回 {
   *   todayKey, goal（未设为 null）, todayWords, wroteToday,
   *   last7: { days: 7, activeDays, totalWords, averageWordsPerDay, goalDays },
   *   last7Days: [{ dateKey, words, active, goalMet }]（6 天前 -> 今天，方便画小图）,
   *   lastUpdateKey（最近一次更新的日期键，从未更新为 null）,
   *   daysSinceLastUpdate（距上次更新天数：今天更新为 0，昨天为 1；从未更新为 null）,
   *   breakDays（断更天数：已完整错过的天数，不含今天——昨天更新为 0，
   *              3 天前更新为 2；从未更新为 null）,
   *   month: { year, month, totalWords, activeDays, goalDays, elapsedDays,
   *            daysInMonth, averageWordsPerDay, averageWordsPerActiveDay, updateRate },
   * }
   * goalDays / goalMet 在未设 goal 时为 null / false。todayKey 非法时各项为 0 / null，
   * month 为 null。未来日期记录一律忽略。
   */
  function updateScheduleStats(daily, todayKey, goalOrOptions) {
    const goalRaw = goalOrOptions && typeof goalOrOptions === "object"
      ? (goalOrOptions.goal != null ? goalOrOptions.goal : goalOrOptions.dailyGoal)
      : goalOrOptions;
    const goalNum = toWords(goalRaw);
    const goal = goalNum > 0 ? goalNum : null;

    const today = parseDateKey(todayKey);
    if (!today) {
      return {
        todayKey: todayKey == null ? null : todayKey, goal,
        todayWords: 0, wroteToday: false,
        last7: { days: 7, activeDays: 0, totalWords: 0, averageWordsPerDay: 0, goalDays: goal ? 0 : null },
        last7Days: [],
        lastUpdateKey: null, daysSinceLastUpdate: null, breakDays: null,
        month: null,
      };
    }

    const map = new Map();
    if (daily && typeof daily === "object") {
      for (const key of Object.keys(daily)) {
        if (parseDateKey(key) && key <= todayKey) map.set(key, toWords(daily[key]));
      }
    }
    const todayWords = map.get(todayKey) || 0;

    const last7Days = [];
    let last7Total = 0, last7Active = 0, last7GoalDays = 0;
    for (let i = 6; i >= 0; i--) {
      const dateKey = keyFromUtc(today.utc - i * DAY_MS);
      const words = map.get(dateKey) || 0;
      last7Total += words;
      if (words > 0) last7Active++;
      if (goal && words >= goal) last7GoalDays++;
      last7Days.push({ dateKey, words, active: words > 0, goalMet: !!goal && words >= goal });
    }

    let lastUpdateKey = null;
    for (const [key, words] of map) {
      if (words > 0 && (lastUpdateKey === null || key > lastUpdateKey)) lastUpdateKey = key;
    }
    const daysSinceLastUpdate = lastUpdateKey === null
      ? null
      : Math.round((today.utc - parseDateKey(lastUpdateKey).utc) / DAY_MS);
    const breakDays = daysSinceLastUpdate === null ? null : Math.max(0, daysSinceLastUpdate - 1);

    const daysInMonth = new Date(Date.UTC(today.year, today.month, 0)).getUTCDate();
    let monthTotal = 0, monthActive = 0, monthGoalDays = 0;
    for (const [key, words] of map) {
      const p = parseDateKey(key);
      if (p.year !== today.year || p.month !== today.month) continue;
      monthTotal += words;
      if (words > 0) monthActive++;
      if (goal && words >= goal) monthGoalDays++;
    }

    return {
      todayKey, goal, todayWords, wroteToday: todayWords > 0,
      last7: {
        days: 7,
        activeDays: last7Active,
        totalWords: last7Total,
        averageWordsPerDay: round1(last7Total / 7),
        goalDays: goal ? last7GoalDays : null,
      },
      last7Days,
      lastUpdateKey,
      daysSinceLastUpdate,
      breakDays,
      month: {
        year: today.year,
        month: today.month,
        totalWords: monthTotal,
        activeDays: monthActive,
        goalDays: goal ? monthGoalDays : null,
        elapsedDays: today.day,
        daysInMonth,
        averageWordsPerDay: round1(monthTotal / today.day),
        averageWordsPerActiveDay: monthActive ? round1(monthTotal / monthActive) : 0,
        updateRate: round1((monthActive / today.day) * 100), // 本月至今更新天数占比（%）
      },
    };
  }

  /* ================= 5. 简介多版本 ================= */

  function flattenIntro(intro) {
    return paragraphsOf(intro).join(" ");
  }

  // 首句：到第一个句末标点（含闭引号）为止；无句末标点则取首段 / 全文。
  function firstSentence(text) {
    const flat = flattenIntro(text);
    if (!flat) return "";
    const sentences = sentencesOf(flat);
    return sentences.length ? sentences[0].trim() : flat;
  }

  /*
   * 截断到 cap 字以内：优先在 cap 内的最后一个句读标点处断开（断点不能太靠前，
   * 至少到 cap 的一半），其次逗号 / 分号 / 顿号，最后硬切 cap-1 字加省略号。
   * 在句末标点处断开时不加省略号，在逗号处断开时把逗号换成省略号。
   */
  function truncateAtClause(text, cap) {
    const chars = Array.from(text);
    if (chars.length <= cap) return text;
    const window = chars.slice(0, cap).join("");
    const minCut = Math.floor(cap / 2);
    let cut = -1, sentenceEnd = false;
    for (let i = window.length - 1; i >= minCut; i--) {
      if ("。！？…".indexOf(window[i]) >= 0) { cut = i + 1; sentenceEnd = true; break; }
    }
    if (cut < 0) {
      for (let i = window.length - 1; i >= minCut; i--) {
        if ("，、；：".indexOf(window[i]) >= 0) { cut = i; break; }
      }
    }
    if (cut > 0) {
      const head = Array.from(window).slice(0, cut).join("").replace(/[，、；：]+$/, "");
      return sentenceEnd ? head : head + "…";
    }
    return chars.slice(0, cap - 1).join("") + "…";
  }

  function introVariants(intro) {
    const long = asText(intro).replace(/\r\n?/g, "\n").trim();
    const flat = flattenIntro(long);
    if (!flat) return { oneLiner: "", short: "", long: "", hook: "" };
    const hook = firstSentence(flat);
    // 一句话版优先用首句钩子（够短时），否则从全文截断。
    const oneLiner = Array.from(hook).length <= 30 ? hook : truncateAtClause(flat, 30);
    const short = truncateAtClause(flat, 100);
    return { oneLiner, short, long, hook };
  }

  return {
    formatChapterForPublish,
    splitChapterForPublish,
    publishChecklist,
    updateScheduleStats,
    introVariants,
    countWords,
    PLATFORM_PRESETS,
  };
});
