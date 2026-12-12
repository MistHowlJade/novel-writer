"use strict";
/*
* 墨间 · 人物出场矩阵与章节字数体检纯函数模块（cast-tools）
* 浏览器中挂到 window.MojianCastTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
* 不修改入参；非法入参一律容忍（返回空结果 / 零值），不抛错。文案为简体中文。
*
* 约定（与 app 其它模块一致）：
* - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters
* 数组下标，方便 UI 跳章定位。缺席 / 连续区间按「未删章序列」计数，
* fromIndex / toIndex 仍是原下标。
* - 字数口径与 core.js 一致：去掉全部空白后的字符数。
* - 人物设定卡 = notes 中 type 为「人物」（兼容「角色」）的卡；其它类型不计。
* - 别名口径与 rhythm-tools 一致：标题以「/」「／」「|」分隔时第一段为主名、
* 其余段为别名（如「沈青/阿青」）；卡内正文「别名：晚晚、小晚」一行
* （「又称 / 外号 / 昵称」同等对待）冒号后按「、，,/／|；;」拆出别名。
* 同名卡合并、别名并集；别名与他人主名冲突时以主名为准，
* 重复别名只保留先出现者。提及计数长词优先并遮罩命中区间，
* 避免「青云」在「青云宗」里重复计数；别名提及归一计入主名。
* - 提及只数章节正文 content，不数章节标题与设定卡内容。
*
* API：
* castMatrix(chapters, notes, options?) -> { characters, summary, totalChapters}
* options: { fullMatrix=false, partnerLimit=5, absentThreshold=10, minNameLength=2}
* characters 每人：{ noteId, name, aliases, totalMentions, chaptersPresent,
* presenceRate, firstChapterIndex, firstChapterTitle, lastChapterIndex,
* lastChapterTitle, absentChapters, longestAbsence:{fromIndex,toIndex,length},
* perChapter:[{chapterIndex,count}], partners:[{noteId,name,coChapters}]}
* 按出场率、出场章数、提及数降序（同数按设定卡顺序）。
* perChapter 默认只含出场章省体积；fullMatrix=true 时含全部未删章（缺席章 count=0）。
* absentChapters = 距最近一次出场已缺席的未删章数；从未出场者为未删章总数，
* longestAbsence 为全程区间。曾经出场且 absentChapters >= absentThreshold
* 的人物进入 summary.disappearing（消失提醒），从未出场者单列 neverAppeared。
* castMatrixText(matrix, novelTitle?) -> 可复制的纯文本报告（每人一行）
* chapterWordStats(chapters, options?) ->
* { chapters, stats, distribution, shortChapters, longChapters,
* emptyChapters, shortRuns, trend, hints}
* options: { buckets, shortRatio=0.5, longRatio=1.8,
* shortRun=3, shortRunRatio=0.7}
* chapters 逐未删章：{ chapterIndex, chapterTitle, words, status, statusLabel}
* status: empty / short / long / normal（空章优先于异常短）。
* stats: { totalWords, chapterCount, averageWords, medianWords, minWords,
* maxWords, shortest, longest, standardDeviation}（标准差为总体标准差）
* distribution 默认分桶 <1000 / 1000-1999 / 2000-2999 / 3000-3999 /
* 4000-4999 / ≥5000；options.buckets 可传边界数组（如 [1000,3000]）
* 或 [{label?,min,max}]（max 为含界，null 表示无上限）。
* 异常短 = 0 < 字数 < 中位数×shortRatio；异常长 = 字数 > 中位数×longRatio；
* 空章 = 字数 0；连续短章 = 连续 >= shortRun 章低于中位数×shortRunRatio
* （空章也算低于，故可同时出现在 emptyChapters 与 shortRuns）。
* trend 前半书（floor(n/2) 章）vs 后半书；不足 2 章时为 null，不误报。
* chapterWordStatsText(result, novelTitle?) -> 可复制的纯文本报告
* DEFAULT_BUCKETS 常量
*/
(function (root, factory) {
var api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianCastTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) {
if (v == null) return "";
if (typeof v === "string") return v;
if (typeof v === "number" || typeof v === "boolean") return String(v);
return "";
}
function isObj(v) { return!!v && typeof v === "object" &&!Array.isArray(v);}
// 与 core.js 一致的字数口径：去全部空白后计字符。
function wordCount(text) { return asText(text).replace(/\s/g, "").length;}
function clampNum(v, fallback, min, max) {
var n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function round1(n) { return Math.round(n * 10) / 10;}
function round2(n) { return Math.round(n * 100) / 100;}
function round4(n) { return Math.round(n * 10000) / 10000;}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim();}
function pct(rate) {
var p = Math.round((Number(rate) || 0) * 1000) / 10;
return (p % 1 === 0? String(Math.round(p)): String(p)) + "%";
}

// 章节入参容忍：数组，或 { chapters: [...]}（整本书对象）。
function chapterList(chapters) {
if (Array.isArray(chapters)) return chapters;
if (isObj(chapters) && Array.isArray(chapters.chapters)) return chapters.chapters;
return [];
}
function noteList(notes) {
if (Array.isArray(notes)) return notes;
if (isObj(notes) && Array.isArray(notes.notes)) return notes.notes;
return [];
}
// 有效章节（排除回收站与非对象），保留原始下标。
function activeChapters(chapters) {
var out = [];
chapterList(chapters).forEach(function (ch, i) {
if (!isObj(ch) || ch.trashed) return;
out.push({
chapterIndex: i,
title: chapterTitle(ch, i),
content: asText(ch.content)
});
});
return out;
}

/* ================= 人物卡提取（别名口径同 rhythm-tools） ================= */

var ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
var TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

function cleanTermName(raw, minLen) {
var s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/[（(\]]*[）)】\]]\s*$/, "") // 去尾部括号标注，如「沈青（女主）」
.replace(/^[「『《\]）)”"']+$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
var parts = s.split(/[:：]/);
var left = parts[0].trim(), right = parts.slice(1).join("：").trim();
// 「人物：沈青」取右边；「沈青：女主」取左边（同 rhythm-tools 冒号口径）。
s = TITLE_LABEL_RE.test(left) && right? right: left;
}
var suffixes = ["设定卡", "人物卡", "角色卡", "设定", "介绍"];
for (var i = 0; i < suffixes.length; i++) {
var suf = suffixes[i];
if (s.length - suf.length >= minLen && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break;}
}
if (s.length < minLen || s.length > 20) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null;
if (/^\d+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

function isCharacterNote(note) {
if (!isObj(note)) return false;
var t = asText(note.type).trim();
return t === "人物" || t === "角色";
}

// 人物词条表：同名合并、别名并集、冲突处理（口径同 rhythm-tools extractTerms，
// 只是这里只收人物 / 角色卡）。
function extractCharacters(notes, minLen) {
var terms = [];
var byName = new Map();
noteList(notes).forEach(function (note) {
if (!isCharacterNote(note)) return;
var titleParts = asText(note.title).split(/[/／|]/);
var name = cleanTermName(titleParts[0], minLen);
if (!name) return;
var rawAliases = titleParts.slice(1);
var content = asText(note.content);
var m;
ALIAS_LINE_RE.lastIndex = 0;
while ((m = ALIAS_LINE_RE.exec(content))!== null) {
m[1].split(/[、，,/／|；;·\s]+/).forEach(function (piece) { rawAliases.push(piece);});
}
var aliases = [];
rawAliases.forEach(function (raw) {
var a = cleanTermName(raw, minLen);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
});
var existing = byName.get(name);
if (existing) {
aliases.forEach(function (a) {
if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);
});
} else {
var term = {
noteId: note.id!= null? note.id: null,
name: name,
aliases: aliases,
order: terms.length
};
byName.set(name, term);
terms.push(term);
}
});
// 别名冲突：与他人主名冲突以主名为准；重复别名只保留先出现者。
var claimed = new Set(terms.map(function (t) { return t.name;}));
terms.forEach(function (term) {
term.aliases = term.aliases.filter(function (a) {
if (claimed.has(a)) return false;
claimed.add(a);
return true;
});
term.names = [term.name].concat(term.aliases);
});
return terms;
}

// 在一段正文里数各人物提及：全部名字长词优先遮罩，别名计入主名。
// 返回与 terms 等长的计数数组。
function countTermsInText(text, terms) {
var counts = terms.map(function () { return 0;});
if (!text ||!terms.length) return counts;
var flat = [];
terms.forEach(function (term, ti) {
term.names.forEach(function (name) { flat.push({ name: name, ti: ti, order: term.order});});
});
flat.sort(function (a, b) { return b.name.length - a.name.length || a.order - b.order;});
var masked = text;
flat.forEach(function (item) {
var idx = masked.indexOf(item.name);
if (idx < 0) return;
var chars = masked.split("");
while (idx >= 0) {
counts[item.ti]++;
for (var i = idx; i < idx + item.name.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(item.name, idx + item.name.length);
}
masked = chars.join("");
});
return counts;
}

/* ================= 1. 人物出场矩阵 ================= */

function castMatrix(chapters, notes, options) {
var opts = isObj(options)? options: {};
var fullMatrix =!!opts.fullMatrix;
var partnerLimit = clampInt(opts.partnerLimit, 5, 0, 1000);
var absentThreshold = clampInt(opts.absentThreshold, 10, 1, 100000);
var minLen = clampInt(opts.minNameLength, 2, 1, 20);

var active = activeChapters(chapters);
var total = active.length;
var terms = extractCharacters(notes, minLen);

// perTermCounts[ti][pos] = 该人物在未删序列第 pos 章的提及数。
var perTermCounts = terms.map(function () { return active.map(function () { return 0;});});
active.forEach(function (a, pos) {
var counts = countTermsInText(a.content, terms);
counts.forEach(function (c, ti) { perTermCounts[ti][pos] = c;});
});
// 出场位置集合（未删序列下标），供搭档共现计算。
var presentPos = perTermCounts.map(function (counts) {
var set = new Set();
counts.forEach(function (c, pos) { if (c > 0) set.add(pos);});
return set;
});

var characters = terms.map(function (term, ti) {
var counts = perTermCounts[ti];
var totalMentions = 0;
var firstPos = -1, lastPos = -1;
var perChapter = [];
counts.forEach(function (c, pos) {
totalMentions += c;
if (c > 0) {
if (firstPos < 0) firstPos = pos;
lastPos = pos;
}
if (fullMatrix || c > 0) {
perChapter.push({ chapterIndex: active[pos].chapterIndex, count: c});
}
});
var chaptersPresent = presentPos[ti].size;

// 最长连续缺席：含首现前、两次出场之间、最近出场之后三类区间；
// 从未出场则为全程；每章都出场（或无未删章）length=0、from/to 为 null。
var longest = { fromIndex: null, toIndex: null, length: 0};
var runStart = -1;
for (var pos = 0; pos <= total; pos++) {
var absent = pos < total && counts[pos] <= 0;
if (absent && runStart < 0) runStart = pos;
if (!absent && runStart >= 0) {
var len = pos - runStart;
if (len > longest.length) {
longest = {
fromIndex: active[runStart].chapterIndex,
toIndex: active[pos - 1].chapterIndex,
length: len
};
}
runStart = -1;
}
}

// 同场搭档：与本人同章出场的其他人物，按同场章数降序。
var partners = [];
if (partnerLimit > 0 && chaptersPresent > 0) {
terms.forEach(function (other, oi) {
if (oi === ti) return;
var co = 0;
presentPos[ti].forEach(function (p) { if (presentPos[oi].has(p)) co++;});
if (co > 0) {
partners.push({ noteId: other.noteId, name: other.name, coChapters: co, _order: other.order});
}
});
partners.sort(function (a, b) { return b.coChapters - a.coChapters || a._order - b._order;});
partners = partners.slice(0, partnerLimit).map(function (p) {
return { noteId: p.noteId, name: p.name, coChapters: p.coChapters};
});
}

return {
noteId: term.noteId,
name: term.name,
aliases: term.aliases.slice(),
totalMentions: totalMentions,
chaptersPresent: chaptersPresent,
presenceRate: total? round4(chaptersPresent / total): 0,
firstChapterIndex: firstPos >= 0? active[firstPos].chapterIndex: null,
firstChapterTitle: firstPos >= 0? active[firstPos].title: null,
lastChapterIndex: lastPos >= 0? active[lastPos].chapterIndex: null,
lastChapterTitle: lastPos >= 0? active[lastPos].title: null,
absentChapters: lastPos >= 0? total - 1 - lastPos: total,
longestAbsence: longest,
perChapter: perChapter,
partners: partners,
_order: term.order
};
});

characters.sort(function (a, b) {
return b.presenceRate - a.presenceRate ||
b.chaptersPresent - a.chaptersPresent ||
b.totalMentions - a.totalMentions ||
a._order - b._order;
});
characters = characters.map(function (c) {
var copy = Object.assign({}, c);
delete copy._order;
return copy;
});

var neverAppeared = characters
.filter(function (c) { return c.chaptersPresent === 0;})
.map(function (c) { return c.name;});
var disappearing = characters
.filter(function (c) { return c.chaptersPresent > 0 && c.absentChapters >= absentThreshold;})
.map(function (c) {
return {
noteId: c.noteId,
name: c.name,
absentChapters: c.absentChapters,
lastChapterIndex: c.lastChapterIndex,
lastChapterTitle: c.lastChapterTitle,
message: "「" + c.name + "」已连续 " + c.absentChapters + " 章未出场（上次在第 " +
(c.lastChapterIndex + 1) + " 章），再不回来读者可能忘了他/她。"
};
})
.sort(function (a, b) { return b.absentChapters - a.absentChapters;});

function brief(c) {
return c? {
noteId: c.noteId, name: c.name, presenceRate: c.presenceRate,
chaptersPresent: c.chaptersPresent, totalMentions: c.totalMentions
}: null;
}
// characters 已按出场率降序：首位最高、末位最低（同率时提及多者靠前）。
var mostPresent = characters.length? brief(characters[0]): null;
var leastPresent = characters.length? brief(characters[characters.length - 1]): null;

var summary = {
totalChapters: total,
characterCount: characters.length,
appearedCount: characters.length - neverAppeared.length,
neverAppearedCount: neverAppeared.length,
neverAppeared: neverAppeared,
disappearingCount: disappearing.length,
disappearing: disappearing,
absentThreshold: absentThreshold,
mostPresent: mostPresent,
leastPresent: leastPresent,
highestPresenceRate: mostPresent? mostPresent.presenceRate: 0,
lowestPresenceRate: leastPresent? leastPresent.presenceRate: 0
};

return { characters: characters, summary: summary, totalChapters: total};
}

/* ================= 2. 出场矩阵纯文本报告 ================= */

function castMatrixText(matrix, novelTitle) {
var characters = [];
var summary = null;
var total = null;
if (Array.isArray(matrix)) {
characters = matrix.filter(isObj);
} else if (isObj(matrix)) {
if (Array.isArray(matrix.characters)) characters = matrix.characters.filter(isObj);
else if (Array.isArray(matrix.matrix)) characters = matrix.matrix.filter(isObj);
if (isObj(matrix.summary)) summary = matrix.summary;
if (Number.isFinite(Number(matrix.totalChapters))) total = Number(matrix.totalChapters);
}
if (total == null && summary && Number.isFinite(Number(summary.totalChapters))) {
total = Number(summary.totalChapters);
}

var title = oneLine(novelTitle);
var lines = [];
lines.push(title? "《" + title + "》人物出场矩阵": "人物出场矩阵");
lines.push("人物 " + characters.length + " 位" +
(total!= null? "，未删章节 " + total + " 章": "") +
(summary && summary.mostPresent
? "；出场率最高「" + oneLine(summary.mostPresent.name) + "」" + pct(summary.mostPresent.presenceRate)
: "") +
(summary && summary.leastPresent && characters.length > 1
? "，最低「" + oneLine(summary.leastPresent.name) + "」" + pct(summary.leastPresent.presenceRate)
: ""));
if (!characters.length) {
lines.push("暂无人物设定卡（type 为「人物」或「角色」），无出场数据。");
return lines.join("\n");
}

characters.forEach(function (c) {
var name = oneLine(c.name) || "未命名";
var aliases = Array.isArray(c.aliases)? c.aliases.map(oneLine).filter(Boolean): [];
var head = name + (aliases.length? "（别名：" + aliases.join("、") + "）": "");
var present = Number(c.chaptersPresent) || 0;
var rate = Number(c.presenceRate) || 0;
var first = c.firstChapterIndex == null
? "未出场"
: "第" + (Number(c.firstChapterIndex) + 1) + "章" +
(c.firstChapterTitle? "《" + oneLine(c.firstChapterTitle) + "》": "");
var last = c.lastChapterIndex == null
? "未出场"
: "第" + (Number(c.lastChapterIndex) + 1) + "章" +
(c.lastChapterTitle? "《" + oneLine(c.lastChapterTitle) + "》": "");
var absent = Number(c.absentChapters) || 0;
var longest = isObj(c.longestAbsence)? c.longestAbsence: null;
var longestText = longest && Number(longest.length) > 0
? "，最长缺席 " + Number(longest.length) + " 章" +
(longest.fromIndex!= null
? "（第" + (Number(longest.fromIndex) + 1) + "–" + (Number(longest.toIndex) + 1) + "章）"
: "")
: "";
var partners = Array.isArray(c.partners)? c.partners.filter(isObj): [];
var partnerText = partners.length
? partners.map(function (p) {
return oneLine(p.name) + "（" + (Number(p.coChapters) || 0) + "章）";
}).join("、")
: "无";
lines.push(
head + "：出场率 " + pct(rate) +
"（" + present + (total!= null? "/" + total: "") + "章），提及 " +
(Number(c.totalMentions) || 0) + " 次，首现 " + first + "，最近 " + last +
"，缺席 " + absent + " 章" + (present === 0? "（从未出场）": "") +
longestText + "，搭档：" + partnerText
);
});

var never = summary && Array.isArray(summary.neverAppeared)
? summary.neverAppeared.map(oneLine).filter(Boolean)
: characters.filter(function (c) { return!(Number(c.chaptersPresent) > 0);})
.map(function (c) { return oneLine(c.name);}).filter(Boolean);
if (never.length) lines.push("从未出场：" + never.join("、") + "（有设定卡但正文未登场）");

var disappearing = summary && Array.isArray(summary.disappearing)
? summary.disappearing.filter(isObj): [];
disappearing.forEach(function (d) {
lines.push("消失提醒：" + (oneLine(d.message) ||
("「" + oneLine(d.name) + "」已缺席 " + (Number(d.absentChapters) || 0) + " 章")));
});

return lines.join("\n");
}

/* ================= 3. 章节字数体检 ================= */

var DEFAULT_BUCKETS = [
{ label: "<1000", min: 0, max: 999},
{ label: "1000-1999", min: 1000, max: 1999},
{ label: "2000-2999", min: 2000, max: 2999},
{ label: "3000-3999", min: 3000, max: 3999},
{ label: "4000-4999", min: 4000, max: 4999},
{ label: "≥5000", min: 5000, max: null}
];

function bucketLabel(min, max) {
if (max == null) return "≥" + min;
if (min <= 0) return "<" + (max + 1);
return min + "-" + max;
}

// buckets 容忍两种写法：边界数组 [1000,3000]，或 [{label?,min,max}]。
// 非法 / 空则回退默认分桶。返回新数组，不改入参。
function normalizeBuckets(raw) {
if (!Array.isArray(raw) ||!raw.length) {
return DEFAULT_BUCKETS.map(function (b) { return { label: b.label, min: b.min, max: b.max};});
}
if (raw.every(function (v) { return Number.isFinite(Number(v)) && typeof v!== "object";})) {
var bounds = Array.from(new Set(raw.map(function (v) {
return Math.max(0, Math.floor(Number(v)));
}))).sort(function (a, b) { return a - b;});
if (!bounds.length) return normalizeBuckets(null);
if (bounds[0]!== 0) bounds.unshift(0);
return bounds.map(function (min, i) {
var max = i + 1 < bounds.length? bounds[i + 1] - 1: null;
return { label: bucketLabel(min, max), min: min, max: max};
});
}
var out = [];
raw.forEach(function (b) {
if (!isObj(b)) return;
// 空对象 / 无任何边界信息视为非法条目，跳过（全非法时回退默认分桶）。
if (b.min == null && b.max == null && b.maxExclusive == null) return;
var min = Number.isFinite(Number(b.min))? Math.max(0, Math.floor(Number(b.min))): 0;
var max = null;
if (b.max!= null && Number.isFinite(Number(b.max))) max = Math.floor(Number(b.max));
else if (b.maxExclusive!= null && Number.isFinite(Number(b.maxExclusive))) {
max = Math.floor(Number(b.maxExclusive)) - 1;
}
if (max!= null && max < min) return;
out.push({
label: oneLine(b.label) || bucketLabel(min, max),
min: min,
max: max
});
});
if (!out.length) return normalizeBuckets(null);
out.sort(function (a, b) { return a.min - b.min;});
return out;
}

function medianOf(sorted) {
if (!sorted.length) return 0;
var mid = Math.floor(sorted.length / 2);
return sorted.length % 2? sorted[mid]: (sorted[mid - 1] + sorted[mid]) / 2;
}

var STATUS_LABELS = { empty: "空章", short: "异常短", long: "异常长", normal: "正常"};

function chapterWordStats(chapters, options) {
var opts = isObj(options)? options: {};
var shortRatio = clampNum(opts.shortRatio, 0.5, 0.01, 10);
var longRatio = clampNum(opts.longRatio, 1.8, 0.01, 100);
var shortRunMin = clampInt(opts.shortRun, 3, 2, 100000);
var shortRunRatio = clampNum(opts.shortRunRatio, 0.7, 0.01, 10);
var buckets = normalizeBuckets(opts.buckets);

var active = activeChapters(chapters);
var wordsList = active.map(function (a) { return wordCount(a.content);});
var n = active.length;
var totalWords = wordsList.reduce(function (s, w) { return s + w;}, 0);
var sorted = wordsList.slice().sort(function (a, b) { return a - b;});
var median = medianOf(sorted);
var average = n? totalWords / n: 0;
var variance = n
? wordsList.reduce(function (s, w) { return s + (w - average) * (w - average);}, 0) / n
: 0;
var stdDev = Math.sqrt(variance);

function statusOf(words) {
if (words === 0) return "empty";
if (median > 0 && words < median * shortRatio) return "short";
if (median > 0 && words > median * longRatio) return "long";
return "normal";
}

var chapterRows = active.map(function (a, pos) {
var status = statusOf(wordsList[pos]);
return {
chapterIndex: a.chapterIndex,
chapterTitle: a.title,
words: wordsList[pos],
status: status,
statusLabel: STATUS_LABELS[status]
};
});

var shortest = null, longest = null;
chapterRows.forEach(function (row) {
if (!shortest || row.words < shortest.words) shortest = row;
if (!longest || row.words > longest.words) longest = row;
});
function briefChapter(row) {
return row? {
chapterIndex: row.chapterIndex, chapterTitle: row.chapterTitle, words: row.words
}: null;
}

var stats = {
totalWords: totalWords,
chapterCount: n,
averageWords: round1(average),
medianWords: median,
minWords: n? sorted[0]: 0,
maxWords: n? sorted[n - 1]: 0,
shortest: briefChapter(shortest),
longest: briefChapter(longest),
standardDeviation: round2(stdDev)
};

var distribution = buckets.map(function (b) {
var count = wordsList.filter(function (w) {
return w >= b.min && (b.max == null || w <= b.max);
}).length;
return {
label: b.label, min: b.min, max: b.max, count: count,
ratio: n? round4(count / n): 0
};
});

function anomalyRows(status) {
return chapterRows.filter(function (r) { return r.status === status;})
.map(function (r) {
return {
chapterIndex: r.chapterIndex,
chapterTitle: r.chapterTitle,
words: r.words,
status: r.status,
ratioToMedian: median > 0? round4(r.words / median): null
};
});
}
var shortChapters = anomalyRows("short");
var longChapters = anomalyRows("long");
var emptyChapters = anomalyRows("empty");

// 连续短章区间：按未删序列，低于中位数×shortRunRatio（空章亦算低于）。
var shortRuns = [];
if (median > 0) {
var threshold = median * shortRunRatio;
var runStart = -1;
for (var pos = 0; pos <= n; pos++) {
var hit = pos < n && wordsList[pos] < threshold;
if (hit && runStart < 0) runStart = pos;
if (!hit && runStart >= 0) {
var len = pos - runStart;
if (len >= shortRunMin) {
var runWords = wordsList.slice(runStart, pos);
shortRuns.push({
fromIndex: active[runStart].chapterIndex,
toIndex: active[pos - 1].chapterIndex,
length: len,
chapterIndexes: active.slice(runStart, pos).map(function (a) { return a.chapterIndex;}),
averageWords: round1(runWords.reduce(function (s, w) { return s + w;}, 0) / len),
message: "连续 " + len + " 章偏短（第 " + (active[runStart].chapterIndex + 1) +
"–" + (active[pos - 1].chapterIndex + 1) + " 章，平均 " +
Math.round(runWords.reduce(function (s, w) { return s + w;}, 0) / len) +
" 字，不到中位数 " + median + " 字的 " + Math.round(shortRunRatio * 100) +
"%），这一段可能写得仓促或在硬拆章。"
});
}
runStart = -1;
}
}
}

// 趋势：前半 floor(n/2) 章 vs 后半其余章；不足 2 章不给趋势。
var trend = null;
if (n >= 2) {
var half = Math.floor(n / 2);
var firstWords = wordsList.slice(0, half);
var secondWords = wordsList.slice(half);
var firstAvg = firstWords.reduce(function (s, w) { return s + w;}, 0) / firstWords.length;
var secondAvg = secondWords.reduce(function (s, w) { return s + w;}, 0) / secondWords.length;
var changeRate = firstAvg > 0? (secondAvg - firstAvg) / firstAvg: null;
var direction, conclusion;
if (changeRate == null) {
direction = secondAvg > 0? "longer": "stable";
conclusion = secondAvg > 0
? "前半书平均字数为 0（多为空章），后半书开始有正文，无法计算变化率。"
: "前后半书平均字数均为 0，暂无趋势可言。";
} else if (Math.abs(changeRate) < 0.1) {
direction = "stable";
conclusion = "后半书平均字数与前半书基本持平（变化 " +
(changeRate >= 0? "+": "") + Math.round(changeRate * 100) + "%），单章篇幅保持稳定。";
} else if (changeRate > 0) {
direction = "longer";
conclusion = "后半书平均比前半书长 " + Math.round(changeRate * 100) +
"%，单章信息量在增加、节奏在变慢；若非有意为之，可考虑拆章或精简。";
} else {
direction = "shorter";
conclusion = "后半书平均比前半书短 " + Math.round(Math.abs(changeRate) * 100) +
"%，节奏在变快；留意是否出现赶稿式缩水、场景交代不足。";
}
trend = {
firstHalfChapters: firstWords.length,
secondHalfChapters: secondWords.length,
firstHalfAverageWords: round1(firstAvg),
secondHalfAverageWords: round1(secondAvg),
changeRate: changeRate == null? null: round4(changeRate),
direction: direction,
conclusion: conclusion
};
}

var hints = [];
if (!n) {
hints.push("暂无未删章节，无字数数据可体检。");
} else {
if (emptyChapters.length) {
hints.push("有 " + emptyChapters.length + " 个空章（" +
emptyChapters.map(function (c) { return "第" + (c.chapterIndex + 1) + "章";}).join("、") +
"），确认是漏写、误建还是有意留白。");
}
if (shortChapters.length) {
hints.push("有 " + shortChapters.length + " 章异常短（不足中位数 " + median +
" 字的 " + Math.round(shortRatio * 100) + "%），可考虑与相邻章合并或补足场景。");
}
if (longChapters.length) {
hints.push("有 " + longChapters.length + " 章异常长（超过中位数 " + median +
" 字的 " + longRatio + " 倍），可考虑在转折点拆章。");
}
shortRuns.forEach(function (r) { hints.push(r.message);});
if (average > 0 && stdDev / average >= 0.5 && n >= 4) {
hints.push("章节字数波动较大（标准差 " + stats.standardDeviation +
" 字，约为平均的 " + Math.round(stdDev / average * 100) + "%），长短章交替明显。");
}
if (trend && trend.direction!== "stable") hints.push(trend.conclusion);
if (!hints.length) {
hints.push("章节字数整体较均衡，未发现空章、异常长短章或连续短章。");
}
}

return {
chapters: chapterRows,
stats: stats,
distribution: distribution,
shortChapters: shortChapters,
longChapters: longChapters,
emptyChapters: emptyChapters,
shortRuns: shortRuns,
trend: trend,
hints: hints
};
}

/* ================= 4. 字数体检纯文本报告 ================= */

function chapterWordStatsText(result, novelTitle) {
var r = isObj(result)? result: {};
var stats = isObj(r.stats)? r.stats: {};
var title = oneLine(novelTitle);
var lines = [];
lines.push(title? "《" + title + "》章节字数体检": "章节字数体检");

var chapterCount = Number(stats.chapterCount) || 0;
if (!chapterCount) {
lines.push("暂无未删章节，无字数数据可体检。");
return lines.join("\n");
}

function briefText(b) {
if (!isObj(b)) return "无";
return "第" + (Number(b.chapterIndex) + 1) + "章《" + oneLine(b.chapterTitle) + "》" +
(Number(b.words) || 0) + " 字";
}
lines.push(
"总字数 " + (Number(stats.totalWords) || 0) + " 字，未删章节 " + chapterCount +
" 章，平均 " + (Number(stats.averageWords) || 0) + " 字/章，中位数 " +
(Number(stats.medianWords) || 0) + " 字，标准差 " +
(Number(stats.standardDeviation) || 0) + " 字"
);
lines.push("最短：" + briefText(stats.shortest) + "；最长：" + briefText(stats.longest));

var distribution = Array.isArray(r.distribution)? r.distribution.filter(isObj): [];
if (distribution.length) {
lines.push("字数分布：" + distribution.map(function (d) {
return oneLine(d.label) + " 字 " + (Number(d.count) || 0) + " 章（" + pct(d.ratio) + "）";
}).join("；"));
}

function anomalyLine(label, list) {
var rows = Array.isArray(list)? list.filter(isObj): [];
if (!rows.length) return;
lines.push(label + "（" + rows.length + " 章）：" + rows.map(function (c) {
return "第" + (Number(c.chapterIndex) + 1) + "章《" + oneLine(c.chapterTitle) + "》" +
(Number(c.words) || 0) + " 字";
}).join("、"));
}
anomalyLine("空章", r.emptyChapters);
anomalyLine("异常短章", r.shortChapters);
anomalyLine("异常长章", r.longChapters);

var shortRuns = Array.isArray(r.shortRuns)? r.shortRuns.filter(isObj): [];
shortRuns.forEach(function (run) {
lines.push("连续短章：" + (oneLine(run.message) ||
("第" + (Number(run.fromIndex) + 1) + "–" + (Number(run.toIndex) + 1) +
" 章共 " + (Number(run.length) || 0) + " 章偏短")));
});

if (isObj(r.trend)) {
lines.push(
"趋势：前半书平均 " + (Number(r.trend.firstHalfAverageWords) || 0) +
" 字/章，后半书平均 " + (Number(r.trend.secondHalfAverageWords) || 0) + " 字/章" +
(r.trend.changeRate == null
? ""
: "（变化 " + (r.trend.changeRate >= 0? "+": "") +
Math.round(r.trend.changeRate * 100) + "%）") +
"。" + oneLine(r.trend.conclusion)
);
}

var hints = Array.isArray(r.hints)? r.hints.map(oneLine).filter(Boolean): [];
if (hints.length) {
lines.push("提示：");
hints.forEach(function (h) { lines.push("- " + h);});
}

return lines.join("\n");
}

return {
castMatrix: castMatrix,
castMatrixText: castMatrixText,
chapterWordStats: chapterWordStats,
chapterWordStatsText: chapterWordStatsText,
DEFAULT_BUCKETS: DEFAULT_BUCKETS.map(function (b) {
return { label: b.label, min: b.min, max: b.max};
})
};
});
