"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../cast-tools.js");

const { castMatrix, castMatrixText, chapterWordStats, chapterWordStatsText } = tools;

/* ---------- 测试数据 ---------- */

const NOTES = [
  { id: "n1", type: "人物", title: "沈青/阿青", content: "青云宗弟子。\n别名：青哥\n性格沉稳。" },
  { id: "n2", type: "角色", title: "林晚", content: "别名：晚晚、小晚\n出身江南。" },
  { id: "n3", type: "人物", title: "沈青云", content: "与沈青同姓的师兄。" },
  { id: "n4", type: "人物", title: "路人甲", content: "只在设定里存在。" },
  { id: "n5", type: "世界观", title: "青云宗", content: "天下第一宗门，不是人物。" },
  // 同名卡合并，别名并集：
  { id: "n6", type: "人物", title: "沈青", content: "又称：小青" },
  // 别名与他人主名冲突（林晚）应被丢弃；重复别名（晚晚）只保留先出现者：
  { id: "n7", type: "人物", title: "王五", content: "别名：林晚" },
  { id: "n8", type: "人物", title: "赵六", content: "外号：晚晚" }
];

// 未删序列共 6 章（原下标 0,1,2,4,5,6），原下标 3 在回收站。
const CHAPTERS = [
  { title: "相遇", content: "沈青与林晚相遇。阿青笑了，晚晚点头。沈青云也来了。" },
  { title: "市集", content: "林晚和王五逛市集，赵六跟在后面。" },
  { title: "独行", content: "沈青独行，青哥的名号传遍江湖，小青却不以为意。" },
  { title: "已删章", content: "沈青沈青沈青，林晚林晚，路人甲登场。", trashed: true },
  { title: "归乡", content: "林晚回到江南。" },
  { title: "风雪", content: "风雪封山，无人出行。" },
  { title: "重逢", content: "沈青归来。" }
];

function byName(matrix, name) {
  const found = matrix.characters.find((c) => c.name === name);
  assert.ok(found, "应找到人物 " + name);
  return found;
}
function wordChapter(words, title) {
  return { title: title || ("章" + words), content: "字".repeat(words) };
}

/* ---------- castMatrix：别名合并与计数 ---------- */

test("别名归一计数：标题别名、卡内别名行、同名卡合并都计入主名", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  const shen = byName(m, "沈青");
  // 第1章 沈青+阿青=2，第3章 沈青+青哥+小青=3，第7章 沈青=1
  assert.equal(shen.totalMentions, 6);
  assert.deepEqual(shen.aliases, ["阿青", "青哥", "小青"]);
  assert.equal(shen.noteId, "n1");
  const lin = byName(m, "林晚"); // type=角色 也算人物卡
  assert.equal(lin.totalMentions, 4); // 林晚+晚晚 / 林晚 / 林晚
  assert.deepEqual(lin.aliases, ["晚晚", "小晚"]);
});

test("长词优先遮罩：「沈青云」不给「沈青」重复计数", () => {
  const m = castMatrix(
    [{ title: "一", content: "沈青云与沈青对视，沈青云先开口。" }],
    [
      { type: "人物", title: "沈青", content: "" },
      { type: "人物", title: "沈青云", content: "" }
    ]
  );
  assert.equal(byName(m, "沈青云").totalMentions, 2);
  assert.equal(byName(m, "沈青").totalMentions, 1);
});

test("别名冲突：与他人主名冲突以主名为准，重复别名保留先出现者", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  assert.deepEqual(byName(m, "王五").aliases, []); // 别名「林晚」被丢弃
  assert.equal(byName(m, "王五").totalMentions, 1);
  assert.deepEqual(byName(m, "赵六").aliases, []); // 「晚晚」已归林晚
  assert.equal(byName(m, "赵六").totalMentions, 1);
});

test("非人物卡不进矩阵", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  assert.equal(m.characters.some((c) => c.name === "青云宗"), false);
  assert.equal(m.summary.characterCount, 6);
});

/* ---------- castMatrix：出场率 / 首末 / 缺席 ---------- */

test("出场率、首现最近、缺席与最长缺席（回收站跳过、下标为原下标）", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  assert.equal(m.totalChapters, 6);
  const shen = byName(m, "沈青");
  assert.equal(shen.chaptersPresent, 3);
  assert.equal(shen.presenceRate, 0.5);
  assert.equal(shen.firstChapterIndex, 0);
  assert.equal(shen.firstChapterTitle, "相遇");
  assert.equal(shen.lastChapterIndex, 6);
  assert.equal(shen.lastChapterTitle, "重逢");
  assert.equal(shen.absentChapters, 0);
  // 未删序列位置 3、4（原下标 4、5）连续缺席，为最长
  assert.deepEqual(shen.longestAbsence, { fromIndex: 4, toIndex: 5, length: 2 });

  const lin = byName(m, "林晚");
  assert.equal(lin.chaptersPresent, 3);
  assert.equal(lin.presenceRate, 0.5);
  assert.equal(lin.lastChapterIndex, 4);
  assert.equal(lin.absentChapters, 2); // 其后还有原下标 5、6 两章未删章
  assert.deepEqual(lin.longestAbsence, { fromIndex: 5, toIndex: 6, length: 2 });

  // 回收站章里的提及不计：路人甲只在已删章出现，仍算从未出场
  const passer = byName(m, "路人甲");
  assert.equal(passer.totalMentions, 0);
  assert.equal(passer.chaptersPresent, 0);
  assert.equal(passer.presenceRate, 0);
  assert.equal(passer.firstChapterIndex, null);
  assert.equal(passer.lastChapterIndex, null);
  assert.equal(passer.absentChapters, 6);
  assert.deepEqual(passer.longestAbsence, { fromIndex: 0, toIndex: 6, length: 6 });
});

test("perChapter 默认只含出场章，fullMatrix 含全部未删章", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  assert.deepEqual(byName(m, "沈青").perChapter, [
    { chapterIndex: 0, count: 2 },
    { chapterIndex: 2, count: 3 },
    { chapterIndex: 6, count: 1 }
  ]);
  const full = castMatrix(CHAPTERS, NOTES, { fullMatrix: true });
  assert.deepEqual(byName(full, "沈青").perChapter, [
    { chapterIndex: 0, count: 2 },
    { chapterIndex: 1, count: 0 },
    { chapterIndex: 2, count: 3 },
    { chapterIndex: 4, count: 0 },
    { chapterIndex: 5, count: 0 },
    { chapterIndex: 6, count: 1 }
  ]);
});

/* ---------- castMatrix：搭档与 summary ---------- */

test("同场搭档按同场章数排序，partnerLimit 生效", () => {
  const m = castMatrix(CHAPTERS, NOTES);
  // 林晚与沈青、沈青云、王五、赵六各同场 1 章，同数按设定卡顺序
  assert.deepEqual(
    byName(m, "林晚").partners.map((p) => [p.name, p.coChapters]),
    [["沈青", 1], ["沈青云", 1], ["王五", 1], ["赵六", 1]]
  );
  const limited = castMatrix(CHAPTERS, NOTES, { partnerLimit: 1 });
  assert.equal(byName(limited, "林晚").partners.length, 1);
  assert.equal(byName(limited, "林晚").partners[0].name, "沈青");
  const none = castMatrix(CHAPTERS, NOTES, { partnerLimit: 0 });
  assert.deepEqual(byName(none, "林晚").partners, []);
  assert.deepEqual(byName(m, "路人甲").partners, []);
});

test("summary：从未出场名单、消失提醒、出场率最高/最低", () => {
  const m = castMatrix(CHAPTERS, NOTES, { absentThreshold: 2 });
  assert.deepEqual(m.summary.neverAppeared, ["路人甲"]);
  assert.equal(m.summary.neverAppearedCount, 1);
  assert.equal(m.summary.appearedCount, 5);
  // 缺席 >=2 且曾经出场：沈青云(5)、王五(4)、赵六(4)、林晚(2)；路人甲不算消失
  assert.deepEqual(
    m.summary.disappearing.map((d) => d.name),
    ["沈青云", "王五", "赵六", "林晚"]
  );
  assert.equal(m.summary.disappearing[0].absentChapters, 5);
  assert.ok(m.summary.disappearing[0].message.includes("沈青云"));
  // 出场率同为 0.5 时提及多者（沈青 6 次）在前
  assert.equal(m.summary.mostPresent.name, "沈青");
  assert.equal(m.summary.highestPresenceRate, 0.5);
  assert.equal(m.summary.leastPresent.name, "路人甲");
  assert.equal(m.summary.lowestPresenceRate, 0);
});

test("消失提醒默认阈值 10 章", () => {
  const chapters = [{ title: "开篇", content: "沈青与林晚登场。" }];
  for (let i = 0; i < 11; i++) chapters.push({ title: " filler" + i, content: "山水之间。" });
  chapters[3] = { title: "再现", content: "林晚又出现了一次。" };
  const m = castMatrix(chapters, [
    { type: "人物", title: "沈青", content: "" },
    { type: "人物", title: "林晚", content: "" }
  ]);
  // 沈青缺席 11 章 >=10 提醒；林晚缺席 8 章不提醒
  assert.deepEqual(m.summary.disappearing.map((d) => d.name), ["沈青"]);
  assert.equal(m.summary.absentThreshold, 10);
});

test("无人物卡返回空矩阵与 summary 零值；有卡无章不抛错", () => {
  const empty = castMatrix(CHAPTERS, [{ type: "世界观", title: "青云宗", content: "" }]);
  assert.deepEqual(empty.characters, []);
  assert.equal(empty.summary.characterCount, 0);
  assert.deepEqual(empty.summary.neverAppeared, []);
  assert.deepEqual(empty.summary.disappearing, []);
  assert.equal(empty.summary.mostPresent, null);
  assert.equal(empty.summary.leastPresent, null);
  assert.equal(empty.summary.highestPresenceRate, 0);

  const noChapters = castMatrix([], NOTES);
  assert.equal(noChapters.totalChapters, 0);
  assert.equal(byName(noChapters, "沈青").presenceRate, 0);
  assert.equal(byName(noChapters, "沈青").absentChapters, 0);
  assert.deepEqual(byName(noChapters, "沈青").longestAbsence,
    { fromIndex: null, toIndex: null, length: 0 });
});

/* ---------- castMatrixText ---------- */

test("矩阵文本：每人一行含出场率/提及/首现/最近/缺席/搭档，附名单与提醒", () => {
  const m = castMatrix(CHAPTERS, NOTES, { absentThreshold: 2 });
  const text = castMatrixText(m, "青云传");
  const lines = text.split("\n");
  assert.equal(lines[0], "《青云传》人物出场矩阵");
  const shenLine = lines.find((l) => l.startsWith("沈青"));
  assert.ok(shenLine.includes("别名：阿青、青哥、小青"));
  assert.ok(shenLine.includes("出场率 50%（3/6章）"));
  assert.ok(shenLine.includes("提及 6 次"));
  assert.ok(shenLine.includes("首现 第1章《相遇》"));
  assert.ok(shenLine.includes("最近 第7章《重逢》"));
  assert.ok(shenLine.includes("缺席 0 章"));
  assert.ok(shenLine.includes("搭档：林晚（1章）"));
  const passerLine = lines.find((l) => l.startsWith("路人甲"));
  assert.ok(passerLine.includes("从未出场"));
  assert.ok(lines.some((l) => l.startsWith("从未出场：路人甲")));
  assert.ok(lines.some((l) => l.startsWith("消失提醒：") && l.includes("沈青云")));
  // 无标题 / 空矩阵 / 非法入参
  assert.ok(castMatrixText(m).startsWith("人物出场矩阵"));
  assert.ok(castMatrixText(castMatrix([], [])).includes("暂无人物设定卡"));
  assert.ok(castMatrixText(null).includes("暂无人物设定卡"));
  assert.ok(castMatrixText(undefined, 42).length > 0);
});

/* ---------- chapterWordStats：基础统计与分布 ---------- */

const WORDS = [0, 400, 2000, 2000, 2000, 2000, 5000, 6000];

test("字数统计：总字数/平均/中位数/最短最长/标准差，空白不计", () => {
  const chapters = WORDS.map((w, i) => wordChapter(w, "第" + (i + 1) + "回"));
  chapters[2].content += "  \n\n\t "; // 空白不计入字数
  const r = chapterWordStats(chapters);
  assert.equal(r.stats.chapterCount, 8);
  assert.equal(r.stats.totalWords, 19400);
  assert.equal(r.stats.averageWords, 2425);
  assert.equal(r.stats.medianWords, 2000);
  assert.equal(r.stats.minWords, 0);
  assert.equal(r.stats.maxWords, 6000);
  assert.deepEqual(r.stats.shortest, { chapterIndex: 0, chapterTitle: "第1回", words: 0 });
  assert.deepEqual(r.stats.longest, { chapterIndex: 7, chapterTitle: "第8回", words: 6000 });
  assert.ok(r.stats.standardDeviation > 0);
  assert.deepEqual(r.chapters.map((c) => c.words), WORDS);
});

test("中位数：偶数章取中间两数均值", () => {
  const r = chapterWordStats([1000, 2001].map((w) => wordChapter(w)));
  assert.equal(r.stats.medianWords, 1500.5);
});

test("默认分桶分布计数与占比", () => {
  const r = chapterWordStats(WORDS.map((w) => wordChapter(w)));
  assert.deepEqual(
    r.distribution.map((d) => [d.label, d.count]),
    [["<1000", 2], ["1000-1999", 0], ["2000-2999", 4],
     ["3000-3999", 0], ["4000-4999", 0], ["≥5000", 2]]
  );
  assert.equal(r.distribution[0].ratio, 0.25);
  assert.equal(r.distribution[2].ratio, 0.5);
  assert.equal(r.distribution[5].max, null);
});

test("options.buckets 可覆盖：边界数组与对象数组，非法回退默认", () => {
  const chapters = WORDS.map((w) => wordChapter(w));
  const byBounds = chapterWordStats(chapters, { buckets: [1000, 3000] });
  assert.deepEqual(
    byBounds.distribution.map((d) => [d.label, d.count]),
    [["<1000", 2], ["1000-2999", 4], ["≥3000", 2]]
  );
  const byObjects = chapterWordStats(chapters, {
    buckets: [{ label: "短章", min: 0, max: 999 }, { min: 1000, max: null }]
  });
  assert.deepEqual(
    byObjects.distribution.map((d) => [d.label, d.count]),
    [["短章", 2], ["≥1000", 6]]
  );
  const fallback = chapterWordStats(chapters, { buckets: "nope" });
  assert.equal(fallback.distribution.length, 6);
  assert.equal(fallback.distribution[0].label, "<1000");
});

/* ---------- chapterWordStats：异常 / 空章 / 连续短章 ---------- */

test("异常短/长/空章判定与逐章 status", () => {
  const r = chapterWordStats(WORDS.map((w, i) => wordChapter(w, "章" + i)));
  // 中位数 2000：短 <1000 且 >0 只有 400；长 >3600 有 5000、6000；空章 0
  assert.deepEqual(r.shortChapters.map((c) => c.chapterIndex), [1]);
  assert.equal(r.shortChapters[0].ratioToMedian, 0.2);
  assert.deepEqual(r.longChapters.map((c) => c.chapterIndex), [6, 7]);
  assert.deepEqual(r.emptyChapters.map((c) => c.chapterIndex), [0]);
  assert.deepEqual(r.chapters.map((c) => c.status),
    ["empty", "short", "normal", "normal", "normal", "normal", "long", "long"]);
  assert.equal(r.chapters[0].statusLabel, "空章");
  assert.ok(r.hints.some((h) => h.includes("空章")));
  assert.ok(r.hints.some((h) => h.includes("异常短")));
  assert.ok(r.hints.some((h) => h.includes("异常长")));
});

test("shortRatio / longRatio 可调", () => {
  const chapters = [900, 2000, 2000, 3000].map((w) => wordChapter(w));
  // 中位数 2000，默认短阈值 1000：900 为异常短；长阈值 3600：3000 正常
  const def = chapterWordStats(chapters);
  assert.deepEqual(def.shortChapters.map((c) => c.words), [900]);
  assert.deepEqual(def.longChapters, []);
  const custom = chapterWordStats(chapters, { shortRatio: 0.4, longRatio: 1.4 });
  assert.deepEqual(custom.shortChapters, []); // 900 >= 800
  assert.deepEqual(custom.longChapters.map((c) => c.words), [3000]); // 3000 > 2800
});

test("连续短章区间：连续 >=3 章低于中位数×0.7", () => {
  const chapters = [3000, 1000, 1200, 900, 3000, 3000]
    .map((w, i) => wordChapter(w, "章" + i));
  const r = chapterWordStats(chapters);
  assert.equal(r.stats.medianWords, 2100);
  assert.equal(r.shortRuns.length, 1);
  assert.deepEqual(
    [r.shortRuns[0].fromIndex, r.shortRuns[0].toIndex, r.shortRuns[0].length],
    [1, 3, 3]
  );
  assert.deepEqual(r.shortRuns[0].chapterIndexes, [1, 2, 3]);
  assert.equal(r.shortRuns[0].averageWords, 1033.3);
  // 提高 shortRun 到 4 则不再报
  assert.deepEqual(chapterWordStats(chapters, { shortRun: 4 }).shortRuns, []);
  // 只有 2 章偏短不报（WORDS 数据集前两章 0、400）
  assert.deepEqual(chapterWordStats(WORDS.map((w) => wordChapter(w))).shortRuns, []);
});

test("回收站章节跳过且 chapterIndex 为原下标", () => {
  const chapters = [
    wordChapter(2000, "一"),
    Object.assign(wordChapter(99999, "已删"), { trashed: true }),
    wordChapter(2000, "三")
  ];
  const r = chapterWordStats(chapters);
  assert.equal(r.stats.chapterCount, 2);
  assert.equal(r.stats.totalWords, 4000);
  assert.deepEqual(r.chapters.map((c) => c.chapterIndex), [0, 2]);
  assert.deepEqual(r.longChapters, []);
});

/* ---------- chapterWordStats：趋势 ---------- */

test("趋势：后半书变长 / 变短 / 持平，结论句正确", () => {
  const longer = chapterWordStats(WORDS.map((w) => wordChapter(w)));
  assert.equal(longer.trend.firstHalfAverageWords, 1100);
  assert.equal(longer.trend.secondHalfAverageWords, 3750);
  assert.equal(longer.trend.direction, "longer");
  assert.ok(longer.trend.changeRate > 2.4);
  assert.ok(longer.trend.conclusion.includes("后半书平均比前半书长"));

  const shorter = chapterWordStats([4000, 4000, 2000, 2000].map((w) => wordChapter(w)));
  assert.equal(shorter.trend.direction, "shorter");
  assert.equal(shorter.trend.changeRate, -0.5);
  assert.ok(shorter.trend.conclusion.includes("短 50%"));

  const stable = chapterWordStats([2000, 2100, 2000, 2050].map((w) => wordChapter(w)));
  assert.equal(stable.trend.direction, "stable");
  assert.ok(stable.trend.conclusion.includes("基本持平"));
});

test("趋势：单章与零章不给趋势，不误报", () => {
  assert.equal(chapterWordStats([wordChapter(3000)]).trend, null);
  assert.equal(chapterWordStats([]).trend, null);
  const two = chapterWordStats([wordChapter(1000), wordChapter(3000)]);
  assert.equal(two.trend.direction, "longer");
  assert.equal(two.trend.firstHalfChapters, 1);
  assert.equal(two.trend.secondHalfChapters, 1);
  // 前半全空章：不除零、不抛错
  const fromEmpty = chapterWordStats([wordChapter(0), wordChapter(0), wordChapter(2000), wordChapter(2000)]);
  assert.equal(fromEmpty.trend.changeRate, null);
  assert.ok(fromEmpty.trend.conclusion.includes("无法计算变化率"));
});

/* ---------- chapterWordStatsText ---------- */

test("字数体检文本报告含总览/分布/异常/趋势/提示", () => {
  const r = chapterWordStats(WORDS.map((w, i) => wordChapter(w, "第" + (i + 1) + "回")));
  const text = chapterWordStatsText(r, "青云传");
  const lines = text.split("\n");
  assert.equal(lines[0], "《青云传》章节字数体检");
  assert.ok(text.includes("总字数 19400 字"));
  assert.ok(text.includes("中位数 2000 字"));
  assert.ok(text.includes("最短：第1章《第1回》0 字"));
  assert.ok(text.includes("最长：第8章《第8回》6000 字"));
  assert.ok(text.includes("<1000 字 2 章（25%）"));
  assert.ok(text.includes("空章（1 章）：第1章"));
  assert.ok(text.includes("异常短章（1 章）：第2章"));
  assert.ok(text.includes("异常长章（2 章）"));
  assert.ok(text.includes("趋势：前半书平均 1100 字/章，后半书平均 3750 字/章"));
  assert.ok(text.includes("提示："));
  assert.ok(chapterWordStatsText(r).startsWith("章节字数体检"));
  assert.ok(chapterWordStatsText(chapterWordStats([])).includes("暂无未删章节"));
  assert.ok(chapterWordStatsText(null).includes("暂无未删章节"));
  assert.ok(chapterWordStatsText(undefined, 42).length > 0);
});

/* ---------- 空与非法入参 / 入参不变 ---------- */

test("空与非法入参容忍不抛错", () => {
  for (const bad of [null, undefined, 42, "text", {}, [null, 1, "x", { trashed: true }]]) {
    const m = castMatrix(bad, bad);
    assert.ok(Array.isArray(m.characters));
    assert.ok(m.summary && typeof m.summary === "object");
    const r = chapterWordStats(bad, bad);
    assert.ok(Array.isArray(r.chapters));
    assert.equal(r.stats.chapterCount, 0);
    assert.equal(r.trend, null);
    assert.ok(r.hints.length >= 1);
  }
  // 非法 options 值回退默认
  const m = castMatrix(CHAPTERS, NOTES, { partnerLimit: "x", absentThreshold: NaN });
  assert.equal(m.summary.absentThreshold, 10);
  const r = chapterWordStats(WORDS.map((w) => wordChapter(w)),
    { shortRatio: "x", longRatio: null, buckets: [null, {}] });
  assert.equal(r.distribution.length, 6);
});

test("入参不变：chapters / notes / options 均不被修改", () => {
  const chapters = JSON.parse(JSON.stringify(CHAPTERS));
  const notes = JSON.parse(JSON.stringify(NOTES));
  const options = { fullMatrix: true, partnerLimit: 2, absentThreshold: 2, buckets: [3000, 1000] };
  const snapshot = JSON.stringify({ chapters, notes, options });
  castMatrix(chapters, notes, options);
  chapterWordStats(chapters, options);
  assert.equal(JSON.stringify({ chapters, notes, options }), snapshot);
});
