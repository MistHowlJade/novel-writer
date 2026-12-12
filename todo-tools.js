"use strict";
/*
* 墨间 · 修订待办与金句卡数据层（todo-tools）
* 浏览器中挂到 window.MojianTodoTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络，也不依赖其它 *-tools 模块。
* 所有函数只读入参、不修改入参；非法入参容忍处理、不抛错。
*
* 数据模型（存 novel.todos 数组，字段均可缺省，兼容旧数据）：
* todo = { id, text, priority: 'high'|'normal'|'low', done: boolean,
* chapterId?: string|null, createdAt: number, doneAt?: number|null, tag?: string}
* 修订待办是「不写进正文的修订任务」；本模块只做纯数据逻辑，不碰正文。
*
* 设计取舍：
* - 存储顺序：addTodo 追加到数组末尾（存储顺序≈创建顺序，简单可预期）；
* 展示时用 sortTodos 排序（未完成在前按优先级、同级旧→新「先欠先还」，
* 已完成在后按 doneAt 新→旧）。filterTodos 保留存储顺序，调用方按需再 sort。
* - normalizeTodos 缺 id 时按「文本哈希+下标」生成稳定 id（同一列表重复清洗 id 不变，
* 但仍建议把清洗结果存回）；缺 createdAt 时用 options.now（可注入）或当前时间。
* - 标记提取自带简化识别（零依赖约定下不引用 chapter-tools），识别口径与
* chapter-tools.scanMarkers 尽量一致：TODO/FIXME/TBD、待补/待定/待写/待改/待查/
* 待完善/待确认/待补充/待填、带待办词的方括号/圆括号、此处省略、???/？？？、
* XXX、____、□□。与 scanMarkers 的差别：本函数按行提取「标记后同行文字」作待办
* 草案文本（截断 100 字），不返回上下文摘录。
* - 金句卡默认 1080x1350（3:4 竖版，适合社交分享）；也可传 width/height（如 1200x630 横版）。
*
* API：
* normalizeTodos(todos, options?) 清洗 -> 新数组
* addTodo(todos, input, options?) -> { todos, todo, report}
* toggleTodo(todos, id, options?) -> { todos, report}
* updateTodo(todos, id, patch) -> { todos, report}（只允许 text/priority/chapterId/tag）
* removeTodo(todos, id) -> { todos, report}
* clearDoneTodos(todos) -> { todos, report}
* sortTodos(todos, options?) 展示排序 -> 新数组
* filterTodos(todos, filter) 组合过滤 -> 新数组（保留存储顺序）
* todoStats(todos, chapters?, options?) 统计（孤儿待办需传 chapters 才算）
* todosForChapter(todos, chapterId) 某章关联待办（已排序）
* extractTodosFromMarkers(chapters, options?) 正文标记 -> 待办草案数组
* buildQuoteCardSvg(input) 金句卡片 SVG 字符串
* wrapQuoteText(text, maxUnits) / quoteFontSize(text, width, height) 折行/字号辅助
* escapeXml(value) XML 转义
* PRIORITIES / QUOTE_THEMES 常量
* report = { ok, changedIds, message}
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianTodoTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

const DAY_MS = 24 * 60 * 60 * 1000;
const PRIORITIES = ["high", "normal", "low"];
const PRIORITY_RANK = { high: 0, normal: 1, low: 2};
const PRIORITY_LABELS = { high: "高", normal: "普通", low: "低"};

/* ================================================================
* 通用小工具
* ================================================================ */

function isPlainObject(v) {
return v!= null && typeof v === "object" &&!Array.isArray(v);
}

function toStr(v) {
return v == null? "": String(v);
}

// 时间归一化：number / 数字字符串 / ISO 字符串 / Date / 函数 -> 毫秒数，非法返回 0
function toTimeMs(value) {
if (typeof value === "function") {
try { return toTimeMs(value());} catch (e) { return 0;}
}
if (value instanceof Date) {
const t = value.getTime();
return Number.isFinite(t)? t: 0;
}
if (typeof value === "number") return Number.isFinite(value)? value: 0;
if (typeof value === "string" && value.trim()) {
const s = value.trim();
if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
const t = Date.parse(s);
return Number.isFinite(t)? t: 0;
}
return 0;
}

function resolveNow(options) {
const t = options? toTimeMs(options.now): 0;
return t > 0? t: Date.now();
}

function hashText(s) {
let h = 5381;
for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
return h.toString(36);
}

function cleanId(v) {
if (typeof v === "string" && v.trim()) return v.trim();
if (typeof v === "number" && Number.isFinite(v)) return String(v);
return null;
}

function cleanPriority(v) {
const p = toStr(v).trim().toLowerCase();
return PRIORITIES.includes(p)? p: "normal";
}

function cleanChapterId(v) {
if (typeof v === "string" && v.trim()) return v.trim();
if (typeof v === "number" && Number.isFinite(v)) return String(v);
return null;
}

function cleanTag(v) {
const t = typeof v === "string"? v.trim(): "";
return t || undefined;
}

function cleanDone(v) {
return v === true || v === 1 || v === "true";
}

function report(ok, changedIds, message) {
return { ok:!!ok, changedIds: changedIds || [], message: message || ""};
}

/* ================================================================
* 1. 清洗
* ================================================================ */

/*
* normalizeTodos(todos, options?) -> 新数组
* - 非数组入参返回 []；丢弃非对象 / text 空白项；text 去首尾空白。
* - 补默认值：id（options.idGen 可注入，否则文本哈希+下标的稳定 id）、
* priority（非法回 'normal'）、done（默认 false）、createdAt（options.now 或当前时间）、
* chapterId（默认 null）、tag（空白则去掉该字段）。
* - done 时 doneAt 非法则回退 createdAt；未完成时 doneAt 一律 null。
* - id 去重保留首项；未知兼容字段原样保留（浅拷贝）。
*/
function normalizeTodos(todos, options) {
const opts = isPlainObject(options)? options: {};
if (!Array.isArray(todos)) return [];
const now = resolveNow(opts);
const seen = new Set();
const out = [];
todos.forEach((raw, index) => {
if (!isPlainObject(raw)) return;
const text = typeof raw.text === "string"? raw.text.trim(): "";
if (!text) return;
let id = cleanId(raw.id);
if (!id) {
if (typeof opts.idGen === "function") {
try { id = cleanId(opts.idGen(raw, index));} catch (e) { id = null;}
}
if (!id) id = "todo-auto-" + hashText(text) + "-" + index;
}
if (seen.has(id)) return; // 去重保留首项
seen.add(id);
const createdAt = toTimeMs(raw.createdAt) > 0? toTimeMs(raw.createdAt): now;
const done = cleanDone(raw.done);
const doneAtRaw = toTimeMs(raw.doneAt);
const todo = Object.assign({}, raw, {
id,
text,
priority: cleanPriority(raw.priority),
done,
chapterId: cleanChapterId(raw.chapterId),
createdAt,
doneAt: done? (doneAtRaw > 0? doneAtRaw: createdAt): null,
});
const tag = cleanTag(raw.tag);
if (tag) todo.tag = tag; else delete todo.tag;
out.push(todo);
});
return out;
}

/* ================================================================
* 2. 增 / 改 / 删
* ================================================================ */

/*
* addTodo(todos, input, options?) -> { todos, todo, report}
* input = { text, priority?, chapterId?, tag?}；options.now / options.idGen 可注入。
* text 空白：todo 为 null，todos 为入参的原样拷贝（逐项浅拷贝），report.ok=false。
* 成功：新待办追加到存储末尾（展示排序交给 sortTodos），已有项先经 normalizeTodos 清洗；
* 生成的 id 与已有冲突时自动加后缀，保证唯一。
*/
function addTodo(todos, input, options) {
const opts = isPlainObject(options)? options: {};
const text = isPlainObject(input) && typeof input.text === "string"? input.text.trim(): "";
if (!text) {
const copy = Array.isArray(todos)
? todos.map(t => (isPlainObject(t)? Object.assign({}, t): t))
: [];
return { todos: copy, todo: null, report: report(false, [], "待办内容不能为空，未添加。")};
}
const now = resolveNow(opts);
const list = normalizeTodos(todos, opts);
let id = null;
if (typeof opts.idGen === "function") {
try { id = cleanId(opts.idGen(input));} catch (e) { id = null;}
}
if (!id) id = "todo-" + now.toString(36) + "-" + hashText(text + "|" + list.length);
const used = new Set(list.map(t => t.id));
if (used.has(id)) {
let n = 2;
while (used.has(id + "-" + n)) n++;
id = id + "-" + n;
}
const todo = {
id,
text,
priority: cleanPriority(input.priority),
done: false,
chapterId: cleanChapterId(input.chapterId),
createdAt: now,
doneAt: null,
};
const tag = cleanTag(input.tag);
if (tag) todo.tag = tag;
return {
todos: list.concat([todo]),
todo: Object.assign({}, todo),
report: report(true, [id], "已添加待办：" + text),
};
}

function findIndexById(list, id) {
const key = cleanId(id);
if (!key) return -1;
return list.findIndex(t => t.id === key);
}

// toggleTodo：完成时写 doneAt（options.now 可注入），取消完成时清 doneAt。
function toggleTodo(todos, id, options) {
const opts = isPlainObject(options)? options: {};
const list = normalizeTodos(todos, opts);
const idx = findIndexById(list, id);
if (idx < 0) return { todos: list, report: report(false, [], "未找到该待办，未做修改。")};
const now = resolveNow(opts);
const cur = list[idx];
const next = Object.assign({}, cur, cur.done
? { done: false, doneAt: null}
: { done: true, doneAt: now});
list[idx] = next;
return {
todos: list,
report: report(true, [next.id], next.done? "已完成：" + next.text: "已重新打开：" + next.text),
};
}

/*
* updateTodo(todos, id, patch) -> { todos, report}
* 只允许 text / priority / chapterId / tag 四个字段，其它字段（id/done/createdAt 等）忽略。
* text 传空白视为非法，整次更新拒绝；priority 非法忽略该字段；
* chapterId 传 null/空白表示取消关联；tag 传空白表示去掉标签。
* 无实际变化时 ok=true、changedIds=[]。
*/
function updateTodo(todos, id, patch) {
const list = normalizeTodos(todos);
const idx = findIndexById(list, id);
if (idx < 0) return { todos: list, report: report(false, [], "未找到该待办，未做修改。")};
if (!isPlainObject(patch)) return { todos: list, report: report(false, [], "没有可更新的内容。")};
const cur = list[idx];
const next = Object.assign({}, cur);
if (Object.prototype.hasOwnProperty.call(patch, "text")) {
const text = typeof patch.text === "string"? patch.text.trim(): "";
if (!text) return { todos: list, report: report(false, [], "待办内容不能为空，未做修改。")};
next.text = text;
}
if (Object.prototype.hasOwnProperty.call(patch, "priority")) {
const p = toStr(patch.priority).trim().toLowerCase();
if (PRIORITIES.includes(p)) next.priority = p;
}
if (Object.prototype.hasOwnProperty.call(patch, "chapterId")) {
next.chapterId = cleanChapterId(patch.chapterId);
}
if (Object.prototype.hasOwnProperty.call(patch, "tag")) {
const tag = cleanTag(patch.tag);
if (tag) next.tag = tag; else delete next.tag;
}
const changed = next.text!== cur.text || next.priority!== cur.priority ||
next.chapterId!== cur.chapterId || next.tag!== cur.tag;
if (!changed) return { todos: list, report: report(true, [], "内容无变化。")};
list[idx] = next;
return { todos: list, report: report(true, [next.id], "已更新待办：" + next.text)};
}

function removeTodo(todos, id) {
const list = normalizeTodos(todos);
const idx = findIndexById(list, id);
if (idx < 0) return { todos: list, report: report(false, [], "未找到该待办，未做修改。")};
const removed = list[idx];
list.splice(idx, 1);
return { todos: list, report: report(true, [removed.id], "已删除待办：" + removed.text)};
}

function clearDoneTodos(todos) {
const list = normalizeTodos(todos);
const doneIds = list.filter(t => t.done).map(t => t.id);
if (!doneIds.length) {
return { todos: list, report: report(true, [], "没有已完成的待办可清理。")};
}
return {
todos: list.filter(t =>!t.done),
report: report(true, doneIds, "已清理 " + doneIds.length + " 条已完成待办。"),
};
}

/* ================================================================
* 3. 排序与过滤
* ================================================================ */

/*
* sortTodos(todos, options?) -> 新数组（不改入参，排序稳定）
* 未完成在前：priority 高→低，同级 createdAt 旧→新（先欠先还；
* options.openOrder='newest' 可改为新→旧）；已完成在后：doneAt 新→旧
*（doneAt 缺失回退 createdAt）。同键保持原存储顺序。
*/
function sortTodos(todos, options) {
const opts = isPlainObject(options)? options: {};
const newestFirst = opts.openOrder === "newest";
return normalizeTodos(todos, opts)
.map((todo, index) => ({ todo, index}))
.sort((a, b) => {
if (a.todo.done!== b.todo.done) return a.todo.done? 1: -1;
if (!a.todo.done) {
const byPriority = PRIORITY_RANK[a.todo.priority] - PRIORITY_RANK[b.todo.priority];
if (byPriority) return byPriority;
const byCreated = newestFirst
? b.todo.createdAt - a.todo.createdAt
: a.todo.createdAt - b.todo.createdAt;
if (byCreated) return byCreated;
} else {
const aDone = a.todo.doneAt || a.todo.createdAt;
const bDone = b.todo.doneAt || b.todo.createdAt;
if (aDone!== bDone) return bDone - aDone;
}
return a.index - b.index;
})
.map(entry => entry.todo);
}

/*
* filterTodos(todos, filter) -> 新数组（保留存储顺序）
* filter = { status: 'all'|'open'|'done', priority?, chapterId?, keyword?, tag?}
* - status 非法按 'all'；priority 非法忽略该条件。
* - chapterId 只要出现在 filter 中就生效：传 null 只看未关联章节的，传 id 只看该章。
* - keyword 对 text 与 tag 做大小写不敏感子串匹配；tag 为大小写不敏感精确匹配。
* 各条件为「与」组合。
*/
function filterTodos(todos, filter) {
const f = isPlainObject(filter)? filter: {};
const status = ["open", "done"].includes(f.status)? f.status: "all";
const priority = PRIORITIES.includes(toStr(f.priority).trim().toLowerCase())
? toStr(f.priority).trim().toLowerCase(): null;
const hasChapter = Object.prototype.hasOwnProperty.call(f, "chapterId");
const chapterId = hasChapter? cleanChapterId(f.chapterId): undefined;
const keyword = typeof f.keyword === "string"? f.keyword.trim().toLowerCase(): "";
const tag = typeof f.tag === "string"? f.tag.trim().toLowerCase(): "";
return normalizeTodos(todos).filter(todo => {
if (status === "open" && todo.done) return false;
if (status === "done" &&!todo.done) return false;
if (priority && todo.priority!== priority) return false;
if (hasChapter && todo.chapterId!== chapterId) return false;
if (tag && toStr(todo.tag).toLowerCase()!== tag) return false;
if (keyword) {
const hay = (todo.text + " " + toStr(todo.tag)).toLowerCase();
if (!hay.includes(keyword)) return false;
}
return true;
});
}

// 某章关联待办（展示排序后）；chapterId 非法返回 []。
function todosForChapter(todos, chapterId) {
const id = cleanChapterId(chapterId);
if (!id) return [];
return sortTodos(filterTodos(todos, { chapterId: id}));
}

/* ================================================================
* 4. 统计
* ================================================================ */

/*
* todoStats(todos, chapters?, options?) -> {
* total, open, done, completionRate（0–1，保留 3 位小数）, completionPercent（0–100，1 位小数）,
* openByPriority: { high, normal, low}, totalByPriority: { high, normal, low},
* linkedCount（关联了章节的待办数）, unlinkedCount,
* orphanChecked（是否传了 chapters 数组）, orphanCount（未传 chapters 时为 null）,
* orphans（孤儿待办数组：chapterId 指向不存在或已删/回收站章节）,
* oldestOpen: { todo, days, ageDays} | null（createdAt 最早的未完成项及已欠天数，向下取整）,
* oldestOpenTodo, oldestOpenDays（同上的便捷别名）
*}
* chapters 也可写成 options 形式：todoStats(todos, { chapters, now})。
* options.now 可注入（算最久未完成天数用）。
*/
function todoStats(todos, chapters, options) {
let chapterList = chapters;
let opts = isPlainObject(options)? options: {};
if (isPlainObject(chapters) &&!Array.isArray(chapters)) {
opts = Object.assign({}, chapters, opts);
chapterList = chapters.chapters;
}
const now = resolveNow(opts);
const list = normalizeTodos(todos, opts);
const openList = list.filter(t =>!t.done);
const doneCount = list.length - openList.length;
const openByPriority = { high: 0, normal: 0, low: 0};
const totalByPriority = { high: 0, normal: 0, low: 0};
list.forEach(t => { totalByPriority[t.priority]++;});
openList.forEach(t => { openByPriority[t.priority]++;});
const linkedCount = list.filter(t => t.chapterId).length;

const orphanChecked = Array.isArray(chapterList);
let orphans = [];
if (orphanChecked) {
const liveIds = new Set();
chapterList.forEach(c => {
if (isPlainObject(c) &&!c.trashed &&!c.deleted) {
const id = cleanId(c.id);
if (id) liveIds.add(id);
}
});
orphans = list.filter(t => t.chapterId &&!liveIds.has(t.chapterId));
}

let oldestOpen = null;
openList.forEach(t => {
if (!oldestOpen || t.createdAt < oldestOpen.todo.createdAt) {
const days = Math.max(0, Math.floor((now - t.createdAt) / DAY_MS));
oldestOpen = { todo: t, days, ageDays: days};
}
});

const rate = list.length? doneCount / list.length: 0;
return {
total: list.length,
open: openList.length,
done: doneCount,
completionRate: Math.round(rate * 1000) / 1000,
completionPercent: Math.round(rate * 1000) / 10,
openByPriority,
totalByPriority,
linkedCount,
unlinkedCount: list.length - linkedCount,
orphanChecked,
orphanCount: orphanChecked? orphans.length: null,
orphans,
oldestOpen,
oldestOpenTodo: oldestOpen? oldestOpen.todo: null,
oldestOpenDays: oldestOpen? oldestOpen.days: null,
};
}

/* ================================================================
* 5. 从正文标记提取待办草案
* ================================================================ */

const TODO_WORDS = ["待完善", "待补充", "待确认", "待补", "待定", "待写", "待改", "待查", "待填"];
const BRACKET_TODO_RE = /备注|TODO|FIXME|TBD|待[补定写改查填]|待完善|待确认|^待$|^待[:：]|省略|此处|\?{3,}|？{3,}|X{3,}|_{3,}|□{2,}/i;
// 单趟扫描：括号整体优先消费，避免方括号内的 TODO 被重复计数。
const MARKER_RE = new RegExp(
    "\u3010[^\u3010\u3011\\n]{0,80}\u3011|\\[[^\\[\\]\\n]{0,80}\\]|（[^（）\\n]{0,80}）|\\([^()\\n]{0,80}\\)" +
"|\\b(?:TODO|FIXME|TBD)\\b" +
"|" + TODO_WORDS.join("|") +
"|此处省略|\\?{3,}|？{3,}|X{3,}|_{3,}|□{2,}",
"gi"
);
const LEADING_MARKER_RE = new RegExp(
"^(?:备注|TODO|FIXME|TBD|" + TODO_WORDS.join("|") + "|待)\\s*[:：\\-—–、,，.。;；]?\\s*",
"i"
);

function cleanDraftText(raw, maxLength) {
let text = toStr(raw)
.replace(/\s+/g, " ")
.replace(/^[\s:：\-—–、,，.。;；]+/, "")
.replace(/[\s】）)\]]+$/, "")
.trim();
const chars = Array.from(text);
if (chars.length > maxLength) {
text = chars.slice(0, Math.max(1, maxLength - 1)).join("").trimEnd() + "…";
}
return text;
}

function fallbackDraftText(marker) {
const m = marker.toUpperCase();
if (m.includes("FIXME")) return "修复此处标记的问题";
if (m.includes("TODO") || m.includes("TBD")) return "处理此处 TODO 标记";
if (/省略/.test(marker)) return "补齐此处省略的内容";
if (/[?？X_□]/i.test(marker)) return "补齐此处占位内容";
const word = TODO_WORDS.find(w => marker.includes(w));
return word? word + "此处内容": "处理此处修订标记";
}

/*
* extractTodosFromMarkers(chapters, options?) ->
* [{ text, chapterId, chapterIndex, chapterTitle, marker, kind, priority}]
* - chapters 为章节数组（也可传 novel 对象，取其 chapters）；跳过 trashed/deleted 章节
* （options.includeTrashed=true 可含回收站章）；chapterIndex 为原始下标。
* - 按行识别标记（口径见文件头），text 取标记后同行文字：括号标记优先取括号内
* 去掉标记词后的文字，括号内无实质文字时取括号后同行文字；裸标记取其后同行文字
* 并在句末标点（。；;）或下一个标记处截断。text 截断 options.maxTextLength（默认 100）字；
* 标记后无文字时用兜底文案（如「待补此处内容」），保证草案可直接 addTodo。
* - priority 建议值：FIXME 为 'high'，其余 'normal'。
* - 去重：同 chapterId+text 在结果内只留首条；options.existingTodos 中已存在的
* 同 chapterId+text 跳过。options.limit 可限制返回条数。
*/
function extractTodosFromMarkers(chapters, options) {
const opts = isPlainObject(options)? options: {};
const list = Array.isArray(chapters)
? chapters
: (isPlainObject(chapters) && Array.isArray(chapters.chapters)? chapters.chapters: []);
const maxLength = Number.isInteger(opts.maxTextLength) && opts.maxTextLength >= 10
? opts.maxTextLength: 100;
const limit = Number.isInteger(opts.limit) && opts.limit > 0? opts.limit: Infinity;
const includeTrashed = opts.includeTrashed === true;

const seen = new Set();
const keyOf = (chapterId, text) =>
(chapterId == null? "": String(chapterId)) + "\u0000" + text;
if (Array.isArray(opts.existingTodos)) {
opts.existingTodos.forEach(t => {
if (isPlainObject(t) && typeof t.text === "string" && t.text.trim()) {
seen.add(keyOf(cleanChapterId(t.chapterId), t.text.trim()));
}
});
}

const drafts = [];
for (let chapterIndex = 0; chapterIndex < list.length && drafts.length < limit; chapterIndex++) {
const chapter = list[chapterIndex];
if (!isPlainObject(chapter)) continue;
if ((chapter.trashed || chapter.deleted) &&!includeTrashed) continue;
const content = typeof chapter.content === "string"? chapter.content: "";
if (!content) continue;
const chapterId = cleanId(chapter.id);
const chapterTitle = typeof chapter.title === "string"? chapter.title: "";

for (const line of content.split(/\r\n|\r|\n/)) {
if (drafts.length >= limit) break;
if (!line.trim()) continue;
MARKER_RE.lastIndex = 0;
let m;
while ((m = MARKER_RE.exec(line))!== null && drafts.length < limit) {
const marker = m[0];
if (!marker) { MARKER_RE.lastIndex++; continue;}
const start = m.index;
const end = start + marker.length;
const isBracket = /^[【\[（(]/.test(marker);
let kind;
let rawText = "";

if (isBracket) {
const inner = marker.slice(1, -1).trim();
if (!BRACKET_TODO_RE.test(inner)) continue; // 普通括号/系统提示不算标记
kind = "bracket";
rawText = inner.replace(LEADING_MARKER_RE, "");
// 括号内只剩标记词（如）时，取括号后的同行文字
if (!cleanDraftText(rawText, maxLength)) {
rawText = line.slice(end).split(/[。；;]/)[0];
}
} else if (/^(TODO|FIXME|TBD)$/i.test(marker)) {
kind = "todo";
rawText = restOfLine(line, end);
} else if (TODO_WORDS.includes(marker)) {
kind = "todo-word";
rawText = restOfLine(line, end);
} else if (marker === "此处省略") {
kind = "omit";
rawText = restOfLine(line, end);
} else {
//??? / XXX / ____ / □□ 占位符；XXX 与英文字母相连（如 XXXL）不算
if (/^X{3,}$/i.test(marker)) {
const before = line[start - 1] || "";
const after = line[end] || "";
if (/[A-Za-z]/.test(before) || /[A-Za-z]/.test(after)) continue;
}
kind = "placeholder";
rawText = restOfLine(line, end);
}

let text = cleanDraftText(rawText, maxLength);
          if (text && kind === "omit") text = cleanDraftText("补齐此处省略的内容：" + text, maxLength);
if (!text) text = fallbackDraftText(marker);
const key = keyOf(chapterId, text);
if (seen.has(key)) continue;
seen.add(key);
drafts.push({
text,
chapterId,
chapterIndex,
chapterTitle,
marker,
kind,
priority: /FIXME/i.test(marker)? "high": "normal",
});
}
}
}
return drafts;
}

// 裸标记后的同行文字：在句末标点或下一个标记处截断，避免把后文/下一条待办吞进来。
function restOfLine(line, from) {
let rest = line.slice(from);
const cut = rest.search(/[。；;]/);
if (cut >= 0) rest = rest.slice(0, cut);
const next = new RegExp(MARKER_RE.source, "i").exec(rest.replace(/^[\s:：\-—–、,，]+/, ""));
if (next && next.index > 0) {
const stripped = rest.replace(/^[\s:：\-—–、,，]+/, "");
rest = stripped.slice(0, next.index);
}
return rest;
}

/* ================================================================
* 6. 金句卡片 SVG
* ================================================================ */

// 四套主题：背景渐变两端 + 正文/弱化/强调/边框色，文字与背景对比度均足够（正文为深/浅主色）。
const QUOTE_THEMES = {
paper: { label: "宣纸", bgFrom: "#fffaf0", bgTo: "#f1e2c4", text: "#2f2a24", muted: "#6f5f4b", accent: "#9a6b2f", border: "#c9ae7e"},
night: { label: "夜幕", bgFrom: "#1b2340", bgTo: "#101527", text: "#f4f1e8", muted: "#b9c0d8", accent: "#d9b36c", border: "#46507a"},
sakura: { label: "樱粉", bgFrom: "#fff5f7", bgTo: "#fbdfe7", text: "#4a2432", muted: "#8a5a6b", accent: "#b23a5b", border: "#e3a9bc"},
ink: { label: "水墨", bgFrom: "#f6f5f1", bgTo: "#e3e1d9", text: "#171717", muted: "#5c5c58", accent: "#b03a2e", border: "#9d9d96"},
};

function escapeXml(v) {
return toStr(v)
.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
.replace(/&/g, "&amp;")
.replace(/</g, "&lt;")
.replace(/>/g, "&gt;")
.replace(/"/g, "&quot;")
.replace(/'/g, "&apos;");
}

// 字符宽度估算（em 单位）：全角/CJK 约 1，半角字母数字约 0.55，空格 0.3，窄标点 0.35。
function charUnits(ch) {
if (ch === " " || ch === "\t") return 0.3;
const code = ch.codePointAt(0);
if (code >= 0x1100 && (
code <= 0x115F || code === 0x2329 || code === 0x232A ||
(code >= 0x2E80 && code <= 0xA4CF) || (code >= 0xAC00 && code <= 0xD7A3) ||
(code >= 0xF900 && code <= 0xFAFF) || (code >= 0xFE10 && code <= 0xFE19) ||
(code >= 0xFE30 && code <= 0xFE6F) || (code >= 0xFF00 && code <= 0xFF60) ||
(code >= 0xFFE0 && code <= 0xFFE6) || (code >= 0x20000 && code <= 0x3FFFD)
)) return 1;
if ("ilj.,:;'!|()[]{}".includes(ch)) return 0.35;
if ("mwMW".includes(ch)) return 0.85;
return 0.55;
}

function textUnits(s) {
return Array.from(s).reduce((sum, ch) => sum + charUnits(ch), 0);
}

// 不得出现在行首的标点（避头尾）：挤入上一行末尾，哪怕略超行宽。
const NO_LINE_START = new Set(Array.from("，。！？；：、）」』】》〉…·,.!?;:%％℃”’"));
// 不得出现在行尾的开括号/开引号：需要时随下一行一起走。
const NO_LINE_END = new Set(Array.from("（「『【《〈“‘([{"));

/*
* wrapQuoteText(text, maxUnits) -> 行数组
* 按 em 单位贪心折行（maxUnits≈每行可容纳的全角字数）；保留手动换行分段；
* 英文单词不拆（超长单词才硬拆）；标点避行首（挤入上一行），开括号避行尾（移入下一行）。
*/
function wrapQuoteText(text, maxUnits) {
const limit = Number.isFinite(maxUnits) && maxUnits >= 2? maxUnits: 12;
const source = toStr(text).replace(/\r\n|\r/g, "\n");
const lines = [];
source.split("\n").forEach(paragraph => {
const trimmed = paragraph.replace(/[ \t]+/g, " ").trim();
if (!trimmed) return;
// 分词：英文/数字连续串为一个词，其余逐字
const tokens = trimmed.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*|./gu) || [];
let line = "";
let lineUnits = 0;
const flush = () => {
if (line.trim()) lines.push(line.trim());
line = "";
lineUnits = 0;
};
tokens.forEach(token => {
if (token === " ") {
if (line && lineUnits + 0.3 <= limit) { line += " "; lineUnits += 0.3;}
return;
}
const units = textUnits(token);
const isNoStart = token.length === 1 && NO_LINE_START.has(token);
if (line && lineUnits + units > limit &&!isNoStart) {
// 行尾是开括号时，把它挪到下一行，避免「（」孤悬行尾
const chars = Array.from(line.trimEnd());
const last = chars[chars.length - 1];
if (chars.length > 1 && NO_LINE_END.has(last)) {
line = chars.slice(0, -1).join("");
flush();
line = last;
lineUnits = charUnits(last);
} else {
flush();
}
}
if (!line && units > limit && token.length > 1) {
// 超长英文单词硬拆
Array.from(token).forEach(ch => {
const u = charUnits(ch);
if (line && lineUnits + u > limit) flush();
line += ch;
lineUnits += u;
});
return;
}
line += token;
lineUnits += units;
});
flush();
});
return lines;
}

/*
* quoteFontSize(text, width, height) -> { fontSize, lines, maxUnits, lineHeight}
* 字号按文本长度自适应：短句大字、长句小字（以 1080 宽为基准缩放，上下限约 26–84）；
* 若折行后行数超出卡面可用高度，逐步缩小字号重排；仍超则截断行数并以省略号收尾。
*/
function quoteFontSize(text, width, height) {
const w = clampSize(width, 1080);
const h = clampSize(height, 1350);
const scale = w / 1080;
const length = Array.from(toStr(text).replace(/\s/g, "")).length;
let base;
if (length <= 12) base = 80;
else if (length <= 24) base = 68;
else if (length <= 40) base = 58;
else if (length <= 70) base = 50;
else if (length <= 110) base = 43;
else if (length <= 160) base = 37;
else if (length <= 240) base = 32;
else base = 28;
const minFont = Math.max(18, Math.round(26 * scale));
const maxFont = Math.round(88 * scale);
let fontSize = Math.min(maxFont, Math.max(minFont, Math.round(base * scale)));
const padding = Math.round(w * 0.11);
const contentWidth = w - padding * 2;
// 可用高度：扣除顶部装饰与底部落款区
const available = h - Math.round(h * 0.30);
let lines = [];
let maxUnits = 12;
let lineHeight = 0;
for (;;) {
maxUnits = Math.max(4, Math.floor(contentWidth / fontSize));
lines = wrapQuoteText(text, maxUnits);
lineHeight = Math.round(fontSize * 1.62);
const maxLines = Math.max(1, Math.floor(available / lineHeight));
if (lines.length <= maxLines || fontSize <= minFont) {
if (lines.length > maxLines) {
lines = lines.slice(0, maxLines);
const last = lines[lines.length - 1].replace(/[，。！？；：、…\s]+$/, "");
lines[lines.length - 1] = last + "…";
}
break;
}
fontSize = Math.max(minFont, fontSize - Math.max(2, Math.round(4 * scale)));
}
return { fontSize, lines, maxUnits, lineHeight};
}

function clampSize(v, fallback) {
const n = Math.round(Number(v));
if (!Number.isFinite(n) || n <= 0) return fallback;
return Math.min(2400, Math.max(320, n));
}

function truncateChars(s, max) {
const chars = Array.from(toStr(s).trim());
return chars.length > max? chars.slice(0, max - 1).join("") + "…": chars.join("");
}

function r1(n) {
return Math.round(n * 10) / 10;
}

/*
* buildQuoteCardSvg(input) -> SVG 字符串
* input = { text, bookTitle?, author?, theme: 'paper'|'night'|'sakura'|'ink', width?, height?}
* 默认 1080x1350（3:4 竖版适合分享）；传 width/height 可改（如 1200x630 横版），
* 尺寸钳制在 320–2400。theme 非法回 'paper'；text 空白用占位文案「（暂无金句）」。
* 文本自动折行 + 标点避行首 + 字号自适应（见 wrapQuoteText / quoteFontSize）；
* 带装饰引号、双线边框、书名《》与作者落款；所有文本经 XML 转义。
* 根节点带 data-theme / data-font-size / data-lines 便于预览与测试。
*/
function buildQuoteCardSvg(input) {
const opts = isPlainObject(input)? input: {};
const width = clampSize(opts.width, 1080);
const height = clampSize(opts.height, 1350);
const themeName = Object.prototype.hasOwnProperty.call(QUOTE_THEMES, opts.theme)
? opts.theme: "paper";
const theme = QUOTE_THEMES[themeName];
const rawText = typeof opts.text === "string" && opts.text.trim()? opts.text.trim(): "（暂无金句）";
const bookTitle = truncateChars(opts.bookTitle, 30);
const author = truncateChars(opts.author, 20);

const layout = quoteFontSize(rawText, width, height);
const fontSize = layout.fontSize;
const lines = layout.lines.length? layout.lines: ["（暂无金句）"];
const lineHeight = layout.lineHeight;
const cx = width / 2;
const blockHeight = lineHeight * lines.length;
// 正文块在「顶部装饰—落款区」之间垂直居中
const areaTop = height * 0.20;
const areaBottom = height * 0.82;
const firstBaseline = areaTop + Math.max(0, (areaBottom - areaTop - blockHeight) / 2) + fontSize * 0.92;
const inset = Math.round(Math.min(width, height) * 0.045);
const serif = "'Noto Serif SC','Songti SC','STSong','SimSun',serif";
const uid = "q" + hashText(themeName + width + "x" + height + rawText);

const tspans = lines.map((line, i) =>
`<tspan x="${r1(cx)}" dy="${i === 0? 0: lineHeight}">${escapeXml(line)}</tspan>`
).join("");

const footerParts = [];
if (bookTitle) footerParts.push("《" + bookTitle + "》");
if (author) footerParts.push(author);
const footer = footerParts.join(" · ");
const footerSize = Math.max(20, Math.round(width * 0.028));
const quoteMarkSize = Math.round(fontSize * 1.9);

const aria = escapeXml(
truncateChars(rawText.replace(/\s+/g, " "), 60) +
(bookTitle? "，出自《" + bookTitle + "》": "") +
(author? "，" + author: "")
);

return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-theme="${themeName}" data-font-size="${fontSize}" data-lines="${lines.length}" role="img" aria-label="${aria}">` +
`<title>${escapeXml(bookTitle? "《" + bookTitle + "》金句": "金句卡片")}</title>` +
`<defs><linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">` +
`<stop offset="0" stop-color="${theme.bgFrom}"/><stop offset="1" stop-color="${theme.bgTo}"/>` +
`</linearGradient></defs>` +
`<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${uid})"/>` +
`<rect x="${inset}" y="${inset}" width="${width - inset * 2}" height="${height - inset * 2}" fill="none" stroke="${theme.border}" stroke-width="2"/>` +
`<rect x="${inset + 10}" y="${inset + 10}" width="${width - (inset + 10) * 2}" height="${height - (inset + 10) * 2}" fill="none" stroke="${theme.border}" stroke-width="1" opacity="0.65"/>` +
`<text x="${r1(cx)}" y="${r1(height * 0.17)}" text-anchor="middle" font-family="${serif}" font-size="${quoteMarkSize}" fill="${theme.accent}" opacity="0.85">“</text>` +
`<text x="${r1(cx)}" y="${r1(firstBaseline)}" text-anchor="middle" font-family="${serif}" font-size="${fontSize}" fill="${theme.text}" letter-spacing="1">${tspans}</text>` +
`<line x1="${r1(cx - width * 0.07)}" y1="${r1(height * 0.875)}" x2="${r1(cx + width * 0.07)}" y2="${r1(height * 0.875)}" stroke="${theme.accent}" stroke-width="3"/>` +
(footer
? `<text x="${r1(cx)}" y="${r1(height * 0.925)}" text-anchor="middle" font-family="${serif}" font-size="${footerSize}" fill="${theme.muted}" letter-spacing="2">${escapeXml(footer)}</text>`
: "") +
`</svg>`;
}

return {
normalizeTodos,
addTodo,
toggleTodo,
updateTodo,
removeTodo,
clearDoneTodos,
sortTodos,
filterTodos,
todoStats,
todosForChapter,
extractTodosFromMarkers,
buildQuoteCardSvg,
wrapQuoteText,
quoteFontSize,
escapeXml,
PRIORITIES: PRIORITIES.slice(),
PRIORITY_LABELS: Object.assign({}, PRIORITY_LABELS),
QUOTE_THEMES,
};
});
