"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../goal-tools.js");
const {
  ACHIEVEMENTS, evaluateAchievements, computeStats,
  weeklyReport, challengePlan, checkChallenge, weekdayOfKey,
} = tools;

/* ---------- 成就定义 ---------- */

test("ACHIEVEMENTS：至少 16 个，id 唯一，字段与 check/progress 齐全", () => {
  assert.ok(ACHIEVEMENTS.length >= 16);
  assert.equal(new Set(ACHIEVEMENTS.map(a => a.id)).size, ACHIEVEMENTS.length);
  for (const a of ACHIEVEMENTS) {
    assert.ok(a.id && a.name && a.desc && a.icon, a.id);
    assert.equal(typeof a.check, "function");
    assert.equal(typeof a.progress, "function");
    assert.equal(a.check({}), false, a.id + " 空 stats 不应解锁");
    assert.deepEqual(a.progress({}).current, 0);
    assert.ok(a.progress({}).target > 0);
  }
  const ids = ACHIEVEMENTS.map(a => a.id);
  for (const required of [
    "first-chapter", "words-10k", "words-100k", "words-1m",
    "streak-7", "streak-30", "daily-3000", "daily-5000", "daily-10000",
    "chapters-10", "chapters-50", "chapters-100",
    "sprint-10", "cards-20", "foreshadow-1",
  ]) assert.ok(ids.includes(required), "缺少成就 " + required);
});

test("成就 check/progress：阈值边界、进度封顶、缺字段容错、别名字段", () => {
  const byId = Object.fromEntries(ACHIEVEMENTS.map(a => [a.id, a]));
  assert.equal(byId["words-10k"].check({ totalWords: 9999 }), false);
  assert.equal(byId["words-10k"].check({ totalWords: 10000 }), true);
  assert.deepEqual(byId["words-10k"].progress({ totalWords: 2500 }),
    { current: 2500, target: 10000, percent: 25, remaining: 7500 });
  // 超额时 current 封顶、percent 封顶 100
  assert.deepEqual(byId["words-10k"].progress({ totalWords: 999999 }),
    { current: 10000, target: 10000, percent: 100, remaining: 0 });
  // 缺字段 / 非法值 / null stats 不抛错
  assert.equal(byId["streak-7"].check(null), false);
  assert.equal(byId["streak-7"].check({ longestStreak: "x", currentStreak: -3 }), false);
  // 连续天数取 current/longest 较大者
  assert.equal(byId["streak-7"].check({ currentStreak: 2, longestStreak: 7 }), true);
  // 别名字段
  assert.equal(byId["cards-20"].check({ notesCount: 20 }), true);
  assert.equal(byId["sprint-10"].check({ sprints: 10 }), true);
});

test("evaluateAchievements：新解锁、已解锁不重复报新、锁定带进度", () => {
  const stats = { totalWords: 12000, completedChapters: 1, longestStreak: 3 };
  const r1 = evaluateAchievements(stats, []);
  const newIds = r1.newlyUnlocked.map(a => a.id);
  assert.ok(newIds.includes("first-chapter"));
  assert.ok(newIds.includes("words-10k"));
  assert.ok(newIds.includes("streak-3"));
  assert.equal(r1.unlockedCount, r1.unlocked.length);
  assert.equal(r1.unlocked.length + r1.locked.length, r1.total);
  const locked100k = r1.locked.find(a => a.id === "words-100k");
  assert.equal(locked100k.progress.current, 12000);
  assert.equal(locked100k.progress.target, 100000);
  assert.equal(locked100k.unlocked, false);

  // 第二次评估（已持久化）不再算 newlyUnlocked
  const r2 = evaluateAchievements(stats, newIds);
  assert.equal(r2.newlyUnlocked.length, 0);
  assert.equal(r2.unlockedCount, r1.unlockedCount);

  // unlockedIds 支持 Set 与对象映射，未知 id 忽略
  assert.equal(evaluateAchievements(stats, new Set(newIds)).newlyUnlocked.length, 0);
  assert.equal(evaluateAchievements(stats, { "words-10k": 123, "不存在的": true }).newlyUnlocked
    .some(a => a.id === "words-10k"), false);
});

test("evaluateAchievements：stats 回落时已解锁成就保留，空输入全锁定", () => {
  const r = evaluateAchievements({ totalWords: 0 }, ["words-10k"]);
  assert.ok(r.unlocked.some(a => a.id === "words-10k" && a.newlyUnlocked === false));
  assert.equal(r.newlyUnlocked.length, 0);

  const empty = evaluateAchievements(null, null);
  assert.equal(empty.unlockedCount, 0);
  assert.equal(empty.locked.length, empty.total);
  assert.equal(empty.percent, 0);
});

/* ---------- computeStats ---------- */

test("computeStats：总字数/完成章/设定卡/冲刺，回收站与已删作品排除", () => {
  const state = {
    novels: [
      {
        title: "甲", status: "连载中", dailyGoal: 2000, targetWords: 10,
        chapters: [
          { title: "一", content: "你好 世界", status: "done" },      // 4 字
          { title: "二", content: "abc def", status: "draft" },        // 6 字
          { title: "删", content: "回收站里的一大段文字", status: "done", trashed: true },
        ],
        notes: [
          { type: "人物", title: "林晚", content: "" },
          { type: "世界观", title: "九州", content: "" },
          { type: "人物", title: "沈舟", content: "" },
        ],
        foreshadows: [{ status: "已回收" }, { status: "open" }, { resolved: true }],
      },
      {
        title: "乙", status: "已完结", dailyGoal: 3000, targetWords: 100000,
        chapters: [{ title: "一", content: "完", status: "完成" }],
        notes: [],
      },
      { title: "已删书", trashed: true, chapters: [{ content: "不该计入", status: "done" }], notes: [{ type: "人物" }] },
    ],
    daily: { "2026-12-09": 1000, "2026-12-10": 3500, "2026-12-11": 2000 },
    sprintSessions: [
      { startedAt: 1, minutes: 25, words: 800 },
      { startedAt: 2, minutes: 15, words: 1200 },
      null,
    ],
  };
  const s = computeStats(state, "2026-12-11"); // 周五
  assert.equal(s.totalWords, 11);            // 4 + 6 + 1，回收站/已删书不计
  assert.equal(s.chapterCount, 3);
  assert.equal(s.completedChapters, 2);      // done + 完成，回收站的 done 不计
  assert.equal(s.novelCount, 2);
  assert.equal(s.finishedNovels, 1);
  assert.equal(s.targetReachedNovels, 1);    // 甲 10 字达到 targetWords=10
  assert.equal(s.settingCardCount, 3);
  assert.equal(s.characterCardCount, 2);
  assert.equal(s.dailyGoal, 3000);           // 各作品最大值
  assert.equal(s.foreshadowTotal, 3);
  assert.equal(s.foreshadowResolved, 2);
  assert.equal(s.sprintCount, 2);
  assert.equal(s.sprintWords, 2000);
  assert.equal(s.sprintMinutes, 40);
  assert.equal(s.bestSprintWords, 1200);
  // daily 相关
  assert.equal(s.todayWords, 2000);
  assert.equal(s.dailyTotalWords, 6500);
  assert.equal(s.bestDayWords, 3500);
  assert.equal(s.bestDayKey, "2026-12-10");
  assert.equal(s.activeDays, 3);
  assert.equal(s.currentStreak, 3);
  assert.equal(s.longestStreak, 3);
  assert.equal(s.goalDays, 1);               // 仅 3500 >= 3000
});

test("computeStats：连续天数（今天未写不中断/断档清零）、未来与非法 daily 忽略", () => {
  const daily = {
    "2026-12-01": 100, "2026-12-02": 100, "2026-12-03": 100, // 连续 3
    "2026-12-05": 100, "2026-12-06": 100,                      // 连续 2
    "2026-12-20": 99999,                                       // 未来，忽略
    "2026-13-01": 500, "bad": 500, "2026-12-07": -50,          // 非法/负数
  };
  const s = computeStats({ novels: [], daily, sprintSessions: [] }, "2026-12-07");
  assert.equal(s.currentStreak, 2);   // 今天 0 字，从昨天起算
  assert.equal(s.longestStreak, 3);
  assert.equal(s.activeDays, 5);
  assert.equal(s.bestDayWords, 100);
  assert.equal(s.dailyTotalWords, 500);

  const stale = computeStats({ daily }, "2026-12-10"); // 昨天前天都没写
  assert.equal(stale.currentStreak, 0);
  assert.equal(stale.longestStreak, 3);
});

test("computeStats：空/非法输入容错，novels 对象映射，伏笔计数直给", () => {
  const empty = computeStats(null, "2026-12-11");
  assert.equal(empty.totalWords, 0);
  assert.equal(empty.bestDayKey, null);
  assert.equal(empty.completedChapters, 0);

  const badToday = computeStats({ daily: { "2026-12-11": 500 } }, "不是日期");
  assert.equal(badToday.todayWords, 0);
  assert.equal(badToday.dailyTotalWords, 0);

  const mapped = computeStats({
    novels: { a: { chapters: [{ content: "一二三", status: "done" }], notes: [] } },
    foreshadowResolved: 4,
  }, "2026-12-11");
  assert.equal(mapped.totalWords, 3);
  assert.equal(mapped.foreshadowResolved, 4);
  assert.equal(mapped.foreshadowTotal, 4);
});

test("computeStats + evaluateAchievements 联动：写满一章解锁首章成就", () => {
  const state = {
    novels: [{ chapters: [{ content: "正文", status: "done" }], notes: [] }],
    daily: { "2026-12-11": 3000 },
    sprintSessions: [{ minutes: 25, words: 500 }],
  };
  const r = evaluateAchievements(computeStats(state, "2026-12-11"), []);
  const ids = r.newlyUnlocked.map(a => a.id);
  assert.ok(ids.includes("first-chapter"));
  assert.ok(ids.includes("daily-3000"));
  assert.ok(ids.includes("sprint-first"));
});

/* ---------- weeklyReport ---------- */

test("weeklyReport：周一起算、本周汇总/达标/最佳一天/与上周对比/文案", () => {
  // 2026-12-07 周一 … 12-13 周日；今天 12-11 周五
  const daily = {
    // 上周（11-30 周一 … 12-06 周日）共 5000
    "2026-11-30": 2000, "2026-12-02": 3000,
    // 本周
    "2026-12-07": 2000, "2026-12-08": 0, "2026-12-09": 4000, "2026-12-11": 1000,
    "2026-12-13": 9999, // 本周未来（周日），应忽略
  };
  const r = weeklyReport(daily, "2026-12-11", 2000);
  assert.equal(r.weekStart, "2026-12-07");
  assert.equal(r.weekEnd, "2026-12-13");
  assert.equal(r.days.length, 7);
  assert.equal(r.days[0].label, "周一");
  assert.equal(r.days[4].isToday, true);
  assert.equal(r.days[6].isFuture, true);
  assert.equal(r.days[6].words, 0);
  assert.equal(r.totalWords, 7000);
  assert.equal(r.activeDays, 3);
  assert.equal(r.goalDays, 2);            // 2000、4000 达标
  assert.equal(r.elapsedDays, 5);
  assert.equal(r.dailyAverage, 1400);     // 7000 / 5
  assert.equal(r.averageAllWeek, 1000);   // 7000 / 7
  assert.deepEqual(r.bestDay, { dateKey: "2026-12-09", weekday: 3, label: "周三", words: 4000 });
  assert.equal(r.previousWeek.weekStart, "2026-11-30");
  assert.equal(r.previousWeek.totalWords, 5000);
  assert.equal(r.changeWords, 2000);
  assert.equal(r.changePercent, 40);
  assert.match(r.text, /本周（12月7日—12月13日）共写 7,000 字/);
  assert.match(r.text, /达标 2 天/);
  assert.match(r.text, /最佳一天是周三/);
  assert.match(r.text, /比上周多写 2,000 字（\+40%）/);
});

test("weeklyReport 跨周/跨年：周日归入当周、周一开启新周、上周为 0", () => {
  // 2026-01-04 周日，属于 2025-12-29（周一）开始的一周
  const sunday = weeklyReport({ "2025-12-31": 1000, "2026-01-04": 500 }, "2026-01-04");
  assert.equal(sunday.weekStart, "2025-12-29");
  assert.equal(sunday.weekEnd, "2026-01-04");
  assert.equal(sunday.totalWords, 1500);
  assert.equal(sunday.elapsedDays, 7);
  assert.equal(sunday.goalDays, null);    // 无 goal
  assert.equal(sunday.changePercent, null); // 上周 0、本周 >0 无从对比
  assert.match(sunday.text, /新的起点/);

  // 次日周一是新的一周，上周即上面那周
  const monday = weeklyReport({ "2025-12-31": 1000, "2026-01-04": 500, "2026-01-05": 300 }, "2026-01-05");
  assert.equal(monday.weekStart, "2026-01-05");
  assert.equal(monday.totalWords, 300);
  assert.equal(monday.previousWeek.totalWords, 1500);
  assert.equal(monday.changePercent, -80);
  assert.match(monday.text, /比上周少写/);
});

test("weeklyReport：空周、goal 对象形式、非法 todayKey 返回 null", () => {
  const r = weeklyReport({}, "2026-12-07", { goal: 2000 }); // 周一
  assert.equal(r.totalWords, 0);
  assert.equal(r.bestDay, null);
  assert.equal(r.changePercent, 0);
  assert.match(r.text, /还没动笔/);
  assert.equal(weeklyReport({}, "2026-02-30"), null);
  assert.equal(weeklyReport(null, null), null);
  assert.equal(weekdayOfKey("2026-12-13"), 7);
  assert.equal(weekdayOfKey("bad"), null);
});

/* ---------- challengePlan / checkChallenge ---------- */

test("challengePlan：30 天 10 万字均分，总和精确、日期连续", () => {
  const plan = challengePlan({ days: 30, totalWords: 100000, startKey: "2026-12-07" });
  assert.equal(plan.startKey, "2026-12-07");
  assert.equal(plan.endKey, "2027-01-05");
  assert.equal(plan.schedule.length, 30);
  assert.equal(plan.schedule.reduce((s, e) => s + e.target, 0), 100000);
  assert.equal(plan.schedule[29].cumulativeTarget, 100000);
  // 100000/30 = 3333.33…，每日 3333 或 3334
  for (const e of plan.schedule) assert.ok(e.target === 3333 || e.target === 3334);
  assert.match(plan.title, /30 天写 100,000 字/);
});

test("challengePlan：周末差异化（减半/休息），总和仍精确", () => {
  // 2026-12-07 周一开始 7 天：5 个工作日 + 周六周日
  const half = challengePlan({ days: 7, totalWords: 6000, startKey: "2026-12-07", weekendFactor: 0.5 });
  const weekdayTargets = half.schedule.filter(e => !e.isWeekend).map(e => e.target);
  const weekendTargets = half.schedule.filter(e => e.isWeekend).map(e => e.target);
  assert.equal(half.schedule.reduce((s, e) => s + e.target, 0), 6000);
  // 权重和 = 5 + 2*0.5 = 6，工作日 1000、周末 500
  assert.deepEqual(weekdayTargets, [1000, 1000, 1000, 1000, 1000]);
  assert.deepEqual(weekendTargets, [500, 500]);

  const rest = challengePlan({ days: 7, totalWords: 5000, startKey: "2026-12-07", weekendFactor: 0 });
  assert.deepEqual(rest.schedule.filter(e => e.isWeekend).map(e => e.target), [0, 0]);
  assert.equal(rest.schedule.reduce((s, e) => s + e.target, 0), 5000);

  // weights 显式形式
  const weighted = challengePlan({ days: 7, totalWords: 9000, startKey: "2026-12-07", weights: { weekday: 1, weekend: 2 } });
  assert.equal(weighted.schedule.reduce((s, e) => s + e.target, 0), 9000);
  assert.ok(weighted.schedule[5].target > weighted.schedule[0].target);
});

test("challengePlan：参数非法抛 RangeError", () => {
  assert.throws(() => challengePlan({ days: 0, totalWords: 1000, startKey: "2026-12-07" }), RangeError);
  assert.throws(() => challengePlan({ days: 30, totalWords: 0, startKey: "2026-12-07" }), RangeError);
  assert.throws(() => challengePlan({ days: 30, totalWords: 1000, startKey: "2026-02-30" }), RangeError);
  assert.throws(() => challengePlan(null), RangeError);
  assert.throws(
    () => challengePlan({ days: 7, totalWords: 1000, startKey: "2026-12-07", weights: { weekday: 0, weekend: 0 } }),
    RangeError);
});

test("checkChallenge：落后判断、需补字数、剩余均摊", () => {
  const plan = challengePlan({ days: 10, totalWords: 10000, startKey: "2026-12-07" }); // 每天 1000
  // 第 3 天（12-09）：应累计 3000，实写 1000+500+0=1500
  const r = checkChallenge(plan, { "2026-12-07": 1000, "2026-12-08": 500 }, "2026-12-09");
  assert.equal(r.status, "behind");
  assert.equal(r.isBehind, true);
  assert.equal(r.expectedWords, 3000);
  assert.equal(r.actualWords, 1500);
  assert.equal(r.diffWords, -1500);
  assert.equal(r.shortfallWords, 1500);
  assert.equal(r.catchUpWords, 1500);
  assert.equal(r.remainingWords, 8500);
  assert.equal(r.elapsedDays, 3);
  assert.equal(r.remainingDays, 8);              // 含今天
  assert.equal(r.requiredPerDay, 1063);          // ceil(8500/8)
  assert.equal(r.todayTarget, 1000);
  assert.equal(r.progressPercent, 15);
  assert.match(r.statusText, /落后计划，需补 1,500 字/);
});

test("checkChallenge：超前/持平/提前完成/未开始/结束未达标", () => {
  const plan = challengePlan({ days: 10, totalWords: 10000, startKey: "2026-12-07" });

  const ahead = checkChallenge(plan, { "2026-12-07": 2500 }, "2026-12-07");
  assert.equal(ahead.status, "ahead");
  assert.equal(ahead.isAhead, true);
  assert.equal(ahead.diffWords, 1500);
  assert.equal(ahead.shortfallWords, 0);

  const even = checkChallenge(plan, { "2026-12-07": 1000, "2026-12-08": 1000 }, "2026-12-08");
  assert.equal(even.status, "on-track");
  assert.equal(even.diffWords, 0);

  const done = checkChallenge(plan, { "2026-12-07": 10000 }, "2026-12-07");
  assert.equal(done.status, "completed");
  assert.equal(done.isCompleted, true);
  assert.equal(done.remainingWords, 0);
  assert.equal(done.requiredPerDay, 0);
  assert.equal(done.progressPercent, 100);
  assert.match(done.statusText, /提前完成/);

  const notStarted = checkChallenge(plan, {}, "2026-12-01");
  assert.equal(notStarted.status, "not-started");
  assert.equal(notStarted.elapsedDays, 0);
  assert.equal(notStarted.remainingDays, 10);
  assert.equal(notStarted.requiredPerDay, 1000);
  assert.equal(notStarted.actualWords, 0);

  // 计划外（开始前/结束后/未来）的 daily 不计入实写
  const missed = checkChallenge(plan,
    { "2026-12-01": 99999, "2026-12-07": 3000, "2026-12-20": 99999 }, "2026-12-20");
  assert.equal(missed.status, "missed");
  assert.equal(missed.isOver, true);
  assert.equal(missed.actualWords, 3000);
  assert.equal(missed.expectedWords, 10000);
  assert.equal(missed.shortfallWords, 7000);
  assert.equal(missed.remainingDays, 0);
  assert.equal(missed.requiredPerDay, null);
});

test("checkChallenge：接受原始参数自动建计划，非法 todayKey 返回 null", () => {
  const r = checkChallenge(
    { days: 7, totalWords: 7000, startKey: "2026-12-07" },
    { "2026-12-07": 500 }, "2026-12-07");
  assert.equal(r.status, "behind");
  assert.equal(r.shortfallWords, 500);
  assert.equal(checkChallenge({ days: 7, totalWords: 7000, startKey: "2026-12-07" }, {}, "bad"), null);
});
