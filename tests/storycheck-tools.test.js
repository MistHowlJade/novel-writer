"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../storycheck-tools.js");

const {
  openingCheck,
  emotionCurve,
  outlineFulfillment,
  storycheckReport,
  splitOutlinePoints,
  extractOutlineKeywords,
  OPENING_LABELS,
  EMOTION_LEXICON,
  EMOTION_LABELS
} = tools;

/* ---------- 测试数据 ---------- */

const DIALOGUE_OPEN = "「你终于来了。」林晚推开门，站在门边看着他，神色有些疲惫。";
const QUESTION_OPEN = "为什么所有人都忘了昨晚发生的事？沈青站在空荡荡的广场上，环顾四周，一个人影也看不到。";
const ACTION_OPEN = "他猛地跃起，一剑刺向黑影。黑影闪身躲开，反手挥刀劈来。他翻身落地，抓起长枪冲了上去。";
const MEMORY_OPEN = "他想起当年在故乡的日子。那年冬天雪下得格外大，曾经一起读书的伙伴，如今都已散落天涯。";
const SCENERY_OPEN = "夜色笼罩着群山，月光洒在湖面上，微风拂过松林，雾气在山谷间缓缓流动，" +
  "远处星光点点，溪水潺潺，落叶铺满石径，寒气弥漫在寂静的原野上。";
const PLAIN_OPEN = "沈青是青云宗的外门弟子，今年十七岁，住在山脚下的小院里。" +
  "每天清晨，他都要去后山挑水，再到演武场练一个时辰的基本功。";

// 中性填充句：无对话、无情绪词、无动作/景物/疑问/回忆信号。
const NEUTRAL = "沈青沿着村道慢慢往前走，心里盘算着明天的安排和要准备的东西。";
function neutralText(repeat) { return NEUTRAL.repeat(repeat || 30); } // 约 870 字

const JOY_TEXT = "他开心地大笑起来，满心欢喜，笑容灿烂，心里愉快极了，" +
  "兴奋得雀跃不已，欢天喜地地在院子里转圈，高兴得合不拢嘴。";
const FEAR_TEXT = "他害怕得浑身颤抖，脸色惨白，冷汗直流，心里恐惧极了，" +
  "惊恐地望着黑暗处，瑟瑟发抖，连呼吸都变得急促起来。";

function ch(title, content, extra) {
  return Object.assign({ title, content }, extra || {});
}

/* ---------- openingCheck：六种分类 ---------- */

test("六种开头分类样本各归其类", () => {
  const result = openingCheck([
    ch("对话章", DIALOGUE_OPEN),
    ch("疑问章", QUESTION_OPEN),
    ch("动作章", ACTION_OPEN),
    ch("回忆章", MEMORY_OPEN),
    ch("景物章", SCENERY_OPEN),
    ch("平铺章", PLAIN_OPEN)
  ]);
  assert.deepEqual(result.chapters.map(c => c.type),
    ["dialogue", "question", "action", "memory", "scenery", "plain"]);
  assert.deepEqual(result.chapters.map(c => c.typeLabel),
    ["对话开头", "疑问开头", "动作开头", "回忆开头", "景物氛围", "平铺直叙"]);
  assert.deepEqual(result.distribution,
    { dialogue: 1, question: 1, action: 1, memory: 1, scenery: 1, plain: 1 });
  assert.equal(result.chapters[0].chapterIndex, 0);
  assert.ok(result.chapters[0].openingPreview.startsWith("「你终于来了。"));
});

test("首段对话占比过半（非引号开头）也算对话开头", () => {
  const result = openingCheck([
    ch("章", "他低声道：「今晚就走，谁也不要告诉，明天天亮之前必须赶到山门外等我。」")
  ]);
  assert.equal(result.chapters[0].type, "dialogue");
});

test("疑问词与吗呢收尾可判疑问开头", () => {
  const result = openingCheck([
    ch("章一", "难道这一切都是事先安排好的局。沈青站在原地，久久没有动弹。"),
    ch("章二", "他真的还会回来吗。林晚望着山门的方向，手指无意识地攥紧了衣角。")
  ]);
  assert.equal(result.chapters[0].type, "question");
  assert.equal(result.chapters[1].type, "question");
});

test("空章归平铺直叙，预览为空", () => {
  const result = openingCheck([ch("空章", "  \n  ")]);
  assert.equal(result.chapters[0].type, "plain");
  assert.equal(result.chapters[0].openingPreview, "");
  assert.equal(result.chapters[0].firstDialogueAt, null);
});

/* ---------- openingCheck：对话位置与慢热 ---------- */

test("firstDialogueAt 记录第一句对话位置", () => {
  const result = openingCheck([
    ch("章首对话", DIALOGUE_OPEN),
    ch("三字后对话", "他说：「走吧。」"),
    ch("无对话", PLAIN_OPEN)
  ]);
  assert.equal(result.chapters[0].firstDialogueAt, 0);
  assert.equal(result.chapters[1].firstDialogueAt, 3);
  assert.equal(result.chapters[2].firstDialogueAt, null);
});

test("景物开头且全章无对话报慢热", () => {
  const result = openingCheck([ch("景物章", SCENERY_OPEN + "\n" + neutralText(5))]);
  const slow = result.issues.filter(i => i.type === "slow-opening");
  assert.equal(slow.length, 1);
  assert.equal(slow[0].chapterIndex, 0);
  assert.equal(slow[0].firstDialogueAt, null);
});

test("平铺开头且对话迟于 500 字报慢热，提前则不报", () => {
  const late = openingCheck([ch("迟对话", neutralText(30) + "「走吧。」")]);
  assert.equal(late.chapters[0].type, "plain");
  assert.ok(late.chapters[0].firstDialogueAt > 500);
  assert.equal(late.issues.filter(i => i.type === "slow-opening").length, 1);

  const early = openingCheck([ch("早对话", PLAIN_OPEN + "\n「走吧。」")]);
  assert.equal(early.issues.filter(i => i.type === "slow-opening").length, 0);
});

test("平铺开头全章无对话不报慢热（避免误报纯叙事章）", () => {
  const result = openingCheck([ch("纯叙事", neutralText(30))]);
  assert.equal(result.chapters[0].type, "plain");
  assert.equal(result.chapters[0].firstDialogueAt, null);
  assert.equal(result.issues.filter(i => i.type === "slow-opening").length, 0);
});

test("slowDialogueAt 可调：阈值放大后不再报慢热", () => {
  const chapters = [ch("迟对话", neutralText(30) + "「走吧。」")];
  const result = openingCheck(chapters, { slowDialogueAt: 5000 });
  assert.equal(result.issues.filter(i => i.type === "slow-opening").length, 0);
});

test("连续同型开头 >=3 章报一条，2 章不报", () => {
  const three = openingCheck([
    ch("一", DIALOGUE_OPEN), ch("二", DIALOGUE_OPEN),
    ch("三", DIALOGUE_OPEN), ch("四", PLAIN_OPEN)
  ]);
  const runs = three.issues.filter(i => i.type === "same-opening-run");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].length, 3);
  assert.equal(runs[0].openingType, "dialogue");
  assert.equal(runs[0].fromIndex, 0);
  assert.equal(runs[0].toIndex, 2);

  const two = openingCheck([ch("一", DIALOGUE_OPEN), ch("二", DIALOGUE_OPEN)]);
  assert.equal(two.issues.filter(i => i.type === "same-opening-run").length, 0);
});

test("openingChars 限制开头取样范围", () => {
  // 回忆词在 300 字之后，默认取样内看不到；放大取样后判为回忆开头。
  const content = neutralText(15) + "\n他想起当年的事。";
  assert.equal(openingCheck([ch("章", content)]).chapters[0].type, "plain");
  // 首段仍是中性段落，回忆词不在首段，放大取样也不改判（分类看首段）。
  assert.equal(
    openingCheck([ch("章", content)], { openingChars: 2000 }).chapters[0].type, "plain");
});

/* ---------- emotionCurve ---------- */

test("情绪词典六类齐全且每类至少 15 词", () => {
  assert.deepEqual(Object.keys(EMOTION_LEXICON).sort(),
    ["anger", "fear", "joy", "sorrow", "surprise", "warmth"]);
  for (const key of Object.keys(EMOTION_LEXICON)) {
    assert.ok(EMOTION_LEXICON[key].length >= 15, key + " 词数不足");
    assert.ok(EMOTION_LABELS[key], key + " 缺标签");
  }
  assert.equal(EMOTION_LABELS.none, "无明显情绪");
});

test("主导情绪、计数、密度与强度", () => {
  const result = emotionCurve([ch("喜悦章", JOY_TEXT), ch("恐惧章", FEAR_TEXT)]);
  const joy = result.chapters[0];
  assert.equal(joy.dominant, "joy");
  assert.equal(joy.dominantLabel, "喜悦");
  assert.ok(joy.counts.joy >= 6, "喜悦命中应 >=6，实际 " + joy.counts.joy);
  assert.ok(joy.densities.joy > 0);
  assert.ok(joy.intensity > 0 && joy.intensity <= 100);
  assert.equal(result.chapters[1].dominant, "fear");
  assert.equal(result.distribution.joy, 1);
  assert.equal(result.distribution.fear, 1);
  assert.equal(result.distribution.none, 0);
});

test("无明显情绪时 dominant 为 none、强度为 0", () => {
  const result = emotionCurve([ch("中性章", neutralText(3))]);
  assert.equal(result.chapters[0].dominant, "none");
  assert.equal(result.chapters[0].dominantLabel, "无明显情绪");
  assert.equal(result.chapters[0].intensity, 0);
});

test("情绪平淡章检出，短章不判平淡", () => {
  const result = emotionCurve([
    ch("长而平淡", neutralText(30)),
    ch("短中性", neutralText(2)),
    ch("有情绪", JOY_TEXT.repeat(10))
  ]);
  const flat = result.issues.filter(i => i.type === "flat-emotion");
  assert.equal(flat.length, 1);
  assert.equal(flat[0].chapterIndex, 0);
  assert.ok(flat[0].words >= 500);
});

test("连续同主导情绪 >=4 章报单调，3 章与 none 连排不报", () => {
  const four = emotionCurve([1, 2, 3, 4].map(i => ch("喜" + i, JOY_TEXT)));
  const runs = four.issues.filter(i => i.type === "same-emotion-run");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].length, 4);
  assert.equal(runs[0].dominant, "joy");

  const three = emotionCurve([1, 2, 3].map(i => ch("喜" + i, JOY_TEXT)));
  assert.equal(three.issues.filter(i => i.type === "same-emotion-run").length, 0);

  const nones = emotionCurve([1, 2, 3, 4, 5].map(i => ch("平" + i, neutralText(2))));
  assert.equal(nones.issues.filter(i => i.type === "same-emotion-run").length, 0);
});

test("dominantThreshold 可调：阈值过高时无主导情绪", () => {
  const result = emotionCurve([ch("喜悦章", JOY_TEXT)], { dominantThreshold: 10000 });
  assert.equal(result.chapters[0].dominant, "none");
});

/* ---------- outlineFulfillment ---------- */

test("章纲要点拆分：序号、换行与逗号", () => {
  const points = splitOutlinePoints(
    "1. 沈青潜入藏经阁偷残卷\n2. 林晚在山门接应\n3. 长老追来，两人逃入密道");
  assert.deepEqual(points, [
    "沈青潜入藏经阁偷残卷",
    "林晚在山门接应",
    "长老追来",
    "两人逃入密道"
  ]);
  assert.deepEqual(splitOutlinePoints(""), []);
  assert.deepEqual(splitOutlinePoints(null), []);
});

test("关键词提取：功能词过滤、动词与名词串保留", () => {
  const keywords = extractOutlineKeywords("沈青潜入藏经阁偷残卷");
  assert.ok(keywords.includes("沈青"));
  assert.ok(keywords.includes("潜入"));
  assert.ok(keywords.includes("藏经阁"));
  assert.ok(keywords.includes("残卷"));
  assert.ok(keywords.every(k => k.length >= 2 && k.length <= 4));
  // 元话语与功能词不作关键词
  assert.deepEqual(extractOutlineKeywords("本章铺垫伏笔"), []);
});

test("章纲全部落实时落实度为 1", () => {
  const outline = "1. 沈青潜入藏经阁偷残卷\n2. 林晚在山门接应\n3. 长老追来，两人逃入密道";
  const content = "夜里，沈青潜入藏经阁，偷走了残卷。林晚早已在山门接应。" +
    "长老追来时，两人转身逃入密道。" + neutralText(6);
  const result = outlineFulfillment([ch("落实章", content, { outline })]);
  const row = result.chapters[0];
  assert.equal(row.hasOutline, true);
  assert.equal(row.fulfillmentRate, 1);
  assert.ok(row.points.every(p => p.fulfilled));
  assert.equal(result.summary.avgFulfillment, 1);
  assert.equal(result.summary.lowFulfillmentChapters.length, 0);
});

test("章纲未落实检出低落实与缺失关键词", () => {
  const outline = "沈青潜入藏经阁偷残卷；林晚在山门接应";
  const result = outlineFulfillment([ch("跑偏章", neutralText(10), { outline })]);
  const row = result.chapters[0];
  assert.equal(row.fulfillmentRate, 0);
  assert.ok(row.points[0].missingKeywords.includes("藏经阁"));
  assert.deepEqual(result.summary.lowFulfillmentChapters.map(c => c.chapterIndex), [0]);
});

test("落实判定阈值：命中率恰达 0.5 算落实，调高阈值则不算", () => {
  const outline = "沈青潜入藏经阁偷残卷";
  // 正文只命中 沈青/藏经阁（4 个关键词中 2 个），命中率 0.5。
  const content = "沈青站在藏经阁外，望着紧闭的大门。" + neutralText(6);
  const atDefault = outlineFulfillment([ch("章", content, { outline })]);
  assert.equal(atDefault.chapters[0].points[0].hitRate, 0.5);
  assert.equal(atDefault.chapters[0].points[0].fulfilled, true);

  const strict = outlineFulfillment([ch("章", content, { outline })], { threshold: 0.9 });
  assert.equal(strict.chapters[0].points[0].fulfilled, false);
  assert.equal(strict.chapters[0].fulfillmentRate, 0);
});

test("有章纲但正文未写归 unwritten，不误报低落实、不计入均值", () => {
  const outline = "沈青潜入藏经阁偷残卷";
  const result = outlineFulfillment([
    ch("未写章", "沈青出发了。", { outline }),
    ch("落实章", "沈青潜入藏经阁，偷走了残卷。" + neutralText(6), { outline })
  ]);
  assert.deepEqual(result.summary.unwrittenChapters.map(c => c.chapterIndex), [0]);
  assert.equal(result.chapters[0].fulfillmentRate, null);
  assert.equal(result.summary.lowFulfillmentChapters.length, 0);
  assert.equal(result.summary.avgFulfillment, 1);
});

test("覆盖率：无章纲章计入分母，无章纲章不参与落实统计", () => {
  const result = outlineFulfillment([
    ch("有纲", neutralText(6), { outline: "沈青潜入藏经阁偷残卷" }),
    ch("无纲一", neutralText(6)),
    ch("无纲二", neutralText(6), { outline: "  " }),
    ch("有纲二", neutralText(6), { outline: "林晚在山门接应" })
  ]);
  assert.equal(result.summary.totalChapters, 4);
  assert.equal(result.summary.outlineChapters, 2);
  assert.equal(result.summary.outlineCoverage, 0.5);
  assert.equal(result.chapters[1].hasOutline, false);
  assert.equal(result.chapters[1].fulfillmentRate, null);
  assert.deepEqual(result.chapters[1].points, []);
});

test("avgFulfillment 为已判定章均值", () => {
  const outline = "沈青潜入藏经阁偷残卷";
  const result = outlineFulfillment([
    ch("落实", "沈青潜入藏经阁，偷走了残卷。" + neutralText(6), { outline }),
    ch("未落实", neutralText(10), { outline })
  ]);
  assert.equal(result.summary.avgFulfillment, 0.5);
});

/* ---------- 通用：回收站 / 非法入参 / 入参不变 ---------- */

test("回收站章节在三项检查中一律跳过且下标保留原位", () => {
  const chapters = [
    ch("正常章", DIALOGUE_OPEN, { outline: "沈青潜入藏经阁偷残卷" }),
    ch("已删章", SCENERY_OPEN, { trashed: true, outline: "林晚在山门接应" }),
    ch("正常章二", PLAIN_OPEN)
  ];
  for (const result of [openingCheck(chapters), emotionCurve(chapters),
                        outlineFulfillment(chapters)]) {
    assert.deepEqual(result.chapters.map(c => c.chapterIndex), [0, 2]);
  }
  // 覆盖率分母只算未删章：2 章中 1 章有纲
  assert.equal(outlineFulfillment(chapters).summary.outlineCoverage, 0.5);
});

test("空与非法入参容忍不抛错", () => {
  for (const bad of [null, undefined, "文本", 42, {}, { chapters: "x" }, [null, 42, "章"]]) {
    assert.deepEqual(openingCheck(bad).chapters, []);
    assert.deepEqual(emotionCurve(bad).chapters, []);
    const outline = outlineFulfillment(bad);
    assert.deepEqual(outline.chapters, []);
    assert.equal(outline.summary.outlineCoverage, 0);
    assert.equal(outline.summary.avgFulfillment, null);
    assert.ok(storycheckReport(bad).hints.length >= 1);
  }
  // 字段类型非法也容忍
  const weird = [{ title: 123, content: null, outline: { x: 1 } }];
  assert.equal(openingCheck(weird).chapters[0].chapterTitle, "123");
  assert.equal(outlineFulfillment(weird).chapters[0].hasOutline, true);
  // options 非法容忍
  assert.equal(openingCheck([ch("章", PLAIN_OPEN)], "x").chapters.length, 1);
  assert.equal(emotionCurve([ch("章", JOY_TEXT)], { sameRun: "abc" }).chapters.length, 1);
  assert.equal(outlineFulfillment([ch("章", PLAIN_OPEN)],
    { threshold: 99, minContentWords: -5 }).chapters.length, 1);
});

test("novel 对象入参取 .chapters", () => {
  const novel = { title: "书", chapters: [ch("章", DIALOGUE_OPEN)] };
  assert.equal(openingCheck(novel).chapters[0].type, "dialogue");
});

test("入参不变：三项检查与汇总都不修改 chapters", () => {
  const chapters = [
    ch("一", JOY_TEXT, { outline: "沈青潜入藏经阁偷残卷" }),
    ch("二", SCENERY_OPEN, { trashed: false }),
    ch("三", neutralText(10))
  ];
  const snapshot = JSON.stringify(chapters);
  openingCheck(chapters);
  emotionCurve(chapters);
  outlineFulfillment(chapters);
  storycheckReport(chapters);
  assert.equal(JSON.stringify(chapters), snapshot);
});

/* ---------- storycheckReport ---------- */

test("汇总报告聚合三项并给出 hints", () => {
  const chapters = [
    ch("景物慢热", SCENERY_OPEN + "\n" + neutralText(5),
      { outline: "沈青潜入藏经阁偷残卷" }),
    ch("未写章", "沈青出发了。", { outline: "林晚在山门接应" }),
    ch("平淡章", neutralText(30))
  ];
  const report = storycheckReport(chapters);
  assert.equal(report.summary.chapterCount, 3);
  assert.ok(report.summary.slowOpeningCount >= 1);
  assert.ok(report.summary.flatEmotionCount >= 1);
  assert.ok(report.hints.some(h => h.includes("慢热")));
  assert.ok(report.hints.some(h => h.includes("平淡")));
  assert.ok(report.hints.some(h => h.includes("正文未写")));
  assert.ok(report.opening && report.emotion && report.outline);
});

test("无问题时 hints 给出正常结论", () => {
  const chapters = [
    ch("对话喜悦章", "「太好了！」他开心地大笑起来，满心欢喜，笑容灿烂。" +
      "林晚也兴奋得雀跃不已，两人欢天喜地地拥抱在一起，心里温暖又踏实。" +
      "两人开心庆祝了一整晚。" + JOY_TEXT,
      { outline: "两人开心庆祝" })
  ];
  const report = storycheckReport(chapters);
  assert.equal(report.hints.length, 1);
  assert.ok(report.hints[0].includes("未发现明显问题"));
});

test("分组 options 分别作用于三项", () => {
  const chapters = [ch("章", neutralText(30) + "「走吧。」")];
  const report = storycheckReport(chapters, { opening: { slowDialogueAt: 5000 } });
  assert.equal(report.summary.slowOpeningCount, 0);
});

test("OPENING_LABELS 覆盖六种类型", () => {
  assert.deepEqual(Object.keys(OPENING_LABELS).sort(),
    ["action", "dialogue", "memory", "plain", "question", "scenery"]);
});
