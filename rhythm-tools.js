"use strict";
/*
* 墨间 · 节奏分析与词条提及纯函数模块（rhythm-tools）
* 浏览器中挂到 window.MojianRhythmTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，不修改入参，
* 非法入参一律容忍（返回空结果 / 零分），不抛错。
*
* 约定（与 app 其它模块一致）：
* - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters 数组下标，
* 方便 UI 跳章定位（被排除的章节不会出现在结果里）。
* - 字数口径与 core.js 一致：去掉全部空白后的字符数。
* - 设定卡 notes = [{ id?, type, title, content}]。
*
* 别名识别口径（与 story-tools / schedule-tools 整合后的既有规则对齐）：
* - story-tools 的 parseCharacterName 把标题按分隔符拆分取人名；本模块覆盖全部设定类型，
* 标题以「/」「／」「|」分隔时，第一段为主名、其余段为别名（如「沈青/阿青」）。
* - 卡内正文出现「别名：晚晚、小晚」一行时，冒号后按「、，,/／|；;」拆出别名
* （「又称 / 外号 / 昵称」同等对待）；别名计入主词条。
* - 别名冲突规则同 schedule-tools：别名与他人主名冲突时以主名为准，
* 重复别名只保留先出现者；同名设定卡合并为一条（同 story-tools 人物卡合并）。
* - 计数长词优先并遮罩命中区间（同 story-tools countNamesInText），
* 避免「青云」在「青云宗」里重复计数。
*
* 与 story-tools 的分工：extractCharacterMentions 只统计 type==='人物' 的主名；
* 本模块 chapterMentions / mentionIndex 覆盖全部设定类型 + 别名归一 + 沉睡章数检测。
*
* API：
* chapterTension(chapter, options?) -> { score, level, words, factors}
* rhythmCurve(chapters, options?) -> { chapters: [...], summary, issues}
* chapterMentions(content, notes, options?) -> [{ noteId, name, type, aliases, count, matchedNames}]
* mentionIndex(chapters, notes, options?) -> [{ noteId, name, type, aliases, totalCount,
* chaptersPresent, firstChapterIndex, firstChapterTitle, lastChapterIndex,
* lastChapterTitle, dormantChapters, mentionsByChapter}]
* extractTerms(notes, options?) -> 词条表（辅助导出，供 UI 预览识别结果）
* CONFLICT_WORDS / DEFAULT_WEIGHTS / TENSION_LEVELS 常量
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianRhythmTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) { return v == null? "": String(v);}
function isObj(v) { return!!v && typeof v === "object";}
// 与 core.js 一致的字数口径：去全部空白后计字符。
function wordCount(text) { return asText(text).replace(/\s/g, "").length;}
function clampNum(v, fallback, min, max) {
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function clamp01(n) { return Math.min(1, Math.max(0, n));}
function round2(n) { return Math.round(n * 100) / 100;}
function round4(n) { return Math.round(n * 10000) / 10000;}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
// 章节入参容忍：对象取.content，字符串直接当正文。
function contentOf(chapter) {
if (typeof chapter === "string") return chapter;
return isObj(chapter)? asText(chapter.content): "";
}
// 有效章节（排除回收站与非对象），保留原始下标。
function activeChapters(chapters) {
const list = Array.isArray(chapters)? chapters
: (isObj(chapters) && Array.isArray(chapters.chapters)? chapters.chapters: []);
const out = [];
list.forEach((ch, i) => {
if (!isObj(ch) || ch.trashed) return;
out.push({ chapter: ch, chapterIndex: i, title: chapterTitle(ch, i), content: asText(ch.content)});
});
return out;
}

/* ================= 1. 单章紧张度 =================
* 本地启发式估算（非 AI 判断）：五因子各自归一化到 0-1 后加权，score 0-100 取整。
* 归一化锚点（经验值，宁可保守）：
* - 对话占比 dialogueRatio：对话字数 / 正文字数（均去空白），50% 记满分。
* 对话多通常意味着交锋 / 推进，但日常闲聊也会拉高，故权重最低一档。
* - 感叹疑问密度 exclaimPer1k：！？!? 每千字个数，12/千字记满分。
* - 短句占比 shortSentenceRatio：句长（去空白）≤15 字的句子占比，
* 20% 以下记 0、80% 以上记满分，中间线性。
* - 冲突词密度 conflictPer1k：CONFLICT_WORDS 命中（长词优先遮罩）每千字个数，
* 30/千字记满分。单字冲突词（破/惊等）在普通词里也会命中，属可接受的噪声。
* - 段落平均长度 avgParagraphWords：段越短节奏越快，≤20 字记满分、≥120 字记 0。
* 权重默认 冲突.30 / 感叹.20 / 短句.20 / 对话.15 / 段长.15，
* options.weights 可部分覆盖（键：dialogue/exclaim/shortSentence/conflict/paragraph），
* 按覆盖后的权重和重新归一；权重全为 0 或非法时回退默认。
* 分档：<30 平缓 / 30-54 推进 / 55-74 紧张 / ≥75 高潮。空章 score=0、平缓。
*/

const CONFLICT_WORDS = [
"杀", "战", "逃", "追", "怒", "吼", "惊", "险", "死", "血",
"剑", "刀", "拳", "破", "碎", "爆", "轰", "厉",
"冷笑", "杀意", "危机", "绝境", "反击", "偷袭", "埋伏", "决战",
"生死", "怒吼", "尖叫", "颤抖", "崩溃", "疯狂", "咆哮", "嘶吼",
"寒光", "杀气", "拼命", "搏命", "险些", "千钧一发"
];
const DEFAULT_WEIGHTS = { dialogue: 0.15, exclaim: 0.20, shortSentence: 0.20, conflict: 0.30, paragraph: 0.15};
const TENSION_LEVELS = ["平缓", "推进", "紧张", "高潮"];

function levelOf(score) {
if (score >= 75) return "高潮";
if (score >= 55) return "紧张";
if (score >= 30) return "推进";
return "平缓";
}

// 对话字数：引号栈扫描（同 schedule-tools 口径：「」『』“”‘’ 与英文双引号，
// 嵌套整段算一句，未闭合丢弃），只数引号内去空白字符。
const OPEN_TO_CLOSE = { "「": "」", "『": "』", "“": "”", "‘": "’", "\"": "\""};
function dialogueWords(content) {
let total = 0;
const stack = [];
let start = -1;
for (let i = 0; i < content.length; i++) {
const ch = content[i];
if (!stack.length) {
if (OPEN_TO_CLOSE[ch]) { start = i; stack.push(OPEN_TO_CLOSE[ch]);}
continue;
}
if (ch === stack[stack.length - 1]) {
stack.pop();
if (!stack.length) { total += wordCount(content.slice(start + 1, i)); start = -1;}
} else if (OPEN_TO_CLOSE[ch]) {
stack.push(OPEN_TO_CLOSE[ch]);
}
}
return total;
}

// 长词优先遮罩计数：返回总命中数。避免「杀意」同时计「杀」、「怒吼」同时计「怒/吼」。
function countWordsMasked(text, words) {
if (!text ||!words.length) return 0;
let masked = text;
let total = 0;
const ordered = words.slice().sort((a, b) => b.length - a.length);
for (const w of ordered) {
let idx = masked.indexOf(w);
if (idx < 0) continue;
const chars = masked.split("");
while (idx >= 0) {
total++;
for (let i = idx; i < idx + w.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(w, idx + w.length);
}
masked = chars.join("");
}
return total;
}

function resolveWeights(options) {
const raw = isObj(options) && isObj(options.weights)? options.weights: {};
const w = {};
let sum = 0;
for (const key of Object.keys(DEFAULT_WEIGHTS)) {
const v = raw[key] == null? DEFAULT_WEIGHTS[key]: Number(raw[key]);
w[key] = Number.isFinite(v) && v > 0? v: 0;
sum += w[key];
}
if (sum <= 0) return Object.assign({}, DEFAULT_WEIGHTS);
for (const key of Object.keys(w)) w[key] = w[key] / sum;
return w;
}

function chapterTension(chapter, options) {
const content = contentOf(chapter);
const words = wordCount(content);
const emptyFactors = {
dialogueRatio: 0, exclaimPer1k: 0, shortSentenceRatio: 0,
conflictPer1k: 0, avgParagraphWords: 0
};
if (!words) return { score: 0, level: "平缓", words: 0, factors: emptyFactors};

const dialogueRatio = dialogueWords(content) / words;
const exclaimCount = (content.match(/[！？!?]/g) || []).length;
const exclaimPer1k = exclaimCount / words * 1000;

// 句子切分：句读与换行断句；只保留含实义字符（非纯标点）的片段。
const sentences = content.split(/[。！？!?；;…\n]+/)
.map(s => wordCount(s.replace(/[「」『』“”‘’"，。、,.：:·—\-]/g, "")))
.filter(n => n > 0);
const shortCount = sentences.filter(n => n <= 15).length;
const shortSentenceRatio = sentences.length? shortCount / sentences.length: 0;

const conflictPer1k = countWordsMasked(content, CONFLICT_WORDS) / words * 1000;

const paragraphs = content.split(/\n+/).map(p => wordCount(p)).filter(n => n > 0);
const avgParagraphWords = paragraphs.length
? paragraphs.reduce((a, b) => a + b, 0) / paragraphs.length: 0;

const norm = {
dialogue: clamp01(dialogueRatio / 0.5),
exclaim: clamp01(exclaimPer1k / 12),
shortSentence: clamp01((shortSentenceRatio - 0.2) / 0.6),
conflict: clamp01(conflictPer1k / 30),
paragraph: paragraphs.length? clamp01((120 - avgParagraphWords) / 100): 0
};
const w = resolveWeights(options);
const weighted = norm.dialogue * w.dialogue + norm.exclaim * w.exclaim +
norm.shortSentence * w.shortSentence + norm.conflict * w.conflict +
norm.paragraph * w.paragraph;
const score = Math.round(clamp01(weighted) * 100);

return {
score,
level: levelOf(score),
words,
factors: {
dialogueRatio: round4(dialogueRatio),
exclaimPer1k: round2(exclaimPer1k),
shortSentenceRatio: round4(shortSentenceRatio),
conflictPer1k: round2(conflictPer1k),
avgParagraphWords: Math.round(avgParagraphWords * 10) / 10
}
};
}

/* ================= 2. 全书节奏曲线 =================
* options: { calmRun=3, climaxRun=3, recentWindow=5, weights}（weights 透传 chapterTension）
* issues 每条带 chapterIndex 便于跳章；区间类另带 fromIndex/toIndex（原章节下标）
* 与 length（连续章数，按未删章序列计）。
* - calm-run：连续平缓 ≥ calmRun 章（每段连续区间只报一条）。
* - climax-run：连续高潮 ≥ climaxRun 章。
* - no-tension-recent：未删章 ≥ recentWindow 且最近 recentWindow 章无「紧张」及以上；
* 章数不足窗口时不报（开篇问题由 slow-opening / calm-run 覆盖，避免重复打扰）。
* - slow-opening：开篇 3 章（未删序列前三章）全平缓；不足 3 章不报。
*/
function rhythmCurve(chapters, options) {
const opts = isObj(options)? options: {};
const calmRun = clampInt(opts.calmRun, 3, 2, 1000);
const climaxRun = clampInt(opts.climaxRun, 3, 2, 1000);
const recentWindow = clampInt(opts.recentWindow, 5, 1, 1000);

const active = activeChapters(chapters);
const series = active.map(a => {
const t = chapterTension(a.chapter, opts);
return {
chapterIndex: a.chapterIndex,
chapterTitle: a.title,
words: t.words,
score: t.score,
level: t.level,
factors: t.factors
};
});

let peak = null;
let calmCount = 0, climaxCount = 0, scoreSum = 0;
for (const s of series) {
scoreSum += s.score;
if (s.level === "平缓") calmCount++;
if (s.level === "高潮") climaxCount++;
if (!peak || s.score > peak.score) peak = { chapterIndex: s.chapterIndex, score: s.score};
}
const summary = {
totalChapters: series.length,
avgScore: series.length? Math.round(scoreSum / series.length * 10) / 10: 0,
peak,
calmCount,
climaxCount
};

const issues = [];
// 连续同档区间检出（平缓 / 高潮共用）。
function runsOf(level, minRun, make) {
let start = -1;
for (let i = 0; i <= series.length; i++) {
const hit = i < series.length && series[i].level === level;
if (hit && start < 0) start = i;
if (!hit && start >= 0) {
if (i - start >= minRun) issues.push(make(start, i - 1));
start = -1;
}
}
}
runsOf("平缓", calmRun, (from, to) => ({
type: "calm-run",
chapterIndex: series[from].chapterIndex,
fromIndex: series[from].chapterIndex,
toIndex: series[to].chapterIndex,
length: to - from + 1,
message: "连续 " + (to - from + 1) + " 章节奏平缓（第 " + (series[from].chapterIndex + 1) +
"–" + (series[to].chapterIndex + 1) + " 章），读者容易弃书。可提前埋入冲突或悬念、" +
"把日常段落合并压缩，或在其中一章章末加钩子把张力拉起来。"
}));
runsOf("高潮", climaxRun, (from, to) => ({
type: "climax-run",
chapterIndex: series[from].chapterIndex,
fromIndex: series[from].chapterIndex,
toIndex: series[to].chapterIndex,
length: to - from + 1,
message: "连续 " + (to - from + 1) + " 章都是高潮强度（第 " + (series[from].chapterIndex + 1) +
"–" + (series[to].chapterIndex + 1) + " 章），高潮连发会让读者疲劳、爽点贬值。" +
"建议在中间插入一章喘息 / 善后 / 情感沉淀，或把部分高潮拆开错峰。"
}));

if (series.length >= recentWindow) {
const recent = series.slice(-recentWindow);
const hasTension = recent.some(s => s.level === "紧张" || s.level === "高潮");
if (!hasTension) {
issues.push({
type: "no-tension-recent",
chapterIndex: recent[recent.length - 1].chapterIndex,
fromIndex: recent[0].chapterIndex,
toIndex: recent[recent.length - 1].chapterIndex,
length: recentWindow,
message: "最近 " + recentWindow + " 章没有一章达到紧张强度，追读动力在流失。" +
"建议尽快安排一次正面交锋、危机逼近或重要真相揭晓，把节奏重新顶上去。"
});
}
}

if (series.length >= 3 && series.slice(0, 3).every(s => s.level === "平缓")) {
issues.push({
type: "slow-opening",
chapterIndex: series[0].chapterIndex,
fromIndex: series[0].chapterIndex,
toIndex: series[2].chapterIndex,
length: 3,
message: "开篇 3 章全是平缓节奏，钩子偏弱，新读者很难留下来。建议把冲突 / 悬念 / " +
"主角困境提前到第一章，背景交代拆散到后续章节里边走边补。"
});
}

return { chapters: series, summary, issues};
}

/* ================= 3. 词条提取（全部设定类型 + 别名归一） =================
* options: { minNameLength=2} 太短的词条默认忽略防误报（如单字「剑」）。
* 主名轻清洗：去首尾括号/书名号/引号、去「人物：」式标签前缀、去尾部「设定卡/设定/介绍」。
* 含句读或超长（>20 字）的候选视为不是词条名，丢弃。
*/
const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
const TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

function cleanTermName(raw, minLen) {
let s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/^[「『《\]）)”"']+$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
const parts = s.split(/[:：]/);
const left = parts[0].trim(), right = parts.slice(1).join("：").trim();
// 「人物：沈青」取右边；「沈青：女主」取左边（同 story-tools 冒号口径的简化版）。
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

function extractTerms(notes, options) {
const opts = isObj(options)? options: {};
const minLen = clampInt(opts.minNameLength, 2, 1, 20);
const list = Array.isArray(notes)? notes: [];
const terms = [];
const byName = new Map();

for (const note of list) {
if (!isObj(note)) continue;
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
const aliases = [];
for (const raw of rawAliases) {
const a = cleanTermName(raw, minLen);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
}
const existing = byName.get(name);
if (existing) { // 同名卡合并，别名并集
for (const a of aliases) if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);
existing.noteIds.push(note.id!= null? note.id: null);
} else {
const term = {
noteId: note.id!= null? note.id: null,
noteIds: [note.id!= null? note.id: null],
name,
type: asText(note.type).trim() || "未分类",
aliases,
order: terms.length
};
byName.set(name, term);
terms.push(term);
}
}

// 别名冲突：与他人主名冲突以主名为准；重复别名只保留先出现者（schedule-tools 口径）。
const claimed = new Set(terms.map(t => t.name));
for (const term of terms) {
term.aliases = term.aliases.filter(a => {
if (claimed.has(a)) return false;
claimed.add(a);
return true;
});
term.names = [term.name].concat(term.aliases);
}
return terms;
}

// 在一段正文里数各词条提及：全部名字长词优先遮罩，别名计入主词条。
// 返回 Map<term, { count, matchedNames:Set}>。
function countTermsInText(text, terms) {
const result = new Map(terms.map(t => [t, { count: 0, matchedNames: new Set()}]));
if (!text ||!terms.length) return result;
const flat = [];
for (const term of terms) for (const name of term.names) flat.push({ name, term});
flat.sort((a, b) => b.name.length - a.name.length || a.term.order - b.term.order);
let masked = text;
for (const { name, term} of flat) {
let idx = masked.indexOf(name);
if (idx < 0) continue;
const chars = masked.split("");
const entry = result.get(term);
while (idx >= 0) {
entry.count++;
entry.matchedNames.add(name);
for (let i = idx; i < idx + name.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(name, idx + name.length);
}
masked = chars.join("");
}
return result;
}

/* ================= 4. 本章提及速查 =================
* content 可传正文字符串或章节对象；options: { limit=20, minNameLength=2}
* 只返回 count>0，按 count 降序（同数按设定卡顺序）。
*/
function chapterMentions(content, notes, options) {
const opts = isObj(options)? options: {};
const limit = clampInt(opts.limit, 20, 0, 100000);
const terms = extractTerms(notes, opts);
const counts = countTermsInText(contentOf(content), terms);
const out = [];
for (const term of terms) {
const entry = counts.get(term);
if (!entry || entry.count <= 0) continue;
out.push({
noteId: term.noteId,
name: term.name,
type: term.type,
aliases: term.aliases.slice(),
count: entry.count,
// 命中的名字按「主名在前、别名按卡内顺序」排列，便于 UI 展示。
matchedNames: term.names.filter(n => entry.matchedNames.has(n)),
_order: term.order
});
}
out.sort((a, b) => b.count - a.count || a._order - b._order);
return out.slice(0, limit).map(({ _order,...rest}) => rest);
}

/* ================= 5. 全书词条出场索引 =================
* 覆盖全部设定类型 + 别名归一；回收站章节不计。
* dormantChapters（沉睡章数）= 末次出现之后还有多少未删章没再出现；
* 从未出现的词条 first/last 为 null，dormantChapters = 未删章总数（全程沉睡）。
* 全部词条都返回（包括 0 次），按总次数降序（同数按出现章节数、再按设定卡顺序）。
*/
function mentionIndex(chapters, notes, options) {
const opts = isObj(options)? options: {};
const terms = extractTerms(notes, opts);
const active = activeChapters(chapters);
const perChapter = active.map(a => countTermsInText(a.content, terms));

const out = terms.map(term => {
let totalCount = 0, firstPos = -1, lastPos = -1;
const mentionsByChapter = [];
perChapter.forEach((counts, pos) => {
const entry = counts.get(term);
const count = entry? entry.count: 0;
if (count <= 0) return;
totalCount += count;
if (firstPos < 0) firstPos = pos;
lastPos = pos;
mentionsByChapter.push({
chapterIndex: active[pos].chapterIndex,
chapterTitle: active[pos].title,
count
});
});
return {
noteId: term.noteId,
name: term.name,
type: term.type,
aliases: term.aliases.slice(),
totalCount,
chaptersPresent: mentionsByChapter.length,
firstChapterIndex: firstPos >= 0? active[firstPos].chapterIndex: null,
firstChapterTitle: firstPos >= 0? active[firstPos].title: null,
lastChapterIndex: lastPos >= 0? active[lastPos].chapterIndex: null,
lastChapterTitle: lastPos >= 0? active[lastPos].title: null,
dormantChapters: lastPos >= 0? active.length - 1 - lastPos: active.length,
mentionsByChapter,
_order: term.order
};
});
out.sort((a, b) => b.totalCount - a.totalCount ||
b.chaptersPresent - a.chaptersPresent || a._order - b._order);
return out.map(({ _order,...rest}) => rest);
}

return {
chapterTension,
rhythmCurve,
chapterMentions,
mentionIndex,
extractTerms,
CONFLICT_WORDS,
DEFAULT_WEIGHTS,
TENSION_LEVELS
};
});
