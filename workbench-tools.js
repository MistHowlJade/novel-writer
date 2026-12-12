"use strict";
/*
* 墨间 · 修订工作台聚合层纯函数模块（workbench-tools）
* 浏览器中挂到 window.MojianWorkbenchTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络，也不依赖其它 *-tools 模块。
* 所有函数只读入参、不修改入参；非法入参容忍处理、不抛错。文案简体中文。
*
* 数据口径（与 app / 其它 *-tools 一致，字段全部可缺失）：
* - novel = { title?, chapters?, notes?, todos?, annotations?, volumes?,...}，
* 本模块只读 chapters / notes / todos / annotations，其余字段忽略。
* - chapter = { id, title, content, trashed?, outline?, summary?, targetWords?}；
* 已删 = chapter.trashed 为真值，一律跳过；chapterIndex 始终是原 chapters 下标。
* - 字数 = 去掉全部空白后的字符数（与 core.wordCount 一致）。
* - todo = { id, text, priority: 'high'|'normal'|'low', done, chapterId?, tag?}
* - annotation = { id, chapterId, quote, comment, resolved}
* - 伏笔设定卡 = notes 中 type === '伏笔' 的卡；卡内「当前状态：已回收/已揭晓/已放弃」
* （与 app 成就统计口径一致）或 status 为已回收类取值时视为已回收，不再提醒。
*
* 设计取舍：
* - 七组遗留事项拆成九种 kind，便于 UI 单独过滤：todo / annotation / marker /
* empty-chapter / short-chapter / chapter-goal / foreshadow /
* missing-outline / missing-summary。options.kinds 可传 kind 或中文别名
* （待办/批注/标记/空章/过短章/目标/伏笔/章纲/摘要等），未知值忽略；
* kinds 为空数组表示什么都不取，非数组表示全取。
* - 排序：severity 高→低，同级按章序（chapterIndex 升序，无关联章的排在
* 有章事项之后），再按 kind 顺序与生成顺序。sortKey 为可字典序比较的字符串，
* 与上述排序一致，UI 可直接拿它做稳定排序键。
* - 正文标记自带简化识别（零依赖约定下不引用 chapter-tools），口径与
* chapter-tools.scanMarkers / todo-tools 标记提取尽量一致：带待办词的
* 方括号、（备注/省略）类圆括号、TODO/FIXME/TBD、待补/待定/待写/待改/
* 待查/待完善/待确认/待补充/待填、此处省略、???/？？？、XXX（不与字母相连）、
* ____、□□；重叠命中只保留最长一条。只扫正文 content，不扫章纲/摘要。
* - 待办/批注关联的章节不存在或已删（孤儿）时仍列入清单，chapterIndex 为 null、
* detail 注明关联失效，避免遗留事项被静默吞掉；空文本待办、quote 与 comment
* 皆空的批注无可处理内容，直接跳过。
* - 空章只报 empty-chapter（high），不报过短章，也不报缺章纲/缺摘要
* （后两者只统计有正文的章，避免空章刷屏）；但设了字数目标的空章仍报
* chapter-goal，因为目标未达是独立事实。
* - 本章目标分级按完成比例：<50% 为 high，<80% 为 medium，其余 low。
* 章节自带 targetWords 优先，缺失时用 options.defaultTargetWords（全书统一目标）。
* - 伏笔久未回收是启发式：关键词取伏笔卡标题（去掉「伏笔：」前缀后按
* /／|、，,；;：:·—- 空白与「的/之/与/和/及」拆段，保留长度 >=2 的段，
* 最多 6 个）；任一关键词出现在最近 foreshadowWindow 个未删章的正文中
* 即视为近期有提及、不报。全书未删章数不足窗口时按全书判（关键词全书
* 未出现才报）；无未删章时不报。标题拆不出关键词的卡跳过（无从判断）。
* 关键词只是标题字面匹配，不代表语义上已回收，hints 会注明需人工确认。
* - summary 统计的是 kinds 过滤后、maxItems 截断前的全量；items 截断时
* truncated=true、totalItems 为全量条数。
*
* API：
* revisionWorkbench(novel, options?) -> { items, summary, hints, truncated, totalItems}
* options: { kinds?, shortChapterWords=500, defaultTargetWords?,
* foreshadowWindow=20, maxItems=300}
* shortChapterWords <=0 关闭过短章检查；foreshadowWindow <=0 关闭伏笔检查。
* item = { id, kind, kindLabel, severity, title, detail,
* chapterIndex|null, chapterId|null, chapterTitle, sortKey}
* summary = { total, byKind（九种 kind 全量计数）, bySeverity, chapterCount}
* workbenchText(result, novelTitle?) -> 按严重度分组的纯文本清单
* （result 可传 revisionWorkbench 返回值，也可直接传 items 数组）
* chapterGoalProgress(chapter, defaultTarget?) ->
* { words, target, remaining, percent, reached}；无目标时 target/remaining/
* percent 为 null、reached 为 false；percent 保留 1 位小数且封顶 100。
* bookmarkProgress(novel, bookmark) -> { chapterIndex, chapterId, chapterTitle,
* ratio, bookPercent, readWords, totalWords, valid}
* bookmark = { chapterId, ratio}（ratio 为章内比例 0-1，越界钳制）；
* bookPercent 按字数加权：前面未删章字数 + 本章字数*ratio，再除以全书字数，
* 保留 1 位小数。章节不存在/已删时 valid=false 并回退到第一未删章（ratio 归 0）；
* 空书 chapterIndex 为 null、各项为 0。chapterId 缺失时兼容用 chapterIndex
* （原下标）定位。
* KINDS / KIND_LABELS / SEVERITY_LABELS 常量
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianWorkbenchTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

const KINDS = [
"todo", "annotation", "marker", "empty-chapter", "short-chapter",
"chapter-goal", "foreshadow", "missing-outline", "missing-summary",
];
const KIND_LABELS = {
"todo": "待办",
"annotation": "批注",
"marker": "正文标记",
"empty-chapter": "空章",
"short-chapter": "过短章",
"chapter-goal": "目标未达",
"foreshadow": "伏笔未回收",
"missing-outline": "缺章纲",
"missing-summary": "缺摘要",
};
const KIND_ALIASES = {
"待办": "todo", "批注": "annotation", "标记": "marker", "正文标记": "marker",
"空章": "empty-chapter", "empty": "empty-chapter",
"过短章": "short-chapter", "短章": "short-chapter", "short": "short-chapter",
"目标": "chapter-goal", "目标未达": "chapter-goal", "goal": "chapter-goal",
"伏笔": "foreshadow", "伏笔未回收": "foreshadow",
"章纲": "missing-outline", "缺章纲": "missing-outline", "outline": "missing-outline",
"摘要": "missing-summary", "缺摘要": "missing-summary", "summary": "missing-summary",
};
const SEVERITY_LABELS = { high: "高", medium: "中", low: "低"};
const SEVERITY_RANK = { high: 0, medium: 1, low: 2};
const KIND_RANK = {};
KINDS.forEach((k, i) => { KIND_RANK[k] = i;});

/* ================= 通用小工具 ================= */

function isObj(v) { return!!v && typeof v === "object" &&!Array.isArray(v);}
function asText(v) {
if (v == null) return "";
if (typeof v === "string") return v;
if (typeof v === "number" || typeof v === "boolean") return String(v);
return "";
}
function asArray(v) { return Array.isArray(v)? v: [];}
// 与 core.js 一致的字数口径：去全部空白后计字符。
function wordCount(text) { return asText(text).replace(/\s/g, "").length;}
function cleanBool(v) { return v === true || v === 1 || v === "true";}
function chapterTitleOf(ch, index) {
return asText(ch && ch.title).trim() || ("第" + (index + 1) + "章");
}
function truncate(text, cap) {
const s = asText(text).replace(/\s+/g, " ").trim();
return s.length <= cap? s: s.slice(0, Math.max(0, cap - 1)) + "…";
}
function round1(n) { return Math.round(n * 10) / 10;}
// 正整数字数目标：非法/<=0 返回 0（表示无目标）。
function toTarget(v) {
const n = Math.floor(Number(v));
return Number.isFinite(n) && n > 0? n: 0;
}
function intOption(v, fallback, min, max) {
if (v == null || v === "") return fallback;
const n = Math.floor(Number(v));
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}

// 未删章序列：[{ chapter, index（原下标）, title, words}]，跳过非对象与回收站章。
function liveChapters(novel) {
const chapters = isObj(novel)? asArray(novel.chapters): [];
const live = [];
chapters.forEach((chapter, index) => {
if (!isObj(chapter) || chapter.trashed) return;
live.push({
chapter,
index,
title: chapterTitleOf(chapter, index),
words: wordCount(chapter.content),
});
});
return live;
}
// id -> 未删章条目；id 比较统一转字符串，兼容数字/字符串 id 混用。
function liveById(live) {
const map = new Map();
for (const entry of live) {
const id = entry.chapter.id;
if (id!= null && id!== "" &&!map.has(String(id))) map.set(String(id), entry);
}
return map;
}
function lookupChapter(byId, chapterId) {
if (chapterId == null || chapterId === "") return null;
return byId.get(String(chapterId)) || null;
}

/* ================= 正文标记扫描（简化识别，口径见文件头） ================= */

const TODO_WORDS = ["待完善", "待补充", "待确认", "待补", "待定", "待写", "待改", "待查", "待填"];
const BRACKET_TODO_RE = /备注|TODO|FIXME|TBD|待[补定写改查填]|待完善|待确认|省略|此处|\?{3,}|？{3,}|X{3,}|_{3,}|□{2,}/i;

function scanTextMarkers(content) {
const hits = [];
const collect = (re, filter) => {
let m;
re.lastIndex = 0;
while ((m = re.exec(content))!== null) {
if (m[0] === "") { re.lastIndex++; continue;}
if (!filter || filter(m)) hits.push({ index: m.index, marker: m[0]});
}
};
collect(/\u3010[^\u3010\u3011\n]{0,60}\u3011/g, (m) => {
const inner = m[0].slice(1, -1).trim();
return!!inner && BRACKET_TODO_RE.test(inner);
});
collect(/[（(][^（）()\n]{0,40}[）)]/g, (m) => /省略|备注|TODO|待[补定写改查填]/i.test(m[0]));
collect(/\b(?:TODO|FIXME|TBD)\b\s*[:：]?\s*[^\n。；;]{0,30}/gi, (m) => {
m[0] = m[0].replace(/\s+$/, "");
return m[0].length > 0;
});
collect(new RegExp(TODO_WORDS.join("|"), "g"));
collect(/此处省略[^\n。；;]{0,10}/g);
collect(/\?{3,}|？{3,}/g);
collect(/X{3,}/gi, (m) => {
const before = content[m.index - 1] || "";
const after = content[m.index + m[0].length] || "";
return!/[A-Za-z]/.test(before) &&!/[A-Za-z]/.test(after);
});
collect(/_{3,}|□{2,}/g);
// 去重：按起点排序、同起点长者优先，丢弃与已保留条目重叠的命中。
hits.sort((a, b) => a.index - b.index || b.marker.length - a.marker.length);
const kept = [];
let coveredUntil = -1;
for (const hit of hits) {
if (hit.index < coveredUntil) continue;
kept.push(hit);
coveredUntil = hit.index + hit.marker.length;
}
return kept;
}

function makeExcerpt(content, index, markerLength) {
const radius = 20;
const start = Math.max(0, index - radius);
const end = Math.min(content.length, index + markerLength + radius);
let text = content.slice(start, end).replace(/\s+/g, " ").trim();
if (start > 0) text = "…" + text;
if (end < content.length) text += "…";
return text;
}

/* ================= 单章目标进度 ================= */

function chapterGoalProgress(chapter, defaultTarget) {
const words = isObj(chapter)? wordCount(chapter.content): 0;
const fallback = isObj(defaultTarget)
? toTarget(defaultTarget.defaultTargetWords!= null? defaultTarget.defaultTargetWords: defaultTarget.targetWords)
: toTarget(defaultTarget);
const target = (isObj(chapter)? toTarget(chapter.targetWords): 0) || fallback;
if (!target) {
return { words, target: null, remaining: null, percent: null, reached: false};
}
return {
words,
target,
remaining: Math.max(0, target - words),
percent: Math.min(100, round1((words / target) * 100)),
reached: words >= target,
};
}

/* ================= 伏笔关键词 ================= */

const RESOLVED_FORESHADOW_RE = /当前状态\s*[:：]\s*(已回收|已揭晓|已放弃)/;
const RESOLVED_STATUSES = ["已回收", "已揭晓", "已放弃", "回收", "揭晓", "resolved", "done", "paid"];

function foreshadowKeywords(title) {
const cleaned = asText(title).trim()
.replace(/^[\u3010\[]\s*伏笔\s*[\u3011\]]\s*[:：]?\s*/, "")
.replace(/^伏笔\s*[:：]\s*/, "")
.replace(/[《》「」『』“”"'‘’]/g, "");
const parts = cleaned.split(/[\/／|、，,；;：:·—\-_\s]+|[的之与和及]/);
const keywords = [];
for (const part of parts) {
const kw = part.trim();
if (kw.length >= 2 &&!keywords.includes(kw)) keywords.push(kw);
if (keywords.length >= 6) break;
}
return keywords;
}

function isResolvedForeshadow(note) {
if (RESOLVED_FORESHADOW_RE.test(asText(note.content))) return true;
const status = asText(note.status).trim().toLowerCase();
return!!status && RESOLVED_STATUSES.includes(status);
}

/* ================= 修订工作台聚合 ================= */

function resolveKinds(raw) {
if (!Array.isArray(raw)) return null; // null = 全取
const wanted = new Set();
for (const entry of raw) {
const key = asText(entry).trim();
if (KINDS.includes(key)) wanted.add(key);
else if (KIND_ALIASES[key]) wanted.add(KIND_ALIASES[key]);
}
return wanted;
}

function todoSeverity(priority) {
const p = asText(priority).trim().toLowerCase();
if (p === "high" || p === "高") return "high";
if (p === "low" || p === "低") return "low";
return "medium"; // normal / medium / 普通 / 未知一律按普通
}
const TODO_PRIORITY_LABELS = { high: "高优先级", medium: "普通优先级", low: "低优先级"};

function revisionWorkbench(novel, options) {
const opts = isObj(options)? options: {};
const book = isObj(novel)? novel: {};
const wanted = resolveKinds(opts.kinds);
const want = (kind) =>!wanted || wanted.has(kind);
const shortChapterWords = intOption(opts.shortChapterWords, 500, 0, 1000000);
const defaultTargetWords = toTarget(opts.defaultTargetWords);
const foreshadowWindow = intOption(opts.foreshadowWindow, 20, 0, 100000);
const maxItems = intOption(opts.maxItems, 300, 0, 100000);

const live = liveChapters(book);
const byId = liveById(live);
const items = [];
const usedIds = new Set();
let seq = 0;

function push(kind, severity, title, detail, entry, sourceId) {
const chapterIndex = entry? entry.index: null;
let id = kind + ":" + (sourceId!= null && sourceId!== ""? String(sourceId)
: chapterIndex!= null? chapterIndex: seq);
if (usedIds.has(id)) id = id + "#" + seq;
usedIds.add(id);
const chapterPart = chapterIndex == null? "999999": String(chapterIndex).padStart(6, "0");
items.push({
id,
kind,
kindLabel: KIND_LABELS[kind],
severity,
title,
detail,
chapterIndex,
chapterId: entry && entry.chapter.id!= null? entry.chapter.id: null,
chapterTitle: entry? entry.title: "",
sortKey: SEVERITY_RANK[severity] + "-" + chapterPart + "-" +
KIND_RANK[kind] + "-" + String(seq).padStart(7, "0"),
_seq: seq,
});
seq++;
}

// 1) 未完成待办
if (want("todo")) {
asArray(book.todos).forEach((todo, i) => {
if (!isObj(todo) || cleanBool(todo.done)) return;
const text = asText(todo.text).trim();
if (!text) return;
const severity = todoSeverity(todo.priority);
const entry = lookupChapter(byId, todo.chapterId);
let detail = "未完成待办（" + TODO_PRIORITY_LABELS[severity] + "）";
const tag = asText(todo.tag).trim();
if (tag) detail += " · 标签：" + tag;
if (todo.chapterId!= null && todo.chapterId!== "" &&!entry) {
detail += " · 关联章节不存在或已删除";
}
push("todo", severity, truncate(text, 80), detail, entry,
todo.id!= null && todo.id!== ""? todo.id: "i" + i);
});
}

// 2) 未解决批注
if (want("annotation")) {
asArray(book.annotations).forEach((ann, i) => {
if (!isObj(ann) || cleanBool(ann.resolved)) return;
const comment = asText(ann.comment).trim();
const quote = asText(ann.quote).trim();
if (!comment &&!quote) return;
const entry = lookupChapter(byId, ann.chapterId);
let detail = "未解决批注";
if (comment && quote) detail += " · 原文：「" + truncate(quote, 60) + "」";
if (ann.chapterId!= null && ann.chapterId!== "" &&!entry) {
detail += " · 关联章节不存在或已删除";
}
push("annotation", "medium", truncate(comment || quote, 80), detail, entry,
ann.id!= null && ann.id!== ""? ann.id: "i" + i);
});
}

// 3) 逐章：正文标记 / 空章 / 过短章 / 目标未达 / 缺章纲 / 缺摘要
for (const entry of live) {
const { chapter, words} = entry;
const content = asText(chapter.content);

if (want("marker") && content) {
for (const hit of scanTextMarkers(content)) {
push("marker", "medium",
"正文待补标记：" + truncate(hit.marker, 40),
makeExcerpt(content, hit.index, hit.marker.length),
entry, entry.index + "@" + hit.index);
}
}

if (words === 0) {
if (want("empty-chapter")) {
push("empty-chapter", "high", "空章：" + entry.title,
"正文为空，尚未动笔或内容已被清空。", entry);
}
} else if (want("short-chapter") && shortChapterWords > 0 && words < shortChapterWords) {
push("short-chapter", "medium", "过短章：" + entry.title,
"本章 " + words + " 字，低于 " + shortChapterWords + " 字的过短阈值。",
entry);
}

if (want("chapter-goal")) {
const progress = chapterGoalProgress(chapter, defaultTargetWords);
if (progress.target &&!progress.reached) {
const severity = progress.percent < 50? "high"
: progress.percent < 80? "medium": "low";
push("chapter-goal", severity, "本章目标未达：" + entry.title,
"已写 " + progress.words + " / 目标 " + progress.target +
" 字，还差 " + progress.remaining + " 字（完成 " + progress.percent + "%）。",
entry);
}
}

// 缺章纲/缺摘要只统计有正文的章，空章不刷屏。
if (words > 0) {
if (want("missing-outline") &&!asText(chapter.outline).trim()) {
push("missing-outline", "low", "缺章纲：" + entry.title,
"本章已有正文（" + words + " 字），但还没有章纲。", entry);
}
if (want("missing-summary") &&!asText(chapter.summary).trim()) {
push("missing-summary", "low", "缺摘要：" + entry.title,
"本章已有正文（" + words + " 字），但还没有摘要。", entry);
}
}
}

// 4) 久未回收伏笔（启发式，口径见文件头）
if (want("foreshadow") && foreshadowWindow > 0 && live.length > 0) {
const windowSize = Math.min(foreshadowWindow, live.length);
const recent = live.slice(live.length - windowSize);
const recentText = recent.map((e) => asText(e.chapter.content)).join("\n");
asArray(book.notes).forEach((note, i) => {
if (!isObj(note) || asText(note.type).trim()!== "伏笔") return;
if (isResolvedForeshadow(note)) return;
const title = asText(note.title).trim();
const keywords = foreshadowKeywords(title);
if (!keywords.length) return;
if (keywords.some((kw) => recentText.includes(kw))) return;
// 找全书最近一次出现，供 detail 说明「多久没提了」。
let lastSeen = null;
for (let k = live.length - 1; k >= 0; k--) {
const text = asText(live[k].chapter.content);
if (keywords.some((kw) => text.includes(kw))) { lastSeen = live[k]; break;}
}
const detail = "关键词「" + keywords.join("、") + "」在最近 " + windowSize +
" 章正文中未出现" +
(lastSeen
? "；最近一次出现于「" + lastSeen.title + "」。"
: "；全书正文均未出现，请确认标题关键词是否写进了正文。");
push("foreshadow", "medium",
"伏笔久未回收：" + truncate(title || keywords.join("、"), 60),
detail, null,
note.id!= null && note.id!== ""? note.id: "i" + i);
});
}

items.sort((a, b) =>
SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
(a.chapterIndex == null? Infinity: a.chapterIndex) -
(b.chapterIndex == null? Infinity: b.chapterIndex) ||
KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
a._seq - b._seq);

const byKind = {};
KINDS.forEach((k) => { byKind[k] = 0;});
const bySeverity = { high: 0, medium: 0, low: 0};
for (const item of items) {
byKind[item.kind]++;
bySeverity[item.severity]++;
}
const totalItems = items.length;
const truncated = totalItems > maxItems;
const visible = items.slice(0, maxItems).map((item) => {
const copy = Object.assign({}, item);
delete copy._seq;
return copy;
});

const hints = [];
if (totalItems === 0) {
hints.push(live.length === 0
? "暂无未删章节，也没有遗留事项。"
: "暂无遗留事项，修订工作台已清空。");
} else {
if (bySeverity.high > 0) {
hints.push("有 " + bySeverity.high + " 项高优先级事项，建议先处理。");
}
if (byKind.foreshadow > 0) {
hints.push("伏笔提醒按标题关键词在正文中的出现情况启发式判断，不代表语义上未回收，请人工确认。");
}
if (truncated) {
hints.push("事项共 " + totalItems + " 项，清单只列前 " + visible.length +
" 项，处理一批后重新扫描可看其余。");
}
}

return {
items: visible,
summary: {
total: totalItems,
byKind,
bySeverity,
chapterCount: live.length,
},
hints,
truncated,
totalItems,
};
}

/* ================= 清单纯文本 ================= */

function workbenchText(result, novelTitle) {
const items = Array.isArray(result)? result
: isObj(result) && Array.isArray(result.items)? result.items: [];
const clean = items.filter((it) => isObj(it) && SEVERITY_RANK[it.severity]!= null);
const title = asText(novelTitle).trim() ||
(isObj(result)? asText(result.novelTitle).trim(): "");
const counts = { high: 0, medium: 0, low: 0};
clean.forEach((it) => { counts[it.severity]++;});
const totalItems = isObj(result) && Number.isFinite(Number(result.totalItems))
? Math.max(clean.length, Math.floor(Number(result.totalItems)))
: clean.length;
const truncated = isObj(result) && result.truncated === true && totalItems > clean.length;

const lines = [];
lines.push(title? "《" + title + "》修订工作台清单": "修订工作台清单");
lines.push("共 " + totalItems + " 项（高 " + counts.high + " · 中 " +
counts.medium + " · 低 " + counts.low + "）" +
(truncated? "，以下仅列前 " + clean.length + " 项": ""));
if (!clean.length) {
lines.push("");
lines.push("暂无遗留事项。");
return lines.join("\n");
}
for (const severity of ["high", "medium", "low"]) {
const group = clean.filter((it) => it.severity === severity);
if (!group.length) continue;
lines.push("");
lines.push("\u3010" + SEVERITY_LABELS[severity] + "优先级\u3011（" + group.length + " 项）");
for (const item of group) {
const label = KIND_LABELS[item.kind] || asText(item.kindLabel).trim() || "事项";
let line = "- [" + label + "] " + asText(item.title).trim();
const chapterTitle = asText(item.chapterTitle).trim();
if (chapterTitle &&!line.endsWith("：" + chapterTitle) &&
!line.includes("（" + chapterTitle + "）")) line += "（" + chapterTitle + "）";
const detail = asText(item.detail).trim();
if (detail) line += " — " + detail;
lines.push(line);
}
}
return lines.join("\n");
}

/* ================= 阅读书签进度 ================= */

function bookmarkProgress(novel, bookmark) {
const live = liveChapters(novel);
const totalWords = live.reduce((sum, e) => sum + e.words, 0);
const empty = {
chapterIndex: null, chapterId: null, chapterTitle: "",
ratio: 0, bookPercent: 0, readWords: 0, totalWords, valid: false,
};
if (!live.length) return empty;

const bm = isObj(bookmark)? bookmark: {};
let entry = null;
if (bm.chapterId!= null && bm.chapterId!== "") {
entry = lookupChapter(liveById(live), bm.chapterId);
} else if (Number.isFinite(Number(bm.chapterIndex)) && bm.chapterIndex!= null) {
const idx = Math.floor(Number(bm.chapterIndex));
entry = live.find((e) => e.index === idx) || null;
}
const valid =!!entry;
if (!entry) entry = live[0]; // 章节不存在/已删：回退第一未删章，从头开始
const ratioRaw = Number(bm.ratio);
const ratio = valid && Number.isFinite(ratioRaw)
? Math.min(1, Math.max(0, ratioRaw)): 0;

let before = 0;
for (const e of live) {
if (e === entry) break;
before += e.words;
}
const readWords = Math.round(before + entry.words * ratio);
return {
chapterIndex: entry.index,
chapterId: entry.chapter.id!= null? entry.chapter.id: null,
chapterTitle: entry.title,
ratio,
bookPercent: totalWords? round1((readWords / totalWords) * 100): 0,
readWords,
totalWords,
valid,
};
}

return {
revisionWorkbench,
workbenchText,
chapterGoalProgress,
bookmarkProgress,
KINDS: KINDS.slice(),
KIND_LABELS: Object.assign({}, KIND_LABELS),
SEVERITY_LABELS: Object.assign({}, SEVERITY_LABELS),
};
});
