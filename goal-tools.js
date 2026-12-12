"use strict";
/*
 * 墨间 · 目标与成就系统数据层（goal-tools）
 * 浏览器中挂到 window.MojianGoalTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改 state。
 * 日期函数接受注入的 todayKey（'YYYY-MM-DD'），不只依赖系统时钟，便于测试。
 *
 * stats 形状（computeStats 的输出，也是成就 check/progress 的输入；
 * 所有字段可缺省，缺省/非法值按 0 处理，check/progress 不抛错）：
 * {
 *   totalWords,          // 全部作品（不含回收站章节）正文总字数，去空白计数（与 core.wordCount 一致）
 *   dailyTotalWords,     // state.daily 累计字数（截至 todayKey，不含未来日期）
 *   todayWords,          // 今日字数
 *   bestDayWords,        // 单日最高字数
 *   bestDayKey,          // 单日最高日期键（无记录为 null）
 *   activeDays,          // 有写作记录（>0 字）的天数
 *   currentStreak,       // 当前连续天数（今天未写不中断，从昨天起算）
 *   longestStreak,       // 历史最长连续天数
 *   dailyGoal,           // 推导出的每日目标：各作品 dailyGoal 的最大值，无则 0
 *   goalDays,            // 达标天数（dailyGoal>0 时按其统计，否则 0）
 *   novelCount,          // 作品数（不含已删除作品）
 *   chapterCount,        // 章节总数（不含回收站）
 *   completedChapters,   // 完成章节数（status 为 done/完成/已完成/定稿，不含回收站）
 *   finishedNovels,      // 已完结作品数（status 为 完结/已完结/完本/finished/completed）
 *   targetReachedNovels, // 达到 targetWords 的作品数
 *   settingCardCount,    // 设定卡总数（各作品 notes 之和）
 *   characterCardCount,  // 其中 type='人物' 的设定卡数
 *   sprintCount,         // 冲刺完成次数（sprintSessions 条数）
 *   sprintWords,         // 冲刺累计字数
 *   sprintMinutes,       // 冲刺累计分钟
 *   bestSprintWords,     // 单次冲刺最高字数
 *   foreshadowTotal,     // 伏笔总数（见 computeStats 的来源说明）
 *   foreshadowResolved,  // 已回收伏笔数
 * }
 * 成就 check/progress 还兼容别名字段：words、doneChapters、maxDailyWords、
 * sprints、notesCount/cards、resolvedForeshadows 等（见 statNum 的别名表）。
 *
 * API：
 *   ACHIEVEMENTS                              成就定义数组（22 个）
 *   evaluateAchievements(stats, unlockedIds)  -> { unlocked, newlyUnlocked, locked, ... }
 *   computeStats(stateLike, todayKey)         -> stats（stateLike = { novels, daily, sprintSessions, ... }）
 *   weeklyReport(daily, todayKey, goal?)      -> 周报对象（周一起算）或 null（todayKey 非法）
 *   challengePlan({ days, totalWords, startKey, weekendFactor? }) -> 挑战计划（含每日目标表）
 *   checkChallenge(plan, daily, todayKey)     -> 挑战进度（落后/超前/需补字数）
 *   parseDateKey / addDaysKey / weekdayOfKey  日期键小工具
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianGoalTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const DAY_MS = 24 * 60 * 60 * 1000;
  const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

  /* ================================================================
   * 日期键工具（UTC 日历运算，避免夏令时干扰；与 planner-tools 一致）
   * ================================================================ */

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

  function keyFromUtc(utc) {
    const d = new Date(utc);
    return String(d.getUTCFullYear()).padStart(4, "0") + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function addDaysKey(key, days) {
    const p = parseDateKey(key);
    if (!p || !Number.isFinite(days)) return null;
    return keyFromUtc(p.utc + Math.trunc(days) * DAY_MS);
  }

  // 1=周一 … 7=周日；非法键返回 null。
  function weekdayOfKey(key) {
    const p = parseDateKey(key);
    if (!p) return null;
    const dow = new Date(p.utc).getUTCDay(); // 0=周日
    return dow === 0 ? 7 : dow;
  }

  function toNum(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  // 字数/计数归一：非数字、负数 -> 0，向下取整。
  function toCount(v) { return Math.max(0, Math.floor(toNum(v))); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function fmt(n) { return toCount(n).toLocaleString("zh-CN"); }

  // daily 归一为 Map<dateKey, words>：只保留合法日期键；upToKey 给定时丢弃未来记录。
  function normalizeDaily(daily, upToKey) {
    const map = new Map();
    if (!daily || typeof daily !== "object") return map;
    for (const key of Object.keys(daily)) {
      if (!parseDateKey(key)) continue;
      if (upToKey && key > upToKey) continue;
      map.set(key, toCount(daily[key]));
    }
    return map;
  }

  /* ================================================================
   * 1. 成就定义与评估
   * ================================================================
   * 每项 { id, name, desc, icon, target, check(stats)->bool, progress(stats)->{current,target,percent,remaining} }
   * progress.current 封顶到 target（便于直接画进度条）；原始值可从 stats 读。
   */

  const STAT_ALIASES = {
    totalWords: ["totalWords", "words", "wordCount"],
    completedChapters: ["completedChapters", "doneChapters", "finishedChapters"],
    chapterCount: ["chapterCount", "chapters"],
    bestDayWords: ["bestDayWords", "maxDailyWords", "bestDailyWords"],
    sprintCount: ["sprintCount", "sprints", "sprintSessionsCount"],
    settingCardCount: ["settingCardCount", "notesCount", "cardCount", "cards"],
    foreshadowResolved: ["foreshadowResolved", "resolvedForeshadows", "foreshadowsResolved"],
    activeDays: ["activeDays", "writingDays"],
    finishedNovels: ["finishedNovels", "completedNovels"],
    targetReachedNovels: ["targetReachedNovels"],
    novelCount: ["novelCount", "novelsCount"],
  };

  // 从 stats 容错取数：缺字段/非法 -> 0；连续天数取 current/longest 的较大者。
  function statNum(stats, field) {
    if (!stats || typeof stats !== "object") return 0;
    if (field === "streakDays") {
      return Math.max(toCount(stats.longestStreak), toCount(stats.currentStreak), toCount(stats.streakDays));
    }
    const keys = STAT_ALIASES[field] || [field];
    for (const k of keys) {
      if (stats[k] != null && Number.isFinite(Number(stats[k]))) return toCount(stats[k]);
    }
    return 0;
  }

  function defineAchievement(id, name, desc, icon, field, target) {
    return {
      id, name, desc, icon, target,
      check(stats) { return statNum(stats, field) >= target; },
      progress(stats) {
        const raw = statNum(stats, field);
        const current = Math.min(raw, target);
        return {
          current,
          target,
          percent: target > 0 ? Math.min(100, round1((raw / target) * 100)) : 100,
          remaining: Math.max(0, target - raw),
        };
      },
    };
  }

  const ACHIEVEMENTS = [
    defineAchievement("first-chapter", "初试锋芒", "完成第 1 章", "🌱", "completedChapters", 1),
    defineAchievement("words-10k", "万字起步", "累计写满 10,000 字", "✍️", "totalWords", 10000),
    defineAchievement("words-50k", "五万字", "累计写满 50,000 字", "📝", "totalWords", 50000),
    defineAchievement("words-100k", "十万字", "累计写满 100,000 字", "📚", "totalWords", 100000),
    defineAchievement("words-1m", "百万字", "累计写满 1,000,000 字", "👑", "totalWords", 1000000),
    defineAchievement("streak-3", "三日不辍", "连续写作 3 天", "🔥", "streakDays", 3),
    defineAchievement("streak-7", "一周坚持", "连续写作 7 天", "🗓️", "streakDays", 7),
    defineAchievement("streak-30", "月度作家", "连续写作 30 天", "🏆", "streakDays", 30),
    defineAchievement("daily-3000", "日更三千", "单日写满 3,000 字", "⚡", "bestDayWords", 3000),
    defineAchievement("daily-5000", "日更五千", "单日写满 5,000 字", "🚀", "bestDayWords", 5000),
    defineAchievement("daily-10000", "万字日更", "单日写满 10,000 字", "💥", "bestDayWords", 10000),
    defineAchievement("chapters-10", "十章成卷", "完成 10 章", "📖", "completedChapters", 10),
    defineAchievement("chapters-50", "五十章", "完成 50 章", "📕", "completedChapters", 50),
    defineAchievement("chapters-100", "百章长篇", "完成 100 章", "🏰", "completedChapters", 100),
    defineAchievement("sprint-first", "首次冲刺", "完成 1 次写作冲刺", "⏱️", "sprintCount", 1),
    defineAchievement("sprint-10", "冲刺达人", "完成 10 次写作冲刺", "🎯", "sprintCount", 10),
    defineAchievement("cards-5", "设定初成", "拥有 5 张设定卡", "🗂️", "settingCardCount", 5),
    defineAchievement("cards-20", "世界构建者", "拥有 20 张设定卡", "🌍", "settingCardCount", 20),
    defineAchievement("foreshadow-1", "伏笔回收", "回收 1 条伏笔", "🧵", "foreshadowResolved", 1),
    defineAchievement("foreshadow-5", "草蛇灰线", "回收 5 条伏笔", "🕸️", "foreshadowResolved", 5),
    defineAchievement("active-100", "百日笔耕", "累计写作 100 天", "🌾", "activeDays", 100),
    defineAchievement("target-reached", "达成目标", "任一作品达到目标总字数", "🎉", "targetReachedNovels", 1),
  ];

  // unlockedIds 可为数组 / Set / {id: true|时间戳} 对象；非法输入按空处理。
  function toIdSet(unlockedIds) {
    const set = new Set();
    if (!unlockedIds) return set;
    if (unlockedIds instanceof Set) {
      for (const id of unlockedIds) if (typeof id === "string") set.add(id);
    } else if (Array.isArray(unlockedIds)) {
      for (const id of unlockedIds) if (typeof id === "string") set.add(id);
    } else if (typeof unlockedIds === "object") {
      for (const id of Object.keys(unlockedIds)) if (unlockedIds[id]) set.add(id);
    }
    return set;
  }

  /*
   * evaluateAchievements(stats, unlockedIds)
   * -> {
   *   unlocked:      [{ id, name, desc, icon, target, progress, unlocked:true, newlyUnlocked }],
   *   newlyUnlocked: unlocked 中此前未记录的子集（调用方应把这些 id 持久化并可弹庆祝提示）,
   *   locked:        [{ ..., progress, unlocked:false, newlyUnlocked:false }]（带进度）,
   *   total, unlockedCount, percent,
   * }
   * 语义：已持久化解锁的成就即使当前 stats 回落（如删章）也保持解锁，不收回；
   * 未知 id 忽略。stats 缺字段按 0，不抛错。
   */
  function evaluateAchievements(stats, unlockedIds) {
    const known = toIdSet(unlockedIds);
    const unlocked = [], newlyUnlocked = [], locked = [];
    for (const def of ACHIEVEMENTS) {
      const satisfied = def.check(stats);
      const wasKnown = known.has(def.id);
      const entry = {
        id: def.id, name: def.name, desc: def.desc, icon: def.icon, target: def.target,
        progress: def.progress(stats),
        unlocked: satisfied || wasKnown,
        newlyUnlocked: satisfied && !wasKnown,
      };
      if (entry.unlocked) {
        unlocked.push(entry);
        if (entry.newlyUnlocked) newlyUnlocked.push(entry);
      } else {
        locked.push(entry);
      }
    }
    return {
      unlocked,
      newlyUnlocked,
      locked,
      total: ACHIEVEMENTS.length,
      unlockedCount: unlocked.length,
      percent: ACHIEVEMENTS.length ? round1((unlocked.length / ACHIEVEMENTS.length) * 100) : 0,
    };
  }

  /* ================================================================
   * 2. computeStats —— 从 state 形状计算成就所需 stats
   * ================================================================
   * stateLike = {
   *   novels: [{ title, status, dailyGoal, targetWords,
   *              chapters: [{ title, content, status, trashed }],
   *              notes: [{ type, title, content }],
   *              foreshadows?: [{ status } | { resolved }] }],
   *   daily: { 'YYYY-MM-DD': 字数 },
   *   sprintSessions: [{ startedAt, minutes, words }],
   *   foreshadows?: [...],          // 全局伏笔清单（可选）
   *   foreshadowResolved?: number,  // 或直接给已回收计数（可选，与清单二选一，取较大者避免重复计）
   * }
   * novels 也可为 { id: novel } 对象映射。回收站章节（trashed=true）与已删除作品
   * （trashed/deleted=true）一律排除。todayKey 非法时 daily 相关项按无记录处理（全 0），
   * 作品/冲刺/设定卡统计不受影响。
   */

  const DONE_CHAPTER_STATUSES = new Set(["done", "完成", "已完成", "定稿"]);
  const FINISHED_NOVEL_STATUSES = new Set(["完结", "已完结", "完本", "finished", "completed", "done"]);
  const RESOLVED_FORESHADOW_STATUSES = new Set(["resolved", "done", "paid", "回收", "已回收", "已揭晓", "揭晓"]);

  // 与 core.wordCount 一致：去掉所有空白后计字符数。
  function wordCount(text) {
    return String(text == null ? "" : text).replace(/\s/g, "").length;
  }

  function novelsOf(stateLike) {
    if (!stateLike || typeof stateLike !== "object") return [];
    const novels = stateLike.novels;
    let list = [];
    if (Array.isArray(novels)) list = novels;
    else if (novels && typeof novels === "object") list = Object.values(novels);
    return list.filter(n => n && typeof n === "object" && !n.trashed && !n.deleted);
  }

  function countForeshadows(list) {
    let total = 0, resolved = 0;
    if (!Array.isArray(list)) return { total, resolved };
    for (const f of list) {
      if (!f || typeof f !== "object") continue;
      total++;
      if (f.resolved === true || RESOLVED_FORESHADOW_STATUSES.has(String(f.status || "").trim())) resolved++;
    }
    return { total, resolved };
  }

  function computeStats(stateLike, todayKey) {
    const state = stateLike && typeof stateLike === "object" ? stateLike : {};
    const novels = novelsOf(state);

    let totalWords = 0, chapterCount = 0, completedChapters = 0;
    let finishedNovels = 0, targetReachedNovels = 0, dailyGoal = 0;
    let settingCardCount = 0, characterCardCount = 0;
    let foreshadowTotal = 0, foreshadowResolvedFromList = 0;

    for (const novel of novels) {
      const chapters = Array.isArray(novel.chapters) ? novel.chapters : [];
      let novelWords = 0;
      for (const ch of chapters) {
        if (!ch || typeof ch !== "object" || ch.trashed) continue; // 回收站排除
        chapterCount++;
        const words = wordCount(ch.content);
        novelWords += words;
        if (DONE_CHAPTER_STATUSES.has(String(ch.status || "").trim())) completedChapters++;
      }
      totalWords += novelWords;
      if (FINISHED_NOVEL_STATUSES.has(String(novel.status || "").trim())) finishedNovels++;
      const target = toCount(novel.targetWords);
      if (target > 0 && novelWords >= target) targetReachedNovels++;
      dailyGoal = Math.max(dailyGoal, toCount(novel.dailyGoal));
      const notes = Array.isArray(novel.notes) ? novel.notes : [];
      for (const note of notes) {
        if (!note || typeof note !== "object") continue;
        settingCardCount++;
        if (String(note.type || "").trim() === "人物") characterCardCount++;
      }
      const fs = countForeshadows(novel.foreshadows);
      foreshadowTotal += fs.total;
      foreshadowResolvedFromList += fs.resolved;
    }
    const globalFs = countForeshadows(state.foreshadows);
    foreshadowTotal += globalFs.total;
    foreshadowResolvedFromList += globalFs.resolved;
    const foreshadowResolved = Math.max(foreshadowResolvedFromList, toCount(state.foreshadowResolved));
    foreshadowTotal = Math.max(foreshadowTotal, foreshadowResolved);

    // daily 相关：todayKey 合法才统计（未来记录忽略）；非法则全 0。
    let dailyTotalWords = 0, todayWords = 0, bestDayWords = 0, bestDayKey = null;
    let activeDays = 0, currentStreak = 0, longestStreak = 0, goalDays = 0;
    if (parseDateKey(todayKey)) {
      const map = normalizeDaily(state.daily, todayKey);
      todayWords = map.get(todayKey) || 0;
      const activeKeys = [];
      for (const [key, words] of map) {
        dailyTotalWords += words;
        if (words > 0) {
          activeDays++;
          activeKeys.push(key);
          if (words > bestDayWords) { bestDayWords = words; bestDayKey = key; }
        }
        if (dailyGoal > 0 && words >= dailyGoal) goalDays++;
      }
      activeKeys.sort();
      let run = 0, prevUtc = null;
      for (const key of activeKeys) {
        const utc = parseDateKey(key).utc;
        run = prevUtc !== null && utc - prevUtc === DAY_MS ? run + 1 : 1;
        if (run > longestStreak) longestStreak = run;
        prevUtc = utc;
      }
      let cursor = todayWords > 0 ? todayKey : addDaysKey(todayKey, -1);
      while ((map.get(cursor) || 0) > 0) {
        currentStreak++;
        cursor = addDaysKey(cursor, -1);
      }
    }

    const sessions = Array.isArray(state.sprintSessions) ? state.sprintSessions : [];
    let sprintCount = 0, sprintWords = 0, sprintMinutes = 0, bestSprintWords = 0;
    for (const s of sessions) {
      if (!s || typeof s !== "object") continue;
      sprintCount++;
      const words = toCount(s.words);
      sprintWords += words;
      sprintMinutes += toCount(s.minutes);
      if (words > bestSprintWords) bestSprintWords = words;
    }

    return {
      totalWords,
      dailyTotalWords,
      todayWords,
      bestDayWords,
      bestDayKey,
      activeDays,
      currentStreak,
      longestStreak,
      dailyGoal,
      goalDays,
      novelCount: novels.length,
      chapterCount,
      completedChapters,
      finishedNovels,
      targetReachedNovels,
      settingCardCount,
      characterCardCount,
      sprintCount,
      sprintWords,
      sprintMinutes,
      bestSprintWords,
      foreshadowTotal,
      foreshadowResolved,
    };
  }

  /* ================================================================
   * 3. weeklyReport —— 周报（周一起算）
   * ================================================================
   * weeklyReport(daily, todayKey, goal?)，goal 为数字或 { goal }，<=0/未传表示无目标。
   * todayKey 非法返回 null。本周未来日期（todayKey 之后）的 daily 记录忽略、按 0 展示。
   * 返回 {
   *   weekStart, weekEnd, todayKey, goal,
   *   days: [{ dateKey, weekday(1-7), label, words, goalMet(bool|null), isToday, isFuture }],
   *   totalWords, activeDays, goalDays(无 goal 为 null), elapsedDays(本周已过天数，含今天),
   *   dailyAverage(按已过天数), averagePerDay(同 dailyAverage), averageAllWeek(按 7 天),
   *   bestDay: { dateKey, weekday, label, words } | null（本周全 0 时为 null）,
   *   previousWeek: { weekStart, weekEnd, totalWords, activeDays, goalDays },
   *   changeWords, changePercent(上周 0 且本周 >0 时为 null，表示无从对比),
   *   text / summary: 中文周报文案,
   * }
   */

  function weekRange(map, weekStart, goal, todayKey) {
    const days = [];
    let totalWords = 0, activeDays = 0, goalDays = 0, bestDay = null;
    for (let i = 0; i < 7; i++) {
      const dateKey = addDaysKey(weekStart, i);
      const isFuture = todayKey != null && dateKey > todayKey;
      const words = isFuture ? 0 : (map.get(dateKey) || 0);
      const weekday = i + 1;
      days.push({
        dateKey, weekday, label: WEEKDAY_LABELS[i], words,
        goalMet: goal > 0 ? words >= goal : null,
        isToday: dateKey === todayKey,
        isFuture,
      });
      totalWords += words;
      if (words > 0) activeDays++;
      if (goal > 0 && words >= goal) goalDays++;
      if (words > 0 && (!bestDay || words > bestDay.words)) {
        bestDay = { dateKey, weekday, label: WEEKDAY_LABELS[i], words };
      }
    }
    return { days, totalWords, activeDays, goalDays: goal > 0 ? goalDays : null, bestDay };
  }

  function shortDate(key) {
    const p = parseDateKey(key);
    return p ? p.month + "月" + p.day + "日" : key;
  }

  function weeklyReport(daily, todayKey, goalOrOptions) {
    if (!parseDateKey(todayKey)) return null;
    const goal = toCount(goalOrOptions && typeof goalOrOptions === "object" ? goalOrOptions.goal : goalOrOptions);
    const map = normalizeDaily(daily, null); // 未来过滤在 weekRange 内按 todayKey 处理
    const weekday = weekdayOfKey(todayKey);
    const weekStart = addDaysKey(todayKey, -(weekday - 1));
    const weekEnd = addDaysKey(weekStart, 6);
    const elapsedDays = weekday; // 周一=1 … 周日=7，含今天

    const cur = weekRange(map, weekStart, goal, todayKey);
    const prevStart = addDaysKey(weekStart, -7);
    const prev = weekRange(map, prevStart, goal, null);

    const changeWords = cur.totalWords - prev.totalWords;
    const changePercent = prev.totalWords > 0
      ? round1((changeWords / prev.totalWords) * 100)
      : (cur.totalWords > 0 ? null : 0);
    const dailyAverage = round1(cur.totalWords / elapsedDays);

    // 中文周报文案
    const parts = [];
    parts.push("本周（" + shortDate(weekStart) + "—" + shortDate(weekEnd) + "）共写 " + fmt(cur.totalWords) + " 字");
    parts.push("日均 " + fmt(Math.round(dailyAverage)) + " 字，写作 " + cur.activeDays + " 天");
    if (goal > 0) parts.push("达标 " + cur.goalDays + " 天（每日目标 " + fmt(goal) + " 字）");
    let text = parts.join("，") + "。";
    if (cur.bestDay) {
      text += "最佳一天是" + cur.bestDay.label + "（" + shortDate(cur.bestDay.dateKey) + "），写了 " + fmt(cur.bestDay.words) + " 字。";
    } else {
      text += "本周还没动笔，今天写一点也是开始。";
    }
    if (prev.totalWords > 0) {
      if (changeWords > 0) text += "比上周多写 " + fmt(changeWords) + " 字（+" + changePercent + "%），势头不错，继续保持！";
      else if (changeWords < 0) text += "比上周少写 " + fmt(-changeWords) + " 字（" + changePercent + "%），下周把节奏找回来。";
      else text += "与上周持平，稳定输出也是实力。";
    } else if (cur.totalWords > 0) {
      text += "上周没有记录，这是新的起点。";
    }

    return {
      weekStart,
      weekEnd,
      todayKey,
      goal,
      days: cur.days,
      totalWords: cur.totalWords,
      activeDays: cur.activeDays,
      goalDays: cur.goalDays,
      elapsedDays,
      dailyAverage,
      averagePerDay: dailyAverage,
      averageAllWeek: round1(cur.totalWords / 7),
      bestDay: cur.bestDay,
      previousWeek: {
        weekStart: prevStart,
        weekEnd: addDaysKey(prevStart, 6),
        totalWords: prev.totalWords,
        activeDays: prev.activeDays,
        goalDays: prev.goalDays,
      },
      changeWords,
      changePercent,
      text,
      summary: text,
    };
  }

  /* ================================================================
   * 4. 挑战计划（如 30 天写 10 万字）
   * ================================================================
   * challengePlan({ days, totalWords, startKey, weekendFactor?, title? })
   *   weekendFactor：周末（周六/周日）目标相对工作日的倍数，默认 1（每天相同）；
   *     0.5 = 周末减半，1.5 = 周末多写，0 = 周末休息。也可传
   *     weights: { weekday, weekend } 显式权重（优先于 weekendFactor）。
   *   每日目标按权重分配、整数化，余数按小数部分从大到小补给（同分靠前日期优先），
   *   保证 schedule 目标之和恰好等于 totalWords。
   *   参数非法（days<1、totalWords<1、startKey 非法、权重全 0 等）抛 RangeError。
   * 返回 { title, startKey, endKey, days, totalWords, weekendFactor, dailyAverage,
   *        schedule: [{ dateKey, weekday, label, isWeekend, target, cumulativeTarget }] }
   */

  function challengePlan(options) {
    const opts = options && typeof options === "object" ? options : {};
    const days = Math.floor(toNum(opts.days));
    const totalWords = Math.floor(toNum(opts.totalWords));
    const startKey = opts.startKey;
    if (!parseDateKey(startKey)) throw new RangeError("challengePlan: startKey 必须是合法日期键 YYYY-MM-DD");
    if (!Number.isFinite(days) || days < 1 || days > 3660) throw new RangeError("challengePlan: days 必须在 1–3660 之间");
    if (!Number.isFinite(totalWords) || totalWords < 1) throw new RangeError("challengePlan: totalWords 必须为正整数");

    let weekdayWeight = 1, weekendWeight = 1, weekendFactor = 1;
    if (opts.weights && typeof opts.weights === "object") {
      weekdayWeight = Math.max(0, toNum(opts.weights.weekday));
      weekendWeight = Math.max(0, toNum(opts.weights.weekend));
      weekendFactor = weekdayWeight > 0 ? round1((weekendWeight / weekdayWeight) * 10) / 10 : null;
    } else if (opts.weekendFactor != null) {
      weekendFactor = Math.max(0, toNum(opts.weekendFactor));
      weekendWeight = weekendFactor;
    }

    const entries = [];
    let weightSum = 0;
    for (let i = 0; i < days; i++) {
      const dateKey = addDaysKey(startKey, i);
      const weekday = weekdayOfKey(dateKey);
      const isWeekend = weekday >= 6;
      const weight = isWeekend ? weekendWeight : weekdayWeight;
      weightSum += weight;
      entries.push({ dateKey, weekday, label: WEEKDAY_LABELS[weekday - 1], isWeekend, weight });
    }
    if (weightSum <= 0) throw new RangeError("challengePlan: 工作日与周末权重不能全为 0");

    // 按权重分配：先取整，再把余数按小数部分降序逐个 +1，保证总和精确。
    let assigned = 0;
    for (const e of entries) {
      const raw = (totalWords * e.weight) / weightSum;
      e.target = Math.floor(raw);
      e.frac = raw - e.target;
      assigned += e.target;
    }
    let remainder = totalWords - assigned;
    const byFrac = entries.slice().sort((a, b) => (b.frac - a.frac) || (a.dateKey < b.dateKey ? -1 : 1));
    for (let i = 0; remainder > 0 && byFrac.length; i = (i + 1) % byFrac.length) {
      // 权重为 0 的日子（休息日）不补字，除非所有日子权重都为 0（已在上方拦截）。
      if (byFrac[i].weight <= 0 && byFrac.some(e => e.weight > 0)) continue;
      byFrac[i].target++;
      remainder--;
    }

    let cumulative = 0;
    const schedule = entries.map(e => {
      cumulative += e.target;
      return {
        dateKey: e.dateKey, weekday: e.weekday, label: e.label,
        isWeekend: e.isWeekend, target: e.target, cumulativeTarget: cumulative,
      };
    });

    return {
      title: typeof opts.title === "string" && opts.title.trim() ? opts.title.trim()
        : days + " 天写 " + fmt(totalWords) + " 字挑战",
      startKey,
      endKey: addDaysKey(startKey, days - 1),
      days,
      totalWords,
      weekendFactor,
      dailyAverage: round1(totalWords / days),
      schedule,
    };
  }

  /*
   * checkChallenge(plan, daily, todayKey)
   *   plan 为 challengePlan 的返回值，或原始参数 { days, totalWords, startKey, ... }（自动生成）。
   *   todayKey 非法返回 null；plan 非法时 challengePlan 的 RangeError 会向上抛。
   * 返回 {
   *   status: 'not-started'|'ahead'|'on-track'|'behind'|'completed'|'missed',
   *   statusText（中文）, isBehind, isAhead, isCompleted, isOver（已过结束日）,
   *   startKey, endKey, todayKey, totalWords,
   *   elapsedDays（含今天、封顶 days；未开始为 0）, remainingDays（含今天；已结束为 0）,
   *   expectedWords（截至今天应累计）, actualWords（计划期内截至今天实写，未来记录忽略）,
   *   diffWords（actual-expected，正=超前）, shortfallWords/catchUpWords（需补字数，落后时 >0）,
   *   remainingWords（距总目标还差）, todayTarget, todayWords,
   *   requiredPerDay（剩余天数含今天均摊，向上取整；已完成/已结束为 0 或 null 见下）,
   *   progressPercent（actual/totalWords，封顶 100）,
   * }
   * requiredPerDay：未开始时按全部天数均摊；进行中按含今天的剩余天数均摊；
   * 已结束未达标时为 null（无剩余天数可摊）。
   */
  function checkChallenge(plan, daily, todayKey) {
    if (!parseDateKey(todayKey)) return null;
    const p = plan && Array.isArray(plan.schedule) && parseDateKey(plan.startKey)
      ? plan
      : challengePlan(plan || {});
    const map = normalizeDaily(daily, null);
    const { startKey, endKey, totalWords } = p;
    const totalDays = p.schedule.length;

    const notStarted = todayKey < startKey;
    const isOver = todayKey > endKey;
    const effectiveEnd = isOver ? endKey : todayKey; // 实际统计截止日

    let actualWords = 0;
    if (!notStarted) {
      for (const e of p.schedule) {
        if (e.dateKey > effectiveEnd) break;
        actualWords += map.get(e.dateKey) || 0;
      }
    }
    let expectedWords = 0, elapsedDays = 0, todayTarget = 0;
    if (!notStarted) {
      for (const e of p.schedule) {
        if (e.dateKey > effectiveEnd) break;
        expectedWords = e.cumulativeTarget;
        elapsedDays++;
        if (e.dateKey === todayKey) todayTarget = e.target;
      }
    }
    const remainingDays = notStarted ? totalDays : Math.max(0, totalDays - elapsedDays + (isOver ? 0 : 1));
    const diffWords = actualWords - expectedWords;
    const remainingWords = Math.max(0, totalWords - actualWords);
    const isCompleted = actualWords >= totalWords;
    const isBehind = !notStarted && !isCompleted && diffWords < 0;
    const isAhead = !notStarted && diffWords > 0;

    let status, statusText;
    if (notStarted) { status = "not-started"; statusText = "挑战尚未开始"; }
    else if (isCompleted) { status = "completed"; statusText = isOver || todayKey === endKey ? "挑战完成" : "提前完成挑战"; }
    else if (isOver) { status = "missed"; statusText = "挑战已结束，未达成目标"; }
    else if (isBehind) { status = "behind"; statusText = "落后计划，需补 " + fmt(-diffWords) + " 字"; }
    else if (isAhead) { status = "ahead"; statusText = "超前计划 " + fmt(diffWords) + " 字"; }
    else { status = "on-track"; statusText = "与计划持平"; }

    return {
      status,
      statusText,
      isBehind,
      isAhead,
      isCompleted,
      isOver,
      startKey,
      endKey,
      todayKey,
      totalWords,
      totalDays,
      elapsedDays,
      remainingDays,
      expectedWords,
      actualWords,
      diffWords,
      shortfallWords: Math.max(0, -diffWords),
      catchUpWords: Math.max(0, -diffWords),
      remainingWords,
      todayTarget,
      todayWords: map.get(todayKey) || 0,
      requiredPerDay: isCompleted ? 0
        : remainingDays > 0 ? Math.ceil(remainingWords / remainingDays)
        : null,
      progressPercent: totalWords > 0 ? Math.min(100, round1((actualWords / totalWords) * 100)) : 0,
    };
  }

  return {
    ACHIEVEMENTS,
    evaluateAchievements,
    computeStats,
    weeklyReport,
    challengePlan,
    checkChallenge,
    parseDateKey,
    addDaysKey,
    weekdayOfKey,
  };
});
