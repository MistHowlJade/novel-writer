"use strict";
/*
* 墨间 · 句段分布统计与章节衔接纯函数模块（sentence-tools）
* 浏览器中挂到 window.MojianSentenceTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools 模块。所有函数只读入参，
* 不修改入参；非法入参一律容忍（按空数据处理），不抛错。文案为简体中文。
*
* 约定（与 app 其它模块一致）：
* - 已删章节 = chapter.trashed 为真值，一律排除；chapterIndex 始终是原 chapters
* 数组下标，方便 UI 跳章定位。chapters 也容忍传整本书对象（取其.chapters）；
* notes 容忍数组或 { notes: [...]}，chapterSeams 未传 notes 时尝试取
* chapters.notes（整本书对象）。
* - 字数口径与 core.js 一致：去掉全部空白后的字符数（words）。
* - 人物卡 = notes 中 type 为「人物」（兼容「角色」）的卡；别名口径同
* cast-tools / rhythm-tools：标题以「/／|」分隔时第一段为主名、其余为别名，
* 卡内正文「别名：晚晚、小晚」一行（又称/外号/昵称同等对待）拆出别名；
* 另容忍卡上的 name / aliases / alias 字段。
*
* 与 proofread-tools 的分工（不重复校对）：
* proofread-tools 是逐处校对：错别字式重复、标点规范、引号配对、重复段落，
* 以及「无标点停顿的超长片段」（默认 120 字）和超长段（默认 800 字）的单点提醒。
* 本模块不做这些逐字校对，而是做全书层面的句长/段长分布统计与节奏体检
* （分桶、平均/中位数、逗号连排、连续短句/短段等 proofread 没有的模式），
* 以及相邻章节之间的衔接检查（重复衔接、未收句、悬念跳时间、人物断档、
* 连接词开头）。两边阈值口径不同（本模块超长句默认 80 字按整句计、
* 超长段默认 500 字），UI 集成时可只取一边的同类提醒，避免双报。
*
* API：
* splitSentences(content) -> [{ text, startOffset, endOffset, words}]
* text 恒等于 content.slice(startOffset, endOffset)；words 为去空白字符数。
* splitParagraphs(content) -> [{ text, startOffset, endOffset, words}]（附带导出）
* 段落 = 非空行（网文一段一行，同 proofread-tools 口径）。
* sentenceStats(chapters, options?) -> { summary, sentenceDistribution,
* paragraphDistribution, issues, hints, truncated, totalIssues}
* chapterSeams(chapters, notes?, options?) -> { seams, summary, hints}
* sentenceReportText(stats, title?) / seamReportText(seams, title?) -> 纯文本报告
*
* ---- splitSentences 拆句口径 ----
* 句末标点：中文 。！？； 与英文.!?;（分号视为一句结束）。
* - 省略号整段不断开：…… / … /...... /... /.. 均为一个句末标记；
* 「？！」「！？」等连续句末标点合并为同一句的结尾。
* - 小数点不断句：数字之间的.（如 3.14、1,000.5）不算句末；
* 英文缩写（如 Mr.）不做特殊处理，会在此断句（中文小说场景可接受）。
* - 引号等闭合符号跟随句末标点：。” / ？」 / 。） 中的闭合符号
* （”’」』》〉】）)] " '）并入本句；闭合符号后若再跟句末标点也一并并入。
* - 换行是段落边界：无句末标点的行尾也断句；文末无标点的尾句照常返回。
* - 句首/句尾空白不计入 text（offset 指向首个/末个非空白字符之后）；
* 纯标点片段（如单独成行的 ***、……）也会作为一句返回，统计时再过滤。
*
* ---- sentenceStats 口径 ----
* 统计对象为未删章中含文字/数字的句子与段落（纯标点/分隔行不计入分布，
* 且会打断连续短句/短段的计数）。分布默认分桶：
* 句长 ≤10 / 11-20 / 21-30 / 31-50 / 51-80 / 81-120 / >120；
* 段长 ≤30 / 31-100 / 101-200 / 201-350 / 351-500 / 501-800 / >800；
* options.sentenceBuckets / paragraphBuckets 可传边界数组自定义。
* issues 五类（每条带 chapterIndex / chapterTitle / offset / excerpt /
* type / label / severity / message / suggestion，offset 为章内字符偏移）：
* - long-sentence 超长句：整句字数 > options.longSentence（默认 80）；
* >120 字 severity=high，其余 medium。
* - comma-run 逗号连排：一句内逗号（，与英文逗号，千分位除外）
* >= options.commaRun（默认 6），且句内无句号分隔（句末句号不算，
* 否则以句号结尾的连排句永远检不出）；>=10 个逗号为 high，其余 medium。
* - long-paragraph 超长段：段字数 > options.longParagraph（默认 500）；
* >1000 字 high，其余 medium。
* - short-sentence-run 连续短句：同一章内连续 >= options.shortSentenceRun
* （默认 5）句、每句 <= options.shortSentenceWords（默认 10）字，
* 每个极大连续段报一条，severity=low。
* - short-paragraph-run 连续短段：同一章内连续 >= options.shortParagraphRun
* （默认 5）段、每段 <= options.shortParagraphWords（默认 30）字，
* 每个极大连续段报一条，severity=low。
* issues 按 chapterIndex、offset 排序，上限 options.maxIssues（默认 200），
* 超出时 truncated=true（顶层与 summary 内均标注），totalIssues 为截断前总数。
*
* ---- chapterSeams 口径 ----
* 未删章中内容非空的章节按原顺序逐对检查相邻衔接；空章（字数为 0）跳过，
* 故一对衔接可能跨过空章（fromIndex/toIndex 为原下标，可见间隔），
* 空章清单在 summary.emptyChapters 标注。每对返回
* { fromIndex, toIndex, fromTitle, toTitle, issues, tailPreview, headPreview}，
* issues 每条 { type, label, severity, message, suggestion,...}：
* - duplicate-seam 重复衔接：上章结尾窗口与下章开头窗口（各取归一化后
* options.seamWindowChars 默认 300 字，归一化 = 去空白标点符号、转小写）
* 的最长公共子串 >= options.duplicateMinChars（默认 20）字；
* >=40 字 high，其余 medium。只看首尾窗口，全文重复段落归 proofread-tools。
* - unfinished-sentence 上章未收句：上章结尾（剥掉尾随闭合符号后）无句末
* 标点，或以逗号/顿号/冒号结尾；以省略号（……/...）或破折号（——）
* 结尾视为有意悬念，不报。
* - suspense-time-jump 悬念后跳时间：上章结尾窗口（末段或末 160 字）含
* 疑问/悬念标记（？或突然/就在这时/话音未落等词表），且下章开头窗口
* （首段或首 160 字）含时间跳跃词（三天后/翌日/一个月后/转眼等词表，
* 含「数字+时间单位+后」模式）。悬念未解先跳时间，读者易断片。
* - character-dropout 人物断档（启发式）：人物（主名或别名）出现在上章
* 结尾窗口（末段或末 options.tailChars 默认 300 字），下章全章未出现，
* 且上章结尾场景未收。场景未收的启发式判定：结尾未收句、含悬念标记、
* 以对话引号收尾、或含进行中标记（正在/正要/话音未落/只见等）任一成立；
* 正常收束的章尾人物下章不出场不报（换视角/换场景很常见）。
* options.sceneUnclosedOnly=false 时放宽为只要结尾出现、下章缺席即报。
* 每名断档人物报一条，severity=low。
* - connective-opening 连接词开头：下章正文（剥掉首部空白与开引号）以
* 然而/但是/于是/接着/然后等连接词开头，severity=low；
* options.checkConnectiveOpening=false 可关（别名 connectiveOpening）。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianSentenceTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 通用小工具
* ================================================================ */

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
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function round1(n) { return Math.round(n * 10) / 10;}
function round2(n) { return Math.round(n * 100) / 100;}
function round4(n) { return Math.round(n * 10000) / 10000;}
function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim();}
function excerptOf(text, max) {
const s = oneLine(text);
const limit = max || 90;
return s.length > limit? s.slice(0, limit) + "…": s;
}
function pct(rate) {
const p = round1((Number(rate) || 0) * 100);
return (p % 1 === 0? String(Math.round(p)): String(p)) + "%";
}
// 含文字或数字才算有实义（纯标点/分隔行 ***、…… 不计入统计）。
function hasSubstance(text) { return /[\p{L}\p{N}]/u.test(text);}

function chapterList(input) {
if (Array.isArray(input)) return input;
if (isObj(input) && Array.isArray(input.chapters)) return input.chapters;
return [];
}
function noteList(notes) {
if (Array.isArray(notes)) return notes;
if (isObj(notes) && Array.isArray(notes.notes)) return notes.notes;
return [];
}
// 未删章节（保留原下标）；容忍字符串条目按正文处理，非对象/非字符串跳过。
function activeChapters(input) {
const out = [];
let trashedCount = 0;
chapterList(input).forEach((ch, i) => {
if (typeof ch === "string") {
out.push({ chapterIndex: i, title: "第" + (i + 1) + "章", content: ch});
return;
}
if (!isObj(ch)) return;
if (ch.trashed) { trashedCount++; return;}
out.push({
chapterIndex: i,
title: asText(ch.title).trim() || ("第" + (i + 1) + "章"),
content: asText(ch.content),
});
});
return { chapters: out, trashedCount};
}

const DEFAULT_OPTIONS = {
longSentence: 80,
longSentenceHigh: 120,
commaRun: 6,
longParagraph: 500,
shortSentenceWords: 10,
shortSentenceRun: 5,
shortParagraphWords: 30,
shortParagraphRun: 5,
maxIssues: 200,
seamWindowChars: 300,
duplicateMinChars: 20,
tailChars: 300,
checkConnectiveOpening: true,
sceneUnclosedOnly: true,
};

/* ================================================================
* 1. 拆句 / 分段
* ================================================================ */

const TERMINATORS = new Set(["。", "！", "？", "；", ".", "!", "?", ";"]);
const CLOSERS = new Set(["”", "’", "」", "』", "》", "〉", "】", "）", ")", "]", '"', "'"]);
const ELLIPSIS_CHARS = new Set(["…", "‥"]);

function isDigit(ch) { return!!ch && ch >= "0" && ch <= "9";}

// 从 i 处消费一整段句末标记（含省略号整段、连续句末标点、跟随的闭合符号），
// 返回句末之后的下标；若 i 处不是句末标记返回 -1。
function consumeSentenceEnd(s, i) {
const ch = s[i];
let j = i;
if (ELLIPSIS_CHARS.has(ch)) {
// …… / … 整段；其后若紧跟. 也并入（如 ….. 的混写）。
while (j < s.length && (ELLIPSIS_CHARS.has(s[j]) || s[j] === ".")) j++;
} else if (ch === ".") {
// 小数点不断句：3.14
if (isDigit(s[i - 1]) && isDigit(s[i + 1])) return -1;
//...... /... /.. 省略号整段；单个. 为英文句号。
while (j < s.length && s[j] === ".") j++;
} else if (TERMINATORS.has(ch)) {
j++;
} else {
return -1;
}
// 连续句末标点（？！、。。）与跟随的闭合符号（。”、？」）交替并入本句。
for (;;) {
let advanced = false;
while (j < s.length && CLOSERS.has(s[j])) { j++; advanced = true;}
while (j < s.length) {
const c = s[j];
if (ELLIPSIS_CHARS.has(c)) {
while (j < s.length && (ELLIPSIS_CHARS.has(s[j]) || s[j] === ".")) j++;
advanced = true;
} else if (c === "." &&!(isDigit(s[j - 1]) && isDigit(s[j + 1]))) {
while (j < s.length && s[j] === ".") j++;
advanced = true;
} else if (TERMINATORS.has(c)) {
j++;
advanced = true;
} else break;
}
if (!advanced) break;
}
return j;
}

/**
* 拆句。返回 [{ text, startOffset, endOffset, words}]，
* text === content.slice(startOffset, endOffset)。
*/
function splitSentences(content) {
const s = typeof content === "string"? content: asText(content);
const out = [];
const n = s.length;
let i = 0;
const skipBlank = () => { while (i < n && /\s/.test(s[i])) i++;};
skipBlank();
let start = i;
while (i < n) {
const ch = s[i];
if (ch === "\n" || ch === "\r") {
// 段落边界断句：行尾无标点也成句（句尾空白不计入）。
let end = i;
while (end > start && /\s/.test(s[end - 1])) end--;
if (end > start) {
const text = s.slice(start, end);
out.push({ text, startOffset: start, endOffset: end, words: wordCount(text)});
}
i++;
skipBlank();
start = i;
continue;
}
const end = consumeSentenceEnd(s, i);
if (end > i) {
const text = s.slice(start, end);
out.push({ text, startOffset: start, endOffset: end, words: wordCount(text)});
i = end;
skipBlank();
start = i;
continue;
}
i++;
}
// 无句末标点的尾句。
let end = n;
while (end > start && /\s/.test(s[end - 1])) end--;
if (end > start) {
const text = s.slice(start, end);
out.push({ text, startOffset: start, endOffset: end, words: wordCount(text)});
}
return out;
}

/** 分段：非空行即一段（网文一段一行），offset 与原文切片一致。 */
function splitParagraphs(content) {
const s = typeof content === "string"? content: asText(content);
const out = [];
const re = /[^\r\n]+/g;
let m;
while ((m = re.exec(s))!== null) {
const raw = m[0];
const lead = raw.length - raw.trimStart().length;
const text = raw.trim();
if (!text) continue;
const startOffset = m.index + lead;
out.push({
text,
startOffset,
endOffset: startOffset + text.length,
words: wordCount(text),
});
}
return out;
}

/* ================================================================
* 2. 句段体检 sentenceStats
* ================================================================ */

const SENTENCE_BUCKET_BOUNDS = [10, 20, 30, 50, 80, 120];
const PARAGRAPH_BUCKET_BOUNDS = [30, 100, 200, 350, 500, 800];

function normalizeBounds(raw, fallback) {
if (!Array.isArray(raw)) return fallback.slice();
const bounds = [];
raw.forEach((v) => {
const n = Math.floor(Number(v));
if (Number.isFinite(n) && n > 0 && bounds.indexOf(n) < 0) bounds.push(n);
});
bounds.sort((a, b) => a - b);
return bounds.length? bounds: fallback.slice();
}

function distribution(lengths, bounds) {
const buckets = [];
let min = 1;
bounds.forEach((bound) => {
buckets.push({ label: min === 1? "≤" + bound + "字": min + "-" + bound + "字", min, max: bound, count: 0});
min = bound + 1;
});
buckets.push({ label: ">" + bounds[bounds.length - 1] + "字", min, max: null, count: 0});
lengths.forEach((len) => {
for (const b of buckets) {
if (b.max == null || len <= b.max) { b.count++; break;}
}
});
const total = lengths.length;
buckets.forEach((b) => {
b.ratio = total? round4(b.count / total): 0;
b.percent = total? round1((b.count / total) * 100): 0;
});
return buckets;
}

function lengthStats(lengths) {
if (!lengths.length) return { count: 0, average: 0, median: 0, min: 0, max: 0};
const sorted = lengths.slice().sort((a, b) => a - b);
const sum = sorted.reduce((a, b) => a + b, 0);
const mid = Math.floor(sorted.length / 2);
const median = sorted.length % 2? sorted[mid]: (sorted[mid - 1] + sorted[mid]) / 2;
return {
count: sorted.length,
average: round2(sum / sorted.length),
median: round2(median),
min: sorted[0],
max: sorted[sorted.length - 1],
};
}

// 一句内逗号数：中文逗号 + 英文逗号（千分位 1,000 不算）。
function commaCount(text) {
let count = 0;
for (let i = 0; i < text.length; i++) {
if (text[i] === "，") count++;
else if (text[i] === "," &&!(isDigit(text[i - 1]) && isDigit(text[i + 1]))) count++;
}
return count;
}

function sentenceStats(chapters, options) {
const opts = isObj(options)? options: {};
const longSentence = clampInt(opts.longSentence, DEFAULT_OPTIONS.longSentence, 1, 100000);
const longSentenceHigh = clampInt(opts.longSentenceHigh, DEFAULT_OPTIONS.longSentenceHigh, 1, 100000);
const commaRun = clampInt(opts.commaRun, DEFAULT_OPTIONS.commaRun, 1, 1000);
const longParagraph = clampInt(opts.longParagraph, DEFAULT_OPTIONS.longParagraph, 1, 1000000);
const shortSentenceWords = clampInt(opts.shortSentenceWords, DEFAULT_OPTIONS.shortSentenceWords, 1, 100000);
const shortSentenceRun = clampInt(opts.shortSentenceRun, DEFAULT_OPTIONS.shortSentenceRun, 2, 1000);
const shortParagraphWords = clampInt(opts.shortParagraphWords, DEFAULT_OPTIONS.shortParagraphWords, 1, 100000);
const shortParagraphRun = clampInt(opts.shortParagraphRun, DEFAULT_OPTIONS.shortParagraphRun, 2, 1000);
const maxIssues = clampInt(opts.maxIssues, DEFAULT_OPTIONS.maxIssues, 0, 100000);

const { chapters: active, trashedCount} = activeChapters(chapters);
const sentenceLengths = [];
const paragraphLengths = [];
const issues = [];
let totalWords = 0;
let emptyChapterCount = 0;

const pushIssue = (ch, type, label, severity, offset, endOffset, excerpt, message, suggestion, extra) => {
const issue = {
type, label, severity,
chapterIndex: ch.chapterIndex,
chapterTitle: ch.title,
offset,
index: offset,
endOffset,
length: Math.max(0, endOffset - offset),
excerpt,
message,
suggestion: suggestion || "",
};
if (extra) Object.assign(issue, extra);
issues.push(issue);
};

active.forEach((ch) => {
const words = wordCount(ch.content);
totalWords += words;
if (!words) { emptyChapterCount++; return;}

const sentences = splitSentences(ch.content);
let shortRun = []; // 当前连续短句（元素为句子对象）
const flushShortSentences = () => {
if (shortRun.length >= shortSentenceRun) {
const first = shortRun[0];
const last = shortRun[shortRun.length - 1];
pushIssue(ch, "short-sentence-run", "连续短句", "low",
first.startOffset, last.endOffset,
excerptOf(shortRun.map((s) => s.text).join("")),
"连续 " + shortRun.length + " 句短句（每句 ≤" + shortSentenceWords + " 字），节奏可能过碎。",
"适当合并短句，或确认是刻意的快节奏/对话段落。",
{ count: shortRun.length, words: shortRun.reduce((a, s) => a + s.words, 0)});
}
shortRun = [];
};
sentences.forEach((sentence) => {
if (!hasSubstance(sentence.text)) { flushShortSentences(); return;}
sentenceLengths.push(sentence.words);
if (sentence.words > longSentence) {
pushIssue(ch, "long-sentence", "超长句",
sentence.words > longSentenceHigh? "high": "medium",
sentence.startOffset, sentence.endOffset, excerptOf(sentence.text),
"句子过长（" + sentence.words + " 字，超过 " + longSentence + " 字" +
(sentence.words > longSentenceHigh? "，且超过 " + longSentenceHigh + " 字": "") + "）。",
"在语义转折处拆句，或改用分号/句号断开。",
{ words: sentence.words});
}
const commas = commaCount(sentence.text);
// 句内无句号分隔：拆句已保证句内无 。（句末句号不算），
// 英文句号仅小数点可能留在句内，不构成断句。
if (commas >= commaRun) {
pushIssue(ch, "comma-run", "逗号连排", commas >= 10? "high": "medium",
sentence.startOffset, sentence.endOffset, excerptOf(sentence.text),
"一句内连排 " + commas + " 个逗号且无句号分隔（阈值 " + commaRun + " 个），读起来喘不过气。",
"把其中几处逗号改成句号或分号，分层断句。",
{ words: sentence.words, commaCount: commas});
}
if (sentence.words <= shortSentenceWords) shortRun.push(sentence);
else flushShortSentences();
});
flushShortSentences();

const paragraphs = splitParagraphs(ch.content);
let shortParaRun = [];
const flushShortParagraphs = () => {
if (shortParaRun.length >= shortParagraphRun) {
const first = shortParaRun[0];
const last = shortParaRun[shortParaRun.length - 1];
pushIssue(ch, "short-paragraph-run", "连续短段", "low",
first.startOffset, last.endOffset,
excerptOf(shortParaRun.map((p) => p.text).join(" / ")),
"连续 " + shortParaRun.length + " 段短段（每段 ≤" + shortParagraphWords + " 字），版面可能过碎。",
"适当合并相邻短段，或确认是刻意的留白/对话排版。",
{ count: shortParaRun.length, words: shortParaRun.reduce((a, p) => a + p.words, 0)});
}
shortParaRun = [];
};
paragraphs.forEach((para) => {
if (!hasSubstance(para.text)) { flushShortParagraphs(); return;}
paragraphLengths.push(para.words);
if (para.words > longParagraph) {
pushIssue(ch, "long-paragraph", "超长段", para.words > 1000? "high": "medium",
para.startOffset, para.endOffset, excerptOf(para.text),
"段落过长（" + para.words + " 字，超过 " + longParagraph + " 字）。",
"在场景、视角或语气转折处分段。",
{ words: para.words});
}
if (para.words <= shortParagraphWords) shortParaRun.push(para);
else flushShortParagraphs();
});
flushShortParagraphs();
});

issues.sort((a, b) =>
(a.chapterIndex - b.chapterIndex) ||
(a.offset - b.offset) ||
(a.type < b.type? -1: a.type > b.type? 1: 0));
const totalIssues = issues.length;
const truncated = totalIssues > maxIssues;
const returned = truncated? issues.slice(0, maxIssues): issues;

const sStats = lengthStats(sentenceLengths);
const pStats = lengthStats(paragraphLengths);
const byType = {};
const bySeverity = { high: 0, medium: 0, low: 0};
issues.forEach((issue) => {
byType[issue.type] = (byType[issue.type] || 0) + 1;
if (Object.prototype.hasOwnProperty.call(bySeverity, issue.severity)) bySeverity[issue.severity]++;
});

const summary = {
chapterCount: active.length,
activeChapterCount: active.length,
trashedChapterCount: trashedCount,
emptyChapterCount,
totalWords,
sentenceCount: sStats.count,
paragraphCount: pStats.count,
averageSentenceWords: sStats.average,
medianSentenceWords: sStats.median,
minSentenceWords: sStats.min,
maxSentenceWords: sStats.max,
averageParagraphWords: pStats.average,
medianParagraphWords: pStats.median,
minParagraphWords: pStats.min,
maxParagraphWords: pStats.max,
issueCount: totalIssues,
returnedIssueCount: returned.length,
truncated,
byType,
bySeverity,
};

const hints = [];
if (!sStats.count) {
hints.push("暂无可统计的正文（章节为空或都在回收站），先写几章再来看句段分布。");
} else {
if (sStats.average > 35) hints.push("平均句长 " + sStats.average + " 字偏长，长句多时读者容易跟丢主语，可适当拆句。");
else if (sStats.average < 12) hints.push("平均句长 " + sStats.average + " 字偏短，节奏快但信息密度低，可适当合并短句。");
else hints.push("平均句长 " + sStats.average + " 字、中位数 " + sStats.median + " 字，句长整体在常见区间。");
if (byType["long-sentence"]) hints.push("有 " + byType["long-sentence"] + " 句超过 " + longSentence + " 字，优先处理标 high 的超长句。");
if (byType["comma-run"]) hints.push("有 " + byType["comma-run"] + " 句逗号连排，把部分逗号换成句号能明显改善呼吸感。");
if (byType["long-paragraph"]) hints.push("有 " + byType["long-paragraph"] + " 段超过 " + longParagraph + " 字，手机端阅读时是一大堵墙，建议分段。");
if (byType["short-sentence-run"] || byType["short-paragraph-run"]) {
hints.push("存在连续短句/短段段落，确认是刻意的快节奏而非把一句话拆碎了。");
}
if (!totalIssues) hints.push("未发现超长句、逗号连排、超长段与连续短句/短段，句段节奏健康。");
if (truncated) hints.push("问题共 " + totalIssues + " 条，已截断展示前 " + returned.length + " 条（options.maxIssues）。");
}

return {
summary,
sentenceDistribution: distribution(sentenceLengths,
normalizeBounds(opts.sentenceBuckets, SENTENCE_BUCKET_BOUNDS)),
paragraphDistribution: distribution(paragraphLengths,
normalizeBounds(opts.paragraphBuckets, PARAGRAPH_BUCKET_BOUNDS)),
issues: returned,
hints,
truncated,
totalIssues,
};
}

/* ================================================================
* 3. 章节衔接 chapterSeams
* ================================================================ */

const SUSPENSE_MARKERS = [
"就在这时", "就在此时", "正在这时", "话音未落", "千钧一发", "冷不防",
"突然", "忽然", "猛地", "骤然", "猝然", "陡然", "刹那", "不料",
"谁知", "只听", "只见", "异变", "惊呼", "尖叫", "轰然", "砰",
];
const TIME_JUMP_WORDS = [
"翌日", "次日", "第二天", "数日后", "多日后", "几天后", "数月后",
"数年后", "多年后", "转眼", "一晃", "弹指", "岁月流转", "时光飞逝",
"光阴似箭", "不知不觉", "眨眼间", "片刻后", "半晌后", "良久后",
"许久后", "不久后", "之后不久",
];
const TIME_JUMP_RE =
/(?:\d+|[一二三四五六七八九十百千万两几半]+)\s*(?:个)?(?:时辰|小时|刻钟|天|日|夜|周|星期|个月|月|年)后/;
const CONNECTIVE_OPENINGS = [
"紧接着", "与此同时", "另一方面", "然而", "但是", "可是", "不过",
"于是", "接着", "然后", "随后", "因此", "所以", "而且", "并且",
"况且", "再说", "话说", "却说", "只不过", "可偏偏", "偏偏",
];
const ONGOING_MARKERS = [
"正在", "正要", "刚要", "话音未落", "只听", "只见", "还没", "尚未",
"未及", "来不及", "正待", "欲言又止",
];

function normalizeForCompare(text) {
return asText(text).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

// 最长公共子串（连续）；窗口各 <= 数百字，DP 足够。
function longestCommonSubstring(a, b) {
if (!a ||!b) return { text: "", length: 0};
let prev = new Array(b.length + 1).fill(0);
let best = 0;
let bestEnd = 0;
for (let i = 1; i <= a.length; i++) {
const cur = new Array(b.length + 1).fill(0);
for (let j = 1; j <= b.length; j++) {
if (a[i - 1] === b[j - 1]) {
cur[j] = prev[j - 1] + 1;
if (cur[j] > best) { best = cur[j]; bestEnd = i;}
}
}
prev = cur;
}
return { text: a.slice(bestEnd - best, bestEnd), length: best};
}

// 结尾窗口：末段与末 tailChars 字取较长者（末段过短时补足上下文）。
function tailWindow(content, tailChars) {
const trimmed = asText(content).trim();
if (!trimmed) return "";
const paras = splitParagraphs(trimmed);
const lastPara = paras.length? paras[paras.length - 1].text: "";
const byChars = trimmed.slice(-tailChars);
return lastPara.length > byChars.length? lastPara: byChars;
}
function headWindow(content, headChars) {
const trimmed = asText(content).trim();
if (!trimmed) return "";
const paras = splitParagraphs(trimmed);
const firstPara = paras.length? paras[0].text: "";
const byChars = trimmed.slice(0, headChars);
return firstPara.length > byChars.length? firstPara: byChars;
}

// 上章结尾是否未收句；省略号/破折号悬念不算。
function unfinishedEnding(content) {
let tail = asText(content).trim();
if (!tail) return null;
// 剥掉尾随闭合符号（引号/括号）再看真正的结尾字符。
while (tail && CLOSERS.has(tail[tail.length - 1])) tail = tail.slice(0, -1).trimEnd();
if (!tail) return null;
if (/(?:……|…|\.{2,}|——|—)$/.test(tail)) return null; // 有意悬念
const last = tail[tail.length - 1];
if (TERMINATORS.has(last)) return null;
return last;
}

function findMarker(text, markers) {
for (const marker of markers) {
if (text.indexOf(marker) >= 0) return marker;
}
return null;
}
function findTimeJump(text) {
const m = TIME_JUMP_RE.exec(text);
if (m) return m[0];
return findMarker(text, TIME_JUMP_WORDS);
}

/* ---- 人物卡提取（口径同 cast-tools，简化版） ---- */
const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;

function cleanName(raw) {
const s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/[（(\]]*[）)】\]]\s*$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.length < 2 || s.length > 20) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null;
if (/^\d+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

function extractCharacters(notes) {
const terms = [];
const byName = new Map();
noteList(notes).forEach((note) => {
if (!isObj(note)) return;
const type = asText(note.type).trim();
if (type!== "人物" && type!== "角色") return;
const titleParts = asText(note.title || note.name).split(/[/／|]/);
const name = cleanName(titleParts[0]);
if (!name) return;
const rawAliases = titleParts.slice(1);
const content = asText(note.content);
let m;
ALIAS_LINE_RE.lastIndex = 0;
while ((m = ALIAS_LINE_RE.exec(content))!== null) {
m[1].split(/[、，,/／|；;·\s]+/).forEach((piece) => rawAliases.push(piece));
}
[note.aliases, note.alias].forEach((raw) => {
if (Array.isArray(raw)) raw.forEach((piece) => rawAliases.push(piece));
else if (raw!= null) asText(raw).split(/[、，,/／|；;·\s]+/).forEach((piece) => rawAliases.push(piece));
});
const aliases = [];
rawAliases.forEach((raw) => {
const a = cleanName(raw);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
});
const existing = byName.get(name);
if (existing) {
aliases.forEach((a) => { if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);});
} else {
const term = { name, aliases, order: terms.length};
byName.set(name, term);
terms.push(term);
}
});
// 别名与他人主名冲突时以主名为准；重复别名只保留先出现者。
const claimed = new Set(terms.map((t) => t.name));
terms.forEach((term) => {
term.aliases = term.aliases.filter((a) => {
if (claimed.has(a)) return false;
claimed.add(a);
return true;
});
term.names = [term.name].concat(term.aliases);
});
return terms;
}

function chapterSeams(chapters, notes, options) {
// 容忍 chapterSeams(chapters, options) 的两参调用。
let opts = isObj(options)? options: {};
let notesInput = notes;
if (options == null && isObj(notes) &&!Array.isArray(notes.notes) &&
(notes.checkConnectiveOpening!== undefined || notes.connectiveOpening!== undefined ||
notes.duplicateMinChars!== undefined || notes.seamWindowChars!== undefined ||
notes.tailChars!== undefined || notes.sceneUnclosedOnly!== undefined)) {
opts = notes;
notesInput = null;
}
if (notesInput == null && isObj(chapters) && Array.isArray(chapters.notes)) {
notesInput = chapters.notes;
}
const seamWindowChars = clampInt(opts.seamWindowChars, DEFAULT_OPTIONS.seamWindowChars, 10, 100000);
const duplicateMinChars = clampInt(opts.duplicateMinChars, DEFAULT_OPTIONS.duplicateMinChars, 2, 100000);
const tailChars = clampInt(opts.tailChars, DEFAULT_OPTIONS.tailChars, 10, 100000);
let checkConnective = DEFAULT_OPTIONS.checkConnectiveOpening;
if (opts.connectiveOpening!== undefined) checkConnective =!!opts.connectiveOpening;
if (opts.checkConnectiveOpening!== undefined) checkConnective =!!opts.checkConnectiveOpening;
const sceneUnclosedOnly = opts.sceneUnclosedOnly === undefined
? DEFAULT_OPTIONS.sceneUnclosedOnly:!!opts.sceneUnclosedOnly;

const { chapters: active, trashedCount} = activeChapters(chapters);
const emptyChapters = [];
const nonEmpty = [];
active.forEach((ch) => {
if (!wordCount(ch.content)) emptyChapters.push({ chapterIndex: ch.chapterIndex, title: ch.title});
else nonEmpty.push(ch);
});
const characters = extractCharacters(notesInput);

const seams = [];
for (let k = 0; k + 1 < nonEmpty.length; k++) {
const from = nonEmpty[k];
const to = nonEmpty[k + 1];
const issues = [];
const tail = tailWindow(from.content, tailChars);
const head = headWindow(to.content, tailChars);
const push = (type, label, severity, message, suggestion, extra) => {
const issue = { type, label, severity, message, suggestion: suggestion || ""};
if (extra) Object.assign(issue, extra);
issues.push(issue);
};

// 1. 重复衔接
const tailNorm = normalizeForCompare(from.content).slice(-seamWindowChars);
const headNorm = normalizeForCompare(to.content).slice(0, seamWindowChars);
const common = longestCommonSubstring(tailNorm, headNorm);
if (common.length >= duplicateMinChars) {
push("duplicate-seam", "重复衔接", common.length >= 40? "high": "medium",
"下章开头与上章结尾有 " + common.length + " 字连续重复（归一化后）：「" +
excerptOf(common.text, 60) + "」。",
"删去下章开头的重复段，或改写为简短承接句。",
{ duplicateChars: common.length, duplicateText: common.text});
}

// 2. 上章未收句
const unfinishedChar = unfinishedEnding(from.content);
if (unfinishedChar) {
const soft = "，、：,:".indexOf(unfinishedChar) >= 0;
push("unfinished-sentence", "上章未收句", soft? "medium": "high",
"上章结尾未收句（以「" + unfinishedChar + "」结尾，无句末标点），像是没写完就断章。",
"补上句末标点收束，或改用省略号/破折号做有意悬念。",
{ endingChar: unfinishedChar});
}

// 3. 悬念后跳时间
const suspenseTail = tailWindow(from.content, 160);
const suspenseMarker = /[？?]/.test(suspenseTail)? "？": findMarker(suspenseTail, SUSPENSE_MARKERS);
const timeJump = findTimeJump(headWindow(to.content, 160));
if (suspenseMarker && timeJump) {
push("suspense-time-jump", "悬念后跳时间", "medium",
"上章结尾留有悬念（「" + suspenseMarker + "」），下章开头却跳时间（「" + timeJump + "」），悬念可能被晾凉。",
"先交代悬念的下文再跳时间，或在跳跃处补一句回扣悬念。",
{ suspenseMarker, timeJump});
}

// 4. 人物断档（启发式）
if (characters.length) {
const trimmedTail = from.content.trim();
const endsWithDialogue = /[”」』"]$/.test(trimmedTail);
const sceneUnclosed =!!unfinishedChar ||!!suspenseMarker || endsWithDialogue ||
!!findMarker(tail, ONGOING_MARKERS) ||!!findMarker(tail, SUSPENSE_MARKERS);
if (!sceneUnclosedOnly || sceneUnclosed) {
characters.forEach((term) => {
const inTail = term.names.some((name) => tail.indexOf(name) >= 0);
if (!inTail) return;
const inNext = term.names.some((name) => to.content.indexOf(name) >= 0);
if (inNext) return;
push("character-dropout", "人物断档", "low",
"「" + term.name + "」出现在上章结尾且场景未收，下章全章却未再出现，读者可能惦记其去向。",
"在下章补一句交代，或确认这是有意的视角切换/留白。",
{ character: term.name, aliases: term.aliases.slice()});
});
}
}

// 5. 连接词开头
if (checkConnective) {
const headStart = to.content.replace(/^[\s“「『《【（("']+/, "");
const connective = CONNECTIVE_OPENINGS
.slice().sort((a, b) => b.length - a.length)
.find((word) => headStart.startsWith(word));
if (connective) {
push("connective-opening", "连接词开头", "low",
"下章以连接词「" + connective + "」开头，承接感偏强、画面感偏弱。",
"可尝试直接以场景/动作/对话开头，连接词留给章内转折。",
{ connective});
}
}

seams.push({
fromIndex: from.chapterIndex,
toIndex: to.chapterIndex,
fromTitle: from.title,
toTitle: to.title,
issues,
tailPreview: excerptOf(from.content.trim().slice(-120), 90),
headPreview: excerptOf(to.content.trim().slice(0, 120), 90),
});
}

const byType = {};
const bySeverity = { high: 0, medium: 0, low: 0};
let issueCount = 0;
let seamsWithIssues = 0;
seams.forEach((seam) => {
if (seam.issues.length) seamsWithIssues++;
seam.issues.forEach((issue) => {
issueCount++;
byType[issue.type] = (byType[issue.type] || 0) + 1;
if (Object.prototype.hasOwnProperty.call(bySeverity, issue.severity)) bySeverity[issue.severity]++;
});
});

const summary = {
chapterCount: active.length,
activeChapterCount: active.length,
trashedChapterCount: trashedCount,
nonEmptyChapterCount: nonEmpty.length,
emptyChapterCount: emptyChapters.length,
emptyChapters,
seamCount: seams.length,
seamsWithIssues,
issueCount,
byType,
bySeverity,
};

const hints = [];
if (seams.length < 1) {
hints.push("可检查的相邻章节不足两章（空章与回收站章节已跳过），暂无衔接可查。");
} else if (!issueCount) {
hints.push("共检查 " + seams.length + " 处章节衔接，未发现重复、未收句、悬念跳时间、人物断档或连接词开头。");
} else {
hints.push("共检查 " + seams.length + " 处衔接，其中 " + seamsWithIssues + " 处有问题（共 " + issueCount + " 条）。");
if (byType["duplicate-seam"]) hints.push("有 " + byType["duplicate-seam"] + " 处下章开头与上章结尾大段重复，优先删改。");
if (byType["unfinished-sentence"]) hints.push("有 " + byType["unfinished-sentence"] + " 章结尾未收句，确认是断章悬念还是漏写标点。");
if (byType["suspense-time-jump"]) hints.push("有 " + byType["suspense-time-jump"] + " 处悬念后直接跳时间，注意回扣悬念。");
if (byType["character-dropout"]) hints.push("有 " + byType["character-dropout"] + " 名人物在章尾出现后下章断档（启发式判断），逐条确认去向。");
if (byType["connective-opening"]) hints.push("有 " + byType["connective-opening"] + " 章以连接词开头，可考虑换成场景或动作开头。");
}
if (emptyChapters.length) {
hints.push("跳过 " + emptyChapters.length + " 个空章：" +
emptyChapters.map((c) => "《" + c.title + "》").join("、") + "。");
}

return { seams, summary, hints};
}

/* ================================================================
* 4. 纯文本报告
* ================================================================ */

function distributionLines(title, buckets) {
const lines = [title];
(Array.isArray(buckets)? buckets: []).forEach((b) => {
if (!b) return;
lines.push(" " + asText(b.label) + "：" + (b.count || 0) + "（" + pct(b.ratio || 0) + "）");
});
return lines;
}

function sentenceReportText(stats, title) {
const heading = asText(title).trim() || "句段体检报告";
const lines = [heading, "=".repeat(Math.min(40, Math.max(8, heading.length * 2)))];
if (!isObj(stats) ||!isObj(stats.summary)) {
lines.push("暂无句段统计数据。");
return lines.join("\n");
}
const s = stats.summary;
lines.push("章节：" + (s.chapterCount || 0) + " 章（空章 " + (s.emptyChapterCount || 0) +
"，回收站 " + (s.trashedChapterCount || 0) + "），总字数 " + (s.totalWords || 0) + " 字");
lines.push("句子：" + (s.sentenceCount || 0) + " 句，平均 " + (s.averageSentenceWords || 0) +
" 字，中位数 " + (s.medianSentenceWords || 0) + " 字，最长 " + (s.maxSentenceWords || 0) + " 字");
lines.push("段落：" + (s.paragraphCount || 0) + " 段，平均 " + (s.averageParagraphWords || 0) +
" 字，中位数 " + (s.medianParagraphWords || 0) + " 字，最长 " + (s.maxParagraphWords || 0) + " 字");
lines.push("");
lines.push(...distributionLines("句长分布：", stats.sentenceDistribution));
lines.push(...distributionLines("段长分布：", stats.paragraphDistribution));
const issues = Array.isArray(stats.issues)? stats.issues: [];
lines.push("");
lines.push("问题：" + (s.issueCount!= null? s.issueCount: issues.length) + " 条" +
(stats.truncated || s.truncated? "（已截断展示 " + issues.length + " 条）": ""));
issues.forEach((issue, i) => {
if (!issue) return;
lines.push((i + 1) + ". [" + asText(issue.severity) + "] " + asText(issue.label || issue.type) +
"《" + asText(issue.chapterTitle) + "》@" + (issue.offset || 0) + "：" + asText(issue.message));
if (issue.excerpt) lines.push(" 摘录：" + asText(issue.excerpt));
});
const hints = Array.isArray(stats.hints)? stats.hints: [];
if (hints.length) {
lines.push("");
lines.push("提示：");
hints.forEach((hint) => lines.push("- " + asText(hint)));
}
return lines.join("\n");
}

function seamReportText(result, title) {
const heading = asText(title).trim() || "章节衔接报告";
const lines = [heading, "=".repeat(Math.min(40, Math.max(8, heading.length * 2)))];
const seams = Array.isArray(result)? result
: (isObj(result) && Array.isArray(result.seams)? result.seams: null);
if (!seams) {
lines.push("暂无章节衔接数据。");
return lines.join("\n");
}
const summary = isObj(result) && isObj(result.summary)? result.summary: null;
if (summary) {
lines.push("检查衔接：" + (summary.seamCount || 0) + " 处，有问题 " +
(summary.seamsWithIssues || 0) + " 处，共 " + (summary.issueCount || 0) + " 条" +
"（跳过空章 " + (summary.emptyChapterCount || 0) + " 个，回收站 " +
(summary.trashedChapterCount || 0) + " 章）");
lines.push("");
}
if (!seams.length) lines.push("没有可检查的相邻章节。");
seams.forEach((seam) => {
if (!seam) return;
lines.push("《" + asText(seam.fromTitle) + "》→《" + asText(seam.toTitle) + "》");
if (seam.tailPreview) lines.push(" 上章结尾：" + asText(seam.tailPreview));
if (seam.headPreview) lines.push(" 下章开头：" + asText(seam.headPreview));
const issues = Array.isArray(seam.issues)? seam.issues: [];
if (!issues.length) lines.push(" 衔接正常。");
issues.forEach((issue) => {
if (!issue) return;
lines.push(" - [" + asText(issue.severity) + "] " + asText(issue.label || issue.type) +
"：" + asText(issue.message));
if (issue.suggestion) lines.push(" 建议：" + asText(issue.suggestion));
});
});
const hints = isObj(result) && Array.isArray(result.hints)? result.hints: [];
if (hints.length) {
lines.push("");
lines.push("提示：");
hints.forEach((hint) => lines.push("- " + asText(hint)));
}
return lines.join("\n");
}

return {
splitSentences,
splitParagraphs,
sentenceStats,
chapterSeams,
sentenceReportText,
seamReportText,
DEFAULT_OPTIONS,
SUSPENSE_MARKERS: SUSPENSE_MARKERS.slice(),
TIME_JUMP_WORDS: TIME_JUMP_WORDS.slice(),
CONNECTIVE_OPENINGS: CONNECTIVE_OPENINGS.slice(),
};
});
