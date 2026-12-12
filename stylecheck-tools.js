"use strict";
/*
 * 墨间 · 写法一致 / 称谓体检 / 句式体检纯函数模块（stylecheck-tools）
 * 浏览器中挂到 window.MojianStylecheckTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
 * 不修改入参（返回的都是新对象 / 新数组）；非法入参一律容忍（返回空结果），不抛错。
 * 文案为简体中文。
 *
 * 约定（与 app 其它模块一致）：
 * - 入参 novel = { title?, chapters: [{ id?, title, content, trashed? }] }，
 *   也容忍直接传 chapters 数组。
 * - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters
 *   数组下标，方便 UI 跳章定位。
 * - 字数口径与 core.wordCount 一致：去掉全部空白后的字符数。
 *
 * API：
 * consistencyCheck(novel, options?) 写法一致（英文专名大小写 / 中阿数字 / 全角字母数字）
 * appellationCheck(novel, options?) 称谓体检（内置称谓混用组表）
 * sentenceStyleCheck(novel, options?) 句式体检（段首字 / 连接词 / 虚词密度）
 * stylecheckText(result, kind?, novelTitle?) 纯文本报告（见下「文本导出」）
 * 附带导出：APPELLATION_GROUPS / CONNECTOR_WORDS / FUNCTION_WORD_DEFS /
 *           SENTENCE_START_WORDS / DEFAULT_OPTIONS
 *
 * ---- 1. consistencyCheck 口径 ----
 * 返回 { title, groups, summary, hints }；无问题时 groups 为空、hints 给一句说明。
 * 每组 { kind, kindLabel, key, variants, suggestion, totalCount }，kind 取
 * 'english-case' | 'number-style' | 'fullwidth'；variants 每项
 * { form, count, chapters: [{ chapterIndex, chapterTitle, count }] }。
 *
 * a) 英文专名大小写混用：扫描半角字母序列（长度 >= options.minEnglishLength，
 *    默认 2，单字母不报），按小写形式归组；同组出现 >= 2 种大小写形式才报告。
 *    suggestion 统一为出现最多的形式；并列时优先含大写字母的形式，内部排序为
 *    驼峰 / 内部大写（如 iPhone、eBay）> 首字母大写（如 Iphone）> 全大写
 *    （如 IPHONE）> 全小写（如 iphone），同级再按首次出现顺序。
 *    误报守卫：
 *    · 常见句首词表 SENTENCE_START_WORDS（the / and / but / he / this / when /
 *      suddenly 等）整组不报——The/the、And/and 是正常句首大写，不是专名混用；
 *      options.ignoreWords 可再追加忽略词（大小写不敏感）。
 *    · 只有「全小写 + 首字母大写」两种形式、且首字母大写形式全部出现在句首
 *      （章首 / 段首 / 。！？!?；; 之后，可隔引号括号）时不报——这是英文正常
 *      句首大写（如 hello / Hello），与词表无关的词也适用。
 *    · 纯全大写缩写守卫：形式只有「全小写 + 全大写」两种、且词长 <=
 *      options.acronymMaxLength（默认 4，设 0 关闭）时不报——ok/OK、ai/AI 这类
 *      短缩写 / 喊叫式大写多为语气或缩写习惯，不当专名混用；词更长（如
 *      iphone/IPHONE）或另有驼峰形式（如 iPhone）时照常报告，IPHONE 也照常
 *      列入 variants。
 *    · 整行全大写（标题行 / 喊叫行，该行字母 >= 4 且无小写字母）中的词不计数，
 *      避免章节标题式全大写污染正文统计。
 * b) 中文数字与阿拉伯数字混用：抽「数字 + 单位」，按单位分组；同一单位下两种
 *    写法都出现才报告。单位表见 NUMBER_UNITS（岁 / 年 / 天 / 里 / 公里 / 人 /
 *    灵石 / 层 / 次 等，长单位优先；「三个月」归单位「月」、「三枚灵石」归
 *    「灵石」，量词插入只认 个/枚/颗/块 + 合适单位；「百分之三十」与「30%」
 *    归单位「%」）。variants 固定两项：form 为「中文数字」/「阿拉伯数字」，
 *    另带 examples（该写法在书中的实例，如 十六岁 / 16岁，最多 3 个）。
 *    suggestion 统一为多数写法，并列时优先中文数字（小说正文惯例）。
 *    守卫：数字紧跟「第」是序数（第三年 / 第3年）不抽；四位阿拉伯数字 + 年
 *    按公元年份跳过（2024年）；「万岁」是称呼不抽；全角数字不算阿拉伯写法
 *    （归全角类报告，避免重复报警）；数字串中段的残片不抽。
 * c) 全角字母数字：扫描全角 Ａ-Ｚａ-ｚ０-９ 的连续片段，汇总为一组
 *    （key = 'fullwidth'）；variants 为各不同片段及次数（按次数降序，上限
 *    options.maxFullwidthVariants，默认 50），组上另带 occurrences
 *    [{ form, halfwidth, chapterIndex, chapterTitle, offset, context }]
 *    列出出现位置与片段（上限 options.maxFullwidthOccurrences，默认 50；
 *    totalCount 为真实总次数，不受上限影响），suggestion 为转半角。
 * summary: { chapterCount, totalWords, groupCount, englishCaseCount,
 *   numberStyleCount, fullwidthCount（全角片段总次数）, fullwidthGroupCount }。
 * options: { minEnglishLength = 2, acronymMaxLength = 4, ignoreWords,
 *   contextLength = 18, maxFullwidthOccurrences = 50, maxFullwidthVariants = 50 }。
 *
 * ---- 2. appellationCheck 口径 ----
 * 内置称谓混用组表 APPELLATION_GROUPS（24 组：师父/师傅、爸爸/父亲/爹、
 * 妈妈/母亲/娘亲/娘、陛下/皇上/圣上、公子/少爷、姑娘/小姐、老板/掌柜、
 * 老师/先生、哥哥/兄长、姐姐/姊姊、弟弟/舍弟、妹妹/舍妹、妻子/夫人/娘子/老婆、
 * 丈夫/夫君/相公/老公、朋友/好友/兄弟、敌人/仇人，另加师兄/师哥、师姐/师姊、
 * 爷爷/祖父、奶奶/祖母、外公/姥爷、外婆/姥姥、医生/大夫/郎中、丫鬟/婢女/侍女、
 * 伙计/小二；每组带 note 说明各称呼的语境差别）。取舍：只收「指同一类人、
 * 混用会显得出戏」的称呼；殿下/王爷（爵位不同）、大人/老爷（官阶语境不同）
 * 这类本就指不同身份的不收，避免误报。
 * 计数：全书长词优先遮罩扫描（姑娘先于娘、娘子/娘亲先于娘），并遮罩守卫词
 * （老板娘 / 小姐姐 / 小哥哥 / 新娘 / 老娘 / 娘家 / 爹娘 / 朋友圈 / 父亲节 /
 * 母亲节等），避免「姑娘」里的娘、「老板娘」里的老板之类误计。
 * 一组内 >= 2 种称呼实际出现（各 >= options.minFormCount，默认 1）才报告混用，
 * 只出现一种的不报。返回 { title, groups, summary, hints }，每组
 * { label, forms, note, totalCount }，forms 只列实际出现的称呼（次数降序，
 * 并列按组表顺序），每项 { form, count, firstChapterIndex, firstChapterTitle,
 * firstContext }，firstContext 为首现处上下文片段（options.contextLength，
 * 默认 18 字，空白折叠、截断处加省略号）。
 * options: { minFormCount = 1, contextLength = 18, extraGroups }；
 * extraGroups 可传 [{ label?, forms: [...], note? }] 追加自定义组（非法项忽略）。
 * summary: { chapterCount, totalWords, checkedGroupCount（参与检查的组数）,
 *   groupCount（混用组数）, totalMentions（全部称谓出现次数）,
 *   mixedMentions（混用组内出现次数） }。
 *
 * ---- 3. sentenceStyleCheck 口径 ----
 * 返回 { title, paragraphStart, sameStartRuns, connectors, functionWords,
 * reminders, summary }。
 * - 段落 = 按换行切分、去空白后非空的行；段首字 = 段首第一个实义字符
 *   （跳过行首空白与引号 / 括号 / 省略号 / 破折号等开篇标点，故对话段
 *   「“沈青……”」段首字记「沈」不记引号）。
 * - paragraphStart: { total（总段数）, top: [{ char, count, ratio, percent }] }
 *   段首字分布前 options.topParagraphHeads（默认 10）名，ratio 为占比（0-1）。
 * - sameStartRuns: 连续 >= options.sameParagraphRun（默认 3）段同首字（只在
 *   同一章内判定，不跨章），每条 { char, chapterIndex, chapterTitle,
 *   startParagraph, endParagraph, length }，段号为章内非空段落的 1 起序号。
 * - connectors: { totalCount, sentenceInitialCount, densityPer1000, threshold,
 *   overThreshold, items }。连接词表 CONNECTOR_WORDS（然后 / 于是 / 接着 /
 *   紧接着 / 随后 / 突然 / 忽然 / 只见 / 却说 / 话说 / 与此同时 / 接下来 /
 *   此时 / 这时 / 不料 / 岂料，长词优先遮罩计数，如紧接着不重复计接着）。
 *   count 为全部出现次数（这类词多在句首 / 分句首，句中出现同样是句式习惯，
 *   故密度按全部出现计），sentenceInitialCount 另计严格句首（章首 / 段首 /
 *   。！？!?；; 之后，可隔引号括号）的次数供参考。densityPer1000 为次/千字。
 *   items 每项 { word, count, sentenceInitialCount, densityPer1000,
 *   overThreshold }，按次数降序，含零次词。
 * - functionWords: [{ word, count, densityPer1000, threshold, overThreshold,
 *   note }]，虚词 的 / 了 / 被 / 把 各自计数与密度，note 说明过密的毛病。
 * - 阈值（options 可调，密度均为次/千字）：connectors 总密度默认 8
 *   （options.connectorThreshold），单个连接词默认 3
 *   （options.connectorWordThreshold）；的 45 / 了 30 / 被 8 / 把 10
 *   （options.functionWordThresholds = { 的: 45, ... } 可逐词覆盖）；
 *   段首字最高占比默认 0.25（options.topParagraphHeadRatio，且总段数 >=
 *   options.minParagraphsForHeadRatio，默认 20，才提醒）。
 *   全书字数 < options.minWordsForDensity（默认 500）时样本太小，密度照常
 *   计算展示，但不触发超阈值提醒（overThreshold 为 false、reminders 只给
 *   一句样本提示），避免短章一两个「然后」就报 10/千字。
 * - reminders: 中文提醒文案数组（连续同段首 / 段首字过集中 / 连接词总密度与
 *   单词密度 / 虚词密度）；无问题时为空数组。连续同段首提醒最多逐条列
 *   options.maxRunReminders（默认 10）条，其余合并为一句计数。
 * summary: { chapterCount, totalWords, totalParagraphs, connectorCount,
 *   connectorDensityPer1000, sameStartRunCount, reminderCount }。
 *
 * ---- 4. 文本导出 stylecheckText ----
 * 采用单个统一导出函数（而非三个各自的函数）：stylecheckText(result, kind?,
 * novelTitle?)。kind 取 'consistency' | 'appellation' | 'sentence'（也认
 * 中文别名 写法一致 / 称谓体检 / 句式体检 等）；kind 省略时按 result 形状
 * 自动判别（groups 带 kind 字段 -> 写法一致；groups 带 forms/note -> 称谓；
 * 带 paragraphStart/connectors -> 句式）。result 也可传汇总对象
 * { consistency, appellation, sentence }（任一子结果可缺省），一次导出三项
 * 合并报告。novelTitle 可传字符串或 { title }，缺省取 result.title。
 * 非法入参返回一句占位文本，不抛错。文本以换行结尾，可直接复制。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianStylecheckTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 通用小工具 ================= */

  function asText(v) {
    if (v == null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    return "";
  }
  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function clampNum(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max)); }
  function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim(); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function round4(n) { return Math.round(n * 10000) / 10000; }
  // 与 core.js 一致的字数口径：去全部空白后计字符。
  function wordCount(text) { return asText(text).replace(/\s/g, "").length; }

  const DEFAULT_OPTIONS = Object.freeze({
    minEnglishLength: 2,
    acronymMaxLength: 4,
    contextLength: 18,
    maxFullwidthOccurrences: 50,
    maxFullwidthVariants: 50,
    minFormCount: 1,
    topParagraphHeads: 10,
    sameParagraphRun: 3,
    connectorThreshold: 8,
    connectorWordThreshold: 3,
    minWordsForDensity: 500,
    topParagraphHeadRatio: 0.25,
    minParagraphsForHeadRatio: 20,
    maxRunReminders: 10
  });

  // 入参容忍：novel 对象取 .chapters；数组直接用；其余按空处理。
  // 返回 { title, chapters }，chapters 只含未删章并保留原下标。
  function activeChapters(input) {
    let title = "";
    let list = [];
    if (Array.isArray(input)) {
      list = input;
    } else if (isObj(input)) {
      title = oneLine(input.title);
      list = Array.isArray(input.chapters) ? input.chapters : [];
    }
    const chapters = [];
    list.forEach((ch, i) => {
      if (!isObj(ch) || ch.trashed) return; // 回收站章节跳过
      chapters.push({
        chapterIndex: i,
        chapterId: ch.id != null ? ch.id : null,
        chapterTitle: asText(ch.title).trim() || ("第" + (i + 1) + "章"),
        content: asText(ch.content)
      });
    });
    return { title, chapters };
  }

  function totalWordsOf(chapters) {
    return chapters.reduce((sum, ch) => sum + wordCount(ch.content), 0);
  }

  // 上下文片段：命中处前后各 len 字，空白折叠，截断处加省略号。
  function contextSnippet(text, start, end, len) {
    const from = Math.max(0, start - len);
    const to = Math.min(text.length, end + len);
    let snippet = oneLine(text.slice(from, to));
    if (from > 0) snippet = "…" + snippet;
    if (to < text.length) snippet += "…";
    return snippet;
  }

  // 把 [{chapterIndex, chapterTitle}] 出现记录聚合成按章计数（章序排列）。
  function chaptersOf(occurrences) {
    const byIndex = new Map();
    for (const occ of occurrences) {
      const cur = byIndex.get(occ.chapterIndex);
      if (cur) cur.count++;
      else byIndex.set(occ.chapterIndex, {
        chapterIndex: occ.chapterIndex, chapterTitle: occ.chapterTitle, count: 1
      });
    }
    return Array.from(byIndex.values()).sort((a, b) => a.chapterIndex - b.chapterIndex);
  }

  // 句首判定：pos 之前（同章内）只有空白 / 开篇引号括号，且再往前是章首、
  // 换行或句末标点。逗号不算句首（分句首不计入严格句首）。
  const SENTENCE_END_CHARS = "。！？!?；;.";
  const OPENING_CHARS = "「『“‘《〈【（(\"'";
  function isSentenceInitial(text, pos) {
    let i = pos - 1;
    while (i >= 0 && (/\s/.test(text[i]) || OPENING_CHARS.indexOf(text[i]) >= 0)) {
      if (text[i] === "\n" || text[i] === "\r") return true; // 段首
      i--;
    }
    if (i < 0) return true; // 章首
    return SENTENCE_END_CHARS.indexOf(text[i]) >= 0;
  }

  /* ================= 1. 写法一致 consistencyCheck ================= */

  // 常见句首词：首字母大写只是句首习惯，整组不报（大小写不敏感比对）。
  const SENTENCE_START_WORDS = Object.freeze([
    "the", "a", "an", "and", "but", "or", "so", "yet", "if", "when", "while",
    "then", "than", "as", "at", "by", "for", "from", "in", "into", "of", "on",
    "to", "with", "without", "after", "before", "during", "suddenly",
    "however", "meanwhile", "finally", "later", "now", "here", "there",
    "this", "that", "these", "those", "it", "he", "she", "they", "we", "you",
    "i", "his", "her", "their", "my", "your", "our", "what", "why", "how",
    "who", "whom", "where", "which", "not", "no", "yes", "oh", "well",
    "one", "two", "first", "second", "next", "soon", "once", "again",
    "still", "just", "only", "even", "also", "very", "more", "most", "all",
    "some", "any", "every", "each", "both", "many", "much", "few", "will",
    "would", "could", "should", "can", "may", "might", "must", "do", "does",
    "did", "is", "are", "was", "were", "be", "been", "have", "has", "had",
    "look", "listen", "wait", "stop", "go", "come", "see", "say", "said"
  ]);
  const SENTENCE_START_SET = new Set(SENTENCE_START_WORDS);

  // 大小写形式等级（并列时建议统一的优先序）：驼峰/内部大写 > 首字母大写 >
  // 全大写 > 全小写。form 已保证是纯字母序列。
  function caseRank(form) {
    const hasUpper = /[A-Z]/.test(form);
    const hasLower = /[a-z]/.test(form);
    if (hasUpper && hasLower) return /[A-Z]/.test(form.slice(1)) ? 3 : 2;
    if (hasUpper) return 1;
    return 0;
  }
  function isCapitalized(form) {
    return /^[A-Z][a-z]*$/.test(form);
  }
  function isAllUpper(form) { return /^[A-Z]+$/.test(form); }
  function isAllLower(form) { return /^[a-z]+$/.test(form); }

  // 整行全大写（标题行 / 喊叫行）：该行字母 >= 4 且无小写字母。
  // 返回被遮罩的区间集合判定函数（按行预计算，避免逐词回扫）。
  function allUpperLineRanges(content) {
    const ranges = [];
    let start = 0;
    for (let i = 0; i <= content.length; i++) {
      if (i < content.length && content[i] !== "\n") continue;
      const line = content.slice(start, i);
      const letters = line.replace(/[^A-Za-z]/g, "");
      if (letters.length >= 4 && !/[a-z]/.test(line)) ranges.push([start, i]);
      start = i + 1;
    }
    return ranges;
  }
  function inRanges(ranges, pos) {
    return ranges.some(([a, b]) => pos >= a && pos < b);
  }

  function englishCaseGroups(chapters, opts) {
    const minLen = clampInt(opts.minEnglishLength, DEFAULT_OPTIONS.minEnglishLength, 1, 100);
    const acronymMax = clampInt(opts.acronymMaxLength, DEFAULT_OPTIONS.acronymMaxLength, 0, 100);
    const ignore = new Set(SENTENCE_START_SET);
    if (Array.isArray(opts.ignoreWords)) {
      for (const w of opts.ignoreWords) {
        const s = oneLine(w).toLowerCase();
        if (s) ignore.add(s);
      }
    }
    // key(小写) -> Map(form -> { form, count, occurrences, allSentenceInitial, firstOrder })
    const byKey = new Map();
    let order = 0;
    for (const ch of chapters) {
      const masked = allUpperLineRanges(ch.content);
      const re = /[A-Za-z]+/g;
      let m;
      while ((m = re.exec(ch.content)) !== null) {
        const form = m[0];
        if (form.length < minLen) continue; // 单字母不报
        const key = form.toLowerCase();
        if (ignore.has(key)) continue; // 常见句首词整组不报
        if (inRanges(masked, m.index)) continue; // 全大写标题行不计数
        if (!byKey.has(key)) byKey.set(key, new Map());
        const forms = byKey.get(key);
        if (!forms.has(form)) {
          forms.set(form, {
            form, count: 0, occurrences: [], allSentenceInitial: true, firstOrder: order++
          });
        }
        const rec = forms.get(form);
        rec.count++;
        rec.occurrences.push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.chapterTitle });
        if (!isSentenceInitial(ch.content, m.index)) rec.allSentenceInitial = false;
      }
    }

    const groups = [];
    for (const [key, forms] of byKey) {
      if (forms.size < 2) continue;
      const list = Array.from(forms.values());
      // 守卫：只有全小写 + 首字母大写、且大写形全在句首 -> 正常句首大写。
      if (list.length === 2) {
        const cap = list.find((r) => isCapitalized(r.form));
        const low = list.find((r) => isAllLower(r.form));
        if (cap && low && cap.allSentenceInitial) continue;
        // 守卫：只有全小写 + 全大写、且词长 <= acronymMax -> 短缩写不报。
        const upper = list.find((r) => isAllUpper(r.form));
        if (upper && low && key.length <= acronymMax) continue;
      }
      const variants = list
        .slice()
        .sort((a, b) => (b.count - a.count) ||
          (caseRank(b.form) - caseRank(a.form)) ||
          (a.firstOrder - b.firstOrder))
        .map((r) => ({ form: r.form, count: r.count, chapters: chaptersOf(r.occurrences) }));
      // variants 已按「次数 > 形式等级 > 首现」排序，第一项即建议统一形式。
      const best = variants[0].form;
      groups.push({
        kind: "english-case",
        kindLabel: "英文专名大小写",
        key,
        variants,
        totalCount: variants.reduce((s, v) => s + v.count, 0),
        suggestion: "建议统一为「" + best + "」（出现 " + variants[0].count + " 次" +
          (variants.length > 1 && variants[1].count === variants[0].count
            ? "，并列时优先含大写字母的形式" : "，为出现最多的形式") + "）"
      });
    }
    groups.sort((a, b) => (b.totalCount - a.totalCount) || (a.key < b.key ? -1 : 1));
    return groups;
  }

  /* ---- 中阿数字混用 ---- */

  // 单位表（长单位在前，保证公里先于里、时辰先于时之类）；classifierUnits
  // 为允许量词插入的单位（三枚灵石 / 三个时辰 / 三个人）。
  const NUMBER_UNITS = [
    "公里", "千米", "厘米", "时辰", "刻钟", "小时", "分钟", "灵石", "金币",
    "银两", "铜钱", "块钱", "美元", "岁", "年", "月", "日", "天", "秒",
    "米", "里", "丈", "尺", "寸", "斤", "两", "元", "人", "名", "位",
    "个", "只", "件", "层", "重", "阶", "级", "品", "次", "回", "遍", "步"
  ];
  const CLASSIFIER_UNITS = new Set([
    "灵石", "金币", "银两", "铜钱", "时辰", "刻钟", "小时", "分钟", "月",
    "人", "名", "位", "只", "件"
  ]);
  const CN_DIGIT_CHARS = "零〇一二两三四五六七八九";
  // 中文数字串：数字与十百千万亿兆交替（拒绝一二三式连排数字残片由调用处
  // 的前字守卫兜底）；容忍三点五式小数、十/百/万单独成数。
  const CN_NUM_RE = new RegExp(
    "^(?:[" + CN_DIGIT_CHARS + "]+(?:点[" + CN_DIGIT_CHARS + "]+)?" +
    "(?:[十百千万亿兆拾佰仟萬億][" + CN_DIGIT_CHARS + "]?)*" +
    "|[十百千万亿兆拾佰仟萬億]+(?:[" + CN_DIGIT_CHARS + "][十百千万亿兆拾佰仟萬億]?)*)");
  const AR_NUM_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?|^\d+(?:\.\d+)?[万亿兆千百]?/;
  // 注：半角逗号是千分位（如 1,200 的后半截），全角逗号是句读标点，不在此列。
  const NUM_PREV_GUARD_RE = /[0-9０-９零〇一二两三四五六七八九十百千万亿兆点.,]/;

  // 在 content 的 pos 处尝试抽一个「数字 + 单位」；成功返回
  // { style: 'chinese'|'arabic', unit, rawText, end }，否则 null。
  function matchNumberUnit(content, pos) {
    const rest = content.slice(pos);
    // 百分之X：归单位 %，中文写法。
    let m = rest.match(new RegExp("^百分之([" + CN_DIGIT_CHARS + "十百千万亿兆]+)"));
    if (m) return { style: "chinese", unit: "%", rawText: m[0], end: pos + m[0].length };
    m = rest.match(AR_NUM_RE);
    let style = "arabic";
    if (!m) {
      m = rest.match(CN_NUM_RE);
      style = "chinese";
    }
    if (!m || !m[0]) return null;
    let numText = m[0];
    const cursor0 = pos + numText.length;
    // 阿拉伯百分比：30% / 30％。
    if (style === "arabic" && (content[cursor0] === "%" || content[cursor0] === "％")) {
      return { style, unit: "%", rawText: numText + content[cursor0], end: cursor0 + 1 };
    }
    // 按给定数字串长度找其后的单位（含量词插入：三枚灵石 / 三个月 / 三个人，
    // 个后无合适单位时个本身作单位）；找不到返回 null。
    const unitAt = (at) => NUMBER_UNITS.find((u) => content.startsWith(u, at)) || null;
    const findUnit = (cursor) => {
      const classifier = "个枚颗块".indexOf(content[cursor]) >= 0 ? content[cursor] : "";
      if (classifier) {
        const afterClassifier = unitAt(cursor + 1);
        if (afterClassifier && CLASSIFIER_UNITS.has(afterClassifier)) {
          return { unit: afterClassifier, unitEnd: cursor + 1 + afterClassifier.length };
        }
        if (classifier === "个") return { unit: "个", unitEnd: cursor + 1 };
        return null; // 三枚之后不是金额类单位，不抽
      }
      const unit = unitAt(cursor);
      return unit ? { unit, unitEnd: cursor + unit.length } : null;
    };
    let found = findUnit(cursor0);
    if (!found && style === "chinese" && numText.length > 1 &&
        numText[numText.length - 1] === "两") {
      // 重量单位「两」与数字「两」消歧：二两 / 三百两的末尾两是单位，回溯一位。
      numText = numText.slice(0, -1);
      found = findUnit(pos + numText.length);
    }
    if (!found) return null;
    // 一二三式连排数字不是合法中文数字（零位如一百零五、三点五六小数除外；
    // 二两已在上方回溯成数字二 + 单位两，不受此守卫影响）。
    if (style === "chinese" &&
        /[一二两三四五六七八九][一二两三四五六七八九]/.test(numText.split("点")[0])) {
      return null;
    }
    const unit = found.unit;
    const unitEnd = found.unitEnd;
    // 守卫：序数（第X）、万岁称呼、公元年份。
    if (pos > 0 && content[pos - 1] === "第") return null;
    if (numText === "万" && unit === "岁") return null;
    if (style === "arabic" && unit === "年" && /^\d{4}$/.test(numText)) return null;
    return { style, unit, rawText: content.slice(pos, unitEnd), end: unitEnd };
  }

  function numberStyleGroups(chapters) {
    // unit -> { chinese: {count, occurrences, examples}, arabic: {...} }
    const byUnit = new Map();
    const blank = () => ({ count: 0, occurrences: [], examples: [] });
    for (const ch of chapters) {
      const content = ch.content;
      let i = 0;
      while (i < content.length) {
        const ch0 = content[i];
        const isDigitStart = /[0-9]/.test(ch0) ||
          (CN_DIGIT_CHARS + "十百千万亿兆拾佰仟萬億百").indexOf(ch0) >= 0 ||
          content.startsWith("百分之", i);
        if (!isDigitStart) { i++; continue; }
        // 数字串中段残片不抽（前一字也是数字字，如一九八四年的后半截）。
        if (i > 0 && NUM_PREV_GUARD_RE.test(content[i - 1])) { i++; continue; }
        const hit = matchNumberUnit(content, i);
        if (!hit) { i++; continue; }
        if (!byUnit.has(hit.unit)) byUnit.set(hit.unit, { chinese: blank(), arabic: blank() });
        const rec = byUnit.get(hit.unit)[hit.style];
        rec.count++;
        rec.occurrences.push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.chapterTitle });
        if (rec.examples.indexOf(hit.rawText) < 0 && rec.examples.length < 3) {
          rec.examples.push(hit.rawText);
        }
        i = hit.end;
      }
    }
    const groups = [];
    for (const [unit, styles] of byUnit) {
      if (!styles.chinese.count || !styles.arabic.count) continue; // 只一种写法不报
      const variants = [
        { form: "中文数字", style: "chinese", rec: styles.chinese },
        { form: "阿拉伯数字", style: "arabic", rec: styles.arabic }
      ].sort((a, b) => (b.rec.count - a.rec.count) ||
        // 并列时中文数字优先（小说正文惯例）。
        (a.style === "chinese" ? -1 : 1))
        .map((v) => ({
          form: v.form,
          count: v.rec.count,
          examples: v.rec.examples.slice(),
          chapters: chaptersOf(v.rec.occurrences)
        }));
      const best = variants[0];
      groups.push({
        kind: "number-style",
        kindLabel: "中文 / 阿拉伯数字",
        key: unit,
        unit,
        variants,
        totalCount: variants.reduce((s, v) => s + v.count, 0),
        suggestion: "单位「" + unit + "」建议统一为" + best.form + "写法" +
          (best.examples.length ? "（如「" + best.examples[0] + "」）" : "") +
          "，该写法出现 " + best.count + " 次" +
          (variants[1].count === best.count ? "（与另一种写法并列，按正文惯例优先中文数字）" : "，为多数写法")
      });
    }
    groups.sort((a, b) => (b.totalCount - a.totalCount) ||
      (NUMBER_UNITS.indexOf(a.unit) - NUMBER_UNITS.indexOf(b.unit)));
    return groups;
  }

  /* ---- 全角字母数字 ---- */

  function toHalfwidth(s) {
    return s.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => {
      const code = ch.charCodeAt(0);
      if (code >= 0xFF21 && code <= 0xFF3A) return String.fromCharCode(code - 0xFF21 + 65);
      if (code >= 0xFF41 && code <= 0xFF5A) return String.fromCharCode(code - 0xFF41 + 97);
      return String.fromCharCode(code - 0xFF10 + 48);
    });
  }

  function fullwidthGroup(chapters, opts) {
    const maxOcc = clampInt(opts.maxFullwidthOccurrences,
      DEFAULT_OPTIONS.maxFullwidthOccurrences, 0, 100000);
    const maxVariants = clampInt(opts.maxFullwidthVariants,
      DEFAULT_OPTIONS.maxFullwidthVariants, 0, 100000);
    const contextLength = clampInt(opts.contextLength, DEFAULT_OPTIONS.contextLength, 0, 1000);
    const byForm = new Map();
    const occurrences = [];
    let totalCount = 0;
    for (const ch of chapters) {
      const re = /[Ａ-Ｚａ-ｚ０-９]+/g;
      let m;
      while ((m = re.exec(ch.content)) !== null) {
        totalCount++;
        const form = m[0];
        if (!byForm.has(form)) byForm.set(form, []);
        byForm.get(form).push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.chapterTitle });
        if (occurrences.length < maxOcc) {
          occurrences.push({
            form,
            halfwidth: toHalfwidth(form),
            chapterIndex: ch.chapterIndex,
            chapterTitle: ch.chapterTitle,
            offset: m.index,
            context: contextSnippet(ch.content, m.index, m.index + form.length, contextLength)
          });
        }
      }
    }
    if (!totalCount) return null;
    const variants = Array.from(byForm.entries())
      .map(([form, occ]) => ({
        form, halfwidth: toHalfwidth(form), count: occ.length, chapters: chaptersOf(occ)
      }))
      .sort((a, b) => (b.count - a.count) || (a.form < b.form ? -1 : 1))
      .slice(0, maxVariants);
    return {
      kind: "fullwidth",
      kindLabel: "全角字母数字",
      key: "fullwidth",
      variants,
      occurrences,
      totalCount,
      suggestion: "建议把全角字母数字统一转半角（如「" + variants[0].form + "」→「" +
        variants[0].halfwidth + "」），共 " + totalCount + " 处"
    };
  }

  function consistencyCheck(novel, options) {
    const opts = isObj(options) ? options : {};
    const { title, chapters } = activeChapters(novel);
    const english = englishCaseGroups(chapters, opts);
    const numbers = numberStyleGroups(chapters);
    const fullwidth = fullwidthGroup(chapters, opts);
    const groups = english.concat(numbers, fullwidth ? [fullwidth] : []);
    const summary = {
      chapterCount: chapters.length,
      totalWords: totalWordsOf(chapters),
      groupCount: groups.length,
      englishCaseCount: english.length,
      numberStyleCount: numbers.length,
      fullwidthCount: fullwidth ? fullwidth.totalCount : 0,
      fullwidthGroupCount: fullwidth ? 1 : 0
    };
    const hints = [];
    if (!groups.length) {
      hints.push(chapters.length
        ? "写法一致检查未发现问题：英文专名大小写、数字写法与全角字符均无混用。"
        : "暂无可检查的章节（空书或章节都在回收站）。");
    } else {
      if (english.length) {
        hints.push("有 " + english.length + " 个英文词大小写混用（如「" + english[0].key +
          "」），建议按各组 suggestion 统一。");
      }
      if (numbers.length) {
        hints.push("有 " + numbers.length + " 个单位中阿数字混用（如单位「" + numbers[0].unit +
          "」），建议统一为多数写法。");
      }
      if (fullwidth) {
        hints.push("有 " + fullwidth.totalCount + " 处全角字母数字，建议转半角。");
      }
    }
    return { title, groups, summary, hints };
  }

  /* ================= 2. 称谓体检 appellationCheck ================= */

  // 称谓混用组表：forms 为指同一类人的不同称呼，note 说明语境差别。
  // 取舍：只收混用会显得出戏的同类称呼；爵位 / 官阶不同（殿下/王爷、
  // 大人/老爷）本就指不同身份，不收。单字形（爹 / 娘）靠长词遮罩与守卫词
  // 防误计（姑娘、娘子、娘亲先于娘被遮罩）。
  const APPELLATION_GROUPS = [
    { label: "师父/师傅", forms: ["师父", "师傅"],
      note: "师父指师徒关系（拜师学艺），师傅多指有手艺的人或对陌生工匠的敬称；同一人前后混用容易出戏。" },
    { label: "爸爸/父亲/爹", forms: ["爸爸", "父亲", "爹"],
      note: "爸爸偏现代口语，父亲偏书面正式，爹偏古风 / 乡土；同一父亲全书宜统一一种。" },
    { label: "妈妈/母亲/娘亲/娘", forms: ["妈妈", "母亲", "娘亲", "娘"],
      note: "妈妈偏现代口语，母亲偏书面正式，娘亲 / 娘偏古风；同一母亲全书宜统一一种。" },
    { label: "陛下/皇上/圣上", forms: ["陛下", "皇上", "圣上"],
      note: "三者同指皇帝：陛下为当面敬称，皇上 / 圣上多为背称或叙述；混用时留意说话人与场合是否一致。" },
    { label: "公子/少爷", forms: ["公子", "少爷"],
      note: "公子偏古风雅称，少爷偏富贵人家子弟 / 近代语境；指同一人宜统一。" },
    { label: "姑娘/小姐", forms: ["姑娘", "小姐"],
      note: "姑娘泛指年轻女子，小姐多指富贵人家女儿或现代敬称；指同一人宜统一，时代背景也要对得上。" },
    { label: "老板/掌柜", forms: ["老板", "掌柜"],
      note: "老板偏现代，掌柜偏古代店铺；同一家店的主人宜统一，古风文用老板易出戏。" },
    { label: "老师/先生", forms: ["老师", "先生"],
      note: "老师指授业者，先生可指老师、成年男子敬称或丈夫；指同一人混用时留意是否会让读者误解关系。" },
    { label: "哥哥/兄长", forms: ["哥哥", "兄长"],
      note: "哥哥偏口语亲昵，兄长偏书面 / 古风；同一兄长宜统一。" },
    { label: "姐姐/姊姊", forms: ["姐姐", "姊姊"],
      note: "姐姐为现代通用写法，姊姊偏旧式 / 古风；全书宜统一一种写法。" },
    { label: "弟弟/舍弟", forms: ["弟弟", "舍弟"],
      note: "弟弟为通用称呼，舍弟是对人谦称自家弟弟（多在对话里自称时用）；叙述中用舍弟易显突兀。" },
    { label: "妹妹/舍妹", forms: ["妹妹", "舍妹"],
      note: "妹妹为通用称呼，舍妹是对人谦称自家妹妹（多在对话里自称时用）；叙述中用舍妹易显突兀。" },
    { label: "妻子/夫人/娘子/老婆", forms: ["妻子", "夫人", "娘子", "老婆"],
      note: "妻子偏书面，夫人偏敬称 / 古风，娘子偏古风亲昵，老婆偏现代口语；同一妻子宜统一，时代背景也要对得上。" },
    { label: "丈夫/夫君/相公/老公", forms: ["丈夫", "夫君", "相公", "老公"],
      note: "丈夫偏书面，夫君 / 相公偏古风，老公偏现代口语；同一丈夫宜统一，时代背景也要对得上。" },
    { label: "朋友/好友/兄弟", forms: ["朋友", "好友", "兄弟"],
      note: "朋友泛指，好友强调交情深，兄弟可指亲兄弟也可指结义 / 铁哥们；指同一人混用时留意关系是否被误读。" },
    { label: "敌人/仇人", forms: ["敌人", "仇人"],
      note: "敌人泛指对立面，仇人强调有具体仇恨；指同一人混用会让仇恨程度显得摇摆。" },
    { label: "师兄/师哥", forms: ["师兄", "师哥"],
      note: "师兄偏正式 / 古风，师哥偏口语亲昵；同一师兄宜统一。" },
    { label: "师姐/师姊", forms: ["师姐", "师姊"],
      note: "师姐为现代通用写法，师姊偏旧式 / 古风；全书宜统一一种写法。" },
    { label: "爷爷/祖父", forms: ["爷爷", "祖父"],
      note: "爷爷偏口语亲昵，祖父偏书面正式；同一祖父宜统一。" },
    { label: "奶奶/祖母", forms: ["奶奶", "祖母"],
      note: "奶奶偏口语亲昵，祖母偏书面正式；同一祖母宜统一。" },
    { label: "外公/姥爷", forms: ["外公", "姥爷"],
      note: "外公与姥爷同指母亲的父亲，南北用词习惯不同；全书宜统一一种。" },
    { label: "外婆/姥姥", forms: ["外婆", "姥姥"],
      note: "外婆与姥姥同指母亲的母亲，南北用词习惯不同；全书宜统一一种。" },
    { label: "医生/大夫/郎中", forms: ["医生", "大夫", "郎中"],
      note: "医生偏现代，大夫 / 郎中偏古代；同一医者宜统一，古风文用医生易出戏。" },
    { label: "丫鬟/婢女/侍女", forms: ["丫鬟", "婢女", "侍女"],
      note: "丫鬟偏口语，婢女强调奴婢身份，侍女偏宫廷 / 大户人家；指同一人宜统一。" },
    { label: "伙计/小二", forms: ["伙计", "小二"],
      note: "伙计泛指店员，小二多指酒楼茶馆跑堂；同一店员宜统一。" }
  ];
  // 守卫词：含称呼字面但不是该称呼，先遮罩不计数。
  const APPELLATION_GUARDS = [
    "老板娘", "小姐姐", "小哥哥", "新娘子", "新娘", "老娘", "娘家", "爹娘",
    "朋友圈", "父亲节", "母亲节", "教师节"
  ];

  function normalizeAppellationGroups(extraGroups) {
    const groups = APPELLATION_GROUPS.map((g) => ({
      label: g.label, forms: g.forms.slice(), note: g.note
    }));
    if (Array.isArray(extraGroups)) {
      for (const g of extraGroups) {
        if (!isObj(g) || !Array.isArray(g.forms)) continue;
        const forms = [];
        for (const f of g.forms) {
          const s = oneLine(f);
          if (s && forms.indexOf(s) < 0) forms.push(s);
        }
        if (forms.length < 2) continue;
        groups.push({
          label: oneLine(g.label) || forms.join("/"),
          forms,
          note: oneLine(g.note)
        });
      }
    }
    return groups;
  }

  function appellationCheck(novel, options) {
    const opts = isObj(options) ? options : {};
    const minFormCount = clampInt(opts.minFormCount, DEFAULT_OPTIONS.minFormCount, 1, 100000);
    const contextLength = clampInt(opts.contextLength, DEFAULT_OPTIONS.contextLength, 0, 1000);
    const { title, chapters } = activeChapters(novel);
    const table = normalizeAppellationGroups(opts.extraGroups);

    // 全部称呼形 + 守卫词长词优先遮罩扫描：长词先占位，短词不重复计
    // （姑娘占位后其中的娘不再计，老板娘占位后其中的老板不再计）。
    const flat = [];
    table.forEach((g, gi) => g.forms.forEach((form, fi) => {
      flat.push({ form, groupIndex: gi, formIndex: fi });
    }));
    APPELLATION_GUARDS.forEach((form) => flat.push({ form, groupIndex: -1, formIndex: -1 }));
    flat.sort((a, b) => b.form.length - a.form.length);

    // stats[gi][fi] = { count, first: {chapterIndex, chapterTitle, offset, context} | null }
    const stats = table.map((g) => g.forms.map(() => ({ count: 0, first: null })));
    let totalMentions = 0;

    for (const ch of chapters) {
      const content = ch.content;
      if (!content) continue;
      const taken = new Array(content.length).fill(false);
      const hits = [];
      for (const item of flat) {
        let idx = content.indexOf(item.form);
        while (idx >= 0) {
          let overlap = false;
          for (let i = idx; i < idx + item.form.length; i++) {
            if (taken[i]) { overlap = true; break; }
          }
          if (!overlap) {
            for (let i = idx; i < idx + item.form.length; i++) taken[i] = true;
            if (item.groupIndex >= 0) hits.push({ item, offset: idx });
          }
          idx = content.indexOf(item.form, idx + 1);
        }
      }
      hits.sort((a, b) => a.offset - b.offset);
      for (const hit of hits) {
        const rec = stats[hit.item.groupIndex][hit.item.formIndex];
        rec.count++;
        totalMentions++;
        if (!rec.first) {
          rec.first = {
            chapterIndex: ch.chapterIndex,
            chapterTitle: ch.chapterTitle,
            offset: hit.offset,
            context: contextSnippet(content, hit.offset,
              hit.offset + hit.item.form.length, contextLength)
          };
        }
      }
    }

    const groups = [];
    let mixedMentions = 0;
    table.forEach((g, gi) => {
      const present = g.forms
        .map((form, fi) => ({ form, formIndex: fi, rec: stats[gi][fi] }))
        .filter((x) => x.rec.count >= minFormCount);
      if (present.length < 2) return; // 只出现一种称呼不报
      const forms = present
        .slice()
        .sort((a, b) => (b.rec.count - a.rec.count) || (a.formIndex - b.formIndex))
        .map((x) => ({
          form: x.form,
          count: x.rec.count,
          firstChapterIndex: x.rec.first.chapterIndex,
          firstChapterTitle: x.rec.first.chapterTitle,
          firstContext: x.rec.first.context
        }));
      const totalCount = forms.reduce((s, f) => s + f.count, 0);
      mixedMentions += totalCount;
      groups.push({ label: g.label, forms, note: g.note, totalCount });
    });
    groups.sort((a, b) => b.totalCount - a.totalCount);

    const summary = {
      chapterCount: chapters.length,
      totalWords: totalWordsOf(chapters),
      checkedGroupCount: table.length,
      groupCount: groups.length,
      totalMentions,
      mixedMentions
    };
    const hints = [];
    if (!groups.length) {
      hints.push(chapters.length
        ? "称谓体检未发现混用：每组称呼全书只出现一种（或未出现）。"
        : "暂无可检查的章节（空书或章节都在回收站）。");
    } else {
      hints.push("有 " + groups.length + " 组称谓混用（如「" + groups[0].label +
        "」），请核对是否指同一人、时代背景是否一致。");
    }
    return { title, groups, summary, hints };
  }

  /* ================= 3. 句式体检 sentenceStyleCheck ================= */

  const CONNECTOR_WORDS = Object.freeze([
    "然后", "于是", "接着", "紧接着", "随后", "突然", "忽然", "只见", "却说",
    "话说", "与此同时", "接下来", "此时", "这时", "不料", "岂料"
  ]);
  // 虚词密度阈值（次/千字）与过密说明；阈值可由 options.functionWordThresholds 覆盖。
  const FUNCTION_WORD_DEFS = Object.freeze([
    Object.freeze({ word: "的", threshold: 45,
      note: "「的」过密多为定语堆叠、长定语套娃，可拆短句或删掉可有可无的修饰。" }),
    Object.freeze({ word: "了", threshold: 30,
      note: "「了」过密容易写成流水账，可删掉不表完成义的「了」，让动作更干脆。" }),
    Object.freeze({ word: "被", threshold: 8,
      note: "「被」字句过密多为被动句式堆叠、主语缺位，读起来生硬，可改主动句式。" }),
    Object.freeze({ word: "把", threshold: 10,
      note: "「把」字句过密句式容易单调，可与普通主谓句、被字句交替使用。" })
  ]);

  // 段落切分：按换行切、去空白后非空；返回段首字数组（章内顺序）。
  // 段首字跳过开篇标点（引号 / 括号 / 省略号 / 破折号），取第一个实义字符。
  const PARAGRAPH_HEAD_SKIP = "「『“‘《〈【（(\"'…—–-·";
  function paragraphHeads(content) {
    const heads = [];
    for (const line of asText(content).split(/\r?\n+/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let i = 0;
      while (i < trimmed.length && PARAGRAPH_HEAD_SKIP.indexOf(trimmed[i]) >= 0) i++;
      if (i >= trimmed.length) continue; // 纯标点行（如分隔符）不算段落
      heads.push(trimmed[i]);
    }
    return heads;
  }

  // 长词优先遮罩计数连接词，返回每词 { count, sentenceInitialCount }。
  function countConnectors(content) {
    const stats = new Map(CONNECTOR_WORDS.map((w) => [w, { count: 0, sentenceInitialCount: 0 }]));
    const taken = new Array(content.length).fill(false);
    const ordered = CONNECTOR_WORDS.slice().sort((a, b) => b.length - a.length);
    for (const word of ordered) {
      let idx = content.indexOf(word);
      while (idx >= 0) {
        let overlap = false;
        for (let i = idx; i < idx + word.length; i++) {
          if (taken[i]) { overlap = true; break; }
        }
        if (!overlap) {
          for (let i = idx; i < idx + word.length; i++) taken[i] = true;
          const rec = stats.get(word);
          rec.count++;
          if (isSentenceInitial(content, idx)) rec.sentenceInitialCount++;
        }
        idx = content.indexOf(word, idx + 1);
      }
    }
    return stats;
  }

  function countChar(content, ch) {
    let n = 0;
    let idx = content.indexOf(ch);
    while (idx >= 0) { n++; idx = content.indexOf(ch, idx + 1); }
    return n;
  }

  function sentenceStyleCheck(novel, options) {
    const opts = isObj(options) ? options : {};
    const topN = clampInt(opts.topParagraphHeads, DEFAULT_OPTIONS.topParagraphHeads, 1, 1000);
    const sameRun = clampInt(opts.sameParagraphRun, DEFAULT_OPTIONS.sameParagraphRun, 2, 1000);
    const connectorThreshold = clampNum(opts.connectorThreshold,
      DEFAULT_OPTIONS.connectorThreshold, 0, 100000);
    const connectorWordThreshold = clampNum(opts.connectorWordThreshold,
      DEFAULT_OPTIONS.connectorWordThreshold, 0, 100000);
    const minWords = clampInt(opts.minWordsForDensity, DEFAULT_OPTIONS.minWordsForDensity, 0, 10000000);
    const headRatioThreshold = clampNum(opts.topParagraphHeadRatio,
      DEFAULT_OPTIONS.topParagraphHeadRatio, 0, 1);
    const minParagraphs = clampInt(opts.minParagraphsForHeadRatio,
      DEFAULT_OPTIONS.minParagraphsForHeadRatio, 0, 1000000);
    const maxRunReminders = clampInt(opts.maxRunReminders,
      DEFAULT_OPTIONS.maxRunReminders, 0, 1000);
    const fwThresholds = isObj(opts.functionWordThresholds) ? opts.functionWordThresholds : {};

    const { title, chapters } = activeChapters(novel);
    const totalWords = totalWordsOf(chapters);
    const density = (count) => totalWords > 0 ? round2(count / totalWords * 1000) : 0;
    const enoughSample = totalWords >= minWords && totalWords > 0;

    // 段首字分布与连续同首（连续只在同章内判定）。
    const headCounts = new Map();
    const sameStartRuns = [];
    let totalParagraphs = 0;
    for (const ch of chapters) {
      const heads = paragraphHeads(ch.content);
      totalParagraphs += heads.length;
      for (const h of heads) headCounts.set(h, (headCounts.get(h) || 0) + 1);
      let runStart = 0;
      for (let i = 1; i <= heads.length; i++) {
        if (i < heads.length && heads[i] === heads[runStart]) continue;
        const length = i - runStart;
        if (length >= sameRun) {
          sameStartRuns.push({
            char: heads[runStart],
            chapterIndex: ch.chapterIndex,
            chapterTitle: ch.chapterTitle,
            startParagraph: runStart + 1, // 章内非空段落 1 起序号
            endParagraph: i,
            length
          });
        }
        runStart = i;
      }
    }
    const top = Array.from(headCounts.entries())
      .map(([char, count]) => ({
        char,
        count,
        ratio: totalParagraphs > 0 ? round4(count / totalParagraphs) : 0,
        percent: totalParagraphs > 0 ? round2(count / totalParagraphs * 100) : 0
      }))
      .sort((a, b) => (b.count - a.count) || (a.char < b.char ? -1 : 1))
      .slice(0, topN);
    const paragraphStart = { total: totalParagraphs, top };

    // 连接词密度。
    const connectorStats = new Map(CONNECTOR_WORDS.map((w) =>
      [w, { count: 0, sentenceInitialCount: 0 }]));
    const functionCounts = new Map(FUNCTION_WORD_DEFS.map((d) => [d.word, 0]));
    for (const ch of chapters) {
      const perChapter = countConnectors(ch.content);
      for (const [word, rec] of perChapter) {
        const agg = connectorStats.get(word);
        agg.count += rec.count;
        agg.sentenceInitialCount += rec.sentenceInitialCount;
      }
      for (const def of FUNCTION_WORD_DEFS) {
        functionCounts.set(def.word,
          functionCounts.get(def.word) + countChar(ch.content, def.word));
      }
    }
    const connectorTotal = Array.from(connectorStats.values())
      .reduce((s, r) => s + r.count, 0);
    const connectorInitialTotal = Array.from(connectorStats.values())
      .reduce((s, r) => s + r.sentenceInitialCount, 0);
    const connectorDensity = density(connectorTotal);
    const connectorItems = CONNECTOR_WORDS.map((word) => {
      const rec = connectorStats.get(word);
      const d = density(rec.count);
      return {
        word,
        count: rec.count,
        sentenceInitialCount: rec.sentenceInitialCount,
        densityPer1000: d,
        overThreshold: enoughSample && d > connectorWordThreshold
      };
    }).sort((a, b) => (b.count - a.count) ||
      (CONNECTOR_WORDS.indexOf(a.word) - CONNECTOR_WORDS.indexOf(b.word)));
    const connectors = {
      totalCount: connectorTotal,
      sentenceInitialCount: connectorInitialTotal,
      densityPer1000: connectorDensity,
      threshold: connectorThreshold,
      overThreshold: enoughSample && connectorDensity > connectorThreshold,
      items: connectorItems
    };

    const functionWords = FUNCTION_WORD_DEFS.map((def) => {
      const count = functionCounts.get(def.word);
      const d = density(count);
      const threshold = clampNum(fwThresholds[def.word], def.threshold, 0, 100000);
      return {
        word: def.word,
        count,
        densityPer1000: d,
        threshold,
        overThreshold: enoughSample && d > threshold,
        note: def.note
      };
    });

    // 提醒文案。
    const reminders = [];
    if (!chapters.length) {
      reminders.push("暂无可检查的章节（空书或章节都在回收站）。");
    } else {
      sameStartRuns.slice(0, maxRunReminders).forEach((run) => {
        reminders.push("「" + run.chapterTitle + "」第 " + run.startParagraph + "–" +
          run.endParagraph + " 段连续 " + run.length + " 段都以「" + run.char +
          "」开头，段首容易显得单调，可换主语、时间词或景物起笔。");
      });
      if (sameStartRuns.length > maxRunReminders) {
        reminders.push("另有 " + (sameStartRuns.length - maxRunReminders) +
          " 处连续同段首（共 " + sameStartRuns.length + " 处），可逐章排查。");
      }
      if (top.length && totalParagraphs >= minParagraphs &&
          top[0].ratio > headRatioThreshold) {
        reminders.push("段首字「" + top[0].char + "」占全部段落的 " + top[0].percent +
          "%（" + top[0].count + "/" + totalParagraphs + " 段），起笔过于集中，" +
          "可多换段首主语或句式。");
      }
      if (!enoughSample && totalWords > 0) {
        reminders.push("全书仅 " + totalWords + " 字（少于 " + minWords +
          " 字），密度类指标样本太小，本次不做超阈值提醒，仅供参考。");
      }
      if (connectors.overThreshold) {
        reminders.push("句首连接词总密度 " + connectorDensity + " 次/千字（共 " +
          connectorTotal + " 次，超过阈值 " + connectorThreshold +
          " 次/千字），叙述容易显得流水账，可删掉可有可无的「然后 / 接着」，" +
          "靠动作与时间顺序自然衔接。");
      }
      for (const item of connectorItems) {
        if (!item.overThreshold) continue;
        reminders.push("连接词「" + item.word + "」出现 " + item.count + " 次，密度 " +
          item.densityPer1000 + " 次/千字（超过单词阈值 " + connectorWordThreshold +
          " 次/千字），用得偏密，可换说法或直接删去。");
      }
      for (const fw of functionWords) {
        if (!fw.overThreshold) continue;
        reminders.push("虚词「" + fw.word + "」密度 " + fw.densityPer1000 +
          " 次/千字（共 " + fw.count + " 次，超过阈值 " + fw.threshold +
          " 次/千字）。" + fw.note);
      }
    }

    return {
      title,
      paragraphStart,
      sameStartRuns,
      connectors,
      functionWords,
      reminders,
      summary: {
        chapterCount: chapters.length,
        totalWords,
        totalParagraphs,
        connectorCount: connectorTotal,
        connectorDensityPer1000: connectorDensity,
        sameStartRunCount: sameStartRuns.length,
        reminderCount: reminders.length
      }
    };
  }

  /* ================= 4. 纯文本报告 stylecheckText ================= */

  const KIND_ALIASES = {
    consistency: "consistency", "写法一致": "consistency", "一致性": "consistency",
    appellation: "appellation", "称谓": "appellation", "称谓体检": "appellation",
    sentence: "sentence", "句式": "sentence", "句式体检": "sentence",
    style: "sentence"
  };
  const KIND_TITLES = {
    consistency: "写法一致检查",
    appellation: "称谓体检",
    sentence: "句式体检"
  };

  function inferKind(result) {
    if (!isObj(result)) return null;
    if (result.paragraphStart || result.connectors || result.functionWords) return "sentence";
    if (Array.isArray(result.groups)) {
      const g = result.groups[0];
      if (!g) return null; // 空 groups 无法判别，靠 kind 参数
      if (g.kind) return "consistency";
      if (g.forms || g.note != null) return "appellation";
    }
    return null;
  }

  function chapterRef(chapterIndex, chapterTitle) {
    const n = Number(chapterIndex);
    const label = oneLine(chapterTitle);
    return "第" + (Number.isFinite(n) ? n + 1 : "?") + "章" +
      (label ? "《" + label + "》" : "");
  }
  function chaptersText(chapters) {
    if (!Array.isArray(chapters) || !chapters.length) return "";
    return "（" + chapters.map((c) =>
      chapterRef(c.chapterIndex, c.chapterTitle) + " " + (Number(c.count) || 0) + " 次"
    ).join("、") + "）";
  }

  function consistencyLines(result) {
    const groups = Array.isArray(result.groups) ? result.groups.filter(isObj) : [];
    const lines = [];
    if (!groups.length) {
      lines.push("未发现写法混用：英文专名大小写、数字写法与全角字符均无混用。");
      return lines;
    }
    lines.push("共 " + groups.length + " 组写法问题：");
    for (const g of groups) {
      lines.push("");
      lines.push("\u3010" + (oneLine(g.kindLabel) || "写法问题") + "\u3011" +
        (g.kind === "number-style" ? "单位「" + oneLine(g.key) + "」"
          : g.kind === "fullwidth" ? "共 " + (Number(g.totalCount) || 0) + " 处"
          : "「" + oneLine(g.key) + "」"));
      for (const v of (Array.isArray(g.variants) ? g.variants.filter(isObj) : [])) {
        const examples = Array.isArray(v.examples) && v.examples.length
          ? "（如 " + v.examples.map(oneLine).join("、") + "）" : "";
        const half = v.halfwidth && v.halfwidth !== v.form
          ? " → " + oneLine(v.halfwidth) : "";
        lines.push("- " + oneLine(v.form) + half + examples + "：" +
          (Number(v.count) || 0) + " 次" + chaptersText(v.chapters));
      }
      if (g.kind === "fullwidth" && Array.isArray(g.occurrences)) {
        for (const occ of g.occurrences.filter(isObj)) {
          lines.push("  · " + chapterRef(occ.chapterIndex, occ.chapterTitle) +
            "「" + oneLine(occ.form) + "」→「" + oneLine(occ.halfwidth) + "」" +
            (oneLine(occ.context) ? "｜" + oneLine(occ.context) : ""));
        }
        if (Number(g.totalCount) > g.occurrences.length) {
          lines.push("  · ……其余 " + (Number(g.totalCount) - g.occurrences.length) +
            " 处未逐条列出");
        }
      }
      if (oneLine(g.suggestion)) lines.push("  " + oneLine(g.suggestion) + "。");
    }
    return lines;
  }

  function appellationLines(result) {
    const groups = Array.isArray(result.groups) ? result.groups.filter(isObj) : [];
    const lines = [];
    if (!groups.length) {
      lines.push("未发现称谓混用：每组称呼全书只出现一种（或未出现）。");
      return lines;
    }
    lines.push("共 " + groups.length + " 组称谓混用：");
    for (const g of groups) {
      lines.push("");
      lines.push("\u3010" + (oneLine(g.label) || "称谓") + "\u3011共 " +
        (Number(g.totalCount) || 0) + " 次");
      for (const f of (Array.isArray(g.forms) ? g.forms.filter(isObj) : [])) {
        lines.push("- " + oneLine(f.form) + "：" + (Number(f.count) || 0) + " 次，首现于" +
          chapterRef(f.firstChapterIndex, f.firstChapterTitle) +
          (oneLine(f.firstContext) ? "｜" + oneLine(f.firstContext) : ""));
      }
      if (oneLine(g.note)) lines.push("  说明：" + oneLine(g.note));
    }
    return lines;
  }

  function sentenceLines(result) {
    const lines = [];
    const ps = isObj(result.paragraphStart) ? result.paragraphStart : {};
    const top = Array.isArray(ps.top) ? ps.top.filter(isObj) : [];
    lines.push("总段数 " + (Number(ps.total) || 0) + " 段。");
    if (top.length) {
      lines.push("段首字分布（前 " + top.length + "）：" + top.map((t) =>
        "「" + oneLine(t.char) + "」" + (Number(t.count) || 0) + " 段（" +
        (Number(t.percent) || 0) + "%）").join("、") + "。");
    }
    const runs = Array.isArray(result.sameStartRuns)
      ? result.sameStartRuns.filter(isObj) : [];
    if (runs.length) {
      lines.push("连续同段首 " + runs.length + " 处：");
      for (const run of runs) {
        lines.push("- " + chapterRef(run.chapterIndex, run.chapterTitle) + "第 " +
          run.startParagraph + "–" + run.endParagraph + " 段连续 " + run.length +
          " 段以「" + oneLine(run.char) + "」开头");
      }
    } else {
      lines.push("未发现连续同段首。");
    }
    const conn = isObj(result.connectors) ? result.connectors : {};
    lines.push("句首连接词共 " + (Number(conn.totalCount) || 0) + " 次（严格句首 " +
      (Number(conn.sentenceInitialCount) || 0) + " 次），密度 " +
      (Number(conn.densityPer1000) || 0) + " 次/千字" +
      (conn.overThreshold ? "（超过阈值 " + conn.threshold + " 次/千字）" : "") + "。");
    const items = (Array.isArray(conn.items) ? conn.items.filter(isObj) : [])
      .filter((i) => Number(i.count) > 0);
    if (items.length) {
      lines.push("连接词明细：" + items.map((i) =>
        "「" + oneLine(i.word) + "」" + i.count + " 次（" + i.densityPer1000 +
        " 次/千字）").join("、") + "。");
    }
    const fws = Array.isArray(result.functionWords)
      ? result.functionWords.filter(isObj) : [];
    if (fws.length) {
      lines.push("虚词密度：" + fws.map((f) =>
        "「" + oneLine(f.word) + "」" + f.count + " 次（" + f.densityPer1000 +
        " 次/千字" + (f.overThreshold ? "，超阈值" : "") + "）").join("、") + "。");
    }
    const reminders = Array.isArray(result.reminders)
      ? result.reminders.map(oneLine).filter(Boolean) : [];
    if (reminders.length) {
      lines.push("");
      lines.push("提醒：");
      for (const r of reminders) lines.push("- " + r);
    } else {
      lines.push("句式体检未发现明显问题。");
    }
    return lines;
  }

  const LINE_BUILDERS = {
    consistency: consistencyLines,
    appellation: appellationLines,
    sentence: sentenceLines
  };

  function stylecheckText(result, kind, novelTitle) {
    const title = oneLine(isObj(novelTitle) ? novelTitle.title : novelTitle) ||
      (isObj(result) ? oneLine(result.title) ||
        oneLine(isObj(result.consistency) ? result.consistency.title : "") ||
        oneLine(isObj(result.appellation) ? result.appellation.title : "") ||
        oneLine(isObj(result.sentence) ? result.sentence.title : "") : "");
    const head = (label) => (title ? "《" + title + "》" : "") + label;

    // 汇总对象 { consistency, appellation, sentence }：合并导出三项。
    if (isObj(result) && (isObj(result.consistency) || isObj(result.appellation) ||
        isObj(result.sentence)) && !Array.isArray(result.groups) &&
        !result.paragraphStart) {
      const sections = [];
      for (const k of ["consistency", "appellation", "sentence"]) {
        if (!isObj(result[k])) continue;
        sections.push([head(KIND_TITLES[k]), ""]
          .concat(LINE_BUILDERS[k](result[k])).join("\n"));
      }
      if (sections.length) return sections.join("\n\n") + "\n";
    }

    const resolved = KIND_ALIASES[oneLine(kind)] || inferKind(result);
    if (!resolved || !isObj(result)) {
      return head("写法体检报告") + "\n\n（暂无体检结果）\n";
    }
    return [head(KIND_TITLES[resolved]), ""]
      .concat(LINE_BUILDERS[resolved](result)).join("\n")
      .replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  }

  return {
    consistencyCheck,
    appellationCheck,
    sentenceStyleCheck,
    stylecheckText,
    // 附带导出（副本，改动不影响模块内部表）。
    APPELLATION_GROUPS: APPELLATION_GROUPS.map((g) => ({
      label: g.label, forms: g.forms.slice(), note: g.note
    })),
    CONNECTOR_WORDS: CONNECTOR_WORDS.slice(),
    FUNCTION_WORD_DEFS: FUNCTION_WORD_DEFS.map((d) => Object.assign({}, d)),
    SENTENCE_START_WORDS: SENTENCE_START_WORDS.slice(),
    DEFAULT_OPTIONS
  };
});
