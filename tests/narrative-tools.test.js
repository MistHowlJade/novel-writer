"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../narrative-tools.js");

const { povCheck, sceneCheck, titleCheck, narrativeReport,
stripDialogue, isSceneSeparator, parseChapterNumber, parseChineseNumber} = tools;

/* ---------- 测试数据小工具 ---------- */

function ch(title, content, extra) {
return Object.assign({ id: title, title, content}, extra || {});
}
// 第一人称叙述（无第三人称代词），一遍约 37 字。
const FIRST_PARA = "我推开门，我看见院子里的雪。我想起昨夜的事，我心里发紧，我握紧了手里的信，我决定天亮就走。";
// 第三人称叙述（无第一人称代词），一遍约 40 字。
const THIRD_PARA = "他推开门，他看见院子里的雪。她站在廊下，她望着他，他心里发紧，他握紧了手里的信，她转身离去。";
// 无人称代词的填充文本。
const FILLER = "山风吹过松林，溪水绕过青石，远处钟声悠悠，暮色渐渐沉了下来，归鸟掠过屋檐。";
const firstText = n => FIRST_PARA.repeat(n || 8); // 默认约 296 字 > minWords 200
const thirdText = n => THIRD_PARA.repeat(n || 8);
const fillerText = n => FILLER.repeat(n || 8);

/* ---------- 1. povCheck ---------- */

test("povCheck 判定第一人称与第三人称章节", () => {
const out = povCheck([
ch("第一章", firstText()),
ch("第二章", thirdText())
]);
assert.equal(out.chapters[0].pov, "first");
assert.ok(out.chapters[0].firstCount >= 30);
assert.equal(out.chapters[0].thirdCount, 0);
assert.ok(out.chapters[0].densities.first > 0);
assert.equal(out.chapters[1].pov, "third");
assert.ok(out.chapters[1].thirdCount >= 30);
assert.equal(out.chapters[1].firstCount, 0);
});

test("povCheck 对话内的「我」不算叙述", () => {
const dialogue = "「我不去，我偏不去，我就是不去！」她喊道。『我也不去，我累了。』" +
"“我我我，我全都记得。”他低声说。";
const out = povCheck([ch("第一章", thirdText() + dialogue.repeat(4))]);
assert.equal(out.chapters[0].pov, "third");
assert.equal(out.chapters[0].firstCount, 0);
});

test("povCheck 嵌套引号与英文引号内的代词同样剔除", () => {
const nested = "「他说：『我明天就走，我不回来了。』我听完就哭了。」";
assert.equal(stripDialogue(nested).includes("我"), false);
assert.equal(stripDialogue('他说："我不去，你也别去。"').includes("我"), false);
assert.equal(stripDialogue("我站在门口。").includes("我"), true);
});

test("povCheck 检出漂移章且主视角按字数加权", () => {
const out = povCheck([
ch("第一章", firstText()),
ch("第二章", firstText()),
ch("第三章", thirdText()),
ch("第四章", firstText())
]);
assert.equal(out.mainPov, "first");
assert.equal(out.driftChapters.length, 1);
assert.equal(out.driftChapters[0].chapterIndex, 2);
assert.equal(out.driftChapters[0].chapterTitle, "第三章");
assert.equal(out.driftChapters[0].pov, "third");
assert.ok(out.driftChapters[0].thirdCount > 0);
assert.equal(out.summary.driftCount, 1);
});

test("povCheck 主视角按字数而非章数判定", () => {
// 1 章长第一人称（字数占优）vs 2 章短第三人称
const out = povCheck([
ch("第一章", firstText(30)),
ch("第二章", thirdText(6)),
ch("第三章", thirdText(6))
]);
assert.equal(out.mainPov, "first");
assert.equal(out.driftChapters.length, 2);
});

test("povCheck 短章忽略：不参与主视角与漂移", () => {
const out = povCheck([
ch("第一章", thirdText()),
ch("第二章", thirdText()),
ch("第三章", "我我我，我来了，我走了。") // 远低于默认 minWords 200
]);
assert.equal(out.chapters[2].skipped, true);
assert.equal(out.chapters[2].pov, "unknown");
assert.equal(out.mainPov, "third");
assert.equal(out.driftChapters.length, 0);
assert.equal(out.summary.skippedCount, 1);
// minWords 可调小，短章随即参与判定
const lowered = povCheck([ch("第一章", "我推开门，我看见雪，我想起昨夜，我握紧信。")], { minWords: 10});
assert.equal(lowered.chapters[0].skipped, false);
assert.equal(lowered.chapters[0].pov, "first");
});

test("povCheck 两者都高且接近判 mixed，无代词判 unknown", () => {
const mixed = "我看着他，他看着我，我走过去，他退后一步，我开口，他沉默，我转身，他跟上。".repeat(10);
const out = povCheck([ch("第一章", mixed), ch("第二章", fillerText(10))]);
assert.equal(out.chapters[0].pov, "mixed");
assert.equal(out.chapters[1].pov, "unknown");
assert.equal(out.chapters[1].confidence, 0);
});

test("povCheck 第一人称叙述里提到「他」不误判 mixed", () => {
// 「我」明显占优、「他」只是被提及对象，应判 first
const text = ("我看着他走远，我想起他说过的话，我心里发紧，我握紧了信，我决定追上去，我跑过长街。").repeat(8);
const out = povCheck([ch("第一章", text)]);
assert.equal(out.chapters[0].pov, "first");
});

test("povCheck 「其他/自我」等非代词用法不计数", () => {
const text = ("其他人都在自我安慰，他却站在窗边，他望着远山，他想起她的笑，她转身时他没有挽留。").repeat(8);
const out = povCheck([ch("第一章", text)]);
assert.equal(out.chapters[0].firstCount, 0);
assert.equal(out.chapters[0].pov, "third");
});

test("povCheck 第二人称占主导以 mixed 标记并给出 secondDominant", () => {
const text = ("你推开门，你看见雪，你想起昨夜，你握紧信，你决定天亮就走，你回头看了一眼。").repeat(8);
const out = povCheck([ch("第一章", text)]);
assert.equal(out.chapters[0].secondDominant, true);
assert.equal(out.chapters[0].pov, "mixed");
assert.ok(out.chapters[0].secondCount > 0);
});

/* ---------- 2. sceneCheck ---------- */

test("sceneCheck 识别多种场景分隔符", () => {
const seps = ["***", "* * *", "---", "———", "——", "· · ·", "※※※", "###", "===",
"~~~", "……", "[场景]", "（场景切换）", "\u3010场景二\u3011", "\u3010转场\u3011"];
for (const sep of seps) {
assert.equal(isSceneSeparator(sep), true, "应识别分隔符: " + sep);
}
for (const notSep of ["他说——", "*", "第一章", "\u3010叮！获得奖励\u3011", "", " ", "他站在桥上。"]) {
assert.equal(isSceneSeparator(notSep), false, "不应识别为分隔符: " + notSep);
}
});

test("sceneCheck 逐章场景数与各场景字数", () => {
const content = "山".repeat(300) + "\n\n***\n\n" + "水".repeat(200) + "\n---\n" + "云".repeat(100);
const out = sceneCheck([ch("第一章", content)]);
assert.equal(out.chapters[0].sceneCount, 3);
assert.deepEqual(out.chapters[0].scenes, [300, 200, 100]);
assert.equal(out.chapters[0].longestSceneWords, 300);
assert.equal(out.chapters[0].separatorCount, 2);
assert.equal(out.summary.totalScenes, 3);
assert.equal(out.summary.avgSceneWords, 200);
});

test("sceneCheck 连续/首尾分隔符不产生空场景", () => {
const content = "***\n" + "山".repeat(150) + "\n***\n***\n" + "水".repeat(150) + "\n***";
const out = sceneCheck([ch("第一章", content)]);
assert.equal(out.chapters[0].sceneCount, 2);
assert.deepEqual(out.chapters[0].scenes, [150, 150]);
});

test("sceneCheck 无分隔超长章报警且不重复报超长场景", () => {
const out = sceneCheck([ch("第一章", "山".repeat(6001))]);
assert.equal(out.chapters[0].sceneCount, 1);
const types = out.issues.map(i => i.type);
assert.deepEqual(types, ["long-chapter-no-separator"]);
assert.equal(out.issues[0].chapterIndex, 0);
assert.equal(out.summary.issueCount, 1);
// 阈值可调
const custom = sceneCheck([ch("第一章", "山".repeat(3000))], { longChapterWords: 2000});
assert.equal(custom.issues[0].type, "long-chapter-no-separator");
});

test("sceneCheck 超长场景报警", () => {
const content = "山".repeat(4001) + "\n***\n" + "水".repeat(500);
const out = sceneCheck([ch("第一章", content)]);
assert.equal(out.issues.length, 1);
assert.equal(out.issues[0].type, "long-scene");
assert.equal(out.issues[0].sceneIndex, 0);
assert.equal(out.issues[0].words, 4001);
});

test("sceneCheck 碎片场景：中间 severity 高于章首尾", () => {
const content = ["山".repeat(50), "水".repeat(500), "云".repeat(30), "风".repeat(500), "月".repeat(40)]
.join("\n***\n");
const out = sceneCheck([ch("第一章", content)]);
const frags = out.issues.filter(i => i.type === "fragment-scene");
assert.equal(frags.length, 3);
assert.equal(frags[0].severity, "low"); // 章首
assert.equal(frags[1].severity, "medium"); // 中间
assert.equal(frags[2].severity, "low"); // 章尾
// 单场景短章不算碎片
const single = sceneCheck([ch("第一章", "山".repeat(50))]);
assert.equal(single.issues.length, 0);
});

/* ---------- 3. titleCheck ---------- */

test("titleCheck 解析阿拉伯与中文数字章号（含百/万/廿）", () => {
assert.equal(parseChapterNumber("第12章 风起").number, 12);
assert.equal(parseChapterNumber("第十二章 风起").number, 12);
assert.equal(parseChapterNumber("第一百零八章").number, 108);
assert.equal(parseChapterNumber("第一万零一章").number, 10001);
assert.equal(parseChapterNumber("第廿三回").number, 23);
assert.equal(parseChapterNumber("第3话").number, 3);
assert.equal(parseChapterNumber("12. 风起").number, 12);
assert.equal(parseChapterNumber("十二、风起").number, 12);
assert.equal(parseChapterNumber("2024年的夏天").number, null);
assert.equal(parseChineseNumber("一千零一十"), 1010);
assert.equal(parseChineseNumber("十"), 10);
assert.equal(parseChineseNumber("一二"), null);
assert.equal(parseChineseNumber("abc"), null);
});

test("titleCheck 重复标题与重复章号", () => {
const out = titleCheck([
ch("第一章 风起", ""), ch("第二章 云涌", ""), ch("第二章 云涌", ""), ch("第二章 雨落", "")
]);
const dupTitle = out.issues.filter(i => i.type === "duplicate-title");
const dupNumber = out.issues.filter(i => i.type === "duplicate-number");
assert.equal(dupTitle.length, 1);
assert.deepEqual(dupTitle[0].detail.chapterIndices, [1, 2]);
assert.equal(dupNumber.length, 1);
assert.equal(dupNumber[0].detail.number, 2);
assert.equal(dupNumber[0].severity, "high");
});

test("titleCheck 跳号缺号清单", () => {
const out = titleCheck([
ch("第一章", ""), ch("第二章", ""), ch("第四章", ""), ch("第七章", "")
]);
assert.deepEqual(out.missingNumbers, [3, 5, 6]);
assert.equal(out.maxChapterNumber, 7);
assert.equal(out.numberedCount, 4);
assert.ok(out.issues.some(i => i.type === "number-gap"));
});

test("titleCheck 章号倒序", () => {
const out = titleCheck([ch("第一章", ""), ch("第三章", ""), ch("第二章", "")]);
const ooo = out.issues.filter(i => i.type === "out-of-order");
assert.equal(ooo.length, 1);
assert.equal(ooo[0].chapterIndex, 2);
assert.equal(ooo[0].detail.prevNumber, 3);
});

test("titleCheck 特殊章不参与章号序列", () => {
const out = titleCheck([
ch("序章", ""), ch("第一章", ""), ch("第二章", ""),
ch("番外·日常", ""), ch("第三章", ""), ch("尾声", ""), ch("后记", "")
]);
assert.equal(out.specialCount, 4);
assert.equal(out.numberedCount, 3);
assert.deepEqual(out.missingNumbers, []);
assert.equal(out.issues.filter(i => i.type === "unnumbered").length, 0);
assert.equal(out.issues.length, 0);
});

test("titleCheck 中文数字章号序列无跳号误报", () => {
const out = titleCheck([
ch("第一百零八章", ""), ch("第一百零九章", ""), ch("第一百一十章", "")
]);
assert.deepEqual(out.missingNumbers, []);
assert.equal(out.maxChapterNumber, 110);
assert.equal(out.issues.length, 0);
});

test("titleCheck 缺章号 / 标题过长 / 空标题 / 格式异常", () => {
const longTitle = "第一章 " + "风".repeat(40);
const out = titleCheck([
ch("没有编号的标题", ""),
ch(longTitle, ""),
ch("", ""),
ch("第二章" + "  " + "双空格", "")
]);
const byType = {};
for (const i of out.issues) byType[i.type] = i;
assert.ok(byType["unnumbered"]);
assert.equal(byType["unnumbered"].chapterIndex, 0);
assert.ok(byType["title-too-long"]);
assert.ok(byType["empty-title"]);
assert.equal(byType["empty-title"].severity, "high");
assert.ok(byType["title-format"]);
// maxTitleLength 可调
const relaxed = titleCheck([ch(longTitle, "")], { maxTitleLength: 100});
assert.equal(relaxed.issues.filter(i => i.type === "title-too-long").length, 0);
});

test("titleCheck startNumber 指定期望起始号", () => {
const chapters = [ch("第五章", ""), ch("第六章", "")];
assert.deepEqual(titleCheck(chapters).missingNumbers, []); // 默认只查区间内部
assert.deepEqual(titleCheck(chapters, { startNumber: 1}).missingNumbers, [1, 2, 3, 4]);
});

/* ---------- 4. narrativeReport 与通用约定 ---------- */

test("narrativeReport 汇总三项并给出 hints", () => {
const chapters = [
ch("第一章", firstText()),
ch("第二章", thirdText()),
ch("第四章", firstText())
];
const out = narrativeReport(chapters);
assert.equal(out.pov.mainPov, "first");
assert.equal(out.summary.driftCount, 1);
assert.deepEqual(out.title.missingNumbers, [3]);
assert.ok(out.hints.length >= 2);
assert.ok(out.hints.some(h => h.includes("主视角")));
assert.ok(out.hints.some(h => h.includes("缺 3")));
});

test("narrativeReport 无问题时给出正面提示", () => {
const chapters = [ch("第一章", thirdText()), ch("第二章", thirdText())];
const out = narrativeReport(chapters);
assert.equal(out.summary.issueCount, 0);
assert.ok(out.hints[0].includes("未发现明显问题"));
});

test("回收站章节在三项检查中均跳过且下标为原始下标", () => {
const chapters = [
ch("第一章", firstText()),
ch("第二章", thirdText(), { trashed: true}),
ch("第二章", firstText()),
ch("第三章", "山".repeat(7000), { trashed: true})
];
const pov = povCheck(chapters);
assert.equal(pov.chapters.length, 2);
assert.equal(pov.driftChapters.length, 0);
const scene = sceneCheck(chapters);
assert.equal(scene.chapters.length, 2);
assert.equal(scene.issues.length, 0);
const title = titleCheck(chapters);
assert.equal(title.numberedCount, 2);
assert.equal(title.issues.filter(i => i.type === "duplicate-number").length, 0);
assert.deepEqual(title.chapters.map(c => c.chapterIndex), [0, 2]);
});

test("空与非法入参容忍不抛错", () => {
for (const bad of [null, undefined, "x", 42, {}, [null, 42, "x", {}]]) {
assert.doesNotThrow(() => povCheck(bad));
assert.doesNotThrow(() => sceneCheck(bad));
assert.doesNotThrow(() => titleCheck(bad));
assert.doesNotThrow(() => narrativeReport(bad));
}
assert.equal(povCheck(null).mainPov, null);
assert.deepEqual(povCheck([]).driftChapters, []);
assert.equal(sceneCheck(null).summary.totalScenes, 0);
assert.deepEqual(titleCheck(null).missingNumbers, []);
assert.equal(titleCheck([]).maxChapterNumber, null);
// 非法 options 同样容忍
assert.doesNotThrow(() => povCheck([ch("第一章", firstText())], { minWords: "abc"}));
assert.doesNotThrow(() => sceneCheck([ch("第一章", "山")], "junk"));
assert.doesNotThrow(() => titleCheck([ch("第一章", "")], { maxTitleLength: -5}));
// novel 对象入参容忍
assert.equal(povCheck({ chapters: [ch("第一章", firstText())]}).chapters[0].pov, "first");
});

test("入参不变：检查不修改 chapters 与 options", () => {
const chapters = [
ch("第一章", firstText() + "\n***\n" + "山".repeat(50)),
ch("第三章", thirdText())
];
const options = { minWords: 100, longSceneWords: 1000};
const snapshot = JSON.stringify({ chapters, options});
narrativeReport(chapters, options);
povCheck(chapters, options);
sceneCheck(chapters, options);
titleCheck(chapters, options);
assert.equal(JSON.stringify({ chapters, options}), snapshot);
});
