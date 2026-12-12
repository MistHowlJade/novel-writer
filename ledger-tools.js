"use strict";
/*
* 墨间 · 数值账本 / 场景调序纯函数模块（ledger-tools）
* 浏览器中挂到 window.MojianLedgerTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
* 不修改入参（返回的都是新对象 / 新数组）；非法入参一律容忍（返回空结果 / 零值 /
* null），不抛错。文案为简体中文。
*
* 约定（与 app 其它模块一致）：
* - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters
* 数组下标，方便 UI 跳章定位。
* - 设定卡 notes = [{ id, type, title, content}]；只认人物设定卡
* （type 为「人物」，兼容「角色」）。别名口径与 scene-tools / cast-tools 一致：
* 标题以「/」「／」「|」分隔时第一段为主名、其余段为别名（如「沈青/阿青」）；
* 卡内正文「别名：晚晚、小晚」一行（「又称 / 外号 / 昵称」同等对待）冒号后按
* 「、，,/／|；;」拆出别名；另容忍卡上直接带 aliases 数组。主名轻清洗同
* scene-tools；短于 options.minNameLength（默认 2）者忽略防误报。别名与他人
* 主名冲突时以主名为准，重复别名只保留先出现者；别名归属归一到主名。
* - 场景分隔符口径与 scene-tools.js 的 splitScenes / isSceneSeparator 完全一致
* （单独成行：纯符号行符号数 >= 3、—— 例外、…… /... 例外；或方括号 / 圆括号
* 包裹的场景 / 转场 / 第X幕场标记行；空行不算分隔；连续 / 章首 / 章尾分隔行
* 产生的空场景不计数；无分隔符整章一场）。本模块不跨模块引用 scene-tools，
* 分隔规则在此复制一份（isSceneSeparator / lineRanges / 场景 span 切分），
* scene-tools 若改口径需同步此处。
*
* 数值抽取口径（numericLedger）：
* - 只抽「数字 + 单位」的提及，数字可为中文（一二两三…十百千万亿兆、口语省略、
* 零位，见 parseChineseNumber）、阿拉伯数字（含小数、千分位逗号、全角数字），
* 也容忍「3万 / 1.5万 / 3千」式阿拉伯 + 中文大单位。纯序号不抽：单位表里没有
* 章 / 节 / 页 / 回 / 卷 等，故「第三章」「第5页」天然不抽；且数字紧跟在「第」
* 后一律按序数跳过，唯境界 / 品级例外（「第三层」「九品」是层级称谓本身，
* 仍须过境界语境守卫，见下）。
* - 类别与单位：年龄（岁）；境界（层 / 重 / 阶 / 级 / 品）；金额（灵石 / 金币 /
* 银两 / 两银子 / 铜钱 / 元 / 块钱 / 美元 等，容忍「三枚灵石」式量词插入）；
* 距离（公里 / 千米 / 米 / 里 / 丈 / 尺 / 寸）；时间（时辰 / 刻钟 / 小时 /
* 分钟 / 年 / 月 / 日 / 天）；人数（人 / 名 / 位）；重量（斤 / 两）；
* 百分比（% / ％ / 百分之X，value 为百分点，如 30% 与百分之三十均为 30）。
* - 误报守卫（取舍：宁可漏抽泛指，不让账本被日常量词淹没）：
* · 境界：层 / 重 / 阶 / 级 / 品 本身太泛（三层楼、三级台阶），只在有境界语境
* 时抽——紧邻已知境界名（炼气 / 筑基 / 金丹 / 元婴 / 斗师 / 武王 等，rawText
* 会带上境界名）、或同句近处有修为 / 境界 / 突破 / 晋升 / 品阶等词、或
* 「第X层 / X品丹药」式称谓。无语境的「三层」不抽。
* · 人数：「一」作量词泛指极多（一个人走在路上），故人数类只抽 value >= 2，
* 或 value == 1 但带明确数量语境者（只有 / 仅剩 / 只剩 / 共 / 总共 / 合计 /
* 多达 / 至少 等在近处，或「一人独行」式）。「一名弟子」「一位老者」不抽。
* · 时间与年龄区分：岁只归年龄，年只归时间；「万岁」是称呼不抽。月 / 日
* 单独出现多为日期（三月、三日 = 三月三日），只在时长语境抽（三个月、
* 三月之后、三日之久、过了三月 等）；四位阿拉伯数字 + 年按公元年份跳过
* （2024年），中文「两千年」仍抽。天 / 年 / 时辰 / 刻钟 直接抽，但
* 「有一天」「三天打鱼」「一日三秋」等习语跳过。
* · 金额的「元」避开元婴 / 元神 / 元气 / 元旦 等词；「块」只认「块钱」
* （一块石头不抽）；重量的「两」与数字「两」靠回溯消歧（三百两 = 300 两，
* 两百两 = 200 两，两斤 = 2 斤）。
* - 人物归属：数值与人物名（主名或别名）在同一句（以 。！？!?；; 与换行断句）
* 内、或前后 options.ownerWindow（默认 30）字内，归最近的人物（距离相同取
* 同句者、再取设定卡顺序靠前者）；否则 owner = null（展示作「未归属」）。
* - 分组：按 (category + owner) 分组，组内条目按出现顺序即变化序列。changed
* 按「同单位（境界再加同境界名）内出现过不同 value」判定，避免里 / 米、
* 灵石 / 元 混比；年龄 / 境界出现后值 < 前值（同单位、同境界名）标
* suspicious（条目与组都标），炼气九层 -> 筑基一层是突破不标。groups 中
* 可疑组最前、变化组其次（changedGroups 即变化组子集，同序），其余按类别
* 顺序与首次出现排序。
*
* API：
* parseChineseNumber(str) -> number | null
* 中文数字解析：一二两三四五六七八九十百千万亿兆、口语省略（一万二 = 12000、
* 三千五 = 3500、一百二 = 120）、零位（一万零三百 = 10300、一千零五 = 1005）、
* 两 = 2、半 = 0.5、点作小数点（三点五 = 3.5）；阿拉伯数字含小数 / 千分位
* 逗号 / 全角数字也可解析，容忍 3万 / 1.5万 式混写。非法（空、含杂字、
* 一二三式连排数字、十十 / 一百千式单位倒序等）返回 null，不抛错。
* numericLedger(novel, options?) -> { title, entries, groups, changedGroups,
* summary, hints}
* novel = { title?, chapters: [{ id?, title, content, trashed?}], notes?}，
* 也容忍直接传 chapters 数组（设定卡走 options.notes）。
* entries 每条：{ category, categoryKey, unit, value, rawText, chapterIndex
* （原下标）, chapterId, chapterTitle, owner（主名或 null）, ownerLabel
* （owner 或「未归属」）, context（上下文片段）, offset（章内下标）,
* suspicious}，按章节与出现顺序排列。
* groups 每组：{ category, categoryKey, owner, ownerLabel, units, entries,
* sequence（[{ value, unit, rawText, chapterIndex, chapterTitle, suspicious}]）,
* values, count, firstValue, lastValue, changed, suspicious}。
* options: { category（类别名 / categoryKey，字符串或数组）, owner（人名 /
* 「未归属」，字符串或数组）, keyword（别名 query / search，匹配 rawText /
* context / owner / category / chapterTitle）, unit, ownerWindow = 30,
* contextLength = 24, minNameLength = 2, notes}。过滤同时作用于 entries 与
* groups（先过滤再分组，变化判定以过滤后序列为准）。
* summary: { totalEntries, chapterCount, groupCount, changedGroupCount,
* suspiciousCount, unownedCount, categoryCounts}。
* ledgerText(ledger, novelTitle?) -> 数值账本纯文本（按类别 / 人物分组，变化组
* 置顶，变化序列以 → 连接，可疑倒退标「⚠可疑倒退」）。ledger 可传
* numericLedger 的返回值，也容忍直接传 entries 数组；novelTitle 可传字符串
* 或 { title}，缺省取 ledger.title。
* moveScene(chapterText, sceneIndex, direction) -> { text, moved, sceneCount,
* fromIndex, toIndex}
* 场景调序：按上文场景切分口径把正文切成场景块，direction 为 'up' / 'down'
* （容忍 '上' / '下'）时与相邻场景整块互换。实现上只互换两场收紧到首尾
* 非空白字符的正文 span，分隔行与场外空白原地不动，故分隔符 / 段落格式
* 不丢、调序前后总字数（乃至总字符数）严格不变；分隔标记行（如）
* 留在原位作位置标签。越界 / 单场景 / 非法入参 moved = false 且 text 原样
* （非字符串按空文本），toIndex = fromIndex。
* 附带导出：isSceneSeparator / CATEGORY_LABELS / CATEGORIES / DEFAULT_OPTIONS。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianLedgerTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) {
if (v == null) return "";
if (typeof v === "string") return v;
if (typeof v === "number" || typeof v === "boolean") return String(v);
return "";
}
function isObj(v) { return!!v && typeof v === "object" &&!Array.isArray(v);}
function clampInt(v, fallback, min, max) {
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, Math.floor(n)));
}
function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim();}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
function fmtValue(v) {
const n = Number(v);
if (!Number.isFinite(n)) return String(v);
return String(Math.round(n * 10000) / 10000);
}

const DEFAULT_OPTIONS = Object.freeze({
ownerWindow: 30,
contextLength: 24,
minNameLength: 2
});

// 类别顺序即账本展示顺序；category 为中文名，categoryKey 为英文键，过滤两者皆可。
const CATEGORIES = Object.freeze([
{ key: "age", label: "年龄"},
{ key: "realm", label: "境界"},
{ key: "money", label: "金额"},
{ key: "distance", label: "距离"},
{ key: "time", label: "时间"},
{ key: "people", label: "人数"},
{ key: "weight", label: "重量"},
{ key: "percent", label: "百分比"}
]);
const CATEGORY_LABELS = Object.freeze(Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])));
const CATEGORY_ORDER = new Map(CATEGORIES.map((c, i) => [c.label, i]));
const CATEGORY_KEY_BY_LABEL = new Map(CATEGORIES.map((c) => [c.label, c.key]));

/* ================= 1. 中文数字解析 ================= */

const DIGITS = {
"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
"六": 6, "七": 7, "八": 8, "九": 9,
"壹": 1, "贰": 2, "叁": 3, "肆": 4, "伍": 5, "陆": 6, "柒": 7, "捌": 8, "玖": 9
};
const SMALL_UNITS = { "十": 10, "拾": 10, "百": 100, "佰": 100, "千": 1000, "仟": 1000};
const BIG_UNITS = { "万": 10000, "萬": 10000, "亿": 100000000, "億": 100000000, "兆": 1000000000000};

function normalizeDigits(s) {
return s.replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xFF10))
.replace(/，/g, ",").replace(/．/g, ".");
}

// 阿拉伯数字（含千分位逗号 / 小数）；不合法返回 null。
function parseArabic(s) {
if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s) &&
!/^-?\.\d+$/.test(s)) return null;
const n = Number(s.replace(/,/g, ""));
return Number.isFinite(n)? n: null;
}

// 中文整数部分解析；非法返回 null。
// 口语省略：末尾裸数字按上一单位的下一位计（一万二 -> 二作千位、三千五 -> 五作百位、
// 二十五 -> 五作个位）；零后裸数字作个位（一万零三 -> 10003）。
function parseChineseInt(s) {
if (!s) return null;
if (s === "零" || s === "〇") return 0;
let total = 0; // 已结算的大单位部分
let section = 0; // 当前万 / 亿以内的部分
let pending = null; // 待结算的裸数字
let pendingAfterZero = false;
let lastSmall = Infinity; // 本节内上一小单位（须严格递减）
let lastBig = Infinity; // 上一大单位（须严格递减）
let lastUnit = 0; // 上一单位值（口语省略定位用）
let zeroSeen = false; // 刚读过零（零位占位）
let seenAny = false;
for (let i = 0; i < s.length; i++) {
const ch = s[i];
if (ch === "零" || ch === "〇") {
if (pending!= null || zeroSeen) return null; // 一零 / 零零 非法
if (!seenAny) return null; // 零三百式领头零非法（零本身已处理）
zeroSeen = true;
continue;
}
if (Object.prototype.hasOwnProperty.call(DIGITS, ch)) {
if (pending!= null) return null; // 一二三式连排数字非法
pending = DIGITS[ch];
pendingAfterZero = zeroSeen;
zeroSeen = false;
seenAny = true;
continue;
}
if (Object.prototype.hasOwnProperty.call(SMALL_UNITS, ch)) {
const u = SMALL_UNITS[ch];
if (u >= lastSmall) return null; // 十十 / 一百千 单位倒序非法
let d = pending;
if (d == null) {
// 省略一：十五 / 百里 / 千年 只在节首（或大单位后节首）成立；零后省略非法。
if (zeroSeen || section!== 0) return null;
d = 1;
}
section += d * u;
pending = null;
pendingAfterZero = false;
zeroSeen = false;
lastSmall = u;
lastUnit = u;
seenAny = true;
continue;
}
if (Object.prototype.hasOwnProperty.call(BIG_UNITS, ch)) {
const u = BIG_UNITS[ch];
if (u >= lastBig) return null; // 一万万 / 亿万倒序非法
if (zeroSeen) return null; // 一万零万 非法
if (pending!= null) { section += pending; pending = null; pendingAfterZero = false;}
if (section === 0) {
if (seenAny) return null; // 万万类（上一大单位后直接再来大单位）
section = 1; // 万 / 亿 单独成数作一万 / 一亿
}
total += section * u;
section = 0;
lastSmall = Infinity;
lastBig = u;
lastUnit = u;
seenAny = true;
continue;
}
return null; // 杂字
}
if (!seenAny) return null;
if (pending!= null) {
if (!lastUnit || pendingAfterZero) {
section += pending; // 单个数字 / 零后个位
} else {
section += pending * (lastUnit / 10); // 口语省略的下一位
}
}
// 末尾零（一万零）作占位容忍，不另加值。
return total + section;
}

function parseChineseNumber(input) {
if (typeof input === "number") return Number.isFinite(input)? input: null;
if (typeof input!== "string") return null;
let s = normalizeDigits(input.trim().replace(/\s+/g, ""));
if (!s) return null;
let sign = 1;
if (s[0] === "负" || s[0] === "-") { sign = -1; s = s.slice(1);}
else if (s[0] === "+") s = s.slice(1);
if (!s) return null;
if (s === "半") return sign * 0.5;

// 阿拉伯数字（含小数 / 千分位）。
const arabic = parseArabic(s);
if (arabic!= null) return sign * arabic;
// 阿拉伯 + 中文大单位混写：3万 / 1.5万 / 3千 / 2亿。
const mixed = s.match(/^(\d+(?:\.\d+)?)(万|萬|亿|億|兆|千|仟|百|佰)$/);
if (mixed) {
const unit = BIG_UNITS[mixed[2]] || SMALL_UNITS[mixed[2]];
return sign * Number(mixed[1]) * unit;
}
if (/[0-9]/.test(s)) return null; // 其余中阿混排非法

// 点作小数点：三点五 / 一点五万（整数部可带大单位时整体乘）。
if (s.indexOf("点") >= 0) {
const parts = s.split("点");
if (parts.length!== 2 ||!parts[0] ||!parts[1]) return null;
let fracText = parts[1];
let tailUnit = 1;
// 一点五万：小数部后跟大单位，整体按 (1.5) * 万 计。
const lastCh = fracText[fracText.length - 1];
if (Object.prototype.hasOwnProperty.call(BIG_UNITS, lastCh)) {
tailUnit = BIG_UNITS[lastCh];
fracText = fracText.slice(0, -1);
if (!fracText) return null;
}
let frac = "";
for (const ch of fracText) {
if (!Object.prototype.hasOwnProperty.call(DIGITS, ch)) return null;
frac += String(DIGITS[ch]);
}
const intPart = parseChineseInt(parts[0]);
if (intPart == null) return null;
return sign * Number(intPart + "." + frac) * tailUnit;
}
const value = parseChineseInt(s);
return value == null? null: sign * value;
}

/* ================= 人物卡提取（口径同 scene-tools） ================= */

const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
const TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

function cleanTermName(raw, minLen) {
let s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/[（(\]]*[）)】\]]\s*$/, "")
.replace(/^[「『《\]）)”"']+$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
const parts = s.split(/[:：]/);
const left = parts[0].trim(), right = parts.slice(1).join("：").trim();
s = TITLE_LABEL_RE.test(left) && right? right: left;
}
for (const suf of ["设定卡", "人物卡", "角色卡", "设定", "介绍"]) {
if (s.length - suf.length >= minLen && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break;}
}
if (s.length < minLen || s.length > 20) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null;
if (/^\d+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

function noteList(notes) {
if (Array.isArray(notes)) return notes;
if (isObj(notes) && Array.isArray(notes.notes)) return notes.notes;
return [];
}

// 人物词条表：同名合并、别名并集、冲突处理（只收人物 / 角色卡）。
function extractCharacters(notes, minLen) {
const terms = [];
const byName = new Map();
for (const note of noteList(notes)) {
if (!isObj(note)) continue;
const t = asText(note.type).trim();
if (t!== "人物" && t!== "角色") continue;
const titleParts = asText(note.title).split(/[/／|]/);
const name = cleanTermName(titleParts[0], minLen);
if (!name) continue;
const rawAliases = titleParts.slice(1);
const content = asText(note.content);
let m;
ALIAS_LINE_RE.lastIndex = 0;
while ((m = ALIAS_LINE_RE.exec(content))!== null) {
for (const piece of m[1].split(/[、，,/／|；;·\s]+/)) rawAliases.push(piece);
}
if (Array.isArray(note.aliases)) {
note.aliases.forEach((a) => { if (typeof a === "string") rawAliases.push(a);});
}
const aliases = [];
for (const rawAlias of rawAliases) {
const a = cleanTermName(rawAlias, minLen);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
}
const existing = byName.get(name);
if (existing) {
for (const a of aliases) if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);
} else {
const term = { noteId: note.id!= null? note.id: null, name, aliases, order: terms.length};
byName.set(name, term);
terms.push(term);
}
}
const claimed = new Set(terms.map((t) => t.name));
for (const term of terms) {
term.aliases = term.aliases.filter((a) => {
if (claimed.has(a)) return false;
claimed.add(a);
return true;
});
term.names = [term.name].concat(term.aliases);
}
return terms;
}

// 章内全部人物名出现位置 [{ start, end, owner, order}]，长名优先遮罩重叠。
function nameOccurrences(text, terms) {
const flat = [];
terms.forEach((term) => {
term.names.forEach((name) => flat.push({ name, owner: term.name, order: term.order}));
});
flat.sort((a, b) => b.name.length - a.name.length || a.order - b.order);
const taken = new Array(text.length).fill(false);
const out = [];
for (const item of flat) {
let idx = text.indexOf(item.name);
while (idx >= 0) {
let overlap = false;
for (let i = idx; i < idx + item.name.length; i++) if (taken[i]) { overlap = true; break;}
if (!overlap) {
for (let i = idx; i < idx + item.name.length; i++) taken[i] = true;
out.push({ start: idx, end: idx + item.name.length, owner: item.owner, order: item.order});
}
idx = text.indexOf(item.name, idx + 1);
}
}
out.sort((a, b) => a.start - b.start);
return out;
}

const SENTENCE_END_RE = /[。！？!?；;\n]/;
function sentenceRange(text, pos) {
let start = pos;
while (start > 0 &&!SENTENCE_END_RE.test(text[start - 1])) start--;
let end = pos;
while (end < text.length &&!SENTENCE_END_RE.test(text[end])) end++;
return { start, end};
}

// 归属：同句或 ownerWindow 字内最近的人物；无候选返回 null。
function ownerAt(text, start, end, occurrences, ownerWindow) {
if (!occurrences.length) return null;
const range = sentenceRange(text, start);
let best = null;
for (const occ of occurrences) {
const gap = occ.end <= start? start - occ.end: occ.start >= end? occ.start - end: 0;
const sameSentence = occ.start >= range.start && occ.end <= range.end;
// 数值之后隔着句末标点出现的人名多为下一句的新主语，不认归属；
// 数值之前的人名（哪怕在上一句）仍可作话题归属（ownerWindow 内）。
if (!sameSentence && occ.start >= end) continue;
// 数值之后隔着逗号 / 分号出现的人名是下一分句的主语，同样不认
// （「阿青炼气三层，晚晚筑基二重」三层归阿青不归晚晚）；
// 紧贴数值的后置人名仍认（「十八岁的沈青」）。
if (occ.start >= end && /[，；、：]/.test(text.slice(end, occ.start))) continue;
if (!sameSentence && gap > ownerWindow) continue;
const cand = { owner: occ.owner, gap, sameSentence, order: occ.order};
if (!best || cand.gap < best.gap ||
(cand.gap === best.gap && cand.sameSentence &&!best.sameSentence) ||
(cand.gap === best.gap && cand.sameSentence === best.sameSentence && cand.order < best.order)) {
best = cand;
}
}
return best? best.owner: null;
}

/* ================= 2. 数值抽取 ================= */

// 单位表：长单位在前，保证「公里」先于「里」、「两银子」先于「两」等。
// category 为中文类别名。guard 在 scanChapter 里按类别 / 单位逐项把关。
const UNIT_DEFS = [
["百分比", "%"], ["百分比", "％"],
["时间", "时辰"], ["时间", "刻钟"], ["时间", "小时"], ["时间", "分钟"], ["时间", "个月"],
["金额", "两银子"], ["金额", "银两"], ["金额", "灵石"], ["金额", "金币"],
["金额", "铜钱"], ["金额", "块钱"], ["金额", "美元"], ["金额", "元"],
["距离", "公里"], ["距离", "千米"], ["距离", "厘米"], ["距离", "米"],
["距离", "里"], ["距离", "丈"], ["距离", "尺"], ["距离", "寸"],
["年龄", "岁"],
["境界", "层"], ["境界", "重"], ["境界", "阶"], ["境界", "级"], ["境界", "品"],
["人数", "人"], ["人数", "名"], ["人数", "位"],
["重量", "斤"], ["重量", "两"],
["时间", "年"], ["时间", "月"], ["时间", "日"], ["时间", "天"]
];
const UNIT_CATEGORY = new Map(UNIT_DEFS.map(([cat, unit]) => [unit, cat]));

// 已知境界名（紧邻数字 + 层 / 重 / 阶 / 级 / 品 时作境界前缀并入 rawText）。
const REALM_NAMES = [
"炼气", "练气", "凝气", "聚气", "筑基", "结丹", "金丹", "元婴", "化神", "炼虚",
"合体", "大乘", "渡劫", "淬体", "锻体", "练体", "炼体", "先天", "后天", "宗师",
"武者", "武师", "武王", "武皇", "武尊", "武圣", "武神", "武帝",
"斗者", "斗师", "大斗师", "斗灵", "斗王", "斗皇", "斗宗", "斗尊", "斗圣", "斗帝",
"魔法师", "大魔法师", "魔导师", "大魔导师", "剑士", "剑师", "剑圣", "骑士",
"灵者", "灵师", "灵王", "灵皇", "灵尊", "灵圣", "灵帝",
"真人", "真君", "天仙", "地仙", "金仙", "玄仙", "仙人", "散仙"
].sort((a, b) => b.length - a.length);
const REALM_CONTEXT_RE = /修为|境界|突破|晋升|晋级|进阶|品阶|等级|层级|丹药|法宝|功法|灵器|法器|神器|宝物|天赋|资质|灵根/;

// 数字 token：阿拉伯（含千分位 / 小数 / 全角，可带万亿千百后缀）| 中文数字串 | 半。
// 中文串含「两」，与重量单位「两」靠正则回溯消歧（三百两 -> 三百 + 两）。
const NUM_SRC = "(?:[0-9０-９]{1,3}(?:[,，][0-9０-９]{3})+(?:\\.[0-9０-９]+)?" +
"|[0-9０-９]+(?:\\.[0-9０-９]+)?(?:[万億亿兆千百])?" +
"|[零〇一二两三四五六七八九十百千万亿兆]+(?:点[零〇一二两三四五六七八九]+)?" +
"|半)";
const UNIT_SRC = UNIT_DEFS.map(([, u]) => u.replace(/[%％]/g, "\\$&")).join("|");
// 金额容忍量词插入：三枚灵石 / 两块金币（量词并入 rawText，不并入 unit）。
const SCAN_RE = new RegExp(
"(" + NUM_SRC + ")([枚颗块个])?(" + UNIT_SRC + ")", "g");
const PERCENT_CN_RE = new RegExp("百分之(" + NUM_SRC + ")", "g");

function contextSnippet(text, start, end, len) {
const from = Math.max(0, start - len);
const to = Math.min(text.length, end + len);
let snippet = oneLine(text.slice(from, to));
if (from > 0) snippet = "…" + snippet;
if (to < text.length) snippet += "…";
return snippet;
}

// 单章抽取：返回未过滤、未分组的条目（owner 已认，suspicious 后置标）。
function scanChapter(content, chapterIndex, chapterId, title, occurrences, opts) {
const entries = [];
const claimed = []; // 已占用区间（百分之X 先占，避免其内数字再被扫一遍）
const overlaps = (s, e) => claimed.some(([a, b]) => s < b && e > a);

function push(category, unit, value, rawText, start, end, realmPrefix) {
const owner = ownerAt(content, start, end, occurrences, opts.ownerWindow);
entries.push({
category,
categoryKey: CATEGORY_KEY_BY_LABEL.get(category),
unit,
value,
rawText,
chapterIndex,
chapterId,
chapterTitle: title,
owner,
ownerLabel: owner || "未归属",
context: contextSnippet(content, start, end, opts.contextLength),
offset: start,
suspicious: false,
_realm: realmPrefix || ""
});
claimed.push([start, end]);
}

// 百分之X 先行。
PERCENT_CN_RE.lastIndex = 0;
let m;
while ((m = PERCENT_CN_RE.exec(content))!== null) {
const value = parseChineseNumber(m[1]);
if (value == null) continue;
push("百分比", "%", value, m[0], m.index, m.index + m[0].length, "");
}

SCAN_RE.lastIndex = 0;
while ((m = SCAN_RE.exec(content))!== null) {
const numText = m[1];
const classifier = m[2] || "";
const unit = m[3] === "个月"? "月": m[3]; // 个月归一为月，rawText 保留原文
const start = m.index;
const end = start + m[0].length;
if (overlaps(start, end)) continue;
const category = UNIT_CATEGORY.get(unit);
// 量词插入：金额（三枚灵石）与时间（三个月 / 三个时辰）成立；
// 「三个人」的人数口径不收（个 + 人太泛）。
const classifierOk = category === "金额" ||
(classifier === "个" && ["时辰", "刻钟", "小时", "分钟", "月"].indexOf(unit) >= 0);
if (classifier &&!classifierOk) continue;
const value = parseChineseNumber(numText);
if (value == null || value < 0) continue;

const before = content.slice(Math.max(0, start - 12), start);
const after = content.slice(end, end + 8);
const prevChar = start > 0? content[start - 1]: "";
// 数字紧跟「第」是序数（第三章式），唯境界层级称谓例外（仍过境界守卫）。
const ordinal = prevChar === "第";
if (ordinal && category!== "境界") continue;
// 匹配起点落在更长数字串中段（前一字也是数字字）说明是残片，跳过。
if (/[0-9０-９零〇一二两三四五六七八九十百千万亿兆点.,，]/.test(prevChar)) continue;

let rawText = m[0];
let rawStart = start;
let realmPrefix = "";

if (category === "年龄") {
if (numText === "万") continue; // 万岁是称呼
if (after[0] === "月") continue; // 岁月
} else if (category === "境界") {
realmPrefix = REALM_NAMES.find((name) => before.endsWith(name)) || "";
const sentence = content.slice(sentenceRange(content, start).start, sentenceRange(content, start).end);
const hasContext =!!realmPrefix || ordinal ||
REALM_CONTEXT_RE.test(sentence) ||
/^(丹药|法宝|功法|灵器|法器|神器|宝物|天赋|资质|灵根)/.test(after);
if (!hasContext) continue; // 三层楼 / 三级台阶不抽
if (/^(楼|台阶|阶梯|楼梯|层楼)/.test(after) &&!realmPrefix) continue;
if (realmPrefix) { rawText = realmPrefix + m[0]; rawStart = start - realmPrefix.length;}
} else if (category === "金额") {
if (unit === "元" && /^[婴神气素旦宵首凶]/.test(after)) continue; // 元婴 / 元神…
} else if (category === "距离") {
if (unit === "里" && /^[面外头边]/.test(after) && value === 1) continue; // 一里面式方位
if (unit === "米" && after[0] === "饭") continue;
} else if (category === "时间") {
if (unit === "年") {
// 四位阿拉伯数字 + 年是公元年份（2024年），不是时长。
if (/^[0-9０-９]{4}$/.test(numText) && value >= 1000) continue;
if (/^半载/.test(after)) continue; // 一年半载习语
} else if (unit === "月" || unit === "日") {
// 月 / 日单独出现多为日期，只认时长语境：三个月（个在数字与月之间，
// 由下方 classifier 之外单独处理不到，故看 before/after 语境词）、
// 三月之后 / 三日之久 / 过了三月 / 整整三日 等。
const durationAfter = classifier === "个" || /^(之后|之前|之久|后|前|间|内|来|有余|多)/.test(after);
const durationBefore = /(过了|历经|经历|整整|足足|短短|等了|熬了|闭关|修炼|沉睡|昏迷)$/.test(before);
if (!durationAfter &&!durationBefore) continue;
if (/^[初末底中旬份]/.test(after)) continue; // 三月初 / 三日中旬式日期
} else if (unit === "天") {
if (value === 1 && /(有|某|这|那|每|今|昨|明|前|后)$/.test(before)) continue; // 有一天
if (/^打鱼/.test(after)) continue; // 三天打鱼
if (/^两头/.test(after)) continue; // 三天两头
}
if (unit === "日" && value === 1 && /^三秋/.test(after)) continue; // 一日三秋
} else if (category === "人数") {
if (/^(成虎|世界|称象)/.test(after)) continue; // 三人成虎 / 二人世界
if (value < 2) {
// 一作量词泛指不抽；带明确数量语境才抽（只有一人 / 共一人 / 一人独行）。
const explicitBefore = /(只有|仅有|仅剩|只剩|剩下|共|总共|一共|合计|多达|至少|至多|足有|不过|区区)$/.test(before);
const explicitAfter = /^(独行|独坐|独处|独往|之下|之上)/.test(after) &&
!/^(之下|之上)/.test(after); // 一人之下是习语，不算数量
if (!explicitBefore &&!explicitAfter) continue;
}
} else if (category === "重量") {
if (unit === "斤" && /^八两/.test(after)) continue; // 半斤八两
} else if (category === "百分比") {
if (value > 1000) continue;
}

push(category, unit, value, rawText, rawStart, end, realmPrefix);
}

entries.sort((a, b) => a.offset - b.offset);
return entries;
}

/* ================= 分组 / 变化 / 可疑倒退 ================= */

// 可比键：同类别同人物内，再按单位（境界加境界名）细分后才比数值。
function comparableKey(entry) {
return entry.category === "境界"
? entry.unit + "|" + (entry._realm || "")
: entry.unit;
}

function groupEntries(entries) {
const byKey = new Map();
for (const entry of entries) {
const key = entry.category + "|" + (entry.owner || "");
if (!byKey.has(key)) {
byKey.set(key, {
category: entry.category,
categoryKey: entry.categoryKey,
owner: entry.owner,
ownerLabel: entry.owner || "未归属",
units: [],
entries: [],
sequence: [],
values: [],
count: 0,
firstValue: null,
lastValue: null,
changed: false,
suspicious: false,
_firstOffset: byKey.size
});
}
const group = byKey.get(key);
group.entries.push(entry);
if (group.units.indexOf(entry.unit) < 0) group.units.push(entry.unit);
}

const groups = Array.from(byKey.values());
for (const group of groups) {
group.count = group.entries.length;
group.values = group.entries.map((e) => e.value);
group.firstValue = group.values[0];
group.lastValue = group.values[group.values.length - 1];
group.sequence = group.entries.map((e) => ({
value: e.value,
unit: e.unit,
rawText: e.rawText,
chapterIndex: e.chapterIndex,
chapterTitle: e.chapterTitle,
suspicious: false
}));
// 变化 / 倒退只在可比子序列（同单位、境界同境界名）内判定。
const lastByComparable = new Map();
const seenByComparable = new Map();
group.entries.forEach((entry, i) => {
const ck = comparableKey(entry);
if (!seenByComparable.has(ck)) seenByComparable.set(ck, new Set());
seenByComparable.get(ck).add(entry.value);
const prev = lastByComparable.get(ck);
if (prev!= null && entry.value < prev &&
(group.category === "年龄" || group.category === "境界")) {
entry.suspicious = true;
group.sequence[i].suspicious = true;
group.suspicious = true;
}
lastByComparable.set(ck, entry.value);
});
group.changed = Array.from(seenByComparable.values()).some((set) => set.size > 1);
}

// 可疑组最前、变化组其次（置顶），其余按类别顺序与首次出现。
groups.sort((a, b) =>
(b.suspicious - a.suspicious) ||
(b.changed - a.changed) ||
((CATEGORY_ORDER.get(a.category) || 0) - (CATEGORY_ORDER.get(b.category) || 0)) ||
(a._firstOffset - b._firstOffset));
groups.forEach((g) => { delete g._firstOffset;});
return groups;
}

function toFilterSet(v, normalize) {
if (v == null) return null;
const list = Array.isArray(v)? v: [v];
const set = new Set(list.map((x) => normalize(x)).filter(Boolean));
return set.size? set: null;
}

function numericLedger(novel, options) {
const opts = isObj(options)? options: {};
const ownerWindow = clampInt(opts.ownerWindow, DEFAULT_OPTIONS.ownerWindow, 0, 10000);
const contextLength = clampInt(opts.contextLength, DEFAULT_OPTIONS.contextLength, 0, 1000);
const minNameLength = clampInt(opts.minNameLength, DEFAULT_OPTIONS.minNameLength, 1, 20);

let chapters = [];
let notes = opts.notes;
let title = "";
if (Array.isArray(novel)) {
chapters = novel;
} else if (isObj(novel)) {
chapters = Array.isArray(novel.chapters)? novel.chapters: [];
if (notes == null) notes = novel.notes;
title = oneLine(novel.title);
}
const terms = extractCharacters(notes, minNameLength);

let entries = [];
let chapterCount = 0;
chapters.forEach((ch, i) => {
if (!isObj(ch) || ch.trashed) return; // 回收站章节跳过
chapterCount++;
const content = asText(ch.content);
if (!content) return;
const occurrences = nameOccurrences(content, terms);
entries = entries.concat(scanChapter(
content, i, ch.id!= null? ch.id: null, chapterTitle(ch, i),
occurrences, { ownerWindow, contextLength}));
});

// 过滤：category（中文名或 key）/ owner（人名或「未归属」）/ unit / keyword。
const categorySet = toFilterSet(opts.category, (x) => {
const s = oneLine(x);
return CATEGORY_LABELS[s] || (CATEGORY_KEY_BY_LABEL.has(s)? s: "");
});
const ownerSet = toFilterSet(opts.owner, (x) => oneLine(x));
const unitSet = toFilterSet(opts.unit, (x) => oneLine(x));
const keyword = oneLine(opts.keyword!= null? opts.keyword
: opts.query!= null? opts.query: opts.search).toLowerCase();
entries = entries.filter((e) => {
if (categorySet &&!categorySet.has(e.category)) return false;
if (ownerSet &&!ownerSet.has(e.owner || "未归属")) return false;
if (unitSet &&!unitSet.has(e.unit)) return false;
if (keyword) {
const hay = [e.rawText, e.context, e.owner || "未归属", e.category, e.chapterTitle]
.join(" ").toLowerCase();
if (hay.indexOf(keyword) < 0) return false;
}
return true;
});

const groups = groupEntries(entries);
const changedGroups = groups.filter((g) => g.changed);
// _realm 为内部分组字段，不外泄到条目上（rawText 已带境界名）。
entries.forEach((e) => { delete e._realm;});

const categoryCounts = {};
entries.forEach((e) => { categoryCounts[e.category] = (categoryCounts[e.category] || 0) + 1;});
const suspiciousCount = entries.filter((e) => e.suspicious).length;
const summary = {
totalEntries: entries.length,
chapterCount,
groupCount: groups.length,
changedGroupCount: changedGroups.length,
suspiciousCount,
unownedCount: entries.filter((e) =>!e.owner).length,
categoryCounts
};

const hints = [];
if (!entries.length) {
hints.push("暂未抽到带单位的数值提及（或已被过滤条件筛空）。");
} else {
if (suspiciousCount) {
hints.push("有 " + suspiciousCount + " 处年龄 / 境界数值倒退，已标可疑，请核对是否写错或为回忆 / 伪装情节。");
}
if (changedGroups.length) {
hints.push("有 " + changedGroups.length + " 组数值前后发生变化，已置顶列出。");
}
if (summary.unownedCount) {
hints.push("有 " + summary.unownedCount + " 条数值未认到人物归属（人物名不在同句或近处）。");
}
if (!hints.length) hints.push("数值账本未发现变化或倒退。");
}

return { title, entries, groups, changedGroups, summary, hints};
}

/* ================= 3. 账本纯文本 ================= */

function ledgerText(ledger, novelTitle) {
let entries = [];
let groups = null;
let ledgerTitle = "";
if (Array.isArray(ledger)) {
entries = ledger.filter(isObj);
} else if (isObj(ledger)) {
if (Array.isArray(ledger.entries)) entries = ledger.entries.filter(isObj);
if (Array.isArray(ledger.groups) && ledger.groups.length) groups = ledger.groups.filter(isObj);
ledgerTitle = oneLine(ledger.title);
}
const title = oneLine(isObj(novelTitle)? novelTitle.title: novelTitle) || ledgerTitle;
const lines = [(title? "《" + title + "》数值账本": "数值账本"), ""];
if (!entries.length &&!groups) {
lines.push("（暂无数值条目）");
return lines.join("\n") + "\n";
}
if (!groups) {
// 直接传 entries 时现场分组（条目先浅拷贝，免得标 suspicious 时改到入参）。
entries = entries.map((e) => Object.assign({}, e, {
owner: e.owner || null,
categoryKey: e.categoryKey || CATEGORY_KEY_BY_LABEL.get(e.category),
_realm: ""
}));
groups = groupEntries(entries);
entries.forEach((e) => { delete e._realm;});
}
const totalEntries = groups.reduce((sum, g) => sum + (g.entries? g.entries.length: 0), 0);
const changedCount = groups.filter((g) => g.changed).length;
const suspiciousGroups = groups.filter((g) => g.suspicious).length;
lines.push("共 " + totalEntries + " 条数值、" + groups.length + " 组（类别 × 人物），其中变化组 " +
changedCount + " 组" + (suspiciousGroups? "，⚠可疑倒退 " + suspiciousGroups + " 组": "") + "。", "");

// 按类别分段，段内保持 groups 顺序（可疑 / 变化已置顶）。
const byCategory = new Map();
for (const group of groups) {
if (!byCategory.has(group.category)) byCategory.set(group.category, []);
byCategory.get(group.category).push(group);
}
const orderedCategories = Array.from(byCategory.keys()).sort((a, b) =>
(CATEGORY_ORDER.get(a)!= null? CATEGORY_ORDER.get(a): 99) -
(CATEGORY_ORDER.get(b)!= null? CATEGORY_ORDER.get(b): 99));

for (const category of orderedCategories) {
lines.push("\u3010" + category + "\u3011");
for (const group of byCategory.get(category)) {
const ownerLabel = oneLine(group.ownerLabel) || oneLine(group.owner) || "未归属";
const marks = [];
if (group.suspicious) marks.push("⚠可疑倒退");
else if (group.changed) marks.push("有变化");
// 变化序列：连续同值同单位只留首次，箭头连接。
const seq = [];
(group.sequence || []).forEach((s) => {
const label = oneLine(s.rawText) || (fmtValue(s.value) + oneLine(s.unit));
const prev = seq[seq.length - 1];
if (prev && prev.value === s.value && prev.unit === s.unit &&!s.suspicious) return;
seq.push({
value: s.value, unit: s.unit,
text: label + "（第" + (Number(s.chapterIndex) + 1) + "章）" +
(s.suspicious? "⚠": "")
});
});
lines.push("- " + ownerLabel + (marks.length? "（" + marks.join("、") + "）": "") +
"：" + (seq.length? seq.map((s) => s.text).join(" → "): "（无）"));
(group.entries || []).forEach((e) => {
lines.push(" · 第" + (Number(e.chapterIndex) + 1) + "章《" +
(oneLine(e.chapterTitle) || "未命名章节") + "》" + oneLine(e.rawText) +
" = " + fmtValue(e.value) + oneLine(e.unit) +
(e.suspicious? " ⚠可疑倒退": "") +
(oneLine(e.context)? "｜" + oneLine(e.context): ""));
});
}
lines.push("");
}
return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/* ================= 4. 场景调序（分隔口径同 scene-tools） ================= */

// 以下分隔规则复制自 scene-tools.js 的 isSceneSeparator / lineRanges /
// splitScenes（不跨模块引用，见文件头约定；改口径须两边同步）。
const SEPARATOR_CHARS = "*＊-－—–·•・.…~～=#_※☆★◆◇○●×";
const SEPARATOR_LINE_RE = new RegExp(
"^[" + SEPARATOR_CHARS.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&") + "\\s]+$");
// 注：方括号标记用 \u 转义书写（\u3010/\u3011 为全角方括号），避免字面量在工具链中被吞。
const SCENE_MARKER_RE =
/^[\[\u3010\u3014\uff08(]\s*(?:场景|转场|场次|切换|scene\b|第\s*[0-9０-９零一二两三四五六七八九十百]+\s*[幕场])[^\u3011\]\u3015\uff09)]*[\]\u3011\u3015\uff09)]$/i;

function isSceneSeparator(line) {
const s = asText(line).trim();
if (!s) return false;
if (SCENE_MARKER_RE.test(s)) return true;
if (s === "——" || s === "— —") return true;
if (!SEPARATOR_LINE_RE.test(s)) return false;
const symbols = s.replace(/\s/g, "");
if (/^…{2,}$/.test(symbols) || /^\.{3,}$/.test(symbols)) return true;
return symbols.length >= 3;
}

function lineRanges(content) {
const ranges = [];
let start = 0;
for (let i = 0; i < content.length; i++) {
const ch = content[i];
if (ch!== "\n" && ch!== "\r") continue;
const next = ch === "\r" && content[i + 1] === "\n"? i + 2: i + 1;
ranges.push({ start, end: i, next});
start = next;
i = next - 1;
}
if (start < content.length) ranges.push({ start, end: content.length, next: content.length});
return ranges;
}

// 场景 span 切分：同 splitScenes，收紧到每场首尾非空白字符，空场景不计数。
function sceneSpans(raw) {
const spans = [];
function pushSegment(segStart, segEnd) {
let start = segStart;
let end = segEnd;
while (start < end && /\s/.test(raw[start])) start++;
while (end > start && /\s/.test(raw[end - 1])) end--;
if (start >= end) return;
spans.push({ start, end, text: raw.slice(start, end)});
}
let segStart = 0;
for (const line of lineRanges(raw)) {
if (!isSceneSeparator(raw.slice(line.start, line.end))) continue;
pushSegment(segStart, line.start);
segStart = line.next;
}
pushSegment(segStart, raw.length);
return spans;
}

function moveScene(chapterText, sceneIndex, direction) {
const text = typeof chapterText === "string"? chapterText: isObj(chapterText)? asText(chapterText.content): asText(chapterText);
const spans = sceneSpans(text);
const fromIndex = Number.isInteger(sceneIndex)? sceneIndex: -1;
const fail = { text, moved: false, sceneCount: spans.length, fromIndex, toIndex: fromIndex};
const dir = direction === "up" || direction === "上"? -1
: direction === "down" || direction === "下"? 1: 0;
if (!dir || fromIndex < 0 || fromIndex >= spans.length) return fail;
const toIndex = fromIndex + dir;
if (toIndex < 0 || toIndex >= spans.length) return fail;

// 只互换两场正文 span，分隔行与场外空白原地不动：总字符数严格不变。
const a = spans[Math.min(fromIndex, toIndex)];
const b = spans[Math.max(fromIndex, toIndex)];
const swapped = text.slice(0, a.start) + b.text +
text.slice(a.end, b.start) + a.text + text.slice(b.end);
return { text: swapped, moved: true, sceneCount: spans.length, fromIndex, toIndex};
}

return {
parseChineseNumber,
numericLedger,
ledgerText,
moveScene,
isSceneSeparator,
CATEGORIES: CATEGORIES.map((c) => Object.assign({}, c)),
CATEGORY_LABELS: Object.assign({}, CATEGORY_LABELS),
DEFAULT_OPTIONS
};
});
