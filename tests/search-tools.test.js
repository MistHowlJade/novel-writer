"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../search-tools.js");

const {
  searchBook,
  searchNotes,
  replacePreview,
  highlightSegments,
  pushSearchHistory,
  clearSearchHistory,
  SEARCH_LIMITS
} = tools;

/* ---------- 测试数据 ---------- */

function book() {
  return [
    { title: "第一章 青云初现", content: "沈青登上青云宗，青云缭绕。林晚在山下等他。", outline: "沈青入门", summary: "初入宗门" },
    { title: "第二章 夜话", content: "林晚说起江南的雨，沈青静静听着。", outline: "夜谈往事", summary: "江南回忆" },
    { title: "已删章 青云", content: "青云青云，不该出现。", trashed: true },
    { title: "第三章 决战", content: "剑光如雪，青云宗上下震动。" }
  ];
}

const NOTES = [
  { id: "n1", type: "人物", title: "沈青", content: "青云宗弟子，性格沉稳。" },
  { id: "n2", type: "人物", title: "林晚", content: "出身江南，擅长剑法。" },
  { id: "n3", type: "世界观", title: "青云宗", content: "天下第一宗门，位于青云山。" }
];

/* ---------- searchBook：子串与字段 ---------- */

test("searchBook 子串搜索：命中、书序、chapterIndex 为原下标、跳过回收站", () => {
  const r = searchBook(book(), "青云");
  assert.equal(r.error, undefined);
  assert.equal(r.truncated, false);
  // 第一章标题 1 + 正文 2（青云宗、青云缭绕），第三章正文 1；已删章不计。
  assert.equal(r.totalHits, 4);
  assert.equal(r.chapterCount, 2);
  assert.deepEqual(r.results.map(x => x.chapterIndex), [0, 3]);
  assert.equal(r.results[0].chapterTitle, "第一章 青云初现");
  assert.equal(r.results[0].hits[0].field, "title");
  assert.equal(r.results[0].hits.filter(h => h.field === "content").length, 2);
  const hit = r.results[0].hits[1];
  assert.equal(hit.match, "青云");
  assert.equal(book()[0].content.slice(hit.index, hit.index + 2), "青云");
  assert.equal(hit.keyword, "青云");
});

test("searchBook includeTitle=false 只搜正文", () => {
  const r = searchBook(book(), "青云", { includeTitle: false });
  assert.equal(r.totalHits, 3);
  assert.ok(r.results.every(x => x.hits.every(h => h.field === "content")));
});

test("searchBook 章纲/摘要默认不搜，includeOutline=true 时纳入", () => {
  assert.equal(searchBook(book(), "入门").totalHits, 0);
  const r = searchBook(book(), "入门", { includeOutline: true });
  assert.equal(r.totalHits, 1);
  assert.equal(r.results[0].hits[0].field, "outline");
  const s = searchBook(book(), "江南回忆", { includeOutline: true });
  assert.equal(s.results[0].hits[0].field, "summary");
  // includeSummary 可单独关闭摘要、保留章纲。
  assert.equal(searchBook(book(), "江南回忆", { includeOutline: true, includeSummary: false }).totalHits, 0);
});

test("searchBook 上下文截取：contextLength 生效且不越界", () => {
  const chapters = [{ title: "章", content: "0123456789目标ABCDEFGHIJ" }];
  const r = searchBook(chapters, "目标", { contextLength: 3 });
  assert.equal(r.results[0].hits[0].before, "789");
  assert.equal(r.results[0].hits[0].after, "ABC");
  const edge = searchBook([{ title: "目标", content: "目标在开头" }], "目标", { contextLength: 30 });
  assert.equal(edge.results[0].hits[0].before, "");
  assert.equal(searchBook(chapters, "目标", { contextLength: 0 }).results[0].hits[0].before, "");
});

/* ---------- searchBook：多关键词 and / or ---------- */

test("searchBook 多关键词默认 and：章节级与，命中按词列出", () => {
  const r = searchBook(book(), "沈青 林晚");
  // 第一、二章都同时出现两词；第三章两词皆无。
  assert.deepEqual(r.results.map(x => x.chapterIndex), [0, 1]);
  const keywords = new Set(r.results[0].hits.map(h => h.keyword));
  assert.deepEqual([...keywords].sort(), ["林晚", "沈青"]);
  // and 要求同章齐全：一词只在另一章出现时整章排除。
  assert.equal(searchBook(book(), "沈青 决战").totalHits, 0);
});

test("searchBook 多关键词 or：任一命中即入选", () => {
  const r = searchBook(book(), "沈青 决战", { mode: "or" });
  assert.deepEqual(r.results.map(x => x.chapterIndex), [0, 1, 3]);
  assert.ok(r.results[2].hits.some(h => h.keyword === "决战" && h.field === "title"));
});

test("searchBook 多关键词去重且 and 可跨字段满足（标题一词、正文一词）", () => {
  const r = searchBook(book(), "决战 决战 剑光");
  assert.equal(r.chapterCount, 1);
  assert.equal(r.results[0].chapterIndex, 3);
  assert.equal(r.totalHits, 2); // 决战（标题）+ 剑光（正文），重复词不重复计数
});

/* ---------- searchBook：正则 ---------- */

test("searchBook 正则搜索", () => {
  const r = searchBook(book(), "青云(宗|山)?", { regex: true });
  assert.ok(r.totalHits >= 3);
  assert.ok(r.results[0].hits.some(h => h.match === "青云宗"));
  assert.equal(r.results[0].hits[0].keyword, undefined);
  const digits = searchBook([{ title: "第12章", content: "共345字" }], "\\d+", { regex: true });
  assert.deepEqual(digits.results[0].hits.map(h => h.match), ["12", "345"]);
});

test("searchBook 非法正则返回 error 不抛错", () => {
  const r = searchBook(book(), "([", { regex: true });
  assert.equal(r.error, "正则表达式无效");
  assert.deepEqual(r.results, []);
  assert.equal(r.totalHits, 0);
});

test("searchBook 高风险正则（嵌套量词）被拒绝而非卡死", () => {
  const evil = [{ title: "章", content: "a".repeat(50) + "!" }];
  const r = searchBook(evil, "(a+)+$", { regex: true });
  assert.equal(r.error, "正则表达式过于复杂");
  assert.deepEqual(r.results, []);
  // 普通量词与分组不受影响。
  assert.equal(searchBook(evil, "a{10,}", { regex: true }).totalHits, 1);
  assert.equal(searchBook([{ title: "章", content: "ababab" }], "(ab)+", { regex: true }).totalHits, 1);
});

test("searchBook 正则超长 query 被拒绝", () => {
  const r = searchBook(book(), "a".repeat(SEARCH_LIMITS.maxRegexLength + 1), { regex: true });
  assert.equal(r.error, "正则表达式过长");
});

test("searchBook 正则超长正文只扫描上限内并标记 truncated", () => {
  const long = "字".repeat(SEARCH_LIMITS.maxRegexTextLength + 100) + "目标";
  const r = searchBook([{ title: "章", content: long }], "目标", { regex: true });
  assert.equal(r.totalHits, 0); // 目标在扫描上限之外
  const head = searchBook([{ title: "章", content: "目标" + long }], "目标", { regex: true });
  assert.equal(head.totalHits, 1);
  assert.equal(head.truncated, true);
});

/* ---------- 大小写与整词 ---------- */

test("英文大小写：默认不敏感，caseSensitive=true 时敏感", () => {
  const chapters = [{ title: "Hello", content: "hello HELLO HeLLo" }];
  assert.equal(searchBook(chapters, "hello").totalHits, 4);
  const strict = searchBook(chapters, "hello", { caseSensitive: true });
  assert.equal(strict.totalHits, 1);
  assert.equal(strict.results[0].hits[0].match, "hello");
  // 正则模式同样遵循。
  assert.equal(searchBook(chapters, "h.llo", { regex: true, caseSensitive: true }).totalHits, 1);
});

test("wholeWord 英文整词边界，中文不受影响", () => {
  const chapters = [{ title: "章", content: "cat cats scatter cat. 猫猫狗狗" }];
  assert.equal(searchBook(chapters, "cat").totalHits, 4);
  assert.equal(searchBook(chapters, "cat", { wholeWord: true }).totalHits, 2);
  assert.equal(searchBook(chapters, "猫猫", { wholeWord: true }).totalHits, 1);
  assert.equal(searchBook(chapters, "c.t", { regex: true, wholeWord: true }).totalHits, 2);
});

/* ---------- 命中上限与 truncated ---------- */

test("maxHitsPerChapter 截断单章并标记 truncated", () => {
  const chapters = [{ title: "章", content: "青云".repeat(10) }];
  const r = searchBook(chapters, "青云", { maxHitsPerChapter: 3 });
  assert.equal(r.totalHits, 3);
  assert.equal(r.results[0].hits.length, 3);
  assert.equal(r.truncated, true);
  // 刚好等于上限不算截断。
  const exact = searchBook([{ title: "章", content: "青云".repeat(3) }], "青云", { maxHitsPerChapter: 3 });
  assert.equal(exact.truncated, false);
});

test("maxTotalHits 截断全书并标记 truncated", () => {
  const chapters = [
    { title: "一", content: "青云".repeat(4) },
    { title: "二", content: "青云".repeat(4) }
  ];
  const r = searchBook(chapters, "青云", { maxTotalHits: 5 });
  assert.equal(r.totalHits, 5);
  assert.deepEqual(r.results.map(x => x.hits.length), [4, 1]);
  assert.equal(r.truncated, true);
  const exact = searchBook(chapters, "青云", { maxTotalHits: 8 });
  assert.equal(exact.truncated, false);
});

/* ---------- searchNotes ---------- */

test("searchNotes 标题+正文+类型搜索", () => {
  const r = searchNotes(NOTES, "青云宗");
  assert.deepEqual(r.map(x => x.noteId), ["n1", "n3"]);
  assert.equal(r[0].title, "沈青");
  assert.equal(r[0].type, "人物");
  assert.equal(r[0].hits[0].field, "content");
  assert.equal(r[1].hits[0].field, "title");
  // 类型字段可被搜到。
  const byType = searchNotes(NOTES, "世界观");
  assert.equal(byType.length, 1);
  assert.equal(byType[0].hits[0].field, "type");
});

test("searchNotes 多词 and 为设定卡级与，or 放宽；正则与非法正则", () => {
  assert.deepEqual(searchNotes(NOTES, "沈青 青云宗").map(x => x.noteId), ["n1"]);
  assert.deepEqual(searchNotes(NOTES, "沈青 青云宗", { mode: "or" }).map(x => x.noteId), ["n1", "n3"]);
  assert.equal(searchNotes(NOTES, "青云.", { regex: true }).length, 2);
  assert.deepEqual(searchNotes(NOTES, "([", { regex: true }), []);
  assert.deepEqual(searchNotes(NOTES, ""), []);
});

/* ---------- replacePreview ---------- */

test("replacePreview 计数、字数变化与示例，不改数据、跳过回收站", () => {
  const chapters = book();
  const snapshot = JSON.stringify(chapters);
  const r = replacePreview(chapters, "青云", "白云山");
  // 只预览正文：第一章 2 处、第三章 1 处；标题与已删章不计。
  assert.equal(r.totalHits, 3);
  assert.equal(r.chapterCount, 2);
  assert.deepEqual(r.chapters.map(c => [c.chapterIndex, c.hits]), [[0, 2], [3, 1]]);
  // 每处 2 字 -> 3 字，第一章多 2 字，第三章多 1 字。
  assert.equal(r.chapters[0].wordDelta, 2);
  assert.equal(r.chapters[1].wordDelta, 1);
  assert.ok(r.chapters[0].sample.before.includes("青云"));
  assert.ok(r.chapters[0].sample.after.includes("白云山"));
  assert.ok(!r.chapters[0].sample.after.includes("青云宗"));
  assert.equal(JSON.stringify(chapters), snapshot);
});

test("replacePreview 字数变化按去空白口径，删除替换为负数", () => {
  const chapters = [{ title: "章", content: "他 说 青 云 话" }];
  const r = replacePreview(chapters, "青 云", "");
  assert.equal(r.totalHits, 1);
  assert.equal(r.chapters[0].wordDelta, -2);
  // 替换串带空格时空格不计字数。
  const spaced = replacePreview([{ title: "章", content: "青云" }], "青云", "白 云 山");
  assert.equal(spaced.chapters[0].wordDelta, 1);
});

test("replacePreview 正则与分组展开、大小写与整词", () => {
  const chapters = [{ title: "章", content: "第12章与第3章" }];
  const r = replacePreview(chapters, "第(\\d+)章", "第[$1]回", { regex: true });
  assert.equal(r.totalHits, 2);
  assert.ok(r.chapters[0].sample.after.includes("第[12]回"));
  assert.equal(r.chapters[0].wordDelta, 4); // 每处多 [ ] 两字
  const en = [{ title: "章", content: "Cat cats cat" }];
  assert.equal(replacePreview(en, "cat", "dog").totalHits, 3);
  assert.equal(replacePreview(en, "cat", "dog", { wholeWord: true }).totalHits, 2);
  assert.equal(replacePreview(en, "cat", "dog", { caseSensitive: true }).totalHits, 2);
});

test("replacePreview 字面量模式 $ 不展开；空 find 与非法正则", () => {
  const r = replacePreview([{ title: "章", content: "青云" }], "青云", "$1");
  assert.ok(r.chapters[0].sample.after.includes("$1"));
  assert.deepEqual(replacePreview(book(), "", "x"), { totalHits: 0, chapterCount: 0, truncated: false, chapters: [] });
  const bad = replacePreview(book(), "([", "x", { regex: true });
  assert.equal(bad.error, "正则表达式无效");
  assert.deepEqual(bad.chapters, []);
});

/* ---------- highlightSegments ---------- */

test("highlightSegments 分段且拼接还原原文", () => {
  const text = "沈青登上青云宗，青云缭绕。";
  const segs = highlightSegments(text, "青云");
  assert.equal(segs.map(s => s.text).join(""), text);
  assert.deepEqual(segs.filter(s => s.hit).map(s => s.text), ["青云", "青云"]);
  assert.deepEqual(segs[0], { text: "沈青登上", hit: false });
});

test("highlightSegments 多关键词并集与重叠合并", () => {
  const text = "青云宗下沈青来";
  const segs = highlightSegments(text, "青云 青云宗 沈青");
  assert.equal(segs.map(s => s.text).join(""), text);
  // 青云 与 青云宗 重叠，合并为一整段高亮。
  assert.deepEqual(segs.filter(s => s.hit).map(s => s.text), ["青云宗", "沈青"]);
});

test("highlightSegments 正则、大小写、整词", () => {
  const segs = highlightSegments("a12b345c", "\\d+", { regex: true });
  assert.deepEqual(segs.filter(s => s.hit).map(s => s.text), ["12", "345"]);
  assert.equal(segs.map(s => s.text).join(""), "a12b345c");
  assert.deepEqual(highlightSegments("Hello hello", "hello").filter(s => s.hit).length, 2);
  assert.deepEqual(highlightSegments("Hello hello", "hello", { caseSensitive: true }).filter(s => s.hit).length, 1);
  assert.deepEqual(highlightSegments("cat cats", "cat", { wholeWord: true }).filter(s => s.hit).length, 1);
});

test("highlightSegments 空查询/无命中/非法正则/零宽正则", () => {
  assert.deepEqual(highlightSegments("abc", ""), [{ text: "abc", hit: false }]);
  assert.deepEqual(highlightSegments("abc", "xyz"), [{ text: "abc", hit: false }]);
  assert.deepEqual(highlightSegments("abc", "([", { regex: true }), [{ text: "abc", hit: false }]);
  assert.deepEqual(highlightSegments("", "a"), []);
  const zero = highlightSegments("abc", "x*", { regex: true });
  assert.equal(zero.map(s => s.text).join(""), "abc");
  assert.ok(zero.every(s => !s.hit));
});

/* ---------- 搜索历史 ---------- */

test("pushSearchHistory 去重置顶与截断，不改入参", () => {
  const history = ["林晚", "青云", "沈青"];
  const next = pushSearchHistory(history, "青云");
  assert.deepEqual(next, ["青云", "林晚", "沈青"]);
  assert.deepEqual(history, ["林晚", "青云", "沈青"]);
  assert.deepEqual(pushSearchHistory(history, "新词", 2), ["新词", "林晚"]);
  assert.deepEqual(pushSearchHistory([], "  青云  "), ["青云"]);
  assert.deepEqual(pushSearchHistory(history, "   "), history);
  assert.deepEqual(pushSearchHistory(null, "青云"), ["青云"]);
  assert.deepEqual(pushSearchHistory(["a", "a", 1, ""], "b"), ["b", "a"]);
  assert.deepEqual(clearSearchHistory(), []);
});

/* ---------- 空与非法入参、入参不变 ---------- */

test("空 query 返回空结果", () => {
  for (const q of ["", "   ", null, undefined]) {
    assert.deepEqual(searchBook(book(), q), { totalHits: 0, chapterCount: 0, truncated: false, results: [] });
    assert.deepEqual(searchNotes(NOTES, q), []);
  }
});

test("非法入参容忍不抛错", () => {
  assert.deepEqual(searchBook(null, "青云").results, []);
  assert.deepEqual(searchBook("不是数组", "青云").results, []);
  assert.deepEqual(searchBook([null, 42, { trashed: true, title: "青云", content: "青云" }], "青云").results, []);
  assert.deepEqual(searchNotes(null, "青云"), []);
  assert.deepEqual(searchNotes([null, { title: "青云" }], "青云").length, 1);
  assert.equal(searchNotes([{ title: "青云" }], "青云")[0].noteId, null);
  assert.deepEqual(replacePreview(null, "a", "b").chapters, []);
  assert.deepEqual(highlightSegments(null, "a"), []);
  // 非法 options 回落默认值。
  assert.ok(searchBook(book(), "青云", "oops").totalHits > 0);
  assert.ok(searchBook(book(), "青云", { contextLength: "x", maxTotalHits: NaN }).totalHits > 0);
});

test("入参不变：searchBook / searchNotes / highlightSegments 不修改入参", () => {
  const chapters = book();
  const notes = JSON.parse(JSON.stringify(NOTES));
  const before = JSON.stringify({ chapters, notes });
  searchBook(chapters, "沈青 林晚", { includeOutline: true });
  searchBook(chapters, "青云.", { regex: true });
  searchNotes(notes, "青云");
  highlightSegments(chapters[0].content, "青云");
  assert.equal(JSON.stringify({ chapters, notes }), before);
});
