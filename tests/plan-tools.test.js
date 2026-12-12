"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../plan-tools.js");
const {
  buildChapterPlanPrompt, parseChapterPlan, planToChapters,
  allocateWords, validatePlan, mergePlanIntoOutline,
  cnToNumber, numberToChinese, chapterNumberOf,
} = tools;

/* ---------- 小工具 ---------- */

test("cnToNumber / numberToChinese / chapterNumberOf：中文数字口径", () => {
  assert.equal(cnToNumber("十二"), 12);
  assert.equal(cnToNumber("一百零三"), 103);
  assert.equal(cnToNumber("两千"), 2000);
  assert.equal(cnToNumber("42"), 42);
  assert.equal(cnToNumber("一二"), null);
  assert.equal(cnToNumber(""), null);
  assert.equal(cnToNumber(null), null);
  assert.equal(numberToChinese(1), "一");
  assert.equal(numberToChinese(10), "十");
  assert.equal(numberToChinese(15), "十五");
  assert.equal(numberToChinese(20), "二十");
  assert.equal(numberToChinese(101), "一百零一");
  assert.equal(numberToChinese(110), "一百一十");
  assert.equal(numberToChinese(1010), "一千零一十");
  assert.equal(numberToChinese(10001), "一万零一");
  assert.equal(chapterNumberOf("第十二章 归途"), 12);
  assert.equal(chapterNumberOf("夜探王府"), null);
});

/* ---------- buildChapterPlanPrompt ---------- */

test("buildChapterPlanPrompt：全字段提示词含关键要求与格式", () => {
  const prompt = buildChapterPlanPrompt({
    novelTitle: "雾海长灯",
    genre: "东方玄幻",
    intro: "少年沈舟提灯渡雾海。",
    worldSummary: "雾海吞没航路，灯塔守夜人世代相传。",
    characters: [{ name: "沈舟", role: "主角" }, { name: "阿萝", role: "灯塔学徒" }, { name: "" }, "老船长", null],
    existingOutline: "第一卷 出海：沈舟离开灯塔。",
    recentSummaries: ["沈舟在雾中听见亡父的声音。", { title: "第九章 夜航", summary: "玉佩发烫。" }, ""],
    chapterCount: 5,
    wordsPerChapter: 2500,
    direction: "回收玉佩伏笔，引入海盗势力。",
    startNumber: 10,
  });
  assert.match(prompt, /雾海长灯/);
  assert.match(prompt, /东方玄幻/);
  assert.match(prompt, /少年沈舟提灯渡雾海/);
  assert.match(prompt, /灯塔守夜人/);
  assert.match(prompt, /沈舟（主角）/);
  assert.match(prompt, /阿萝（灯塔学徒）/);
  assert.match(prompt, /老船长/);
  assert.match(prompt, /第一卷 出海/);
  assert.match(prompt, /亡父的声音/);
  assert.match(prompt, /第九章 夜航：玉佩发烫/);
  assert.match(prompt, /回收玉佩伏笔/);
  assert.match(prompt, /从第10章起/);
  assert.match(prompt, /第10章到第14章/);
  // 输出格式钉死为可解析的竖线格式
  assert.match(prompt, /第10章 标题 \| 章纲：…… \| 目标字数：2500/);
  assert.match(prompt, /每章占一行，共 5 行/);
  assert.match(prompt, /冲突/);
  assert.match(prompt, /章末钩子/);
  assert.match(prompt, /承接已有大纲/);
  assert.match(prompt, /不要写小说正文/);
  assert.match(prompt, /不要输出正文/);
  // 段标题方括号包裹（用 charCode 拼，避免编辑工具吞掉整段）
  const B = (s) => String.fromCharCode(0x3010) + s + String.fromCharCode(0x3011);
  for (const h of ["作品信息", "世界观", "主要人物", "已有大纲", "最近章节摘要", "本次规划方向", "输出要求"]) {
    assert.ok(prompt.includes(B(h)), "应含段标题 " + h);
  }
});

test("buildChapterPlanPrompt：空字段省略对应段落，默认值生效", () => {
  const prompt = buildChapterPlanPrompt({});
  assert.match(prompt, /接下来的 10 章/);
  assert.match(prompt, /第1章 标题 \| 章纲：…… \| 目标字数：3000/);
  assert.doesNotMatch(prompt, /作品信息/);
  assert.doesNotMatch(prompt, /世界观/);
  assert.doesNotMatch(prompt, /主要人物/);
  assert.doesNotMatch(prompt, /已有大纲】/);
  assert.doesNotMatch(prompt, /最近章节摘要/);
  assert.doesNotMatch(prompt, /本次规划方向/);
  // 非法入参不抛错
  assert.match(buildChapterPlanPrompt(null), /接下来的 10 章/);
  assert.match(buildChapterPlanPrompt("乱填"), /接下来的 10 章/);
  assert.match(buildChapterPlanPrompt({ chapterCount: "abc", wordsPerChapter: -5 }), /目标字数：3000/);
});

test("buildChapterPlanPrompt：章数与字数夹在合理范围，不改入参", () => {
  const input = { chapterCount: 999, wordsPerChapter: 999999, characters: [{ name: "沈舟" }] };
  const snapshot = JSON.parse(JSON.stringify(input));
  const prompt = buildChapterPlanPrompt(input);
  assert.match(prompt, /接下来的 100 章/);
  assert.match(prompt, /目标字数：20000/);
  assert.deepEqual(input, snapshot);
});

/* ---------- parseChapterPlan：多种格式 ---------- */

test("parseChapterPlan：竖线格式（提示词约定格式）", () => {
  const { items, warnings } = parseChapterPlan([
    "第1章 夜探王府 | 章纲：沈舟潜入王府寻找玉佩，却被侍卫发现。 | 目标字数：3000",
    "第2章 城楼决战 | 章纲：师徒在城楼对峙，阿萝赶来报信。 | 目标字数：3500",
  ].join("\n"));
  assert.deepEqual(warnings, []);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    number: 1,
    title: "第1章 夜探王府",
    outline: "沈舟潜入王府寻找玉佩，却被侍卫发现。",
    targetWords: 3000,
    raw: "第1章 夜探王府 | 章纲：沈舟潜入王府寻找玉佩，却被侍卫发现。 | 目标字数：3000",
  });
  assert.equal(items[1].targetWords, 3500);
});

test("parseChapterPlan：竖线格式变体（无章号 / 四段 / 纯字数段）", () => {
  const { items } = parseChapterPlan([
    "夜探王府 | 主角潜入王府寻找玉佩 | 3000字",
    "第2章 | 城楼决战 | 师徒对峙 | 3500",
    "归途 | 章纲：众人踏上归途",
  ].join("\n"));
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => [i.number, i.title, i.targetWords]), [
    [1, "夜探王府", 3000],
    [2, "第2章 城楼决战", 3500],
    [3, "归途", null],
  ]);
  assert.equal(items[0].outline, "主角潜入王府寻找玉佩");
  assert.equal(items[2].outline, "众人踏上归途");
});

test("parseChapterPlan：章标题行 + 下一行章纲标签", () => {
  const { items } = parseChapterPlan([
    "第一章 夜探王府",
    "章纲：沈舟潜入王府寻找玉佩。",
    "目标字数：3000",
    "第二章 城楼决战",
    "概要：师徒对峙，阿萝报信。",
    "第三章 归途",
    "内容：众人踏上归途，途中遇伏。",
  ].join("\n"));
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => [i.number, i.title, i.outline, i.targetWords]), [
    [1, "第一章 夜探王府", "沈舟潜入王府寻找玉佩。", 3000],
    [2, "第二章 城楼决战", "师徒对峙，阿萝报信。", null],
    [3, "第三章 归途", "众人踏上归途，途中遇伏。", null],
  ]);
});

test("parseChapterPlan：同行章纲（冒号 / 破折号 / 连字符分隔）", () => {
  const { items } = parseChapterPlan([
    "第1章 夜探王府：沈舟潜入王府寻找玉佩",
    "第2章 城楼决战 — 师徒在城楼对峙",
    "第3章 归途 - 众人踏上归途，伏笔回收",
    "第4章 新程 章纲：扬帆再出发",
  ].join("\n"));
  assert.deepEqual(items.map((i) => [i.title, i.outline]), [
    ["第1章 夜探王府", "沈舟潜入王府寻找玉佩"],
    ["第2章 城楼决战", "师徒在城楼对峙"],
    ["第3章 归途", "众人踏上归途，伏笔回收"],
    ["第4章 新程", "扬帆再出发"],
  ]);
});

test("parseChapterPlan：Markdown 标题与列表", () => {
  const { items } = parseChapterPlan([
    "## 章节计划",
    "## 第1章 夜探王府",
    "章纲：沈舟潜入王府。",
    "- 第2章 城楼决战 — 师徒对峙",
    "## 归途",
    "章纲：众人踏上归途。",
    "- 新程：扬帆再出发，新的海图出现",
  ].join("\n"));
  assert.deepEqual(items.map((i) => [i.number, i.title, i.outline]), [
    [1, "第1章 夜探王府", "沈舟潜入王府。"],
    [2, "第2章 城楼决战", "师徒对峙"],
    [3, "归途", "众人踏上归途。"],
    [4, "新程", "扬帆再出发，新的海图出现"],
  ]);
});

test("parseChapterPlan：编号列表与中文数字章号", () => {
  const { items } = parseChapterPlan([
    "1. 夜探王府：沈舟潜入王府寻找玉佩",
    "2、城楼决战 — 师徒对峙",
    "第十二章 归途：众人踏上归途",
    "第一百零三章 终局：雾海散尽，长灯重明",
  ].join("\n"));
  assert.deepEqual(items.map((i) => [i.number, i.title]), [
    [1, "夜探王府"],
    [2, "城楼决战"],
    [12, "第十二章 归途"],
    [103, "第一百零三章 终局"],
  ]);
});

test("parseChapterPlan：纯标题冒号章纲 + 章纲续行与要点列表并入", () => {
  const { items } = parseChapterPlan([
    "夜探王府：沈舟潜入王府寻找玉佩",
    "第一章 城楼决战",
    "- 师徒在城楼对峙，剑拔弩张",
    "- 阿萝赶来报信，局势逆转",
    "第二章 归途：众人踏上归途",
    "途中遭遇海盗埋伏，玉佩再次发烫。",
  ].join("\n"));
  assert.equal(items.length, 3);
  assert.equal(items[0].title, "夜探王府");
  assert.equal(items[1].outline, "师徒在城楼对峙，剑拔弩张；阿萝赶来报信，局势逆转");
  assert.equal(items[2].outline, "众人踏上归途；途中遭遇海盗埋伏，玉佩再次发烫。");
});

test("parseChapterPlan：前言、代码围栏、分隔线与结尾说明被忽略", () => {
  const { items, warnings } = parseChapterPlan([
    "好的，以下是为你规划的章节计划：",
    "```",
    "第1章 夜探 | 章纲：沈舟潜入王府。 | 目标字数：3000",
    "第2章 决战 | 章纲：师徒对峙。 | 目标字数：3000",
    "```",
    "---",
    "说明：以上计划可按需调整节奏。",
    "希望对你有帮助。",
  ].join("\n"));
  assert.equal(items.length, 2);
  assert.deepEqual(warnings, []);
  assert.equal(items[1].outline, "师徒对峙。");
});

test("parseChapterPlan：JSON 数组兜底", () => {
  const { items } = parseChapterPlan(JSON.stringify([
    { number: 7, title: "夜探", outline: "沈舟潜入王府。", targetWords: 3000 },
    { title: "第8章 决战", summary: "师徒对峙。", words: 3500 },
  ]));
  assert.deepEqual(items.map((i) => [i.number, i.title, i.outline, i.targetWords]), [
    [7, "夜探", "沈舟潜入王府。", 3000],
    [8, "第8章 决战", "师徒对峙。", 3500],
  ]);
});

test("parseChapterPlan：目标字数括号与行尾写法", () => {
  const { items } = parseChapterPlan([
    "第1章 夜探（目标字数：3000）：沈舟潜入王府",
    "第2章 决战：师徒对峙 约3500字",
  ].join("\n"));
  assert.equal(items[0].targetWords, 3000);
  assert.equal(items[0].title, "第1章 夜探");
  assert.equal(items[1].targetWords, 3500);
  assert.equal(items[1].outline, "师徒对峙");
});

/* ---------- parseChapterPlan：补号与 warning ---------- */

test("parseChapterPlan：无章号按顺序编号，startNumber 生效", () => {
  const text = ["夜探：潜入王府", "决战：师徒对峙", "归途：踏上归途"].join("\n");
  assert.deepEqual(parseChapterPlan(text).items.map((i) => i.number), [1, 2, 3]);
  assert.deepEqual(parseChapterPlan(text, { startNumber: 10 }).items.map((i) => i.number), [10, 11, 12]);
  // 混排：无号项接着上一个章号往后编
  const mixed = parseChapterPlan("第5章 夜探：潜入\n决战：对峙\n归途：回家");
  assert.deepEqual(mixed.items.map((i) => i.number), [5, 6, 7]);
  // numberMissing=false 时保留 null
  const noFill = parseChapterPlan(text, { numberMissing: false });
  assert.deepEqual(noFill.items.map((i) => i.number), [null, null, null]);
});

test("parseChapterPlan：重复章号与缺标题 / 缺章纲 warning", () => {
  const { items, warnings } = parseChapterPlan([
    "第1章 夜探：潜入王府",
    "第1章 决战：师徒对峙",
    "第二章",
    "章纲：只有章纲没有标题。",
    "第3章 归途",
  ].join("\n"));
  assert.equal(items.length, 4);
  assert.equal(items[2].title, "第二章"); // 缺标题用章号兜底，保留中文数字写法
  assert.ok(warnings.some((w) => w.includes("章号重复") && w.includes("第1章")));
  assert.ok(warnings.some((w) => w.includes("缺少标题") && w.includes("第二章")));
  assert.ok(warnings.some((w) => w.includes("缺少章纲") && w.includes("归途")));
});

test("parseChapterPlan：空 / 非法 / 解析不到任何项不抛错", () => {
  for (const bad of ["", "   \n  ", null, undefined, 42, {}]) {
    const { items, warnings } = parseChapterPlan(bad);
    assert.deepEqual(items, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /未解析到任何章节计划项/);
  }
  const prose = parseChapterPlan("这是一段没有计划结构的话。\n只是随便聊聊剧情走向而已，完全没有章节条目。");
  assert.deepEqual(prose.items, []);
  assert.match(prose.warnings[0], /未解析到任何章节计划项/);
});

test("parseChapterPlan：defaultTargetWords 补齐缺失字数", () => {
  const { items } = parseChapterPlan("第1章 夜探：潜入\n第2章 决战：对峙 | 目标字数：4000",
    { defaultTargetWords: 3000 });
  assert.deepEqual(items.map((i) => i.targetWords), [3000, 4000]);
});

/* ---------- planToChapters ---------- */

test("planToChapters：转章节草案，默认不生成 id", () => {
  const drafts = planToChapters([
    { number: 1, title: "第1章 夜探", outline: "潜入王府。", targetWords: 3000, raw: "原文" },
    { number: 2, title: "决战", outline: "师徒对峙。", targetWords: null },
  ]);
  assert.deepEqual(drafts, [
    { title: "第1章 夜探", content: "", outline: "潜入王府。", summary: "", status: "draft", targetWords: 3000 },
    { title: "第2章 决战", content: "", outline: "师徒对峙。", summary: "", status: "draft", targetWords: null },
  ]);
  assert.ok(!("id" in drafts[0]));
});

test("planToChapters：renumber 重排保留标题后缀，阿拉伯/中文两种风格", () => {
  const items = [
    { number: 1, title: "第一章 夜探", outline: "潜入。" },
    { number: 2, title: "第2章 决战", outline: "对峙。" },
    { number: 3, title: "归途", outline: "回家。" },
  ];
  assert.deepEqual(
    planToChapters(items, { startNumber: 10, renumber: true }).map((d) => d.title),
    ["第10章 夜探", "第11章 决战", "第12章 归途"]
  );
  assert.deepEqual(
    planToChapters(items, { startNumber: 10, renumber: true, titleStyle: "chinese" }).map((d) => d.title),
    ["第十章 夜探", "第十一章 决战", "第十二章 归途"]
  );
  // renumber 缺省 startNumber 时从首项章号起
  assert.deepEqual(
    planToChapters(items, { renumber: true }).map((d) => d.title),
    ["第1章 夜探", "第2章 决战", "第3章 归途"]
  );
});

test("planToChapters：不重排时保留原章号，无前缀标题接着上一章号补号", () => {
  const drafts = planToChapters([
    { number: 5, title: "第五章 夜探", outline: "" },
    { title: "决战", outline: "" },
    { title: "归途", outline: "" },
  ], { startNumber: 20 });
  assert.deepEqual(drafts.map((d) => d.title), ["第五章 夜探", "第6章 决战", "第7章 归途"]);
  // 全部无章号时从 startNumber 起补
  const plain = planToChapters([
    { title: "夜探", outline: "" },
    { title: "决战", outline: "" },
  ], { startNumber: 20 });
  assert.deepEqual(plain.map((d) => d.title), ["第20章 夜探", "第21章 决战"]);
});

test("planToChapters：idGen 注入、抛错容忍、非法条目跳过、入参不变", () => {
  const items = [
    { number: 1, title: "夜探", outline: "潜入。" },
    null, 42, "",
    { number: 2, title: "决战", outline: "对峙。" },
  ];
  const snapshot = JSON.parse(JSON.stringify(items));
  let seq = 0;
  const drafts = planToChapters(items, { idGen: () => "id-" + (++seq) });
  assert.deepEqual(drafts.map((d) => d.id), ["id-1", "id-2"]);
  const noId = planToChapters(items, { idGen: () => { throw new Error("boom"); } });
  assert.equal(noId.length, 2);
  assert.ok(!("id" in noId[0]));
  assert.deepEqual(items, snapshot);
  assert.deepEqual(planToChapters(null), []);
  assert.deepEqual(planToChapters("乱填"), []);
});

/* ---------- allocateWords ---------- */

test("allocateWords：均分取整到 100 且总和严格相等", () => {
  const items = [{ title: "a" }, { title: "b" }, { title: "c" }];
  const out = allocateWords(items, 10000);
  assert.deepEqual(out.map((i) => i.targetWords), [3400, 3300, 3300]);
  assert.equal(out.reduce((s, i) => s + i.targetWords, 0), 10000);
  assert.ok(out.every((i) => i.targetWords % 100 === 0));
});

test("allocateWords：按章纲长度权重分配", () => {
  const items = [
    { title: "长章纲", outline: "甲".repeat(90) },
    { title: "短章纲", outline: "乙".repeat(10) },
  ];
  const out = allocateWords(items, 6000);
  assert.deepEqual(out.map((i) => i.targetWords), [5000, 1000]);
  // 空章纲也有保底份额，不分到 0
  const withEmpty = allocateWords([{ outline: "甲".repeat(50) }, { outline: "" }], 3000);
  assert.ok(withEmpty[1].targetWords >= 100);
  assert.equal(withEmpty.reduce((s, i) => s + i.targetWords, 0), 3000);
});

test("allocateWords：总字数非 100 整数倍时总和为取整后总量", () => {
  const out = allocateWords([{ outline: "a" }, { outline: "b" }], 9950);
  assert.equal(out.reduce((s, i) => s + i.targetWords, 0), 10000);
  const small = allocateWords([{ outline: "a" }, { outline: "b" }, { outline: "c" }], 200);
  assert.equal(small.reduce((s, i) => s + i.targetWords, 0), 200);
});

test("allocateWords：totalWords 非法时原样返回，入参不变", () => {
  const items = [{ title: "a", outline: "章纲", targetWords: 1234 }];
  const snapshot = JSON.parse(JSON.stringify(items));
  for (const bad of [0, -100, NaN, Infinity, "abc", null, undefined, true]) {
    const out = allocateWords(items, bad);
    assert.deepEqual(out, snapshot);
    assert.notEqual(out, items); // 仍是复制品
    assert.notEqual(out[0], items[0]);
  }
  assert.deepEqual(allocateWords([], 10000), []);
  assert.deepEqual(allocateWords(null, 10000), []);
  allocateWords(items, 5000);
  assert.deepEqual(items, snapshot);
});

/* ---------- validatePlan ---------- */

test("validatePlan：合格计划 ok 且 stats 正确", () => {
  const result = validatePlan([
    { number: 1, title: "第1章 夜探", outline: "沈舟潜入王府寻找玉佩，却被侍卫发现。", targetWords: 3000 },
    { number: 2, title: "第2章 决战", outline: "师徒在城楼对峙，阿萝赶来报信。", targetWords: 3500 },
  ], { expectedCount: 2 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.stats, { count: 2, withOutline: 2, totalTargetWords: 6500 });
});

test("validatePlan：问题清单覆盖重复标题/空短章纲/字数异常/章号问题", () => {
  const result = validatePlan([
    { number: 1, title: "第1章 夜探", outline: "", targetWords: 100 },
    { number: 2, title: "第2章 夜探！", outline: "太短", targetWords: 99999 },
    { number: 2, title: "第2章 决战", outline: "师徒在城楼对峙，阿萝赶来报信。", targetWords: 3000 },
    { number: 5, title: "第5章 归途", outline: "众人踏上归途，途中遭遇埋伏。", targetWords: null },
    { title: "", outline: "没有标题也没有章号的一项，章纲倒是够长。" },
  ], { expectedCount: 10 });
  assert.equal(result.ok, false);
  const types = result.issues.map((i) => i.type);
  for (const expected of [
    "count-mismatch", "empty-outline", "short-outline", "duplicate-title",
    "target-too-low", "target-too-high", "duplicate-number", "number-gap",
    "missing-title", "missing-number",
  ]) {
    assert.ok(types.includes(expected), "应包含 " + expected + "，实际 " + types.join(","));
  }
  assert.ok(result.issues.every((i) => typeof i.message === "string" && i.message.length > 0));
  assert.equal(result.stats.count, 5);
  assert.equal(result.stats.withOutline, 4);
  assert.equal(result.stats.totalTargetWords, 100 + 99999 + 3000);
  // 带 index 的问题指向正确条目
  assert.equal(result.issues.find((i) => i.type === "duplicate-title").index, 1);
});

test("validatePlan：空计划、自定义阈值、未设字数不算异常", () => {
  const empty = validatePlan([]);
  assert.equal(empty.ok, false);
  assert.equal(empty.issues[0].type, "empty-plan");
  assert.deepEqual(empty.stats, { count: 0, withOutline: 0, totalTargetWords: 0 });
  assert.equal(validatePlan(null).ok, false);

  const item = [{ number: 1, title: "夜探", outline: "沈舟潜入王府寻找玉佩的下落", targetWords: null }];
  assert.equal(validatePlan(item).ok, true); // 未设 targetWords 不算异常
});

test("validatePlan：minOutlineLength 可调", () => {
  const item = [{ number: 1, title: "夜探", outline: "潜入王府寻找玉佩的下落", targetWords: null }];
  assert.equal(validatePlan(item).ok, true); // 11 字 >= 10
  const strict = validatePlan(item, { minOutlineLength: 20 });
  assert.equal(strict.ok, false);
  assert.equal(strict.issues[0].type, "short-outline");
});

/* ---------- mergePlanIntoOutline ---------- */

test("mergePlanIntoOutline：追加到已有大纲，空行分隔", () => {
  const merged = mergePlanIntoOutline("第一卷 出海：沈舟离开灯塔。\n", [
    { number: 1, title: "第1章 夜探", outline: "潜入王府。" },
    { number: 2, title: "决战", outline: "师徒对峙。" },
    { number: 3, title: "归途", outline: "" },
  ]);
  assert.equal(merged, [
    "第一卷 出海：沈舟离开灯塔。",
    "",
    "第1章 夜探：潜入王府。",
    "第2章 决战：师徒对峙。",
    "第3章 归途",
  ].join("\n"));
});

test("mergePlanIntoOutline：空大纲 / 空计划 / 无章号补号", () => {
  assert.equal(
    mergePlanIntoOutline("", [{ title: "夜探", outline: "潜入。" }, { title: "决战", outline: "对峙。" }]),
    "第1章 夜探：潜入。\n第2章 决战：对峙。"
  );
  assert.equal(
    mergePlanIntoOutline(null, [{ title: "夜探", outline: "潜入。" }], { startNumber: 10 }),
    "第10章 夜探：潜入。"
  );
  assert.equal(mergePlanIntoOutline("已有大纲", []), "已有大纲");
  assert.equal(mergePlanIntoOutline("已有大纲", null), "已有大纲");
  assert.equal(mergePlanIntoOutline(null, null), "");
});

/* ---------- 全链路 ---------- */

test("全链路：提示词格式 -> 解析 -> 分配 -> 校验 -> 建章 / 并大纲", () => {
  const aiText = [
    "第10章 夜探王府 | 章纲：沈舟潜入王府寻找玉佩，却被侍卫发现，章末听见熟悉的声音。 | 目标字数：3000",
    "第11章 城楼决战 | 章纲：师徒在城楼对峙，阿萝赶来报信，玉佩的秘密揭开一角。 | 目标字数：3000",
    "第12章 雾海归途 | 章纲：众人踏上归途，途中遭遇海盗埋伏，新的海图出现。 | 目标字数：3000",
  ].join("\n");
  const { items, warnings } = parseChapterPlan(aiText);
  assert.deepEqual(warnings, []);
  const allocated = allocateWords(items, 9000);
  assert.equal(allocated.reduce((s, i) => s + i.targetWords, 0), 9000);
  assert.equal(validatePlan(allocated, { expectedCount: 3 }).ok, true);
  const drafts = planToChapters(allocated);
  assert.deepEqual(drafts.map((d) => d.title), ["第10章 夜探王府", "第11章 城楼决战", "第12章 雾海归途"]);
  assert.ok(drafts.every((d) => d.status === "draft" && d.content === ""));
  const outline = mergePlanIntoOutline("第一卷 出海", allocated);
  assert.match(outline, /第一卷 出海\n\n第10章 夜探王府：/);
});

test("导出清单完整", () => {
  for (const name of [
    "buildChapterPlanPrompt", "parseChapterPlan", "planToChapters",
    "allocateWords", "validatePlan", "mergePlanIntoOutline",
  ]) {
    assert.equal(typeof tools[name], "function", name);
  }
});
