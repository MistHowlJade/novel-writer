"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../stylecheck-tools.js");

const {
  consistencyCheck, appellationCheck, sentenceStyleCheck, stylecheckText,
  APPELLATION_GROUPS, CONNECTOR_WORDS
} = tools;

function novelOf(contents, title) {
  return {
    title: title || "青云录",
    chapters: contents.map((content, i) => ({
      id: "c" + (i + 1), title: "第" + (i + 1) + "回", content
    }))
  };
}
const groupByKind = (result, kind) => result.groups.filter((g) => g.kind === kind);

/* ---------- consistencyCheck：英文专名大小写 ---------- */

test("英文大小写混用：检出各形式次数/章节，建议统一为最多形式", () => {
  const result = consistencyCheck(novelOf([
    "他掏出iPhone，又看了看iphone。",
    "她喊了一声IPHONE，iPhone真好用。"
  ]));
  const groups = groupByKind(result, "english-case");
  assert.equal(groups.length, 1);
  const g = groups[0];
  assert.equal(g.key, "iphone");
  assert.equal(g.totalCount, 4);
  const byForm = Object.fromEntries(g.variants.map((v) => [v.form, v]));
  assert.equal(byForm.iPhone.count, 2);
  assert.equal(byForm.iphone.count, 1);
  assert.equal(byForm.IPHONE.count, 1);
  assert.deepEqual(byForm.iPhone.chapters, [
    { chapterIndex: 0, chapterTitle: "第1回", count: 1 },
    { chapterIndex: 1, chapterTitle: "第2回", count: 1 }
  ]);
  assert.ok(g.suggestion.includes("iPhone"));
  assert.equal(result.summary.englishCaseCount, 1);
  assert.ok(result.hints.some((h) => h.includes("英文词大小写混用")));
});

test("英文大小写并列：优先驼峰/首字母大写形式", () => {
  const camel = consistencyCheck(novelOf(["他在eBay上买东西，也逛ebay。"]));
  assert.ok(groupByKind(camel, "english-case")[0].suggestion.includes("eBay"));
  const cap = consistencyCheck(novelOf(["他叫Zhangsan，也有人叫他zhangsan。"]));
  assert.ok(groupByKind(cap, "english-case")[0].suggestion.includes("Zhangsan"));
});

test("误报守卫：The/the 等句首词、句首大写、单字母不报", () => {
  const result = consistencyCheck(novelOf([
    "The cat sat. And then the dog came, and it ran. " +
    "Hello world. 他低声说hello，又写了个A和a。"
  ]));
  assert.equal(groupByKind(result, "english-case").length, 0);
  assert.deepEqual(result.groups, []);
  assert.ok(result.hints[0].includes("未发现问题"));
});

test("误报守卫：短全大写缩写 ok/OK 不报，acronymMaxLength=0 可关闭", () => {
  const novel = novelOf(["他说ok，她喊了一声OK。"]);
  assert.equal(groupByKind(consistencyCheck(novel), "english-case").length, 0);
  assert.equal(
    groupByKind(consistencyCheck(novel, { acronymMaxLength: 0 }), "english-case").length, 1);
  // 词更长的小写/全大写照常报告。
  const longer = consistencyCheck(novelOf(["他用iphone，她用IPHONE。"]));
  assert.equal(groupByKind(longer, "english-case").length, 1);
});

test("误报守卫：全大写标题行不计数，ignoreWords 追加忽略", () => {
  const titled = consistencyCheck(novelOf(["IPHONE 发布会\n他用iphone拍照。"]));
  assert.equal(groupByKind(titled, "english-case").length, 0);
  const novel = novelOf(["他用iPhone，她用iphone。"]);
  assert.equal(groupByKind(consistencyCheck(novel), "english-case").length, 1);
  assert.equal(groupByKind(
    consistencyCheck(novel, { ignoreWords: ["iPhone"] }), "english-case").length, 0);
});

/* ---------- consistencyCheck：中阿数字混用 ---------- */

test("数字混用：按单位分组，两种写法次数/章节/实例，建议多数写法", () => {
  const result = consistencyCheck(novelOf([
    "沈青十六岁，离家三年。林晚十八岁。",
    "他今年16岁，走了3年。"
  ]));
  const groups = groupByKind(result, "number-style");
  assert.equal(groups.length, 2);
  const age = groups.find((g) => g.unit === "岁");
  const ageByForm = Object.fromEntries(age.variants.map((v) => [v.form, v]));
  assert.equal(ageByForm["中文数字"].count, 2);
  assert.equal(ageByForm["阿拉伯数字"].count, 1);
  assert.ok(ageByForm["中文数字"].examples.includes("十六岁"));
  assert.ok(ageByForm["阿拉伯数字"].examples.includes("16岁"));
  assert.deepEqual(ageByForm["阿拉伯数字"].chapters,
    [{ chapterIndex: 1, chapterTitle: "第2回", count: 1 }]);
  assert.ok(age.suggestion.includes("中文数字"));
  // 年：两种写法并列，优先中文数字。
  const year = groups.find((g) => g.unit === "年");
  assert.equal(year.variants[0].form, "中文数字");
  assert.ok(year.suggestion.includes("并列"));
  assert.equal(result.summary.numberStyleCount, 2);
});

test("数字混用：量词插入、百分比、重量两消歧", () => {
  const result = consistencyCheck(novelOf([
    "闭关三个月，胜算百分之三十，茶叶二两，另有三枚灵石。",
    "又过3个月，把握30%，茶叶2两，花了3枚灵石。"
  ]));
  const units = groupByKind(result, "number-style").map((g) => g.unit).sort();
  assert.deepEqual(units, ["%", "两", "月", "灵石"].sort());
});

test("数字守卫：序数、公元年份、万岁、单一写法不报", () => {
  const result = consistencyCheck(novelOf([
    "第三年他回来了，第3年又走了。2024年开市，众人高呼万岁。他等了三年。"
  ]));
  assert.equal(groupByKind(result, "number-style").length, 0);
});

/* ---------- consistencyCheck：全角字母数字 ---------- */

test("全角字母数字：位置/片段/半角建议，全角数字不重复报数字混用", () => {
  const result = consistencyCheck(novelOf([
    "编号ＡＢＣ，他今年１６岁。",
    "又见ＡＢＣ与ｘｙｚ。"
  ]));
  const groups = groupByKind(result, "fullwidth");
  assert.equal(groups.length, 1);
  const g = groups[0];
  assert.equal(g.totalCount, 4);
  const abc = g.variants.find((v) => v.form === "ＡＢＣ");
  assert.equal(abc.count, 2);
  assert.equal(abc.halfwidth, "ABC");
  assert.equal(g.occurrences.length, 4);
  assert.equal(g.occurrences[0].chapterIndex, 0);
  assert.ok(g.occurrences[0].context.includes("ＡＢＣ"));
  assert.ok(g.suggestion.includes("转半角"));
  assert.equal(result.summary.fullwidthCount, 4);
  // １６岁只归全角，不再触发中阿数字混用。
  assert.equal(groupByKind(result, "number-style").length, 0);
});

test("全角 occurrences 上限：截断列出但 totalCount 为真实总数", () => {
  const result = consistencyCheck(
    novelOf(["ＡＢ ＣＤ ＥＦ ＧＨ"]), { maxFullwidthOccurrences: 2 });
  const g = groupByKind(result, "fullwidth")[0];
  assert.equal(g.occurrences.length, 2);
  assert.equal(g.totalCount, 4);
});

/* ---------- appellationCheck ---------- */

test("称谓混用：检出次数/首现章节/首现语境与说明，单称呼不报", () => {
  const result = appellationCheck(novelOf([
    "师父摸了摸他的头，爸爸站在门外。妈妈端来热汤。",
    "他对师傅说，母亲已经睡了，师父也该休息了。"
  ]));
  const labels = result.groups.map((g) => g.label);
  assert.ok(labels.includes("师父/师傅"));
  assert.ok(labels.includes("妈妈/母亲/娘亲/娘"));
  assert.ok(!labels.some((l) => l.includes("爸爸"))); // 只出现爸爸一种，不报
  const master = result.groups.find((g) => g.label === "师父/师傅");
  const byForm = Object.fromEntries(master.forms.map((f) => [f.form, f]));
  assert.equal(byForm["师父"].count, 2);
  assert.equal(byForm["师傅"].count, 1);
  assert.equal(byForm["师父"].firstChapterIndex, 0);
  assert.equal(byForm["师傅"].firstChapterIndex, 1);
  assert.equal(byForm["师傅"].firstChapterTitle, "第2回");
  assert.ok(byForm["师父"].firstContext.includes("师父"));
  assert.ok(master.note.includes("师徒"));
  assert.equal(result.summary.groupCount, result.groups.length);
  assert.ok(result.summary.checkedGroupCount >= 16);
});

test("称谓守卫：姑娘的娘、老板娘的老板、小姐姐的小姐不误计", () => {
  const result = appellationCheck(novelOf([
    "姑娘和妈妈一起出门，老板娘招呼掌柜，小姐姐牵着妹妹。"
  ]));
  // 妈妈/掌柜/姑娘/妹妹各组都只出现一种称呼 -> 无混用。
  assert.deepEqual(result.groups, []);
});

test("称谓组表至少 16 组，每组有 forms 与 note；extraGroups/minFormCount", () => {
  assert.ok(APPELLATION_GROUPS.length >= 16);
  for (const g of APPELLATION_GROUPS) {
    assert.ok(g.forms.length >= 2, g.label);
    assert.ok(g.note.length > 0, g.label);
  }
  const novel = novelOf(["道长与道士同行，师父和师父、师傅都在。"]);
  const withExtra = appellationCheck(novel, {
    extraGroups: [{ label: "道长/道士", forms: ["道长", "道士"], note: "自定义组" },
      { forms: ["只有一个"] }, null, "junk"]
  });
  assert.ok(withExtra.groups.some((g) => g.label === "道长/道士"));
  // minFormCount=2：师傅只出现 1 次，该组只剩师父一种 -> 不报。
  const strict = appellationCheck(novel, { minFormCount: 2 });
  assert.ok(!strict.groups.some((g) => g.label === "师父/师傅"));
});

/* ---------- sentenceStyleCheck ---------- */

test("段首字分布与连续同首：占比、段号范围、引号段首取实义字", () => {
  const result = sentenceStyleCheck(novelOf([
    "沈青推开门。\n沈青走进去。\n沈青坐下。\n“林晚笑了。”\n夜色深了。"
  ]));
  assert.equal(result.paragraphStart.total, 5);
  const top = result.paragraphStart.top[0];
  assert.equal(top.char, "沈");
  assert.equal(top.count, 3);
  assert.equal(top.ratio, 0.6);
  assert.equal(top.percent, 60);
  assert.ok(result.paragraphStart.top.some((t) => t.char === "林")); // 不是引号
  assert.deepEqual(result.sameStartRuns, [{
    char: "沈", chapterIndex: 0, chapterTitle: "第1回",
    startParagraph: 1, endParagraph: 3, length: 3
  }]);
  assert.ok(result.reminders.some((r) => r.includes("连续 3 段")));
});

test("连续同段首不跨章判定", () => {
  const result = sentenceStyleCheck(novelOf([
    "沈青推开门。\n沈青走进去。",
    "沈青坐下。\n林晚笑了。"
  ]));
  assert.deepEqual(result.sameStartRuns, []);
});

test("连接词计数：长词遮罩、严格句首子计数", () => {
  const result = sentenceStyleCheck(novelOf([
    "然后他走了。他站起来，然后坐下。紧接着天亮了，接着出发。"
  ]));
  const byWord = Object.fromEntries(result.connectors.items.map((i) => [i.word, i]));
  assert.equal(byWord["然后"].count, 2);
  assert.equal(byWord["然后"].sentenceInitialCount, 1); // 逗号后不算严格句首
  assert.equal(byWord["紧接着"].count, 1);
  assert.equal(byWord["接着"].count, 1); // 紧接着不重复计接着
  assert.equal(result.connectors.totalCount, 4);
  assert.ok(CONNECTOR_WORDS.includes("与此同时"));
});

test("连接词密度超阈值提醒；阈值可调；小样本不提醒", () => {
  const dense = sentenceStyleCheck(novelOf(["然后他走过长街。".repeat(100)]));
  assert.ok(dense.summary.totalWords >= 500);
  assert.equal(dense.connectors.overThreshold, true);
  assert.ok(dense.reminders.some((r) => r.includes("连接词总密度")));
  assert.ok(dense.reminders.some((r) => r.includes("连接词「然后」")));
  const relaxed = sentenceStyleCheck(novelOf(["然后他走过长街。".repeat(100)]),
    { connectorThreshold: 1000, connectorWordThreshold: 1000 });
  assert.equal(relaxed.connectors.overThreshold, false);
  assert.ok(!relaxed.reminders.some((r) => r.includes("连接词")));
  const small = sentenceStyleCheck(novelOf(["然后然后然后。"]));
  assert.equal(small.connectors.overThreshold, false);
  assert.ok(small.reminders.some((r) => r.includes("样本太小")));
});

test("虚词密度：的/了/被/把 计数、密度、超阈值提醒与说明", () => {
  const dense = sentenceStyleCheck(novelOf(["他的书他的笔他的纸。".repeat(60)]));
  const de = dense.functionWords.find((f) => f.word === "的");
  assert.equal(de.count, 180);
  assert.equal(de.overThreshold, true);
  assert.ok(dense.reminders.some((r) => r.includes("虚词「的」") && r.includes("定语")));
  const custom = sentenceStyleCheck(
    novelOf(["他把书给了她，被她收下了。"]),
    { minWordsForDensity: 0, functionWordThresholds: { "了": 1, "被": 1, "把": 1 } });
  const byWord = Object.fromEntries(custom.functionWords.map((f) => [f.word, f]));
  assert.equal(byWord["把"].count, 1);
  assert.equal(byWord["了"].count, 2);
  assert.equal(byWord["被"].count, 1);
  assert.equal(byWord["被"].overThreshold, true);
  assert.ok(custom.reminders.some((r) => r.includes("被动句式")));
});

test("段首字过集中提醒（段数达标且占比超阈值）", () => {
  // 沈占 6/20=30%，且不连续出现，避免触发连续同首提醒干扰。
  const heads = [];
  for (let i = 0; i < 4; i++) heads.push("沈", "林", "夜", "风");
  heads.push("沈", "林", "沈", "夜");
  const paragraphs = heads.map((head) => head + "走过长街，看着远山。");
  const result = sentenceStyleCheck(novelOf([paragraphs.join("\n")]));
  assert.equal(result.paragraphStart.total, 20);
  assert.equal(result.paragraphStart.top[0].char, "沈");
  assert.ok(result.reminders.some((r) => r.includes("起笔过于集中")));
});

/* ---------- stylecheckText ---------- */

test("文本报告：三项各自导出（kind 推断与中文别名）", () => {
  const novel = novelOf([
    "师父用iPhone，师傅用iphone。沈青十六岁，他16岁。编号ＡＢ。\n" +
    "沈青推开门。\n沈青走进去。\n沈青坐下。"
  ]);
  const consistency = stylecheckText(consistencyCheck(novel));
  assert.ok(consistency.includes("《青云录》写法一致检查"));
  assert.ok(consistency.includes("iPhone"));
  assert.ok(consistency.includes("建议统一"));
  assert.ok(consistency.endsWith("\n"));
  const appellation = stylecheckText(appellationCheck(novel), "称谓体检");
  assert.ok(appellation.includes("称谓体检"));
  assert.ok(appellation.includes("师父/师傅"));
  assert.ok(appellation.includes("首现于第1章"));
  const sentence = stylecheckText(sentenceStyleCheck(novel), "sentence", "别名书");
  assert.ok(sentence.includes("《别名书》句式体检"));
  assert.ok(sentence.includes("段首字分布"));
  assert.ok(sentence.includes("连接词"));
  assert.ok(sentence.includes("虚词密度"));
});

test("文本报告：汇总对象合并导出、空结果与非法入参", () => {
  const novel = novelOf(["师父与师傅都在。"]);
  const combined = stylecheckText({
    consistency: consistencyCheck(novel),
    appellation: appellationCheck(novel),
    sentence: sentenceStyleCheck(novel)
  }, null, "青云录");
  assert.ok(combined.includes("写法一致检查"));
  assert.ok(combined.includes("称谓体检"));
  assert.ok(combined.includes("句式体检"));
  const empty = stylecheckText(consistencyCheck(novelOf(["一切正常。"])), "consistency");
  assert.ok(empty.includes("未发现写法混用"));
  assert.ok(stylecheckText(null).includes("暂无体检结果"));
  assert.ok(stylecheckText("junk", "consistency").includes("暂无体检结果"));
});

/* ---------- 通用：回收站 / 入参不变 / 空与非法入参 ---------- */

test("回收站章节跳过，chapterIndex 为原下标（三项一致）", () => {
  const novel = {
    title: "青云录",
    chapters: [
      { id: "c0", title: "删掉的", trashed: true,
        content: "师傅用IPHONE，九十九岁，编号ＸＹ。\n沈青一。\n沈青二。\n沈青三。" },
      { id: "c1", title: "正文", content: "师父用iphone，十六岁。\n林晚笑了。" },
      { id: "c2", title: "正文二", content: "师傅来了，他16岁。\n夜色深了。" }
    ]
  };
  const consistency = consistencyCheck(novel);
  assert.equal(consistency.summary.chapterCount, 2);
  const english = groupByKind(consistency, "english-case");
  assert.equal(english.length, 0); // IPHONE 只在回收站，不与 iphone 构成混用
  assert.equal(groupByKind(consistency, "fullwidth").length, 0);
  const age = groupByKind(consistency, "number-style").find((g) => g.unit === "岁");
  assert.deepEqual(age.variants.find((v) => v.form === "中文数字").chapters,
    [{ chapterIndex: 1, chapterTitle: "正文", count: 1 }]);
  const appellation = appellationCheck(novel);
  const master = appellation.groups.find((g) => g.label === "师父/师傅");
  assert.equal(master.forms.find((f) => f.form === "师傅").firstChapterIndex, 2);
  const sentence = sentenceStyleCheck(novel);
  assert.deepEqual(sentence.sameStartRuns, []); // 回收站的连续沈段不计
  assert.equal(sentence.summary.chapterCount, 2);
});

test("入参不变：三项检查与文本导出不修改入参", () => {
  const novel = novelOf(["师父用iPhone，师傅用iphone，十六岁与16岁。\n沈青来了。"]);
  const snapshot = JSON.stringify(novel);
  const results = [consistencyCheck(novel), appellationCheck(novel), sentenceStyleCheck(novel)];
  results.forEach((r) => stylecheckText(r));
  assert.equal(JSON.stringify(novel), snapshot);
  const resultSnapshot = JSON.stringify(results[0]);
  stylecheckText(results[0], "consistency");
  assert.equal(JSON.stringify(results[0]), resultSnapshot);
});

test("空与非法入参安全返回空结果不抛错", () => {
  for (const bad of [null, undefined, {}, { chapters: "x" }, 42, "text", []]) {
    const consistency = consistencyCheck(bad);
    assert.deepEqual(consistency.groups, []);
    assert.ok(consistency.hints.length >= 1);
    const appellation = appellationCheck(bad);
    assert.deepEqual(appellation.groups, []);
    const sentence = sentenceStyleCheck(bad);
    assert.equal(sentence.paragraphStart.total, 0);
    assert.deepEqual(sentence.sameStartRuns, []);
    assert.equal(sentence.connectors.totalCount, 0);
    assert.equal(sentence.summary.totalWords, 0);
  }
  const weird = { chapters: [null, { content: 5 }, {}, { title: "空章", content: "" }] };
  assert.deepEqual(consistencyCheck(weird).groups, []);
  assert.deepEqual(appellationCheck(weird).groups, []);
  assert.equal(sentenceStyleCheck(weird).summary.chapterCount, 3);
  // 直接传 chapters 数组也容忍。
  assert.equal(consistencyCheck([{ title: "一", content: "iPhone与iphone" }])
    .summary.englishCaseCount, 1);
});
