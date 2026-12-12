"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../workbench-tools.js");

const { revisionWorkbench, workbenchText, chapterGoalProgress, bookmarkProgress} = tools;

function words(n) { return "字".repeat(n);}
function kindsOf(result) { return result.items.map((it) => it.kind);}
function findKind(result, kind) { return result.items.filter((it) => it.kind === kind);}

/* ---------- 七组事项聚合与排序分级 ---------- */

// 未删 4 章（原下标 0,1,2,4），原下标 3 在回收站。
function aggregationNovel() {
return {
title: "测试书",
chapters: [
{ id: "c1", title: "开篇", content: words(600) + " TODO: 补打斗", outline: "纲", summary: "摘", targetWords: 2000},
{ id: "c2", title: "空章", content: " \n "},
{ id: "c3", title: "短章", content: words(100)},
{ id: "cX", title: "已删章", content: "TODO 已删内容", trashed: true},
{ id: "c4", title: "近章", content: words(600) + "青铜钥匙出现了", outline: "纲", summary: "摘"},
],
todos: [
{ id: "t1", text: "重写开篇钩子", priority: "high", done: false, chapterId: "c1"},
{ id: "t2", text: "查资料", priority: "normal", done: false},
{ id: "t3", text: "润色用词", priority: "low", done: false},
{ id: "t4", text: "已做完", priority: "high", done: true, chapterId: "c1"},
],
annotations: [
{ id: "a1", chapterId: "c3", quote: "原文一句", comment: "动机不够", resolved: false},
{ id: "a2", chapterId: "c1", quote: "x", comment: "已处理", resolved: true},
],
notes: [
{ id: "n1", type: "伏笔", title: "青铜钥匙", content: "当前状态：未回收"},
{ id: "n2", type: "伏笔", title: "消失的玉佩", content: "当前状态：未回收"},
{ id: "n3", type: "伏笔", title: "旧信物", content: "当前状态：已回收"},
{ id: "n4", type: "人物", title: "沈青", content: ""},
],
};
}

test("七组事项聚合：九种 kind 全出现，summary 计数与章数正确", () => {
const r = revisionWorkbench(aggregationNovel());
assert.deepEqual(new Set(kindsOf(r)), new Set(tools.KINDS));
assert.equal(r.summary.chapterCount, 4); // 回收站章不计
assert.equal(r.summary.total, r.totalItems);
assert.equal(r.truncated, false);
assert.equal(r.summary.byKind.todo, 3); // 已完成的不计
assert.equal(r.summary.byKind.annotation, 1); // 已解决的不计
assert.equal(r.summary.byKind.marker, 1); // 已删章的 TODO 不计
assert.equal(r.summary.byKind.foreshadow, 1); // 近期出现的与已回收的不计
assert.equal(r.summary.bySeverity.high, 3);
assert.ok(r.hints.some((h) => h.includes("高优先级")));
assert.ok(r.hints.some((h) => h.includes("启发式")));
});

test("排序：severity 高→低，同级按章序，无关联章在后，sortKey 与顺序一致", () => {
const r = revisionWorkbench(aggregationNovel());
assert.deepEqual(kindsOf(r).slice(0, 3), ["todo", "chapter-goal", "empty-chapter"]);
const severities = r.items.map((it) => it.severity);
const rank = { high: 0, medium: 1, low: 2};
for (let i = 1; i < severities.length; i++) {
assert.ok(rank[severities[i]] >= rank[severities[i - 1]]);
}
const medium = r.items.filter((it) => it.severity === "medium");
assert.deepEqual(medium.map((it) => it.kind),
["marker", "annotation", "short-chapter", "todo", "foreshadow"]);
const low = r.items.filter((it) => it.severity === "low");
assert.deepEqual(low.map((it) => it.kind),
["missing-outline", "missing-summary", "todo"]);
const keys = r.items.map((it) => it.sortKey);
assert.deepEqual(keys, keys.slice().sort());
// 每项字段齐全
for (const it of r.items) {
assert.ok(it.id && it.title && it.detail && it.kindLabel);
assert.ok(it.chapterIndex === null || Number.isInteger(it.chapterIndex));
assert.ok("chapterId" in it && "chapterTitle" in it);
}
const ids = r.items.map((it) => it.id);
assert.equal(new Set(ids).size, ids.length);
});

test("待办优先级分级与孤儿关联：高→high、普通→medium、低→low，孤儿仍列入", () => {
const novel = {
chapters: [{ id: "c1", title: "一", content: words(600), outline: "纲", summary: "摘"}],
todos: [
{ id: "t1", text: "高", priority: "high", done: false, chapterId: "不存在"},
{ id: "t2", text: "普", priority: "normal", done: false},
{ id: "t3", text: "低", priority: "low", done: false},
{ id: "t4", text: "怪", priority: "???", done: false},
{ id: "t5", text: " ", priority: "high", done: false},
],
annotations: [
{ id: "a1", chapterId: "已删", quote: "", comment: "孤儿批注", resolved: false},
{ id: "a2", chapterId: "c1", quote: "", comment: "", resolved: false},
],
};
const r = revisionWorkbench(novel);
const todos = findKind(r, "todo");
assert.deepEqual(todos.map((t) => t.severity), ["high", "medium", "medium", "low"]);
assert.equal(todos[0].chapterIndex, null);
assert.ok(todos[0].detail.includes("关联章节不存在或已删除"));
const anns = findKind(r, "annotation");
assert.equal(anns.length, 1); // quote/comment 皆空的跳过
assert.equal(anns[0].severity, "medium");
assert.ok(anns[0].detail.includes("关联章节不存在或已删除"));
});

/* ---------- 空章 / 过短章 / 缺章纲摘要 ---------- */

test("空章只报 empty-chapter，不刷过短与缺章纲/缺摘要", () => {
const r = revisionWorkbench({ chapters: [{ id: "c1", title: "空", content: ""}]});
assert.deepEqual(kindsOf(r), ["empty-chapter"]);
assert.equal(r.items[0].severity, "high");
});

test("过短章阈值：默认 500（499 报、500 不报），可调与关闭", () => {
const novel = { chapters: [
{ id: "a", title: "甲", content: words(499), outline: "纲", summary: "摘"},
{ id: "b", title: "乙", content: words(500), outline: "纲", summary: "摘"},
]};
const r = revisionWorkbench(novel);
assert.deepEqual(findKind(r, "short-chapter").map((i) => i.chapterIndex), [0]);
assert.equal(findKind(r, "short-chapter")[0].severity, "medium");
assert.equal(findKind(revisionWorkbench(novel, { shortChapterWords: 100}), "short-chapter").length, 0);
assert.equal(findKind(revisionWorkbench(novel, { shortChapterWords: 0}), "short-chapter").length, 0);
assert.equal(findKind(revisionWorkbench(novel, { shortChapterWords: "x"}), "short-chapter").length, 1);
});

test("缺章纲/缺摘要只统计有正文的章，空白字段算缺", () => {
const novel = { chapters: [
{ id: "a", title: "甲", content: words(600), outline: " ", summary: "摘"},
{ id: "b", title: "乙", content: words(600), outline: "纲"},
{ id: "c", title: "丙", content: "", outline: "", summary: ""},
]};
const r = revisionWorkbench(novel);
assert.deepEqual(findKind(r, "missing-outline").map((i) => i.chapterIndex), [0]);
assert.deepEqual(findKind(r, "missing-summary").map((i) => i.chapterIndex), [1]);
assert.ok(r.items.filter((i) => i.kind.startsWith("missing")).every((i) => i.severity === "low"));
});

/* ---------- 本章目标 ---------- */

test("目标未达按完成比例分级：<50% high、<80% medium、其余 low，达标不报", () => {
const mk = (n) => ({ title: "章" + n, content: words(n), outline: "纲", summary: "摘", targetWords: 1000});
const r = revisionWorkbench(
{ chapters: [mk(400), mk(600), mk(900), mk(1000), mk(1200)]},
{ shortChapterWords: 0});
const goals = findKind(r, "chapter-goal");
assert.deepEqual(goals.map((g) => [g.chapterIndex, g.severity]),
[[0, "high"], [1, "medium"], [2, "low"]]);
assert.ok(goals[0].detail.includes("还差 600 字"));
});

test("全书统一目标 defaultTargetWords 兜底，章节自带目标优先", () => {
const novel = { chapters: [
{ id: "a", title: "甲", content: words(600), outline: "纲", summary: "摘"},
{ id: "b", title: "乙", content: words(600), outline: "纲", summary: "摘", targetWords: 500},
]};
assert.equal(findKind(revisionWorkbench(novel), "chapter-goal").length, 0);
const r = revisionWorkbench(novel, { defaultTargetWords: 1000});
assert.deepEqual(findKind(r, "chapter-goal").map((i) => i.chapterIndex), [0]);
});

test("chapterGoalProgress：进度、封顶、无目标与非法入参", () => {
assert.deepEqual(chapterGoalProgress({ content: words(250), targetWords: 1000}),
{ words: 250, target: 1000, remaining: 750, percent: 25, reached: false});
assert.deepEqual(chapterGoalProgress({ content: "a b\n c", targetWords: 3}),
{ words: 3, target: 3, remaining: 0, percent: 100, reached: true});
assert.equal(chapterGoalProgress({ content: words(1500), targetWords: 1000}).percent, 100);
assert.deepEqual(chapterGoalProgress({ content: words(10)}),
{ words: 10, target: null, remaining: null, percent: null, reached: false});
assert.equal(chapterGoalProgress({ content: words(10)}, 100).target, 100);
assert.equal(chapterGoalProgress({ content: words(10), targetWords: 50}, 100).target, 50);
assert.deepEqual(chapterGoalProgress(null),
{ words: 0, target: null, remaining: null, percent: null, reached: false});
assert.equal(chapterGoalProgress({ content: words(10), targetWords: -5}).target, null);
});

/* ---------- 正文标记 ---------- */

test("正文标记识别口径：括号/TODO/待补词/占位符，重叠只报一条，普通括号不报", () => {
const content = [
"\u3010待补：打斗场面\u3011", "TODO 查年表。", "这里待定。", "???", "XXX",
"____", "□□", "（此处省略）", "\u3010TODO 待补\u3011",
"\u3010系统提示：获得奖励\u3011", "穿 XXXL 的衣服", "普通（括号）文字",
].join("\n");
const r = revisionWorkbench(
{ chapters: [{ id: "c1", title: "一", content, outline: "纲", summary: "摘"}]},
{ kinds: ["marker"]});
const markers = findKind(r, "marker");
assert.equal(markers.length, 9);
assert.ok(markers.every((m) => m.severity === "medium" && m.chapterIndex === 0));
assert.ok(markers.some((m) => m.title.includes("\u3010待补：打斗场面\u3011")));
assert.ok(markers.some((m) => m.title.includes("\u3010TODO 待补\u3011")));
});

/* ---------- 伏笔久未回收 ---------- */

function longBook(keywordChapter, total) {
const chapters = [];
for (let i = 0; i < total; i++) {
chapters.push({
id: "c" + i, title: "第" + (i + 1) + "章",
content: words(600) + (i === keywordChapter? "青铜钥匙": ""),
outline: "纲", summary: "摘",
});
}
return { chapters, notes: [{ id: "n1", type: "伏笔", title: "青铜钥匙", content: "未回收"}]};
}

test("伏笔：关键词只在窗口外出现则报，detail 注明最近出现章", () => {
const r = revisionWorkbench(longBook(0, 25)); // 默认窗口 20 章
const f = findKind(r, "foreshadow");
assert.equal(f.length, 1);
assert.equal(f[0].severity, "medium");
assert.equal(f[0].chapterIndex, null);
assert.ok(f[0].detail.includes("最近 20 章"));
assert.ok(f[0].detail.includes("第1章"));
});

test("伏笔：近期窗口内出现不报；窗口可调；关闭窗口不报", () => {
assert.equal(findKind(revisionWorkbench(longBook(24, 25)), "foreshadow").length, 0);
assert.equal(findKind(revisionWorkbench(longBook(0, 25), { foreshadowWindow: 30}), "foreshadow").length, 0);
assert.equal(findKind(revisionWorkbench(longBook(0, 25), { foreshadowWindow: 0}), "foreshadow").length, 0);
});

test("伏笔：全书不足窗口按全书判；已回收状态与无关键词卡跳过；空书不报", () => {
const short = { chapters: [{ id: "c1", title: "一", content: words(600), outline: "纲", summary: "摘"}],
notes: [
{ id: "n1", type: "伏笔", title: "玉佩", content: ""},
{ id: "n2", type: "伏笔", title: "信物", content: "当前状态：已揭晓"},
{ id: "n3", type: "伏笔", title: "剑", content: ""},
]};
const f = findKind(revisionWorkbench(short), "foreshadow");
assert.equal(f.length, 1);
assert.ok(f[0].detail.includes("全书正文均未出现"));
assert.equal(findKind(revisionWorkbench({ chapters: [], notes: short.notes}), "foreshadow").length, 0);
});

/* ---------- 类别过滤与上限截断 ---------- */

test("kinds 过滤：kind 名与中文别名，未知忽略，空数组全不取", () => {
const novel = aggregationNovel();
assert.deepEqual(new Set(kindsOf(revisionWorkbench(novel, { kinds: ["todo", "空章"]}))),
new Set(["todo", "empty-chapter"]));
const none = revisionWorkbench(novel, { kinds: []});
assert.equal(none.items.length, 0);
assert.equal(none.summary.total, 0);
assert.equal(revisionWorkbench(novel, { kinds: ["不存在"]}).items.length, 0);
assert.equal(revisionWorkbench(novel, { kinds: "todo"}).summary.total,
revisionWorkbench(novel).summary.total);
});

test("maxItems 截断：items 截断但 summary/totalItems 为全量并标注", () => {
const novel = aggregationNovel();
const full = revisionWorkbench(novel);
const r = revisionWorkbench(novel, { maxItems: 3});
assert.equal(r.items.length, 3);
assert.equal(r.truncated, true);
assert.equal(r.totalItems, full.totalItems);
assert.equal(r.summary.total, full.totalItems);
assert.deepEqual(r.items, full.items.slice(0, 3));
assert.ok(r.hints.some((h) => h.includes("只列前 3 项")));
const zero = revisionWorkbench(novel, { maxItems: 0});
assert.equal(zero.items.length, 0);
assert.equal(zero.truncated, true);
});

/* ---------- 清单文本 ---------- */

test("workbenchText：按严重度分组、带书名与计数", () => {
const r = revisionWorkbench(aggregationNovel());
const text = workbenchText(r, "测试书");
assert.ok(text.startsWith("《测试书》修订工作台清单"));
assert.ok(text.includes("共 " + r.totalItems + " 项"));
assert.ok(text.indexOf("\u3010高优先级\u3011") < text.indexOf("\u3010中优先级\u3011"));
assert.ok(text.indexOf("\u3010中优先级\u3011") < text.indexOf("\u3010低优先级\u3011"));
assert.ok(text.includes("[待办] 重写开篇钩子（开篇）"));
assert.ok(text.includes("[空章] 空章：空章"));
});

test("workbenchText：截断标注、空清单、数组入参与非法入参", () => {
const truncated = workbenchText(revisionWorkbench(aggregationNovel(), { maxItems: 2}), "测试书");
assert.ok(truncated.includes("以下仅列前 2 项"));
assert.ok(workbenchText(revisionWorkbench({ chapters: []})).includes("暂无遗留事项"));
const fromArray = workbenchText(revisionWorkbench(aggregationNovel()).items);
assert.ok(fromArray.startsWith("修订工作台清单"));
assert.ok(workbenchText(null).includes("暂无遗留事项"));
assert.ok(workbenchText("x", 42).includes("暂无遗留事项"));
});

/* ---------- 书签进度 ---------- */

function bookmarkNovel() {
return { chapters: [
{ id: "c1", title: "一", content: words(100)},
{ id: "cX", title: "已删", content: words(10000), trashed: true},
{ id: "c2", title: "二", content: words(300)},
{ id: "c3", title: "三", content: words(600)},
]};
}

test("bookmarkProgress：按字数加权百分比，回收站不计入", () => {
// 全书 1000 字；第二章读一半 = 100 + 150 = 250 -> 25%
const p = bookmarkProgress(bookmarkNovel(), { chapterId: "c2", ratio: 0.5});
assert.deepEqual(p, {
chapterIndex: 2, chapterId: "c2", chapterTitle: "二",
ratio: 0.5, bookPercent: 25, readWords: 250, totalWords: 1000, valid: true,
});
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterId: "c3", ratio: 1}).bookPercent, 100);
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterId: "c1", ratio: 0}).bookPercent, 0);
});

test("bookmarkProgress：ratio 钳制、失效回退第一未删章、空书安全", () => {
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterId: "c2", ratio: 5}).ratio, 1);
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterId: "c2", ratio: -1}).ratio, 0);
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterId: "c2", ratio: "x"}).ratio, 0);

for (const bad of [{ chapterId: "不存在", ratio: 0.8}, { chapterId: "cX", ratio: 0.8}, null, {}]) {
const p = bookmarkProgress(bookmarkNovel(), bad);
assert.equal(p.valid, false);
assert.equal(p.chapterIndex, 0);
assert.equal(p.chapterTitle, "一");
assert.equal(p.ratio, 0);
assert.equal(p.bookPercent, 0);
}

assert.deepEqual(bookmarkProgress({ chapters: []}, { chapterId: "c1", ratio: 0.5}), {
chapterIndex: null, chapterId: null, chapterTitle: "",
ratio: 0, bookPercent: 0, readWords: 0, totalWords: 0, valid: false,
});
assert.equal(bookmarkProgress(null, null).valid, false);
// 全书 0 字但章节存在：valid 且百分比为 0，不出 NaN
const zero = bookmarkProgress({ chapters: [{ id: "c1", title: "空", content: ""}]},
{ chapterId: "c1", ratio: 0.5});
assert.equal(zero.valid, true);
assert.equal(zero.bookPercent, 0);
// chapterId 缺失时兼容 chapterIndex（原下标）
assert.equal(bookmarkProgress(bookmarkNovel(), { chapterIndex: 3, ratio: 0}).chapterId, "c3");
});

/* ---------- 回收站 / 非法入参 / 入参不变 ---------- */

test("回收站章的空章/标记/目标/缺章纲一律跳过", () => {
const novel = { chapters: [
{ id: "a", title: "已删空章", content: "", trashed: true, targetWords: 1000},
{ id: "b", title: "已删标记章", content: "TODO 待补", trashed: true},
]};
const r = revisionWorkbench(novel, { defaultTargetWords: 1000});
assert.equal(r.items.length, 0);
assert.equal(r.summary.chapterCount, 0);
});

test("空与非法入参不抛错", () => {
for (const bad of [null, undefined, "x", 42, [], { chapters: "x", todos: {}, notes: 1}]) {
const r = revisionWorkbench(bad, "非法 options");
assert.deepEqual(r.items, []);
assert.equal(r.summary.total, 0);
assert.equal(r.summary.byKind.todo, 0);
assert.ok(r.hints.length >= 1);
}
const r = revisionWorkbench({ chapters: [null, "x", { id: "c1", title: "一", content: words(600), outline: "纲", summary: "摘"}]});
assert.equal(r.summary.chapterCount, 1);
assert.equal(r.items.length, 0);
});

test("入参不变：novel 与 options 深比较一致", () => {
const novel = aggregationNovel();
const options = { kinds: ["todo", "marker", "foreshadow"], maxItems: 5};
const novelBefore = JSON.stringify(novel);
const optionsBefore = JSON.stringify(options);
revisionWorkbench(novel, options);
bookmarkProgress(novel, { chapterId: "c1", ratio: 0.5});
chapterGoalProgress(novel.chapters[0], 1000);
assert.equal(JSON.stringify(novel), novelBefore);
assert.equal(JSON.stringify(options), optionsBefore);
});
