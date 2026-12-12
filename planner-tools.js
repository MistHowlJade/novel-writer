"use strict";
/*
 * 墨间 · 写作计划纯函数模块（planner-tools）
 * 浏览器中挂到 window.MojianPlannerTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库。
 *
 * 数据形态：
 *   daily   —— { '2026-12-11': 字数 } 映射（即 state.daily），键为本地日期 YYYY-MM-DD。
 *   todayKey—— 调用方注入的「今天」日期键；now —— 调用方注入的当前时刻
 *              （Date / 毫秒时间戳 / ISO 字符串均可）。所有函数都接受注入的时间，
 *              不只依赖系统时钟，便于测试与跨时区一致性。
 *
 * 提供：
 *   streakInfo(daily, todayKey, goal?)            连续天数 / 近 7·30 天 / 达标天数
 *   calendarMonth(daily, year, month, goal?, todayKey?)  月历网格（周一起始，热力等级）
 *   goalForecast(novelWords, targetWords, daily, todayKey)  按近 7/14 天日均预测完稿
 *   backupStatus(lastBackupAt, now, options?)     是否该提醒备份
 *   reminderPlan(settings, daily, todayKey, now, options?)  今日写作提醒判断（纯逻辑）
 *   sprintStats(sessions)                         冲刺（sprint）记录汇总
 *   parseDateKey / formatDateKey / addDaysKey     日期键小工具（供调用方复用）
 *
 * 约定：
 *   - 「写了」指某天字数 > 0；负数 / 非数字字数按 0 处理，非法日期键忽略。
 *   - streakInfo / goalForecast 忽略 todayKey 之后的未来日期记录。
 *   - 日均等平均值保留 1 位小数；天数、字数均为整数。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianPlannerTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const DAY_MS = 24 * 60 * 60 * 1000;

  /* ================================================================
   * 日期键工具（全部用 UTC 做日历运算，避免夏令时干扰）
   * ================================================================ */

  // 'YYYY-MM-DD' -> { year, month, day, utc }（utc 为该日 UTC 零点毫秒）；非法返回 null。
  // 严格校验真实日期：'2026-02-30'、'2026-13-01' 均为 null。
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

  function pad2(n) { return String(n).padStart(2, "0"); }

  // (year, month 1-12, day) -> 'YYYY-MM-DD'
  function formatDateKey(year, month, day) {
    return String(year).padStart(4, "0") + "-" + pad2(month) + "-" + pad2(day);
  }

  function keyFromUtc(utc) {
    const d = new Date(utc);
    return formatDateKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  // 日期键加减天数；非法键返回 null。
  function addDaysKey(key, days) {
    const p = parseDateKey(key);
    if (!p || !Number.isFinite(days)) return null;
    return keyFromUtc(p.utc + Math.trunc(days) * DAY_MS);
  }

  function toNum(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  // 字数归一：非数字 / 负数 -> 0，向下取整。
  function toWords(v) { return Math.max(0, Math.floor(toNum(v))); }
  function round1(n) { return Math.round(n * 10) / 10; }

  // daily 归一为 Map<dateKey, words>，只保留合法日期键；upToKey 给定时丢弃其后的未来记录。
  function normalizeDaily(daily, upToKey) {
    const map = new Map();
    if (!daily || typeof daily !== "object") return map;
    for (const key of Object.keys(daily)) {
      if (!parseDateKey(key)) continue;
      if (upToKey && key > upToKey) continue; // YYYY-MM-DD 可直接字符串比较
      map.set(key, toWords(daily[key]));
    }
    return map;
  }

  // 近 N 天窗口（含 todayKey 当天）：总字数、日均、写作天数、达标天数（goal>0 时，否则 null）。
  function windowStats(map, todayKey, days, goal) {
    let total = 0, activeDays = 0, goalDays = 0;
    for (let i = 0; i < days; i++) {
      const words = map.get(addDaysKey(todayKey, -i)) || 0;
      total += words;
      if (words > 0) activeDays++;
      if (goal > 0 && words >= goal) goalDays++;
    }
    return {
      days,
      total,
      average: round1(total / days),
      activeDays,
      goalDays: goal > 0 ? goalDays : null,
    };
  }

  /* ================================================================
   * 1. streakInfo —— 连续写作天数与近期产量
   * ================================================================
   * streakInfo(daily, todayKey, goal?)
   *   goal 也可传对象 { goal }。goal<=0 / 未传时各 goalDays 为 null。
   * 返回 {
   *   todayKey, todayWords, wroteToday,
   *   currentStreak,   // 当前连续天数：今天还没写不中断，从昨天起算；
   *                    // 今天和昨天都没写则为 0
   *   longestStreak,   // 历史最长连续（不含未来日期）
   *   last7, last30,   // { days, total, average, activeDays, goalDays }
   *   totalWords, activeDays, goalDays,  // 全历史（截至 todayKey）汇总
   * }
   * todayKey 非法时按「无记录」处理：各项为 0、todayKey 原样返回。
   */
  function streakInfo(daily, todayKey, goalOrOptions) {
    const goal = toWords(
      goalOrOptions && typeof goalOrOptions === "object" ? goalOrOptions.goal : goalOrOptions
    );
    const emptyWindow = days => ({ days, total: 0, average: 0, activeDays: 0, goalDays: goal > 0 ? 0 : null });
    if (!parseDateKey(todayKey)) {
      return {
        todayKey: todayKey == null ? null : todayKey, todayWords: 0, wroteToday: false,
        currentStreak: 0, longestStreak: 0,
        last7: emptyWindow(7), last30: emptyWindow(30),
        totalWords: 0, activeDays: 0, goalDays: goal > 0 ? 0 : null,
      };
    }
    const map = normalizeDaily(daily, todayKey);
    const todayWords = map.get(todayKey) || 0;

    // 当前连续：今天写了从今天起算，没写从昨天起算（今天未写不中断）。
    let currentStreak = 0;
    let cursor = todayWords > 0 ? todayKey : addDaysKey(todayKey, -1);
    while ((map.get(cursor) || 0) > 0) {
      currentStreak++;
      cursor = addDaysKey(cursor, -1);
    }

    // 最长连续 + 全历史汇总：按日期排序后扫描相邻日。
    const activeKeys = [...map.keys()].filter(k => map.get(k) > 0).sort();
    let longestStreak = 0, run = 0, prevUtc = null;
    for (const key of activeKeys) {
      const utc = parseDateKey(key).utc;
      run = prevUtc !== null && utc - prevUtc === DAY_MS ? run + 1 : 1;
      if (run > longestStreak) longestStreak = run;
      prevUtc = utc;
    }
    let totalWords = 0, goalDays = 0;
    for (const words of map.values()) {
      totalWords += words;
      if (goal > 0 && words >= goal) goalDays++;
    }

    return {
      todayKey,
      todayWords,
      wroteToday: todayWords > 0,
      currentStreak,
      longestStreak,
      last7: windowStats(map, todayKey, 7, goal),
      last30: windowStats(map, todayKey, 30, goal),
      totalWords,
      activeDays: activeKeys.length,
      goalDays: goal > 0 ? goalDays : null,
    };
  }

  /* ================================================================
   * 2. calendarMonth —— 月历网格（周一起始）
   * ================================================================
   * calendarMonth(daily, year, month, goal?, todayKey?)
   *   month 为 1-12。第 4 参也可传对象 { goal, todayKey }。
   * 返回 {
   *   year, month,
   *   weeks,       // 二维数组，每行 7 格（周一→周日），含上月/下月填充格
   *   cells,       // weeks 展平，方便遍历渲染
   *   totalWords, activeDays, goalDays,  // 仅本月格子汇总（goal<=0 时 goalDays 为 null）
   * }
   * 每格 { dateKey, year, month, day, weekday(1=周一…7=周日), inMonth,
   *        words, level(0-4 热力等级), isToday, goalMet }
   * level：words=0 -> 0；有 goal 时按 <50% / <100% / <150% / >=150% goal 分 1-4；
   *        无 goal 时按 <500 / <1000 / <2000 / >=2000 字分 1-4。
   * year/month 非法（month 不在 1-12 等）抛 RangeError。
   */
  function heatLevel(words, goal) {
    if (words <= 0) return 0;
    if (goal > 0) {
      if (words < goal * 0.5) return 1;
      if (words < goal) return 2;
      if (words < goal * 1.5) return 3;
      return 4;
    }
    if (words < 500) return 1;
    if (words < 1000) return 2;
    if (words < 2000) return 3;
    return 4;
  }

  function calendarMonth(daily, year, month, goalOrOptions, todayKeyArg) {
    let goal = 0, todayKey = todayKeyArg;
    if (goalOrOptions && typeof goalOrOptions === "object") {
      goal = toWords(goalOrOptions.goal);
      if (todayKey === undefined) todayKey = goalOrOptions.todayKey;
    } else {
      goal = toWords(goalOrOptions);
    }
    year = Math.trunc(toNum(year));
    month = Math.trunc(toNum(month));
    if (year < 1 || year > 9999 || month < 1 || month > 12) {
      throw new RangeError("calendarMonth: year/month 不合法（month 应为 1-12）");
    }
    const map = normalizeDaily(daily, null);
    const firstUtc = Date.UTC(year, month - 1, 1);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    // 周一起始：本月 1 号是周几（getUTCDay 0=周日），往前补几天上月格子。
    const lead = (new Date(firstUtc).getUTCDay() + 6) % 7;
    const cellCount = Math.ceil((lead + daysInMonth) / 7) * 7;
    const startUtc = firstUtc - lead * DAY_MS;

    const cells = [];
    let totalWords = 0, activeDays = 0, goalDays = 0;
    for (let i = 0; i < cellCount; i++) {
      const utc = startUtc + i * DAY_MS;
      const d = new Date(utc);
      const cy = d.getUTCFullYear(), cm = d.getUTCMonth() + 1, cd = d.getUTCDate();
      const dateKey = formatDateKey(cy, cm, cd);
      const inMonth = cy === year && cm === month;
      const words = map.get(dateKey) || 0;
      const goalMet = goal > 0 && words >= goal;
      if (inMonth) {
        totalWords += words;
        if (words > 0) activeDays++;
        if (goalMet) goalDays++;
      }
      cells.push({
        dateKey, year: cy, month: cm, day: cd,
        weekday: (i % 7) + 1, // 1=周一 … 7=周日
        inMonth, words,
        level: heatLevel(words, goal),
        isToday: todayKey != null && dateKey === todayKey,
        goalMet,
      });
    }
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return {
      year, month, weeks, cells,
      totalWords, activeDays,
      goalDays: goal > 0 ? goalDays : null,
    };
  }

  /* ================================================================
   * 3. goalForecast —— 按近期日均预测完稿
   * ================================================================
   * goalForecast(novelWords, targetWords, daily, todayKey)
   * 返回 {
   *   novelWords, targetWords, remainingWords,
   *   progress,          // 0-1（封顶 1；无目标时 null）
   *   progressPercent,   // 0-100，1 位小数（无目标时 null）
   *   done,              // 已达到/超过目标
   *   last7, last14,     // { days, total, average, activeDays,
   *                      //   daysNeeded, finishDateKey, reason }
   *   averagePerDay, daysNeeded, finishDateKey, reason,  // 主预测（取近 14 天）
   * }
   * daysNeeded 含今天：finishDateKey = todayKey + daysNeeded - 1 天。
   * 数据不足时 daysNeeded / finishDateKey 为 null，reason 说明原因：
   *   'no-target'    未设目标字数（targetWords<=0）
   *   'no-data'      窗口内没有任何写作记录
   *   'zero-average' 窗口内有记录但字数全为 0（日均为 0）
   *   'invalid-date' todayKey 非法
   * 已完稿时 done=true、daysNeeded=0、finishDateKey=todayKey、reason=null。
   */
  function forecastWindow(map, todayKey, days, remainingWords) {
    const w = windowStats(map, todayKey, days, 0);
    const base = { days, total: w.total, average: w.average, activeDays: w.activeDays };
    if (remainingWords <= 0) {
      return { ...base, daysNeeded: 0, finishDateKey: todayKey, reason: null };
    }
    if (w.activeDays === 0) {
      // 区分「完全没记录」与「有记录但全是 0 字」。
      let hasRecord = false;
      for (let i = 0; i < days; i++) if (map.has(addDaysKey(todayKey, -i))) { hasRecord = true; break; }
      return { ...base, daysNeeded: null, finishDateKey: null, reason: hasRecord ? "zero-average" : "no-data" };
    }
    const daysNeeded = Math.ceil(remainingWords / (w.total / days));
    return { ...base, daysNeeded, finishDateKey: addDaysKey(todayKey, daysNeeded - 1), reason: null };
  }

  function goalForecast(novelWords, targetWords, daily, todayKey) {
    novelWords = toWords(novelWords);
    targetWords = toWords(targetWords);
    const remainingWords = Math.max(0, targetWords - novelWords);
    const done = targetWords > 0 && remainingWords === 0;
    const progress = targetWords > 0 ? Math.min(1, novelWords / targetWords) : null;

    const nullWindow = (days, reason) => ({
      days, total: 0, average: 0, activeDays: 0,
      daysNeeded: null, finishDateKey: null, reason,
    });
    let last7, last14, reason;
    if (!parseDateKey(todayKey)) {
      last7 = nullWindow(7, "invalid-date");
      last14 = nullWindow(14, "invalid-date");
      reason = "invalid-date";
    } else if (targetWords <= 0) {
      const map = normalizeDaily(daily, todayKey);
      const w7 = windowStats(map, todayKey, 7, 0);
      const w14 = windowStats(map, todayKey, 14, 0);
      last7 = { ...w7, goalDays: undefined, daysNeeded: null, finishDateKey: null, reason: "no-target" };
      last14 = { ...w14, goalDays: undefined, daysNeeded: null, finishDateKey: null, reason: "no-target" };
      delete last7.goalDays; delete last14.goalDays;
      reason = "no-target";
    } else {
      const map = normalizeDaily(daily, todayKey);
      last7 = forecastWindow(map, todayKey, 7, remainingWords);
      last14 = forecastWindow(map, todayKey, 14, remainingWords);
      reason = last14.reason;
    }
    return {
      novelWords, targetWords, remainingWords,
      progress,
      progressPercent: progress === null ? null : round1(progress * 100),
      done,
      last7, last14,
      averagePerDay: last14.average,
      daysNeeded: last14.daysNeeded,
      finishDateKey: last14.finishDateKey,
      reason,
    };
  }

  /* ================================================================
   * 4. backupStatus —— 是否该提醒备份
   * ================================================================
   * backupStatus(lastBackupAt, now, options?)
   *   lastBackupAt / now：Date / 毫秒时间戳 / ISO 字符串；lastBackupAt 为空表示从未备份。
   *   now 未传时用系统时间（测试请注入）。
   *   options: { intervalDays=7, wordsSinceBackup, wordsThreshold=5000 }
   * 返回 { shouldRemind, level: 'ok'|'due'|'overdue'|'never', reason,
   *        daysSinceBackup, overdueDays, intervalDays, wordsSinceBackup, message }
   * 规则：从未备份 -> 提醒；距上次备份 >= intervalDays 天 -> 提醒
   *       （恰好到期 level='due'、overdueDays=0，超过为 'overdue'）；
   *       未到期但 wordsSinceBackup >= wordsThreshold -> 提前提醒（reason='many-words'）。
   * 从未备份时 daysSinceBackup / overdueDays 为 null。
   */
  function toTimeMs(v) {
    if (v == null || v === "") return null;
    if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null; }
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? t : null;
  }

  function backupStatus(lastBackupAt, now, options) {
    const opts = options && typeof options === "object" ? options : {};
    const intervalDays = Math.max(1, Math.floor(toNum(opts.intervalDays)) || 7);
    const wordsSinceBackup = opts.wordsSinceBackup == null ? null : toWords(opts.wordsSinceBackup);
    const wordsThreshold = Math.max(1, Math.floor(toNum(opts.wordsThreshold)) || 5000);
    const nowMs = toTimeMs(now);
    const nowVal = nowMs === null ? Date.now() : nowMs;
    const lastMs = toTimeMs(lastBackupAt);
    const wordsNote = wordsSinceBackup > 0 ? "，期间新写了约 " + wordsSinceBackup + " 字" : "";

    if (lastMs === null) {
      return {
        shouldRemind: true, level: "never", reason: "never-backed-up",
        daysSinceBackup: null, overdueDays: null,
        intervalDays, wordsSinceBackup,
        message: "尚未备份过稿件" + wordsNote + "，建议现在导出一份备份，避免换设备或清缓存时丢稿。",
      };
    }
    const daysSinceBackup = Math.max(0, Math.floor((nowVal - lastMs) / DAY_MS));
    const overdueDays = Math.max(0, daysSinceBackup - intervalDays);
    const base = { daysSinceBackup, overdueDays, intervalDays, wordsSinceBackup };

    if (daysSinceBackup > intervalDays) {
      return {
        ...base, shouldRemind: true, level: "overdue", reason: "overdue",
        message: "距上次备份已 " + daysSinceBackup + " 天（逾期 " + overdueDays + " 天）" +
          wordsNote + "，建议尽快导出备份。",
      };
    }
    if (daysSinceBackup === intervalDays) {
      return {
        ...base, shouldRemind: true, level: "due", reason: "due",
        message: "距上次备份已 " + daysSinceBackup + " 天" + wordsNote + "，该备份了，导出一份更安心。",
      };
    }
    if (wordsSinceBackup !== null && wordsSinceBackup >= wordsThreshold) {
      return {
        ...base, shouldRemind: true, level: "due", reason: "many-words",
        message: "上次备份后已新写约 " + wordsSinceBackup + " 字，建议提前导出一份备份。",
      };
    }
    const remain = intervalDays - daysSinceBackup;
    return {
      ...base, shouldRemind: false, level: "ok", reason: "recent",
      message: "距上次备份 " + daysSinceBackup + " 天" + wordsNote + "，" + remain + " 天后再备份即可。",
    };
  }

  /* ================================================================
   * 5. reminderPlan —— 今日写作提醒判断（纯逻辑，不发通知）
   * ================================================================
   * reminderPlan(settings, daily, todayKey, now, options?)
   *   settings: { enabled, time: '21:00', goal?/dailyGoal?, lastRemindedKey? }
   *   options:  { goal?, lastRemindedKey? }（优先于 settings 内同名字段）
   *   goal 未传时默认 2000（与作品 dailyGoal 默认一致）；goal=0 表示未设目标、不提醒。
   *   now 决定「现在几点」（本地时间）；todayKey 决定查哪天的字数，
   *   调用方应保证两者是同一天。time 非法时回退 '21:00'。
   * 返回 { shouldRemind, reason, message, todayWords, goal, remainingWords, time }
   * reason: 'remind' | 'disabled' | 'already-reminded' | 'before-time'
   *         | 'goal-met' | 'no-goal'
   * message 仅 shouldRemind 时为中文文案，否则为 null。
   */
  function parseClock(time) {
    const m = typeof time === "string" && time.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return { hour: h, minute: min, label: pad2(h) + ":" + pad2(min) };
  }

  function reminderPlan(settings, daily, todayKey, now, options) {
    const s = settings && typeof settings === "object" ? settings : {};
    const opts = options && typeof options === "object" ? options : {};
    const clock = parseClock(s.time) || { hour: 21, minute: 0, label: "21:00" };
    const goalRaw = opts.goal !== undefined ? opts.goal
      : s.goal !== undefined ? s.goal
      : s.dailyGoal !== undefined ? s.dailyGoal : 2000;
    const goal = toWords(goalRaw);
    const lastRemindedKey = opts.lastRemindedKey !== undefined ? opts.lastRemindedKey : s.lastRemindedKey;
    const map = normalizeDaily(daily, null);
    const todayWords = parseDateKey(todayKey) ? (map.get(todayKey) || 0) : 0;
    const remainingWords = Math.max(0, goal - todayWords);
    const base = { todayWords, goal, remainingWords, time: clock.label };
    const no = reason => ({ ...base, shouldRemind: false, reason, message: null });

    if (!s.enabled) return no("disabled");
    if (goal <= 0) return no("no-goal");
    if (lastRemindedKey && lastRemindedKey === todayKey) return no("already-reminded");

    const nowMs = toTimeMs(now);
    const nowDate = new Date(nowMs === null ? Date.now() : nowMs);
    const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
    if (nowMinutes < clock.hour * 60 + clock.minute) return no("before-time");
    if (todayWords >= goal) return no("goal-met");

    return {
      ...base,
      shouldRemind: true,
      reason: "remind",
      message: todayWords > 0
        ? "今天已写 " + todayWords + " 字，还差 " + remainingWords + " 字达到目标 " + goal + " 字，趁现在补一会儿吧。"
        : "今天还没动笔，目标是 " + goal + " 字，现在开始写一会儿吧。",
    };
  }

  /* ================================================================
   * 6. sprintStats —— 冲刺记录汇总
   * ================================================================
   * sprintStats(sessions)   sessions: [{ startedAt, minutes, words }, ...]
   *   minutes<=0 或字段非数字的记录视为无效并跳过；words 负数按 0。
   * 返回 { count, totalMinutes, totalWords,
   *        averageMinutes, averageWords, averageWordsPerMinute,
   *        best,         // 字数最多的一场（并列取每分钟字数高者，再并列取先开始者）
   *        bestBySpeed } // 每分钟字数最高的一场
   * best / bestBySpeed 为 { startedAt, minutes, words, wordsPerMinute, index }，
   * 无有效记录时为 null，各项汇总为 0。
   */
  function sprintStats(sessions) {
    const valid = [];
    if (Array.isArray(sessions)) {
      sessions.forEach((s, index) => {
        if (!s || typeof s !== "object") return;
        const minutes = toNum(s.minutes);
        if (!(minutes > 0)) return;
        const words = toWords(s.words);
        valid.push({
          startedAt: s.startedAt === undefined ? null : s.startedAt,
          minutes: round1(minutes),
          words,
          wordsPerMinute: round1(words / minutes),
          index,
        });
      });
    }
    if (!valid.length) {
      return {
        count: 0, totalMinutes: 0, totalWords: 0,
        averageMinutes: 0, averageWords: 0, averageWordsPerMinute: 0,
        best: null, bestBySpeed: null,
      };
    }
    const totalMinutesRaw = valid.reduce((sum, s) => sum + s.minutes, 0);
    const totalWords = valid.reduce((sum, s) => sum + s.words, 0);
    const best = valid.reduce((a, b) =>
      b.words > a.words || (b.words === a.words && b.wordsPerMinute > a.wordsPerMinute) ? b : a);
    const bestBySpeed = valid.reduce((a, b) =>
      b.wordsPerMinute > a.wordsPerMinute ||
      (b.wordsPerMinute === a.wordsPerMinute && b.words > a.words) ? b : a);
    return {
      count: valid.length,
      totalMinutes: round1(totalMinutesRaw),
      totalWords,
      averageMinutes: round1(totalMinutesRaw / valid.length),
      averageWords: round1(totalWords / valid.length),
      averageWordsPerMinute: round1(totalWords / totalMinutesRaw),
      best, bestBySpeed,
    };
  }

  return {
    streakInfo,
    calendarMonth,
    goalForecast,
    backupStatus,
    reminderPlan,
    sprintStats,
    parseDateKey,
    formatDateKey,
    addDaysKey,
  };
});
