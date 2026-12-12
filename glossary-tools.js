"use strict";
/*
* 墨间 · 前情提要 / 地点势力统计 / 设定落地核对 / 术语表 / 灵感收件箱纯函数模块（glossary-tools）
* 浏览器中挂到 window.MojianGlossaryTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
* 不修改入参（返回的都是新对象 / 新数组）；非法入参一律容忍（返回空结果 / 零值），
* 不抛错。文案为简体中文。
*
* 约定（与 app 其它模块一致）：
* - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters
* 数组下标，方便 UI 跳章定位。缺席章数按「未删章序列」计数。
* - 章节摘要 / 章纲为兼容字段 chapter.summary / chapter.outline，缺失按空字符串看待。
* - 设定卡 notes = [{ id, type, title, content, pinned?}]，type 含
* 人物 / 世界观 / 大纲 / 伏笔 / 灵感 等。
* - 别名口径与 rhythm-tools / cast-tools 一致：标题以「/」「／」「|」分隔时第一段为
* 主名、其余段为别名（如「沈青/阿青」）；卡内正文「别名：晚晚、小晚」一行
* （「又称 / 外号 / 昵称」同等对待）冒号后按「、，,/／|；;」拆出别名；
* 另容忍卡上直接带 aliases 数组字段。主名轻清洗：去「人物：」式标签前缀、
* 去尾部括号标注与「设定卡 / 设定 / 介绍」后缀；含句读、超长（>20 字）或
* 短于 minNameLength（默认 2）的候选视为不是词条名，跳过。
* - 提及只数章节正文 content，不数章节标题与设定卡内容；计数长词优先并遮罩
* 命中区间，避免「青云」在「青云宗」里重复计数；别名提及归一计入主名。
* - 别名冲突口径同 rhythm / cast：别名与他人主名冲突时以主名为准（该别名不给
* 声明它的卡计提及），同一别名被多卡声明时只保留先出现者计提及。
* 与 rhythm / cast 不同的是 glossaryCheck 不合并同名卡（核对就是要把重复卡
* 暴露出来），逐卡返回词条并在 conflicts 里报告；placeStats 是统计视图，
* 同名地点卡按既有口径合并（别名并集、noteIds 收集全部卡 id）。
*
* API：
* recapText(chapters, options?) -> { text, coveredChapters, missingSummary, totalChapters, chapters}
* options: { recentN（只取最近 N 章，0 = 不取，非法 = 全部）, includeTitles=true,
* useOutlineFallback=true, novelTitle?（给了才加标题行）}
* missingSummary: [{ chapterIndex, chapterTitle}]（含已用章纲兜底的章）；
* chapters 逐覆盖章：{ chapterIndex, chapterTitle, source: summary|outline|missing}。
* placeStats(chapters, notes, options?) -> { places, summary, totalChapters, hints}
* 只取 type 为 世界观 / 地点 / 势力 的卡。places 每条：{ noteId, noteIds, name,
* type, aliases, totalMentions, chaptersPresent, presenceRate, firstChapterIndex,
* firstChapterTitle, lastChapterIndex, lastChapterTitle, absentChapters}，
* 按登场率、登场章数、提及数降序（同数按设定卡顺序）。
* summary: { totalChapters, placeCount, appearedCount, neverAppearedCount,
* mainStage（登场率最高者简报，无一登场时为 null）, longAbsent（久未登场，
* 缺席 >= options.absentThreshold，默认 15；从未登场者不入此列）,
* neverAppeared（设定未落地，名字数组）, noSceneChapters（无任何地点词条
* 出现的章 [{ chapterIndex, chapterTitle}]）, noSceneChapterCount, absentThreshold}
* glossaryCheck(chapters, notes, options?) -> { terms, conflicts, summary, hints}
* 覆盖人物（兼容「角色」）+ 世界观 / 地点 / 势力 卡，逐卡一条、保持设定卡顺序。
* terms 每条：{ noteId, name, type, aliases, totalMentions, chaptersPresent,
* firstChapterIndex, firstChapterTitle, lastChapterIndex, lastChapterTitle,
* landed, emptyCard}（aliases 为卡上声明的全部别名，含冲突别名；
* 提及计数时冲突别名按上文口径不生效）。
* conflicts: [{ type, message, names, noteIds}]，type 为
* duplicate-name（两张卡同名）/ alias-main-conflict（别名与他人主名冲突）/
* shared-alias（同一别名归属多卡；已是他人主名的别名只报前一类，不重复报）。
* summary: { totalChapters, termCount, landedCount, unlandedCount, unlanded,
* emptyCardCount, emptyCards, conflictCount, byType}
* glossaryText(check, novelTitle?) -> 术语表纯文本（check 也可直接传 terms 数组；
* novelTitle 可传字符串或 { title}）。已落地与未落地分段，未落地单独标注，
* 有冲突时附冲突段。
* inboxTools: 灵感速记收件箱数据层（state 级兼容字段 inbox 数组，
* item = { id, text, createdAt, tag?}；存储顺序为旧→新，展示用 sortInbox）。
* normalizeInbox(list, options?) 清洗 -> 新数组（丢空白项、补 id / createdAt、
* id 重复时后者加后缀保唯一、text 截断 2000 字、tag 截断 30 字）；
* options: { now, idGen}（可注入，便于测试）。
* addInboxItem(list, text, options?) -> 新数组（追加到末尾；text 可传字符串或
* { text, tag}，options: { id, idGen, now, createdAt, tag}；空白文本不添加）。
* removeInboxItem(list, id) -> 新数组（按 id 删除，id 按字符串比较）。
* sortInbox(list) -> 新数组（createdAt 新→旧，同刻保持原顺序）。
* inboxToNote(item, type?) -> 设定卡草案 { type（默认「灵感」）, title（首行
* 截断 30 字）, content（全文）}；item 可传字符串，空白返回 null。
* 以上五个函数同时挂在顶层导出上，与 inboxTools 里的是同一引用。
* PLACE_TYPES / GLOSSARY_TYPES / DEFAULT_ABSENT_THRESHOLD / INBOX_TEXT_MAX_LENGTH 常量
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianGlossaryTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) {
if (v == null) return "";
if (typeof v === "string") return v;
if (typeof v === "number" || typeof v === "boolean") return String(v);
return "";
}
function isObj(v) { return!!v && typeof v === "object" &&!Array.isArray(v);}
function clampNum(v, fallback, min, max) {
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function round4(n) { return Math.round(n * 10000) / 10000;}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim();}
function pct(rate) {
const p = Math.round((Number(rate) || 0) * 1000) / 10;
return (p % 1 === 0? String(Math.round(p)): String(p)) + "%";
}

// 章节 / 设定卡入参容忍：数组，或整本书对象（取.chapters /.notes）。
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
const out = [];
chapterList(chapters).forEach((ch, i) => {
if (!isObj(ch) || ch.trashed) return;
out.push({
chapterIndex: i,
title: chapterTitle(ch, i),
content: asText(ch.content),
summary: asText(ch.summary),
outline: asText(ch.outline)
});
});
return out;
}

/* ================= 词条提取（别名口径同 rhythm / cast） ================= */

const PLACE_TYPES = ["世界观", "地点", "势力"];
const CHARACTER_TYPES = ["人物", "角色"];
const GLOSSARY_TYPES = CHARACTER_TYPES.concat(PLACE_TYPES);
const DEFAULT_ABSENT_THRESHOLD = 15;

const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
const TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

function cleanTermName(raw, minLen) {
let s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/^[「『《\u3010\[]+/, "")
.replace(/[」』》\u3011\]]+$/, "")
.replace(/[（(][^（）()]*[）)]\s*$/, "") // 去尾部括号标注，如「青云宗（山门）」
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
const parts = s.split(/[:：]/);
const left = parts[0].trim(), right = parts.slice(1).join("：").trim();
// 「人物：沈青」取右边；「沈青：女主」取左边（同 rhythm-tools 冒号口径）。
s = TITLE_LABEL_RE.test(left) && right? right: left;
}
const suffixes = ["设定卡", "人物卡", "角色卡", "设定", "介绍"];
for (const suf of suffixes) {
if (s.length - suf.length >= minLen && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break;}
}
if (s.length < minLen || s.length > 20) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null;
if (/^\d+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

// 逐卡提取（不合并）：只收 types 内的卡，主名清洗不过的卡跳过。
// 返回 [{ noteId, name, type, aliases（声明别名）, emptyCard, order}]
function extractCards(notes, types, minLen) {
const cards = [];
noteList(notes).forEach((note) => {
if (!isObj(note)) return;
const type = asText(note.type).trim();
if (types.indexOf(type) < 0) return;
const titleParts = asText(note.title).split(/[/／|]/);
const name = cleanTermName(titleParts[0], minLen);
if (!name) return;
const rawAliases = titleParts.slice(1);
const content = asText(note.content);
let m;
ALIAS_LINE_RE.lastIndex = 0;
while ((m = ALIAS_LINE_RE.exec(content))!== null) {
m[1].split(/[、，,/／|；;·\s]+/).forEach((piece) => rawAliases.push(piece));
}
if (Array.isArray(note.aliases)) {
note.aliases.forEach((a) => { if (typeof a === "string") rawAliases.push(a);});
}
const aliases = [];
rawAliases.forEach((raw) => {
const a = cleanTermName(raw, minLen);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
});
cards.push({
noteId: note.id!= null? note.id: null,
name,
type,
aliases,
emptyCard:!content.trim(),
order: cards.length
});
});
return cards;
}

// 给每条词条算「生效名字」：主名永远生效；别名与任一主名冲突时不生效
// （以主名为准），同一别名多卡声明时只有先出现者生效（同 rhythm / cast）。
// terms 元素需有 name / aliases；结果写回 term.names（内部字段，不外泄）。
function assignEffectiveNames(terms) {
const mainNames = new Set(terms.map((t) => t.name));
const claimed = new Set();
terms.forEach((term) => {
const names = [term.name];
term.aliases.forEach((a) => {
if (mainNames.has(a) || claimed.has(a)) return;
claimed.add(a);
names.push(a);
});
term.names = names;
});
}

// 在一段正文里数各词条提及：全部生效名字长词优先遮罩，别名计入主名。
// 同一名字可归属多条词条（如 glossaryCheck 的同名卡），命中时各记一次。
// 返回与 terms 等长的计数数组。
function countTermsInText(text, terms) {
const counts = terms.map(() => 0);
if (!text ||!terms.length) return counts;
const byName = new Map(); // name -> [termIndex]
terms.forEach((term, ti) => {
term.names.forEach((name) => {
if (!byName.has(name)) byName.set(name, []);
byName.get(name).push(ti);
});
});
const flat = Array.from(byName.keys())
.sort((a, b) => b.length - a.length || a.localeCompare(b));
let masked = text;
flat.forEach((name) => {
let idx = masked.indexOf(name);
if (idx < 0) return;
const chars = masked.split("");
let hits = 0;
while (idx >= 0) {
hits++;
for (let i = idx; i < idx + name.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(name, idx + name.length);
}
masked = chars.join("");
byName.get(name).forEach((ti) => { counts[ti] += hits;});
});
return counts;
}

// 逐词条汇总全书提及：返回与 terms 等长的统计数组。
function tallyTerms(active, terms) {
const perTerm = terms.map(() => active.map(() => 0));
active.forEach((a, pos) => {
const counts = countTermsInText(a.content, terms);
counts.forEach((c, ti) => { perTerm[ti][pos] = c;});
});
return terms.map((term, ti) => {
let totalMentions = 0, chaptersPresent = 0, firstPos = -1, lastPos = -1;
perTerm[ti].forEach((c, pos) => {
if (c <= 0) return;
totalMentions += c;
chaptersPresent++;
if (firstPos < 0) firstPos = pos;
lastPos = pos;
});
return {
totalMentions,
chaptersPresent,
firstChapterIndex: firstPos >= 0? active[firstPos].chapterIndex: null,
firstChapterTitle: firstPos >= 0? active[firstPos].title: null,
lastChapterIndex: lastPos >= 0? active[lastPos].chapterIndex: null,
lastChapterTitle: lastPos >= 0? active[lastPos].title: null,
absentChapters: lastPos >= 0? active.length - 1 - lastPos: active.length
};
});
}

/* ================= 1. 前情提要 ================= */

function recapText(chapters, options) {
const opts = isObj(options)? options: {};
const includeTitles = opts.includeTitles!== false;
const useOutlineFallback = opts.useOutlineFallback!== false;
const active = activeChapters(chapters);
const totalChapters = active.length;

let covered = active;
if (opts.recentN!= null && Number.isFinite(Number(opts.recentN))) {
const n = Math.max(0, Math.floor(Number(opts.recentN)));
covered = n >= active.length? active.slice(): active.slice(active.length - n);
}

const missingSummary = [];
const chapterRows = [];
const lines = [];
const novelTitle = oneLine(opts.novelTitle);
if (novelTitle && covered.length) lines.push("《" + novelTitle + "》前情提要", "");

covered.forEach((a) => {
const summary = oneLine(a.summary);
const outline = oneLine(a.outline);
let source, body;
if (summary) {
source = "summary";
body = summary;
} else {
missingSummary.push({ chapterIndex: a.chapterIndex, chapterTitle: a.title});
if (useOutlineFallback && outline) {
source = "outline";
body = "（缺摘要，以下为章纲）" + outline;
} else {
source = "missing";
body = "（缺摘要）";
}
}
chapterRows.push({ chapterIndex: a.chapterIndex, chapterTitle: a.title, source});
lines.push(includeTitles
? "第" + (a.chapterIndex + 1) + "章《" + a.title + "》：" + body
: body);
});

return {
text: lines.join("\n"),
coveredChapters: covered.length,
missingSummary,
totalChapters,
chapters: chapterRows
};
}

/* ================= 2. 地点势力登场统计 ================= */

function placeStats(chapters, notes, options) {
const opts = isObj(options)? options: {};
const absentThreshold = clampInt(opts.absentThreshold, DEFAULT_ABSENT_THRESHOLD, 1, 100000);
const minLen = clampInt(opts.minNameLength, 2, 1, 20);
const active = activeChapters(chapters);
const total = active.length;

// 同名地点卡合并（别名并集、noteIds 收集），口径同 rhythm / cast。
const cards = extractCards(notes, PLACE_TYPES, minLen);
const terms = [];
const byName = new Map();
cards.forEach((card) => {
const existing = byName.get(card.name);
if (existing) {
card.aliases.forEach((a) => {
if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);
});
existing.noteIds.push(card.noteId);
} else {
const term = {
noteId: card.noteId,
noteIds: [card.noteId],
name: card.name,
type: card.type,
aliases: card.aliases.slice(),
order: terms.length
};
byName.set(card.name, term);
terms.push(term);
}
});
assignEffectiveNames(terms);
const tallies = tallyTerms(active, terms);

let places = terms.map((term, ti) => {
const t = tallies[ti];
return {
noteId: term.noteId,
noteIds: term.noteIds.slice(),
name: term.name,
type: term.type,
aliases: term.aliases.slice(),
totalMentions: t.totalMentions,
chaptersPresent: t.chaptersPresent,
presenceRate: total? round4(t.chaptersPresent / total): 0,
firstChapterIndex: t.firstChapterIndex,
firstChapterTitle: t.firstChapterTitle,
lastChapterIndex: t.lastChapterIndex,
lastChapterTitle: t.lastChapterTitle,
absentChapters: t.absentChapters,
_order: term.order
};
});
places.sort((a, b) =>
b.presenceRate - a.presenceRate ||
b.chaptersPresent - a.chaptersPresent ||
b.totalMentions - a.totalMentions ||
a._order - b._order);
places = places.map((p) => { const copy = Object.assign({}, p); delete copy._order; return copy;});

// 无场景章节：全章无任何地点词条出现（没有地点卡时全部未删章都算，见 hints 说明）。
const noSceneChapters = [];
active.forEach((a) => {
const counts = countTermsInText(a.content, terms);
if (!counts.some((c) => c > 0)) {
noSceneChapters.push({ chapterIndex: a.chapterIndex, chapterTitle: a.title});
}
});

const neverAppeared = places.filter((p) => p.chaptersPresent === 0).map((p) => p.name);
const longAbsent = places
.filter((p) => p.chaptersPresent > 0 && p.absentChapters >= absentThreshold)
.map((p) => ({
noteId: p.noteId,
name: p.name,
absentChapters: p.absentChapters,
lastChapterIndex: p.lastChapterIndex,
lastChapterTitle: p.lastChapterTitle,
message: "「" + p.name + "」已连续 " + p.absentChapters + " 章未登场（上次在第 " +
(p.lastChapterIndex + 1) + " 章），场景可能被遗忘了。"
}))
.sort((a, b) => b.absentChapters - a.absentChapters);

// 主舞台：登场率最高者；无一登场（或无未删章）时为 null，不硬凑。
const top = places.length && places[0].chaptersPresent > 0? places[0]: null;
const mainStage = top? {
noteId: top.noteId,
name: top.name,
type: top.type,
presenceRate: top.presenceRate,
chaptersPresent: top.chaptersPresent,
totalMentions: top.totalMentions
}: null;

const summary = {
totalChapters: total,
placeCount: places.length,
appearedCount: places.length - neverAppeared.length,
neverAppearedCount: neverAppeared.length,
mainStage,
longAbsent,
longAbsentCount: longAbsent.length,
neverAppeared,
noSceneChapters,
noSceneChapterCount: noSceneChapters.length,
absentThreshold
};

const hints = [];
if (!places.length) {
hints.push("还没有世界观 / 地点 / 势力设定卡，无法统计场景登场；先建几张地点卡再来看。");
} else if (!total) {
hints.push("还没有未删章节，地点登场无从统计。");
} else {
if (mainStage) {
hints.push("主舞台是「" + mainStage.name + "」，登场率 " + pct(mainStage.presenceRate) +
"（" + mainStage.chaptersPresent + "/" + total + " 章）。");
}
if (neverAppeared.length) {
hints.push("有 " + neverAppeared.length + " 个地点 / 势力设定未落地（从未在正文出现）：" +
neverAppeared.join("、") + "。");
}
if (longAbsent.length) {
hints.push("有 " + longAbsent.length + " 个地点 / 势力久未登场（缺席 ≥ " + absentThreshold + " 章）：" +
longAbsent.map((p) => p.name).join("、") + "。");
}
if (noSceneChapters.length) {
hints.push("有 " + noSceneChapters.length + " 章没有任何地点词条出现，场景交代可能偏弱。");
}
if (!neverAppeared.length &&!longAbsent.length &&!noSceneChapters.length) {
hints.push("地点 / 势力都已落地且近期有登场，每章也都有场景落点。");
}
}

return { places, summary, totalChapters: total, hints};
}

/* ================= 3. 设定落地核对 ================= */

function glossaryCheck(chapters, notes, options) {
const opts = isObj(options)? options: {};
const minLen = clampInt(opts.minNameLength, 2, 1, 20);
const active = activeChapters(chapters);
const total = active.length;

// 逐卡核对，不合并同名卡：重复 / 冲突正是要暴露的问题。
const cards = extractCards(notes, GLOSSARY_TYPES, minLen);
assignEffectiveNames(cards);
const tallies = tallyTerms(active, cards);

const terms = cards.map((card, ti) => {
const t = tallies[ti];
return {
noteId: card.noteId,
name: card.name,
type: card.type,
aliases: card.aliases.slice(),
totalMentions: t.totalMentions,
chaptersPresent: t.chaptersPresent,
firstChapterIndex: t.firstChapterIndex,
firstChapterTitle: t.firstChapterTitle,
lastChapterIndex: t.lastChapterIndex,
lastChapterTitle: t.lastChapterTitle,
landed: t.totalMentions > 0,
emptyCard: card.emptyCard
};
});

/* ---- 冲突三类 ---- */
const conflicts = [];
const mainOwners = new Map(); // 主名 -> [card]
cards.forEach((card) => {
if (!mainOwners.has(card.name)) mainOwners.set(card.name, []);
mainOwners.get(card.name).push(card);
});
// 1) 两张卡同名
mainOwners.forEach((owners, name) => {
if (owners.length < 2) return;
conflicts.push({
type: "duplicate-name",
message: "有 " + owners.length + " 张设定卡同名「" + name + "」，建议合并或改名，避免核对与提及时混淆。",
names: [name],
noteIds: owners.map((c) => c.noteId)
});
});
// 别名声明表：别名 -> [声明它的 card]（同名卡重复声明同一别名只算一处归属）
const aliasOwners = new Map();
cards.forEach((card) => {
card.aliases.forEach((a) => {
if (!aliasOwners.has(a)) aliasOwners.set(a, []);
const owners = aliasOwners.get(a);
if (!owners.some((c) => c.name === card.name)) owners.push(card);
});
});
aliasOwners.forEach((owners, alias) => {
if (mainOwners.has(alias)) {
// 2) 别名与他人主名冲突（提及时以主名为准，该别名不给声明卡计数）
const ownerNames = owners.map((c) => c.name);
conflicts.push({
type: "alias-main-conflict",
message: "别名「" + alias + "」（属「" + ownerNames.join("、") + "」）与设定卡主名「" +
alias + "」冲突，提及时以主名为准，建议改别名。",
names: [alias].concat(ownerNames),
noteIds: owners.map((c) => c.noteId)
});
} else if (owners.length > 1) {
// 3) 同一别名归属多卡（提及时只记先出现者）
const ownerNames = owners.map((c) => c.name);
conflicts.push({
type: "shared-alias",
message: "别名「" + alias + "」同时归属「" + ownerNames.join("、") +
"」多张卡，提及时只记先出现者，建议只保留一处。",
names: [alias].concat(ownerNames),
noteIds: owners.map((c) => c.noteId)
});
}
});

const unlanded = terms.filter((t) =>!t.landed).map((t) => t.name);
const emptyCards = terms.filter((t) => t.emptyCard).map((t) => t.name);
const byType = {};
terms.forEach((t) => { byType[t.type] = (byType[t.type] || 0) + 1;});

const summary = {
totalChapters: total,
termCount: terms.length,
landedCount: terms.length - unlanded.length,
unlandedCount: unlanded.length,
unlanded,
emptyCardCount: emptyCards.length,
emptyCards,
conflictCount: conflicts.length,
byType
};

const hints = [];
if (!terms.length) {
hints.push("还没有人物 / 世界观类设定卡，无词条可核对。");
} else {
if (unlanded.length) {
hints.push("有 " + unlanded.length + " 个词条设定未落地（从未在正文出现）：" + unlanded.join("、") + "。");
}
if (emptyCards.length) {
hints.push("有 " + emptyCards.length + " 张空卡（只有名字、没有设定内容）：" + emptyCards.join("、") + "。");
}
if (conflicts.length) {
hints.push("有 " + conflicts.length + " 处词条冲突（同名 / 别名撞主名 / 别名多属），见冲突清单。");
}
if (!unlanded.length &&!emptyCards.length &&!conflicts.length) {
hints.push("全部词条都已落地，无空卡、无冲突。");
}
}

return { terms, conflicts, summary, hints};
}

/* ================= 4. 术语表纯文本导出 ================= */

function glossaryText(check, novelTitle) {
let terms = [];
let conflicts = [];
if (Array.isArray(check)) {
terms = check.filter(isObj);
} else if (isObj(check)) {
if (Array.isArray(check.terms)) terms = check.terms.filter(isObj);
if (Array.isArray(check.conflicts)) conflicts = check.conflicts.filter(isObj);
}
const title = oneLine(isObj(novelTitle)? novelTitle.title: novelTitle);

const lines = [(title? "《" + title + "》术语表": "术语表"), ""];
if (!terms.length) {
lines.push("（暂无词条）");
return lines.join("\n") + "\n";
}
const landed = terms.filter((t) => t.landed!== false && (Number(t.totalMentions) || 0) > 0);
const unlanded = terms.filter((t) => landed.indexOf(t) < 0);
lines.push("共 " + terms.length + " 个词条，已落地 " + landed.length +
" 个，未落地 " + unlanded.length + " 个。", "");

function termLine(t, markUnlanded) {
const name = oneLine(t.name) || "未命名词条";
const type = oneLine(t.type) || "未分类";
const first = t.firstChapterIndex!= null && Number.isFinite(Number(t.firstChapterIndex))
? "第" + (Number(t.firstChapterIndex) + 1) + "章《" + (oneLine(t.firstChapterTitle) || "未命名章节") + "》"
: "未出现";
const aliases = Array.isArray(t.aliases)? t.aliases.map(oneLine).filter(Boolean): [];
let line = "- " + name + "\u3010" + type + "\u3011首现：" + first +
"；提及 " + (Number(t.totalMentions) || 0) + " 次";
if (aliases.length) line += "；别名：" + aliases.join("、");
if (t.emptyCard) line += "（空卡）";
if (markUnlanded) line += "（未落地）";
return line;
}

if (landed.length) {
lines.push("\u3010已落地\u3011");
landed.forEach((t) => lines.push(termLine(t, false)));
lines.push("");
}
if (unlanded.length) {
lines.push("\u3010未落地\u3011");
unlanded.forEach((t) => lines.push(termLine(t, true)));
lines.push("");
}
const conflictLines = conflicts.map((c) => oneLine(c.message)).filter(Boolean);
if (conflictLines.length) {
lines.push("\u3010词条冲突\u3011");
conflictLines.forEach((msg) => lines.push("- " + msg));
lines.push("");
}
return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/* ================= 5. 灵感速记收件箱 ================= */

const INBOX_TEXT_MAX_LENGTH = 2000;
const INBOX_TAG_MAX_LENGTH = 30;
const INBOX_TITLE_MAX_LENGTH = 30;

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
const t = isObj(options)? toTimeMs(options.now): 0;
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
// 去首尾空白并按码点截断（不加省略号，截断后仍是原文子串）。
function cleanInboxText(v, maxLength) {
if (typeof v!== "string") return "";
const chars = Array.from(v.trim());
return chars.length > maxLength? chars.slice(0, maxLength).join(""): chars.join("");
}
function genInboxId(options, text, index) {
if (isObj(options) && typeof options.idGen === "function") {
try {
const id = cleanId(options.idGen());
if (id) return id;
} catch (e) { /* idGen 抛错时回退稳定 id，不让收件箱崩掉 */}
}
return "inbox-" + hashText(text) + "-" + index;
}

// 清洗收件箱：丢非对象 / 空白文本项（字符串项容忍为 { text}），
// 补 id / createdAt，id 重复时后者加 -2 / -3 后缀保唯一，保原顺序。
function normalizeInbox(list, options) {
const opts = isObj(options)? options: {};
if (!Array.isArray(list)) return [];
const out = [];
const usedIds = new Set();
list.forEach((raw, index) => {
const item = typeof raw === "string"? { text: raw}: raw;
if (!isObj(item)) return;
const text = cleanInboxText(
typeof item.text === "string"? item.text: item.content, INBOX_TEXT_MAX_LENGTH);
if (!text) return;
let id = cleanId(item.id) || genInboxId(opts, text, index);
if (usedIds.has(id)) {
let n = 2;
while (usedIds.has(id + "-" + n)) n++;
id = id + "-" + n;
}
usedIds.add(id);
const createdAt = toTimeMs(item.createdAt) > 0? toTimeMs(item.createdAt): resolveNow(opts);
const clean = { id, text, createdAt};
const tag = cleanInboxText(item.tag, INBOX_TAG_MAX_LENGTH);
if (tag) clean.tag = tag;
out.push(clean);
});
return out;
}

// 追加一条速记到末尾（存储旧→新，展示用 sortInbox）。空白文本不添加，
// 原样返回清洗后的列表。options: { id, idGen, now, createdAt, tag}。
function addInboxItem(list, text, options) {
const opts = isObj(options)? options: {};
const inbox = normalizeInbox(list, opts);
const input = isObj(text)? text: { text};
const cleanText = cleanInboxText(
typeof input.text === "string"? input.text: input.content, INBOX_TEXT_MAX_LENGTH);
if (!cleanText) return inbox;
const usedIds = new Set(inbox.map((it) => it.id));
let id = cleanId(opts.id) || cleanId(input.id) || genInboxId(opts, cleanText, inbox.length);
if (usedIds.has(id)) {
let n = 2;
while (usedIds.has(id + "-" + n)) n++;
id = id + "-" + n;
}
const createdAt = toTimeMs(opts.createdAt) > 0? toTimeMs(opts.createdAt)
: toTimeMs(input.createdAt) > 0? toTimeMs(input.createdAt)
: resolveNow(opts);
const item = { id, text: cleanText, createdAt};
const tag = cleanInboxText(opts.tag!= null? opts.tag: input.tag, INBOX_TAG_MAX_LENGTH);
if (tag) item.tag = tag;
inbox.push(item);
return inbox;
}

function removeInboxItem(list, id) {
const target = cleanId(id);
const inbox = normalizeInbox(list);
if (!target) return inbox;
return inbox.filter((it) => it.id!== target);
}

// 展示排序：createdAt 新→旧，同刻保持原顺序（稳定）。
function sortInbox(list) {
return normalizeInbox(list)
.map((item, index) => ({ item, index}))
.sort((a, b) => b.item.createdAt - a.item.createdAt || a.index - b.index)
.map((row) => row.item);
}

// 转设定卡草案：title 取首个非空行（去行首标记符、截断 30 字，超长加省略号），
// content 为全文；type 默认「灵感」，也可传 { type}。空白速记返回 null。
function inboxToNote(item, type) {
const rawText = typeof item === "string"? item
: isObj(item)? (typeof item.text === "string"? item.text: item.content)
: "";
const text = cleanInboxText(rawText, INBOX_TEXT_MAX_LENGTH);
if (!text) return null;
const typeText = oneLine(isObj(type)? type.type: type);
const firstLine = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || text;
let title = firstLine.replace(/^[#>\-*·\s]+/, "").trim() || firstLine;
const chars = Array.from(title);
if (chars.length > INBOX_TITLE_MAX_LENGTH) {
title = chars.slice(0, INBOX_TITLE_MAX_LENGTH).join("") + "…";
}
return { type: typeText || "灵感", title, content: text};
}

const inboxTools = {
normalizeInbox,
addInboxItem,
removeInboxItem,
inboxToNote,
sortInbox
};

return {
recapText,
placeStats,
glossaryCheck,
glossaryText,
inboxTools,
normalizeInbox,
addInboxItem,
removeInboxItem,
inboxToNote,
sortInbox,
PLACE_TYPES: PLACE_TYPES.slice(),
GLOSSARY_TYPES: GLOSSARY_TYPES.slice(),
DEFAULT_ABSENT_THRESHOLD,
INBOX_TEXT_MAX_LENGTH
};
});
