"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../report-tools.js");
const {
  writingReport, reportText, buildIcs, publishPlanToIcs, monthlySummary,
  normalizeDailyByNovel, addDaysKey,
} = tools;

// ICS 展开折行（去掉 CRLF + 单空格），便于断言逻辑行。
function unfold(ics) { return ics.replace(/\r\n /g, ""); }

/* ---------- writingReport：周报汇总 ---------- */

const NOVELS = [
  { id: "n1", title: "雾海长明" },
  { id: "n2", title: "山外山" },
];
const BY_NOVEL = {
  n1: {
    "2026-11-30": 7000, // 上一周期
    "2026-12-06": 1000, "2026-12-07": 2000, "2026-12-09": 3000,
    "2026-12-10": 4000, "2026-12-11": 1000, "2026-12-12": 1000,
  },
  n2: { "2026-12-05": 3000, "2026-12-08": 500, "2026-12-10": 1000 },
  gone: { "2026-12-12": 500 }, // novels 中查不到 -> 已删除作品
};

test("writingReport 周报：总字数/动笔/最高产/每日序列/日均", () => {
  const r = writingReport(BY_NOVEL, NOVELS, { days: 7, today: "2026-12-12" });
  assert.equal(r.days, 7);
  assert.equal(r.startDate, "2026-12-06");
  assert.equal(r.endDate, "2026-12-12");
  assert.equal(r.totalWords, 14000);
  assert.equal(r.activeDays, 7);
  assert.deepEqual(r.bestDay, { date: "2026-12-10", weekday: 4, weekdayLabel: "周四", words: 5000 });
  assert.equal(r.longestStreak, 7);
  assert.equal(r.daily.length, 7);
  assert.deepEqual(r.daily.map(d => d.words), [1000, 2000, 500, 3000, 5000, 1000, 1500]);
  assert.equal(r.daily[0].weekdayLabel, "周日"); // 2026-12-06 周日
  assert.equal(r.averagePerDay, 2000);
  assert.equal(r.averagePerActiveDay, 2000);
});

test("writingReport 各书占比：降序、share 0~1、查不到书名为已删除作品", () => {
  const r = writingReport(BY_NOVEL, NOVELS, { today: "2026-12-12" }); // days 缺省 7
  assert.deepEqual(r.byNovel, [
    { novelId: "n1", title: "雾海长明", words: 12000, share: 0.8571 },
    { novelId: "n2", title: "山外山", words: 1500, share: 0.1071 },
    { novelId: "gone", title: "已删除作品", words: 500, share: 0.0357 },
  ]);
  const shareSum = r.byNovel.reduce((s, e) => s + e.share, 0);
  assert.ok(Math.abs(shareSum - 1) < 0.001);
});

test("writingReport 环比：与前一个等长区间比较", () => {
  const r = writingReport(BY_NOVEL, NOVELS, { days: 7, today: "2026-12-12" });
  assert.equal(r.comparison.prevStartDate, "2026-11-29");
  assert.equal(r.comparison.prevEndDate, "2026-12-05");
  assert.equal(r.prevWords, 10000);
  assert.equal(r.changeWords, 4000);
  assert.equal(r.changePercent, 40);
});

test("writingReport 环比：前区间为 0 时 percent 为 null", () => {
  const r = writingReport({ "2026-12-12": 1000 }, null, { days: 7, today: "2026-12-12" });
  assert.equal(r.prevWords, 0);
  assert.equal(r.changeWords, 1000);
  assert.equal(r.changePercent, null);
  // 两区间都为 0 时同样为 null（口径：前区间 0 无从计算）。
  const empty = writingReport({}, null, { days: 7, today: "2026-12-12" });
  assert.equal(empty.changePercent, null);
  assert.equal(empty.bestDay, null);
  assert.deepEqual(empty.byNovel, []);
});

test("writingReport 月报（30 天）：区间边界与上一周期边界", () => {
  const daily = {
    "2026-10-13": 9999, // 上一周期之前，不计
    "2026-11-12": 2000, // 上一周期末日
    "2026-11-13": 3000, // 本区间首日
    "2026-12-12": 3000, // 今天
    "2026-12-13": 8888, // 未来，不计
  };
  const r = writingReport(daily, null, { days: 30, today: "2026-12-12" });
  assert.equal(r.startDate, "2026-11-13");
  assert.equal(r.daily.length, 30);
  assert.equal(r.daily[0].date, "2026-11-13");
  assert.equal(r.daily[29].date, "2026-12-12");
  assert.equal(r.totalWords, 6000);
  assert.equal(r.activeDays, 2);
  assert.equal(r.prevWords, 2000);
  assert.equal(r.changePercent, 200);
  assert.equal(r.averagePerDay, 200);
  assert.equal(r.averagePerActiveDay, 3000);
});

test("writingReport 扁平记录（state.daily 形态）：归入全部作品一桶", () => {
  const r = writingReport(
    { "2026-12-11": 1500, "2026-12-12": 500 }, NOVELS, { today: "2026-12-12" });
  assert.equal(r.totalWords, 2000);
  assert.deepEqual(r.byNovel, [
    { novelId: null, title: "全部作品", words: 2000, share: 1 },
  ]);
  // 每日序列含 0 的日子
  assert.deepEqual(r.daily.map(d => d.words), [0, 0, 0, 0, 0, 1500, 500]);
});

test("writingReport 连续天数只算区间内，不跨边界外延", () => {
  // 12-03..12-08 连续 6 天，但区间从 12-06 起，区间内最长只有 3 天。
  const daily = {};
  for (const d of ["03", "04", "05", "06", "07", "08"]) daily["2026-12-" + d] = 100;
  daily["2026-12-10"] = 100;
  daily["2026-12-11"] = 100;
  const r = writingReport(daily, null, { days: 7, today: "2026-12-12" });
  assert.equal(r.longestStreak, 3);
  assert.equal(r.activeDays, 5);
});

test("writingReport 跨年区间与注入 today（TZ 无关，本地年月日构造）", () => {
  const r = writingReport(
    { "2025-12-31": 800, "2026-01-01": 900 }, null, { days: 3, today: "2026-01-01" });
  assert.deepEqual(r.daily.map(d => d.date), ["2025-12-30", "2025-12-31", "2026-01-01"]);
  assert.equal(r.daily[1].weekdayLabel, "周三"); // 2025-12-31 周三
  assert.equal(addDaysKey("2025-12-31", 1), "2026-01-01");
  assert.equal(addDaysKey("2024-02-28", 1), "2024-02-29");
});

test("normalizeDailyByNovel：按书/扁平/混传归一，非法条目忽略", () => {
  assert.deepEqual(
    normalizeDailyByNovel({ n1: { "2026-12-01": 100.9, bad: 5 }, "2026-12-02": -3, junk: 7 }),
    { n1: { "2026-12-01": 100 }, "": { "2026-12-02": 0 } });
  assert.deepEqual(normalizeDailyByNovel(null), {});
  assert.deepEqual(normalizeDailyByNovel([1, 2]), {});
});

/* ---------- reportText ---------- */

test("reportText 周报文本关键行", () => {
  const text = reportText(writingReport(BY_NOVEL, NOVELS, { today: "2026-12-12" }));
  const lines = text.split("\n");
  assert.equal(lines[0], "写作周报");
  assert.ok(text.includes("区间：2026-12-06 至 2026-12-12（共 7 天）"));
  assert.ok(text.includes("总字数：14,000 字"));
  assert.ok(text.includes("动笔天数：7 天"));
  assert.ok(text.includes("最高产：2026-12-10（周四） 5,000 字"));
  assert.ok(text.includes("最长连续动笔：7 天"));
  assert.ok(text.includes("环比：较上一周期多写 4,000 字（+40%，上一周期 10,000 字）"));
  assert.ok(text.includes("- 《雾海长明》：12,000 字（85.7%）"));
  assert.ok(text.includes("- 《已删除作品》：500 字（3.6%）"));
});

test("reportText 月报标题与环比无记录文案", () => {
  const monthly = reportText(writingReport(
    { "2026-12-12": 1000 }, null, { days: 30, today: "2026-12-12" }));
  assert.equal(monthly.split("\n")[0], "写作月报");
  assert.ok(monthly.includes("环比：上一周期无记录，无法计算环比"));
  assert.ok(monthly.includes("- 《全部作品》：1,000 字（100%）"));
  assert.equal(reportText(null), "");
  assert.equal(reportText("x"), "");
});

/* ---------- buildIcs ---------- */

const NOW = new Date(Date.UTC(2026, 11, 12, 1, 2, 3));

test("buildIcs 基本结构：VCALENDAR 头、全天事件、DTSTAMP 注入、CRLF", () => {
  const ics = buildIcs([{ date: "2026-12-15", title: "交稿" }], { now: NOW });
  const flat = unfold(ics);
  assert.ok(flat.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
  assert.ok(flat.includes("PRODID:-//Mojian//Novel Writer//ZH-CN"));
  assert.ok(flat.includes("CALSCALE:GREGORIAN"));
  assert.ok(flat.includes("DTSTAMP:20261212T010203Z"));
  assert.ok(flat.includes("DTSTART;VALUE=DATE:20261215"));
  assert.ok(flat.includes("DTEND;VALUE=DATE:20261216"));
  assert.ok(flat.includes("SUMMARY:交稿"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  // 行尾一律 CRLF，无裸 LF / CR。
  assert.ok(!/(^|[^\r])\n/.test(ics));
  assert.ok(!/\r(?!\n)/.test(ics));
});

test("buildIcs DTEND 跨月/跨年/闰年正确", () => {
  const ics = unfold(buildIcs([
    { date: "2026-01-31", title: "跨月" },
    { date: "2025-12-31", title: "跨年" },
    { date: "2024-02-28", title: "闰年" },
  ], { now: NOW }));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20260131\r\nDTEND;VALUE=DATE:20260201"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20251231\r\nDTEND;VALUE=DATE:20260101"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20240228\r\nDTEND;VALUE=DATE:20240229"));
});

test("buildIcs 文本转义：逗号/分号/反斜杠/换行", () => {
  const ics = unfold(buildIcs([{
    date: "2026-12-15",
    title: "a,b;c\\d",
    description: "第一行\n第二行,含逗号;含分号",
  }], { now: NOW }));
  assert.ok(ics.includes("SUMMARY:a\\,b\\;c\\\\d"));
  assert.ok(ics.includes("DESCRIPTION:第一行\\n第二行\\,含逗号\\;含分号"));
});

test("buildIcs 折行：中文长标题每行 ≤75 字节且不切碎多字节", () => {
  const title = "雾".repeat(60) + "，长标题测试".repeat(10);
  const ics = buildIcs([{ date: "2026-12-15", title, description: "述".repeat(80) }], { now: NOW });
  for (const line of ics.split("\r\n")) {
    assert.ok(Buffer.byteLength(line, "utf8") <= 75, "行超 75 字节：" + line);
    assert.ok(!line.includes("\uFFFD"));
  }
  // 续行以单空格开头；展开后与原逻辑行一致。
  assert.ok(ics.includes("\r\n "));
  assert.ok(unfold(ics).includes("SUMMARY:" + title.replace(/,/g, "\\,")));
  assert.ok(unfold(ics).includes("DESCRIPTION:" + "述".repeat(80)));
});

test("buildIcs UID 稳定：同日期+标题同 UID，不同标题不同 UID，显式 UID 保留", () => {
  const a = buildIcs([{ date: "2026-12-15", title: "交稿" }], { now: NOW });
  const b = buildIcs([{ date: "2026-12-15", title: "交稿" }], { now: new Date(0) });
  const uidOf = ics => unfold(ics).match(/^UID:(.+)$/m)[1];
  assert.equal(uidOf(a), uidOf(b));
  assert.match(uidOf(a), /^mojian-[0-9a-f]{8}@mojian\.local$/);
  const c = buildIcs([{ date: "2026-12-15", title: "改稿" }], { now: NOW });
  assert.notEqual(uidOf(a), uidOf(c));
  const d = buildIcs([{ date: "2026-12-15", title: "交稿", uid: "my-id@x" }], { now: NOW });
  assert.equal(uidOf(d), "my-id@x");
});

test("buildIcs 非法条目跳过、空输入仍是合法 VCALENDAR", () => {
  const ics = buildIcs([
    null, "x", { date: "2026-02-30", title: "不存在" }, { title: "无日期" },
    { date: "2026-12-15" }, // 无标题 -> 未命名事件
  ], { now: NOW });
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.ok(unfold(ics).includes("SUMMARY:未命名事件"));
  const empty = buildIcs(null, { now: NOW });
  assert.ok(!empty.includes("VEVENT"));
  assert.ok(empty.includes("BEGIN:VCALENDAR"));
});

/* ---------- publishPlanToIcs ---------- */

const SCHEDULE = [
  { date: "2026-12-13", weekdayLabel: "周日", isPublishDay: true, titles: ["第一章 雾起", "第二章 入山"], count: 2, remainingStockpile: 5 },
  { date: "2026-12-14", weekdayLabel: "周一", isPublishDay: false, titles: [], count: 0, remainingStockpile: 5 },
  { date: "2026-12-15", weekdayLabel: "周二", isPublishDay: true, titles: [], count: 0, remainingStockpile: 5 }, // 发布日但无存稿
  { date: "2026-12-16", weekdayLabel: "周三", isPublishDay: true, titles: ["第三章 夜谈"], count: 1, remainingStockpile: 4 },
];

test("publishPlanToIcs 只含发布日且 count>0，标题/剩余存稿/文件名", () => {
  const { ics, eventCount, fileName } = publishPlanToIcs(SCHEDULE, "雾海长明", { now: NOW });
  assert.equal(eventCount, 2);
  assert.equal(fileName, "雾海长明-发布计划.ics");
  const flat = unfold(ics);
  assert.ok(flat.includes("SUMMARY:《雾海长明》更新 2 章：第一章 雾起、第二章 入山"));
  assert.ok(flat.includes("SUMMARY:《雾海长明》更新 1 章：第三章 夜谈"));
  assert.ok(flat.includes("剩余存稿：5 章（当日发完后）"));
  assert.ok(flat.includes("X-WR-CALNAME:《雾海长明》发布计划"));
  assert.ok(!flat.includes("DTSTART;VALUE=DATE:20261214")); // 非发布日
  assert.ok(!flat.includes("DTSTART;VALUE=DATE:20261215")); // 发布日但 count=0
});

test("publishPlanToIcs 接受 stockpilePlan 结果对象、长标题截断、非法输入", () => {
  const wrapped = publishPlanToIcs({ schedule: SCHEDULE }, "《雾海长明》", { now: NOW });
  assert.equal(wrapped.eventCount, 2); // 书名自带书名号不重复包裹
  assert.ok(unfold(wrapped.ics).includes("SUMMARY:《雾海长明》更新 2 章"));

  const long = publishPlanToIcs(
    [{ date: "2026-12-13", isPublishDay: true, titles: ["很长的章节名".repeat(20)], count: 1 }],
    "雾海长明", { now: NOW, maxTitleLength: 20 });
  const summary = unfold(long.ics).match(/^SUMMARY:(.+)$/m)[1];
  assert.equal([...summary].length, 20);
  assert.ok(summary.endsWith("…"));

  const empty = publishPlanToIcs(null, null, { now: NOW });
  assert.equal(empty.eventCount, 0);
  assert.equal(empty.fileName, "未命名作品-发布计划.ics");
  assert.ok(!empty.ics.includes("VEVENT"));
});

/* ---------- monthlySummary ---------- */

test("monthlySummary 当月汇总：未来记录忽略、与上月环比、三种日均", () => {
  const daily = {
    "2026-11-15": 3000, "2026-11-16": 1000, // 上月 4000
    "2026-12-01": 1000, "2026-12-02": 2000, "2026-12-12": 3000,
    "2026-12-20": 9999, // 本月未来日，忽略
  };
  const r = monthlySummary(daily, 2026, 12, { today: "2026-12-12" });
  assert.equal(r.daysInMonth, 31);
  assert.equal(r.elapsedDays, 12);
  assert.equal(r.totalWords, 6000);
  assert.equal(r.activeDays, 3);
  assert.deepEqual(r.bestDay.date, "2026-12-12");
  assert.equal(r.averagePerDay, 500);               // 按已过 12 天
  assert.equal(r.averagePerCalendarDay, 193.5);     // 按全月 31 天
  assert.equal(r.averagePerActiveDay, 2000);        // 按动笔 3 天
  assert.deepEqual(r.previousMonth, { year: 2026, month: 11, totalWords: 4000, activeDays: 2 });
  assert.equal(r.changeWords, 2000);
  assert.equal(r.changePercent, 50);
  assert.equal(r.daily.length, 31);
  assert.equal(r.daily[11].isFuture, false);
  assert.equal(r.daily[12].isFuture, true);
  assert.equal(r.daily[19].words, 0); // 12-20 未来记录不展示
});

test("monthlySummary 一月环比上年十二月；按书结构 + 书名", () => {
  const r = monthlySummary(
    { n1: { "2025-12-31": 1000, "2026-01-01": 2000 } },
    2026, 1, { today: "2026-01-31", novels: NOVELS });
  assert.deepEqual(r.previousMonth, { year: 2025, month: 12, totalWords: 1000, activeDays: 1 });
  assert.equal(r.changePercent, 100);
  assert.equal(r.elapsedDays, 31);
  assert.deepEqual(r.byNovel, [{ novelId: "n1", title: "雾海长明", words: 2000, share: 1 }]);
  // 对象式调用 + 上月为 0
  const r2 = monthlySummary({ "2026-03-05": 500 }, { year: 2026, month: 3, today: "2026-03-31" });
  assert.equal(r2.changePercent, null);
});

test("monthlySummary 非法年月返回 null，不抛错", () => {
  assert.equal(monthlySummary({}, 2026, 13), null);
  assert.equal(monthlySummary({}, "x", 1), null);
  assert.equal(monthlySummary(null, 2026, 0), null);
});

/* ---------- 容忍与不变性 ---------- */

test("空/非法入参容忍不抛错", () => {
  const r = writingReport(null, "junk", { days: "x", today: "bad-date" });
  assert.equal(r.days, 7);
  assert.equal(r.totalWords, 0);
  assert.equal(r.daily.length, 7);
  assert.match(r.endDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotThrow(() => {
    writingReport(42, null, null);
    reportText({});
    buildIcs("junk", { now: "not-a-date" });
    publishPlanToIcs(42, 42, null);
    monthlySummary(undefined, undefined, undefined);
  });
});

test("入参不变：深冻结输入下各函数照常工作", () => {
  const deepFreeze = v => {
    if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
    return v;
  };
  const byNovel = deepFreeze(structuredClone(BY_NOVEL));
  const novels = deepFreeze(structuredClone(NOVELS));
  const schedule = deepFreeze(structuredClone(SCHEDULE));
  const before = JSON.stringify({ byNovel, novels, schedule });
  const report = writingReport(byNovel, novels, { today: "2026-12-12" });
  reportText(report, { includeDaily: true });
  publishPlanToIcs(schedule, "雾海长明", { now: NOW });
  monthlySummary(byNovel, 2026, 12, { today: "2026-12-12", novels });
  buildIcs(deepFreeze([{ date: "2026-12-15", title: "交稿" }]), { now: NOW });
  assert.equal(JSON.stringify({ byNovel, novels, schedule }), before);
});

test("导出 API 齐全", () => {
  for (const name of ["writingReport", "reportText", "buildIcs", "publishPlanToIcs",
    "monthlySummary", "normalizeDailyByNovel"]) {
    assert.equal(typeof tools[name], "function", name);
  }
});
