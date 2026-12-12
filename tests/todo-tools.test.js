"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../todo-tools.js");
const {
normalizeTodos, addTodo, toggleTodo, updateTodo, removeTodo, clearDoneTodos,
sortTodos, filterTodos, todoStats, todosForChapter, extractTodosFromMarkers,
buildQuoteCardSvg, wrapQuoteText, quoteFontSize, escapeXml, QUOTE_THEMES,
} = tools;

const NOW = 1767225600000; // 2026-01-01T00:00:00Z
const DAY = 24 * 60 * 60 * 1000;

function sample() {
return [
{ id: "a", text: "补战斗场面", priority: "high", done: false, chapterId: "c1", createdAt: NOW - 5 * DAY, doneAt: null, tag: "打斗"},
{ id: "b", text: "改错别字", priority: "low", done: false, chapterId: "c2", createdAt: NOW - 1 * DAY, doneAt: null},
{ id: "c", text: "统一人名", priority: "normal", done: true, chapterId: null, createdAt: NOW - 9 * DAY, doneAt: NOW - 2 * DAY},
{ id: "d", text: "Fix TODO list", priority: "high", done: false, chapterId: null, createdAt: NOW - 3 * DAY, doneAt: null, tag: "Meta"},
];
}

/* ---------- 1. normalizeTodos ---------- */

test("normalizeTodos：清洗、补默认值、非法 priority 回 normal", () => {
const out = normalizeTodos([
{ text: " 第一条 ", priority: "HIGH", chapterId: " c1 ", tag: " 伏笔 "},
{ id: 42, text: "第二条", priority: "urgent", done: true, createdAt: NOW - DAY},
{ text: " "},
{ priority: "high"},
null, "字符串", 123,
], { now: NOW});
assert.equal(out.length, 2);
assert.equal(out[0].text, "第一条");
assert.equal(out[0].priority, "high");
assert.equal(out[0].done, false);
assert.equal(out[0].chapterId, "c1");
assert.equal(out[0].tag, "伏笔");
assert.equal(out[0].createdAt, NOW);
assert.equal(out[0].doneAt, null);
assert.ok(out[0].id);
assert.equal(out[1].id, "42");
assert.equal(out[1].priority, "normal");
assert.equal(out[1].doneAt, NOW - DAY); // done 且 doneAt 缺失回退 createdAt
assert.equal(out[1].chapterId, null);
assert.ok(!("tag" in out[1]));
});

test("normalizeTodos：id 去重保留首项，缺 id 生成稳定 id", () => {
const input = [
{ id: "x", text: "首项", createdAt: NOW},
{ id: "x", text: "重复项", createdAt: NOW},
{ text: "无 id", createdAt: NOW},
];
const out = normalizeTodos(input, { now: NOW});
assert.deepEqual(out.map(t => t.text), ["首项", "无 id"]);
const again = normalizeTodos(input, { now: NOW + DAY});
assert.equal(again[1].id, out[1].id); // 同一列表重复清洗 id 稳定
});

test("normalizeTodos：非法入参返回空数组，未完成清 doneAt，兼容字段保留", () => {
for (const bad of [null, undefined, {}, "x", 42]) assert.deepEqual(normalizeTodos(bad), []);
const out = normalizeTodos([
{ id: "a", text: "t", done: false, doneAt: NOW, createdAt: NOW - DAY, custom: 7},
]);
assert.equal(out[0].doneAt, null);
assert.equal(out[0].custom, 7);
});

test("normalizeTodos：不修改入参", () => {
const input = [{ text: " 原样 ", priority: "bad"}];
const snapshot = JSON.stringify(input);
normalizeTodos(input, { now: NOW});
assert.equal(JSON.stringify(input), snapshot);
});

/* ---------- 2. addTodo ---------- */

test("addTodo：成功追加到末尾，now/idGen 可注入", () => {
const res = addTodo(sample(), { text: " 新待办 ", priority: "low", chapterId: "c9", tag: "节奏"},
{ now: NOW, idGen: () => "new-1"});
assert.equal(res.report.ok, true);
assert.deepEqual(res.report.changedIds, ["new-1"]);
assert.equal(res.todos.length, 5);
assert.equal(res.todos[4].id, "new-1"); // 存储顺序追加，展示排序另算
assert.deepEqual(res.todo, {
id: "new-1", text: "新待办", priority: "low", done: false,
chapterId: "c9", createdAt: NOW, doneAt: null, tag: "节奏",
});
});

test("addTodo：text 空白返回原样拷贝与 todo=null", () => {
const input = sample();
for (const bad of [{ text: " "}, {}, null, { text: 123}]) {
const res = addTodo(input, bad, { now: NOW});
assert.equal(res.todo, null);
assert.equal(res.report.ok, false);
assert.deepEqual(res.todos, input);
assert.notEqual(res.todos, input);
assert.notEqual(res.todos[0], input[0]); // 拷贝而非引用
}
});

test("addTodo：id 冲突自动加后缀；非法 todos 按空列表处理", () => {
const res = addTodo(sample(), { text: "撞 id"}, { now: NOW, idGen: () => "a"});
assert.equal(res.todo.id, "a-2");
const res2 = addTodo(null, { text: "第一条"}, { now: NOW});
assert.equal(res2.todos.length, 1);
assert.equal(res2.todo.priority, "normal");
assert.equal(res2.todo.chapterId, null);
});

test("addTodo：不修改入参", () => {
const input = sample();
const snapshot = JSON.stringify(input);
addTodo(input, { text: "x"}, { now: NOW});
assert.equal(JSON.stringify(input), snapshot);
});

/* ---------- 3. toggle / update / remove / clearDone ---------- */

test("toggleTodo：完成写 doneAt，取消完成清 doneAt", () => {
const done = toggleTodo(sample(), "a", { now: NOW});
assert.equal(done.report.ok, true);
assert.deepEqual(done.report.changedIds, ["a"]);
const a = done.todos.find(t => t.id === "a");
assert.equal(a.done, true);
assert.equal(a.doneAt, NOW);

const reopened = toggleTodo(done.todos, "a", { now: NOW + DAY});
const a2 = reopened.todos.find(t => t.id === "a");
assert.equal(a2.done, false);
assert.equal(a2.doneAt, null);
});

test("toggleTodo / removeTodo：找不到 id 时 ok=false 且不改数据", () => {
for (const fn of [toggleTodo, removeTodo]) {
const res = fn(sample(), "不存在", { now: NOW});
assert.equal(res.report.ok, false);
assert.deepEqual(res.report.changedIds, []);
assert.equal(res.todos.length, 4);
}
assert.equal(toggleTodo(null, "a").report.ok, false);
assert.deepEqual(toggleTodo(null, "a").todos, []);
});

test("updateTodo：只允许 text/priority/chapterId/tag", () => {
const res = updateTodo(sample(), "a", {
text: "补高潮战斗", priority: "low", chapterId: null, tag: "",
id: "hacked", done: true, createdAt: 1, doneAt: 1,
});
assert.equal(res.report.ok, true);
assert.deepEqual(res.report.changedIds, ["a"]);
const a = res.todos.find(t => t.id === "a");
assert.equal(a.text, "补高潮战斗");
assert.equal(a.priority, "low");
assert.equal(a.chapterId, null);
assert.ok(!("tag" in a));
assert.equal(a.done, false);
assert.equal(a.createdAt, NOW - 5 * DAY);
});

test("updateTodo：text 空白拒绝；priority 非法忽略；无变化 changedIds 为空", () => {
const blank = updateTodo(sample(), "a", { text: " ", priority: "low"});
assert.equal(blank.report.ok, false);
assert.equal(blank.todos.find(t => t.id === "a").priority, "high");

const badPriority = updateTodo(sample(), "a", { priority: "urgent", tag: "新标签"});
assert.equal(badPriority.todos.find(t => t.id === "a").priority, "high");
assert.equal(badPriority.todos.find(t => t.id === "a").tag, "新标签");

const same = updateTodo(sample(), "a", { text: "补战斗场面"});
assert.equal(same.report.ok, true);
assert.deepEqual(same.report.changedIds, []);

assert.equal(updateTodo(sample(), "nope", { text: "x"}).report.ok, false);
assert.equal(updateTodo(sample(), "a", null).report.ok, false);
});

test("removeTodo / clearDoneTodos", () => {
const removed = removeTodo(sample(), "b");
assert.deepEqual(removed.todos.map(t => t.id), ["a", "c", "d"]);
assert.deepEqual(removed.report.changedIds, ["b"]);

const cleared = clearDoneTodos(sample());
assert.deepEqual(cleared.todos.map(t => t.id), ["a", "b", "d"]);
assert.deepEqual(cleared.report.changedIds, ["c"]);

const none = clearDoneTodos(cleared.todos);
assert.equal(none.report.ok, true);
assert.deepEqual(none.report.changedIds, []);
assert.deepEqual(clearDoneTodos(null).todos, []);
});

test("增删改不修改入参", () => {
const input = sample();
const snapshot = JSON.stringify(input);
toggleTodo(input, "a", { now: NOW});
updateTodo(input, "a", { text: "改"});
removeTodo(input, "a");
clearDoneTodos(input);
assert.equal(JSON.stringify(input), snapshot);
});

/* ---------- 4. sortTodos ---------- */

test("sortTodos：未完成优先（优先级高→低、同级旧→新），已完成在后 doneAt 新→旧", () => {
const input = [
{ id: "done-old", text: "旧完成", done: true, createdAt: NOW - 10 * DAY, doneAt: NOW - 8 * DAY},
{ id: "low", text: "低", priority: "low", createdAt: NOW - 9 * DAY},
{ id: "high-new", text: "高新", priority: "high", createdAt: NOW - 1 * DAY},
{ id: "done-new", text: "新完成", done: true, createdAt: NOW - 6 * DAY, doneAt: NOW - 1 * DAY},
{ id: "high-old", text: "高旧", priority: "high", createdAt: NOW - 4 * DAY},
{ id: "normal", text: "普通", priority: "normal", createdAt: NOW - 7 * DAY},
];
assert.deepEqual(sortTodos(input).map(t => t.id),
["high-old", "high-new", "normal", "low", "done-new", "done-old"]);
// openOrder=newest 时同级新→旧
assert.deepEqual(sortTodos(input, { openOrder: "newest"}).map(t => t.id).slice(0, 2),
["high-new", "high-old"]);
});

test("sortTodos：同键保持原顺序（稳定），不改入参，非法入参返回 []", () => {
const input = ["1", "2", "3"].map(id => ({
id, text: "t" + id, priority: "normal", createdAt: NOW,
}));
assert.deepEqual(sortTodos(input).map(t => t.id), ["1", "2", "3"]);
const snapshot = JSON.stringify(input);
sortTodos(input);
assert.equal(JSON.stringify(input), snapshot);
assert.deepEqual(sortTodos(null), []);
});

/* ---------- 5. filterTodos / todosForChapter ---------- */

test("filterTodos：status/priority/chapterId/keyword/tag 组合过滤", () => {
const list = sample();
assert.deepEqual(filterTodos(list, {}).map(t => t.id), ["a", "b", "c", "d"]);
assert.deepEqual(filterTodos(list, { status: "open"}).map(t => t.id), ["a", "b", "d"]);
assert.deepEqual(filterTodos(list, { status: "done"}).map(t => t.id), ["c"]);
assert.deepEqual(filterTodos(list, { status: "乱写"}).map(t => t.id), ["a", "b", "c", "d"]);
assert.deepEqual(filterTodos(list, { priority: "high"}).map(t => t.id), ["a", "d"]);
assert.deepEqual(filterTodos(list, { chapterId: "c1"}).map(t => t.id), ["a"]);
assert.deepEqual(filterTodos(list, { chapterId: null}).map(t => t.id), ["c", "d"]);
// keyword 大小写不敏感，且能命中 tag
assert.deepEqual(filterTodos(list, { keyword: "todo"}).map(t => t.id), ["d"]);
assert.deepEqual(filterTodos(list, { keyword: "META"}).map(t => t.id), ["d"]);
assert.deepEqual(filterTodos(list, { tag: "meta"}).map(t => t.id), ["d"]);
assert.deepEqual(filterTodos(list, { tag: "打"}).map(t => t.id), []); // tag 精确匹配
// 组合：与关系
assert.deepEqual(
filterTodos(list, { status: "open", priority: "high", keyword: "战斗"}).map(t => t.id),
["a"]);
assert.deepEqual(filterTodos(null, { status: "open"}), []);
assert.deepEqual(filterTodos(list, null).length, 4);
});

test("todosForChapter：只取该章且已排序，非法 chapterId 返回 []", () => {
const list = sample().concat([
{ id: "e", text: "同章低优先级", priority: "low", chapterId: "c1", createdAt: NOW - 8 * DAY},
]);
assert.deepEqual(todosForChapter(list, "c1").map(t => t.id), ["a", "e"]);
assert.deepEqual(todosForChapter(list, null), []);
assert.deepEqual(todosForChapter(list, " "), []);
assert.deepEqual(todosForChapter(null, "c1"), []);
});

/* ---------- 6. todoStats ---------- */

test("todoStats：总数/完成率/各优先级未完成/关联数/最久未完成", () => {
const stats = todoStats(sample(), null, { now: NOW});
assert.equal(stats.total, 4);
assert.equal(stats.open, 3);
assert.equal(stats.done, 1);
assert.equal(stats.completionRate, 0.25);
assert.equal(stats.completionPercent, 25);
assert.deepEqual(stats.openByPriority, { high: 2, normal: 0, low: 1});
assert.deepEqual(stats.totalByPriority, { high: 2, normal: 1, low: 1});
assert.equal(stats.linkedCount, 2);
assert.equal(stats.unlinkedCount, 2);
assert.equal(stats.oldestOpen.todo.id, "a");
assert.equal(stats.oldestOpen.days, 5);
assert.equal(stats.oldestOpenTodo.id, "a");
assert.equal(stats.oldestOpenDays, 5);
});

test("todoStats：孤儿待办需传 chapters，未传时 orphanCount 为 null", () => {
const chapters = [
{ id: "c1", title: "第一章"},
{ id: "c2", title: "第二章", trashed: true},
];
const stats = todoStats(sample(), chapters, { now: NOW});
assert.equal(stats.orphanChecked, true);
assert.equal(stats.orphanCount, 1); // b 关联的 c2 已进回收站
assert.deepEqual(stats.orphans.map(t => t.id), ["b"]);

const unchecked = todoStats(sample(), null, { now: NOW});
assert.equal(unchecked.orphanChecked, false);
assert.equal(unchecked.orphanCount, null);
assert.deepEqual(unchecked.orphans, []);

// 空章节数组也算传了：所有关联待办都是孤儿；options 形式亦可
assert.equal(todoStats(sample(), [], { now: NOW}).orphanCount, 2);
assert.equal(todoStats(sample(), { chapters, now: NOW}).orphanCount, 1);
});

test("todoStats：空/非法入参", () => {
const stats = todoStats(null, null, { now: NOW});
assert.equal(stats.total, 0);
assert.equal(stats.completionRate, 0);
assert.equal(stats.oldestOpen, null);
assert.equal(stats.oldestOpenDays, null);
const allDone = todoStats([{ id: "x", text: "t", done: true, createdAt: NOW - DAY}], null, { now: NOW});
assert.equal(allDone.completionPercent, 100);
assert.equal(allDone.oldestOpen, null);
});

/* ---------- 7. extractTodosFromMarkers ---------- */

function markerChapters() {
return [
{
id: "c1", title: "第一章",
content: [
"他推开门，TODO：补充推门时的心理描写。",
"\u3010待改\u3011把战斗场面写得更激烈",
"这里先\u3010待补：师父的来历\u3011后面再说。",
"待查：这句引文出处是否准确；下一句是正文。",
"普通正文一行，没有标记。",
"\u3010系统提示\u3011获得经验值一百。",
].join("\n"),
},
{
id: "c2", title: "第二章",
content: "FIXME 这里的时间线对不上\n他喊道：XXX\n此处省略三百字",
},
{ id: "c3", title: "回收站章", trashed: true, content: "TODO 不该出现"},
];
}

test("extractTodosFromMarkers：识别 TODO/方括号待改/待查/FIXME 等并取同行文字", () => {
const drafts = extractTodosFromMarkers(markerChapters());
assert.deepEqual(drafts.map(d => d.text), [
"补充推门时的心理描写",
"把战斗场面写得更激烈",
"师父的来历",
"这句引文出处是否准确",
"这里的时间线对不上",
"补齐此处占位内容",
"补齐此处省略的内容：三百字",
]);
assert.equal(drafts[0].chapterId, "c1");
assert.equal(drafts[0].chapterIndex, 0);
assert.equal(drafts[0].chapterTitle, "第一章");
assert.equal(drafts[0].marker, "TODO");
assert.equal(drafts[1].marker, "\u3010待改\u3011");
assert.equal(drafts[4].chapterIndex, 1);
assert.equal(drafts[4].priority, "high"); // FIXME 建议高优先级
assert.equal(drafts[0].priority, "normal");
// 系统提示括号不算标记、回收站章跳过
assert.ok(!drafts.some(d => d.text.includes("不该出现") || d.text.includes("经验值")));
});

test("extractTodosFromMarkers：existingTodos 去重、结果内去重、limit", () => {
const existing = [{ id: "t1", text: "补充推门时的心理描写", chapterId: "c1"}];
const drafts = extractTodosFromMarkers(markerChapters(), { existingTodos: existing});
assert.ok(!drafts.some(d => d.text === "补充推门时的心理描写"));
assert.equal(drafts.length, 6);

const dup = extractTodosFromMarkers([
{ id: "c1", title: "章", content: "TODO 同一件事\nTODO 同一件事"},
]);
assert.equal(dup.length, 1);

assert.equal(extractTodosFromMarkers(markerChapters(), { limit: 2}).length, 2);
// 同 text 不同章节不算重复
const twoChapters = extractTodosFromMarkers([
{ id: "c1", title: "一", content: "TODO 同一件事"},
{ id: "c2", title: "二", content: "TODO 同一件事"},
]);
assert.equal(twoChapters.length, 2);
});

test("extractTodosFromMarkers：标记后无文字用兜底文案，text 截断 100 字", () => {
const drafts = extractTodosFromMarkers([
{ id: "c1", title: "章", content: "待补\n\u3010待\u3011\nTODO：" + "长".repeat(150)},
]);
assert.equal(drafts[0].text, "待补此处内容");
assert.equal(drafts[1].text, "处理此处修订标记");
assert.equal(Array.from(drafts[2].text).length, 100);
assert.ok(drafts[2].text.endsWith("…"));
});

test("extractTodosFromMarkers：XXXL 不误报、novel 对象入参、非法入参", () => {
assert.deepEqual(extractTodosFromMarkers([
{ id: "c1", title: "章", content: "他穿着 XXXL 的外套。"},
]), []);
const fromNovel = extractTodosFromMarkers({ chapters: markerChapters()});
assert.equal(fromNovel.length, 7);
for (const bad of [null, undefined, "x", 42, {}]) {
assert.deepEqual(extractTodosFromMarkers(bad), []);
}
assert.deepEqual(extractTodosFromMarkers([null, { id: "c"}, { content: 123}]), []);
});

test("extractTodosFromMarkers：草案可直接喂给 addTodo", () => {
const draft = extractTodosFromMarkers(markerChapters())[0];
const res = addTodo([], draft, { now: NOW});
assert.equal(res.report.ok, true);
assert.equal(res.todo.chapterId, "c1");
});

/* ---------- 8. 金句卡 SVG ---------- */

test("wrapQuoteText：按宽度折行，标点不出现在行首", () => {
// 每行 5 个全角字：第 6 字是句号，必须挤入上一行而非另起一行
const lines = wrapQuoteText("一二三四五。六七八九十", 5);
assert.deepEqual(lines, ["一二三四五。", "六七八九十"]);
for (const line of lines) assert.ok(!"，。！？；：、）」』".includes(line[0]));

const punct = wrapQuoteText("春风又绿江南岸，明月何时照我还。", 7);
for (const line of punct) assert.ok(!"，。！？；：、）」』".includes(line[0]), line);
assert.equal(punct.join(""), "春风又绿江南岸，明月何时照我还。");
});

test("wrapQuoteText：开括号不孤悬行尾，英文单词不拆，保留手动换行", () => {
const bracket = wrapQuoteText("他说（悄悄话）然后离开", 4);
for (const line of bracket) assert.ok(!line.endsWith("（"), line);
const english = wrapQuoteText("hello brave new world", 8);
assert.ok(english.every(l =>!/hell$|brav$/.test(l)), english.join("|"));
assert.deepEqual(wrapQuoteText("第一行\n第二行", 20), ["第一行", "第二行"]);
assert.deepEqual(wrapQuoteText("", 10), []);
assert.deepEqual(wrapQuoteText(null, 10), []);
});

test("quoteFontSize：短句大字、长句小字，有上下限", () => {
const short = quoteFontSize("山外有山", 1080, 1350);
const medium = quoteFontSize("这是一句不长不短的金句，用来测试字号是否适中。", 1080, 1350);
const long = quoteFontSize("长".repeat(200), 1080, 1350);
assert.ok(short.fontSize > medium.fontSize, short.fontSize + ">" + medium.fontSize);
assert.ok(medium.fontSize > long.fontSize);
assert.ok(short.fontSize <= 88);
assert.ok(long.fontSize >= 26);
// 横版矮卡：行数受高度约束
const wide = quoteFontSize("长".repeat(300), 1200, 630);
assert.ok(wide.lines.length * wide.lineHeight <= 630);
});

test("buildQuoteCardSvg：默认 1080x1350、含正文/书名/作者/装饰引号", () => {
const svg = buildQuoteCardSvg({ text: "山外有山，人外有人。", bookTitle: "江湖夜雨", author: "某作者"});
assert.ok(svg.startsWith("<svg"));
assert.ok(svg.includes('width="1080"'));
assert.ok(svg.includes('height="1350"'));
assert.ok(svg.includes('data-theme="paper"'));
assert.ok(svg.includes("山外有山，人外有人。"));
assert.ok(svg.includes("《江湖夜雨》 · 某作者"));
assert.ok(svg.includes("“"));
assert.ok(svg.trimEnd().endsWith("</svg>"));
});

test("buildQuoteCardSvg：四套主题配色不同，非法主题回 paper", () => {
const seen = new Set();
for (const name of ["paper", "night", "sakura", "ink"]) {
const svg = buildQuoteCardSvg({ text: "测试金句", theme: name});
assert.ok(svg.includes('data-theme="' + name + '"'));
assert.ok(svg.includes(QUOTE_THEMES[name].text));
assert.ok(svg.includes(QUOTE_THEMES[name].bgFrom));
seen.add(QUOTE_THEMES[name].bgFrom + QUOTE_THEMES[name].text);
}
assert.equal(seen.size, 4);
assert.ok(buildQuoteCardSvg({ text: "x", theme: "neon"}).includes('data-theme="paper"'));
assert.ok(buildQuoteCardSvg({ text: "x", theme: "__proto__"}).includes('data-theme="paper"'));
});

test("buildQuoteCardSvg：XML 转义，防注入", () => {
const svg = buildQuoteCardSvg({
text: '<script>alert("x")</script> & 朋友',
bookTitle: '"><img src=x>',
author: "A&B",
});
assert.ok(!svg.includes("<script>"));
assert.ok(!svg.includes("<img"));
assert.ok(svg.includes("&lt;script&gt;"));
assert.ok(svg.includes("&amp;"));
assert.equal(escapeXml('<a href="x">\'&\'</a>'),
"&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;");
assert.equal(escapeXml(null), "");
});

test("buildQuoteCardSvg：自定义尺寸钳制、空文本占位、长文本多行且不溢出", () => {
const wide = buildQuoteCardSvg({ text: "横版金句", width: 1200, height: 630});
assert.ok(wide.includes('width="1200"') && wide.includes('height="630"'));
const clamped = buildQuoteCardSvg({ text: "x", width: 99999, height: 1});
assert.ok(clamped.includes('width="2400"') && clamped.includes('height="320"'));
assert.ok(buildQuoteCardSvg({}).includes("（暂无金句）"));
assert.ok(buildQuoteCardSvg(null).includes("（暂无金句）"));

const longText = "少年提剑下山去，江湖夜雨十年灯。".repeat(6);
const svg = buildQuoteCardSvg({ text: longText, bookTitle: "江湖夜雨"});
const lines = Number(svg.match(/data-lines="(\d+)"/)[1]);
assert.ok(lines > 1);
// 每一行都不以标点开头
const tspans = [...svg.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map(m => m[1]);
assert.equal(tspans.length, lines);
for (const line of tspans) assert.ok(!"，。！？；：、）」』".includes(line[0]), line);
});

test("buildQuoteCardSvg：短句字号大于长句（data-font-size）", () => {
const short = Number(buildQuoteCardSvg({ text: "山外有山"}).match(/data-font-size="(\d+)"/)[1]);
const long = Number(buildQuoteCardSvg({ text: "长".repeat(180)}).match(/data-font-size="(\d+)"/)[1]);
assert.ok(short > long, short + ">" + long);
});

/* ---------- 9. 导出形状 ---------- */

test("导出 API 齐全", () => {
for (const name of [
"normalizeTodos", "addTodo", "toggleTodo", "updateTodo", "removeTodo",
"clearDoneTodos", "sortTodos", "filterTodos", "todoStats", "todosForChapter",
"extractTodosFromMarkers", "buildQuoteCardSvg", "wrapQuoteText",
"quoteFontSize", "escapeXml",
]) assert.equal(typeof tools[name], "function", name);
assert.deepEqual(tools.PRIORITIES, ["high", "normal", "low"]);
});
