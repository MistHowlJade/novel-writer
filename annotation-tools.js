"use strict";
/*
* 墨间 · 正文批注 / 章节模板库 / 设定集导出纯函数模块（annotation-tools）
* 浏览器中挂到 window.MojianAnnotationTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络，也不依赖其它 *-tools 模块。
* 所有函数只读入参、不修改入参；非法入参容忍处理、不抛错。文案简体中文。
*
* 数据模型（存 novel.annotations 数组，字段均可缺省，兼容旧数据）：
* annotation = { id, chapterId, quote（原文摘录）, comment（意见）,
* resolved: boolean, createdAt, resolvedAt?: number|null}
* 设定卡沿用 app / world-tools 约定：novel.notes = [{ id, type, title, content, pinned?}]，
* type 实际取值含 人物 / 世界观 / 大纲 / 伏笔 / 灵感；导出时另兼容
* 地点 / 势力 / 功法 等细分类，未知非空 type 自成一组，缺失归「其他」。
*
* 设计取舍：
* - 存储顺序：addAnnotation 追加到数组末尾；展示用 sortAnnotations
* （未解决在前按章节书序、再按 createdAt 旧→新；已解决在后按 resolvedAt 新→旧）。
* filterAnnotations 保留存储顺序，调用方按需再 sort。
* - 批注允许只有 quote 或只有 comment（摘录待想 / 整章意见），两者皆空才丢弃/拒绝。
* - quote 截断 200 字、comment 截断 1000 字（按 Unicode 码点计），防止摘录整章塞爆存档。
* - normalizeAnnotations 缺 id 时按「内容哈希+下标」生成稳定 id；缺 createdAt 时用
* options.now（可注入）或当前时间。已解决但 resolvedAt 非法时回退 createdAt；
* 未解决时 resolvedAt 一律 null（与 todo-tools 的 doneAt 约定一致）。
* - 孤儿批注：chapterId 指向不存在或已删/回收站（trashed/deleted）章节；
* chapterId 为 null 是「未关联章节」，不算孤儿。未传 chapters 时 orphanCount 为 null。
* - locateQuote 先精确匹配，找不到再做空白归一化匹配（忽略空格/换行/全角空格差异），
* 返回原文中的近似位置；仍找不到 found=false，表示原文多半已被改动。
* - 章节模板 insertText 用\u3010\u3011给节拍提示、用 {主角}/{对手}/{地点} 等花括号占位符
* 供 templateInsertText 替换；未提供的变量保留占位，方便作者手填。
*
* API：
* normalizeAnnotations(list, options?) 清洗 -> 新数组
* addAnnotation(list, input, options?) -> { annotations, annotation, report}
* toggleAnnotation(list, id, options?) -> { annotations, report}
* updateAnnotation(list, id, patch) -> { annotations, report}（只允许 quote/comment/chapterId）
* removeAnnotation(list, id) -> { annotations, report}
* clearResolvedAnnotations(list) -> { annotations, report}
* sortAnnotations(list, chapters?) 展示排序 -> 新数组（chapters 也可写 { chapters}）
* filterAnnotations(list, filter) 组合过滤 -> 新数组（保留存储顺序）
* annotationStats(list, chapters?) 统计（孤儿数需传 chapters 才算）
* locateQuote(chapterContent, quote) -> { found, index, exact, endIndex, length}
* CHAPTER_TEMPLATES 8 套章节节拍骨架；getTemplate(id) -> 模板副本 | null
* templateInsertText(templateOrId, vars?) -> 可插入正文的骨架文本
* exportSettingsMarkdown(novel) -> { markdown, fileName, cardCount}
* exportSettingsText(novel) -> { text, fileName, cardCount}
* QUOTE_MAX_LENGTH / COMMENT_MAX_LENGTH / TEMPLATE_SCENES / SETTING_GROUP_ORDER 常量
* report = { ok, changedIds, message}
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianAnnotationTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

const QUOTE_MAX_LENGTH = 200;
const COMMENT_MAX_LENGTH = 1000;

/* ================================================================
* 通用小工具（与 todo-tools 同约定）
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

function cleanBool(v) {
return v === true || v === 1 || v === "true";
}

// 去首尾空白并按码点截断（不加省略号：摘录/意见截断后仍是原文子串，可继续定位）
function cleanText(v, maxLength) {
if (typeof v!== "string") return "";
const chars = Array.from(v.trim());
return chars.length > maxLength? chars.slice(0, maxLength).join(""): chars.join("");
}

function report(ok, changedIds, message) {
return { ok:!!ok, changedIds: changedIds || [], message: message || ""};
}

function deepFreeze(v) {
if (v && typeof v === "object") {
Object.keys(v).forEach(function (k) { deepFreeze(v[k]);});
Object.freeze(v);
}
return v;
}

// chapters 入参兼容：数组 / novel 对象（取.chapters）/ { chapters} 选项对象
function chaptersOf(chapters) {
if (Array.isArray(chapters)) return chapters;
if (isPlainObject(chapters) && Array.isArray(chapters.chapters)) return chapters.chapters;
return null;
}

function isLiveChapter(c) {
return isPlainObject(c) &&!c.trashed &&!c.deleted;
}

/* ================================================================
* A1. 批注清洗
* ================================================================ */

/*
* normalizeAnnotations(list, options?) -> 新数组
* - 非数组入参返回 []；丢弃非对象 / quote 与 comment 皆空白项。
* - quote/comment 去首尾空白并截断（200 / 1000 字）；chapterId 默认 null。
* - 补默认值：id（options.idGen 可注入，否则内容哈希+下标的稳定 id）、
* resolved（默认 false）、createdAt（options.now 或当前时间）。
* - 已解决时 resolvedAt 非法回退 createdAt；未解决时 resolvedAt 一律 null。
* - id 去重保留首项；未知兼容字段原样保留（浅拷贝）。
*/
function normalizeAnnotations(list, options) {
const opts = isPlainObject(options)? options: {};
if (!Array.isArray(list)) return [];
const now = resolveNow(opts);
const seen = new Set();
const out = [];
list.forEach((raw, index) => {
if (!isPlainObject(raw)) return;
const quote = cleanText(raw.quote, QUOTE_MAX_LENGTH);
const comment = cleanText(raw.comment, COMMENT_MAX_LENGTH);
if (!quote &&!comment) return;
let id = cleanId(raw.id);
if (!id) {
if (typeof opts.idGen === "function") {
try { id = cleanId(opts.idGen(raw, index));} catch (e) { id = null;}
}
if (!id) id = "annotation-auto-" + hashText(quote + "|" + comment) + "-" + index;
}
if (seen.has(id)) return; // 去重保留首项
seen.add(id);
const createdAt = toTimeMs(raw.createdAt) > 0? toTimeMs(raw.createdAt): now;
const resolved = cleanBool(raw.resolved);
const resolvedAtRaw = toTimeMs(raw.resolvedAt);
out.push(Object.assign({}, raw, {
id,
chapterId: cleanId(raw.chapterId),
quote,
comment,
resolved,
createdAt,
resolvedAt: resolved? (resolvedAtRaw > 0? resolvedAtRaw: createdAt): null,
}));
});
return out;
}

/* ================================================================
* A2. 批注增 / 改 / 删
* ================================================================ */

/*
* addAnnotation(list, input, options?) -> { annotations, annotation, report}
* input = { chapterId?, quote?, comment?, resolved?}；options.now / options.idGen 可注入。
* quote 与 comment 皆空白：annotation 为 null，annotations 为入参原样拷贝，report.ok=false。
* 成功：新批注追加到存储末尾，已有项先经 normalizeAnnotations 清洗；
* 生成的 id 与已有冲突时自动加后缀，保证唯一。
*/
function addAnnotation(list, input, options) {
const opts = isPlainObject(options)? options: {};
const src = isPlainObject(input)? input: {};
const quote = cleanText(src.quote, QUOTE_MAX_LENGTH);
const comment = cleanText(src.comment, COMMENT_MAX_LENGTH);
if (!quote &&!comment) {
const copy = Array.isArray(list)
? list.map(t => (isPlainObject(t)? Object.assign({}, t): t))
: [];
return { annotations: copy, annotation: null, report: report(false, [], "批注摘录与意见不能同时为空，未添加。")};
}
const now = resolveNow(opts);
const annotations = normalizeAnnotations(list, opts);
let id = null;
if (typeof opts.idGen === "function") {
try { id = cleanId(opts.idGen(input));} catch (e) { id = null;}
}
if (!id) id = "annotation-" + now.toString(36) + "-" + hashText(quote + "|" + comment + "|" + annotations.length);
const used = new Set(annotations.map(t => t.id));
if (used.has(id)) {
let n = 2;
while (used.has(id + "-" + n)) n++;
id = id + "-" + n;
}
const resolved = cleanBool(src.resolved);
const annotation = {
id,
chapterId: cleanId(src.chapterId),
quote,
comment,
resolved,
createdAt: now,
resolvedAt: resolved? now: null,
};
return {
annotations: annotations.concat([annotation]),
annotation: Object.assign({}, annotation),
report: report(true, [id], "已添加批注：" + (comment || quote)),
};
}

function findIndexById(list, id) {
const key = cleanId(id);
if (!key) return -1;
return list.findIndex(t => t.id === key);
}

// toggleAnnotation：解决时写 resolvedAt（options.now 可注入），重新打开时清 resolvedAt。
function toggleAnnotation(list, id, options) {
const opts = isPlainObject(options)? options: {};
const annotations = normalizeAnnotations(list, opts);
const idx = findIndexById(annotations, id);
if (idx < 0) return { annotations, report: report(false, [], "未找到该批注，未做修改。")};
const now = resolveNow(opts);
const cur = annotations[idx];
const next = Object.assign({}, cur, cur.resolved
? { resolved: false, resolvedAt: null}
: { resolved: true, resolvedAt: now});
annotations[idx] = next;
const label = next.comment || next.quote;
return {
annotations,
report: report(true, [next.id], next.resolved? "已解决批注：" + label: "已重新打开批注：" + label),
};
}

/*
* updateAnnotation(list, id, patch) -> { annotations, report}
* 只允许 quote / comment / chapterId 三个字段，其它字段（id/resolved/createdAt 等）忽略。
* 更新后 quote 与 comment 皆空白视为非法，整次更新拒绝；
* chapterId 传 null/空白表示取消关联。无实际变化时 ok=true、changedIds=[]。
*/
function updateAnnotation(list, id, patch) {
const annotations = normalizeAnnotations(list);
const idx = findIndexById(annotations, id);
if (idx < 0) return { annotations, report: report(false, [], "未找到该批注，未做修改。")};
if (!isPlainObject(patch)) return { annotations, report: report(false, [], "没有可更新的内容。")};
const cur = annotations[idx];
const next = Object.assign({}, cur);
if (Object.prototype.hasOwnProperty.call(patch, "quote")) {
next.quote = cleanText(patch.quote, QUOTE_MAX_LENGTH);
}
if (Object.prototype.hasOwnProperty.call(patch, "comment")) {
next.comment = cleanText(patch.comment, COMMENT_MAX_LENGTH);
}
if (!next.quote &&!next.comment) {
return { annotations, report: report(false, [], "批注摘录与意见不能同时为空，未做修改。")};
}
if (Object.prototype.hasOwnProperty.call(patch, "chapterId")) {
next.chapterId = cleanId(patch.chapterId);
}
const changed = next.quote!== cur.quote || next.comment!== cur.comment ||
next.chapterId!== cur.chapterId;
if (!changed) return { annotations, report: report(true, [], "内容无变化。")};
annotations[idx] = next;
return { annotations, report: report(true, [next.id], "已更新批注：" + (next.comment || next.quote))};
}

function removeAnnotation(list, id) {
const annotations = normalizeAnnotations(list);
const idx = findIndexById(annotations, id);
if (idx < 0) return { annotations, report: report(false, [], "未找到该批注，未做修改。")};
const removed = annotations[idx];
annotations.splice(idx, 1);
return { annotations, report: report(true, [removed.id], "已删除批注：" + (removed.comment || removed.quote))};
}

function clearResolvedAnnotations(list) {
const annotations = normalizeAnnotations(list);
const resolvedIds = annotations.filter(t => t.resolved).map(t => t.id);
if (!resolvedIds.length) {
return { annotations, report: report(true, [], "没有已解决的批注可清理。")};
}
return {
annotations: annotations.filter(t =>!t.resolved),
report: report(true, resolvedIds, "已清理 " + resolvedIds.length + " 条已解决批注。"),
};
}

/* ================================================================
* A3/A4. 排序与过滤
* ================================================================ */

/*
* sortAnnotations(list, chapters?) -> 新数组（不改入参，排序稳定）
* 未解决在前：传 chapters 时先按章节书序（数组顺序；未关联/章节不存在的排在
* 已知章节之后），同章再按 createdAt 旧→新（先批先改）。
* 已解决在后：按 resolvedAt 新→旧（缺失回退 createdAt）。同键保持原存储顺序。
* chapters 也可写成 novel 对象或 { chapters}。
*/
function sortAnnotations(list, chapters) {
const chapterList = chaptersOf(chapters);
const order = new Map();
if (chapterList) {
chapterList.forEach((c, i) => {
if (isPlainObject(c)) {
const id = cleanId(c.id);
if (id &&!order.has(id)) order.set(id, i);
}
});
}
const chapterRank = (a) => {
if (!chapterList) return 0;
return a.chapterId && order.has(a.chapterId)? order.get(a.chapterId): Number.MAX_SAFE_INTEGER;
};
return normalizeAnnotations(list)
.map((annotation, index) => ({ annotation, index}))
.sort((a, b) => {
if (a.annotation.resolved!== b.annotation.resolved) return a.annotation.resolved? 1: -1;
if (!a.annotation.resolved) {
const byChapter = chapterRank(a.annotation) - chapterRank(b.annotation);
if (byChapter) return byChapter;
if (a.annotation.createdAt!== b.annotation.createdAt) {
return a.annotation.createdAt - b.annotation.createdAt;
}
} else {
const aAt = a.annotation.resolvedAt || a.annotation.createdAt;
const bAt = b.annotation.resolvedAt || b.annotation.createdAt;
if (aAt!== bAt) return bAt - aAt;
}
return a.index - b.index;
})
.map(entry => entry.annotation);
}

/*
* filterAnnotations(list, filter) -> 新数组（保留存储顺序）
* filter = { status: 'all'|'open'|'resolved', chapterId?, keyword?}
* - status 非法按 'all'（'done' 作为 'resolved' 的别名容忍）。
* - chapterId 只要出现在 filter 中就生效：传 null 只看未关联章节的，传 id 只看该章。
* - keyword 对 quote 与 comment 做大小写不敏感子串匹配。各条件为「与」组合。
*/
function filterAnnotations(list, filter) {
const f = isPlainObject(filter)? filter: {};
const status = f.status === "open"? "open"
: (f.status === "resolved" || f.status === "done")? "resolved": "all";
const hasChapter = Object.prototype.hasOwnProperty.call(f, "chapterId");
const chapterId = hasChapter? cleanId(f.chapterId): undefined;
const keyword = typeof f.keyword === "string"? f.keyword.trim().toLowerCase(): "";
return normalizeAnnotations(list).filter(a => {
if (status === "open" && a.resolved) return false;
if (status === "resolved" &&!a.resolved) return false;
if (hasChapter && a.chapterId!== chapterId) return false;
if (keyword) {
const hay = (a.quote + " " + a.comment).toLowerCase();
if (!hay.includes(keyword)) return false;
}
return true;
});
}

/* ================================================================
* A5. 统计
* ================================================================ */

/*
* annotationStats(list, chapters?) -> {
* total, open, resolved,
* resolutionRate（0–1，保留 3 位小数）, resolutionPercent（0–100，1 位小数）,
* linkedCount（关联了章节的批注数）, unlinkedCount,
* chapterCount（涉及的 distinct 章节数，不含未关联）,
* orphanChecked（是否传了 chapters）, orphanCount（未传时为 null）,
* orphans（孤儿批注数组：chapterId 指向不存在或已删/回收站章节）,
* byChapter: [{ chapterId, total, open, resolved}]
* （传 chapters 时按书序、未知章节在后；未传时按首次出现顺序）
*}
* chapters 也可写成 novel 对象或 { chapters}。
*/
function annotationStats(list, chapters) {
const chapterList = chaptersOf(chapters);
const annotations = normalizeAnnotations(list);
const openList = annotations.filter(a =>!a.resolved);
const resolvedCount = annotations.length - openList.length;
const linkedCount = annotations.filter(a => a.chapterId).length;

const orphanChecked = chapterList!= null;
let orphans = [];
const liveIds = new Set();
const order = new Map();
if (orphanChecked) {
chapterList.forEach((c, i) => {
if (!isPlainObject(c)) return;
const id = cleanId(c.id);
if (!id) return;
if (!order.has(id)) order.set(id, i);
if (isLiveChapter(c)) liveIds.add(id);
});
orphans = annotations.filter(a => a.chapterId &&!liveIds.has(a.chapterId));
}

const byChapterMap = new Map();
annotations.forEach(a => {
if (!a.chapterId) return;
if (!byChapterMap.has(a.chapterId)) {
byChapterMap.set(a.chapterId, { chapterId: a.chapterId, total: 0, open: 0, resolved: 0});
}
const row = byChapterMap.get(a.chapterId);
row.total++;
if (a.resolved) row.resolved++; else row.open++;
});
const byChapter = Array.from(byChapterMap.values());
if (orphanChecked) {
byChapter.sort((a, b) => {
const ra = order.has(a.chapterId)? order.get(a.chapterId): Number.MAX_SAFE_INTEGER;
const rb = order.has(b.chapterId)? order.get(b.chapterId): Number.MAX_SAFE_INTEGER;
return ra - rb;
});
}

const rate = annotations.length? resolvedCount / annotations.length: 0;
return {
total: annotations.length,
open: openList.length,
resolved: resolvedCount,
resolutionRate: Math.round(rate * 1000) / 1000,
resolutionPercent: Math.round(rate * 1000) / 10,
linkedCount,
unlinkedCount: annotations.length - linkedCount,
chapterCount: byChapterMap.size,
orphanChecked,
orphanCount: orphanChecked? orphans.length: null,
orphans,
byChapter,
};
}

/* ================================================================
* A6. 摘录定位
* ================================================================ */

/*
* locateQuote(chapterContent, quote) -> { found, index, exact, endIndex, length}
* - chapterContent 可为正文字符串，或 { content} 章节对象；quote 首尾空白先去掉。
* - 精确匹配：index 为原文下标，exact=true，length 为摘录长度。
* - 精确找不到时做空白归一化匹配（删去空格/换行/全角空格后比对），
* index/endIndex 映射回原文位置（endIndex 为匹配末字之后一位），exact=false。
* - 仍找不到（原文已改）或入参非法：{ found:false, index:-1, exact:false, endIndex:-1, length:0}。
*/
function locateQuote(chapterContent, quote) {
const notFound = { found: false, index: -1, exact: false, endIndex: -1, length: 0};
const content = typeof chapterContent === "string"? chapterContent
: (isPlainObject(chapterContent) && typeof chapterContent.content === "string"
? chapterContent.content: "");
const needle = typeof quote === "string"? quote.trim(): "";
if (!content ||!needle) return notFound;

const exactIndex = content.indexOf(needle);
if (exactIndex >= 0) {
return {
found: true, index: exactIndex, exact: true,
endIndex: exactIndex + needle.length, length: needle.length,
};
}

// 空白归一化：建「归一化下标 -> 原文下标」映射，匹配后再映射回来。
const isSpace = (ch) => /\s/.test(ch);
let normalized = "";
const indexMap = [];
for (let i = 0; i < content.length; i++) {
if (isSpace(content[i])) continue;
normalized += content[i];
indexMap.push(i);
}
const normalizedNeedle = needle.replace(/\s+/g, "");
if (!normalizedNeedle) return notFound;
const hit = normalized.indexOf(normalizedNeedle);
if (hit < 0) return notFound;
const index = indexMap[hit];
const endIndex = indexMap[hit + normalizedNeedle.length - 1] + 1;
return { found: true, index, exact: false, endIndex, length: endIndex - index};
}

/* ================================================================
* B. 章节模板库（8 套节拍骨架）
* ================================================================ */

const TEMPLATE_SCENES = ["开篇钩子", "打斗", "对话交锋", "日常过渡", "升级突破", "感情戏", "高潮决战", "章末悬念"];

function defineChapterTemplate(id, name, scene, description, beats, paragraphs) {
return { id, name, scene, description, beats, insertText: paragraphs.join("\n\n")};
}

const CHAPTER_TEMPLATES = [
defineChapterTemplate(
"opening-hook", "绝境开局", "开篇钩子",
"前三百字先把主角扔进麻烦里：异常画面、迫在眉睫的代价、一句不合常理的话，背景交代全部往后放。",
["异常画面：用一个反常的细节开场，不解释", "迫近的代价：麻烦有明确的时限或后果", "主角的本能反应：先暴露性格，再交代身份", "信息差：读者和主角都只知道一半", "被迫行动：章末主角必须迈出第一步"],
[
"\u3010异常画面\u3011{主角}推开{地点}的门，却看见了不该出现在这里的东西——\u3010写清那个反常细节，只给画面，不给解释\u3011。",
"\u3010迫近的代价\u3011留给{主角}的时间不多：\u3010时限/后果，如天亮之前、钟声敲响之前\u3011一到，\u3010最坏的结果\u3011就会发生，他比谁都清楚。",
"\u3010本能反应\u3011他没有喊，也没有退。{主角}先做了\u3010一个暴露性格的小动作，如把袖口挽起、把最后一块干粮塞给旁人\u3011，才抬眼看向{对手}。",
"“\u3010一句不合常理的话\u3011。”{对手}说这话时，眼睛却盯着\u3010某个不该盯的地方\u3011，像是怕那里的东西听见。",
"\u3010信息差\u3011{主角}只知道一半真相：\u3010他确信的事\u3011；而另一半，\u3010读者能猜到、他还蒙在鼓里的事\u3011，正安静地躺在他脚边。",
"\u3010被迫行动\u3011退路已经没了。{主角}深吸一口气，\u3010迈出第一步的具体动作\u3011——这一脚落下去，就再没有回头路。",
]
),
defineChapterTemplate(
"fight-scene", "以弱胜强", "打斗",
"打斗不是招式清单：先立差距，再让主角靠观察、地形或代价一点点把局面扳回来，每一招都改变局势。",
["差距亮明：对手强在哪，一招见分晓", "试探与吃亏：主角先付学费", "发现破绽：来自观察而非运气", "借势反击：用地形/规则/人心，不硬拼", "惨胜收尾：赢了也要留伤、留债、留后患"],
[
"\u3010差距亮明\u3011{对手}只出了一招，{主角}就明白了差距：\u3010具体的压制感，如剑还没到，风先割破了他的袖子\u3011。硬拼，只有死路一条。",
"\u3010试探吃亏\u3011{主角}故意卖了个破绽，换来的是\u3010实打实的代价，如肩头见血、兵器脱手\u3011——但这一刀，也让他看清了{对手}的习惯：\u3010出手前的征兆\u3011。",
"\u3010发现破绽\u3011第三次交手时他确认了：{对手}每次\u3010某个动作\u3011之前，都会\u3010露出的破绽\u3011。机会只有一瞬，错过就再没有。",
"\u3010借势反击\u3011{主角}不再迎上去，反而退向{地点}的\u3010可利用的地形/物件\u3011。他要借的不是力气，是\u3010地形/规则/旁观者的立场\u3011。",
"“就是现在。”\u3010反击的具体过程：一招定胜负，写清因果，不堆招式名\u3011。{对手}倒下时，脸上还带着没想通的表情。",
"\u3010惨胜收尾\u3011{主角}赢了，却扶着墙才站得住：\u3010伤势/损耗\u3011。更麻烦的是，\u3010新的后患，如远处传来的脚步声、对手临死的话\u3011已经找上门来。",
]
),
defineChapterTemplate(
"dialogue-duel", "话里藏刀", "对话交锋",
"对话交锋的胜负不在嗓门：双方各有所求、各藏底牌，每句话都在试探、施压或交换筹码。",
["各有所求：开场就亮明双方想要什么", "笑里藏刀：客气话下埋试探", "筹码亮相：一方抛出对方拒绝不了的东西", "底牌被掀：意料之外的信息改变天平", "表面和气、实际定局：用一句客套话收尾"],
[
"\u3010各有所求\u3011{地点}里茶香正浓，{主角}却一口没喝。他要的是\u3010主角的目的\u3011，而{对手}要的，恰恰是他最不能给的\u3010对方的目的\u3011。",
"“\u3010客气却带刺的开场白\u3011。”{对手}笑着添茶，茶水却只添了七分——\u3010一个泄露真实态度的动作细节\u3011。",
"\u3010试探\u3011{主角}没有接话，只问了个看似无关的问题：“\u3010试探性的问题\u3011？”他盯着的不是对方的嘴，是对方的手。",
"\u3010筹码亮相\u3011{对手}终于收起笑意，把\u3010筹码/把柄/信物\u3011推到桌子中央：“\u3010开出的条件\u3011。你没有第二条路。”",
"\u3010底牌被掀\u3011{主角}却笑了。他从袖中取出的\u3010底牌\u3011让{对手}的脸色第一次变了：“\u3010反将一军的话\u3011。”",
"\u3010表面和气\u3011临走时两人互道珍重，像多年老友。只有他们自己知道，\u3010已经定下的局/埋下的祸根\u3011，从这一刻开始倒计时。",
]
),
defineChapterTemplate(
"daily-transition", "烟火人间", "日常过渡",
"过渡章不是注水：用日常小事养人物、埋伏笔、让读者喘口气，同时悄悄把下一场风暴的引线接好。",
["生活质感：一个具体的生活场景立住世界", "关系升温：小事里见真情或见裂痕", "伏笔轻埋：不起眼的物件/一句话", "人物的小目标：让主角为一件小事认真", "风暴前兆：结尾轻轻晃一下，不点破"],
[
"\u3010生活质感\u3011{地点}的清晨是被\u3010具体的声音/气味\u3011叫醒的。{主角}\u3010日常动作\u3011，日子平常得让人几乎忘了\u3010悬在头顶的危机\u3011。",
"\u3010关系升温\u3011{配角}把\u3010一件小东西/一碗热食\u3011推到他面前，嘴上却说着\u3010口是心非的话\u3011。{主角}接过来，\u3010一个泄露情绪的小动作\u3011。",
"\u3010人物小目标\u3011今天{主角}只想做成一件小事：\u3010具体的小目标，如修好那把伞、学会一道菜\u3011。为这点小事，他难得地较了真。",
"\u3010伏笔轻埋\u3011收拾东西时，他顺手把\u3010不起眼的物件\u3011塞进口袋。没人多看它一眼，包括他自己——\u3010它将来派上用场的暗示，一句带过\u3011。",
"“\u3010一句日常却扎心的话\u3011。”{配角}说完就去忙了，留下{主角}站在原地，忽然想起\u3010与主线相连的往事/心结\u3011。",
"\u3010风暴前兆\u3011夜里风起了。{主角}关窗时，看见\u3010远处的一个异常信号\u3011，只一瞬就灭了。他站在黑暗里，\u3010不安的具体表现\u3011。",
]
),
defineChapterTemplate(
"breakthrough", "破境之夜", "升级突破",
"突破要有代价和仪式感：先卡死、再悟道、后付账，升级的爽感来自此前所有憋屈的集中兑现。",
["瓶颈卡死：旧路走不通，越急越错", "外力逼迫：不突破就失去重要的东西", "顿悟瞬间：答案来自一路走来的经历", "破境过程：痛苦与异象，写感官不写数值", "新境界的代价与新麻烦：力量从来标好价码"],
[
"\u3010瓶颈卡死\u3011{主角}已经在这一境卡了\u3010时长\u3011。灵力一次次冲到\u3010关口\u3011又退回来，像潮水撞在礁石上——越用力，撞得越疼。",
"\u3010外力逼迫\u3011而{地点}之外，\u3010迫近的威胁\u3011不会等他。{对手}的脚步声越来越近，他若再不突破，\u3010将失去的人/物\u3011就保不住了。",
"\u3010顿悟瞬间\u3011就在最疼的那一瞬，{主角}忽然想起\u3010一路走来的某个细节/某个人的一句话\u3011。原来他一直练错了方向：\u3010悟到的道理，一句话说清\u3011。",
"\u3010破境过程\u3011他不再硬冲，而是\u3010改变做法的具体动作\u3011。体内像有什么东西裂开了——\u3010感官描写：声音、温度、光线\u3011，疼得他咬碎了牙，却笑出了声。",
"\u3010异象\u3011{地点}上空\u3010天象异变\u3011，方圆\u3010范围\u3011的人都抬起了头。{对手}停下脚步，脸色第一次变得难看：“\u3010一句承认主角变强的话\u3011。”",
"\u3010代价与新麻烦\u3011力量涌遍全身的同时，{主角}也清楚地感觉到\u3010付出的代价，如寿元、隐患、被盯上的气息\u3011。变强从来不是免费的，而账单，已经在路上了。",
]
),
defineChapterTemplate(
"romance-scene", "心动时刻", "感情戏",
"感情戏靠细节不靠表白：一个下意识的动作、一次欲言又止，比十句情话更让人心跳漏拍。",
["日常的靠近：有正当理由的近距离", "下意识的动作：身体比嘴诚实", "欲言又止：话到嘴边换了话题", "小小的例外：他对所有人都那样，唯独对她不同", "余韵收尾：分开后还在回想那个瞬间"],
[
"\u3010日常靠近\u3011{地点}里只剩他们两个人。{主角}本是来\u3010正当理由\u3011的，却发现自己连呼吸都放轻了，怕惊扰\u3010对方正在做的事\u3011。",
"\u3010下意识动作\u3011{配角}伸手去够\u3010高处/远处的东西\u3011时，{主角}已经先一步替她拿了下来。两人的手指碰到一起，又同时收回，快得像错觉。",
"“\u3010欲言又止的话，只说一半\u3011——没什么。”{主角}把后半句咽了回去，改口问了句\u3010无关紧要的问题\u3011，耳朵却悄悄红了。",
"\u3010小小的例外\u3011旁人都知道，{主角}从不\u3010他的原则/习惯\u3011。可今天，他当着所有人的面，为{配角}破了例，还破得理直气壮。",
"\u3010对方的回应\u3011{配角}怔了怔，低头掩住笑意，把\u3010一件小信物/一句话\u3011留给了他：“\u3010含蓄的回应\u3011。”",
"\u3010余韵收尾\u3011回去的路上，{主角}\u3010反复回想的细节动作\u3011。他忽然意识到，有些事情，已经回不到从前了。",
]
),
defineChapterTemplate(
"climax-battle", "决战之巅", "高潮决战",
"决战是全书情绪的兑现：旧账一起算、底牌一起掀、代价一起付，胜负之外还要回答主角变成了什么样的人。",
["旧账重提：决战的理由是积攒已久的恩怨", "底牌尽出：双方都不再保留", "盟友与牺牲：有人为这一战付出代价", "绝境反转：最不可能的时刻出现转机", "胜负之外：赢了，但主角付出了什么、变成了谁"],
[
"\u3010旧账重提\u3011{地点}之上，{主角}与{对手}相对而立。这一战等了太久：\u3010积攒已久的恩怨，一句话点清\u3011。今天，必须有个了断。",
"\u3010底牌尽出\u3011没有试探。{对手}一出手就是\u3010压箱底的手段\u3011，{主角}也亮出了\u3010一直藏着的底牌\u3011——两人都知道，留手就是送死。",
"\u3010盟友与牺牲\u3011就在{主角}被逼到绝境时，{配角}\u3010赶到/出手/挡下致命一击\u3011：“\u3010一句表明立场的话\u3011。”这一份情，他记下了。",
"\u3010绝境反转\u3011眼看胜负已定，\u3010意料之外的变数\u3011却让整个战局翻了过来。{对手}第一次露出慌乱：“\u3010难以置信的话\u3011？！”",
"\u3010最后一击\u3011{主角}没有犹豫。\u3010决胜一击的具体过程与因果\u3011。尘埃落定，{地点}安静得只剩下风声。",
"\u3010胜负之外\u3011他赢了。可看着\u3010付出的代价/失去的东西\u3011，{主角}心里没有狂喜，只有\u3010沉淀后的情绪\u3011。从今天起，他再不是从前那个人了。",
]
),
defineChapterTemplate(
"cliffhanger", "章末一钩", "章末悬念",
"章末悬念的诀窍是刚揭开一角：给读者一个新问题，而不是把旧问题拖着不答，最后一句要短、要狠。",
["假性收尾：先让局势看似尘埃落定", "细节不对劲：一个被忽略的小异常", "真相一角：只揭开足够吓人的那部分", "身份/立场反转：最信任的人或最确定的事被推翻", "短句收尾：最后一句戛然而止"],
[
"\u3010假性收尾\u3011事情似乎已经解决了。{主角}收起\u3010武器/信物\u3011，长长吐出一口气，{地点}恢复了平静，平静得\u3010过分/不真实\u3011。",
"\u3010细节不对劲\u3011可就在转身时，他瞥见了\u3010被忽略的小异常\u3011。刚才太乱，他没多想；现在想起来，那根本不该出现在这里。",
"“等一下。”{主角}慢慢回过头，\u3010验证异常的动作\u3011。他的心跳，一下比一下重。",
"\u3010真相一角\u3011{配角}的脸色变了：“\u3010只说一半的真相\u3011。”后半句，她像是无论如何也不敢说出口。",
"\u3010立场反转\u3011{主角}这才明白，\u3010最信任的人/最确定的事\u3011从头到尾都是假的。而真正的局，才刚刚开始。",
"\u3010短句收尾\u3011门外，传来了\u3010最后一句钩子：脚步声/一句话/一个名字\u3011。",
]
),
];

const TEMPLATE_BY_ID = {};
CHAPTER_TEMPLATES.forEach(function (t) { TEMPLATE_BY_ID[t.id] = t;});

function copyTemplate(t) {
return {
id: t.id, name: t.name, scene: t.scene, description: t.description,
beats: t.beats.slice(), insertText: t.insertText,
};
}

// getTemplate(id) -> 模板副本（可放心修改）| null（未知 id）
function getTemplate(id) {
const tpl = TEMPLATE_BY_ID[toStr(id).trim()];
return tpl? copyTemplate(tpl): null;
}

/*
* templateInsertText(template, vars?) -> 骨架文本字符串
* template 可为模板对象或模板 id；非法返回 ""。
* vars = { 主角: '林晚', 对手: '…', 地点: '…'}：替换文本中的 {主角} 等占位符，
* 未提供或为空的变量保留原占位；数字变量转字符串。不修改入参。
*/
function templateInsertText(template, vars) {
let text = "";
if (typeof template === "string") {
const tpl = TEMPLATE_BY_ID[template.trim()];
text = tpl? tpl.insertText: "";
} else if (isPlainObject(template) && typeof template.insertText === "string") {
text = template.insertText;
}
if (!text) return "";
const v = isPlainObject(vars)? vars: {};
return text.replace(/\{([^{}]+)\}/g, function (match, key) {
const name = key.trim();
if (!Object.prototype.hasOwnProperty.call(v, name)) return match;
const value = v[name];
if (typeof value === "string" && value.trim()) return value.trim();
if (typeof value === "number" && Number.isFinite(value)) return String(value);
return match;
});
}

/* ================================================================
* C. 设定集导出（Markdown / 纯文本）
* ================================================================ */

// 分组顺序：实际 type（人物/世界观/大纲/伏笔/灵感）+ 细分类（地点/势力/功法），
// 未知非空 type 自成一组排在其后，「其他」永远垫底。
const SETTING_GROUP_ORDER = ["人物", "世界观", "地点", "势力", "功法", "大纲", "伏笔", "灵感"];

function cleanTitle(v, fallback) {
const s = typeof v === "string"? v.trim().replace(/\s+/g, " "): "";
return s || fallback;
}

// 文件名清洗：去掉路径/非法字符，截断 60 字，空则回退「未命名作品」
function settingsFileName(title, ext) {
let base = toStr(title)
.replace(/[\/:*?"<>|\u0000-\u001F]/g, "")
.replace(/\s+/g, " ")
.trim()
.replace(/^[.]+|[.]+$/g, "");
const chars = Array.from(base);
if (chars.length > 60) base = chars.slice(0, 60).join("").trim();
if (!base) base = "未命名作品";
return base + "-设定集." + ext;
}

/*
* 把 novel 整理成 { title, author, intro, groups: [{ type, cards}], cardCount}
* - title 缺失回退「未命名作品」；intro 兼容 intro/summary/description 字段。
* - notes 中非对象 / 标题与正文皆空的卡丢弃；卡名缺失回退「未命名设定」。
* - 按 type 分组（缺失归「其他」），置顶卡在组内优先，其余保持原顺序；空组省略。
*/
function buildSettings(novel) {
const src = isPlainObject(novel)? novel: {};
const title = cleanTitle(src.title, "未命名作品");
const author = typeof src.author === "string"? src.author.trim(): "";
const introRaw = [src.intro, src.summary, src.description]
.find(v => typeof v === "string" && v.trim());
const intro = introRaw? introRaw.trim(): "";
const notes = Array.isArray(src.notes)? src.notes: [];

const groupMap = new Map();
let cardCount = 0;
notes.forEach((raw, index) => {
if (!isPlainObject(raw)) return;
const cardTitle = cleanTitle(raw.title, "");
const content = typeof raw.content === "string"? raw.content.trim(): "";
if (!cardTitle &&!content) return;
const type = typeof raw.type === "string" && raw.type.trim()? raw.type.trim(): "其他";
if (!groupMap.has(type)) groupMap.set(type, []);
groupMap.get(type).push({
title: cardTitle || "未命名设定",
content,
pinned: cleanBool(raw.pinned),
index,
});
cardCount++;
});

const orderedTypes = SETTING_GROUP_ORDER.filter(t => groupMap.has(t))
.concat(Array.from(groupMap.keys()).filter(t => t!== "其他" &&!SETTING_GROUP_ORDER.includes(t)))
.concat(groupMap.has("其他")? ["其他"]: []);
const groups = orderedTypes.map(type => ({
type,
cards: groupMap.get(type).slice().sort((a, b) =>
(a.pinned === b.pinned? a.index - b.index: a.pinned? -1: 1)),
}));
return { title, author, intro, groups, cardCount};
}

/*
* exportSettingsMarkdown(novel) -> { markdown, fileName, cardCount}
* 结构：# 《书名》设定集 / 作者 / ## 简介 / ## 类别 / ### 卡名 / 正文。
* 空组省略；无设定卡时正文给出「（暂无设定卡）」；卡正文为空写「（暂无内容）」。
*/
function exportSettingsMarkdown(novel) {
const data = buildSettings(novel);
const lines = ["# 《" + data.title + "》设定集", ""];
if (data.author) lines.push("作者：" + data.author, "");
if (data.intro) lines.push("## 简介", "", data.intro, "");
if (!data.groups.length) {
lines.push("（暂无设定卡）", "");
}
data.groups.forEach(group => {
lines.push("## " + group.type, "");
group.cards.forEach(card => {
lines.push("### " + card.title, "", card.content || "（暂无内容）", "");
});
});
return {
markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n",
fileName: settingsFileName(data.title, "md"),
cardCount: data.cardCount,
};
}

/*
* exportSettingsText(novel) -> { text, fileName, cardCount}
* 纯文本版：无 Markdown 符号，类别与简介用\u3010\u3011标题行，卡名用「◆ 卡名」行。
*/
function exportSettingsText(novel) {
const data = buildSettings(novel);
const lines = ["《" + data.title + "》设定集", ""];
if (data.author) lines.push("作者：" + data.author, "");
if (data.intro) lines.push("\u3010简介\u3011", data.intro, "");
if (!data.groups.length) {
lines.push("（暂无设定卡）", "");
}
data.groups.forEach(group => {
lines.push("\u3010" + group.type + "\u3011", "");
group.cards.forEach(card => {
lines.push("◆ " + card.title, card.content || "（暂无内容）", "");
});
});
return {
text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n",
fileName: settingsFileName(data.title, "txt"),
cardCount: data.cardCount,
};
}

/* ---------------- 导出 ---------------- */

return {
normalizeAnnotations,
addAnnotation,
toggleAnnotation,
updateAnnotation,
removeAnnotation,
clearResolvedAnnotations,
sortAnnotations,
filterAnnotations,
annotationStats,
locateQuote,
CHAPTER_TEMPLATES: deepFreeze(CHAPTER_TEMPLATES),
getTemplate,
templateInsertText,
exportSettingsMarkdown,
exportSettingsText,
QUOTE_MAX_LENGTH,
COMMENT_MAX_LENGTH,
TEMPLATE_SCENES: deepFreeze(TEMPLATE_SCENES.slice()),
SETTING_GROUP_ORDER: deepFreeze(SETTING_GROUP_ORDER.slice()),
};
});
