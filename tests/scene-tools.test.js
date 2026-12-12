"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../scene-tools.js");

const {
splitScenes,
sceneBoard,
sceneListText,
paragraphAtOffset,
selectionWords,
isSceneSeparator
} = tools;

/* ---------- 测试数据小工具 ---------- */

// 生成恰好 n 字的无对话填充（去空白口径）。
const fill = (n, ch) => (ch || "山").repeat(n);
// 生成总字数 total、对话字数 dialogue 的文本：「话…」+ 山…
function dialogueText(total, dialogue) {
return "「" + "话".repeat(dialogue) + "」" + "山".repeat(total - dialogue - 2);
}
const flagTypes = (scene) => scene.flags.map((f) => f.type);

const NOTES = [
{ id: "n1", type: "人物", title: "沈青/阿青", content: "青云宗弟子。\n别名：青哥\n性格沉稳。"},
{ id: "n2", type: "人物", title: "林晚", content: "别名：晚晚、小晚\n出身江南。"},
{ id: "n3", type: "世界观", title: "青云宗", content: "天下第一宗门。"},
{ id: "n4", type: "角色", title: "顾长安", content: "守夜人。"},
{ id: "n5", type: "人物", title: "剑", content: "单字名，默认应被忽略。"}
];

/* ---------- splitScenes：分隔符与 offset ---------- */

test("多种分隔符单独成行均可切分，offset 与原文切片一致", () => {
const parts = ["沈青推开门。", "林晚站在雨里。", "顾长安点起灯。", "天亮了。", "众人散去。", "山门关闭。"];
const seps = ["***", "---", "———", "· · ·", "※※※"];
let content = "\n\n " + parts[0] + " \n";
seps.forEach((sep, i) => { content += "\n" + sep + "\n\n" + parts[i + 1] + "\n";});
const scenes = splitScenes(content);
assert.equal(scenes.length, 6);
scenes.forEach((scene, i) => {
assert.equal(scene.index, i);
assert.equal(scene.text, parts[i]);
assert.equal(content.slice(scene.startOffset, scene.endOffset), scene.text);
assert.equal(scene.startOffset, content.indexOf(parts[i]));
assert.equal(scene.endOffset, scene.startOffset + parts[i].length);
});
});

// 注：全角方括号标记用 \u 转义书写（\u3010/\u3011），避免字面量在工具链中被吞。
test("场景标记行可切分：全角方括号场景标记、（转场）、[scene]、全角方括号幕标记、——", () => {
const content = [
"开场。", "\u3010场景二\u3011", "第二场。", "（转场）", "第三场。",
"[scene 4]", "第四场。", "\u3010第二幕\u3011", "第五场。", "——", "第六场。"
].join("\n");
const scenes = splitScenes(content);
assert.deepEqual(scenes.map((s) => s.text),
["开场。", "第二场。", "第三场。", "第四场。", "第五场。", "第六场。"]);
for (const scene of scenes) {
assert.equal(content.slice(scene.startOffset, scene.endOffset), scene.text);
}
});

test("非分隔行不切分：行内符号、双星号、人物标记、符号后跟文字", () => {
const content = "他说***然后停下。\n**\n\u3010沈青\u3011\n---他走了。";
const scenes = splitScenes(content);
assert.equal(scenes.length, 1);
assert.equal(scenes[0].text, content);
assert.equal(isSceneSeparator("***"), true);
assert.equal(isSceneSeparator(" · · · "), true);
assert.equal(isSceneSeparator("**"), false);
assert.equal(isSceneSeparator(""), false);
assert.equal(isSceneSeparator(null), false);
});

test("无分隔符整章一场；连续/章首/章尾分隔符产生的空场景不计数", () => {
const whole = splitScenes("第一段。\n\n第二段。");
assert.equal(whole.length, 1);
assert.equal(whole[0].paragraphs, 2);
assert.equal(whole[0].startOffset, 0);

const scenes = splitScenes("***\n\n甲。\n***\n---\n\n乙。\n***\n");
assert.deepEqual(scenes.map((s) => s.text), ["甲。", "乙。"]);
assert.deepEqual(scenes.map((s) => s.index), [0, 1]);
});

test("CRLF 换行下 offset 仍与原文切片一致", () => {
const content = "甲场。\r\n***\r\n乙场。";
const scenes = splitScenes(content);
assert.equal(scenes.length, 2);
assert.equal(scenes[1].text, "乙场。");
assert.equal(content.slice(scenes[1].startOffset, scenes[1].endOffset), "乙场。");
});

test("字数去空白、段落按非空行计、对话占比按引号内字数计", () => {
const [scene] = splitScenes("「你好」他说。\n\n 山 水 ");
assert.equal(scene.words, 9); // 「你好」他说。=7，山水=2
assert.equal(scene.paragraphs, 2);
assert.equal(scene.dialogueWords, 2);
assert.equal(scene.dialogueRatio, Math.round(2 / 9 * 10000) / 10000);
});

test("嵌套引号整段算对话，未闭合引号不算对话", () => {
const [nested] = splitScenes("「他说『走吧』。」");
assert.equal(nested.dialogueWords, 7); // 他说『走吧』。
const [unclosed] = splitScenes("「你好，他说。");
assert.equal(unclosed.dialogueWords, 0);
assert.equal(unclosed.dialogueRatio, 0);
});

test("首/末句提取与约 40 字截断", () => {
const [scene] = splitScenes("沈青推开门。她说：「走吧。」\n众人跟上，山门在身后缓缓合拢。");
assert.equal(scene.firstSentence, "沈青推开门。");
assert.equal(scene.lastSentence, "众人跟上，山门在身后缓缓合拢。");

const [long] = splitScenes(fill(100) + "。" + fill(80, "水") + "。");
assert.equal(long.firstSentence.length, 40);
assert.ok(long.firstSentence.endsWith("…"));
assert.equal(long.lastSentence.length, 40);

const [custom] = splitScenes(fill(100) + "。", { sentenceLength: 10});
assert.equal(custom.firstSentence.length, 10);
});

test("splitScenes 容忍章节对象与空/非法入参", () => {
assert.equal(splitScenes({ title: "第一章", content: "正文。"}).length, 1);
assert.deepEqual(splitScenes(""), []);
assert.deepEqual(splitScenes(" \n\n***\n"), []);
assert.deepEqual(splitScenes(null), []);
assert.deepEqual(splitScenes(undefined), []);
assert.deepEqual(splitScenes(123), []);
assert.deepEqual(splitScenes({ content: null}), []);
assert.equal(splitScenes("正文。", "非法选项").length, 1);
});

/* ---------- sceneBoard：人物识别 ---------- */

test("出场人物含别名归一，只认人物/角色卡，单字名忽略", () => {
const board = sceneBoard(
{ title: "第一章", content: "阿青走进青云宗，青哥回头。晚晚跟在后面，顾长安提着剑。"},
NOTES
);
const chars = board.scenes[0].characters;
assert.deepEqual(chars.map((c) => c.name), ["沈青", "林晚", "顾长安"]);
assert.equal(chars[0].noteId, "n1");
assert.equal(chars[0].count, 2); // 阿青 + 青哥
assert.deepEqual(chars[0].matchedNames, ["阿青", "青哥"]);
assert.deepEqual(chars[0].aliases, ["阿青", "青哥"]);
assert.equal(chars[1].count, 1); // 晚晚 -> 林晚
// 世界观卡「青云宗」与单字人物「剑」都不出现
assert.ok(!chars.some((c) => c.name === "青云宗" || c.name === "剑"));
});

test("人物按场分别统计，未出场者不列入该场", () => {
const board = sceneBoard("沈青独行。\n***\n林晚与沈青相遇，沈青点头。", NOTES);
assert.deepEqual(board.scenes[0].characters.map((c) => c.name), ["沈青"]);
assert.deepEqual(board.scenes[1].characters.map((c) => [c.name, c.count]),
[["沈青", 2], ["林晚", 1]]);
});

test("长词优先遮罩：青云宗不重复计入青云；别名与他人主名冲突以主名为准", () => {
const notes = [
{ id: "a", type: "人物", title: "青云", content: ""},
{ id: "b", type: "人物", title: "青云宗", content: ""},
{ id: "c", type: "人物", title: "沈青/阿青", content: ""},
{ id: "d", type: "人物", title: "阿青", content: ""}
];
const board = sceneBoard("青云宗下，青云缭绕。阿青来了。", notes);
const byName = Object.fromEntries(board.scenes[0].characters.map((c) => [c.name, c.count]));
assert.equal(byName["青云宗"], 1);
assert.equal(byName["青云"], 1);
assert.equal(byName["阿青"], 1);
assert.equal(byName["沈青"], undefined);
});

/* ---------- sceneBoard：四类提醒边界 ---------- */

test("碎片场景：<100 字且不止一场才提醒，100 字不提醒，单场短章不提醒", () => {
const board = sceneBoard(fill(99) + "\n***\n" + fill(100, "水"), []);
assert.ok(flagTypes(board.scenes[0]).includes("fragment-scene"));
assert.ok(!flagTypes(board.scenes[1]).includes("fragment-scene"));
assert.equal(board.scenes[0].flags[0].label, "碎片场景");

const single = sceneBoard(fill(50), []);
assert.deepEqual(flagTypes(single.scenes[0]), []);

const custom = sceneBoard(fill(150) + "\n***\n" + fill(150, "水"), [], { fragmentWords: 200});
assert.ok(flagTypes(custom.scenes[0]).includes("fragment-scene"));
});

test("超长场景：>4000 字提醒，恰好 4000 不提醒，阈值可覆盖", () => {
const atLimit = sceneBoard(dialogueText(4000, 1000), []);
assert.ok(!flagTypes(atLimit.scenes[0]).includes("long-scene"));
const over = sceneBoard(dialogueText(4001, 1000), []);
assert.ok(flagTypes(over.scenes[0]).includes("long-scene"));
const custom = sceneBoard(fill(301), [], { longWords: 300});
assert.ok(flagTypes(custom.scenes[0]).includes("long-scene"));
});

test("无对话长场：>1500 字且对话占比 <5% 才提醒，边界均不提醒", () => {
assert.ok(!flagTypes(sceneBoard(fill(1500), []).scenes[0])
.includes("low-dialogue-long-scene")); // 恰好 1500
assert.ok(flagTypes(sceneBoard(fill(1501), []).scenes[0])
.includes("low-dialogue-long-scene"));
// 2000 字、对话 100 字 = 恰好 5%，不提醒；对话 99 字则提醒
assert.ok(!flagTypes(sceneBoard(dialogueText(2000, 100), []).scenes[0])
.includes("low-dialogue-long-scene"));
assert.ok(flagTypes(sceneBoard(dialogueText(2000, 99), []).scenes[0])
.includes("low-dialogue-long-scene"));
});

test("对话过密：对话占比 >70% 且 >500 字才提醒，边界均不提醒", () => {
// 1000 字、对话 700 = 恰好 70%，不提醒；701 则提醒
assert.ok(!flagTypes(sceneBoard(dialogueText(1000, 700), []).scenes[0])
.includes("dialogue-dense-scene"));
assert.ok(flagTypes(sceneBoard(dialogueText(1000, 701), []).scenes[0])
.includes("dialogue-dense-scene"));
// 恰好 500 字即使对话占比 80% 也不提醒；501 字提醒
assert.ok(!flagTypes(sceneBoard(dialogueText(500, 400), []).scenes[0])
.includes("dialogue-dense-scene"));
assert.ok(flagTypes(sceneBoard(dialogueText(501, 400), []).scenes[0])
.includes("dialogue-dense-scene"));
});

test("sceneBoard summary / hints / title，分隔符符号不计入总字数", () => {
const board = sceneBoard(
{ title: "第一章", content: "「你好」他说。\n***\n" + fill(50, "水") + "。"},
NOTES
);
assert.equal(board.title, "第一章");
assert.equal(board.summary.sceneCount, 2);
assert.equal(board.summary.totalWords, 7 + 51);
assert.equal(board.summary.avgSceneWords, 29);
assert.equal(board.summary.dialogueWords, 2);
assert.equal(board.summary.separatorCount, 1);
assert.equal(board.summary.totalParagraphs, 2);
assert.ok(board.hints.some((h) => h.includes("碎片场景")));

const calm = sceneBoard("沈青走进山门，林晚迎了上来，两人并肩往里走。" + fill(200), NOTES);
assert.deepEqual(calm.hints, ["本章场景节奏未发现明显问题。"]);
});

test("sceneBoard 空章与非法入参不抛错；有人物卡但无人出场时给提示", () => {
const empty = sceneBoard({ title: "空章", content: ""}, NOTES);
assert.deepEqual(empty.scenes, []);
assert.equal(empty.summary.sceneCount, 0);
assert.equal(empty.summary.avgSceneWords, 0);
assert.equal(empty.summary.dialogueRatio, 0);
assert.ok(empty.hints[0].includes("暂无正文"));

assert.deepEqual(sceneBoard(null, null).scenes, []);
assert.deepEqual(sceneBoard(123, "非法", "非法").scenes, []);
assert.equal(sceneBoard("正文。", { notes: NOTES}).scenes.length, 1);

const noCast = sceneBoard(fill(300), NOTES);
assert.ok(noCast.hints.some((h) => h.includes("均未在本章出现")));
});

/* ---------- sceneListText ---------- */

test("场景清单文本：每场一行含场次/字数/段落/对话占比/人物/首句/提醒", () => {
const board = sceneBoard(
{ title: "第一章", content: "沈青说：「走吧。」\n***\n" + fill(50, "水") + "。"},
NOTES
);
const text = sceneListText(board);
const lines = text.split("\n");
assert.equal(lines.length, 3);
assert.ok(lines[0].startsWith("《第一章》场景清单（共 2 场，"));
assert.ok(lines[1].startsWith("第1场｜"));
assert.ok(lines[1].includes("人物：沈青"));
assert.ok(lines[1].includes("首句：沈青说：「走吧。」"));
assert.ok(lines[1].includes("提醒：碎片场景"));
assert.ok(lines[2].includes("人物：无"));
assert.ok(lines[2].includes("对话0%"));

// chapterTitle 覆盖 board.title；也可直接传 scenes 数组
assert.ok(sceneListText(board, "改名章").startsWith("《改名章》场景清单"));
assert.ok(sceneListText(board.scenes).startsWith("场景清单（共 2 场，"));
});

test("场景清单文本容忍空与非法入参", () => {
assert.ok(sceneListText(null).includes("暂无场景"));
assert.ok(sceneListText({}).includes("暂无场景"));
assert.ok(sceneListText(sceneBoard("", [])).includes("暂无场景"));
assert.ok(sceneListText(null, "第一章").startsWith("《第一章》场景清单（共 0 场，"));
});

/* ---------- paragraphAtOffset ---------- */

test("段落定位：段内、行首缩进、段尾均归本段，start/end 与切片一致", () => {
const content = " 第一段。 \n\n第二段。\n***\n第三段";
const first = paragraphAtOffset(content, content.indexOf("一"));
assert.equal(first.index, 0);
assert.equal(first.text, "第一段。");
assert.equal(content.slice(first.start, first.end), first.text);

assert.equal(paragraphAtOffset(content, 0).index, 0); // 行首缩进处
assert.equal(paragraphAtOffset(content, content.indexOf("。")).index, 0); // 段尾标点
const second = paragraphAtOffset(content, content.indexOf("第二段"));
assert.deepEqual([second.index, second.text], [1, "第二段。"]);
const third = paragraphAtOffset(content, content.length - 1);
assert.deepEqual([third.index, third.text], [2, "第三段"]); // 分隔行不计段
});

test("段落定位：空行/分隔行归前一段，章首空行归后一段，offset 越界钳制", () => {
const content = "\n\n第一段。\n\n第二段。\n***\n第三段。\n\n";
assert.equal(paragraphAtOffset(content, 0).index, 0); // 章首空行 -> 第一段
const blankBetween = content.indexOf("\n\n第二段") + 1;
assert.equal(paragraphAtOffset(content, blankBetween).index, 0); // 段间空行 -> 前一段
assert.equal(paragraphAtOffset(content, content.indexOf("***") + 1).index, 1); // 分隔行 -> 前一段
assert.equal(paragraphAtOffset(content, content.length).index, 2); // 章尾空行 -> 最后一段
assert.equal(paragraphAtOffset(content, -100).index, 0);
assert.equal(paragraphAtOffset(content, 99999).index, 2);
assert.equal(paragraphAtOffset(content, NaN).index, 0);
assert.equal(paragraphAtOffset(content, "非法").index, 0);
});

test("段落定位：空与非法入参返回 index=-1 的空段", () => {
const empty = { start: 0, end: 0, index: -1, text: ""};
assert.deepEqual(paragraphAtOffset("", 0), empty);
assert.deepEqual(paragraphAtOffset(" \n\n***\n", 3), empty);
assert.deepEqual(paragraphAtOffset(null, null), empty);
assert.equal(paragraphAtOffset({ content: "正文段。"}, 1).text, "正文段。");
});

/* ---------- selectionWords / 入参不变 / 导出 ---------- */

test("selectionWords 去空白口径，容忍非法入参", () => {
assert.equal(selectionWords("沈 青\n林\t晚"), 4);
assert.equal(selectionWords("　全角空格　"), 4);
assert.equal(selectionWords(""), 0);
assert.equal(selectionWords(null), 0);
assert.equal(selectionWords(undefined), 0);
assert.equal(selectionWords({}), 0);
assert.equal(selectionWords(123), 3);
});

test("入参不变：冻结的 chapter / notes / options 也能正常计算", () => {
const chapter = { title: "第一章", content: "阿青来了。\n***\n晚晚也来了。"};
const notes = JSON.parse(JSON.stringify(NOTES));
const options = { fragmentWords: 100};
const snapshot = JSON.stringify({ chapter, notes, options});
const deepFreeze = (v) => {
if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v);}
return v;
};
const board = sceneBoard(deepFreeze(chapter), deepFreeze(notes), deepFreeze(options));
assert.equal(board.scenes.length, 2);
assert.equal(JSON.stringify({ chapter, notes, options}), snapshot);
// 返回的人物 aliases 是副本，改它不影响再次计算
board.scenes[0].characters[0].aliases.push("污染");
const again = sceneBoard(chapter, notes, options);
assert.ok(!again.scenes[0].characters[0].aliases.includes("污染"));
});

test("导出形状：五项 API + 附带导出，Node 下同时挂 globalThis", () => {
for (const name of ["splitScenes", "sceneBoard", "sceneListText",
"paragraphAtOffset", "selectionWords", "isSceneSeparator"]) {
assert.equal(typeof tools[name], "function", name);
}
assert.equal(tools.FLAG_LABELS["fragment-scene"], "碎片场景");
assert.equal(tools.DEFAULT_OPTIONS.longWords, 4000);
assert.equal(globalThis.MojianSceneTools, tools);
});
