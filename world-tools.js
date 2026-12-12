"use strict";
/*
* 墨间 · 世界观 / 设定构建工具纯函数模块（world-tools，零依赖）
* 浏览器中挂到 window.MojianWorldTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 不依赖 DOM、localStorage 或任何第三方库，也不使用 Math.random；所有函数只读入参。
*
* 设定卡类型：'人物' | '世界观' | '大纲' | '灵感' | '伏笔'
* novel = { title, chapters: [{ id, title, content}],
* notes: [{ id, type, title, content}]}
*
* API：
* SETTING_TEMPLATES 设定卡模板库（10 个），每项
* { id, name, type, fields: [{ key, label, placeholder}], render(values) -> content 文本}
* render(values)：逐字段输出「标签：值」，未填字段输出「标签：（待填写）」，
* 保留骨架方便存卡后继续补；values 缺失/非对象时按空对象处理。
* renderTemplate(id, values) -> { type, title, content} | null（未知 id 返回 null）
* title 取 values.name || values.title || 模板名，可直接存为设定卡。
* powerSystemLadder(levelsText) -> [{ name, order, note}]（order 从 1 起）
* 解析力量等级文本：支持顿号/逗号/分号/换行/箭头（→、->、=>、>）分隔，
* 支持「练气：引气入体」「筑基（寿元二百）」「1. 金丹 - 结丹」等带说明行，
* 支持「一阶：练气」式编号前缀；同名去重保留首次出现。也接受字符串数组入参。
* checkPowerConsistency(novel, ladder)
* -> { ladder, mentions, issues, warnings, disclaimer}
* ladder 可传 powerSystemLadder 的结果、等级文本，或省略（尝试从标题含
* 力量/境界/等级/修炼的 世界观 卡中解析）。
* mentions: [{ level, order, chapterIndex, chapterTitle, character, position, evidence}]
* issues: [{ kind: 'level-skip'|'level-regression'|'card-mismatch',
* character, fromLevel, toLevel, fromOrder, toOrder,
* chapterIndex, chapterTitle, message, evidence, needsManualReview: true}]
* 启发式：把正文等级词按出现顺序与就近出现的人物名（人物卡标题）关联，
* 同一人物相邻两次提及跳升 >1 级提示疑似越级、下降提示疑似倒退，
* 并与人物卡上声明的境界比对。等级词可能指他人/泛称/回忆，故全部标注需人工确认。
* characterSheetCheck(noteContent) -> { score, missing, present, total, details}
* 入参可为人物卡正文字符串，或 { title, content} 卡对象。
* 按 姓名/年龄/身份/外貌/性格/目标/弱点/关系/口头禅/能力/背景/秘密 12 项检查
* 是否提及（同义词与「18岁」等写法均算；「性格：」后为空/待填写不算）。
* score 为 0–100 整数；missing/present 为字段中文标签数组。
* geographyGraph(notes) -> { nodes, edges}（纯数据，可直接喂给绘图层）
* 入参可为 notes 数组或 novel 对象。只取 世界观 卡（无 type 的卡也收），
* 卡标题视为地名，内容提及其他地名则连一条有向边（排除自环，同名卡合并）。
* nodes: [{ id, name, title, noteId, mentionCount}]（mentionCount 为被其他卡提及次数）
* edges: [{ source, target, from, to, count, weight}]（from/to 与 source/target 同值，weight=count）
* inspirationCards(seed) -> [{ category, text}]
* 灵感抽卡：钩子/冲突/反转/秘密/金手指/开局困境 六类，每类卡池 >= 20 条，
* 默认每类抽 1 张共 6 张；seed（数字或字符串）可复现，同 seed 同结果，
* 省略 seed 用固定默认种子。也可传 { seed, count, category}：
* count 指定张数（按类别轮转抽取、同类不重复直至抽完卡池，钳制 0–120），
* category 指定单类（中文名或英文 key：hook/conflict/twist/secret/cheat/opening）。
* INSPIRATION_POOLS / INSPIRATION_CATEGORIES / CHARACTER_SHEET_FIELDS / NOTE_TYPES 常量
* createRng(seed) -> () => [0,1) mulberry32 PRNG，供调用方复用同一可复现随机源。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianWorldTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ---------------- 通用小工具 ---------------- */

function asText(v) { return v == null? "": String(v);}
function optsOf(v) { return v && typeof v === "object" &&!Array.isArray(v)? v: {};}
function chaptersOf(novel) { return novel && Array.isArray(novel.chapters)? novel.chapters: [];}
function notesOf(novel) {
if (Array.isArray(novel)) return novel;
return novel && Array.isArray(novel.notes)? novel.notes: [];
}
function countOccurrences(haystack, needle) {
if (!needle) return 0;
let n = 0, i = 0;
while ((i = haystack.indexOf(needle, i))!== -1) { n++; i += needle.length;}
return n;
}
function deepFreeze(v) {
if (v && typeof v === "object") {
Object.keys(v).forEach(function (k) { deepFreeze(v[k]);});
Object.freeze(v);
}
return v;
}

/* ---------------- PRNG：mulberry32 + 种子哈希（与 name-tools 同约定） ---------------- */

function hashSeed(seed) {
if (seed == null) return 1;
if (typeof seed === "number" && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
const s = String(seed);
let h = 0x811c9dc5;
for (let i = 0; i < s.length; i++) {
h ^= s.charCodeAt(i);
h = Math.imul(h, 0x01000193);
}
return h >>> 0;
}

function createRng(seed) {
let a = hashSeed(seed);
return function rng() {
a = (a + 0x6d2b79f5) | 0;
let t = a;
t = Math.imul(t ^ (t >>> 15), 1 | t);
t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
}

const NOTE_TYPES = ["人物", "世界观", "大纲", "灵感", "伏笔"];

/* ================= 1. 设定卡模板库 ================= */

// 统一渲染：逐字段「标签：值」，未填保留「（待填写）」骨架。
function makeRender(fields) {
return function render(values) {
const v = optsOf(values);
return fields.map(function (f) {
const raw = v[f.key];
const text = asText(raw).trim();
return f.label + "：" + (text || "（待填写）");
}).join("\n");
};
}

function defineTemplate(id, name, type, fieldDefs) {
const fields = fieldDefs.map(function (d) {
return { key: d[0], label: d[1], placeholder: d[2]};
});
return { id: id, name: name, type: type, fields: fields, render: makeRender(fields)};
}

const SETTING_TEMPLATES = [
defineTemplate("character-bio", "人物小传", "人物", [
["name", "姓名", "如：林晚"],
["age", "年龄", "如：十七岁（开篇时）"],
["identity", "身份", "如：青云宗外门弟子、亡国公主"],
["appearance", "外貌", "身高体型、标志性特征、常穿衣着"],
["personality", "性格", "核心性格 + 一个与之矛盾的侧面"],
["goal", "目标", "他最想要什么？为什么非要不可？"],
["weakness", "弱点", "软肋、恐惧、会因此犯的错"],
["relationships", "关系", "与主角/亲友/仇敌的关系及态度"],
["catchphrase", "口头禅", "常挂在嘴边的一句话或小动作"],
["background", "背景经历", "塑造他的关键往事（只写影响现在的部分）"],
]),
defineTemplate("faction", "势力宗门", "世界观", [
["name", "势力名称", "如：青云宗、听雨楼"],
["nature", "性质定位", "正道宗门 / 杀手组织 / 商会 / 朝廷机构…"],
["headquarters", "总部驻地", "所在城池或山门位置"],
["leader", "首领与核心层", "掌门、长老、幕后真正的话事人"],
["strength", "实力规模", "人数、高手层级、镇派底蕴"],
["rules", "规矩与禁忌", "门规、入会代价、绝不能做的事"],
["interests", "核心利益", "靠什么立足？在争什么资源？"],
["relations", "敌友关系", "盟友、世仇、表面合作暗中提防的对象"],
["secret", "隐藏秘密", "不为外人知的真相（可作伏笔）"],
]),
defineTemplate("power-system", "力量体系", "世界观", [
["name", "体系名称", "如：修仙境界、异能等级、武道九品"],
["source", "力量来源", "灵气 / 血脉 / 科技 / 信仰…从哪来"],
["levels", "等级划分", "由低到高列全，如：练气、筑基、金丹、元婴"],
["breakthrough", "突破条件", "每级晋升需要什么？卡住的人多吗？"],
["lifespan", "寿元与代价", "各境界寿元、修炼的副作用或天劫"],
["combat", "战力表现", "各级能做到什么（御剑、移山、断江…）"],
["rarity", "人数分布", "各层级大致人数，顶尖者有几人"],
["exceptions", "例外与禁忌", "越级战斗的条件、被封禁的修炼方式"],
]),
defineTemplate("geography", "地理城池", "世界观", [
["name", "地名", "如：临渊城、落霞山脉"],
["location", "地理位置", "在大陆何处，与周边地点的方位距离"],
["terrain", "地形气候", "山川河流、四季特点、特殊天象"],
["population", "人口与构成", "常住人口、种族/势力构成"],
["ruler", "统治者", "谁在管这里？实际话事人是谁？"],
["specialty", "特产与资源", "出产什么、为什么各方都想要"],
["landmarks", "标志性地点", "城中/境内最重要的三处场所"],
["danger", "危险与禁忌", "禁地、传闻、夜里不能去的地方"],
["storyRole", "剧情作用", "主角为何来此？在这里要发生什么？"],
]),
defineTemplate("race", "种族", "世界观", [
["name", "种族名称", "如：鲛人、矮人、星灵族"],
["appearance", "外貌特征", "与人类最明显的区别"],
["lifespan", "寿命与繁衍", "平均寿命、成年年龄、生育特点"],
["abilities", "天赋能力", "天生擅长什么？有什么短板？"],
["culture", "文化习俗", "信仰、节日、婚丧、忌讳"],
["homeland", "聚居地", "主要生活在哪里，与人类的关系"],
["history", "种族历史", "起源传说、与他族的恩怨"],
["status", "当前处境", "强盛 / 衰落 / 被奴役 / 隐世…"],
]),
defineTemplate("item", "物品法宝", "世界观", [
["name", "物品名称", "如：斩龙剑、回魂丹、传国玉玺"],
["grade", "品阶", "如：灵器上品、地阶、传说级"],
["origin", "来历", "谁炼制/发现的？经历过哪些主人？"],
["appearance", "外观", "材质、形状、认主时的异象"],
["effect", "功效", "能做什么？上限在哪里？"],
["cost", "使用代价", "消耗、反噬、认主条件"],
["weakness", "弱点克制", "怕什么？如何被毁或被夺？"],
["owner", "当前持有者", "现在在谁手里，旁人是否知晓"],
]),
defineTemplate("skill", "功法技能", "世界观", [
["name", "功法名称", "如：太虚剑诀、燃血秘术"],
["grade", "品阶", "如：玄阶上品、天阶残篇"],
["source", "出处传承", "何门何派、是否已失传"],
["requirements", "修炼门槛", "资质、体质、境界、特殊材料"],
["stages", "修炼阶段", "共几层，每层练成什么样"],
["effect", "效果表现", "威力、范围、标志性招式"],
["cost", "代价与风险", "走火入魔、寿元损耗、副作用"],
["counters", "克制关系", "被什么克制？又克制什么？"],
]),
defineTemplate("history-event", "历史大事件", "世界观", [
["title", "事件名称", "如：百年前的人妖大战、王朝更迭"],
["time", "发生时间", "距今多少年？在哪个纪年？"],
["cause", "起因", "表面导火索与真正原因"],
["process", "经过", "关键转折点（3–5 个节点即可）"],
["figures", "关键人物", "谁主导、谁牺牲、谁获利"],
["result", "结果与影响", "格局如何改变，遗留什么问题"],
["truth", "隐藏真相", "史书没写的部分（可作伏笔回收）"],
["legacy", "遗留痕迹", "遗迹、传说、仍在世的见证者"],
]),
defineTemplate("foreshadow", "伏笔登记", "伏笔", [
["title", "伏笔名称", "一句话概括，如：玉佩上的裂纹"],
["plantedAt", "埋设位置", "第几章、借谁之口/何物埋下"],
["surface", "表面含义", "读者当下会以为它是什么"],
["truth", "真实含义", "回收时揭晓的真相"],
["payoffAt", "计划回收", "预计第几章/哪个剧情节点回收"],
["clues", "中间线索", "回收前再给几次暗示，分别放在哪"],
["status", "当前状态", "未回收 / 已回收 / 已放弃"],
]),
defineTemplate("chapter-outline", "章节细纲", "大纲", [
["title", "章节标题", "如：第十二章 夜探藏经阁"],
["goal", "本章目标", "这一章要推进什么（剧情/人物/信息）"],
["opening", "开场钩子", "前 300 字用什么抓住读者"],
["scenes", "场景清单", "按顺序列场景：地点 + 在场人物 + 发生什么"],
["conflict", "核心冲突", "本章最大的阻力或对峙"],
["turn", "转折与爆点", "意料之外、情理之中的那一下"],
["ending", "章末钩子", "结尾留什么悬念让读者点下一章"],
["foreshadow", "伏笔进出", "本章埋什么、回收什么"],
]),
];

const TEMPLATE_BY_ID = {};
SETTING_TEMPLATES.forEach(function (t) { TEMPLATE_BY_ID[t.id] = t;});

function renderTemplate(id, values) {
const tpl = TEMPLATE_BY_ID[asText(id).trim()];
if (!tpl) return null;
const v = optsOf(values);
const title = asText(v.name).trim() || asText(v.title).trim() || tpl.name;
return { type: tpl.type, title: title, content: tpl.render(v)};
}

/* ================= 2. 力量体系解析与一致性检查 ================= */

const LADDER_HEADERS = new Set([
"力量体系", "等级划分", "境界划分", "修为等级", "等级", "境界", "体系", "划分",
]);

// 清洗单个等级名：去引号/书名号/首尾标点与「境界」类后缀词（保留「期/境」本身）。
function cleanLevelName(raw) {
let s = asText(raw).trim();
s = s.replace(/^[「『《\]"'”]+$/, "").trim();
s = s.replace(/^[·•\-—*\s]+/, "").replace(/[。；;，,、\s]+$/, "").trim();
return s;
}

// 解析一个片段 -> { name, note} | null
function parseLevelSegment(seg) {
let s = asText(seg).trim();
if (!s) return null;
// 去列表符号与编号前缀：「- 练气」「1. 练气」「（2）筑基」
s = s.replace(/^[·•\-—*]+\s*/, "");
s = s.replace(/^(?:\d{1,3}|[一二三四五六七八九十百]{1,4})\s*[.．、)）:：]\s*/, "");
s = s.replace(/^[（(]\s*(?:\d{1,3}|[一二三四五六七八九十百]{1,4})\s*[)）]\s*/, "");
// 「一阶：练气」「第3层 筑基」式编号前缀（冒号/空格后才是等级名）
const rankPrefix = s.match(/^第?\s*(?:\d{1,3}|[一二三四五六七八九十百]{1,4})\s*[阶层级段品重]\s*[:：、.．\s]\s*(.+)$/);
if (rankPrefix) s = rankPrefix[1].trim();
if (!s) return null;

let name = s, note = "";
let m;
if ((m = s.match(/^([^：:]{1,20})[：:]\s*(.+)$/))) {
name = m[1]; note = m[2];
} else if ((m = s.match(/^(.+?)\s*[（(]([^）)]+)[）)]\s*$/))) {
name = m[1]; note = m[2];
} else if ((m = s.match(/^(.+?)\s+[-—–]\s*(.+)$/)) || (m = s.match(/^(.+?)\s*[-—–]\s+(.+)$/))) {
name = m[1]; note = m[2];
} else if ((m = s.match(/^(\S+)\s{2,}(.+)$/))) {
name = m[1]; note = m[2];
}
name = cleanLevelName(name);
note = asText(note).trim().replace(/[。；;]+$/, "").trim();
if (!name || LADDER_HEADERS.has(name)) return null;
// 名字过长多半是整句说明而非等级名，跳过以免污染阶梯。
if (name.length > 12) return null;
return { name: name, note: note};
}

// 按顿号/逗号/分号切分，但括号内的分隔符属于说明，不切（如「筑基（寿元二百，可御剑）」）。
function splitOutsideParens(raw) {
const parts = [];
let depth = 0, cur = "";
for (let i = 0; i < raw.length; i++) {
const ch = raw[i];
if (ch === "（" || ch === "(") depth++;
else if (ch === "）" || ch === ")") depth = Math.max(0, depth - 1);
if (depth === 0 && "、，,；;".indexOf(ch) !== -1) { parts.push(cur); cur = ""; }
else cur += ch;
}
parts.push(cur);
return parts;
}

function powerSystemLadder(levelsText) {
let lines;
if (Array.isArray(levelsText)) {
lines = levelsText.map(function (x) {
return x && typeof x === "object"? asText(x.name) + (x.note? "：" + asText(x.note): ""): asText(x);
});
} else {
lines = asText(levelsText).split(/\r\n|\r|\n/);
}
const out = [];
const seen = new Set();
lines.forEach(function (line) {
// 「等级划分：练气、筑基」式表头前缀先剥掉，余下才是等级列表。
const raw = asText(line).trim()
.replace(/^(?:力量体系|等级划分|境界划分|修为等级|等级|境界|划分)\s*[：:]\s*/, "");
if (!raw) return;
// 箭头一律视为分隔；顿号/逗号/分号仅在该行不含「名称：说明」结构时分隔，
// 避免把说明里的逗号误切成新等级。
let segments;
// 括号内的分隔符不算数，先用去括号内容探一探有没有真正的分隔符。
const probe = raw.replace(/[（(][^）)]*[）)]/g, "");
if (/→|->|=>|＞|>/.test(probe)) {
segments = raw.split(/\s*(?:→|->|=>|＞|>)\s*/);
} else if (/[、，,；;]/.test(probe) &&!/^[^：:、，,；;]{1,20}[：:]/.test(probe)) {
segments = splitOutsideParens(raw);
} else if (/[、，,；;]/.test(probe) && /[、]/.test(probe.split(/[：:]/)[0])) {
segments = splitOutsideParens(raw);
} else {
segments = [raw];
}
segments.forEach(function (seg) {
const parsed = parseLevelSegment(seg);
if (!parsed || seen.has(parsed.name)) return;
seen.add(parsed.name);
out.push({ name: parsed.name, order: out.length + 1, note: parsed.note});
});
});
return out;
}

// 人物卡标题 -> 人名（轻量清洗：取冒号后/括号前，去常见后缀）。
function characterNameOf(title) {
let s = asText(title).trim();
if (!s) return "";
const colon = s.match(/^[^：:]{1,8}[：:]\s*(.+)$/);
if (colon) s = colon[1].trim();
s = s.replace(/[（(].*$/, "").trim();
s = s.replace(/(人物设定卡|设定卡|人物卡|角色卡|人物小传|小传|档案|设定|介绍)$/, "").trim();
s = s.replace(/的$/, "").trim();
if (!s || s.length > 8) return "";
if (["未命名", "待定", "无名", "人物", "角色", "主角", "女主", "男主"].indexOf(s)!== -1) return "";
return s;
}

// 等级名的匹配别名：原名 + 去「期/境」后缀形（如 练气期 -> 练气）。
function levelAliases(name) {
const list = [name];
const stripped = name.replace(/(期|境)$/, "");
if (stripped && stripped!== name && stripped.length >= 2) list.push(stripped);
return list;
}

// 在文本中找出全部等级词出现位置（长别名优先，避免重叠重复计数）。
function findLevelMentions(text, ladder) {
const hits = [];
ladder.forEach(function (lv) {
levelAliases(lv.name).forEach(function (alias) {
let i = 0;
while ((i = text.indexOf(alias, i))!== -1) {
hits.push({ level: lv.name, order: lv.order, position: i, length: alias.length});
i += alias.length;
}
});
});
hits.sort(function (a, b) { return a.position - b.position || b.length - a.length;});
const out = [];
let coveredUntil = -1;
hits.forEach(function (h) {
if (h.position < coveredUntil) return;
out.push(h);
coveredUntil = h.position + h.length;
});
return out;
}

function evidenceAround(text, position, length) {
const start = Math.max(0, position - 18);
const end = Math.min(text.length, position + (length || 0) + 18);
return (start > 0? "……": "") +
text.slice(start, end).replace(/\s+/g, " ").trim() +
(end < text.length? "……": "");
}

function checkPowerConsistency(novel, ladderInput) {
const warnings = [];
let ladder;
if (Array.isArray(ladderInput) && ladderInput.length &&
ladderInput.every(function (x) { return x && typeof x === "object" && x.name;})) {
ladder = ladderInput.map(function (x, i) {
return { name: asText(x.name).trim(), order: i + 1, note: asText(x.note)};
}).filter(function (x) { return x.name;});
} else if (ladderInput!= null && ladderInput!== "") {
ladder = powerSystemLadder(ladderInput);
} else {
// 未传阶梯：尝试从力量体系类世界观卡的「等级划分」行或全文解析。
ladder = [];
const cards = notesOf(novel).filter(function (n) {
return n && asText(n.type).trim() === "世界观" &&
/力量|境界|等级|修炼|修为/.test(asText(n.title));
});
for (let i = 0; i < cards.length && ladder.length < 2; i++) {
const content = asText(cards[i].content);
const line = content.split(/\r\n|\r|\n/).filter(function (l) {
return /等级|境界|划分/.test(l) && /[、，,→]/.test(l);
})[0];
ladder = powerSystemLadder(line? line.replace(/^[^：:]*[：:]/, ""): content);
}
if (ladder.length) warnings.push("未传入等级阶梯，已从世界观卡自动解析，请确认顺序无误。");
}
if (ladder.length < 2) {
warnings.push("等级阶梯不足两级，无法检查越级/倒退；请先用 powerSystemLadder 解析等级文本。");
return {
ladder: ladder, mentions: [], issues: [], warnings: warnings,
disclaimer: "启发式检查，结果需人工确认。",
};
}

// 人物卡：人名 + 卡上声明的境界（优先取「境界/修为/等级」标签后的第一个等级词）。
const characters = [];
notesOf(novel).forEach(function (n) {
if (!n || asText(n.type).trim()!== "人物") return;
const name = characterNameOf(n.title);
if (!name || characters.some(function (c) { return c.name === name;})) return;
const content = asText(n.content);
let declared = null;
const labelMatch = content.match(/(?:境界|修为|等级|实力)\s*[：:]\s*([^\n]{0,30})/);
const scope = labelMatch? labelMatch[1]: content;
const hits = findLevelMentions(scope, ladder);
if (hits.length) declared = hits[0];
characters.push({ name: name, declared: declared});
});

// 扫描正文：等级词按出现顺序记录，并就近关联人物（提及前 40 字内最近的人名）。
const mentions = [];
chaptersOf(novel).forEach(function (ch, chapterIndex) {
const content = asText(ch && ch.content);
const chapterTitle = asText(ch && ch.title).trim() || ("第" + (chapterIndex + 1) + "章");
findLevelMentions(content, ladder).forEach(function (hit) {
let character = null, bestPos = -1;
characters.forEach(function (c) {
const windowStart = Math.max(0, hit.position - 40);
const idx = content.lastIndexOf(c.name, hit.position);
if (idx >= windowStart && idx > bestPos) { bestPos = idx; character = c.name;}
});
mentions.push({
level: hit.level, order: hit.order,
chapterIndex: chapterIndex, chapterTitle: chapterTitle,
character: character, position: hit.position,
evidence: evidenceAround(content, hit.position, hit.length),
});
});
});

const issues = [];
const issueKeys = new Set();
function addIssue(kind, character, from, to, mention, message) {
const key = [kind, character, from.level, to.level, mention.chapterIndex].join("|");
if (issueKeys.has(key)) return;
issueKeys.add(key);
issues.push({
kind: kind, character: character,
fromLevel: from.level, toLevel: to.level,
fromOrder: from.order, toOrder: to.order,
chapterIndex: mention.chapterIndex, chapterTitle: mention.chapterTitle,
message: message, evidence: mention.evidence, needsManualReview: true,
});
}

characters.forEach(function (c) {
const mine = mentions.filter(function (m) { return m.character === c.name;});
// 与人物卡声明境界比对：正文首次提及就跳升 >1 级或低于卡上境界。
if (c.declared && mine.length) {
const first = mine[0];
const from = { level: c.declared.level, order: c.declared.order};
if (first.order - from.order > 1) {
addIssue("card-mismatch", c.name, from, first, first,
c.name + "人物卡境界为「" + from.level + "」，正文首次提及已是「" + first.level +
"」，疑似越级（或人物卡未更新），需人工确认。");
} else if (first.order < from.order) {
addIssue("card-mismatch", c.name, from, first, first,
c.name + "人物卡境界为「" + from.level + "」，正文首次提及却是「" + first.level +
"」，疑似倒退（或为回忆/压制修为），需人工确认。");
}
}
// 同一人物相邻提及的顺序变化。
for (let i = 1; i < mine.length; i++) {
const prev = mine[i - 1], cur = mine[i];
if (cur.order - prev.order > 1) {
addIssue("level-skip", c.name, prev, cur, cur,
c.name + "由「" + prev.level + "」直接到「" + cur.level + "」，跨了 " +
(cur.order - prev.order) + " 级，疑似越级（或中间突破未写/等级词指他人），需人工确认。");
} else if (cur.order < prev.order) {
addIssue("level-regression", c.name, prev, cur, cur,
c.name + "由「" + prev.level + "」降到「" + cur.level +
"」，疑似境界倒退（或为受伤跌境/回忆/等级词指他人），需人工确认。");
}
}
});

if (!characters.length) {
warnings.push("未找到可识别的人物卡，正文等级词无法关联到人物，仅返回提及清单。");
}
return {
ladder: ladder, mentions: mentions, issues: issues, warnings: warnings,
disclaimer: "启发式检查：等级词可能指他人、泛称或回忆，全部提示均需人工确认。",
};
}

/* ================= 3. 人物卡完整度检查 ================= */

const CHARACTER_SHEET_FIELDS = [
{ key: "name", label: "姓名", patterns: [/姓名/, /名字/, /名叫/, /称呼/, /别名/, /绰号/]},
{ key: "age", label: "年龄", patterns: [/年龄/, /芳龄/, /年方/, /\d{1,3}\s*岁/, /[一二三四五六七八九十百]{1,4}岁/]},
{ key: "identity", label: "身份", patterns: [/身份/, /职业/, /职位/, /门派/, /宗门/, /出身/, /地位/, /头衔/]},
{ key: "appearance", label: "外貌", patterns: [/外貌/, /长相/, /容貌/, /身高/, /体型/, /发型/, /衣着/, /相貌/, /眉眼/, /标志性特征/]},
{ key: "personality", label: "性格", patterns: [/性格/, /性情/, /脾气/, /为人/, /个性/, /秉性/]},
{ key: "goal", label: "目标", patterns: [/目标/, /梦想/, /愿望/, /动机/, /追求/, /想要/, /野心/, /执念/]},
{ key: "weakness", label: "弱点", patterns: [/弱点/, /缺陷/, /缺点/, /短板/, /软肋/, /恐惧/, /害怕/, /心魔/]},
{ key: "relationships", label: "关系", patterns: [/关系/, /家人/, /朋友/, /师父/, /师傅/, /徒弟/, /恋人/, /爱人/, /仇敌/, /仇人/, /青梅竹马/, /兄弟/, /姐妹/, /父母/]},
{ key: "catchphrase", label: "口头禅", patterns: [/口头禅/, /口癖/, /常说/, /爱说/, /标志性台词/]},
{ key: "ability", label: "能力", patterns: [/能力/, /技能/, /功法/, /修为/, /境界/, /武功/, /异能/, /擅长/, /绝技/]},
{ key: "background", label: "背景", patterns: [/背景/, /经历/, /身世/, /来历/, /往事/, /过去/, /成长经历/]},
{ key: "secret", label: "秘密", patterns: [/秘密/, /隐藏/, /不为人知/, /真实身份/, /隐瞒/]},
];

function characterSheetCheck(noteContent) {
let text;
if (noteContent && typeof noteContent === "object") {
// 卡对象：标题可提供姓名信息，与正文一并检查。
text = asText(noteContent.title) + "\n" + asText(noteContent.content);
} else {
text = asText(noteContent);
}
// 剔除「标签：（待填写）/暂无/无」式空行，空骨架不算已填写。
const filled = text.split(/\r\n|\r|\n/).filter(function (line) {
const m = line.match(/^[^：:]{1,12}[：:]\s*(.*)$/);
if (!m) return true;
const value = m[1].trim();
return value!== "" &&!/^（?待填写）?$/.test(value) &&
value!== "暂无" && value!== "无" && value!== "待定" && value!== "未知";
}).join("\n");

const details = CHARACTER_SHEET_FIELDS.map(function (f) {
const present = f.patterns.some(function (re) { return re.test(filled);});
return { key: f.key, label: f.label, present: present};
});
const present = details.filter(function (d) { return d.present;}).map(function (d) { return d.label;});
const missing = details.filter(function (d) { return!d.present;}).map(function (d) { return d.label;});
return {
score: Math.round((present.length / details.length) * 100),
missing: missing, present: present,
total: details.length, details: details,
};
}

/* ================= 4. 地理关系图 ================= */

function placeNameOf(title) {
let s = asText(title).trim();
const colon = s.match(/^[^：:]{1,8}[：:]\s*(.+)$/);
if (colon) s = colon[1].trim();
s = s.replace(/[（(].*$/, "").trim();
s = s.replace(/(地理设定|设定卡|设定|地图|介绍|概况)$/, "").trim();
return s;
}

function geographyGraph(notes) {
const cards = notesOf(notes).filter(function (n) {
if (!n) return false;
const type = asText(n.type).trim();
return type === "" || type === "世界观";
});
// 同名卡合并：保留首次出现的 noteId，内容拼接计数。
const byName = new Map();
cards.forEach(function (n) {
const name = placeNameOf(n.title);
if (!name) return;
if (!byName.has(name)) {
byName.set(name, { id: name, name: name, title: asText(n.title).trim(), noteId: n.id!= null? n.id: null, contents: []});
}
byName.get(name).contents.push(asText(n.content));
});
const places = Array.from(byName.values());
const mentionCount = {};
places.forEach(function (p) { mentionCount[p.name] = 0;});

const edges = [];
places.forEach(function (from) {
const content = from.contents.join("\n");
places.forEach(function (to) {
if (to.name === from.name) return;
const count = countOccurrences(content, to.name);
if (!count) return;
mentionCount[to.name] += count;
edges.push({
source: from.name, target: to.name,
from: from.name, to: to.name,
count: count, weight: count,
});
});
});
edges.sort(function (a, b) {
return b.count - a.count ||
a.source.localeCompare(b.source, "zh") ||
a.target.localeCompare(b.target, "zh");
});
const nodes = places.map(function (p) {
return {
id: p.id, name: p.name, title: p.title, noteId: p.noteId,
mentionCount: mentionCount[p.name],
};
});
return { nodes: nodes, edges: edges};
}

/* ================= 5. 灵感抽卡 ================= */

const INSPIRATION_POOLS = {
"钩子": [
"主角在葬礼上收到死者生前寄出的信，落款日期是明天。",
"全城人一夜之间忘了主角的名字，只有仇人还记得。",
"主角每次说谎，天上就掉下一颗星星。",
"新来的邻居长得和主角一模一样，却比他大二十岁。",
"主角的影子开始比他先一步行动。",
"拍卖会上压轴的拍品，是主角失踪十年的记忆。",
"主角能听见物品说话，而他的剑正在求救。",
"每天醒来，床头都多一张写着今日死法的纸条。",
"主角救下的人，转身就成了通缉令上的要犯。",
"宗门大比第一名的奖品，是一具和主角同名的棺材。",
"主角的金手指突然罢工，只留下一句「自己想办法」。",
"婚礼上新娘揭开盖头，是三年前已死的白月光。",
"主角在敌营卧底，却被敌人推举为新首领。",
"一封没有署名的挑战书，约定在主角出生那天决斗。",
"主角发现自己的墓碑立在城外，卒年是今年。",
"每次主角动杀心，目标的脸都会变成他自己。",
"失踪的师父在梦里托付：不要相信醒来后的我。",
"主角捡到的手机里，存着全班同学的死亡倒计时。",
"天下第一高手临终前说：杀我的人，就是你。",
"主角的血能让枯木逢春，也能让活人石化。",
"客栈老板娘说：本店只接待死人，客官请回。",
"主角重生回十年前，却发现这一世没有自己。",
],
"冲突": [
"救亲人就得背叛宗门，救宗门就得眼睁睁看亲人去死。",
"主角的恩人，正是灭门惨案的真凶。",
"两个阵营都拿主角当棋子，他决定掀翻棋盘。",
"主角与挚友争夺同一件宝物，输的人要自废修为。",
"朝廷要主角交出功法，江湖要主角交出性命。",
"主角的徒弟爱上了他的死敌，还求他成全。",
"救世的代价是献祭主角最在乎的人。",
"主角必须在三天内说服仇人联手，否则全城陪葬。",
"师门规矩与心中道义第一次正面相撞。",
"主角的真实身份一旦曝光，盟友会立刻变成猎手。",
"继承家业就得放弃梦想，追梦就得看着家族没落。",
"主角和反派被困在同一具身体里，轮流掌控。",
"前任与现任同时被绑架，绑匪只给救一个的机会。",
"主角越是变强，身边的人就越是危险。",
"为了活命主角必须说谎，可他发过毒誓永不说谎。",
"两个主角都声称自己是真的，亲友必须选一个。",
"主角的胜利会害死无辜者，认输会害死更多人。",
"他要保护的人，正密谋杀他。",
"家族联姻的对象，是主角暗中发誓要除掉的人。",
"主角的时间只够救一座城，两座城都有他的家人。",
"恩师留下的遗命，与主角亲眼所见的真相完全相反。",
"主角的金手指每用一次，就随机夺走一段记忆。",
],
"反转": [
"一直追杀主角的杀手，其实在替他挡更大的灾祸。",
"主角以为的金手指，是反派种下的监视手段。",
"所谓灭门惨案，是家人为保护主角演的一场戏。",
"主角苦苦寻找的宝藏，早就被他当废品卖掉了。",
"看似忠心的管家，是前朝皇子；看似纨绔的少爷才是卧底。",
"主角每次重生，其实都是反派在重置实验。",
"预言中的魔王不是别人，正是预言者本人。",
"主角的弱点传闻是他自己放出去的饵。",
"被主角打败的反派，临死把全部功力传给了他。",
"主角以为穿越到了古代，其实是未来在复刻历史。",
"全书最弱的配角，才是幕后布局十年的棋手。",
"主角救下的小女孩，长大后成了他的师父。",
"宝物认主不是因为血脉，而是因为主角欠它一条命。",
"主角的仇人名单，第一名是他自己失忆前写下的。",
"看似天灾的洪水，是有人为掩盖宝藏故意决堤。",
"主角以为的梦境，才是真实世界；醒来反而是梦。",
"宗门镇派之宝是假的，真品在扫地老仆的柴房里。",
"反派毁灭世界，是为了阻止更可怕的东西苏醒。",
"主角的师父没死，只是换了个身份在他身边当徒弟。",
"所有人都以为的叛徒，独自背了十年的黑锅。",
"主角千辛万苦复活的人，醒来第一句是「为什么救我」。",
"地图上标着宝藏的地方，埋的是主角自己的前世。",
],
"秘密": [
"主角的出生那天，全村的狗都朝着同一个方向叫。",
"家族祠堂最里面的牌位，刻的是活人的名字。",
"主角的母亲每逢月圆就消失，天亮才带着伤回来。",
"宗门禁地里关着的，不是妖兽，是开派祖师。",
"主角的剑每杀一人，剑身上就多一道细纹。",
"城里每十年失踪一个孩子，官府从不立案。",
"主角的师父从不照镜子，也从不让人画他的像。",
"那本无字天书，只有在主角流血时才显字。",
"反派每次动手前，都会先给主角寄一朵花。",
"主角的左手掌纹，和通缉令上魔头的印记一模一样。",
"老宅井底的石碑上，刻着主角全家的生辰八字。",
"主角听不懂的梦话，是失传千年的上古语言。",
"每年祭祖，族长都会多摆一副碗筷，却不许人问。",
"主角的金手指每次升级，都会梦见一个陌生人的死。",
"江湖上所有顶尖高手，都在同一天收到过同一封信。",
"主角的影子在月光下，会显出另一个人的轮廓。",
"药铺老板卖的药从不收钱，只收一段记忆。",
"主角的出生地在地图上不存在，可他明明记得回家的路。",
"那场改变命运的大火，起火点在主角的摇篮边。",
"主角的仇人临死前说：你父亲当年也是这么求我的。",
"皇宫冷宫里锁着的人，和当今皇帝长得一模一样。",
"主角每突破一境，天上就多一颗只为他亮的星。",
],
"金手指": [
"能看见每个人头顶的剩余寿命，包括自己的。",
"每天能回溯时间一分钟，但记忆会保留。",
"触摸物品就能读到它经历过的一段往事。",
"别人修炼靠天赋，他靠挨打，越挨打越强。",
"能把别人的技能复制一份，但只能用三次。",
"梦里练一夜，醒来等于苦修一年。",
"说出的谎言会成真，但代价随机。",
"能听见方圆百里内所有人的心声，唯独听不见自己的。",
"受伤越重恢复越快，恢复时还会顺带突破。",
"有一座随身空间，里面的时间比外界慢十倍。",
"能与任何生物沟通，包括植物和亡魂。",
"每次失败都会获得一条关于正确答案的线索。",
"能把痛苦转移给物品，物品会替他碎裂。",
"看一眼功法就能学会，但会忘记一门旧的。",
"运气差到极点时，反而会触发隐藏机缘。",
"能暂停时间三秒，冷却一整天。",
"写下的名字会出现在生死簿上，可改一次。",
"吞噬妖兽内丹就能获得它的天赋，风险是兽化。",
"能看见事物之间的因果线，并剪断其中一根。",
"每救一个人，就能借用他一成的力量一天。",
"身体里住着一位上古强者的残魂，脾气很差。",
"能把任何东西强化到极致，包括一根木棍。",
],
"开局困境": [
"开篇主角就被退婚、被逐出师门，身无分文站在雨里。",
"主角醒来时正在刑场上，刽子手已经举起了刀。",
"全家被流放边疆，主角是唯一没被废掉修为的人。",
"主角穿成反派炮灰，离领盒饭只剩三天。",
"宗门考核当日，主角的灵根被测出是废灵根。",
"主角被卖进矿场，脚镣上刻着「终身」二字。",
"醒来发现自己成了通缉犯，全城都在搜捕。",
"主角的金手指刚到账，就被告知试用期只剩一天。",
"婚礼当天被悔婚，对方当众说他配不上。",
"主角重生回被陷害前夜，手里只有一枚铜钱。",
"师父刚死，师兄就带着仇家上门夺宝。",
"主角被困在秘境出口关闭前的最后一刻。",
"全村只剩主角一个活口，凶手还在附近。",
"主角穿成将死的病秧子，太医说活不过今晚。",
"刚穿越就被当成妖怪绑上火刑架。",
"主角的修为一夜清零，还欠下巨额灵石债。",
"被家族除名那天，正是他查清真相的那天。",
"主角在敌国醒来，失忆且身负重伤。",
"开局就是决斗，主角的剑在第一招就断了。",
"主角被迫接下必死的任务，不接全家陪葬。",
"他刚成为城主，敌军就兵临城下，粮仓还是空的。",
"主角发现自己活在书里，而作者正在删他的戏份。",
],
};

const INSPIRATION_CATEGORIES = Object.keys(INSPIRATION_POOLS);
const CATEGORY_ALIASES = {
hook: "钩子", conflict: "冲突", twist: "反转",
secret: "秘密", cheat: "金手指", opening: "开局困境",
};

function inspirationCards(seedOrOptions) {
let seed, count, category;
if (seedOrOptions && typeof seedOrOptions === "object") {
seed = seedOrOptions.seed;
count = seedOrOptions.count;
category = seedOrOptions.category;
} else {
seed = seedOrOptions;
}
let categories = INSPIRATION_CATEGORIES.slice();
if (category!= null && category!== "") {
const resolved = CATEGORY_ALIASES[asText(category).trim()] || asText(category).trim();
if (INSPIRATION_POOLS[resolved]) categories = [resolved];
}
let n;
if (count == null) {
n = categories.length;
} else {
n = Math.floor(Number(count));
if (!Number.isFinite(n)) n = categories.length;
n = Math.min(120, Math.max(0, n));
}
const rng = createRng(seed);
// 每类一份洗牌后的抽取队列，抽完再洗，保证同类内不重复。
const decks = {};
categories.forEach(function (cat) {
const deck = INSPIRATION_POOLS[cat].slice();
for (let i = deck.length - 1; i > 0; i--) {
const j = Math.floor(rng() * (i + 1));
const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
}
decks[cat] = deck;
});
const out = [];
for (let i = 0; i < n; i++) {
const cat = categories[i % categories.length];
if (!decks[cat].length) decks[cat] = INSPIRATION_POOLS[cat].slice();
out.push({ category: cat, text: decks[cat].pop()});
}
return out;
}

/* ---------------- 导出 ---------------- */

return {
SETTING_TEMPLATES: deepFreeze(SETTING_TEMPLATES),
renderTemplate: renderTemplate,
powerSystemLadder: powerSystemLadder,
checkPowerConsistency: checkPowerConsistency,
characterSheetCheck: characterSheetCheck,
geographyGraph: geographyGraph,
inspirationCards: inspirationCards,
createRng: createRng,
NOTE_TYPES: deepFreeze(NOTE_TYPES.slice()),
CHARACTER_SHEET_FIELDS: deepFreeze(CHARACTER_SHEET_FIELDS.map(function (f) {
return { key: f.key, label: f.label};
})),
INSPIRATION_POOLS: deepFreeze(INSPIRATION_POOLS),
INSPIRATION_CATEGORIES: deepFreeze(INSPIRATION_CATEGORIES.slice()),
};
});
