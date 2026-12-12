"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../schedule-tools.js");
const {
  stockpilePlan, publishStreak, catchUpPlan,
  extractDialogues, dialogueStats, buildHookPrompt, buildDeAiPrompt,
} = tools;

// 造 n 章完成章存稿（标题 第1章…，每章正文 words 字）。
function doneChapters(n, words) {
  return Array.from({ length: n }, (_, i) => ({
    title: "第" + (i + 1) + "章",
    content: "字".repeat(words == null ? 2000 : words),
    status: "done",
  }));
}
// 本地今天的 YYYY-MM-DD（与模块同口径）。
function localTodayKey() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

/* ---------- stockpilePlan ---------- */
// 2026-12-11 是周五，2026-12-14 是周一。

test("stockpilePlan 基本：只算未删 done 章，充足档与逐日安排", () => {
  const chapters = doneChapters(10).concat([
    { title: "草稿章", content: "字".repeat(500), status: "draft" },
    { title: "已删章", content: "字".repeat(500), status: "done", trashed: true },
  ]);
  const r = stockpilePlan(chapters, { startDate: "2026-12-11" });
  assert.equal(r.stockpileCount, 10);
  assert.equal(r.stockpileWords, 20000);
  assert.equal(r.avgWordsPerChapter, 2000);
  assert.equal(r.publishDaysCovered, 10);
  assert.equal(r.statusLevel, "ample");
  assert.equal(r.statusLabel, "充足");
  assert.equal(r.lastPublishDate, "2026-12-20");
  assert.equal(r.breakDate, "2026-12-21"); // 发完次日
  assert.equal(r.firstMissedPublishDate, "2026-12-21");
  assert.equal(r.schedule.length, 14); // 默认未来 14 天
  assert.deepEqual(r.schedule[0], {
    date: "2026-12-11", weekday: 5, weekdayLabel: "周五", isPublishDay: true,
    chapters: [{ title: "第1章", index: 0 }], titles: ["第1章"], count: 1,
    remainingStockpile: 9, remainingAfter: 9,
  });
  assert.equal(r.schedule[9].remainingStockpile, 0);
  assert.equal(r.schedule[10].count, 0); // 存稿发完后无章可发
});

test("stockpilePlan 每天 2 章：5 章撑 3 个发布日（偏紧），最后一日不满", () => {
  const r = stockpilePlan(doneChapters(5), { startDate: "2026-12-11", dailyPublishCount: 2 });
  assert.equal(r.publishDaysCovered, 3);
  assert.equal(r.statusLevel, "tight");
  assert.equal(r.statusLabel, "偏紧");
  assert.deepEqual(r.schedule.slice(0, 4).map(d => d.count), [2, 2, 1, 0]);
  assert.deepEqual(r.schedule[2].titles, ["第5章"]);
  assert.equal(r.lastPublishDate, "2026-12-13");
  assert.equal(r.breakDate, "2026-12-14");
});

test("stockpilePlan 状态分档边界：7 充足 / 6 与 3 偏紧 / 2 与 1 危险 / 0 已断更", () => {
  const level = n => stockpilePlan(doneChapters(n), { startDate: "2026-12-11" }).statusLevel;
  assert.equal(level(7), "ample");
  assert.equal(level(6), "tight");
  assert.equal(level(3), "tight");
  assert.equal(level(2), "danger");
  assert.equal(level(1), "danger");
  assert.equal(level(0), "out");
  assert.equal(stockpilePlan([], { startDate: "2026-12-11" }).statusLabel, "已断更");
});

test("stockpilePlan 只工作日发布：周末跳过，剩余存稿不变", () => {
  const r = stockpilePlan(doneChapters(3), {
    startDate: "2026-12-11", // 周五
    publishWeekdays: [1, 2, 3, 4, 5],
  });
  assert.deepEqual(
    r.schedule.slice(0, 5).map(d => [d.date, d.isPublishDay, d.count, d.remainingStockpile]),
    [
      ["2026-12-11", true, 1, 2],
      ["2026-12-12", false, 0, 2],
      ["2026-12-13", false, 0, 2],
      ["2026-12-14", true, 1, 1],
      ["2026-12-15", true, 1, 0],
    ]
  );
  assert.equal(r.publishDaysCovered, 3);
  assert.equal(r.lastPublishDate, "2026-12-15");
  assert.equal(r.breakDate, "2026-12-16");
});

test("stockpilePlan 只周一发布：breakDate 为发完次日，firstMissed 为下个周一", () => {
  const r = stockpilePlan(doneChapters(1), { startDate: "2026-12-11", publishWeekdays: [1] });
  assert.equal(r.lastPublishDate, "2026-12-14");
  assert.equal(r.breakDate, "2026-12-15");
  assert.equal(r.firstMissedPublishDate, "2026-12-21");
});

test("stockpilePlan 0 存稿：已断更，breakDate 为首个发布日", () => {
  const r = stockpilePlan([], { startDate: "2026-12-12", publishWeekdays: [1] }); // 周六起、只周一发
  assert.equal(r.stockpileCount, 0);
  assert.equal(r.publishDaysCovered, 0);
  assert.equal(r.lastPublishDate, null);
  assert.equal(r.breakDate, "2026-12-14");
  assert.equal(r.schedule[0].remainingStockpile, 0);
});

test("stockpilePlan 跨月：1 月 30 日起 4 章发到 2 月 2 日", () => {
  const r = stockpilePlan(doneChapters(4), { startDate: "2026-01-30", scheduleDays: 5 });
  assert.deepEqual(r.schedule.map(d => d.date),
    ["2026-01-30", "2026-01-31", "2026-02-01", "2026-02-02", "2026-02-03"]);
  assert.equal(r.lastPublishDate, "2026-02-02");
  assert.equal(r.breakDate, "2026-02-03");
});

test("stockpilePlan wordsPerChapter 估算无正文章字数与每日发布字数", () => {
  const chapters = [
    { title: "有正文", content: "字".repeat(1000), status: "done" },
    { title: "无正文", content: "", status: "done" },
    { title: "带字数字段", content: "", status: "done", words: 500 },
  ];
  const r = stockpilePlan(chapters, { startDate: "2026-12-11", wordsPerChapter: 3000, dailyPublishCount: 2 });
  assert.equal(r.stockpileWords, 1000 + 3000 + 500);
  assert.equal(r.estimatedDailyPublishWords, 6000);
});

test("stockpilePlan 非法入参容忍：回退默认值不抛错", () => {
  const r = stockpilePlan(null, { startDate: "不是日期", dailyPublishCount: 0, publishWeekdays: [] });
  assert.equal(r.stockpileCount, 0);
  assert.equal(r.dailyPublishCount, 1);
  assert.deepEqual(r.publishWeekdays, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(r.startDate, localTodayKey());
  assert.equal(r.schedule.length, 14);
  assert.equal(stockpilePlan("junk", "junk").statusLevel, "out");
  assert.equal(stockpilePlan(doneChapters(2), { startDate: "2026-02-30" }).startDate, localTodayKey());
  // scheduleDays 别名与 0
  assert.equal(stockpilePlan(doneChapters(2), { startDate: "2026-12-11", days: 3 }).schedule.length, 3);
  assert.equal(stockpilePlan(doneChapters(2), { startDate: "2026-12-11", scheduleDays: 0 }).schedule.length, 0);
});

test("stockpilePlan 不修改入参", () => {
  const chapters = doneChapters(3);
  const options = { startDate: "2026-12-11", publishWeekdays: [5, 1, 1] };
  const before = JSON.stringify({ chapters, options });
  stockpilePlan(chapters, options);
  assert.equal(JSON.stringify({ chapters, options }), before);
});

/* ---------- publishStreak ---------- */

test("publishStreak 今天已发：跨月连续、本月天数、近 30 天发布率", () => {
  const log = { "2026-01-30": 1, "2026-01-31": 2, "2026-02-01": 1 };
  const r = publishStreak(log, "2026-02-01");
  assert.equal(r.publishedToday, true);
  assert.equal(r.streak, 3);
  assert.equal(r.monthPublishDays, 1); // 本月只有 2/1
  assert.equal(r.last30PublishDays, 3);
  assert.equal(r.publishRate30, 0.1);
  assert.equal(r.publishRate30Percent, 10);
  assert.equal(r.lastPublishDate, "2026-02-01");
  assert.equal(r.daysSinceLastPublish, 0);
  assert.equal(r.breakDays, 0);
  assert.equal(r.totalPublishDays, 3);
});

test("publishStreak 今天未发但昨天发了：连续不断，断更天数 1", () => {
  const log = { "2026-12-09": 2000, "2026-12-10": 2000 };
  const r = publishStreak(log, "2026-12-11");
  assert.equal(r.publishedToday, false);
  assert.equal(r.streak, 2);
  assert.equal(r.lastPublishDate, "2026-12-10");
  assert.equal(r.breakDays, 1);
  assert.equal(r.monthPublishDays, 2);
});

test("publishStreak 断更 3 天：连续归零", () => {
  const r = publishStreak({ "2026-12-05": 1, "2026-12-08": 1 }, "2026-12-11");
  assert.equal(r.streak, 0);
  assert.equal(r.lastPublishDate, "2026-12-08");
  assert.equal(r.daysSinceLastPublish, 3);
  assert.equal(r.monthPublishDays, 2);
});

test("publishStreak 从未发布 / 非法入参：各项为 0 或 null", () => {
  for (const log of [{}, null, undefined, "junk", 42]) {
    const r = publishStreak(log, "2026-12-11");
    assert.equal(r.streak, 0);
    assert.equal(r.lastPublishDate, null);
    assert.equal(r.daysSinceLastPublish, null);
    assert.equal(r.breakDays, null);
    assert.equal(r.publishRate30, 0);
  }
  assert.equal(publishStreak({}, "不是日期").today, localTodayKey());
});

test("publishStreak 忽略未来日期、非法键与 0 值", () => {
  const log = {
    "2026-12-11": 1,
    "2026-12-12": 5,      // 未来，忽略
    "2026-13-01": 5,      // 非法日期
    "2026-12-10": 0,      // 0 不算发布
    "垃圾键": 5,
  };
  const r = publishStreak(log, "2026-12-11");
  assert.equal(r.streak, 1);
  assert.equal(r.totalPublishDays, 1);
  assert.equal(r.lastPublishDate, "2026-12-11");
});

test("publishStreak 近 30 天窗口边界：第 30 天算、第 31 天不算", () => {
  const log = { "2026-11-12": 1, "2026-11-11": 1 }; // 距 12/11 分别 29 / 30 天
  const r = publishStreak(log, "2026-12-11");
  assert.equal(r.last30PublishDays, 1);
  assert.equal(r.totalPublishDays, 2);
});

test("publishStreak 不修改入参", () => {
  const log = { "2026-12-11": 1 };
  const before = JSON.stringify(log);
  publishStreak(log, "2026-12-11");
  assert.equal(JSON.stringify(log), before);
});

/* ---------- catchUpPlan ---------- */

test("catchUpPlan 基本：发布消耗 + 补存稿", () => {
  const r = catchUpPlan({
    stockpileChapters: 5, targetStockpile: 12,
    dailyPublishCount: 1, days: 7, avgChapterWords: 2000,
  });
  assert.equal(r.deficitChapters, 7);
  assert.equal(r.publishConsumption, 7);
  assert.equal(r.totalChaptersToWrite, 14);
  assert.equal(r.chaptersPerDay, 2);
  assert.equal(r.wordsPerDay, 4000);
  assert.equal(r.projectedStockpile, 12);
  assert.equal(r.tight, false);
  assert.equal(r.feasible, true);
  assert.equal(r.suggestedDays, null);
});

test("catchUpPlan 每天章数向上取整到 0.5 章", () => {
  const r = catchUpPlan({
    stockpileChapters: 0, targetStockpile: 10,
    dailyPublishCount: 1, days: 7, avgChapterWords: 2000,
  });
  assert.equal(r.totalChaptersToWrite, 17);
  assert.equal(r.exactChaptersPerDay, 2.43);
  assert.equal(r.chaptersPerDay, 2.5);
  assert.equal(r.wordsPerDay, 5000);
  assert.equal(r.projectedStockpile, 10.5);
  // 恰好 2.5 不多进半章
  const exact = catchUpPlan({ stockpileChapters: 0, targetStockpile: 6, dailyPublishCount: 1, days: 4 });
  assert.equal(exact.chaptersPerDay, 2.5);
});

test("catchUpPlan 每天 >3 章标记吃紧并给出建议天数", () => {
  const r = catchUpPlan({
    stockpileChapters: 0, targetStockpile: 30,
    dailyPublishCount: 2, days: 7, avgChapterWords: 2000,
  });
  assert.equal(r.totalChaptersToWrite, 44);
  assert.equal(r.chaptersPerDay, 6.5);
  assert.equal(r.tight, true);
  assert.equal(r.feasible, false);
  assert.equal(r.level, "tight");
  assert.equal(r.suggestedDays, 15); // ceil(44 / 3)
  assert.match(r.message, /吃紧/);
});

test("catchUpPlan 存稿已超目标：可暂时停笔；未给目标则只维持", () => {
  const over = catchUpPlan({ stockpileChapters: 20, targetStockpile: 10, dailyPublishCount: 1, days: 7 });
  assert.equal(over.totalChaptersToWrite, 0);
  assert.equal(over.chaptersPerDay, 0);
  assert.equal(over.surplusChapters, 10);
  assert.equal(over.feasible, true);

  const maintain = catchUpPlan({ stockpileChapters: 5, dailyPublishCount: 2, days: 7 });
  assert.equal(maintain.targetStockpile, 5);
  assert.equal(maintain.chaptersPerDay, 2);
  assert.equal(maintain.projectedStockpile, 5);
});

test("catchUpPlan 非法入参容忍：默认值", () => {
  for (const input of [undefined, null, "junk", {}]) {
    const r = catchUpPlan(input);
    assert.equal(r.stockpileChapters, 0);
    assert.equal(r.dailyPublishCount, 1);
    assert.equal(r.days, 7);
    assert.equal(r.avgChapterWords, 2000);
    assert.equal(r.chaptersPerDay, 1); // 维持 0 存稿、每天发 1 章 -> 每天写 1 章
    assert.equal(r.wordsPerDay, 2000);
  }
  const r = catchUpPlan({ stockpileChapters: -3, days: 0, avgChapterWords: "x" });
  assert.equal(r.stockpileChapters, 0);
  assert.equal(r.days, 7);
  assert.equal(r.avgChapterWords, 2000);
});

test("catchUpPlan 不修改入参", () => {
  const options = { stockpileChapters: 1, targetStockpile: 9, days: 5 };
  const before = JSON.stringify(options);
  catchUpPlan(options);
  assert.equal(JSON.stringify(options), before);
});

/* ---------- extractDialogues ---------- */

const CHARACTERS = ["林晚", "张三", "王五"];

test("extractDialogues 前置归属：中文引号与「」", () => {
  const chapters = [{
    title: "第一章",
    content: "林晚说道：“走吧，天快黑了。”\n张三问道：「去哪儿？」",
    status: "done",
  }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 2);
  assert.equal(r.unattributedCount, 0);
  const byName = Object.fromEntries(r.groups.map(g => [g.name, g]));
  assert.equal(byName["林晚"].count, 1);
  assert.deepEqual(byName["林晚"].samples, [
    { chapterTitle: "第一章", chapterIndex: 0, text: "走吧，天快黑了。" },
  ]);
  assert.equal(byName["张三"].samples[0].text, "去哪儿？");
});

test("extractDialogues 后置归属：台词在前、说话人在后", () => {
  const chapters = [{ title: "第一章", content: "“走吧。”林晚说道。", status: "done" }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.groups[0].name, "林晚");
  assert.equal(r.groups[0].count, 1);
});

test("extractDialogues 台词后他人反应不抢归属", () => {
  const chapters = [{ title: "第一章", content: "林晚说道：“走吧。”张三笑道。", status: "done" }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.dialogues[0].name, "林晚");
});

test("extractDialogues 未归属：无人物名+动词、只有人名没有动词", () => {
  const chapters = [{
    title: "第一章",
    content: "夜色里传来一句：“谁在那里？”\n林晚站在门口。“是我。”",
    status: "done",
  }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 2);
  assert.equal(r.unattributedCount, 2);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].name, "未归属");
});

test("extractDialogues 「知道/答案」里的道/答不算言说动词", () => {
  const chapters = [{ title: "第一章", content: "林晚知道答案。“走吧。”", status: "done" }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.dialogues[0].name, "未归属");
});

test("extractDialogues 嵌套引号不切碎：整段算一句", () => {
  const chapters = [{
    title: "第一章",
    content: "林晚说：“他刚才喊『快跑』，你听见了吗？”",
    status: "done",
  }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 1);
  assert.equal(r.dialogues[0].text, "他刚才喊『快跑』，你听见了吗？");
  assert.equal(r.dialogues[0].name, "林晚");
});

test("extractDialogues 英文双引号与‘’；英文单引号不误报", () => {
  const chapters = [{
    title: "第一章",
    content: "林晚说：\"Hello there.\" He don't know.\n张三低声道：‘小心。’",
    status: "done",
  }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 2);
  assert.deepEqual(r.dialogues.map(d => [d.name, d.text]), [
    ["林晚", "Hello there."],
    ["张三", "小心。"],
  ]);
});

test("extractDialogues 未闭合引号丢弃、空台词跳过、无引号不算对话", () => {
  const chapters = [{
    title: "第一章",
    content: "这一段没有引号，只是叙述。\n林晚说：“”\n张三说：“这句没写完",
    status: "done",
  }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 0);
  assert.deepEqual(r.groups, []);
});

test("extractDialogues 已删章节跳过，chapterIndex 保留原下标", () => {
  const chapters = [
    { title: "已删章", content: "林晚说：“删掉的台词。”", status: "done", trashed: true },
    { title: "第二章", content: "林晚说：“留下的台词。”", status: "done" },
  ];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 1);
  assert.equal(r.groups[0].samples[0].chapterIndex, 1);
  assert.equal(r.groups[0].samples[0].chapterTitle, "第二章");
});

test("extractDialogues samples 取最近的 sampleLimit 条（时间序）", () => {
  const content = [1, 2, 3, 4, 5].map(i => "林晚说：“第" + i + "句。”").join("\n");
  const chapters = [{ title: "第一章", content, status: "done" }];
  const r = extractDialogues(chapters, CHARACTERS, { sampleLimit: 2 });
  assert.equal(r.groups[0].count, 5);
  assert.deepEqual(r.groups[0].samples.map(s => s.text), ["第4句。", "第5句。"]);
  assert.equal(extractDialogues(chapters, CHARACTERS, { sampleLimit: 0 }).groups[0].samples.length, 0);
});

test("extractDialogues 对话字数占比与平均句长", () => {
  // 正文去空白 14 字（林晚说：4 + “走吧。”5 + 夜色沉沉。5），台词 3 字。
  const chapters = [{ title: "第一章", content: "林晚说：“走吧。”夜色沉沉。", status: "done" }];
  const r = extractDialogues(chapters, CHARACTERS);
  assert.equal(r.totalContentChars, 14);
  assert.equal(r.totalDialogueChars, 3);
  assert.equal(r.dialogueRatio, 0.2143);
  assert.equal(r.dialoguePercent, 21.4);
  assert.equal(r.groups[0].totalChars, 3);
  assert.equal(r.groups[0].avgLength, 3);
});

test("extractDialogues 别名归属到本名；人物对象与字符串混排", () => {
  const chapters = [{ title: "第一章", content: "晚晚笑道：“好呀。”", status: "done" }];
  const r = extractDialogues(chapters, [{ name: "林晚", aliases: ["晚晚"] }, "张三"]);
  assert.equal(r.groups[0].name, "林晚");
  assert.equal(r.groups[0].count, 1);
});

test("extractDialogues 空 / 非法入参容忍；无人物名单时全部未归属", () => {
  for (const chapters of [[], null, undefined, "junk"]) {
    const r = extractDialogues(chapters, CHARACTERS);
    assert.equal(r.totalDialogues, 0);
    assert.equal(r.dialogueRatio, 0);
    assert.deepEqual(r.groups, []);
  }
  const r = extractDialogues(
    [{ title: "第一章", content: "林晚说：“走吧。”", status: "done" }], null);
  assert.equal(r.totalDialogues, 1);
  assert.equal(r.unattributedCount, 1);
});

test("extractDialogues 不修改入参", () => {
  const chapters = [{ title: "第一章", content: "林晚说：“走吧。”", status: "done" }];
  const characters = [{ name: "林晚", aliases: ["晚晚"] }];
  const before = JSON.stringify({ chapters, characters });
  extractDialogues(chapters, characters, { sampleLimit: 5 });
  assert.equal(JSON.stringify({ chapters, characters }), before);
});

/* ---------- dialogueStats ---------- */

test("dialogueStats 每人台词数 / 总字数 / 平均句长 / 最长台词 / 首末出场", () => {
  const chapters = [
    { title: "第一章", content: "林晚说：“走吧。”张三站在旁边看着。", status: "done" },
    { title: "第二章", content: "夜里，林晚说道：“我们必须在天亮之前赶到渡口。”", status: "done" },
    { title: "第三章", content: "林晚问：“到了吗？”", status: "done" },
  ];
  const r = dialogueStats(chapters, CHARACTERS);
  const lin = r.characters.find(c => c.name === "林晚");
  assert.equal(lin.count, 3);
  assert.equal(lin.dialogueCount, 3);
  assert.equal(lin.totalChars, 3 + 14 + 4);
  assert.equal(lin.avgLength, 7);
  assert.equal(lin.longest.text, "我们必须在天亮之前赶到渡口。");
  assert.equal(lin.longest.chars, 14);
  assert.equal(lin.longestChars, 14);
  assert.equal(lin.firstChapterIndex, 0);
  assert.equal(lin.firstChapterTitle, "第一章");
  assert.equal(lin.lastChapterIndex, 2);
  assert.equal(lin.lastChapterTitle, "第三章");
  assert.equal(lin.silent, false);
  // 按台词数降序，林晚在最前
  assert.equal(r.characters[0].name, "林晚");
  assert.equal(r.totalDialogues, 3);
  assert.equal(r.unattributedCount, 0);
});

test("dialogueStats 只出场不说话名单：提及但无台词；从未提及不算", () => {
  const chapters = [
    { title: "第一章", content: "张三站在旁边看着，一言不发。林晚说：“走吧。”", status: "done" },
  ];
  const r = dialogueStats(chapters, CHARACTERS);
  assert.deepEqual(r.silentCharacters, ["张三"]);
  const zhang = r.characters.find(c => c.name === "张三");
  assert.equal(zhang.count, 0);
  assert.equal(zhang.mentioned, true);
  assert.equal(zhang.silent, true);
  assert.equal(zhang.longest, null);
  assert.equal(zhang.firstChapterIndex, null);
  const wang = r.characters.find(c => c.name === "王五");
  assert.equal(wang.mentioned, false);
  assert.equal(wang.silent, false);
});

test("dialogueStats 未归属台词单独统计；已删章节不计提及", () => {
  const chapters = [
    { title: "已删章", content: "王五说：“删掉的话。”", status: "done", trashed: true },
    { title: "第一章", content: "“谁在那里？”无人应答。", status: "done" },
  ];
  const r = dialogueStats(chapters, CHARACTERS);
  assert.equal(r.totalDialogues, 1);
  assert.equal(r.unattributedCount, 1);
  assert.deepEqual(r.silentCharacters, []); // 王五只在已删章出现
});

test("dialogueStats 空 / 非法入参容忍且不修改入参", () => {
  const empty = dialogueStats(null, null);
  assert.deepEqual(empty.characters, []);
  assert.deepEqual(empty.silentCharacters, []);
  assert.equal(empty.totalDialogues, 0);

  const chapters = [{ title: "第一章", content: "林晚说：“走吧。”", status: "done" }];
  const before = JSON.stringify({ chapters, CHARACTERS });
  dialogueStats(chapters, CHARACTERS);
  assert.equal(JSON.stringify({ chapters, CHARACTERS }), before);
});

/* ---------- AI 提示词 ---------- */

test("buildHookPrompt 含题材 / 标题 / 结尾原文与 3 个方案要求", () => {
  const p = buildHookPrompt({
    chapterTitle: "第十二章 夜渡",
    chapterEnding: "船刚离岸，身后忽然传来一声锣响。",
    genre: "武侠",
  });
  assert.match(p, /武侠/);
  assert.match(p, /第十二章 夜渡/);
  assert.match(p, /船刚离岸，身后忽然传来一声锣响。/);
  assert.match(p, /3 个不同的钩子方案/);
  assert.match(p, /下一章如何承接/);
});

test("buildHookPrompt 空输入容忍；过长结尾只取末尾 2000 字", () => {
  for (const input of [undefined, null, {}, ""]) {
    const p = buildHookPrompt(input);
    assert.equal(typeof p, "string");
    assert.match(p, /未提供/);
    assert.match(p, /3 个不同的钩子方案/);
  }
  const long = "开头标记" + "字".repeat(3000) + "结尾标记";
  const p = buildHookPrompt({ chapterEnding: long });
  assert.ok(!p.includes("开头标记"));
  assert.ok(p.includes("结尾标记"));
  assert.match(p, /结尾节选/);
  // 字符串入参视为结尾原文；别名同函数
  assert.match(buildHookPrompt("船刚离岸。"), /船刚离岸。/);
  assert.equal(tools.hookPrompt, buildHookPrompt);
});

test("buildDeAiPrompt 含原文 / 风格要求 / ±10% 字数区间", () => {
  const text = "字".repeat(1000);
  const p = buildDeAiPrompt({ text, styleNote: "保持冷峻的武侠腔，短句为主。" });
  assert.ok(p.includes(text));
  assert.match(p, /冷峻的武侠腔/);
  assert.match(p, /900-1100 字（±10%）/);
  assert.match(p, /保留原意/);
  assert.match(p, /只输出改写后的正文/);
});

test("buildDeAiPrompt 空输入容忍；字符串入参视为原文", () => {
  for (const input of [undefined, null, {}, ""]) {
    const p = buildDeAiPrompt(input);
    assert.equal(typeof p, "string");
    assert.match(p, /±10%/);
    assert.match(p, /未提供原文/);
  }
  assert.match(buildDeAiPrompt("他不禁感到一丝悲伤。"), /他不禁感到一丝悲伤。/);
  assert.equal(tools.deAiPrompt, buildDeAiPrompt);
});

/* ---------- 导出形态 ---------- */

test("模块导出 API 齐全", () => {
  for (const name of [
    "stockpilePlan", "publishStreak", "catchUpPlan",
    "extractDialogues", "dialogueStats",
    "buildHookPrompt", "buildDeAiPrompt", "hookPrompt", "deAiPrompt",
  ]) {
    assert.equal(typeof tools[name], "function", name);
  }
  assert.equal(tools.UNATTRIBUTED, "未归属");
});
