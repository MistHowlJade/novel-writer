"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../annotation-tools.js");
const {
normalizeAnnotations, addAnnotation, toggleAnnotation, updateAnnotation,
removeAnnotation, clearResolvedAnnotations, sortAnnotations, filterAnnotations,
annotationStats, locateQuote, CHAPTER_TEMPLATES, getTemplate, templateInsertText,
exportSettingsMarkdown, exportSettingsText,
} = tools;

const NOW = 1767225600000; // 2026-01-01T00:00:00Z
const DAY = 24 * 60 * 60 * 1000;

function sample() {
return [
{ id: "a", chapterId: "c2", quote: "他推开门", comment: "节奏太慢", resolved: false, createdAt: NOW - 1 * DAY, resolvedAt: null},
{ id: "b", chapterId: "c1", quote: "剑光一闪", comment: "打斗要加代价", resolved: false, createdAt: NOW - 5 * DAY, resolvedAt: null},
{ id: "c", chapterId: "c1", quote: "她笑了", comment: "人物一致性", resolved: true, createdAt: NOW - 9 * DAY, resolvedAt: NOW - 2 * DAY},
{ id: "d", chapterId: null, quote: "", comment: "全书视角再看一遍", resolved: true, createdAt: NOW - 8 * DAY, resolvedAt: NOW - 1 * DAY},
{ id: "e", chapterId: "c1", quote: "夜色深沉", comment: "Fix POV 跳跃", resolved: false, createdAt: NOW - 3 * DAY, resolvedAt: null},
];
}
const CHAPTERS = [
{ id: "c1", title: "第一章"},
{ id: "c2", title: "第二章"},
{ id: "c3", title: "第三章", trashed: true},
];

/* ---------- A1 normalizeAnnotations ---------- */

test("normalizeAnnotations：清洗、补默认值、截断 quote/comment", () => {
const out = normalizeAnnotations([
{ chapterId: " c1 ", quote: " 摘录 ", comment: " 意见 "},
{ id: 42, quote: "长".repeat(250), comment: "评".repeat(1200), resolved: true, createdAt: NOW - DAY},
{ quote: " ", comment: ""},
{ chapterId: "c1"},
null, "字符串", 123,
], { now: NOW});
assert.equal(out.length, 2);
assert.equal(out[0].quote, "摘录");
assert.equal(out[0].comment, "意见");
assert.equal(out[0].chapterId, "c1");
assert.equal(out[0].resolved, false);
assert.equal(out[0].createdAt, NOW);
assert.equal(out[0].resolvedAt, null);
assert.ok(out[0].id);
assert.equal(out[1].id, "42");
assert.equal(Array.from(out[1].quote).length, 200);
assert.equal(Array.from(out[1].comment).length, 1000);
assert.equal(out[1].resolvedAt, NOW - DAY); // 已解决且 resolvedAt 缺失回退 createdAt
assert.equal(out[1].chapterId, null);
});

test("normalizeAnnotations：id 去重保留首项，缺 id 生成稳定 id，未解决清 resolvedAt", () => {
const input = [
{ id: "x", comment: "第一条", resolved: false, resolvedAt: NOW},
{ id: "x", comment: "重复条"},
{ comment: "无 id 条"},
];
const out = normalizeAnnotations(input, { now: NOW});
assert.equal(out.length, 2);
assert.equal(out[0].comment, "第一条");
assert.equal(out[0].resolvedAt, null);
const again = normalizeAnnotations(input, { now: NOW + DAY});
assert.equal(again[1].id, out[1].id); // 同一列表重复清洗 id 不变
});

test("normalizeAnnotations：非数组与非法入参返回 []，不抛错", () => {
assert.deepEqual(normalizeAnnotations(null), []);
assert.deepEqual(normalizeAnnotations("nope"), []);
assert.deepEqual(normalizeAnnotations(), []);
assert.deepEqual(normalizeAnnotations([null, undefined, [], {}]), []);
});

/* ---------- A2 增删改 ---------- */

test("addAnnotation：追加到末尾、补字段、report 风格", () => {
const { annotations, annotation, report} = addAnnotation(sample(),
{ chapterId: "c2", quote: "新摘录", comment: "新意见"}, { now: NOW});
assert.equal(annotations.length, 6);
assert.equal(annotations[5].id, annotation.id);
assert.equal(annotation.resolved, false);
assert.equal(annotation.createdAt, NOW);
assert.equal(annotation.resolvedAt, null);
assert.equal(report.ok, true);
assert.deepEqual(report.changedIds, [annotation.id]);
assert.ok(report.message.includes("新意见"));
});

test("addAnnotation：只有 quote 或只有 comment 也可添加，截断生效", () => {
const onlyQuote = addAnnotation([], { quote: "摘".repeat(300)}, { now: NOW});
assert.equal(onlyQuote.report.ok, true);
assert.equal(Array.from(onlyQuote.annotation.quote).length, 200);
const onlyComment = addAnnotation([], { comment: "整章意见"}, { now: NOW});
assert.equal(onlyComment.report.ok, true);
assert.equal(onlyComment.annotation.chapterId, null);
});

test("addAnnotation：quote 与 comment 皆空拒绝，id 冲突自动加后缀", () => {
const before = sample();
const rejected = addAnnotation(before, { quote: " ", comment: ""});
assert.equal(rejected.report.ok, false);
assert.equal(rejected.annotation, null);
assert.equal(rejected.annotations.length, before.length);
const clash = addAnnotation(before, { comment: "撞 id"}, { now: NOW, idGen: () => "a"});
assert.equal(clash.annotation.id, "a-2");
assert.equal(addAnnotation(null, null).report.ok, false);
});

test("toggleAnnotation：解决写 resolvedAt，重新打开清 resolvedAt，未找到不改", () => {
const done = toggleAnnotation(sample(), "a", { now: NOW});
const a = done.annotations.find(x => x.id === "a");
assert.equal(a.resolved, true);
assert.equal(a.resolvedAt, NOW);
assert.deepEqual(done.report.changedIds, ["a"]);
const reopened = toggleAnnotation(done.annotations, "a", { now: NOW + DAY});
const a2 = reopened.annotations.find(x => x.id === "a");
assert.equal(a2.resolved, false);
assert.equal(a2.resolvedAt, null);
const missing = toggleAnnotation(sample(), "不存在");
assert.equal(missing.report.ok, false);
assert.equal(missing.annotations.length, 5);
});

test("updateAnnotation：只改 quote/comment/chapterId，皆空拒绝，无变化 changedIds 为空", () => {
const updated = updateAnnotation(sample(), "a",
{ comment: "改后的意见", chapterId: null, id: "hack", resolved: true, createdAt: 1});
const a = updated.annotations.find(x => x.id === "a");
assert.equal(a.comment, "改后的意见");
assert.equal(a.chapterId, null);
assert.equal(a.resolved, false); // resolved 不在白名单
assert.equal(a.createdAt, NOW - 1 * DAY);
assert.deepEqual(updated.report.changedIds, ["a"]);

const blanked = updateAnnotation(sample(), "a", { quote: "", comment: " "});
assert.equal(blanked.report.ok, false);
assert.equal(blanked.annotations.find(x => x.id === "a").comment, "节奏太慢");

const same = updateAnnotation(sample(), "a", { comment: "节奏太慢"});
assert.equal(same.report.ok, true);
assert.deepEqual(same.report.changedIds, []);
assert.equal(updateAnnotation(sample(), "不存在", { comment: "x"}).report.ok, false);
assert.equal(updateAnnotation(sample(), "a", null).report.ok, false);
});

test("removeAnnotation / clearResolvedAnnotations", () => {
const removed = removeAnnotation(sample(), "b");
assert.equal(removed.annotations.length, 4);
assert.ok(!removed.annotations.some(x => x.id === "b"));
assert.deepEqual(removed.report.changedIds, ["b"]);
assert.equal(removeAnnotation(sample(), "不存在").report.ok, false);

const cleared = clearResolvedAnnotations(sample());
assert.deepEqual(cleared.annotations.map(x => x.id), ["a", "b", "e"]);
assert.deepEqual(cleared.report.changedIds.slice().sort(), ["c", "d"]);
const none = clearResolvedAnnotations(cleared.annotations);
assert.equal(none.report.ok, true);
assert.deepEqual(none.report.changedIds, []);
});

/* ---------- A3/A4 排序与过滤 ---------- */

test("sortAnnotations：未解决按章节书序再按 createdAt，已解决按 resolvedAt 新→旧", () => {
const sorted = sortAnnotations(sample(), CHAPTERS);
assert.deepEqual(sorted.map(x => x.id), ["b", "e", "a", "d", "c"]);
});

test("sortAnnotations：不传 chapters 时未解决只按 createdAt；未知/未关联章节排在已知之后", () => {
assert.deepEqual(sortAnnotations(sample()).map(x => x.id), ["b", "e", "a", "d", "c"]);
const withOrphan = sample().concat([
{ id: "f", chapterId: "gone", comment: "孤儿", resolved: false, createdAt: NOW - 10 * DAY},
{ id: "g", chapterId: null, comment: "未关联", resolved: false, createdAt: NOW - 11 * DAY},
]);
const ids = sortAnnotations(withOrphan, CHAPTERS).map(x => x.id);
assert.deepEqual(ids.slice(0, 3), ["b", "e", "a"]);
assert.deepEqual(ids.slice(3, 5), ["g", "f"]); // 未知章节组内仍按 createdAt
assert.deepEqual(sortAnnotations(null), []);
});

test("filterAnnotations：status / chapterId / keyword 组合，保留存储顺序", () => {
assert.deepEqual(filterAnnotations(sample(), { status: "open"}).map(x => x.id), ["a", "b", "e"]);
assert.deepEqual(filterAnnotations(sample(), { status: "resolved"}).map(x => x.id), ["c", "d"]);
assert.deepEqual(filterAnnotations(sample(), { status: "all"}).length, 5);
assert.deepEqual(filterAnnotations(sample(), { status: "非法"}).length, 5);
assert.deepEqual(filterAnnotations(sample(), { chapterId: "c1"}).map(x => x.id), ["b", "c", "e"]);
assert.deepEqual(filterAnnotations(sample(), { chapterId: null}).map(x => x.id), ["d"]);
assert.deepEqual(filterAnnotations(sample(), { keyword: "pov"}).map(x => x.id), ["e"]); // 大小写不敏感
assert.deepEqual(filterAnnotations(sample(), { keyword: "剑光"}).map(x => x.id), ["b"]); // 匹配 quote
assert.deepEqual(
filterAnnotations(sample(), { status: "open", chapterId: "c1", keyword: "打斗"}).map(x => x.id), ["b"]);
assert.deepEqual(filterAnnotations(null, null), []);
});

/* ---------- A5 统计 ---------- */

test("annotationStats：总数/未解决/已解决/解决率/涉及章节数/byChapter 书序", () => {
const stats = annotationStats(sample(), CHAPTERS);
assert.equal(stats.total, 5);
assert.equal(stats.open, 3);
assert.equal(stats.resolved, 2);
assert.equal(stats.resolutionRate, 0.4);
assert.equal(stats.resolutionPercent, 40);
assert.equal(stats.chapterCount, 2);
assert.equal(stats.linkedCount, 4);
assert.equal(stats.unlinkedCount, 1);
assert.deepEqual(stats.byChapter, [
{ chapterId: "c1", total: 3, open: 2, resolved: 1},
{ chapterId: "c2", total: 1, open: 1, resolved: 0},
]);
});

test("annotationStats：孤儿数（章节不存在或回收站），未传 chapters 时为 null", () => {
const list = sample().concat([
{ id: "f", chapterId: "gone", comment: "章节已删"},
{ id: "g", chapterId: "c3", comment: "章节在回收站"},
]);
const stats = annotationStats(list, CHAPTERS);
assert.equal(stats.orphanChecked, true);
assert.equal(stats.orphanCount, 2);
assert.deepEqual(stats.orphans.map(x => x.id), ["f", "g"]);
const unchecked = annotationStats(list);
assert.equal(unchecked.orphanChecked, false);
assert.equal(unchecked.orphanCount, null);
const empty = annotationStats(null, CHAPTERS);
assert.equal(empty.total, 0);
assert.equal(empty.resolutionRate, 0);
assert.equal(empty.orphanCount, 0);
});

/* ---------- A6 locateQuote ---------- */

test("locateQuote：精确匹配返回原文下标", () => {
const content = "夜色深沉，他推开门，剑光一闪。";
const hit = locateQuote(content, "他推开门");
assert.equal(hit.found, true);
assert.equal(hit.exact, true);
assert.equal(hit.index, content.indexOf("他推开门"));
assert.equal(content.slice(hit.index, hit.endIndex), "他推开门");
});

test("locateQuote：空白归一化匹配忽略空格换行差异，返回近似位置", () => {
const content = "他推开\n 门，\n剑光　一闪。";
const hit = locateQuote(content, "他推开门，剑光一闪");
assert.equal(hit.found, true);
assert.equal(hit.exact, false);
assert.equal(hit.index, 0);
assert.equal(content.slice(hit.index, hit.endIndex).replace(/\s+/g, ""), "他推开门，剑光一闪");
});

test("locateQuote：原文已改找不到，非法入参不抛错，支持章节对象", () => {
assert.deepEqual(locateQuote("改过的正文", "他推开门"),
{ found: false, index: -1, exact: false, endIndex: -1, length: 0});
assert.equal(locateQuote(null, "x").found, false);
assert.equal(locateQuote("正文", "").found, false);
assert.equal(locateQuote("正文", null).found, false);
assert.equal(locateQuote({ content: "他推开门"}, "推开").found, true);
});

/* ---------- B 章节模板库 ---------- */

test("CHAPTER_TEMPLATES：8 套齐全，scene 覆盖八类，字段齐、insertText 非空", () => {
assert.equal(CHAPTER_TEMPLATES.length, 8);
assert.deepEqual(CHAPTER_TEMPLATES.map(t => t.scene),
["开篇钩子", "打斗", "对话交锋", "日常过渡", "升级突破", "感情戏", "高潮决战", "章末悬念"]);
const ids = new Set();
CHAPTER_TEMPLATES.forEach(t => {
assert.ok(t.id &&!ids.has(t.id), "id 唯一非空");
ids.add(t.id);
assert.ok(t.name && t.description, "name/description 非空");
assert.ok(Array.isArray(t.beats) && t.beats.length >= 5 && t.beats.length <= 8);
t.beats.forEach(b => assert.ok(typeof b === "string" && b.trim()));
const paragraphs = t.insertText.split("\n\n");
assert.ok(paragraphs.length >= 5 && paragraphs.length <= 8, t.scene + " 节拍段落 5-8");
assert.ok(t.insertText.includes("【"), t.scene + " 带占位提示");
});
});

test("getTemplate：返回副本，未知 id 返回 null，改副本不污染模板库", () => {
const tpl = getTemplate("fight-scene");
assert.equal(tpl.scene, "打斗");
tpl.beats.push("篡改");
tpl.insertText = "篡改";
assert.ok(!getTemplate("fight-scene").beats.includes("篡改"));
assert.notEqual(getTemplate("fight-scene").insertText, "篡改");
assert.equal(getTemplate("不存在"), null);
assert.equal(getTemplate(null), null);
});

test("templateInsertText：占位替换，未提供保留占位，支持 id 与模板对象", () => {
const tpl = getTemplate("opening-hook");
const filled = templateInsertText(tpl, { 主角: "林晚", 地点: "听雨楼"});
assert.ok(filled.includes("林晚推开听雨楼的门"));
assert.ok(filled.includes("{对手}")); // 未提供保留
assert.ok(!filled.includes("{主角}"));
const byId = templateInsertText("opening-hook", { 主角: "林晚", 对手: "沈砚", 地点: "听雨楼"});
assert.ok(!/\{(主角|对手|地点)\}/.test(byId));
assert.equal(templateInsertText(tpl), tpl.insertText); // 无 vars 原样
assert.equal(templateInsertText(tpl, { 主角: " "}), tpl.insertText); // 空值保留占位
assert.equal(templateInsertText("不存在"), "");
assert.equal(templateInsertText(null), "");
});

/* ---------- C 设定集导出 ---------- */

function sampleNovel() {
return {
title: "听雨江湖",
author: "佚名",
intro: "少年仗剑，夜雨听江湖。",
notes: [
{ id: "n1", type: "世界观", title: "灵气复苏", content: "百年前灵气重现人间。"},
{ id: "n2", type: "人物", title: "林晚", content: "女主，听雨楼少主。"},
{ id: "n3", type: "人物", title: "沈砚", content: "男主，剑客。", pinned: true},
{ id: "n4", type: "伏笔", title: "玉佩裂纹", content: "第三章埋设，终章回收。"},
{ id: "n5", title: "无类型卡", content: "归入其他。"},
{ id: "n6", type: "地点", title: "听雨楼", content: "临江而建。"},
{ id: "n7", type: "人物", title: " ", content: ""}, // 空卡丢弃
null, "非法",
],
};
}

test("exportSettingsMarkdown：分组顺序、置顶优先、空组省略、文件名", () => {
const { markdown, fileName, cardCount} = exportSettingsMarkdown(sampleNovel());
assert.equal(fileName, "听雨江湖-设定集.md");
assert.equal(cardCount, 6);
assert.ok(markdown.startsWith("# 《听雨江湖》设定集\n"));
assert.ok(markdown.includes("作者：佚名"));
assert.ok(markdown.includes("## 简介\n\n少年仗剑，夜雨听江湖。"));
const order = ["## 人物", "## 世界观", "## 地点", "## 伏笔", "## 其他"]
.map(h => markdown.indexOf(h));
order.forEach(i => assert.ok(i >= 0));
assert.deepEqual(order, order.slice().sort((x, y) => x - y)); // 分组按约定顺序
assert.ok(markdown.indexOf("### 沈砚") < markdown.indexOf("### 林晚")); // 置顶优先
assert.ok(!markdown.includes("## 势力")); // 空组省略
assert.ok(!markdown.includes("## 功法"));
assert.ok(markdown.includes("### 玉佩裂纹\n\n第三章埋设，终章回收。"));
assert.ok(markdown.endsWith("\n"));
});

test("exportSettingsText：纯文本无 Markdown 符号，类别用\u3010\u3011标题行", () => {
const { text, fileName, cardCount} = exportSettingsText(sampleNovel());
assert.equal(fileName, "听雨江湖-设定集.txt");
assert.equal(cardCount, 6);
assert.ok(text.startsWith("《听雨江湖》设定集\n"));
assert.ok(text.includes("\u3010简介\u3011\n少年仗剑，夜雨听江湖。"));
assert.ok(text.includes("\u3010人物\u3011"));
assert.ok(text.indexOf("◆ 沈砚") < text.indexOf("◆ 林晚")); // 置顶优先
assert.ok(!/^#/m.test(text)); // 无 Markdown 标题符号
});

test("设定集导出：空与非法入参、文件名清洗、未知 type 自成一组", () => {
const empty = exportSettingsMarkdown(null);
assert.equal(empty.cardCount, 0);
assert.equal(empty.fileName, "未命名作品-设定集.md");
assert.ok(empty.markdown.includes("# 《未命名作品》设定集"));
assert.ok(empty.markdown.includes("（暂无设定卡）"));
assert.equal(exportSettingsText(undefined).cardCount, 0);

const weird = exportSettingsMarkdown({
title: "a/b:c*d?",
notes: [{ type: "自定义类", title: "某卡", content: "内容"}, { type: "大纲", title: "主线", content: ""}],
});
assert.equal(weird.fileName, "abcd-设定集.md");
assert.ok(weird.markdown.includes("## 自定义类"));
assert.ok(weird.markdown.indexOf("## 大纲") < weird.markdown.indexOf("## 自定义类"));
assert.ok(weird.markdown.includes("### 主线\n\n（暂无内容）"));
});

/* ---------- 入参不变 ---------- */

test("入参不变：批注与设定导出均不修改入参", () => {
const list = sample();
const listSnapshot = JSON.parse(JSON.stringify(list));
addAnnotation(list, { comment: "新"}, { now: NOW});
toggleAnnotation(list, "a", { now: NOW});
updateAnnotation(list, "a", { comment: "改"});
removeAnnotation(list, "a");
clearResolvedAnnotations(list);
sortAnnotations(list, CHAPTERS);
filterAnnotations(list, { status: "open"});
annotationStats(list, CHAPTERS);
normalizeAnnotations(list, { now: NOW});
assert.deepEqual(list, listSnapshot);

const novel = sampleNovel();
const novelSnapshot = JSON.parse(JSON.stringify(novel));
exportSettingsMarkdown(novel);
exportSettingsText(novel);
assert.deepEqual(novel, novelSnapshot);

const vars = { 主角: "林晚"};
templateInsertText(getTemplate("opening-hook"), vars);
assert.deepEqual(vars, { 主角: "林晚"});
});

test("导出面完整：UMD API 齐全", () => {
["normalizeAnnotations", "addAnnotation", "toggleAnnotation", "updateAnnotation",
"removeAnnotation", "clearResolvedAnnotations", "sortAnnotations", "filterAnnotations",
"annotationStats", "locateQuote", "CHAPTER_TEMPLATES", "getTemplate",
"templateInsertText", "exportSettingsMarkdown", "exportSettingsText",
].forEach(name => assert.ok(name in tools, name));
assert.equal(tools.QUOTE_MAX_LENGTH, 200);
assert.equal(tools.COMMENT_MAX_LENGTH, 1000);
});
