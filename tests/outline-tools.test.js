"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../outline-tools.js");
const {
  parseOutlineNote, outlineCoverage, chapterTargets,
  sceneCardsFromChapter, buildOutlinePrompt, wordCount, chapterNumberOf,
} = tools;

// 方括号标题符号：用 charCode 拼，避免编辑工具吞掉整段
const B = (s) => String.fromCharCode(0x3010) + s + String.fromCharCode(0x3011);

/* ---------- 小工具 ---------- */

test("wordCount / chapterNumberOf：口径与中文数字", () => {
  assert.equal(wordCount(" 你 好\n世界 "), 4);
  assert.equal(wordCount(null), 0);
  assert.equal(chapterNumberOf("第三章 夜探"), 3);
  assert.equal(chapterNumberOf("第十二章"), 12);
  assert.equal(chapterNumberOf("第一百零三章 终局"), 103);
  assert.equal(chapterNumberOf("Chapter 7 Dawn"), 7);
  assert.equal(chapterNumberOf("序章"), null);
  assert.equal(chapterNumberOf(""), null);
});

/* ---------- parseOutlineNote ---------- */

test("parseOutlineNote：卷/章/场景/节拍混合大纲", () => {
  const entries = parseOutlineNote([
    "第一卷 风起：主角下山",
    "第一章 初入江湖：遇见师父",
    "- 场景：茶馆对峙：互相试探",
    "1. 主角亮剑",
    "2、师父出手相救",
    "",
    "第二章 夜探王府",
    "- 场景二 王府后院",
    "随便写的一行杂话",
  ].join("\n"));
  assert.deepEqual(entries, [
    { level: "volume", title: "第一卷 风起", summary: "主角下山", lineIndex: 0 },
    { level: "chapter", title: "第一章 初入江湖", summary: "遇见师父", lineIndex: 1 },
    { level: "scene", title: "茶馆对峙", summary: "互相试探", lineIndex: 2 },
    { level: "beat", title: "主角亮剑", summary: "", lineIndex: 3 },
    { level: "beat", title: "师父出手相救", summary: "", lineIndex: 4 },
    { level: "chapter", title: "第二章 夜探王府", summary: "", lineIndex: 6 },
    { level: "scene", title: "王府后院", summary: "", lineIndex: 7 },
    { level: "beat", title: "随便写的一行杂话", summary: "", lineIndex: 8 },
  ]);
});

test("parseOutlineNote：卷/章的各种写法", () => {
  const levels = (s) => parseOutlineNote(s).map(e => e.level);
  assert.deepEqual(levels("卷一 风起\n第2部 云涌\nVolume 3 Storm"), ["volume", "volume", "volume"]);
  assert.deepEqual(levels("第3节 试探\nChapter 4 Dawn\n序章 十年之前\n番外 小传\n尾声"), 
    ["chapter", "chapter", "chapter", "chapter", "chapter"]);
  assert.deepEqual(levels(B("第一卷") + "风起"), ["volume"]);
  assert.equal(parseOutlineNote(B("第一卷") + "风起")[0].title, "第一卷 风起");
  assert.deepEqual(levels(B("场景") + "茶馆"), ["scene"]);
  assert.deepEqual(levels("Scene 2 The Inn"), ["scene"]);
});

test("parseOutlineNote：Markdown 标题层级与摘要分隔符", () => {
  const entries = parseOutlineNote("# 主线卷\n## 开篇章 — 主角登场\n### 茶馆 | 对峙\n第三章 夜探 - 潜入王府");
  assert.deepEqual(entries.map(e => [e.level, e.title, e.summary]), [
    ["volume", "主线卷", ""],
    ["chapter", "开篇章", "主角登场"],
    ["scene", "茶馆", "对峙"],
    ["chapter", "第三章 夜探", "潜入王府"],
  ]);
});

test("parseOutlineNote：杂行归 beat、空输入、CRLF", () => {
  assert.deepEqual(parseOutlineNote(""), []);
  assert.deepEqual(parseOutlineNote(null), []);
  assert.deepEqual(parseOutlineNote("\n\n  \n"), []);
  const entries = parseOutlineNote("场景描写要细腻\r\n* 普通条目\r\n(1) 编号节拍");
  assert.deepEqual(entries.map(e => [e.level, e.title]), [
    ["beat", "场景描写要细腻"], // 「场景」后无序号/冒号，不误判为场景行
    ["beat", "普通条目"],
    ["beat", "编号节拍"],
  ]);
});

/* ---------- outlineCoverage ---------- */

function sampleNovel() {
  return {
    title: "剑来江湖",
    chapters: [
      { id: "a", title: "第一章 初入江湖", content: "他走进茶馆。", status: "done" },
      { id: "b", title: "第二章 夜探王府", content: "夜里，他翻墙而入。", status: "draft" },
      { id: "d", title: "第三章 决战", content: "剑光如雪。", status: "draft" },
    ],
    notes: [
      { type: "大纲", title: "主线", content: "第一卷 风起\n第一章 初入江湖：遇见师父\n第二章 夜探王府\n第四章 终局：上元灯会" },
      { type: "人物", title: "沈照", content: "长安捕头。" },
    ],
  };
}

test("outlineCoverage：done/draft/missing、覆盖率、未写与多余章节", () => {
  const r = outlineCoverage(sampleNovel());
  assert.equal(r.totalOutline, 3);
  assert.equal(r.doneCount, 1);
  assert.equal(r.draftCount, 1);
  assert.equal(r.missingCount, 1);
  assert.equal(r.coverageRate, 0.6667);
  assert.equal(r.doneRate, 0.3333);
  assert.deepEqual(r.entries.map(e => [e.title, e.status, e.matchedChapterId]), [
    ["第一章 初入江湖", "done", "a"],
    ["第二章 夜探王府", "draft", "b"],
    ["第四章 终局", "missing", null],
  ]);
  assert.deepEqual(r.missing.map(e => e.title), ["第四章 终局"]);
  assert.deepEqual(r.extraChapters.map(c => c.id), ["d"]); // 实际有、大纲没有
  assert.equal(r.outline.length, 4); // 含卷条目
  assert.equal(r.entries[0].noteTitle, "主线");
});

test("outlineCoverage：按章号匹配（改了标题）、按标题主体匹配（改了章号）", () => {
  const byNumber = outlineCoverage({
    chapters: [{ id: "x", title: "第二章 全新标题", content: "正文", status: "done" }],
    notes: [{ type: "大纲", title: "", content: "第二章 旧标题" }],
  });
  assert.equal(byNumber.entries[0].status, "done");
  assert.equal(byNumber.entries[0].matchedChapterId, "x");

  const byBody = outlineCoverage({
    chapters: [{ id: "y", title: "第五章 夜探王府", content: "正文", status: "draft" }],
    notes: [{ type: "大纲", title: "", content: "第三章 夜探王府" }],
  });
  assert.equal(byBody.entries[0].status, "draft");
  assert.equal(byBody.entries[0].matchedChapterIndex, 0);
});

test("outlineCoverage：全标题精确匹配优先于章号，章节不被重复占用", () => {
  const r = outlineCoverage({
    chapters: [
      { id: "first", title: "第一章 乙", content: "正文", status: "draft" },
      { id: "second", title: "第一章 甲", content: "正文", status: "done" },
    ],
    notes: [{ type: "大纲", title: "", content: "第一章 甲\n第一章 乙" }],
  });
  assert.deepEqual(r.entries.map(e => e.matchedChapterId), ["second", "first"]);
  assert.equal(r.extraChapters.length, 0);
});

test("outlineCoverage：空章算未写、序章按特殊键匹配、多张大纲卡合并", () => {
  const r = outlineCoverage({
    chapters: [
      { id: "p", title: "序章 十年之前", content: "往事。", status: "done" },
      { id: "e", title: "第一章 开篇", content: "  ", status: "draft" },
    ],
    notes: [
      { type: "大纲", title: "上", content: "序章 十年之前" },
      { type: "大纲", title: "下", content: "第一章 开篇" },
    ],
  });
  assert.deepEqual(r.entries.map(e => [e.status, e.noteTitle]), [["done", "上"], ["missing", "下"]]);
  assert.equal(r.entries[1].matchedChapterId, "e"); // 匹配到了，但空章仍算未写
});

test("outlineCoverage：无大纲 / 空输入 / outlineText 选项", () => {
  const noOutline = outlineCoverage(sampleNovelWithoutNotes());
  function sampleNovelWithoutNotes() { const n = sampleNovel(); n.notes = []; return n; }
  assert.equal(noOutline.totalOutline, 0);
  assert.equal(noOutline.coverageRate, 0);
  assert.equal(noOutline.extraChapters.length, 3);

  const empty = outlineCoverage(null);
  assert.deepEqual([empty.totalOutline, empty.coverageRate, empty.extraChapters.length], [0, 0, 0]);

  const viaText = outlineCoverage(sampleNovel(), { outlineText: "第一章 初入江湖" });
  assert.equal(viaText.totalOutline, 1);
  assert.equal(viaText.coverageRate, 1);
});

/* ---------- chapterTargets ---------- */

test("chapterTargets：目标差、达标率、欠字排序", () => {
  const novel = {
    chapters: [
      { id: "a", title: "第一章", content: "字".repeat(3000), status: "done" },
      { id: "b", title: "第二章", content: "字".repeat(1000), status: "draft" },
      { id: "c", title: "第三章", content: "字".repeat(1000), status: "draft" },
      { id: "d", title: "第四章", content: "", status: "draft" },
    ],
  };
  const r = chapterTargets(novel, 2000);
  assert.equal(r.target, 2000);
  assert.equal(r.metCount, 1);
  assert.equal(r.metRate, 0.25);
  assert.equal(r.totalWords, 5000);
  assert.equal(r.totalDiff, -3000);
  assert.equal(r.averageWords, 1250);
  assert.deepEqual(r.chapters.map(c => [c.diff, c.shortfall, c.met, c.ratio]), [
    [1000, 0, true, 1.5],
    [-1000, 1000, false, 0.5],
    [-1000, 1000, false, 0.5],
    [-2000, 2000, false, 0],
  ]);
  // 欠字最多在前；同欠字按章序
  assert.deepEqual(r.shortfallRanking.map(c => c.id), ["d", "b", "c"]);
});

test("chapterTargets：非法目标回落 2000、无章节", () => {
  assert.equal(chapterTargets({ chapters: [] }, 0).target, 2000);
  assert.equal(chapterTargets({ chapters: [] }, "abc").target, 2000);
  const r = chapterTargets(null, 3000);
  assert.deepEqual([r.totalChapters, r.metRate, r.shortfallRanking.length], [0, 0, 0]);
});

/* ---------- sceneCardsFromChapter ---------- */

test("sceneCardsFromChapter：分隔行与时间地点行切分", () => {
  const cards = sceneCardsFromChapter({
    title: "第一章",
    content: [
      "清晨，长安城外",
      "他背着剑走来。“到了。”他说。",
      "",
      "***",
      "",
      "茶馆里人声鼎沸。",
      "",
      "夜里，王府后院",
      "他翻墙而入，一言不发。",
    ].join("\n"),
  });
  assert.deepEqual(cards.map(c => [c.index, c.heading, c.words]), [
    [1, "清晨，长安城外", 15],
    [2, "场景 2", 8],
    [3, "夜里，王府后院", 11],
  ]);
  assert.equal(cards[0].preview, "他背着剑走来。“到了。”他说。");
  assert.equal(cards[0].dialogueRatio, 0.2); // 对话「到了。」3 字 / 15 字
  assert.equal(cards[1].dialogueRatio, 0);
});

test("sceneCardsFromChapter：--- 分隔、方括号标题行、场景标题行", () => {
  const cards = sceneCardsFromChapter(
    "第一段正文。\n\n---\n\n" + B("长安，夜") + "\n第二段正文。\n\n场景三 码头\n第三段正文。");
  assert.deepEqual(cards.map(c => c.heading), ["场景 1", B("长安，夜"), "场景三 码头"]);
  assert.deepEqual(cards.map(c => c.words), [6, 6, 6]);
});

test("sceneCardsFromChapter：空行与普通短段落不误切", () => {
  const cards = sceneCardsFromChapter("他推开门，走了进去。\n\n屋里很暗。\n\n他点亮了灯，环顾四周。");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].heading, "场景 1");
  // 时间词开头但带句末标点的是正文，不切
  const prose = sceneCardsFromChapter("夜里，雨下得很大。\n\n他站在檐下听雨。");
  assert.equal(prose.length, 1);
});

test("sceneCardsFromChapter：对话占比、预览截断、空章与只有标题的场景", () => {
  const [card] = sceneCardsFromChapter("他说。“你好。”");
  assert.equal(card.words, 8);
  assert.equal(card.dialogueRatio, 0.375); // 「你好。」3 / 8

  const [long] = sceneCardsFromChapter("字".repeat(100));
  assert.equal(long.preview.length, 61);
  assert.ok(long.preview.endsWith("…"));

  assert.deepEqual(sceneCardsFromChapter({ content: "" }), []);
  assert.deepEqual(sceneCardsFromChapter("***\n\n---"), []);
  assert.deepEqual(sceneCardsFromChapter(null), []);

  const reserved = sceneCardsFromChapter("正文一段。\n\n***\n\n场景二 待写");
  assert.deepEqual(reserved.map(c => [c.heading, c.words, c.dialogueRatio]),
    [["场景 1", 5, 0], ["场景二 待写", 0, 0]]);
});

/* ---------- buildOutlinePrompt ---------- */

function promptNovel() {
  return {
    title: "剑来江湖", genre: "武侠", intro: "少年下山，剑指江湖。",
    chapters: [
      { id: "a", title: "第一章 初入江湖", content: "他走进茶馆，遇见师父。", status: "done" },
      { id: "b", title: "第二章 夜探王府", content: "夜里，他翻墙而入，看见密信。", status: "draft" },
    ],
    notes: [
      { type: "人物", title: "沈照", content: "长安捕头，寡言，记性极好。" },
      { type: "世界观", title: "江湖格局", content: "三大门派鼎立。" },
      { type: "大纲", title: "主线", content: "第一卷 风起\n第一章 初入江湖\n第二章 夜探王府" },
    ],
  };
}

test("buildOutlinePrompt：三种 scope 都含简介/人物/已有大纲/最近章节/输出格式", () => {
  for (const scope of ["book", "volume", "next-chapter"]) {
    const p = buildOutlinePrompt(promptNovel(), scope);
    assert.ok(p.includes("剑来江湖"), scope);
    assert.ok(p.includes("少年下山，剑指江湖。"), scope);      // 简介
    assert.ok(p.includes("沈照"), scope);                      // 人物
    assert.ok(p.includes("三大门派鼎立。"), scope);            // 世界观
    assert.ok(p.includes("第一卷 风起"), scope);               // 已有大纲
    assert.ok(p.includes("第二章 夜探王府"), scope);           // 最近章节
    assert.ok(p.includes("下一章是第3章"), scope);             // 最近章节位置
    assert.ok(p.includes("- 场景："), scope);                  // 可解析的输出格式
    assert.ok(p.includes("只输出大纲条目"), scope);
  }
  assert.ok(buildOutlinePrompt(promptNovel(), "book").includes("全书大纲"));
  assert.ok(buildOutlinePrompt(promptNovel(), "volume").includes("分卷大纲"));
  assert.ok(buildOutlinePrompt(promptNovel(), "next-chapter").includes("第3章）的场景大纲"));
});

test("buildOutlinePrompt：scope 别名与非法值回落全书", () => {
  assert.ok(buildOutlinePrompt(promptNovel(), "下一章").includes("场景大纲"));
  assert.ok(buildOutlinePrompt(promptNovel(), "分卷").includes("分卷大纲"));
  assert.ok(buildOutlinePrompt(promptNovel(), "whatever").includes("全书大纲"));
  assert.ok(buildOutlinePrompt(promptNovel()).includes("全书大纲"));
});

test("buildOutlinePrompt：长度上限与截断标注", () => {
  const novel = promptNovel();
  novel.notes.push({ type: "大纲", title: "长大纲", content: "章".repeat(20000) });
  novel.intro = "介".repeat(5000);
  const p = buildOutlinePrompt(novel, "book"); // 默认上限 6000
  assert.ok(p.length <= 6000, "len=" + p.length);
  assert.ok(p.includes("已截断"));
  assert.ok(p.includes("只输出大纲条目")); // 输出要求保留

  const small = buildOutlinePrompt(novel, "book", { maxLength: 400 });
  assert.ok(small.length <= 400, "len=" + small.length);
});

test("buildOutlinePrompt：空作品占位与 recentChapters 选项", () => {
  const p = buildOutlinePrompt(null, "next-chapter");
  assert.ok(p.includes("尚无已写章节"));
  assert.ok(p.includes("第1章"));

  const novel = promptNovel();
  novel.chapters.push({ id: "c", title: "第三章 决战", content: "剑光如雪。", status: "draft" });
  const one = buildOutlinePrompt(novel, "book", { recentChapters: 1 });
  assert.ok(one.includes("第三章 决战"));
  assert.ok(!one.includes("他走进茶馆")); // 只带最近 1 章节选
  assert.ok(one.includes("下一章是第4章"));
});
