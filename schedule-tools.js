"use strict";
/*
 * 墨间 · 存稿 / 连载计划与对话收集纯函数模块（schedule-tools）
 * 浏览器中挂到 window.MojianScheduleTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参、不修改入参，
 * 非法入参一律容忍（回退默认值或空结果），不抛错。
 *
 * 数据形态（沿用 app 约定）：
 *   chapter    = { title, content, status, trashed? }
 *                content 也可叫 body / text；trashed（或 deleted）为真视为已删；
 *                status === 'done' 为完成章，其余视为草稿。
 *   characters = ['林晚', ...] 或 [{ name: '林晚', aliases?: ['晚晚'] }, ...]
 *   publishLog = { '2026-12-11': 当天发布章数或字数 }（> 0 视为当天发布过）
 *
 * 日期口径：全部按本地时区用年月日构造 Date（new Date(y, m - 1, d)），
 * 不走 UTC，避免时区偏移差一天。日期入参接受 'YYYY-MM-DD'、带日期前缀的
 * ISO 字符串或 Date；非法时回退「今天」（本地）。
 * 字数口径与 core.js wordCount 一致：去掉全部空白后的字符数。
 *
 * API：
 *   stockpilePlan(chapters, options?)   存稿能撑多久 + 未来逐日发布安排
 *   publishStreak(publishLog, today?)   连续发布 / 本月 / 近 30 天发布率
 *   catchUpPlan(options?)               补存稿到目标每天要写多少
 *   extractDialogues(chapters, characters?, options?)  提取对话并归属说话人
 *   dialogueStats(chapters, characters?)               每位人物台词统计
 *   buildHookPrompt({ chapterTitle, chapterEnding, genre })  章末钩子 AI 提示词
 *   buildDeAiPrompt({ text, styleNote })                     去 AI 腔改写提示词
 *   （hookPrompt / deAiPrompt 为上面两个的别名；countWords / UNATTRIBUTED 辅助导出）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianScheduleTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 通用小工具 ================= */

  function asText(v) { return v == null ? "" : String(v); }
  function toNum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function toCount(v) { return Math.max(0, Math.floor(toNum(v))); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function optsOf(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }

  // 与 core.js wordCount 同口径：去掉全部空白后的字符数。
  function countWords(text) { return asText(text).replace(/\s/g, "").length; }

  function isDeleted(chapter) {
    return !!(chapter && typeof chapter === "object" && (chapter.trashed || chapter.deleted));
  }
  function chapterContent(chapter) {
    if (typeof chapter === "string") return chapter;
    const ch = chapter && typeof chapter === "object" ? chapter : {};
    const content = ch.content != null ? ch.content : (ch.body != null ? ch.body : ch.text);
    return asText(content);
  }
  function chapterTitle(chapter) {
    const t = chapter && typeof chapter === "object" ? asText(chapter.title).trim() : "";
    return t || "未命名章节";
  }
  // 未删章节列表（保留原下标，方便 samples / 出场章节回指原数组）。
  function liveChapters(chapters) {
    if (!Array.isArray(chapters)) return [];
    const out = [];
    chapters.forEach((chapter, index) => {
      if (chapter == null || isDeleted(chapter)) return;
      out.push({ chapter, index, title: chapterTitle(chapter), content: chapterContent(chapter) });
    });
    return out;
  }

  /* ================= 本地日期工具 =================
   * 一律用年月日构造本地 Date 做日历运算；日期差用本地午夜毫秒差四舍五入，
   * 夏令时切换日（23 / 25 小时）也不会差一天。
   */

  const DAY_MS = 24 * 60 * 60 * 1000;
  const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function pad2(n) { return String(n).padStart(2, "0"); }
  function formatKey(p) { return String(p.year).padStart(4, "0") + "-" + pad2(p.month) + "-" + pad2(p.day); }
  function partsOf(date) {
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  }
  function localDate(p) { return new Date(p.year, p.month - 1, p.day); }
  function todayParts() { return partsOf(new Date()); }

  // 'YYYY-MM-DD' / ISO 字符串 / Date -> { year, month, day }；非法返回 null（严格校验真实日期）。
  function parseDateInput(v) {
    if (v instanceof Date) {
      return Number.isFinite(v.getTime()) ? partsOf(v) : null;
    }
    if (typeof v !== "string") return null;
    const m = v.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[T\s])/);
    if (!m) return null;
    const p = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    const d = localDate(p);
    if (d.getFullYear() !== p.year || d.getMonth() !== p.month - 1 || d.getDate() !== p.day) return null;
    return p;
  }
  function addDays(p, n) {
    return partsOf(new Date(p.year, p.month - 1, p.day + n));
  }
  function weekdayOf(p) { return localDate(p).getDay(); } // 0=周日 … 6=周六
  function diffDays(a, b) { // a - b（天）
    return Math.round((localDate(a).getTime() - localDate(b).getTime()) / DAY_MS);
  }

  /* ================================================================
   * 1. stockpilePlan —— 存稿计划
   * ================================================================
   * stockpilePlan(chapters, options?)
   *   options: {
   *     dailyPublishCount = 1,          // 每个发布日发几章（非法 / <1 回退 1）
   *     startDate = 今天,               // 从哪天开始排（'YYYY-MM-DD' / Date）
   *     publishWeekdays = [0..6],       // 发布星期（0=周日）；空 / 全非法回退每天发
   *     wordsPerChapter,                // 可选：无正文存稿章的估算字数 / 每日发布字数估算
   *     scheduleDays = 14,              // 未来逐日安排天数（别名 days / horizonDays / futureDays）
   *   }
   * 只算未删且 status === 'done' 的章节为存稿（按原顺序发布）。
   * 返回 {
   *   startDate, dailyPublishCount, publishWeekdays,
   *   stockpileCount, stockpileWords, avgWordsPerChapter,
   *   publishDaysCovered,     // 存稿能撑的发布日数（最后一日不满也算 1 天）
   *   lastPublishDate,        // 存稿发完那天（0 章为 null）
   *   breakDate,              // 预计断更日期 = 发完次日；0 章时为首个发布日（即已断更）
   *   firstMissedPublishDate, // 首个无章可发的发布日（与 breakDate 的区别见下）
   *   statusLevel: 'ample'|'tight'|'danger'|'out',
   *   statusLabel: '充足'|'偏紧'|'危险'|'已断更', status: { level, label, message },
   *   schedule: [{ date, weekday, weekdayLabel, isPublishDay,
   *                chapters: [{ title, index }], titles, count,
   *                remainingStockpile, remainingAfter }]  // 剩余为当日发完之后
   * }
   * 状态按「能撑的发布日数」分档：>=7 充足、3-6 偏紧、1-2 危险、0 章已断更。
   * breakDate 按字面取发完次日；若发布日不是每天（如只周一发），真正断更的
   * 是下一个发布日，故另给 firstMissedPublishDate 供界面按需选用。
   */
  function normalizeWeekdays(v) {
    if (!Array.isArray(v)) return [0, 1, 2, 3, 4, 5, 6];
    const set = new Set();
    for (const item of v) {
      if (item == null || item === "") continue;
      const n = Math.trunc(toNum(item));
      if (Number.isFinite(Number(item)) && n >= 0 && n <= 6) set.add(n);
    }
    return set.size ? [...set].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
  }

  function stockpilePlan(chapters, options) {
    const opts = optsOf(options);
    const dailyPublishCount = Math.max(1, Math.floor(toNum(opts.dailyPublishCount)) || 1);
    const start = parseDateInput(opts.startDate) || todayParts();
    const publishWeekdays = normalizeWeekdays(opts.publishWeekdays);
    const publishSet = new Set(publishWeekdays);
    const wordsPerChapter = toCount(opts.wordsPerChapter);
    const horizonRaw = opts.scheduleDays != null ? opts.scheduleDays
      : opts.days != null ? opts.days
      : opts.horizonDays != null ? opts.horizonDays : opts.futureDays;
    const scheduleDays = horizonRaw == null
      ? 14
      : Math.min(366, Math.max(0, Math.floor(toNum(horizonRaw))));

    const stockpile = liveChapters(chapters)
      .filter(entry => entry.chapter && typeof entry.chapter === "object" && entry.chapter.status === "done")
      .map(entry => {
        let words = countWords(entry.content);
        if (!words) {
          // 无正文时依次用章节自带字数字段、options.wordsPerChapter 估算。
          words = toCount(entry.chapter.words) || wordsPerChapter;
        }
        return { title: entry.title, index: entry.index, words };
      });

    const stockpileCount = stockpile.length;
    const stockpileWords = stockpile.reduce((sum, c) => sum + c.words, 0);
    const publishDaysCovered = stockpileCount === 0
      ? 0
      : Math.ceil(stockpileCount / dailyPublishCount);

    // 发完日 / 首个断更发布日：从 start 起逐日找发布日（发布星期非空，必然终止）。
    let lastPublishDate = null;
    let firstMissedPublishDate = null;
    {
      let cursor = start;
      let publishDaysSeen = 0;
      // 上限：需要的发布日数 * 7 再加一周，足够跨过任意星期组合。
      const guard = (publishDaysCovered + 1) * 7 + 7;
      for (let i = 0; i < guard; i++) {
        if (publishSet.has(weekdayOf(cursor))) {
          publishDaysSeen++;
          if (publishDaysSeen === publishDaysCovered) lastPublishDate = formatKey(cursor);
          if (publishDaysSeen === publishDaysCovered + 1) {
            firstMissedPublishDate = formatKey(cursor);
            break;
          }
        }
        cursor = addDays(cursor, 1);
      }
    }
    const breakDate = stockpileCount === 0
      ? firstMissedPublishDate
      : formatKey(addDays(parseDateInput(lastPublishDate), 1));

    // 未来 scheduleDays 天逐日安排（自然日，含不发布的日子）。
    const schedule = [];
    let pointer = 0;
    for (let i = 0; i < scheduleDays; i++) {
      const date = addDays(start, i);
      const weekday = weekdayOf(date);
      const isPublishDay = publishSet.has(weekday);
      const todays = [];
      if (isPublishDay) {
        while (todays.length < dailyPublishCount && pointer < stockpile.length) {
          const c = stockpile[pointer++];
          todays.push({ title: c.title, index: c.index });
        }
      }
      const remaining = stockpileCount - pointer;
      schedule.push({
        date: formatKey(date),
        weekday,
        weekdayLabel: WEEKDAY_LABELS[weekday],
        isPublishDay,
        chapters: todays,
        titles: todays.map(c => c.title),
        count: todays.length,
        remainingStockpile: remaining,
        remainingAfter: remaining,
      });
    }

    let statusLevel, statusLabel, message;
    if (stockpileCount === 0) {
      statusLevel = "out"; statusLabel = "已断更";
      message = "没有存稿，下一个发布日（" + breakDate + "）就会断更，尽快写一章补上。";
    } else if (publishDaysCovered >= 7) {
      statusLevel = "ample"; statusLabel = "充足";
      message = "存稿 " + stockpileCount + " 章能撑 " + publishDaysCovered + " 个发布日，预计 " + breakDate + " 前不用担心断更。";
    } else if (publishDaysCovered >= 3) {
      statusLevel = "tight"; statusLabel = "偏紧";
      message = "存稿 " + stockpileCount + " 章只能撑 " + publishDaysCovered + " 个发布日，预计 " + breakDate + " 断更，建议近期多写几章。";
    } else {
      statusLevel = "danger"; statusLabel = "危险";
      message = "存稿 " + stockpileCount + " 章只能撑 " + publishDaysCovered + " 个发布日，预计 " + breakDate + " 断更，急需补稿。";
    }

    return {
      startDate: formatKey(start),
      dailyPublishCount,
      publishWeekdays,
      wordsPerChapter: wordsPerChapter || null,
      estimatedDailyPublishWords: dailyPublishCount *
        (wordsPerChapter || (stockpileCount ? Math.round(stockpileWords / stockpileCount) : 0)),
      stockpileCount,
      stockpileWords,
      avgWordsPerChapter: stockpileCount ? Math.round(stockpileWords / stockpileCount) : 0,
      publishDaysCovered,
      lastPublishDate,
      breakDate,
      expectedBreakDate: breakDate,
      firstMissedPublishDate,
      statusLevel,
      statusLabel,
      status: { level: statusLevel, label: statusLabel, message },
      message,
      schedule,
    };
  }

  /* ================================================================
   * 2. publishStreak —— 发布连续性
   * ================================================================
   * publishStreak(publishLog, today?)
   *   publishLog: { 'YYYY-MM-DD': 章数或字数 }，值 > 0 视为当天发布过；
   *   today 缺省为本地今天。未来日期与非法键忽略。
   * 返回 {
   *   today, publishedToday,
   *   streak,               // 连续发布天数：今天或昨天有记录才算在连，否则 0
   *   monthPublishDays,     // 本月（截至今天）发布天数
   *   last30PublishDays, publishRate30, publishRate30Percent,  // 近 30 天（含今天）
   *   lastPublishDate,      // 最近一次发布（从未发布为 null）
   *   daysSinceLastPublish, // 距最近发布天数（今天发为 0；从未发布为 null）
   *   breakDays,            // 同 daysSinceLastPublish（断更天数口径见下）
   *   totalPublishDays,
   * }
   * 注：publish-tools 的 breakDays 是「已完整错过的天数」（昨天发为 0）；
   * 本函数按需求取「距最近发布」，昨天发为 1，界面文案需注意区分。
   */
  function publishStreak(publishLog, today) {
    const todayP = parseDateInput(today) || todayParts();
    const todayKey = formatKey(todayP);
    const published = new Set();
    if (publishLog && typeof publishLog === "object") {
      for (const key of Object.keys(publishLog)) {
        const p = parseDateInput(key);
        if (!p) continue;
        const normalized = formatKey(p);
        if (normalized > todayKey) continue; // YYYY-MM-DD 可直接字符串比较
        if (toNum(publishLog[key]) > 0) published.add(normalized);
      }
    }

    const publishedToday = published.has(todayKey);
    let streak = 0;
    let cursor = publishedToday ? todayP : addDays(todayP, -1);
    while (published.has(formatKey(cursor))) {
      streak++;
      cursor = addDays(cursor, -1);
    }

    let monthPublishDays = 0;
    let lastPublishDate = null;
    for (const key of published) {
      const p = parseDateInput(key);
      if (p.year === todayP.year && p.month === todayP.month) monthPublishDays++;
      if (lastPublishDate === null || key > lastPublishDate) lastPublishDate = key;
    }

    let last30PublishDays = 0;
    for (let i = 0; i < 30; i++) {
      if (published.has(formatKey(addDays(todayP, -i)))) last30PublishDays++;
    }

    const daysSinceLastPublish = lastPublishDate === null
      ? null
      : diffDays(todayP, parseDateInput(lastPublishDate));

    return {
      today: todayKey,
      publishedToday,
      streak,
      monthPublishDays,
      last30PublishDays,
      publishRate30: Math.round((last30PublishDays / 30) * 10000) / 10000,
      publishRate30Percent: round1((last30PublishDays / 30) * 100),
      lastPublishDate,
      daysSinceLastPublish,
      breakDays: daysSinceLastPublish,
      totalPublishDays: published.size,
    };
  }

  /* ================================================================
   * 3. catchUpPlan —— 补存稿计划
   * ================================================================
   * catchUpPlan(options?)
   *   options: { stockpileChapters = 0, targetStockpile（缺省 = 当前存稿，即只维持）,
   *              dailyPublishCount = 1, days = 7, avgChapterWords = 2000 }
   * 账目：期间发布消耗 dailyPublishCount * days 章，要在期末达到目标存稿，
   * 需写 = 发布消耗 + (目标 - 当前)，下限 0（存稿远超目标时可暂时停笔，
   * 期末仍达标）。每天章数向上取整到 0.5 章。
   * 返回 { stockpileChapters, targetStockpile, dailyPublishCount, days,
   *        avgChapterWords, deficitChapters, surplusChapters, publishConsumption,
   *        totalChaptersToWrite, exactChaptersPerDay, chaptersPerDay, wordsPerDay,
   *        projectedStockpile, tight, feasible, level: 'ok'|'tight', message,
   *        suggestedDays }  // tight 时为按每天 3 章算的建议天数，否则 null
   * 每天需写 > 3 章标记吃紧（tight = true、feasible = false）。
   */
  function catchUpPlan(options) {
    const opts = optsOf(options);
    const stockpileChapters = toCount(opts.stockpileChapters);
    const targetStockpile = opts.targetStockpile == null
      ? stockpileChapters
      : toCount(opts.targetStockpile);
    const dailyPublishCount = Math.max(1, Math.floor(toNum(opts.dailyPublishCount)) || 1);
    const days = Math.max(1, Math.floor(toNum(opts.days)) || 7);
    const avgChapterWords = toCount(opts.avgChapterWords) || 2000;

    const deficitChapters = Math.max(0, targetStockpile - stockpileChapters);
    const surplusChapters = Math.max(0, stockpileChapters - targetStockpile);
    const publishConsumption = dailyPublishCount * days;
    const totalChaptersToWrite = Math.max(0, publishConsumption + targetStockpile - stockpileChapters);
    const exactChaptersPerDay = totalChaptersToWrite / days;
    // 向上取整到 0.5 章（减 epsilon 防 2.5000000004 一类浮点误差多进半章）。
    const chaptersPerDay = Math.ceil(exactChaptersPerDay * 2 - 1e-9) / 2 || 0; // || 0 消除 -0
    const wordsPerDay = Math.ceil(chaptersPerDay * avgChapterWords);
    const projectedStockpile = stockpileChapters + chaptersPerDay * days - publishConsumption;
    const tight = chaptersPerDay > 3;
    const suggestedDays = tight ? Math.ceil(totalChaptersToWrite / 3) : null;

    let message;
    if (totalChaptersToWrite === 0) {
      message = "存稿 " + stockpileChapters + " 章已高于目标 " + targetStockpile + " 章，未来 " + days + " 天不写也能达标。";
    } else if (tight) {
      message = "每天需写 " + chaptersPerDay + " 章（约 " + wordsPerDay + " 字），超过 3 章很吃紧；" +
        "建议把补稿期拉长到约 " + suggestedDays + " 天，或下调目标存稿。";
    } else if (deficitChapters === 0) {
      message = "存稿已达标，每天写 " + chaptersPerDay + " 章（约 " + wordsPerDay + " 字）即可维持。";
    } else {
      message = "每天写 " + chaptersPerDay + " 章（约 " + wordsPerDay + " 字），" + days +
        " 天后存稿可从 " + stockpileChapters + " 章补到约 " + projectedStockpile + " 章。";
    }

    return {
      stockpileChapters,
      targetStockpile,
      dailyPublishCount,
      days,
      avgChapterWords,
      deficitChapters,
      surplusChapters,
      publishConsumption,
      totalChaptersToWrite,
      exactChaptersPerDay: Math.round(exactChaptersPerDay * 100) / 100,
      chaptersPerDay,
      wordsPerDay,
      projectedStockpile,
      tight,
      feasible: !tight,
      level: tight ? "tight" : "ok",
      message,
      suggestedDays,
    };
  }

  /* ================================================================
   * 4. extractDialogues —— 对话提取与归属
   * ================================================================
   * extractDialogues(chapters, characters?, options?)
   *   options: { sampleLimit = 20 }  每人 samples 上限（取最近的，仍按时间顺序）
   * 识别引号对：「」『』“”‘’ 与英文双引号 ""。用引号栈扫描，嵌套引号
   * （如 “他说『走』。”）整段算一句台词，不切碎；未闭合的引号丢弃，
   * 空台词跳过，无引号段落不算对话。英文单引号不识别（避免 don't 误报）。
   * 归属启发式：台词前后 30 字内出现「人物名（或别名）+ 言说动词」
   * （说/道/问/答/喊/笑/叹/叫/吼/嚷/骂/哭/念 等，动词须在名字后 16 字内）
   * 则归属该人物，多个候选取离台词最近者（后置归属带小惩罚，避免把
   * 「”张三笑道」一类反应误判为说话人）；否则归「未归属」。
   * 上下文里其它台词的文字会被遮罩，避免引号内提到的人名干扰归属。
   * 返回 {
   *   groups: [{ name, count, totalChars, avgLength,
   *              samples: [{ chapterTitle, chapterIndex, text }] }],
   *              // 按台词数降序，「未归属」恒在最后；无台词的人物不出现
   *   dialogues: [{ name, chapterTitle, chapterIndex, text, chars }],  // 全部台词（时间序）
   *   totalDialogues, totalDialogueChars, totalContentChars,
   *   dialogueRatio, dialoguePercent,   // 对话字数 / 正文字数（均去空白）
   *   unattributedCount,
   * }
   * chapterIndex 为原 chapters 数组下标（含已删章节占位）。
   */
  const UNATTRIBUTED = "未归属";
  const OPEN_TO_CLOSE = { "「": "」", "『": "』", "“": "”", "‘": "’", "\"": "\"" };
  const SPEECH_VERB_CHARS = "说问道答喊叫吼嚷笑叹骂哭念吟嘟嘀";
  // 含言说动词字但不是言说的常见词，命中时跳过该处动词。
  const NON_SPEECH_WORDS = ["知道", "道路", "小说", "问题", "答案", "笑话", "叫声", "哭声", "念头"];

  function normalizeCharacters(characters) {
    const people = [];
    const seen = new Set();
    if (!Array.isArray(characters)) return people;
    for (const item of characters) {
      let name = "";
      let aliases = [];
      if (typeof item === "string") {
        name = item.trim();
      } else if (item && typeof item === "object") {
        name = asText(item.name).trim();
        const raw = item.aliases != null ? item.aliases : item.alias;
        aliases = (Array.isArray(raw) ? raw : [raw])
          .map(a => asText(a).trim())
          .filter(Boolean);
      }
      if (!name || seen.has(name)) continue;
      seen.add(name);
      people.push({ name, aliases, order: people.length });
    }
    // 别名与他人本名冲突时以本名为准；重复别名只保留先出现者。
    const claimed = new Set(people.map(p => p.name));
    for (const person of people) {
      person.aliases = person.aliases.filter(alias => {
        if (claimed.has(alias)) return false;
        claimed.add(alias);
        return true;
      });
      person.names = [person.name].concat(person.aliases);
    }
    return people;
  }

  // 扫描一章正文，返回台词片段 [{ start, end, text }]（start/end 含引号）。
  function scanDialogues(content) {
    const spans = [];
    const stack = []; // 期望的闭引号
    let start = -1;
    for (let i = 0; i < content.length; i++) {
      const ch = content[i];
      if (!stack.length) {
        if (OPEN_TO_CLOSE[ch]) {
          start = i;
          stack.push(OPEN_TO_CLOSE[ch]);
        }
        continue; // 游离的闭引号忽略
      }
      if (ch === stack[stack.length - 1]) {
        stack.pop();
        if (!stack.length) {
          const text = content.slice(start + 1, i).trim();
          if (countWords(text) > 0) spans.push({ start, end: i + 1, text });
          start = -1;
        }
      } else if (OPEN_TO_CLOSE[ch]) {
        stack.push(OPEN_TO_CLOSE[ch]); // 嵌套引号，整段仍是一句
      }
      // 与栈顶不匹配的闭引号视为台词内容，不切碎。
    }
    return spans; // 未闭合的尾巴直接丢弃
  }

  // 上下文窗口，并把其中其它台词（含引号）的文字遮罩成空格。
  function contextWindow(content, spans, from, to) {
    const chars = content.slice(from, to).split("");
    for (const span of spans) {
      const s = Math.max(span.start, from);
      const e = Math.min(span.end, to);
      for (let i = s; i < e; i++) chars[i - from] = " ";
    }
    return chars.join("");
  }

  // segment 中 nameEnd 之后 16 字内是否有言说动词。
  function hasSpeechVerbAfter(segment, nameEnd) {
    const window = segment.slice(nameEnd, nameEnd + 16);
    for (let i = 0; i < window.length; i++) {
      if (SPEECH_VERB_CHARS.indexOf(window[i]) < 0) continue;
      const at = nameEnd + i;
      const around = segment.slice(Math.max(0, at - 1), at + 2);
      if (NON_SPEECH_WORDS.some(w => around.indexOf(w) >= 0)) continue;
      return true;
    }
    return false;
  }

  function attributeSpeaker(content, spans, span, people) {
    if (!people.length) return UNATTRIBUTED;
    const beforeFrom = Math.max(0, span.start - 30);
    const before = contextWindow(content, spans, beforeFrom, span.start);
    const after = contextWindow(content, spans, span.end, Math.min(content.length, span.end + 30));

    let best = null; // { name, score, nameLength }
    const consider = (person, nameLength, score) => {
      if (!best || score < best.score ||
          (score === best.score && nameLength > best.nameLength)) {
        best = { name: person.name, score, nameLength };
      }
    };
    for (const person of people) {
      for (const name of person.names) {
        // 前置：「林晚说道：」——名字到台词的距离越小越可信。
        let idx = before.indexOf(name);
        while (idx >= 0) {
          if (hasSpeechVerbAfter(before, idx + name.length)) {
            consider(person, name.length, before.length - (idx + name.length));
          }
          idx = before.indexOf(name, idx + 1);
        }
        // 后置：「”林晚说道。」带 +4 惩罚：前后都有候选时优先前置说话人，
        // 避免把台词后的他人反应（”张三笑道）误判为说话人。
        idx = after.indexOf(name);
        while (idx >= 0) {
          if (hasSpeechVerbAfter(after, idx + name.length)) {
            consider(person, name.length, idx + 4);
          }
          idx = after.indexOf(name, idx + 1);
        }
      }
    }
    return best ? best.name : UNATTRIBUTED;
  }

  function extractAllDialogues(chapters, people) {
    const dialogues = [];
    let totalContentChars = 0;
    for (const entry of liveChapters(chapters)) {
      totalContentChars += countWords(entry.content);
      const spans = scanDialogues(entry.content);
      for (const span of spans) {
        dialogues.push({
          name: attributeSpeaker(entry.content, spans, span, people),
          chapterTitle: entry.title,
          chapterIndex: entry.index,
          text: span.text,
          chars: countWords(span.text),
        });
      }
    }
    return { dialogues, totalContentChars };
  }

  function extractDialogues(chapters, characters, options) {
    const opts = optsOf(options);
    const sampleLimit = opts.sampleLimit == null
      ? 20
      : Math.min(1000, Math.max(0, Math.floor(toNum(opts.sampleLimit))));
    const people = normalizeCharacters(characters);
    const { dialogues, totalContentChars } = extractAllDialogues(chapters, people);

    const byName = new Map();
    let totalDialogueChars = 0;
    let unattributedCount = 0;
    for (const d of dialogues) {
      totalDialogueChars += d.chars;
      if (d.name === UNATTRIBUTED) unattributedCount++;
      if (!byName.has(d.name)) byName.set(d.name, []);
      byName.get(d.name).push(d);
    }

    const groups = [...byName.entries()].map(([name, list]) => {
      const totalChars = list.reduce((sum, d) => sum + d.chars, 0);
      return {
        name,
        count: list.length,
        totalChars,
        avgLength: list.length ? round1(totalChars / list.length) : 0,
        samples: (sampleLimit === 0 ? [] : list.slice(-sampleLimit))
          .map(d => ({ chapterTitle: d.chapterTitle, chapterIndex: d.chapterIndex, text: d.text })),
      };
    });
    groups.sort((a, b) => {
      if (a.name === UNATTRIBUTED) return 1;
      if (b.name === UNATTRIBUTED) return -1;
      return b.count - a.count || b.totalChars - a.totalChars;
    });

    const ratio = totalContentChars > 0 ? totalDialogueChars / totalContentChars : 0;
    return {
      groups,
      dialogues,
      totalDialogues: dialogues.length,
      totalDialogueChars,
      totalContentChars,
      dialogueRatio: Math.round(ratio * 10000) / 10000,
      dialoguePercent: round1(ratio * 100),
      unattributedCount,
    };
  }

/* ================================================================
* 5. dialogueStats —— 人物台词统计
* ================================================================
* dialogueStats(chapters, characters?)
* 返回 {
* characters: [{ name, count, dialogueCount, totalChars, avgLength,
* longest: { text, chars, chapterTitle, chapterIndex} | null,
* longestChars,
* firstChapterIndex, firstChapterTitle,
* lastChapterIndex, lastChapterTitle,
* mentioned, mentionCount, silent}],
* // 含无台词人物；按台词数降序（同数按总字数、再按名单顺序）
* silentCharacters: [name...], // 正文提及但无归属台词（只出场不说话）
* totalDialogues, unattributedCount, unattributedChars,
* totalDialogueChars, totalContentChars, dialogueRatio, dialoguePercent,
*}
* 首次 / 末次出场按归属台词所在章节；提及检测为正文 includes 计数
* （含别名，含台词内提及——简单口径，可能略高估）。
*/
function countOccurrences(text, needle) {
let count = 0;
let idx = text.indexOf(needle);
while (idx >= 0) {
count++;
idx = text.indexOf(needle, idx + needle.length);
}
return count;
}

function dialogueStats(chapters, characters) {
const people = normalizeCharacters(characters);
const { dialogues, totalContentChars} = extractAllDialogues(chapters, people);
const live = liveChapters(chapters);

const byName = new Map(people.map(p => [p.name, []]));
let totalDialogueChars = 0;
let unattributedCount = 0;
let unattributedChars = 0;
for (const d of dialogues) {
totalDialogueChars += d.chars;
if (d.name === UNATTRIBUTED) {
unattributedCount++;
unattributedChars += d.chars;
} else if (byName.has(d.name)) {
byName.get(d.name).push(d);
}
}

const stats = people.map(person => {
const list = byName.get(person.name) || [];
const totalChars = list.reduce((sum, d) => sum + d.chars, 0);
let longest = null;
for (const d of list) {
if (!longest || d.chars > longest.chars) longest = d;
}
let mentionCount = 0;
for (const entry of live) {
for (const name of person.names) mentionCount += countOccurrences(entry.content, name);
}
const first = list.length? list[0]: null;
const last = list.length? list[list.length - 1]: null;
return {
name: person.name,
count: list.length,
dialogueCount: list.length,
totalChars,
avgLength: list.length? round1(totalChars / list.length): 0,
longest: longest
? { text: longest.text, chars: longest.chars, chapterTitle: longest.chapterTitle, chapterIndex: longest.chapterIndex}
: null,
longestChars: longest? longest.chars: 0,
firstChapterIndex: first? first.chapterIndex: null,
firstChapterTitle: first? first.chapterTitle: null,
lastChapterIndex: last? last.chapterIndex: null,
lastChapterTitle: last? last.chapterTitle: null,
mentioned: mentionCount > 0,
mentionCount,
silent: mentionCount > 0 && list.length === 0,
_order: person.order,
};
});
const silentCharacters = stats.filter(s => s.silent).map(s => s.name);
stats.sort((a, b) => b.count - a.count || b.totalChars - a.totalChars || a._order - b._order);
for (const s of stats) delete s._order;

const ratio = totalContentChars > 0? totalDialogueChars / totalContentChars: 0;
return {
characters: stats,
silentCharacters,
totalDialogues: dialogues.length,
unattributedCount,
unattributedChars,
totalDialogueChars,
totalContentChars,
dialogueRatio: Math.round(ratio * 10000) / 10000,
dialoguePercent: round1(ratio * 100),
};
}

/* ================================================================
* 6. AI 提示词生成（纯字符串拼接，空输入容忍）
* ================================================================
* buildHookPrompt({ chapterTitle, chapterEnding, genre})
* 生成「给本章结尾设计 3 个钩子方案」的中文提示词。chapterEnding 过长时
* 只取末尾 2000 字（钩子只依赖结尾）；缺省字段以「（未提供…）」占位，
* 并要求模型在信息不足时先按通用连载节奏给方案、不要反问。
* buildDeAiPrompt({ text, styleNote})
* 生成「去 AI 腔改写」提示词：保留原意、情节、人物、视角，
* 字数控制在原文 ±10%，只输出改写后正文。text 原样附在提示词末尾。
* 两者也接受直接传字符串（buildHookPrompt(结尾文本) / buildDeAiPrompt(原文)）。
*/
function buildHookPrompt(input) {
const opts = typeof input === "string"? { chapterEnding: input}: optsOf(input);
const title = asText(opts.chapterTitle).trim();
const genre = asText(opts.genre).trim();
let ending = asText(opts.chapterEnding).trim();
let endingNote = "";
if (ending.length > 2000) {
ending = ending.slice(-2000);
endingNote = "（以下为本章结尾节选）\n";
}
return [
"你是一位经验丰富的网络小说编辑，擅长设计章末钩子（cliffhanger），让读者忍不住点开下一章。",
"",
"",
"题材：" + (genre || "（未提供，按通用连载小说处理）"),
"本章标题：" + (title || "（未提供）"),
"",
"",
ending? endingNote + ending: "（未提供结尾原文，请按通用连载节奏设计，并注明哪些地方需要作者结合正文微调）",
"",
"",
"为本章结尾设计 3 个不同的钩子方案。三个方案的类型要彼此拉开，例如：悬念揭晓型（抛出新信息/新人物）、危机升级型（危险逼近、倒计时）、情感抉择型（关系或立场面临选择）、反转型（推翻读者刚建立的认知）中任选三种组合，不要三个都是同一种套路。",
"",
"",
"1. 方案名与类型；",
"2. 可直接接在结尾的钩子文字示例（1-3 段，约 50-150 字，语气、视角、时态与原文一致，能无缝衔接，不要复述原文）；",
"3. 为什么有效：它给读者留下了什么具体问题；",
"4. 下一章如何承接：开头几百字内要回应什么、可以拖多久再揭晓；",
"5. 风险提示：这个钩子用过头或兑现不好会有什么问题。",
"",
"",
"- 钩子必须从本章已有情节、人物、伏笔里长出来，不要凭空引入与前文无关的新设定；",
"- 不要剧透式地把答案写出来，悬念要具体（读者能说清自己在等什么），不要空喊「更大的阴谋即将揭开」；",
"- 避免俗套的假悬念，如「他不知道的是……」「命运的齿轮开始转动」一类套话；",
"- 最后用一句话给出你的推荐排序及理由。",
].join("\n");
}

function buildDeAiPrompt(input) {
const opts = typeof input === "string"? { text: input}: optsOf(input);
const text = asText(opts.text).trim();
const styleNote = asText(opts.styleNote).trim();
const words = countWords(text);
const rangeNote = words > 0
? "原文约 " + words + " 字，改写后控制在 " + Math.round(words * 0.9) + "-" + Math.round(words * 1.1) + " 字（±10%）。"
: "改写后字数控制在原文 ±10%。";
return [
"你是一位文字编辑，请把下面这段小说正文改写得更像真人作者手写，去除明显的 AI 腔。",
"",
"",
"- 保留原意：情节、事件顺序、人物、对话内容、叙述视角和时态都不变，不新增或删减关键信息；",
"- " + rangeNote,
"- 只输出改写后的正文，不要解释、不要列修改说明、不要加标题或前后缀。",
"",
"",
"- 删掉套话与空转折，如「值得一提的是」「不禁」「仿佛」「宛如」「一丝」「一抹」「心中涌起一股……」等高频 AI 用词，能用具体动作和细节替代就替代；",
"- 打散整齐的排比和三段式列举，长短句交错，允许口语化、停顿和不完整的句子；",
"- 少用抽象总结和解释性旁白（不要替读者下结论），改用具体的感官细节、动作和对话呈现；",
"- 情绪不要直说（「他很愤怒」），用行为和生理反应侧面写；",
"- 对话要像人说话：可以有打断、重复、答非所问，不要每句都信息完整、逻辑闭环。",
styleNote? "\n\n" + styleNote: "",
"",
"",
text || "（未提供原文，请等待作者粘贴需要改写的段落后再执行上面的要求）",
].filter(line => line!== "").join("\n");
}

return {
stockpilePlan,
publishStreak,
catchUpPlan,
extractDialogues,
dialogueStats,
buildHookPrompt,
buildDeAiPrompt,
hookPrompt: buildHookPrompt,
deAiPrompt: buildDeAiPrompt,
countWords,
UNATTRIBUTED,
};
});
