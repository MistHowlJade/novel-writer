"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../planner-tools.js");
const {
  streakInfo, calendarMonth, goalForecast, backupStatus, reminderPlan, sprintStats,
  parseDateKey, addDaysKey,
} = tools;

/* ---------- 日期键工具 ---------- */

test("parseDateKey / addDaysKey：合法、非法与跨年", () => {
  assert.deepEqual(parseDateKey("2024-02-29").day, 29); // 闰年
  assert.equal(parseDateKey("2023-02-29"), null);       // 非闰年无 2/29
  assert.equal(parseDateKey("2026-02-30"), null);
  assert.equal(parseDateKey("2026-13-01"), null);
  assert.equal(parseDateKey("2026/12/11"), null);
  assert.equal(parseDateKey(null), null);
  assert.equal(addDaysKey("2025-12-31", 1), "2026-01-01");
  assert.equal(addDaysKey("2026-01-01", -1), "2025-12-31");
  assert.equal(addDaysKey("2024-02-28", 1), "2024-02-29");
  assert.equal(addDaysKey("bad", 1), null);
});

/* ---------- streakInfo ---------- */

test("streakInfo 跨年连续：今天已写", () => {
  const daily = {
    "2025-12-29": 1000, "2025-12-30": 1000, "2025-12-31": 1000,
    "2026-01-01": 1000, "2026-01-02": 500,
  };
  const r = streakInfo(daily, "2026-01-02", 1000);
  assert.equal(r.currentStreak, 5);
  assert.equal(r.longestStreak, 5);
  assert.equal(r.todayWords, 500);
  assert.equal(r.wroteToday, true);
  assert.equal(r.goalDays, 4);
});

test("streakInfo 跨月连续 + 今天未写不中断（从昨天起算）", () => {
  const daily = { "2026-11-29": 800, "2026-11-30": 800, "2026-12-01": 800 };
  const r = streakInfo(daily, "2026-12-02"); // 今天还没写
  assert.equal(r.currentStreak, 3);
  assert.equal(r.wroteToday, false);
  assert.equal(r.todayWords, 0);
});

test("streakInfo 今天昨天都没写则当前连续为 0，最长保留", () => {
  const daily = { "2026-12-01": 100, "2026-12-02": 100, "2026-12-03": 100, "2026-12-05": 100 };
  const r = streakInfo(daily, "2026-12-11");
  assert.equal(r.currentStreak, 0);
  assert.equal(r.longestStreak, 3);
});

test("streakInfo 近 7/30 天总字数、日均、达标天数", () => {
  const daily = {};
  // 2026-12-05..11 共 7 天各 1000；更早的 2026-11-20 写 3000（在 30 天内、7 天外）
  for (let i = 0; i < 7; i++) daily[addDaysKey("2026-12-11", -i)] = 1000;
  daily["2026-11-20"] = 3000;
  daily["2026-10-01"] = 9999; // 30 天外
  const r = streakInfo(daily, "2026-12-11", 1000);
  assert.deepEqual(r.last7, { days: 7, total: 7000, average: 1000, activeDays: 7, goalDays: 7 });
  assert.equal(r.last30.total, 10000);
  assert.equal(r.last30.average, 333.3);
  assert.equal(r.last30.activeDays, 8);
  assert.equal(r.last30.goalDays, 8);
  assert.equal(r.totalWords, 19999);
  assert.equal(r.currentStreak, 7);
});

test("streakInfo 无 goal 时 goalDays 为 null；未来日期与脏数据忽略", () => {
  const daily = {
    "2026-12-11": 100, "2026-12-12": 5000, // 未来，不计
    "not-a-date": 5000, "2026-12-10": -50, "2026-12-09": "abc",
  };
  const r = streakInfo(daily, "2026-12-11");
  assert.equal(r.currentStreak, 1); // 昨天是 0（负数归一），断开
  assert.equal(r.totalWords, 100);
  assert.equal(r.goalDays, null);
  assert.equal(r.last7.goalDays, null);
  // goal 也可传对象
  assert.equal(streakInfo(daily, "2026-12-11", { goal: 100 }).goalDays, 1);
});

test("streakInfo 空 daily 与非法 todayKey", () => {
  const r = streakInfo({}, "2026-12-11", 2000);
  assert.equal(r.currentStreak, 0);
  assert.equal(r.longestStreak, 0);
  assert.equal(r.last30.total, 0);
  assert.equal(streakInfo(null, "2026-12-11").totalWords, 0);
  assert.equal(streakInfo({ "2026-12-11": 100 }, "bad").currentStreak, 0);
});

/* ---------- calendarMonth ---------- */

test("calendarMonth 闰年 2 月：周一起始、填充格、29 天", () => {
  // 2024-02-01 是周四，网格应从周一 2024-01-29 开始，到周日 2024-03-03，共 5 周
  const daily = { "2024-02-29": 2000, "2024-01-29": 100, "2024-03-03": 300 };
  const r = calendarMonth(daily, 2024, 2, 2000, "2024-02-29");
  assert.equal(r.weeks.length, 5);
  assert.ok(r.weeks.every(w => w.length === 7));
  assert.equal(r.cells.length, 35);
  assert.equal(r.cells[0].dateKey, "2024-01-29");
  assert.equal(r.cells[0].weekday, 1); // 周一
  assert.equal(r.cells[0].inMonth, false);
  assert.equal(r.cells[0].words, 100);
  assert.equal(r.cells[34].dateKey, "2024-03-03");
  assert.equal(r.cells[34].weekday, 7); // 周日
  assert.equal(r.cells[34].inMonth, false);
  const inMonth = r.cells.filter(c => c.inMonth);
  assert.equal(inMonth.length, 29);
  assert.equal(inMonth[0].dateKey, "2024-02-01");
  assert.equal(inMonth[0].weekday, 4); // 周四
  const leap = inMonth[28];
  assert.equal(leap.dateKey, "2024-02-29");
  assert.equal(leap.isToday, true);
  assert.equal(leap.goalMet, true);
  assert.equal(leap.level, 3); // 恰好达标 -> 3
  // 本月汇总不含填充格字数
  assert.equal(r.totalWords, 2000);
  assert.equal(r.activeDays, 1);
  assert.equal(r.goalDays, 1);
  assert.equal(r.cells.filter(c => c.isToday).length, 1);
});

test("calendarMonth 非闰年 2 月 28 天；热力等级按 goal 分档", () => {
  const daily = {
    "2023-02-01": 0, "2023-02-02": 400, "2023-02-03": 1000,
    "2023-02-04": 1500, "2023-02-05": 2000, "2023-02-06": 3000,
  };
  const r = calendarMonth(daily, 2023, 2, { goal: 2000, todayKey: "2023-02-06" });
  assert.equal(r.cells.filter(c => c.inMonth).length, 28);
  const byKey = Object.fromEntries(r.cells.map(c => [c.dateKey, c]));
  assert.equal(byKey["2023-02-01"].level, 0);
  assert.equal(byKey["2023-02-02"].level, 1); // <50% goal
  assert.equal(byKey["2023-02-03"].level, 2); // 50%<=x<100%
  assert.equal(byKey["2023-02-04"].level, 2);
  assert.equal(byKey["2023-02-05"].level, 3); // 达标
  assert.equal(byKey["2023-02-06"].level, 4); // >=150%
  assert.equal(byKey["2023-02-06"].isToday, true);
});

test("calendarMonth 无 goal 时按固定字数分档，goalDays 为 null", () => {
  const daily = { "2026-12-01": 100, "2026-12-02": 600, "2026-12-03": 1500, "2026-12-04": 2500 };
  const r = calendarMonth(daily, 2026, 12);
  const byKey = Object.fromEntries(r.cells.map(c => [c.dateKey, c]));
  assert.deepEqual(
    ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map(k => byKey[k].level),
    [1, 2, 3, 4]
  );
  assert.equal(r.goalDays, null);
  assert.equal(r.cells.some(c => c.isToday), false); // 未传 todayKey
  assert.throws(() => calendarMonth({}, 2026, 13), RangeError);
  assert.throws(() => calendarMonth({}, 2026, 0), RangeError);
});

/* ---------- goalForecast ---------- */

test("goalForecast 近 7/14 天日均预测完稿（含跨年完稿日）", () => {
  const daily = {};
  for (let i = 0; i < 14; i++) daily[addDaysKey("2026-12-25", -i)] = 1000;
  const r = goalForecast(86000, 100000, daily, "2026-12-25");
  assert.equal(r.remainingWords, 14000);
  assert.equal(r.progressPercent, 86);
  assert.equal(r.done, false);
  assert.equal(r.last7.average, 1000);
  assert.equal(r.last7.daysNeeded, 14);
  assert.equal(r.last7.finishDateKey, "2027-01-07"); // 含今天共 14 天
  assert.equal(r.last14.daysNeeded, 14);
  // 主预测取近 14 天
  assert.equal(r.daysNeeded, 14);
  assert.equal(r.finishDateKey, "2027-01-07");
  assert.equal(r.reason, null);
});

test("goalForecast 近 7 天与近 14 天日均不同时分别给出", () => {
  const daily = {};
  for (let i = 0; i < 7; i++) daily[addDaysKey("2026-12-11", -i)] = 1000; // 近 7 天有、再往前没有
  const r = goalForecast(9000, 16000, daily, "2026-12-11");
  assert.equal(r.last7.average, 1000);
  assert.equal(r.last7.daysNeeded, 7);
  assert.equal(r.last7.finishDateKey, "2026-12-17");
  assert.equal(r.last14.average, 500);
  assert.equal(r.last14.daysNeeded, 14);
  assert.equal(r.last14.finishDateKey, "2026-12-24");
});

test("goalForecast 数据不足 / 日均 0 / 无目标时返回 null 与原因", () => {
  const noData = goalForecast(1000, 10000, {}, "2026-12-11");
  assert.equal(noData.daysNeeded, null);
  assert.equal(noData.finishDateKey, null);
  assert.equal(noData.reason, "no-data");
  assert.equal(noData.last7.reason, "no-data");

  const zero = goalForecast(1000, 10000, { "2026-12-11": 0, "2026-12-10": 0 }, "2026-12-11");
  assert.equal(zero.daysNeeded, null);
  assert.equal(zero.reason, "zero-average");

  // 很久以前写过、近 14 天没写，同样数据不足
  const stale = goalForecast(1000, 10000, { "2026-10-01": 5000 }, "2026-12-11");
  assert.equal(stale.reason, "no-data");

  const noTarget = goalForecast(1000, 0, { "2026-12-11": 1000 }, "2026-12-11");
  assert.equal(noTarget.daysNeeded, null);
  assert.equal(noTarget.reason, "no-target");
  assert.equal(noTarget.progress, null);
});

test("goalForecast 已完稿", () => {
  const r = goalForecast(120000, 100000, {}, "2026-12-11");
  assert.equal(r.done, true);
  assert.equal(r.remainingWords, 0);
  assert.equal(r.progress, 1);
  assert.equal(r.daysNeeded, 0);
  assert.equal(r.finishDateKey, "2026-12-11");
  assert.equal(r.reason, null);
});

/* ---------- backupStatus ---------- */

const NOW = new Date("2026-12-11T12:00:00Z").getTime();
const DAY = 24 * 60 * 60 * 1000;

test("backupStatus 从未备份", () => {
  for (const last of [null, undefined, "", "not-a-date"]) {
    const r = backupStatus(last, NOW);
    assert.equal(r.shouldRemind, true);
    assert.equal(r.level, "never");
    assert.equal(r.daysSinceBackup, null);
    assert.equal(r.overdueDays, null);
    assert.match(r.message, /尚未备份/);
  }
});

test("backupStatus 逾期：10 天前备份、周期 7 天", () => {
  const r = backupStatus(NOW - 10 * DAY, NOW, { wordsSinceBackup: 8000 });
  assert.equal(r.shouldRemind, true);
  assert.equal(r.level, "overdue");
  assert.equal(r.daysSinceBackup, 10);
  assert.equal(r.overdueDays, 3);
  assert.match(r.message, /逾期 3 天/);
  assert.match(r.message, /8000/);
});

test("backupStatus 恰好到期与未到期", () => {
  const due = backupStatus(NOW - 7 * DAY, NOW);
  assert.equal(due.shouldRemind, true);
  assert.equal(due.level, "due");
  assert.equal(due.overdueDays, 0);

  const ok = backupStatus(new Date(NOW - 3 * DAY), new Date(NOW)); // Date 入参
  assert.equal(ok.shouldRemind, false);
  assert.equal(ok.level, "ok");
  assert.equal(ok.daysSinceBackup, 3);
  assert.match(ok.message, /4 天后再备份/);
});

test("backupStatus 未到期但新写字数多则提前提醒；自定义周期", () => {
  const many = backupStatus(NOW - 2 * DAY, NOW, { wordsSinceBackup: 6000 });
  assert.equal(many.shouldRemind, true);
  assert.equal(many.reason, "many-words");

  const few = backupStatus(NOW - 2 * DAY, NOW, { wordsSinceBackup: 100 });
  assert.equal(few.shouldRemind, false);

  const custom = backupStatus(NOW - 5 * DAY, NOW, { intervalDays: 3 });
  assert.equal(custom.level, "overdue");
  assert.equal(custom.overdueDays, 2);

  // ISO 字符串入参；备份时间在未来按 0 天处理
  assert.equal(backupStatus("2026-12-11T12:00:00Z", NOW).daysSinceBackup, 0);
  assert.equal(backupStatus(NOW + DAY, NOW).shouldRemind, false);
});

/* ---------- reminderPlan ---------- */

const SETTINGS = { enabled: true, time: "21:00", goal: 2000 };
// 本地时间构造，避免时区影响「几点」的判断
const at = (h, m = 0) => new Date(2026, 11, 11, h, m);

test("reminderPlan 应提醒：已过时间、未达标、今天没提醒过", () => {
  const r = reminderPlan(SETTINGS, { "2026-12-11": 500 }, "2026-12-11", at(21, 30));
  assert.equal(r.shouldRemind, true);
  assert.equal(r.reason, "remind");
  assert.equal(r.todayWords, 500);
  assert.equal(r.remainingWords, 1500);
  assert.match(r.message, /还差 1500 字/);

  const zero = reminderPlan(SETTINGS, {}, "2026-12-11", at(22));
  assert.equal(zero.shouldRemind, true);
  assert.match(zero.message, /还没动笔/);
});

test("reminderPlan 各不提醒分支", () => {
  const daily = { "2026-12-11": 500 };
  assert.equal(
    reminderPlan({ ...SETTINGS, enabled: false }, daily, "2026-12-11", at(22)).reason,
    "disabled"
  );
  assert.equal(
    reminderPlan(SETTINGS, daily, "2026-12-11", at(20, 59)).reason,
    "before-time"
  );
  // 恰好到提醒时间应提醒
  assert.equal(reminderPlan(SETTINGS, daily, "2026-12-11", at(21, 0)).shouldRemind, true);
  assert.equal(
    reminderPlan(SETTINGS, { "2026-12-11": 2000 }, "2026-12-11", at(22)).reason,
    "goal-met"
  );
  assert.equal(
    reminderPlan({ ...SETTINGS, lastRemindedKey: "2026-12-11" }, daily, "2026-12-11", at(22)).reason,
    "already-reminded"
  );
  // 昨天提醒过不影响今天
  assert.equal(
    reminderPlan({ ...SETTINGS, lastRemindedKey: "2026-12-10" }, daily, "2026-12-11", at(22)).shouldRemind,
    true
  );
  assert.equal(
    reminderPlan({ enabled: true, time: "21:00", goal: 0 }, daily, "2026-12-11", at(22)).reason,
    "no-goal"
  );
  // 不提醒时 message 为 null
  assert.equal(reminderPlan(SETTINGS, daily, "2026-12-11", at(9)).message, null);
});

test("reminderPlan goal/lastRemindedKey 可经 options 传入；默认 goal 2000；非法 time 回退 21:00", () => {
  const r = reminderPlan(
    { enabled: true, time: "bad" }, { "2026-12-11": 100 }, "2026-12-11", at(21, 5),
    { goal: 1000, lastRemindedKey: "2026-12-10" }
  );
  assert.equal(r.time, "21:00");
  assert.equal(r.goal, 1000);
  assert.equal(r.shouldRemind, true);

  const def = reminderPlan({ enabled: true, time: "21:00" }, {}, "2026-12-11", at(22));
  assert.equal(def.goal, 2000);

  // dailyGoal 字段名也认
  const dg = reminderPlan(
    { enabled: true, time: "21:00", dailyGoal: 3000 },
    { "2026-12-11": 3000 }, "2026-12-11", at(22)
  );
  assert.equal(dg.reason, "goal-met");
});

/* ---------- sprintStats ---------- */

test("sprintStats 空数组与无效输入", () => {
  for (const input of [[], null, undefined, "x"]) {
    const r = sprintStats(input);
    assert.equal(r.count, 0);
    assert.equal(r.totalMinutes, 0);
    assert.equal(r.totalWords, 0);
    assert.equal(r.averageWordsPerMinute, 0);
    assert.equal(r.best, null);
    assert.equal(r.bestBySpeed, null);
  }
});

test("sprintStats 汇总、平均与最佳一场", () => {
  const r = sprintStats([
    { startedAt: "2026-12-11T20:00:00", minutes: 25, words: 1000 }, // 40 字/分
    { startedAt: "2026-12-11T21:00:00", minutes: 10, words: 600 },  // 60 字/分，速度最佳
    { startedAt: "2026-12-10T20:00:00", minutes: 30, words: 900 },  // 30 字/分
  ]);
  assert.equal(r.count, 3);
  assert.equal(r.totalMinutes, 65);
  assert.equal(r.totalWords, 2500);
  assert.equal(r.averageWordsPerMinute, 38.5); // 2500/65
  assert.equal(r.averageMinutes, 21.7);
  assert.equal(r.averageWords, 833.3);
  assert.equal(r.best.words, 1000);            // 字数最多
  assert.equal(r.best.index, 0);
  assert.equal(r.bestBySpeed.words, 600);      // 速度最快
  assert.equal(r.bestBySpeed.wordsPerMinute, 60);
});

test("sprintStats 跳过无效记录；最佳并列取速度高者", () => {
  const r = sprintStats([
    { startedAt: 1, minutes: 0, words: 9999 },     // minutes=0 跳过
    { startedAt: 2, minutes: "x", words: 100 },    // 非数字跳过
    null,
    { startedAt: 3, minutes: 20, words: 800 },     // 40 字/分
    { startedAt: 4, minutes: 10, words: 800 },     // 80 字/分，同字数速度高 -> 最佳
    { minutes: 5, words: -100 },                   // words 归一为 0，仍计数
  ]);
  assert.equal(r.count, 3);
  assert.equal(r.totalWords, 1600);
  assert.equal(r.best.startedAt, 4);
  assert.equal(r.bestBySpeed.startedAt, 4);
});
