"use strict";
/*
* 墨间 · 分卷工具数据层（volume-tools）
* 浏览器中挂到 window.MojianVolumeTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络。只做纯数据逻辑，UI 后续整合。
*
* 数据形状（兼容字段，旧数据无 volumes / volumeId 也能直接用）：
* volume = { id, title, intro?} 作品级 volumes 数组，顺序即卷序
* chapter = { id, title, content, status:'draft'|'done', trashed?, outline?,
* summary?, snapshots?, volumeId?} volumeId 可空/缺省 = 未分卷
* novel = { title, author?, intro?, chapters, volumes}
*
* 纯函数约定（与 chapter-tools / batch-tools 一致）：
* - 所有函数只读入参、绝不修改入参；返回的 volumes / chapters 是深拷贝，
* 改动返回值（包括 snapshots）不会影响入参。
* - 入参类型不对时按空数据容忍处理、不抛错；操作类函数在 report.ok / message 说明。
* - id 按字符串等值匹配（数字 1 与字符串 "1" 视为同一 id，方便 DOM dataset 传值），
* 报告中的 id 回填对象自身的 id 原值；字符串 id / volumeId 会先去首尾空白。
* - 已删 = chapter.trashed 为真；字数 = 去掉全部空白后的字符数（与 core.js 一致）。
* - 章节引用了不存在的 volumeId（孤儿引用）时，分组/统计/导出一律按未分卷处理，
* 但不擅自改写章节数据（可用 normalizeVolumes 先拿到孤儿清单再决定）。
* - 回收站章默认不计入分组/统计/导出/大纲；但可以归卷（assignChapterVolume），
* 恢复后归属正确；删卷时回收站章同样回到未分卷。
*
* API：
* normalizeVolumes(volumes, chapters) 清洗卷表 + 孤儿 volumeId 清单
* groupChaptersByVolume(chapters, volumes, options?) 按卷分组（空卷保留）
* assignChapterVolume(chapters, chapterIds, volumeId) 批量归卷 / 移出分卷
* createVolume(volumes, title, idGen?) 新建卷（追加到末尾）
* renameVolume(volumes, volumeId, title) 卷改名
* deleteVolume(volumes, chapters, volumeId) 删卷，其章节回未分卷
* moveVolume(volumes, volumeId, direction) 卷上移 / 下移一步
* volumeStats(chapters, volumes) 每卷与全书统计
* exportWithVolumes(novel, options?) 带卷标题的 TXT / Markdown 导出
* splitIntoVolumes(chapters, plan, options?) 按数量 / 区间计划切卷
* volumeOutline(chapters, volumes, options?) 全书结构大纲文本
* inheritedVolumeId(chapters, volumes, sourceChapter?) 新建章节应继承的分卷 id
* wordCount(text) 辅助：去空白字数
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianVolumeTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 通用小工具
* ================================================================ */

function isPlainObject(v) {
return v!= null && typeof v === "object" &&!Array.isArray(v);
}

function asText(v) { return v == null? "": String(v);}
function asArray(v) { return Array.isArray(v)? v: [];}

// 与 core.js 一致：去掉全部空白后的字符数。
function wordCount(text) {
return asText(text).replace(/\s/g, "").length;
}

function round4(n) { return Math.round(n * 10000) / 10000;}
function round1(n) { return Math.round(n * 10) / 10;}

// 深拷贝（处理 Date 与循环引用），保证返回值与入参完全脱钩。
function deepCopy(value, seen) {
if (value == null || typeof value!== "object") return value;
if (value instanceof Date) return new Date(value.getTime());
seen = seen || new WeakMap();
if (seen.has(value)) return seen.get(value);
if (Array.isArray(value)) {
const arr = [];
seen.set(value, arr);
value.forEach(item => arr.push(deepCopy(item, seen)));
return arr;
}
const out = {};
seen.set(value, out);
Object.keys(value).forEach(key => { out[key] = deepCopy(value[key], seen);});
return out;
}

function copyChapters(chapters) {
return asArray(chapters).map(chapter => deepCopy(chapter));
}

function isValidId(id) {
return (typeof id === "string" && id.trim()!== "") ||
(typeof id === "number" && Number.isFinite(id));
}

// id 匹配键：数字与数字字符串等值（1 与 "1" 同键），字符串先去首尾空白。
function idKey(id) { return typeof id === "string"? id.trim(): String(id);}

// 章节当前的 volumeId（归一化后）：有效 id 原样（字符串去空白），否则 null 表示未分卷。
function chapterVolumeId(chapter) {
if (!isPlainObject(chapter) ||!isValidId(chapter.volumeId)) return null;
return typeof chapter.volumeId === "string"? chapter.volumeId.trim(): chapter.volumeId;
}

function chapterTitle(chapter) {
const title = asText(chapter && chapter.title).trim();
return title || "未命名章节";
}

function isLive(chapter) {
return isPlainObject(chapter) &&!chapter.trashed;
}

// ids 入参归一化：数组 / Set / 单个 id -> 去重后的 id 数组（保留传入顺序）。
function normalizeIds(ids) {
let list;
if (Array.isArray(ids)) list = ids;
else if (ids!= null && typeof ids === "object" && typeof ids[Symbol.iterator] === "function") {
list = Array.from(ids);
} else if (isValidId(ids)) list = [ids];
else list = [];
const seen = new Set();
const out = [];
list.forEach(id => {
if (!isValidId(id)) return;
const key = idKey(id);
if (seen.has(key)) return;
seen.add(key);
out.push(typeof id === "string"? id.trim(): id);
});
return out;
}

let fallbackIdCounter = 0;

/*
* 生成一个不与 takenKeys（idKey 集合）冲突的卷 id，并把新 id 记入集合。
* idGen 可注入（函数，返回 id；也接受 { idGen} 形式在调用方拆好后传入）：
* 返回非法值或抛错时回退到默认生成；返回重复值时自动加 -2/-3 后缀保证唯一。
* 默认 id 形如 vol-<时间36进制>-<序号>-<随机>，仅保证本次调用内不冲突。
*/
function makeVolumeId(idGen, takenKeys) {
let candidate = null;
if (typeof idGen === "function") {
try { candidate = idGen();} catch (e) { candidate = null;}
}
if (!isValidId(candidate)) {
fallbackIdCounter++;
candidate = "vol-" + Date.now().toString(36) + "-" + fallbackIdCounter.toString(36) +
"-" + Math.floor(Math.random() * 0xffffff).toString(36);
}
candidate = typeof candidate === "string"? candidate.trim(): candidate;
if (takenKeys.has(idKey(candidate))) {
let suffix = 2;
while (takenKeys.has(idKey(candidate) + "-" + suffix)) suffix++;
candidate = String(candidate) + "-" + suffix;
}
takenKeys.add(idKey(candidate));
return candidate;
}

function pickIdGen(arg) {
if (typeof arg === "function") return arg;
if (isPlainObject(arg) && typeof arg.idGen === "function") return arg.idGen;
return null;
}

/* ================================================================
* 1. normalizeVolumes：清洗卷表 + 孤儿 volumeId 清单
*
* 清洗规则：
* - 非对象项、id 非法（空字符串 / 非字符串非数字）的项直接丢弃；
* - id 重复（字符串等值）只保留第一项；
* - title 缺省/非字符串/空白时补默认标题「第N卷」（N 为清洗后的卷序，从 1 起），
* 有标题则去首尾空白；intro 非字符串或空白时删除该字段，其余额外字段原样深拷贝保留；
* - 字符串 id 去首尾空白后存回。
* orphanVolumeIds：chapters 中引用了清洗后不存在的 volumeId 的 id 列表
* （含回收站章——恢复后同样是孤儿；按首次出现顺序、字符串等值去重、回填原值）。
* chapters 不传/非法时孤儿清单为空。返回 { volumes, orphanVolumeIds}。
* ================================================================ */

function normalizeVolumes(volumes, chapters) {
const cleaned = [];
const seenKeys = new Set();
asArray(volumes).forEach(item => {
if (!isPlainObject(item) ||!isValidId(item.id)) return;
const key = idKey(item.id);
if (seenKeys.has(key)) return;
seenKeys.add(key);
const volume = deepCopy(item);
volume.id = typeof item.id === "string"? item.id.trim(): item.id;
const title = typeof item.title === "string"? item.title.trim(): "";
volume.title = title || "第" + (cleaned.length + 1) + "卷";
const intro = typeof item.intro === "string"? item.intro.trim(): "";
if (intro) volume.intro = intro;
else delete volume.intro;
cleaned.push(volume);
});

const orphanVolumeIds = [];
const orphanKeys = new Set();
asArray(chapters).forEach(chapter => {
const volumeId = chapterVolumeId(chapter);
if (volumeId == null) return;
const key = idKey(volumeId);
if (seenKeys.has(key) || orphanKeys.has(key)) return;
orphanKeys.add(key);
orphanVolumeIds.push(volumeId);
});

return { volumes: cleaned, orphanVolumeIds};
}

// 内部用：清洗卷表并建 idKey -> volume 映射。
function volumeIndex(volumes) {
const cleaned = normalizeVolumes(volumes).volumes;
const byKey = new Map();
cleaned.forEach(volume => byKey.set(idKey(volume.id), volume));
return { volumes: cleaned, byKey};
}

/* ================================================================
* 2. groupChaptersByVolume：按卷分组
*
* 返回分组数组，每组：
* { volumeId, title, intro, chapters: [{ chapter, index}],
* chapterCount, liveChapterCount, trashedCount, wordCount, doneCount}
* - volumeId 为 null 的是未分卷组，标题「未分卷」、intro 为 ""，始终存在
* （即使为空，方便 UI 做拖放落点）；options.unassignedFirst 默认 true 排最前，
* 传 false 排最后。其余组按卷序，空卷保留。
* - chapters 按书序，index 为章节在原数组中的下标，chapter 为深拷贝；
* 非对象章节项跳过。孤儿 volumeId 的章节进未分卷组。
* - 回收站章默认不计入；options.includeTrashed=true 时一并列入 chapters，
* 并单独计 trashedCount。chapterCount = 本组列出的章节数（= chapters.length），
* liveChapterCount = 其中未删章数；wordCount / doneCount 始终只算未删章
* （doneCount 为 status==='done' 的未删章数）。
* ================================================================ */

function groupChaptersByVolume(chapters, volumes, options) {
const opts = isPlainObject(options)? options: {};
const includeTrashed = opts.includeTrashed === true;
const unassignedFirst = opts.unassignedFirst!== false;
const { volumes: cleaned, byKey} = volumeIndex(volumes);

const makeGroup = (volumeId, title, intro) => ({
volumeId,
title,
intro,
chapters: [],
chapterCount: 0,
liveChapterCount: 0,
trashedCount: 0,
wordCount: 0,
doneCount: 0,
});
const unassigned = makeGroup(null, "未分卷", "");
const groupsByKey = new Map();
const volumeGroups = cleaned.map(volume => {
const group = makeGroup(volume.id, volume.title, volume.intro || "");
groupsByKey.set(idKey(volume.id), group);
return group;
});

asArray(chapters).forEach((chapter, index) => {
if (!isPlainObject(chapter)) return;
const trashed =!!chapter.trashed;
if (trashed &&!includeTrashed) return;
const volumeId = chapterVolumeId(chapter);
const group = (volumeId!= null && groupsByKey.get(idKey(volumeId))) || unassigned;
group.chapters.push({ chapter: deepCopy(chapter), index});
if (trashed) {
group.trashedCount++;
} else {
group.liveChapterCount++;
group.wordCount += wordCount(chapter.content);
if (chapter.status === "done") group.doneCount++;
}
});

const groups = unassignedFirst
? [unassigned].concat(volumeGroups)
: volumeGroups.concat([unassigned]);
groups.forEach(group => { group.chapterCount = group.chapters.length;});
return groups;
}

/* ================================================================
* 3. assignChapterVolume：批量归卷 / 移出分卷
*
* chapterIds 可传数组 / Set / 单个 id，重复去重；只匹配每个 id 的第一个章节
* （章节 id 本应唯一），报告中的 id 按书序回填章节自身原值。
* volumeId 为有效 id 时把章节归入该卷（本函数不接收卷表、不校验卷是否存在，
* 调用方应先确认；归入不存在的卷会形成孤儿引用，分组时按未分卷处理）。
* volumeId 为 null / undefined / 空字符串时移出分卷（删除 volumeId 字段）。
* volumeId 类型非法（对象/布尔等）时不改任何章节，report.ok=false。
* 回收站章也可归卷，恢复后归属正确；本来已在目标卷/已未分卷的进 unchangedIds。
* 返回 { chapters, report: { ok, volumeId, requestedIds, changedIds,
* unchangedIds, missingIds, changedCount, message}}。
* ================================================================ */

function assignChapterVolume(chapters, chapterIds, volumeId) {
const list = asArray(chapters);
const next = copyChapters(chapters);
const requestedIds = normalizeIds(chapterIds);
const target = volumeId == null || (typeof volumeId === "string" && volumeId.trim() === "")
? null
: isValidId(volumeId)
? (typeof volumeId === "string"? volumeId.trim(): volumeId)
: undefined; // 非法
const report = {
ok: true,
volumeId: target === undefined? null: target,
requestedIds: requestedIds.slice(),
changedIds: [],
unchangedIds: [],
missingIds: [],
changedCount: 0,
message: "",
};

if (target === undefined) {
report.ok = false;
report.missingIds = requestedIds.slice();
report.message = "卷 id 无效，未做任何改动。";
return { chapters: next, report};
}

const wanted = new Set(requestedIds.map(idKey));
const foundKeys = new Set();
list.forEach((chapter, index) => {
if (!isPlainObject(chapter) ||!isValidId(chapter.id)) return;
const key = idKey(chapter.id);
if (!wanted.has(key) || foundKeys.has(key)) return;
foundKeys.add(key);
const current = chapterVolumeId(chapter);
const alreadyThere = target == null
? current == null &&!("volumeId" in chapter)
: current!= null && idKey(current) === idKey(target);
// 移出分卷时，字段存在但为空/非法也算需要清理（changed），保证结果干净。
if (alreadyThere) {
report.unchangedIds.push(chapter.id);
return;
}
if (target == null) delete next[index].volumeId;
else next[index].volumeId = target;
report.changedIds.push(chapter.id);
});
report.missingIds = requestedIds.filter(id =>!foundKeys.has(idKey(id)));
report.changedCount = report.changedIds.length;

if (report.changedIds.length) {
report.message = target == null
? "已将 " + report.changedIds.length + " 章移出分卷（变为未分卷）。"
: "已将 " + report.changedIds.length + " 章归入该卷。";
} else if (!requestedIds.length) {
report.message = "没有选中章节，未做任何改动。";
} else {
report.message = target == null
? "没有章节需要移出分卷（选中章节已未分卷或不存在）。"
: "没有章节需要改动（选中章节已在该卷或不存在）。";
}
return { chapters: next, report};
}

/* ================================================================
* 4. createVolume / renameVolume / deleteVolume
*
* 三者都先清洗入参卷表（normalizeVolumes 规则），返回的 volumes 为清洗后深拷贝。
* createVolume(volumes, title, idGen?)：新卷追加到末尾；title 空白补「第N卷」
* （N = 清洗后卷数 + 1）；idGen 可注入（函数或 { idGen}），缺省自动生成唯一字符串，
* 注入值重复/非法时自动去重/回退。返回 { volumes, volume, report}，
* volume 为新建卷（与 volumes 末项同内容、不同对象）。
* renameVolume(volumes, volumeId, title)：title 去首尾空白；空白时恢复默认「第N卷」
* （N 为该卷当前卷序）。卷不存在时不改动、report.ok=false。
* 返回 { volumes, report: { ok, volumeId, title, changed, message}}。
* deleteVolume(volumes, chapters, volumeId)：删除该卷，其全部章节（含回收站章）
* 删除 volumeId 字段回到未分卷。卷不存在时不改动、report.ok=false。
* 返回 { volumes, chapters, report: { ok, deletedVolumeId, deletedTitle,
* unassignedChapterIds, changedIds, message}}，
* unassignedChapterIds / changedIds 为回到未分卷的章节 id（书序，原值）。
* ================================================================ */

function createVolume(volumes, title, idGen) {
const cleaned = normalizeVolumes(volumes).volumes;
const takenKeys = new Set(cleaned.map(v => idKey(v.id)));
const id = makeVolumeId(pickIdGen(idGen), takenKeys);
const cleanTitle = typeof title === "string"? title.trim(): "";
const volume = { id, title: cleanTitle || "第" + (cleaned.length + 1) + "卷"};
cleaned.push(deepCopy(volume));
return {
volumes: cleaned,
volume,
report: {
ok: true,
createdId: id,
volumeId: id,
title: volume.title,
message: "已新建卷「" + volume.title + "」。",
},
};
}

function renameVolume(volumes, volumeId, title) {
const cleaned = normalizeVolumes(volumes).volumes;
const index = isValidId(volumeId)
? cleaned.findIndex(v => idKey(v.id) === idKey(volumeId))
: -1;
if (index < 0) {
return {
volumes: cleaned,
report: {
ok: false,
volumeId: isValidId(volumeId)? volumeId: null,
title: null,
changed: false,
message: "找不到要改名的卷，未做任何改动。",
},
};
}
const cleanTitle = typeof title === "string"? title.trim(): "";
const nextTitle = cleanTitle || "第" + (index + 1) + "卷";
const changed = cleaned[index].title!== nextTitle;
cleaned[index].title = nextTitle;
return {
volumes: cleaned,
report: {
ok: true,
volumeId: cleaned[index].id,
title: nextTitle,
changed,
message: changed? "已将卷名改为「" + nextTitle + "」。": "卷名未变化。",
},
};
}

function deleteVolume(volumes, chapters, volumeId) {
const cleaned = normalizeVolumes(volumes).volumes;
const nextChapters = copyChapters(chapters);
const index = isValidId(volumeId)
? cleaned.findIndex(v => idKey(v.id) === idKey(volumeId))
: -1;
if (index < 0) {
return {
volumes: cleaned,
chapters: nextChapters,
report: {
ok: false,
deletedVolumeId: null,
deletedTitle: null,
unassignedChapterIds: [],
changedIds: [],
message: "找不到要删除的卷，未做任何改动。",
},
};
}
const removed = cleaned.splice(index, 1)[0];
const unassignedChapterIds = [];
asArray(chapters).forEach((chapter, i) => {
if (!isPlainObject(chapter)) return;
const current = chapterVolumeId(chapter);
if (current == null || idKey(current)!== idKey(removed.id)) return;
delete nextChapters[i].volumeId;
if (isValidId(chapter.id)) unassignedChapterIds.push(chapter.id);
});
return {
volumes: cleaned,
chapters: nextChapters,
report: {
ok: true,
deletedVolumeId: removed.id,
deletedTitle: removed.title,
unassignedChapterIds: unassignedChapterIds.slice(),
changedIds: unassignedChapterIds.slice(),
message: "已删除卷「" + removed.title + "」，其 " + unassignedChapterIds.length +
" 章已回到未分卷。",
},
};
}

/* ================================================================
* 5. moveVolume：卷上移 / 下移一步
*
* direction 接受 'up' / 'down' / -1 / 1 / '上移' / '下移'（英文不分大小写）。
* 已在最前/最后、卷不存在或方向非法时不动，moved=false。
* 返回 { volumes, moved, report: { ok, volumeId, direction, fromIndex, toIndex, message}}，
* volumes 为清洗后深拷贝；ok 表示方向与卷都有效（边界不动时 ok 仍为 true）。
* ================================================================ */

function normalizeDirection(direction) {
if (direction === -1 || direction === 1) return direction === -1? "up": "down";
if (typeof direction === "string") {
const d = direction.trim().toLowerCase();
if (d === "up" || d === "-1" || d === "上移") return "up";
if (d === "down" || d === "1" || d === "下移") return "down";
}
return null;
}

function moveVolume(volumes, volumeId, direction) {
const cleaned = normalizeVolumes(volumes).volumes;
const dir = normalizeDirection(direction);
const fromIndex = isValidId(volumeId)
? cleaned.findIndex(v => idKey(v.id) === idKey(volumeId))
: -1;
const report = {
ok: true,
volumeId: fromIndex >= 0? cleaned[fromIndex].id: (isValidId(volumeId)? volumeId: null),
direction: dir,
fromIndex,
toIndex: fromIndex,
message: "",
};
if (!dir) {
report.ok = false;
report.message = "移动方向无效：只能上移（up）或下移（down），未做任何改动。";
return { volumes: cleaned, moved: false, report};
}
if (fromIndex < 0) {
report.ok = false;
report.message = "找不到要移动的卷，未做任何改动。";
return { volumes: cleaned, moved: false, report};
}
const toIndex = dir === "up"? fromIndex - 1: fromIndex + 1;
if (toIndex < 0 || toIndex >= cleaned.length) {
report.message = "「" + cleaned[fromIndex].title + "」已在" +
(dir === "up"? "最前": "最后") + "，未移动。";
return { volumes: cleaned, moved: false, report};
}
const tmp = cleaned[fromIndex];
cleaned[fromIndex] = cleaned[toIndex];
cleaned[toIndex] = tmp;
report.toIndex = toIndex;
report.message = "已将「" + tmp.title + "」" + (dir === "up"? "上移": "下移") + "一位。";
return { volumes: cleaned, moved: true, report};
}

/* ================================================================
* 6. volumeStats：每卷与全书统计
*
* 只统计未删章；回收站章单独计 trashedCount（按其 volumeId 归属，
* 孤儿/未分卷的回收站章计入未分卷）。孤儿 volumeId 的未删章按未分卷统计。
* 返回 {
* volumes: [每卷统计，按卷序，空卷保留],
* unassigned: 未分卷统计（volumeId=null，title='未分卷'）,
* total: { volumeCount, chapterCount, wordCount, doneCount, trashedCount,
* averageChapterWords, avgChapterWords} // 含未分卷
*}
* 每卷统计：{ volumeId, title, intro, chapterCount, wordCount, doneCount,
* trashedCount, averageChapterWords, avgChapterWords, wordRatio, wordPercent}
* averageChapterWords = wordCount / chapterCount（保留 1 位小数，无章为 0，
* avgChapterWords 为同值别名）；wordRatio 为占全书未删字数比例 0~1（保留 4 位），
* wordPercent 为 0~100（保留 1 位）；全书字数为 0 时比例为 0。
* ================================================================ */

function volumeStats(chapters, volumes) {
const groups = groupChaptersByVolume(chapters, volumes, { includeTrashed: true});
const totalWords = groups.reduce((sum, g) => sum + g.wordCount, 0);

const toStat = group => {
const average = group.liveChapterCount
? round1(group.wordCount / group.liveChapterCount)
: 0;
return {
volumeId: group.volumeId,
title: group.title,
intro: group.intro,
chapterCount: group.liveChapterCount,
wordCount: group.wordCount,
doneCount: group.doneCount,
trashedCount: group.trashedCount,
averageChapterWords: average,
avgChapterWords: average,
wordRatio: totalWords? round4(group.wordCount / totalWords): 0,
wordPercent: totalWords? round1((group.wordCount / totalWords) * 100): 0,
};
};

const unassignedGroup = groups.find(g => g.volumeId == null);
const volumeGroups = groups.filter(g => g.volumeId!= null);
const totalChapters = groups.reduce((sum, g) => sum + g.liveChapterCount, 0);
const totalAverage = totalChapters? round1(totalWords / totalChapters): 0;

return {
volumes: volumeGroups.map(toStat),
unassigned: toStat(unassignedGroup),
total: {
volumeCount: volumeGroups.length,
chapterCount: totalChapters,
wordCount: totalWords,
doneCount: groups.reduce((sum, g) => sum + g.doneCount, 0),
trashedCount: groups.reduce((sum, g) => sum + g.trashedCount, 0),
averageChapterWords: totalAverage,
avgChapterWords: totalAverage,
},
};
}

/* ================================================================
* 7. exportWithVolumes：带卷标题的导出文本
*
* novel = { title, author?, intro?, chapters, volumes}；
* options.format: 'txt'（默认）| 'md'（'markdown' 同义）；非法值按 txt。
* 只导出未删章；未分卷章（含孤儿引用）按书序排在最前且不加「未分卷」标题行
* （options.includeUnassignedHeading=true 时加上），随后按卷序逐卷导出，
* 空卷不输出标题行。卷 intro 非空时作为卷标题下的一段一并导出。
* TXT：书名 / 作者：X / 简介 / 卷名 / 章名 / 正文，各块以空行分隔，文末单个换行。
* Markdown：有作者/类型/标签时先写 YAML front matter（导回不丢署名），
* 再 # 书名 / 简介 / ## 卷名 / ### 章名 / 正文；无元数据时与旧版一致。
* 书名为空用「未命名作品」，章名为空用「未命名章节」，正文裁首尾空白、
* 空正文章只留标题行。没有未删章时仍输出书名等头部信息。
* 返回 { text, fileName, format, report: { ok, chapterCount, wordCount,
* volumeCount, message}}；volumeCount 为实际导出的非空卷数（不含未分卷），
* fileName 为清洗后的书名 +.txt/.md，实际带了卷（volumeCount>0）时加
* 「-带分卷」后缀，与平铺导出的同名文件区分、不互相覆盖。
* ================================================================ */

function sanitizeFileName(title) {
const cleaned = asText(title)
.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
.replace(/\s+/g, " ")
.trim()
.replace(/[.]+$/, "");
return cleaned || "未命名作品";
}

function exportWithVolumes(novel, options) {
const opts = isPlainObject(options)? options: {};
const format = opts.format === "md" || opts.format === "markdown"? "md": "txt";
const book = isPlainObject(novel)? novel: {};
const bookTitle = asText(book.title).replace(/\s+/g, " ").trim() || "未命名作品";
const author = asText(book.author).trim();
const intro = asText(book.intro).trim();

const groups = groupChaptersByVolume(book.chapters, book.volumes);
const blocks = [];
// Markdown 有作者/类型/标签时写 YAML front matter（与 core.novelToText
// 同口径，导入层可原样读回）；此前只写「作者：X」一行，导回混进简介、
// 类型/标签全丢。无元数据时不写，输出与旧版一致；TXT 保持作者行。
if (format === "md") {
const genre = asText(book.genre).trim();
const tags = [];
asArray(book.tags).forEach(t => { const s = typeof t === "string"? t.trim(): ""; if (s && !tags.includes(s)) tags.push(s); });
if (author || genre || tags.length) {
const lines = ["---", "title: " + JSON.stringify(bookTitle)];
if (author) lines.push("author: " + JSON.stringify(author));
if (genre) lines.push("genre: " + JSON.stringify(genre));
if (tags.length) lines.push("tags: [" + tags.map(t => JSON.stringify(t)).join(", ") + "]");
lines.push("---");
blocks.push(lines.join("\n"));
}
}
blocks.push(format === "md"? "# " + bookTitle: bookTitle);
if (author && format !== "md") blocks.push("作者：" + author);
if (intro) blocks.push(intro);

let chapterCount = 0;
let exportedWords = 0;
let volumeCount = 0;
groups.forEach(group => {
if (!group.chapters.length) return; // 空卷 / 空未分卷组不输出
if (group.volumeId!= null) {
volumeCount++;
blocks.push((format === "md"? "## ": "") + group.title);
if (group.intro) blocks.push(group.intro);
} else if (opts.includeUnassignedHeading === true) {
blocks.push((format === "md"? "## ": "") + group.title);
}
group.chapters.forEach(({ chapter}) => {
chapterCount++;
exportedWords += wordCount(chapter.content);
blocks.push((format === "md"? "### ": "") + chapterTitle(chapter));
const body = asText(chapter.content).replace(/^\s+/, "").replace(/\s+$/, "");
if (body) blocks.push(body);
});
});

return {
text: blocks.join("\n\n") + "\n",
fileName: sanitizeFileName(bookTitle) + (volumeCount? "-带分卷": "") +
(format === "md"? ".md": ".txt"),
format,
report: {
ok: true,
chapterCount,
wordCount: exportedWords,
volumeCount,
message: chapterCount
? "已导出 " + chapterCount + " 章" +
(volumeCount? "（含 " + volumeCount + " 卷）": "") +
"，共 " + exportedWords.toLocaleString() + " 字。"
: "没有可导出的未删章节，仅导出书名等头部信息。",
},
};
}

/* ================================================================
* 8. splitIntoVolumes：按计划切卷
*
* plan 为数组，每项二选一：
* - { title, chapterCount}：从未删章序列的当前游标起连续取 chapterCount 章成一卷，
* 游标随之推进；chapterCount 非法/负数按 0（仍建空卷），小数向下取整。
* - { title, fromIndex, toIndex}：取未删章序列下标区间 [fromIndex, toIndex]
* （含两端）成一卷；下标钳制到序列范围，两端颠倒时自动交换，
* 完全落在序列外则为空卷；区间项不推进 chapterCount 游标（不建议混用）。
* 非对象 plan 项跳过（不建卷）；title 空白补「第N卷」（N 为已建卷序）。
* 超出计划的未删章剩余为未分卷；区间重叠时后项覆盖前项的归属。
* 这是整表重建：所有章节（含回收站章）先清除原 volumeId，再按计划归卷，
* 因此回收站章切卷后为未分卷，不会留下指向旧卷的孤儿引用。
* options.idGen 可注入卷 id 生成（函数或直接传函数作第三参），规则同 createVolume。
* 返回 { volumes, chapters, report: { ok, volumeCount, assignedChapterCount,
* unassignedChapterCount, trashedCount, volumes: [{ volumeId, title,
* chapterCount, chapterIds}], message}}；
* report.volumes 的 chapterCount/chapterIds 为最终归属（书序），
* assigned/unassigned 只数未删章。
* ================================================================ */

function splitIntoVolumes(chapters, plan, options) {
const list = asArray(chapters);
const next = copyChapters(chapters);
const idGen = pickIdGen(options);

// 未删章序列：原下标列表，下标即 plan 区间所指的位置。
const liveIndexes = [];
let trashedCount = 0;
list.forEach((chapter, index) => {
if (!isPlainObject(chapter)) return;
if (chapter.trashed) trashedCount++;
else liveIndexes.push(index);
});

// 整表重建：先清掉全部旧归属（含回收站章与非法条目上的残留字段）。
next.forEach(chapter => {
if (isPlainObject(chapter)) delete chapter.volumeId;
});

const volumes = [];
const takenKeys = new Set();
const assignment = new Map(); // 原下标 -> volumeId（后写覆盖先写）
let cursor = 0;

asArray(plan).forEach(item => {
if (!isPlainObject(item)) return;
const cleanTitle = typeof item.title === "string"? item.title.trim(): "";
const volume = {
id: makeVolumeId(idGen, takenKeys),
title: cleanTitle || "第" + (volumes.length + 1) + "卷",
};
volumes.push(volume);

let from;
let to; // 未删序列下标区间 [from, to)，已钳制
if (item.fromIndex!= null || item.toIndex!= null) {
let a = Math.floor(Number(item.fromIndex));
let b = Math.floor(Number(item.toIndex));
if (!Number.isFinite(a)) a = 0;
if (!Number.isFinite(b)) b = a;
if (a > b) { const t = a; a = b; b = t;}
from = Math.max(0, Math.min(a, liveIndexes.length));
to = Math.max(from, Math.min(b + 1, liveIndexes.length));
if (b < 0 || a >= liveIndexes.length) { from = 0; to = 0;}
} else {
const count = Math.max(0, Math.floor(Number(item.chapterCount)) || 0);
from = Math.min(cursor, liveIndexes.length);
to = Math.min(cursor + count, liveIndexes.length);
cursor += count;
}
for (let i = from; i < to; i++) assignment.set(liveIndexes[i], volume.id);
});

assignment.forEach((volumeId, index) => { next[index].volumeId = volumeId;});

const reportVolumes = volumes.map(volume => {
const chapterIds = [];
liveIndexes.forEach(index => {
if (assignment.get(index) === volume.id && isValidId(list[index].id)) {
chapterIds.push(list[index].id);
}
});
return {
volumeId: volume.id,
title: volume.title,
chapterCount: liveIndexes.filter(i => assignment.get(i) === volume.id).length,
chapterIds,
};
});
const assignedChapterCount = assignment.size;
const unassignedChapterCount = liveIndexes.length - assignedChapterCount;

return {
volumes,
chapters: next,
report: {
ok: true,
volumeCount: volumes.length,
assignedChapterCount,
unassignedChapterCount,
trashedCount,
volumes: reportVolumes,
message: volumes.length
? "已切分为 " + volumes.length + " 卷，" + assignedChapterCount + " 章已归卷" +
(unassignedChapterCount? "，" + unassignedChapterCount + " 章未分卷": "") + "。"
: "计划为空，未生成任何卷，全部章节为未分卷。",
},
};
}

/* ================================================================
* 9. volumeOutline：全书结构大纲文本
*
* 适合复制给编辑 / AI。只列未删章（options.includeTrashed=true 时回收站章
* 一并列出并标注「回收站」）；未分卷组排最前且为空时省略，空卷保留一行。
* 格式示例：
* 全书结构大纲（共 1 卷，未分卷 1 章，共 3 章，1200 字）
*
* [未分卷]1 章 · 300 字（实际输出中卷名外为黑方头括号）
* - 序章（300 字 · 已完成）— 主角登场……
*
* [第一卷 风起]2 章 · 900 字
* - 第1章 出发（500 字 · 草稿）— （无章纲）
* 每章一行：标题、字数、状态（done=已完成，其余=草稿）、章纲摘要：
* 优先 outline、其次 summary，空白折叠后截断到 options.maxSummaryLength
* （默认 60）字，超长加「…」；两者皆空标注「（无章纲）」。
* 卷 intro 非空时在卷标题行下一行缩进列出。返回字符串（无尾随换行）。
* ================================================================ */

function volumeOutline(chapters, volumes, options) {
const opts = isPlainObject(options)? options: {};
const includeTrashed = opts.includeTrashed === true;
const maxSummaryLength = Number.isInteger(opts.maxSummaryLength) && opts.maxSummaryLength > 0
? opts.maxSummaryLength
: 60;
const groups = groupChaptersByVolume(chapters, volumes, { includeTrashed});
const stats = volumeStats(chapters, volumes);

const header = "全书结构大纲（共 " + stats.total.volumeCount + " 卷" +
(stats.unassigned.chapterCount? "，未分卷 " + stats.unassigned.chapterCount + " 章": "") +
"，共 " + stats.total.chapterCount + " 章，" + stats.total.wordCount + " 字）";
const lines = [header];

let listedAny = false;
groups.forEach(group => {
if (group.volumeId == null &&!group.chapters.length) return; // 空未分卷组省略
listedAny = true;
lines.push("");
lines.push("\u3010" + group.title + "\u3011" + group.liveChapterCount + " 章 · " +
group.wordCount + " 字" +
(group.trashedCount? "（含回收站 " + group.trashedCount + " 章）": ""));
if (group.intro) lines.push("  " + group.intro);
group.chapters.forEach(({ chapter}) => {
const statusText = chapter.trashed
? "回收站"
: chapter.status === "done"? "已完成": "草稿";
const rawSummary = asText(chapter.outline).trim() || asText(chapter.summary).trim();
const summary = rawSummary.replace(/\s+/g, " ");
const summaryText = summary
? (summary.length > maxSummaryLength
? summary.slice(0, maxSummaryLength) + "…"
: summary)
: "（无章纲）";
lines.push("- " + chapterTitle(chapter) + "（" + wordCount(chapter.content) +
" 字 · " + statusText + "）— " + summaryText);
});
});

if (!listedAny) lines.push("", "（暂无章节）");
return lines.join("\n");
}

/* ================================================================
* 10. inheritedVolumeId：新建章节应继承的分卷
*
* 建章路径（新建章/拆章/AI 新章/计划批量建章）此前都不带 volumeId，
* 有分卷的书新章掉进「未分卷」组排到所有卷之前，目录与带分卷导出顺序全错。
* - 传 sourceChapter（拆章）：继承被拆章所在卷；
* - 不传（追加到书末建章）：继承最后一章未删章所在卷（回收站章不算，
*   追加位置在书末，归属应与相邻的上一章一致）；
* - 来源未分卷、volumeId 是孤儿引用、卷表为空/畸形时返回 null（不造孤儿引用），
*   调用方据此不写 volumeId 字段，保持旧数据形态。
* 返回卷表里该卷 id 的原值（数字/字符串等值匹配）。
* ================================================================ */

function inheritedVolumeId(chapters, volumes, sourceChapter) {
const { byKey} = volumeIndex(volumes);
if (!byKey.size) return null;
let source = isPlainObject(sourceChapter)? sourceChapter: null;
if (!source) {
const list = asArray(chapters);
for (let i = list.length - 1; i >= 0; i--) {
if (isLive(list[i])) { source = list[i]; break;}
}
}
if (!source) return null;
const volumeId = chapterVolumeId(source);
if (volumeId == null) return null;
const volume = byKey.get(idKey(volumeId));
return volume? volume.id: null;
}

return {
normalizeVolumes,
inheritedVolumeId,
groupChaptersByVolume,
assignChapterVolume,
createVolume,
renameVolume,
deleteVolume,
moveVolume,
volumeStats,
exportWithVolumes,
splitIntoVolumes,
volumeOutline,
wordCount,
};
});
