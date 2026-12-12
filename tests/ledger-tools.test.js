"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../ledger-tools.js");

const { parseChineseNumber, numericLedger, ledgerText, moveScene } = tools;

const NOTES = [
  { id: "n1", type: "人物", title: "沈青/阿青", content: "青云宗弟子。\n别名：青哥\n性格沉稳。" },
  { id: "n2", type: "角色", title: "林晚", content: "别名：晚晚、小晚\n出身江南。" },
  { id: "n3", type: "世界观", title: "青云宗", content: "天下第一宗门。" }
];

function novelOf(contents, notes) {
  return {
    title: "青云录",
    notes: notes || NOTES,
    chapters: contents.map((content, i) => ({ id: "c" + (i + 1), title: "第" + (i + 1) + "回", content }))
  };
}
const byRaw = (ledger, raw) => ledger.entries.find((e) => e.rawText === raw);

/* ---------- parseChineseNumber ---------- */

test("中文数字：基本数字与单位", () => {
  const cases = [
    ["零", 0], ["一", 1], ["两", 2], ["九", 9], ["十", 10], ["十二", 12],
    ["二十", 20], ["二十五", 25], ["一百", 100], ["一百零五", 105],
    ["三百六十", 360], ["一千", 1000], ["一万", 10000], ["十万", 100000],
    ["一百万", 1000000], ["一亿", 100000000], ["十二万三千四百五十六", 123456],
    ["百", 100], ["千", 1000], ["万", 10000], ["半", 0.5], ["负三", -3]
  ];
  for (const [s, v] of cases) assert.equal(parseChineseNumber(s), v, s);
});

test("中文数字：口语省略", () => {
  assert.equal(parseChineseNumber("一万二"), 12000);
  assert.equal(parseChineseNumber("三千五"), 3500);
  assert.equal(parseChineseNumber("一百二"), 120);
  assert.equal(parseChineseNumber("二万五"), 25000);
  assert.equal(parseChineseNumber("一万二千三"), 12300);
  assert.equal(parseChineseNumber("三万五千"), 35000);
});

test("中文数字：零位", () => {
  assert.equal(parseChineseNumber("一万零三百"), 10300);
  assert.equal(parseChineseNumber("一千零五"), 1005);
  assert.equal(parseChineseNumber("一万零三"), 10003);
  assert.equal(parseChineseNumber("十万零三百"), 100300);
  assert.equal(parseChineseNumber("一万二千零三"), 12003);
});

test("中文数字：两、小数点与阿拉伯数字", () => {
  assert.equal(parseChineseNumber("两百"), 200);
  assert.equal(parseChineseNumber("两万"), 20000);
  assert.equal(parseChineseNumber("三点五"), 3.5);
  assert.equal(parseChineseNumber("一点五万"), 15000);
  assert.equal(parseChineseNumber("42"), 42);
  assert.equal(parseChineseNumber("3.14"), 3.14);
  assert.equal(parseChineseNumber("1,200"), 1200);
  assert.equal(parseChineseNumber("1,200.5"), 1200.5);
  assert.equal(parseChineseNumber("3万"), 30000);
  assert.equal(parseChineseNumber("1.5万"), 15000);
  assert.equal(parseChineseNumber("１２３"), 123);
  assert.equal(parseChineseNumber(7), 7);
});

test("中文数字：非法输入返回 null 不抛错", () => {
  for (const bad of ["", " ", "abc", "一二三", "十十", "一百千", "一万万", "三三",
    "点五", "三点", "1,20", "三a", null, undefined, {}, [], NaN]) {
    assert.equal(parseChineseNumber(bad), null, String(bad));
  }
});

/* ---------- numericLedger：类别抽取 ---------- */

test("各类别抽取：年龄/境界/金额/距离/时间/人数/重量/百分比", () => {
  const ledger = numericLedger(novelOf([
    "少年十八岁。修为已是炼气三层，师姐筑基二重。" +
    "他有三百两银子与两千灵石，花了五块钱。" +
    "山门在三百里外，城墙高六尺，路程十公里。" +
    "闭关三个月，赶路两个时辰，休息三天，修炼了三年。" +
    "村里来了三十人，派出五名弟子。" +
    "行囊五十斤，茶叶二两。胜算百分之三十，另有40%把握。"
  ], []));
  const cats = {};
  for (const e of ledger.entries) (cats[e.category] = cats[e.category] || []).push(e);
  assert.deepEqual(Object.keys(cats).sort(),
    ["人数", "境界", "年龄", "时间", "百分比", "距离", "重量", "金额"].sort());
  assert.equal(byRaw(ledger, "十八岁").value, 18);
  assert.equal(byRaw(ledger, "炼气三层").value, 3);
  assert.equal(byRaw(ledger, "筑基二重").unit, "重");
  assert.equal(byRaw(ledger, "三百两银子").value, 300);
  assert.equal(byRaw(ledger, "两千灵石").value, 2000);
  assert.equal(byRaw(ledger, "三百里").category, "距离");
  assert.equal(byRaw(ledger, "三个月").value, 3);
  assert.equal(byRaw(ledger, "三个月").unit, "月");
  assert.equal(byRaw(ledger, "两个时辰").unit, "时辰");
  assert.equal(byRaw(ledger, "三十人").value, 30);
  assert.equal(byRaw(ledger, "五名").category, "人数");
  assert.equal(byRaw(ledger, "五十斤").value, 50);
  assert.equal(byRaw(ledger, "百分之三十").value, 30);
  assert.equal(byRaw(ledger, "40%").value, 40);
  // 条目字段齐全
  const first = ledger.entries[0];
  assert.equal(first.chapterIndex, 0);
  assert.equal(first.chapterId, "c1");
  assert.equal(first.chapterTitle, "第1回");
  assert.equal(first.owner, null);
  assert.equal(first.ownerLabel, "未归属");
  assert.ok(first.context.includes("十八岁"));
});

test("中文与阿拉伯混排金额：口语省略 / 3万 / 千分位", () => {
  const ledger = numericLedger(novelOf([
    "他有一万二灵石，欠了3万金币，身上还剩1,200元。"
  ], []));
  assert.equal(byRaw(ledger, "一万二灵石").value, 12000);
  assert.equal(byRaw(ledger, "3万金币").value, 30000);
  assert.equal(byRaw(ledger, "1,200元").value, 1200);
});

test("年龄与时间区分：岁归年龄、年归时间", () => {
  const ledger = numericLedger(novelOf(["沈青十八岁，离家已有十八年。"]));
  assert.equal(byRaw(ledger, "十八岁").category, "年龄");
  assert.equal(byRaw(ledger, "十八年").category, "时间");
});

test("重量的两与数字两消歧", () => {
  const ledger = numericLedger(novelOf(["茶叶三百两，另一包两百两，还有两斤米。"], []));
  assert.equal(byRaw(ledger, "三百两").value, 300);
  assert.equal(byRaw(ledger, "三百两").category, "重量");
  assert.equal(byRaw(ledger, "两百两").value, 200);
  assert.equal(byRaw(ledger, "两斤").value, 2);
});

/* ---------- 人物归属 ---------- */

test("人物归属：同句最近者、别名归主名、未归属", () => {
  const filler = "山".repeat(40);
  const ledger = numericLedger(novelOf([
    "沈青十八岁，林晚二十岁。阿青已是炼气三层，晚晚筑基二重。" +
    filler + "外有三百里路。"
  ]));
  assert.equal(byRaw(ledger, "十八岁").owner, "沈青");
  assert.equal(byRaw(ledger, "二十岁").owner, "林晚");
  assert.equal(byRaw(ledger, "炼气三层").owner, "沈青"); // 阿青是别名
  assert.equal(byRaw(ledger, "筑基二重").owner, "林晚"); // 晚晚是别名
  assert.equal(byRaw(ledger, "三百里").owner, null);
  assert.equal(byRaw(ledger, "三百里").ownerLabel, "未归属");
});

test("人物归属：上一句话题在窗口内认、窗口为 0 不认", () => {
  const novel = novelOf(["沈青推开门。十八岁的少年笑了。"]);
  assert.equal(numericLedger(novel).entries[0].owner, "沈青");
  assert.equal(numericLedger(novel, { ownerWindow: 0 }).entries[0].owner, null);
});

test("人物归属：下一句新主语不抢归属", () => {
  const ledger = numericLedger(novelOf(["沈青怀里揣着三百两银子。林晚推门进来。"]));
  assert.equal(byRaw(ledger, "三百两银子").owner, "沈青");
});

/* ---------- 分组 / 变化 / 可疑倒退 ---------- */

test("变化序列置顶：changedGroups 与 groups 顺序", () => {
  const ledger = numericLedger(novelOf([
    "沈青十八岁，有三百灵石。林晚二十岁。",
    "沈青十九岁，有五百灵石。林晚二十岁。"
  ]));
  assert.ok(ledger.changedGroups.length >= 2);
  const firstUnchanged = ledger.groups.findIndex((g) => !g.changed);
  const lastChanged = ledger.groups.map((g) => g.changed).lastIndexOf(true);
  assert.ok(lastChanged < firstUnchanged, "变化组应全部排在未变化组之前");
  const ageGroup = ledger.groups.find((g) => g.category === "年龄" && g.owner === "沈青");
  assert.equal(ageGroup.changed, true);
  assert.deepEqual(ageGroup.values, [18, 19]);
  assert.deepEqual(ageGroup.sequence.map((s) => s.value), [18, 19]);
  assert.equal(ageGroup.firstValue, 18);
  assert.equal(ageGroup.lastValue, 19);
  const linAge = ledger.groups.find((g) => g.category === "年龄" && g.owner === "林晚");
  assert.equal(linAge.changed, false);
});

test("年龄倒退标 suspicious（条目与组）", () => {
  const ledger = numericLedger(novelOf([
    "林晚二十岁。", "林晚十九岁。"
  ]));
  const entries = ledger.entries.filter((e) => e.category === "年龄");
  assert.equal(entries[0].suspicious, false);
  assert.equal(entries[1].suspicious, true);
  const group = ledger.groups.find((g) => g.category === "年龄");
  assert.equal(group.suspicious, true);
  assert.equal(group.sequence[1].suspicious, true);
  assert.equal(ledger.summary.suspiciousCount, 1);
  assert.equal(ledger.groups[0], group); // 可疑组最置顶
});

test("境界倒退标 suspicious；突破到下一境界不标", () => {
  const back = numericLedger(novelOf(["沈青炼气五层。", "沈青炼气三层。"]));
  assert.equal(back.entries[1].suspicious, true);
  const up = numericLedger(novelOf(["沈青炼气九层。", "沈青筑基一层。"]));
  assert.equal(up.entries[1].suspicious, false);
  assert.equal(up.groups.find((g) => g.category === "境界").suspicious, false);
});

test("不同单位不混比变化：里与尺同组但不算变化", () => {
  const ledger = numericLedger(novelOf(["山门三百里外，城墙六尺高。"], []));
  const group = ledger.groups.find((g) => g.category === "距离");
  assert.deepEqual(group.units.sort(), ["尺", "里"]);
  assert.equal(group.changed, false);
});

/* ---------- 过滤 / 搜索 ---------- */

test("options 过滤：category（中文名/key/数组）、owner、未归属、关键词", () => {
  const novel = novelOf([
    "沈青十八岁，炼气三层。林晚二十岁。" + "山".repeat(40) + "外有三百里路。"
  ]);
  assert.ok(numericLedger(novel, { category: "年龄" }).entries
    .every((e) => e.category === "年龄"));
  assert.equal(numericLedger(novel, { category: "age" }).entries.length, 2);
  assert.equal(numericLedger(novel, { category: ["年龄", "境界"] }).entries.length, 3);
  assert.ok(numericLedger(novel, { owner: "沈青" }).entries
    .every((e) => e.owner === "沈青"));
  const unowned = numericLedger(novel, { owner: "未归属" });
  assert.equal(unowned.entries.length, 1);
  assert.equal(unowned.entries[0].rawText, "三百里");
  assert.ok(numericLedger(novel, { keyword: "炼气" }).entries.some((e) => e.rawText === "炼气三层"));
  assert.ok(numericLedger(novel, { keyword: "林晚" }).entries.length >= 1);
assert.equal(numericLedger(novel, { keyword: "三百里" }).entries.length, 1);
  assert.equal(numericLedger(novel, { keyword: "不存在的词" }).entries.length, 0);
});

/* ---------- 误报守卫 ---------- */

test("误报守卫：章节号 / 页码 / 序数不抽", () => {
  const ledger = numericLedger(novelOf([
    "第三章共十页，他翻到第5页，又看了一遍第一节。"
  ], []));
  assert.equal(ledger.entries.length, 0);
});

test("误报守卫：人数一作量词泛指不抽，明确数量语境才抽", () => {
  const generic = numericLedger(novelOf([
    "一个人走在路上，一名弟子跟在后面，一位老者站在桥头。"
  ], []));
  assert.equal(generic.entries.filter((e) => e.category === "人数").length, 0);
  const explicit = numericLedger(novelOf([
    "山洞里只有一人。村里共三十人，派出两名弟子。"
  ], []));
  const people = explicit.entries.filter((e) => e.category === "人数");
  assert.deepEqual(people.map((e) => e.value), [1, 30, 2]);
});

test("误报守卫：无境界语境的层/级、万岁、公元年份与日期不抽", () => {
  const ledger = numericLedger(novelOf([
    "一位老者站在三层楼上，台阶有三级。众人高呼万岁。2024年三月三日开市。"
  ], []));
  assert.equal(ledger.entries.length, 0);
});

test("境界语境成立时抽：突破到第X层、九品丹药", () => {
  const ledger = numericLedger(novelOf([
    "沈青突破到了第三层，炼出一枚九品丹药。"
  ]));
  const realm = ledger.entries.filter((e) => e.category === "境界");
  assert.deepEqual(realm.map((e) => e.value), [3, 9]);
});

/* ---------- 回收站 / 入参不变 / 非法入参 ---------- */

test("回收站章节跳过，chapterIndex 为原下标", () => {
  const novel = {
    title: "青云录",
    notes: NOTES,
    chapters: [
      { id: "c0", title: "删掉的", content: "沈青九十九岁。", trashed: true },
      { id: "c1", title: "正文", content: "沈青十八岁。" }
    ]
  };
  const ledger = numericLedger(novel);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].chapterIndex, 1);
  assert.equal(ledger.entries[0].chapterId, "c1");
  assert.equal(ledger.summary.chapterCount, 1);
});

test("入参不变：numericLedger 与 ledgerText 不修改入参", () => {
  const novel = novelOf(["沈青二十岁。", "沈青十九岁。"]);
  const snapshot = JSON.stringify(novel);
  const ledger = numericLedger(novel);
  assert.equal(JSON.stringify(novel), snapshot);
  const entriesSnapshot = JSON.stringify(ledger.entries);
  ledgerText(ledger.entries, "青云录");
  assert.equal(JSON.stringify(ledger.entries), entriesSnapshot);
});

test("空与非法入参不抛错", () => {
  for (const bad of [null, undefined, {}, { chapters: "x" }, 42, "text"]) {
    const ledger = numericLedger(bad);
    assert.deepEqual(ledger.entries, []);
    assert.deepEqual(ledger.groups, []);
    assert.deepEqual(ledger.changedGroups, []);
    assert.equal(ledger.summary.totalEntries, 0);
  }
  assert.deepEqual(numericLedger({ chapters: [null, { content: 5 }, {}] }).entries, []);
});

/* ---------- ledgerText ---------- */

test("ledgerText：按类别/人物分组、变化序列、可疑标记", () => {
  const ledger = numericLedger(novelOf([
    "沈青十八岁。林晚二十岁。" + "山".repeat(40) + "外有三百里路。",
    "沈青十九岁。林晚十九岁。"
  ]));
  const text = ledgerText(ledger);
  assert.ok(text.includes("《青云录》数值账本"));
  assert.ok(text.includes("\u3010年龄\u3011"));
  assert.ok(text.includes("\u3010距离\u3011"));
  assert.ok(text.includes("十八岁（第1章） → 十九岁（第2章）"));
  assert.ok(text.includes("⚠可疑倒退"));
  assert.ok(text.includes("未归属"));
  assert.ok(text.endsWith("\n"));
});

test("ledgerText：直接传 entries 数组、自定义标题、空账本", () => {
  const ledger = numericLedger(novelOf(["沈青十八岁。", "沈青十九岁。"]));
  const text = ledgerText(ledger.entries, "别名书");
  assert.ok(text.includes("《别名书》数值账本"));
  assert.ok(text.includes("十八岁（第1章） → 十九岁（第2章）"));
  assert.ok(ledgerText(null).includes("暂无数值条目"));
  assert.ok(ledgerText({ entries: [] }).includes("暂无数值条目"));
  assert.ok(ledgerText([]).includes("暂无数值条目"));
});

/* ---------- moveScene ---------- */

const THREE_SCENES = "第一场，沈青推开门。\n\n***\n\n第二场，林晚站在雨里。\n\n---\n\n第三场，天亮了。";

test("场景下移 / 上移：整块互换，分隔符原地不动", () => {
  const down = moveScene(THREE_SCENES, 0, "down");
  assert.equal(down.moved, true);
  assert.equal(down.sceneCount, 3);
  assert.equal(down.fromIndex, 0);
  assert.equal(down.toIndex, 1);
  assert.equal(down.text,
    "第二场，林晚站在雨里。\n\n***\n\n第一场，沈青推开门。\n\n---\n\n第三场，天亮了。");
  const up = moveScene(THREE_SCENES, 2, "up");
  assert.equal(up.moved, true);
  assert.equal(up.toIndex, 1);
  assert.equal(up.text,
    "第一场，沈青推开门。\n\n***\n\n第三场，天亮了。\n\n---\n\n第二场，林晚站在雨里。");
});

test("场景调序字数守恒：总字符数与去空白字数不变", () => {
  const text = "  第一段。\n第二段。  \n\n· · ·\n\n另一场只有一句。\n\n※※※\n\n尾声。\n";
  for (const [index, dir] of [[0, "down"], [1, "up"], [1, "down"], [2, "up"]]) {
    const r = moveScene(text, index, dir);
    assert.equal(r.moved, true);
    assert.equal(r.text.length, text.length);
    assert.equal(r.text.replace(/\s/g, "").length, text.replace(/\s/g, "").length);
    assert.equal(r.text.split("").sort().join(""), text.split("").sort().join(""));
  }
});

test("场景标记行分隔同样可调序，标记留在原位", () => {
  const text = "开场。\n\u3010场景二\u3011\n第二场。\n（转场）\n第三场。";
  const r = moveScene(text, 1, "down");
  assert.equal(r.moved, true);
  assert.equal(r.sceneCount, 3);
  assert.equal(r.text, "开场。\n\u3010场景二\u3011\n第三场。\n（转场）\n第二场。");
});

test("场景调序越界 / 单场景 / 非法入参：moved=false 且原文原样", () => {
  for (const [text, index, dir] of [
    [THREE_SCENES, 0, "up"],
    [THREE_SCENES, 2, "down"],
    [THREE_SCENES, 3, "up"],
    [THREE_SCENES, -1, "down"],
    [THREE_SCENES, 1.5, "down"],
    [THREE_SCENES, "1", "down"],
    [THREE_SCENES, 1, "left"],
    [THREE_SCENES, 1, null],
    ["只有一场，没有分隔符。", 0, "down"],
    ["", 0, "down"],
    ["***\n\n---", 0, "down"]
  ]) {
    const r = moveScene(text, index, dir);
    assert.equal(r.moved, false, JSON.stringify([index, dir]));
    assert.equal(r.text, text);
    assert.equal(r.toIndex, r.fromIndex);
  }
  assert.equal(moveScene("只有一场。", 0, "down").sceneCount, 1);
  assert.deepEqual(moveScene(null, 0, "down"),
    { text: "", moved: false, sceneCount: 0, fromIndex: 0, toIndex: 0 });
  assert.equal(moveScene(undefined, "x", "up").fromIndex, -1);
});

test("连续 / 章首章尾分隔符产生的空场景不计数", () => {
  const text = "***\n\n第一场。\n\n---\n\n***\n\n第二场。\n\n---\n";
  const r = moveScene(text, 0, "down");
  assert.equal(r.sceneCount, 2);
  assert.equal(r.moved, true);
  assert.ok(r.text.indexOf("第二场。") < r.text.indexOf("第一场。"));
  assert.equal(r.text.length, text.length);
});
