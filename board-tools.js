"use strict";
/*
* 墨间 · 章节看板 / 全书词云 / 选章导出纯函数模块（board-tools）
* 浏览器中挂到 window.MojianBoardTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM、localStorage 或其它 *-tools；只报告/拼装，不修改入参。
* 非法入参一律容忍、不抛错；文案为简体中文。
*
* 约定（与 app / 其它 *-tools 一致）：
* - 已删 = chapter.trashed 为真值，一律跳过（只在 summary 里计 trashedCount）；
* chapterIndex 始终是原 chapters 数组下标，方便 UI 定位。
* - 字数 = 去掉全部空白后的字符数（与 core.js wordCount 口径一致），只数正文。
* - status 只有 'draft' | 'done' 两态，非 'done' 一律按草稿看待。
* - 本章目标字数 chapter.targetWords 优先，缺失用全书统一目标
* novel.defaultChapterTarget 兜底（同 app chapterGoalOf 口径）；都未设则
* targetWords / goalPercent 为 null，goalPercent 封顶 100。
* - 分卷口径同 volume-tools：volumeId 按字符串等值匹配（1 与 "1" 同卷），
* 引用不存在的卷（孤儿引用）按未分卷处理，卷名缺失补「第N卷」。
* - 设定卡 notes = [{ id, type, title, content}]；别名口径同 glossary-tools：
* 标题以「/」「／」「|」分隔时第一段为主名、其余为别名，卡内「别名：X、Y」
* 一行（又称/外号/昵称同等对待）拆别名，也容忍卡上直接带 aliases 数组。
*
* 提供：
* chapterBoard(novel, options?) 章节看板数据（两列/完成率/分卷进度/推荐）
* boardText(board, novelTitle?) 进度清单纯文本导出
* wordCloud(chapters, notes, options?) 全书词云数据（高频词组 + 设定词条）
* selectChaptersExport(novel, options?) 选章导出拼装（区间/预设，txt/md）
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianBoardTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 基础工具
* ================================================================ */

function isObj(v) { return!!v && typeof v === "object" &&!Array.isArray(v);}
function asText(v) {
if (typeof v === "string") return v;
if (typeof v === "number" && Number.isFinite(v)) return String(v);
return "";
}
function asArray(v) { return Array.isArray(v)? v: [];}
function nonSpaceLen(s) { return s.replace(/\s/g, "").length;}
function round1(n) { return Math.round(n * 10) / 10;}
function round4(n) { return Math.round(n * 10000) / 10000;}
function cmpStr(a, b) { return a < b? -1: a > b? 1: 0;}
// 千分位（自带实现，避免 toLocaleString 随运行环境语言变化）。
function fmtNum(n) {
const s = String(Math.max(0, Math.floor(Number(n) || 0)));
return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
// 百分比展示：整数不带小数（40%），否则一位小数（33.3%）。
function fmtPercent(p) {
const v = round1(Number(p) || 0);
return (v % 1 === 0? String(Math.round(v)): String(v)) + "%";
}
function isValidId(id) {
return (typeof id === "string" && id.trim()!== "") ||
(typeof id === "number" && Number.isFinite(id));
}
function idKey(id) { return typeof id === "string"? id.trim(): String(id);}
function toTarget(v) {
const n = Math.floor(Number(v));
return Number.isFinite(n) && n > 0? n: 0;
}

// 清洗卷表（简化版 volume-tools normalizeVolumes）：丢非法/重复 id，
// 卷名缺失补「第N卷」。返回 [{ id, title}]，顺序即卷序。
function cleanVolumes(volumes) {
const out = [];
const seen = new Set();
for (const item of asArray(volumes)) {
if (!isObj(item) ||!isValidId(item.id)) continue;
const key = idKey(item.id);
if (seen.has(key)) continue;
seen.add(key);
const title = asText(item.title).trim();
out.push({
id: typeof item.id === "string"? item.id.trim(): item.id,
title: title || "第" + (out.length + 1) + "卷",
});
}
return out;
}

// 把 novel 入参归一化：容忍直接传章节数组。返回内部结构（新对象，不改入参）。
// live 为未删章列表（书序），每项含原下标/标题/正文/状态/字数/卷归属等。
function normalizeNovel(novel, options) {
const opts = isObj(options)? options: {};
const book = Array.isArray(novel)? { chapters: novel}
: isObj(novel)? novel: {};
const volumes = cleanVolumes(book.volumes);
const volumeByKey = new Map(volumes.map(function (v) { return [idKey(v.id), v];}));
const defaultTarget = toTarget(opts.defaultChapterTarget) ||
toTarget(opts.defaultTargetWords) ||
toTarget(book.defaultChapterTarget);

const live = [];
let trashedCount = 0;
asArray(book.chapters).forEach(function (ch, index) {
if (!isObj(ch)) return; // 非对象章节项跳过（不计入回收站）
if (ch.trashed) { trashedCount++; return;}
const content = asText(ch.content);
const words = nonSpaceLen(content);
const volume = isValidId(ch.volumeId)
? volumeByKey.get(idKey(ch.volumeId)) || null: null;
const target = toTarget(ch.targetWords) || defaultTarget;
live.push({
chapterIndex: index,
chapterId: isValidId(ch.id)? ch.id: null,
title: asText(ch.title).trim() || "未命名章节",
content: content,
status: ch.status === "done"? "done": "draft",
words: words,
outline: asText(ch.outline),
volumeId: volume? volume.id: null,
volumeTitle: volume? volume.title: null,
targetWords: target || null,
goalPercent: target? Math.min(100, round1(words * 100 / target)): null,
});
});

return {
title: asText(book.title).replace(/\s+/g, " ").trim(),
author: asText(book.author).trim(),
intro: asText(book.intro).trim(),
volumes: volumes,
live: live,
trashedCount: trashedCount,
notes: asArray(book.notes),
};
}

// 看板卡片（对外形状）：只暴露 UI 需要的字段，不带正文。
function toCard(ch) {
return {
chapterIndex: ch.chapterIndex,
chapterId: ch.chapterId,
title: ch.title,
status: ch.status,
words: ch.words,
volumeId: ch.volumeId,
volumeTitle: ch.volumeTitle,
targetWords: ch.targetWords,
goalPercent: ch.goalPercent,
hasOutline: ch.outline.trim()!== "",
isEmpty: ch.words === 0,
};
}

/* ================================================================
* 1. chapterBoard：章节看板
*
* 返回 {
* title, // 书名（可能为 ""）
* columns: { draft: [卡片], done: [卡片]}, // 两列，书序
* draft, done, // 同 columns 两列的别名（同一引用）
* totalChapters, draftCount, doneCount, trashedCount,
* totalWords, draftWords, doneWords,
* completionRate, // 0~1（done/total，保留 4 位；无章为 0）
* completionPercent, // 0~100（保留 1 位）
* volumes: [{ volumeId, title, chapterCount, draftCount, doneCount,
* completionRate, completionPercent, words}],
* volumeProgress, // volumes 的别名（同一引用）
* recommendations: [{ chapterIndex, chapterId, title, words, volumeTitle,
* targetWords, goalPercent, kind, reason}],
* nextUp, // recommendations 的别名（同一引用）
* summary: { totalChapters, draftCount, doneCount, trashedCount,
* totalWords, completionRate, completionPercent,
* emptyCount, missingOutlineCount, message}
*}
* 卡片：{ chapterIndex, chapterId, title, status, words, volumeId,
* volumeTitle|null, targetWords|null, goalPercent|null,
* hasOutline, isEmpty}
*
* 分卷进度：按卷序逐卷一行（空卷保留，完成率 0）；未分卷（含孤儿引用）
* 单列一行排在最后，仅当确有未分卷章、或全书根本没有卷时才出现，
* 避免已全部分卷的书多一行空的「未分卷」。
*
* 「接下来先写」推荐规则（自定，1~3 个，options.recommendLimit 可调，
* 钳制 0~3，默认 3；已完成章永不推荐）：
* 三个梯队——① continue：已开写（字数>0）的草稿，字数多者优先
* （同字数按书序）；② empty：空章（字数=0 的草稿），有章纲者优先、
* 其次书序；③ missing-outline：缺章纲的草稿，按书序（最早的缺口先补）。
* 先按梯队顺序各取至多 1 个（保证推荐有区分度：续写/开新章/补纲），
* 章节不重复；若还不满额，再按梯队顺序从剩余候选里补齐。
* 每条带 kind 与中文 reason；续写/空章若同时缺章纲，理由里会一并提醒。
* ================================================================ */

function buildRecommendations(live, limit) {
if (limit <= 0) return [];
const drafts = live.filter(function (ch) { return ch.status === "draft";});
const tiers = [
{
kind: "continue",
list: drafts.filter(function (ch) { return ch.words > 0;})
.sort(function (a, b) {
return (b.words - a.words) || (a.chapterIndex - b.chapterIndex);
}),
},
{
kind: "empty",
list: drafts.filter(function (ch) { return ch.words === 0;})
.sort(function (a, b) {
const ao = a.outline.trim()? 0: 1;
const bo = b.outline.trim()? 0: 1;
return (ao - bo) || (a.chapterIndex - b.chapterIndex);
}),
},
{
kind: "missing-outline",
list: drafts.filter(function (ch) { return!ch.outline.trim();})
.sort(function (a, b) { return a.chapterIndex - b.chapterIndex;}),
},
];

const picked = []; // { ch, kind}
const used = new Set();
const take = function (ch, kind) {
used.add(ch.chapterIndex);
picked.push({ ch: ch, kind: kind});
};
// 第一轮：每梯队至多 1 个
for (const tier of tiers) {
if (picked.length >= limit) break;
const ch = tier.list.find(function (c) { return!used.has(c.chapterIndex);});
if (ch) take(ch, tier.kind);
}
// 第二轮：不满额时按梯队顺序补齐
for (const tier of tiers) {
for (const ch of tier.list) {
if (picked.length >= limit) break;
if (!used.has(ch.chapterIndex)) take(ch, tier.kind);
}
if (picked.length >= limit) break;
}

return picked.map(function (p) {
const ch = p.ch;
const missingOutline =!ch.outline.trim();
let reason;
if (p.kind === "continue") {
reason = "已开写 " + fmtNum(ch.words) + " 字";
if (ch.targetWords) {
reason += ch.words >= ch.targetWords
? "，已达目标字数，补完收尾即可标记完成"
: "，距目标 " + fmtNum(ch.targetWords) + " 字还差 " +
fmtNum(ch.targetWords - ch.words) + " 字，先写完这一章";
} else {
reason += "，是未完成草稿里进度靠前的一章，先写完这一章";
}
if (missingOutline) reason += "；尚缺章纲，写前先补一句本章要写什么";
} else if (p.kind === "empty") {
reason = missingOutline
? "尚未动笔且缺章纲，先补一句章纲再开写"
: "尚未动笔，但已有章纲，可直接按纲开写";
} else {
reason = (ch.words > 0
? "已写 " + fmtNum(ch.words) + " 字但尚缺章纲"
: "尚未动笔且缺章纲") + "，先补章纲理清这一章要写什么";
}
return {
chapterIndex: ch.chapterIndex,
chapterId: ch.chapterId,
title: ch.title,
words: ch.words,
volumeTitle: ch.volumeTitle,
targetWords: ch.targetWords,
goalPercent: ch.goalPercent,
kind: p.kind,
reason: reason,
};
});
}

function chapterBoard(novel, options) {
const opts = isObj(options)? options: {};
const book = normalizeNovel(novel, opts);
const live = book.live;

const draft = [];
const done = [];
let totalWords = 0, draftWords = 0, doneWords = 0;
let emptyCount = 0, missingOutlineCount = 0;
for (const ch of live) {
totalWords += ch.words;
if (ch.words === 0) emptyCount++;
if (!ch.outline.trim()) missingOutlineCount++;
if (ch.status === "done") { done.push(toCard(ch)); doneWords += ch.words;}
else { draft.push(toCard(ch)); draftWords += ch.words;}
}
const totalChapters = live.length;
const completionRate = totalChapters? round4(done.length / totalChapters): 0;
const completionPercent = totalChapters? round1(done.length * 100 / totalChapters): 0;

// 分卷进度：逐卷统计 + 未分卷单列
const progressOf = function (volumeId, title, chapters) {
const doneCount = chapters.filter(function (c) { return c.status === "done";}).length;
return {
volumeId: volumeId,
title: title,
chapterCount: chapters.length,
draftCount: chapters.length - doneCount,
doneCount: doneCount,
completionRate: chapters.length? round4(doneCount / chapters.length): 0,
completionPercent: chapters.length? round1(doneCount * 100 / chapters.length): 0,
words: chapters.reduce(function (s, c) { return s + c.words;}, 0),
};
};
const volumes = book.volumes.map(function (v) {
return progressOf(v.id, v.title, live.filter(function (c) {
return c.volumeId!== null && idKey(c.volumeId) === idKey(v.id);
}));
});
const unassigned = live.filter(function (c) { return c.volumeId === null;});
if (unassigned.length ||!book.volumes.length) {
volumes.push(progressOf(null, "未分卷", unassigned));
}

let recommendLimit = 3;
const rawLimit = opts.recommendLimit!= null? opts.recommendLimit: opts.limit;
if (Number.isFinite(rawLimit)) {
recommendLimit = Math.min(3, Math.max(0, Math.floor(rawLimit)));
}
const recommendations = buildRecommendations(live, recommendLimit);

let message;
if (!totalChapters) message = "暂无章节，先新建一章开始写作。";
else if (!draft.length) {
message = "全部 " + totalChapters + " 章已完成，共 " + fmtNum(totalWords) + " 字。";
} else {
message = "共 " + totalChapters + " 章，已完成 " + done.length + " 章（" +
fmtPercent(completionPercent) + "），草稿 " + draft.length + " 章，共 " +
fmtNum(totalWords) + " 字。";
}

return {
title: book.title,
columns: { draft: draft, done: done},
draft: draft,
done: done,
totalChapters: totalChapters,
draftCount: draft.length,
doneCount: done.length,
trashedCount: book.trashedCount,
totalWords: totalWords,
draftWords: draftWords,
doneWords: doneWords,
completionRate: completionRate,
completionPercent: completionPercent,
volumes: volumes,
volumeProgress: volumes,
recommendations: recommendations,
nextUp: recommendations,
summary: {
totalChapters: totalChapters,
draftCount: draft.length,
doneCount: done.length,
trashedCount: book.trashedCount,
totalWords: totalWords,
completionRate: completionRate,
completionPercent: completionPercent,
emptyCount: emptyCount,
missingOutlineCount: missingOutlineCount,
message: message,
},
};
}

/* ================================================================
* 2. boardText：进度清单纯文本
*
* board 为 chapterBoard 的返回值；也容忍直接传 novel 对象/章节数组
* （内部先跑 chapterBoard）。novelTitle 可传字符串或 { title}，
* 缺省用 board.title，再缺省「未命名作品」。
* 格式：标题行 / 完成率行 / 分卷进度 / 接下来先写 / 草稿清单（- []）/
* 已完成清单（- [x]），无尾随换行。非法入参也返回一份零值清单，不抛错。
* ================================================================ */

function boardText(board, novelTitle) {
let data = isObj(board) && isObj(board.columns)? board: null;
if (!data) data = chapterBoard(board);
const draft = asArray(data.columns && data.columns.draft);
const done = asArray(data.columns && data.columns.done);
const title = (typeof novelTitle === "string"? novelTitle.trim(): "") ||
(isObj(novelTitle)? asText(novelTitle.title).trim(): "") ||
asText(data.title).trim() || "未命名作品";
const total = Number.isFinite(data.totalChapters)
? data.totalChapters: draft.length + done.length;
const percent = Number.isFinite(data.completionPercent)
? data.completionPercent
: (total? round1(done.length * 100 / total): 0);

const lines = [];
lines.push("《" + title + "》章节进度清单");
lines.push("完成率：" + fmtPercent(percent) + "（已完成 " + done.length +
" / 共 " + total + " 章，草稿 " + draft.length + " 章，共 " +
fmtNum(data.totalWords) + " 字）");

const volumes = asArray(data.volumes);
if (volumes.length) {
lines.push("", "分卷进度：");
for (const v of volumes) {
if (!isObj(v)) continue;
lines.push("- " + (asText(v.title).trim() || "未分卷") + "：" +
(v.doneCount || 0) + "/" + (v.chapterCount || 0) + " 章完成（" +
fmtPercent(v.completionPercent) + "）· " + fmtNum(v.words) + " 字");
}
}

const recommendations = asArray(data.recommendations);
if (recommendations.length) {
lines.push("", "接下来先写：");
recommendations.forEach(function (r, i) {
if (!isObj(r)) return;
lines.push((i + 1) + ". 「" + (asText(r.title).trim() || "未命名章节") +
"」（" + fmtNum(r.words) + " 字）— " + asText(r.reason));
});
}

const cardLine = function (card, mark) {
const parts = [fmtNum(card.words) + " 字"];
if (card.volumeTitle) parts.push(asText(card.volumeTitle));
if (card.targetWords) {
parts.push("目标 " + fmtNum(card.targetWords) + " 字" +
(card.goalPercent!= null? "（" + fmtPercent(card.goalPercent) + "）": ""));
}
return "- [" + mark + "] " + (asText(card.title).trim() || "未命名章节") +
" · " + parts.join(" · ");
};
lines.push("", "草稿（" + draft.length + "）：");
if (draft.length) draft.forEach(function (c) { if (isObj(c)) lines.push(cardLine(c, " "));});
else lines.push("（暂无）");
lines.push("", "已完成（" + done.length + "）：");
if (done.length) done.forEach(function (c) { if (isObj(c)) lines.push(cardLine(c, "x"));});
else lines.push("（暂无）");

return lines.join("\n");
}

/* ================================================================
* 3. wordCloud：全书词云数据
*
* 入参：chapters 为章节数组（或 novel 对象，此时 notes 缺省取 novel.notes）；
* notes 为设定卡数组（或 novel 对象）。只数未删章正文，不数标题。
* options: { limit=60, minCount=3, keepSettingTerms=true}
* limit=0 返回 []；minCount<1/非法按默认 3。
*
* 两类词合并：
* (a) 2~4 字高频词组：口径参考 worduse-tools frequentPhrases 的简化自带实现
* （本模块零依赖、不跨模块引用，故在此重写一版）：只在汉字序列内切
* n-gram（标点/空白/字母数字断开，不拼跨句假词）；功能词过滤——
* 2 字词两字皆功能字或命中功能词组表才过滤，3~4 字词含 >=2 个功能字、
* 代词/语气词打头、助词收尾、全同字时过滤；包含去重——短词组被已保留的
* 长词组包含且长词组次数 >= 短词组 90% 时只留长词组。
* (b) 设定词条：人物（兼容「角色」）/ 世界观 / 地点 / 势力卡的主名 + 别名
* 整词计数，别名提及归一计入主名；全部生效名字长词优先遮罩计数，
* 避免「青云」在「青云宗」里重复计数；别名与他人主名冲突时以主名为准、
* 同一别名多卡声明只保留先出现者（同 glossary 口径）。主名/别名短于
* 2 字、超 20 字或含句读的视为不是词条名，跳过。同名卡合并（别名并集）。
* 合并去重：与设定主名/别名同形的词组不再单列（已计入设定词条）；
* 被设定词条包含且设定词条次数 >= 其 90% 的词组碎片也去掉。
*
* keepSettingTerms=true（默认）时，设定词条只要在正文出现过（count>=1）
* 就保留、不受 minCount 限制，并在 limit 名额内优先占位（按次数降序取，
* 剩余名额给高频词组）；为 false 时设定词条与词组同等竞争 minCount/limit。
* 从未在正文出现的设定词条不进词云（count=0 无字号可言）。
*
* 返回 [{ word, count, chapterCount, isSettingTerm, type|null, aliases,
* weight, distribution: [{ chapterIndex, chapterTitle, count}]}]
* 按 count 降序（同数：设定词条优先、词长降序、字典序升序）；
* weight 为 count / 本次返回最大值，0~1（保留 4 位），供 UI 定字号；
* distribution 只含出现过的章，按原下标升序。
* ================================================================ */

const SETTING_TYPES = ["人物", "角色", "世界观", "地点", "势力"];
const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
const TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

// 功能字表（同 worduse-tools STOP_CHARS 口径的简化拷贝，见上注释）。
const STOP_CHARS = new Set(
"的了是我你他她它们这那在有和就都不也人个上中大来去说看想知道没有一个什么怎么" +
"还又再把被让给为以之而但却若或已将要会能可应须必得地着过吗呢吧啊呀哦嗯嘛啦哇" +
"谁哪为何此其与及于向往朝跟同共并且则便即乃每各某另该时候后未曾刚仅只皆俱均" +
"现经需因所且者里样前起听下外"
);
const EDGE_FIRST = new Set("的着吗呢吧啊呀哦嗯嘛啦哇");
const EDGE_LAST = new Set("的了着过地得吗呢吧啊呀哦嗯嘛啦哇");
const PRONOUN_FIRST = new Set("我你他她它这那们");
const STOP_PHRASES = new Set([
"现在", "今天", "明天", "昨天", "刚才", "开始", "继续", "马上", "立刻",
"然后", "虽然", "然而", "如果", "自己", "认为", "觉得", "应当", "其实",
"哪怕", "即使", "况且", "否则", "总共", "经常", "各种", "各自", "每天",
"每次", "每当", "早上", "晚上", "中午", "下午", "夜里", "今晚", "明早",
"走了", "来了", "去了", "到了", "好了", "行了", "算了", "罢了", "够了",
"好的", "的确", "就算", "都好", "也好", "也许", "只好", "太多", "太好",
"更加", "最好", "最后", "最多", "最少", "下次", "正在", "需要",
"这时候", "那时候", "什么时候", "怎么样", "什么样", "没什么", "不知道",
"有没有", "是不是", "会不会", "能不能", "要不要", "想不想",
]);

function isNoisePhrase(p) {
if (STOP_PHRASES.has(p)) return true;
let stopCount = 0;
let allSame = true;
for (let i = 0; i < p.length; i++) {
if (STOP_CHARS.has(p[i])) stopCount++;
if (p[i]!== p[0]) allSame = false;
}
if (allSame) return true;
if (p.length <= 2) return stopCount >= 2;
if (stopCount >= 2) return true;
if (PRONOUN_FIRST.has(p[0])) return true;
if (EDGE_FIRST.has(p[0])) return true;
if (EDGE_LAST.has(p[p.length - 1])) return true;
return false;
}

const HAN_RUN = /[㐀-䶿一-鿿豈-﫿]+/g;

// 设定词条名轻清洗（简化版 glossary cleanTermName）：去标签前缀/括号标注/
// 「设定」类后缀；不合格返回 null。
function cleanTermName(raw) {
let s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/^[「『《\]]+$/, "")
.replace(/[（(][^（）()]*[）)]\s*$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
const parts = s.split(/[:：]/);
const left = parts[0].trim(), right = parts.slice(1).join("：").trim();
s = TITLE_LABEL_RE.test(left) && right? right: left;
}
for (const suf of ["设定卡", "人物卡", "角色卡", "设定", "介绍"]) {
if (s.length - suf.length >= 2 && s.endsWith(suf)) {
s = s.slice(0, -suf.length).trim();
break;
}
}
if (s.length < 2 || s.length > 20) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null;
if (/^\d+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

// 提取设定词条：同名合并（别名并集、type 取先出现者），并算生效名字
// （主名永远生效；冲突别名不生效，口径同 glossary）。
// 返回 [{ name, type, aliases, names（生效名，内部用）}]
function extractSettingTerms(notes) {
const byName = new Map();
const terms = [];
for (const note of asArray(notes)) {
if (!isObj(note) || note.trashed) continue;
const type = asText(note.type).trim();
if (SETTING_TYPES.indexOf(type) < 0) continue;
const titleParts = asText(note.title).split(/[/／|]/);
const name = cleanTermName(titleParts[0]);
if (!name) continue;
const rawAliases = titleParts.slice(1);
const content = asText(note.content);
let m;
ALIAS_LINE_RE.lastIndex = 0;
while ((m = ALIAS_LINE_RE.exec(content))!== null) {
m[1].split(/[、，,/／|；;·\s]+/).forEach(function (piece) {
rawAliases.push(piece);
});
}
if (Array.isArray(note.aliases)) {
note.aliases.forEach(function (a) {
if (typeof a === "string") rawAliases.push(a);
});
}
let term = byName.get(name);
if (!term) {
term = { name: name, type: type, aliases: []};
byName.set(name, term);
terms.push(term);
}
for (const raw of rawAliases) {
const a = cleanTermName(raw);
if (a && a!== name && term.aliases.indexOf(a) < 0) term.aliases.push(a);
}
}
const mainNames = new Set(terms.map(function (t) { return t.name;}));
const claimed = new Set();
for (const term of terms) {
const names = [term.name];
for (const a of term.aliases) {
if (mainNames.has(a) || claimed.has(a)) continue;
claimed.add(a);
names.push(a);
}
term.names = names;
}
return terms;
}

// 在一段正文里数各设定词条：全部生效名字长词优先遮罩，别名计入主名。
// 返回与 terms 等长的计数数组。
function countTermsInText(text, terms) {
const counts = terms.map(function () { return 0;});
if (!text ||!terms.length) return counts;
const matches = []; // { start, end, termIndex}
terms.forEach(function (term, ti) {
for (const name of term.names) {
let from = 0;
for (;;) {
const at = text.indexOf(name, from);
if (at === -1) break;
matches.push({ start: at, end: at + name.length, termIndex: ti});
from = at + 1; // 步进 1 以便收集重叠候选，遮罩阶段再裁决
}
}
});
matches.sort(function (a, b) {
return (a.start - b.start) || ((b.end - b.start) - (a.end - a.start));
});
let occupiedUntil = -1;
for (const match of matches) {
if (match.start < occupiedUntil) continue;
occupiedUntil = match.end;
counts[match.termIndex]++;
}
return counts;
}

// 重叠计数（词组分布用）：词组为纯汉字，indexOf 计数与 n-gram 切分口径一致。
function countOverlapping(text, needle) {
let count = 0;
let from = 0;
for (;;) {
const at = text.indexOf(needle, from);
if (at === -1) break;
count++;
from = at + 1;
}
return count;
}

function wordCloud(chapters, notes, options) {
const opts = isObj(options)? options: {};
// 入参容忍：chapters 可为 novel 对象（notes 缺省取其.notes），
// notes 也可为 novel 对象（取其.notes）。
let chapterInput = chapters;
let noteInput = notes;
if (isObj(chapters) && Array.isArray(chapters.chapters)) {
if (noteInput == null && Array.isArray(chapters.notes)) noteInput = chapters.notes;
}
if (isObj(noteInput) && Array.isArray(noteInput.notes)) noteInput = noteInput.notes;
const book = normalizeNovel(
Array.isArray(chapterInput)? { chapters: chapterInput}: chapterInput
);
const live = book.live;

const limit = opts.limit === 0? 0
: Number.isFinite(opts.limit) && opts.limit > 0? Math.floor(opts.limit): 60;
if (limit === 0 ||!live.length) return [];
const minCount = Number.isFinite(opts.minCount) && opts.minCount >= 1
? Math.floor(opts.minCount): 3;
const keepSettingTerms = opts.keepSettingTerms!== false;

/* (b) 设定词条计数（先算，词组去重需要参照它） */
const terms = extractSettingTerms(noteInput);
const settingEntries = terms.map(function (term) {
return {
word: term.name,
count: 0,
isSettingTerm: true,
type: term.type,
aliases: term.aliases.slice(),
names: term.names,
distribution: [],
};
});
for (const ch of live) {
const counts = countTermsInText(ch.content, terms);
counts.forEach(function (count, i) {
if (!count) return;
settingEntries[i].count += count;
settingEntries[i].distribution.push({
chapterIndex: ch.chapterIndex,
chapterTitle: ch.title,
count: count,
});
});
}
const settingCandidates = settingEntries.filter(function (e) {
return keepSettingTerms? e.count >= 1: e.count >= minCount;
});

/* (a) 2~4 字高频词组 */
const totals = new Map(); // phrase -> count
for (const ch of live) {
const runs = ch.content.match(HAN_RUN) || [];
for (const run of runs) {
for (let n = 2; n <= 4; n++) {
for (let i = 0; i + n <= run.length; i++) {
const phrase = run.slice(i, i + n);
totals.set(phrase, (totals.get(phrase) || 0) + 1);
}
}
}
}
let phraseCandidates = [];
for (const pair of totals) {
if (pair[1] >= minCount &&!isNoisePhrase(pair[0])) {
phraseCandidates.push({ word: pair[0], count: pair[1]});
}
}
// 包含去重：长 -> 短；被已保留长词组包含且长词组 >= 短词组 90% 者淘汰。
const byWord = new Map(phraseCandidates.map(function (c) { return [c.word, c];}));
const removed = new Set();
const lengthsDesc = Array.from(new Set(phraseCandidates.map(function (c) {
return c.word.length;
}))).sort(function (a, b) { return b - a;});
for (const len of lengthsDesc) {
for (const c of phraseCandidates) {
if (c.word.length!== len || removed.has(c.word)) continue;
for (let subLen = 2; subLen < len; subLen++) {
for (let i = 0; i + subLen <= len; i++) {
const sub = c.word.slice(i, i + subLen);
const target = byWord.get(sub);
if (target &&!removed.has(sub) && c.count >= target.count * 0.9) {
removed.add(sub);
}
}
}
}
}
phraseCandidates = phraseCandidates.filter(function (c) {
return!removed.has(c.word);
});
// 与设定词条合并去重：同形（主名/生效别名）不单列；被设定词条包含的
// 碎片在设定词条次数 >= 其 90% 时去掉。
const settingNameSet = new Set();
for (const e of settingCandidates) {
for (const name of e.names) settingNameSet.add(name);
}
phraseCandidates = phraseCandidates.filter(function (c) {
if (settingNameSet.has(c.word)) return false;
for (const e of settingCandidates) {
if (e.count < c.count * 0.9) continue;
for (const name of e.names) {
if (name.length > c.word.length && name.indexOf(c.word)!== -1) return false;
}
}
return true;
});

/* 合并选名额 */
const sortEntries = function (a, b) {
return (b.count - a.count) ||
((b.isSettingTerm? 1: 0) - (a.isSettingTerm? 1: 0)) ||
(b.word.length - a.word.length) ||
cmpStr(a.word, b.word);
};
const phraseEntries = phraseCandidates.map(function (c) {
return {
word: c.word, count: c.count, isSettingTerm: false,
type: null, aliases: [], distribution: null, // 分布在入选后再算
};
});
let selected;
if (keepSettingTerms) {
// 设定词条优先占位，剩余名额给高频词组
const settingSorted = settingCandidates.slice().sort(sortEntries);
const phraseSorted = phraseEntries.slice().sort(sortEntries);
selected = settingSorted.slice(0, limit)
.concat(phraseSorted.slice(0, Math.max(0, limit - settingSorted.length)));
} else {
selected = settingCandidates.concat(phraseEntries).sort(sortEntries).slice(0, limit);
}
selected.sort(sortEntries);

// 入选词组补分布（只对最终名单逐章计数，避免给全部候选存分布）
for (const entry of selected) {
if (entry.distribution) continue;
entry.distribution = [];
for (const ch of live) {
const count = countOverlapping(ch.content, entry.word);
if (count) {
entry.distribution.push({
chapterIndex: ch.chapterIndex,
chapterTitle: ch.title,
count: count,
});
}
}
}

const maxCount = selected.length? selected[0].count: 0;
return selected.map(function (e) {
return {
word: e.word,
count: e.count,
chapterCount: e.distribution.length,
isSettingTerm: e.isSettingTerm,
type: e.type,
aliases: e.aliases.slice(),
weight: maxCount? round4(e.count / maxCount): 0,
distribution: e.distribution,
};
});
}

/* ================================================================
* 4. selectChaptersExport：选章导出拼装
*
* options:
* preset: 'first3'（前 3 章）| 'last10'（最后 10 章）|
* 'done-only'（全部已完成章）；给了合法 preset 时以它为准，
* 忽略 fromIndex/toIndex。
* fromIndex / toIndex: 未删章序列下标（含两端）；颠倒自动交换，
* 越界钳制到序列范围，缺一端时分别默认首/末章；
* preset 与区间都未给时导出全部未删章。
* format: 'txt'（默认）| 'md'（'markdown' 同义）；非法值按 txt。
* includeIntro: true 时带作品简介（简介为空则不带）。
* date / exportDate / now: 导出日期可注入——字符串原样用（空白折叠），
* Date / 时间戳格式化为 YYYY-MM-DD（本地时区）；缺省为今天。
*
* 文件头：书名 / （作者）/ 节选范围：第X-Y章（共导出 M 章 / 全书共 N 章，
* X/Y 为未删序列中的 1 起序号；done-only 写「已完成章节」）/ 导出日期。
* 分卷标题：按书序逐章输出，卷归属相对上一导出章发生变化时带卷名行
* （txt 为纯卷名行，md 为 ## 卷名；章标题 txt 纯行、md 为 ###）；
* 首章在某卷内则先出该卷名行，未分卷不带行，但从某卷转入未分卷时
* 带「未分卷」行以免章节看似仍属上一卷（口径同 volume 导出：
* 孤儿引用按未分卷；不带卷简介，节选只带卷名行）。
* 空正文章只留标题行，并计入 emptyChapters。
*
* 返回 { text, fileName, format, chapterCount, wordCount, totalChapters,
* emptyChapters: [章名], preset|null,
* range: { fromIndex, toIndex}|null（未删序列下标，done-only/空选为 null）,
* exportDate}
* text 各块空行分隔、文末单个换行；无可导出章时仍输出文件头 + 提示行。
* ================================================================ */

function sanitizeFileName(title) {
const cleaned = asText(title)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
.replace(/\s+/g, " ")
.trim()
.replace(/[.\s]+$/, "");
return cleaned || "未命名作品";
}

function formatDateValue(value) {
if (typeof value === "string" && value.trim()) {
return value.replace(/\s+/g, " ").trim();
}
let date = null;
if (value instanceof Date) date = value;
else if (Number.isFinite(value)) date = new Date(value);
if (!date || isNaN(date.getTime())) date = new Date();
const pad = function (n) { return (n < 10? "0": "") + n;};
return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

function selectChaptersExport(novel, options) {
const opts = isObj(options)? options: {};
const book = normalizeNovel(novel, opts);
const live = book.live;
const totalChapters = live.length;
const format = opts.format === "md" || opts.format === "markdown"? "md": "txt";
const exportDate = formatDateValue(
opts.date!= null? opts.date
: opts.exportDate!= null? opts.exportDate: opts.now
);
const bookTitle = book.title || "未命名作品";

/* 选章 */
const preset = ["first3", "last10", "done-only"].indexOf(opts.preset) >= 0
? opts.preset: null;
let selected = []; // [{ ch, liveIndex}]
let range = null;
let rangeLabel;
if (preset === "done-only") {
live.forEach(function (ch, i) {
if (ch.status === "done") selected.push({ ch: ch, liveIndex: i});
});
rangeLabel = "已完成章节";
} else {
let from, to;
if (preset === "first3") { from = 0; to = Math.min(2, totalChapters - 1);}
else if (preset === "last10") {
from = Math.max(0, totalChapters - 10); to = totalChapters - 1;
} else {
from = Number.isFinite(opts.fromIndex)? Math.floor(opts.fromIndex): 0;
to = Number.isFinite(opts.toIndex)? Math.floor(opts.toIndex): totalChapters - 1;
if (from > to) { const t = from; from = to; to = t;}
if (totalChapters) {
from = Math.min(Math.max(from, 0), totalChapters - 1);
to = Math.min(Math.max(to, 0), totalChapters - 1);
}
}
if (totalChapters && to >= from) {
range = { fromIndex: from, toIndex: to};
for (let i = from; i <= to; i++) selected.push({ ch: live[i], liveIndex: i});
rangeLabel = from === to
? "第" + (from + 1) + "章"
: "第" + (from + 1) + "-" + (to + 1) + "章";
} else {
rangeLabel = "无可导出章节";
}
}

/* 拼装 */
const blocks = [];
blocks.push(format === "md"? "# " + bookTitle: bookTitle);
if (book.author) blocks.push("作者：" + book.author);
blocks.push("节选范围：" + rangeLabel + "（共导出 " + selected.length +
" 章 / 全书共 " + totalChapters + " 章）");
blocks.push("导出日期：" + exportDate);
if (opts.includeIntro === true && book.intro) blocks.push(book.intro);

const emptyChapters = [];
let wordCount = 0;
let prevVolumeKey = null; // 上一导出章的卷键；null=未分卷，undefined=尚无上一章
let first = true;
for (const item of selected) {
const ch = item.ch;
const volumeKey = ch.volumeId === null? null: idKey(ch.volumeId);
if (first? volumeKey!== null: volumeKey!== prevVolumeKey) {
blocks.push((format === "md"? "## ": "") +
(ch.volumeTitle || "未分卷"));
}
first = false;
prevVolumeKey = volumeKey;
blocks.push((format === "md"? "### ": "") + ch.title);
const body = ch.content.replace(/^\s+/, "").replace(/\s+$/, "");
wordCount += ch.words;
if (body) blocks.push(body);
else emptyChapters.push(ch.title);
}
if (!selected.length) blocks.push("（暂无可导出章节）");

const suffix = preset === "done-only"? "已完成章节"
: range? rangeLabel: "节选";
return {
text: blocks.join("\n\n") + "\n",
fileName: sanitizeFileName(bookTitle) + "-" + suffix +
(format === "md"? ".md": ".txt"),
format: format,
chapterCount: selected.length,
wordCount: wordCount,
totalChapters: totalChapters,
emptyChapters: emptyChapters,
preset: preset,
range: range,
exportDate: exportDate,
};
}

return {
chapterBoard: chapterBoard,
boardText: boardText,
wordCloud: wordCloud,
selectChaptersExport: selectChaptersExport,
};
});
