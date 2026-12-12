"use strict";
/*
* 墨间 · 叙事体检纯函数模块（narrative-tools）
* 浏览器中挂到 window.MojianNarrativeTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools 模块。所有函数只读入参，不修改入参；
* 非法入参一律容忍（按空数据处理），不抛错。文案为简体中文。
*
* 入参约定（与 app.js / core.js 一致）：
* chapters = [{ id?, title, content, trashed?,...}]；也容忍直接传 novel 对象（取其.chapters）。
* - 回收站章节（trashed 为真值）一律排除；chapterIndex 始终是入参数组中的原始下标，方便 UI 定位。
* - 字数口径与 core.wordCount 一致：去掉全部空白后的字符数。
* - chapter-tools 已有中文数字转换，但模块间零依赖，故本模块自带简化版章号解析（见 parseChineseNumber）。
*
* API：
* povCheck(chapters, options?) 叙事视角漂移检测
* sceneCheck(chapters, options?) 场景切分体检
* titleCheck(chapters, options?) 章节标题体检
* narrativeReport(chapters, options?) 三项汇总 + hints 一句话提示
* 附带导出：stripDialogue / isSceneSeparator / parseChapterNumber / parseChineseNumber / POV_LABELS
*
* ---- povCheck 判定口径 ----
* 叙述文本 = 正文剔除引号内对话后的文本。剔除的引号对：「」『』“”‘’""''（含嵌套，迭代剥离；
* 未闭合的引号不剥离，避免误吞后文）。括号内心独白默认不剔除（括号也常是叙述旁白，
* 剔除会误伤），options.stripParenthetical=true 时剔除（）() 内内容。
* 人称计数（叙述文本内，非重叠、最长优先）：
* 第一人称 我们/咱们/我/咱/俺；第二人称 你们/您/你；第三人称 他们/她们/它们/他/她/它。
* 误报控制：先抹掉「其他/其它/他处/他乡/他日/自我/忘我/无我/我行我素」等非代词用法再计数；
* 其余成语式误报（如「你来我往」）简单计数容忍，靠密度阈值吸收。
* 密度 = 计数 / 叙述字数 * 1000（每千字）。判定（非对称，因为第一人称叙述里提到「他」很正常，
* 而第三人称叙述里出现「我」是强信号）：
* - 章字数 < options.minWords（默认 200）-> skipped，pov='unknown'，不参与主视角与漂移判定；
* - 第一、第三计数都 < 3（且第二人称不占主导）-> 'unknown'（信号太弱）；
* - 两者都高（密度均 >= 8/千字）且计数比在 0.75~1.33 -> 'mixed'（疑似视角混杂）；
* - 第一人称计数 >= 3 且密度 >= 2.5/千字，且不满足上一条：
* 若第三人称密度 >= 第一人称 3 倍且第一人称密度 < 4 -> 'third'（偶发「我」，多为作者插话）；
* 若第三人称计数 >= 2 倍第一人称且第一人称密度 >= 4 -> 'mixed'（「我」分量已不可忽略）；
* 否则 -> 'first'；
* - 第三人称计数 >= 3 且密度 >= 2.5/千字 -> 'third'；
* - 第二人称占主导（计数 >= 5、密度 >= 5/千字且多于第一+第三）-> 'mixed'
* （pov 枚举无 'second'，以 mixed 标记并在结果里给出 secondDominant=true，仍可参与漂移检出）；
* - 其余 -> 'unknown'。
* confidence 为 0~1 置信度（由信号量与主导程度估算）。全书主视角 mainPov 按字数加权多数
* （first/third/mixed 中总字数最大者；并列或无有效章时为 null）。漂移章 driftChapters =
* mainPov 为 first/third 时，pov 与之不一致、非 unknown 且 confidence >= options.minConfidence
* （默认 0.5）的章；mainPov 为 mixed 视为全书本就多视角，不报漂移。
*
* ---- sceneCheck 分隔符口径 ----
* 单独成行（整行 trim 后）命中以下任一即为场景分隔行：
* - 纯符号行：由 * - — – · •. ~ = # _ ※ ☆ ★ ◆ ◇ ○ ● × ＊ － 等符号与空格组成，
* 符号个数 >= 3（如 ***、* * *、---、———、· · ·、※※※、###、===、~~~、……）；
* 例外：——（双破折号）单独成行也算分隔。
* - 场景标记行：方括号/圆括号包裹的场景、转场类标记（如 [场景]、（场景切换）、全角方括号的场景二）；
* （括号内以 场景/转场/场次/切换/scene 开头，或为「第X幕/场」）。
* 空行本身不算分隔（段落间隔太常见）；「空行 + 分隔符」自然被分隔行识别覆盖。
* 连续分隔行、章首/章尾分隔行产生的空场景不计数。问题类型：
* long-chapter-no-separator 无分隔超长章（> longChapterWords 默认 6000 且场景数 <= 1）；
* long-scene 超长场景（> longSceneWords 默认 4000；与上一条同章同场景时只报上一条，避免重复）；
* fragment-scene 碎片场景（< fragmentWords 默认 100 且场景数 > 1；章首/章尾碎片 severity=low，
* 中间碎片 severity=medium）。
*
* ---- titleCheck 章号口径 ----
* 特殊章（不参与章号序列）：标题以 序章/楔子/引子/尾声/后记/番外/终章/前言/序言/卷首语/大结局
* 开头，或「第X章 番外…」副标题以特殊词开头，或「第X卷」卷标题。
* 章号解析：「第X章/节/回/话/集」（X 为阿拉伯/全角数字或中文数字，含十/百/千/万、两、廿）、
* 纯数字开头（12. / 12、/ 12: / 12 空格 / 方括号包裹数字 / 纯数字标题）、中文数字开头（十二、）、
* Chapter N。纯数字须带分隔符，避免把「2024年的夏天」误读为章号。
* 缺号只查已编号章号区间内部的跳号（默认从最小章号起；options.startNumber 可指定期望起始号），
* 分卷续写、节选导入从中间号开始不会误报整段缺失。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianNarrativeTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 通用小工具
* ================================================================ */

function asText(v) { return v == null? "": String(v);}
function isPlainObject(v) { return v!= null && typeof v === "object" &&!Array.isArray(v);}
// 与 core.js 一致的字数口径：去全部空白后计字符。
function wordCount(text) { return asText(text).replace(/\s/g, "").length;}
function clampNum(v, fallback, min, max) {
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function round2(n) { return Math.round(n * 100) / 100;}
function round4(n) { return Math.round(n * 10000) / 10000;}

// 入参容忍：数组直接用；novel 对象取.chapters；其余按空处理。
function chapterList(input) {
if (Array.isArray(input)) return input;
if (input && Array.isArray(input.chapters)) return input.chapters;
return [];
}

// 有效章节（排除回收站与非对象），保留原始下标。
function activeChapters(input) {
const out = [];
chapterList(input).forEach((ch, i) => {
if (!ch || typeof ch!== "object" || ch.trashed) return;
const rawTitle = asText(ch.title);
out.push({
chapter: ch,
chapterIndex: i,
rawTitle,
title: rawTitle.trim(),
displayTitle: rawTitle.trim() || ("第" + (i + 1) + "章"),
content: asText(ch.content)
});
});
return out;
}

/* ================================================================
* 1. 叙事视角漂移检测 povCheck
* ================================================================ */

const POV_LABELS = { first: "第一人称", third: "第三人称", mixed: "视角混杂", unknown: "无法判定"};

// 引号对（对话/引语）。迭代剥离以处理嵌套，如「他说：『我不去。』」。
const QUOTE_PAIRS = [
/「[^」]*」/g,
/『[^』]*』/g,
/“[^”]*”/g,
/‘[^’]*’/g,
/"[^"\n]*"/g,
/'[^'\n]*'/g
];

function stripDialogue(text, options) {
const opts = isPlainObject(options)? options: {};
let s = asText(text);
for (let round = 0; round < 5; round++) {
const before = s;
for (const re of QUOTE_PAIRS) s = s.replace(re, " ");
if (s === before) break;
}
if (opts.stripParenthetical === true) {
s = s.replace(/（[^（）]*）/g, " ").replace(/\([^()\n]*\)/g, " ");
}
return s;
}

// 非代词用法的固定搭配，先抹掉再计数，避免「其他/自我」之类误报。
const NON_PRONOUN_WORDS = /其他|其它|他处|他乡|他日|自我|忘我|无我|小我|大我|我行我素/g;
const FIRST_RE = /我们|咱们|我|咱|俺/g;
const SECOND_RE = /你们|您|你/g;
const THIRD_RE = /他们|她们|它们|他|她|它/g;

function countMatches(text, re) {
const m = text.match(re);
return m? m.length: 0;
}

function classifyPov(counts, densities) {
const f = counts.first, s = counts.second, t = counts.third;
const fd = densities.first, sd = densities.second, td = densities.third;
const secondDominant = s >= 5 && sd >= 5 && s > f + t;
let pov = "unknown";
if (secondDominant && f < 3 && t < 3) {
pov = "mixed"; // 第二人称叙述：枚举无 second，以 mixed 标记（见文件头说明）
} else if (f < 3 && t < 3) {
pov = "unknown";
} else if (fd >= 8 && td >= 8 && f >= 3 && t >= 3 &&
Math.min(f, t) / Math.max(f, t) >= 0.75) {
pov = "mixed"; // 两者都高且接近
} else if (f >= 3 && fd >= 2.5) {
if (td >= fd * 3 && fd < 4) pov = "third"; // 偶发「我」
else if (t >= f * 2 && fd >= 4) pov = "mixed"; // 「我」分量不可忽略
else pov = "first";
} else if (t >= 3 && td >= 2.5) {
pov = "third";
} else if (secondDominant) {
pov = "mixed";
}
// 置信度：信号量（相关计数越多越可信）× 主导程度。
let confidence = 0;
if (pov === "first" || pov === "third") {
const dominant = pov === "first"? f: t;
const other = pov === "first"? t: f;
const sample = Math.min(1, (f + t) / 20);
const margin = (f + t) > 0? Math.abs(f - t) / (f + t): 0;
// 第一人称判定里「他」本就常见，主导程度打折看待，避免置信度被低估。
const marginPart = pov === "first"? Math.max(margin, 0.45): margin;
confidence = round2(Math.min(1, 0.35 + 0.4 * sample + 0.25 * marginPart) *
(dominant >= 3? 1: 0.6));
if (other === 0 && dominant >= 5) confidence = Math.max(confidence, 0.9);
} else if (pov === "mixed") {
confidence = round2(Math.min(0.9, 0.45 + Math.min(f, t, s || Infinity) / 40 +
(secondDominant? 0.2: 0)));
if (!secondDominant) confidence = round2(Math.min(0.9, 0.5 + Math.min(f, t) / 40));
}
return { pov, confidence, secondDominant};
}

function povCheck(chapters, options) {
const opts = isPlainObject(options)? options: {};
const minWords = clampInt(opts.minWords, 200, 0, 10000000);
const minConfidence = clampNum(opts.minConfidence, 0.5, 0, 1);
const stripParenthetical = opts.stripParenthetical === true;

const rows = activeChapters(chapters).map(ch => {
const words = wordCount(ch.content);
const narration = stripDialogue(ch.content, { stripParenthetical})
.replace(NON_PRONOUN_WORDS, " ");
const narrationWords = wordCount(narration);
const counts = {
first: countMatches(narration, FIRST_RE),
second: countMatches(narration, SECOND_RE),
third: countMatches(narration, THIRD_RE)
};
const per = narrationWords > 0? 1000 / narrationWords: 0;
const densities = {
first: round2(counts.first * per),
second: round2(counts.second * per),
third: round2(counts.third * per)
};
const skipped = words < minWords;
const judged = skipped
? { pov: "unknown", confidence: 0, secondDominant: false}
: classifyPov(counts, densities);
return {
chapterIndex: ch.chapterIndex,
chapterTitle: ch.displayTitle,
words,
narrationWords,
pov: judged.pov,
confidence: judged.confidence,
secondDominant: judged.secondDominant,
skipped,
counts,
densities,
firstCount: counts.first,
secondCount: counts.second,
thirdCount: counts.third
};
});

// 全书主视角：按字数加权多数（并列则为 null，不强行选边）。
const wordsByPov = { first: 0, third: 0, mixed: 0};
const countByPov = { first: 0, third: 0, mixed: 0, unknown: 0};
let eligibleCount = 0;
for (const row of rows) {
countByPov[row.pov]++;
if (!row.skipped && row.pov!== "unknown") {
wordsByPov[row.pov] += row.words;
eligibleCount++;
}
}
let mainPov = null;
const ranked = Object.keys(wordsByPov)
.filter(k => wordsByPov[k] > 0)
.sort((a, b) => wordsByPov[b] - wordsByPov[a]);
if (ranked.length && (ranked.length === 1 || wordsByPov[ranked[0]] > wordsByPov[ranked[1]])) {
mainPov = ranked[0];
}

const driftChapters = [];
if (mainPov === "first" || mainPov === "third") {
for (const row of rows) {
if (row.skipped || row.pov === "unknown" || row.pov === mainPov) continue;
if (row.confidence < minConfidence) continue;
driftChapters.push({
chapterIndex: row.chapterIndex,
chapterTitle: row.chapterTitle,
pov: row.pov,
firstCount: row.firstCount,
thirdCount: row.thirdCount,
secondCount: row.secondCount,
confidence: row.confidence,
words: row.words
});
}
}

return {
chapters: rows,
mainPov,
mainPovLabel: mainPov? POV_LABELS[mainPov]: null,
driftChapters,
summary: {
chapterCount: rows.length,
eligibleCount,
skippedCount: rows.filter(r => r.skipped).length,
byPov: countByPov,
wordsByPov,
mainPov,
driftCount: driftChapters.length,
totalWords: rows.reduce((sum, r) => sum + r.words, 0)
}
};
}

/* ================================================================
* 2. 场景切分体检 sceneCheck
* ================================================================ */

// 纯符号分隔行：符号集内字符 + 空格，符号数 >= 3（—— 双破折号例外）。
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
// …… / ... 单独成行在网文里常作转场，算分隔（双省略号只有 2 个符号，单独放行）。
if (/^…{2,}$/.test(symbols) || /^\.{3,}$/.test(symbols)) return true;
return symbols.length >= 3;
}

// 按分隔行切分场景，返回各场景字数数组（空场景不计）。
function splitScenes(content) {
const scenes = [];
let current = [];
let separatorCount = 0;
const flush = () => {
const w = wordCount(current.join("\n"));
if (w > 0) scenes.push(w);
current = [];
};
for (const line of asText(content).split(/\r?\n/)) {
if (isSceneSeparator(line)) {
separatorCount++;
flush();
} else {
current.push(line);
}
}
flush();
return { scenes, separatorCount};
}

function sceneCheck(chapters, options) {
const opts = isPlainObject(options)? options: {};
const longChapterWords = clampInt(opts.longChapterWords, 6000, 1, 10000000);
const longSceneWords = clampInt(opts.longSceneWords, 4000, 1, 10000000);
const fragmentWords = clampInt(opts.fragmentWords, 100, 0, 10000000);

const rows = [];
const allIssues = [];
let totalScenes = 0, totalSceneWords = 0, longestSceneWords = 0, totalSeparators = 0;

for (const ch of activeChapters(chapters)) {
const words = wordCount(ch.content);
const { scenes, separatorCount} = splitScenes(ch.content);
const sceneCount = scenes.length;
const longest = sceneCount? Math.max.apply(null, scenes): 0;
totalScenes += sceneCount;
totalSceneWords += scenes.reduce((a, b) => a + b, 0);
longestSceneWords = Math.max(longestSceneWords, longest);
totalSeparators += separatorCount;

const issues = [];
const push = issue => {
const full = Object.assign({
chapterIndex: ch.chapterIndex,
chapterTitle: ch.displayTitle
}, issue);
issues.push(full);
allIssues.push(full);
};

const noSeparatorLong = words > longChapterWords && sceneCount <= 1;
if (noSeparatorLong) {
push({
type: "long-chapter-no-separator",
severity: words > longChapterWords * 2? "high": "medium",
words,
message: "「" + ch.displayTitle + "」" + words + " 字且没有场景分隔，读者容易一口气读到喘不过气，可考虑插入分隔符或拆章。"
});
}
scenes.forEach((sceneWords, sceneIndex) => {
if (sceneWords > longSceneWords &&!(noSeparatorLong && sceneCount === 1)) {
push({
type: "long-scene",
severity: sceneWords > longSceneWords * 2? "high": "medium",
sceneIndex,
words: sceneWords,
message: "「" + ch.displayTitle + "」第 " + (sceneIndex + 1) + " 个场景 " + sceneWords +
" 字，超过 " + longSceneWords + " 字，可考虑在转场处切分。"
});
}
if (fragmentWords > 0 && sceneWords < fragmentWords && sceneCount > 1) {
const atEdge = sceneIndex === 0 || sceneIndex === sceneCount - 1;
push({
type: "fragment-scene",
severity: atEdge? "low": "medium",
sceneIndex,
words: sceneWords,
message: "「" + ch.displayTitle + "」第 " + (sceneIndex + 1) + " 个场景只有 " + sceneWords +
" 字" + (atEdge? "（章首/章尾碎片，可能是引子或钩子）": "，夹在中间容易显得跳跃") +
"，可考虑与相邻场景合并或补足。"
});
}
});

rows.push({
chapterIndex: ch.chapterIndex,
chapterTitle: ch.displayTitle,
words,
sceneCount,
scenes,
longestSceneWords: longest,
separatorCount,
issues
});
}

return {
chapters: rows,
issues: allIssues,
summary: {
chapterCount: rows.length,
totalScenes,
avgSceneWords: totalScenes? round2(totalSceneWords / totalScenes): 0,
longestSceneWords,
separatorCount: totalSeparators,
issueCount: allIssues.length
}
};
}

/* ================================================================
* 3. 章节标题体检 titleCheck
* ================================================================ */

// 自带简化中文数字解析（模块间零依赖，不引用 chapter-tools）：
// 支持 零一二两三四五六七八九 + 十/百/千/万、廿/卅，及阿拉伯/全角数字；非法返回 null。
const CN_DIGITS = {
"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
"五": 5, "六": 6, "七": 7, "八": 8, "九": 9
};
const CN_UNITS = { "十": 10, "百": 100, "千": 1000};

function parseChineseNumber(str) {
if (typeof str === "number") {
return Number.isInteger(str) && str >= 0? str: null;
}
if (typeof str!== "string") return null;
let s = str.replace(/\s/g, "")
.replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xFF10));
if (!s) return null;
if (/^\d+$/.test(s)) return Number(s);
s = s.replace(/廿/g, "二十").replace(/卅/g, "三十");
if (!/^[零一二两三四五六七八九十百千万]+$/.test(s)) return null;

// 按「万」分节：节内用十/百/千累加，节值乘万后与余节相加（如一万零一、十万）。
const sections = s.split("万");
if (sections.length > 2) return null;
const parseSection = sec => {
if (sec === "") return 0;
let value = 0, pending = null, lastUnit = Infinity, saw = false;
for (const ch of sec) {
if (Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) {
// 一二连写非法；但「零」是占位（一百零八、一万零一），其后数字可顶替 pending。
if (pending!= null && pending!== 0) return null;
pending = CN_DIGITS[ch];
saw = true;
} else if (Object.prototype.hasOwnProperty.call(CN_UNITS, ch)) {
const unit = CN_UNITS[ch];
if (unit >= lastUnit) return null; // 单位须严格递减
if (pending == null) {
if (unit!== 10) return null; // 只有「十」可省数字
pending = 1;
}
value += pending * unit;
pending = null;
lastUnit = unit;
saw = true;
} else {
return null;
}
}
if (!saw) return null;
if (pending!= null) value += pending;
return value;
};
if (sections.length === 2) {
const high = parseSection(sections[0]);
const low = sections[1] === ""? 0: parseSection(sections[1]);
if (high == null || high === 0 || low == null) return null;
return high * 10000 + low;
}
return parseSection(s);
}

const SPECIAL_PREFIXES = [
"序章", "楔子", "引子", "尾声", "后记", "番外", "终章",
"前言", "序言", "卷首语", "大结局"
];
const NUM_TOKEN = "([0-9０-９]+|[零一二两三四五六七八九十百千万廿卅]+)";
const NUMBERED_RE = new RegExp("^第\\s*" + NUM_TOKEN + "\\s*[章节回话集]\\s*[:：、·.\\-—]?\\s*(.*)$");
const VOLUME_RE = new RegExp("^第\\s*" + NUM_TOKEN + "\\s*卷");
const CHAPTER_EN_RE = /^chapter\s+(\d+)\b/i;
const BRACKET_NUM_RE = /^[\[\u3010\uff08(]\s*(\d{1,6})\s*[\]\u3011\uff09)]/;
const PLAIN_NUM_RE = /^(\d{1,6})(?:\s*[.、．:：\-—]\s*|\s+|$)/;
const CN_PLAIN_NUM_RE = /^([零一二两三四五六七八九十百千万廿卅]+)\s*[、.．:：]\s*/;

function startsWithSpecial(text) {
const t = asText(text).trim().replace(/^[\[【（(]\s*/, "");
return SPECIAL_PREFIXES.some(p => t.startsWith(p));
}

// 解析单个标题：-> { number: int|null, special: bool, subtitle}
function parseChapterNumber(title) {
const t = asText(title).trim();
if (!t) return { number: null, special: false, subtitle: ""};
if (VOLUME_RE.test(t)) return { number: null, special: true, subtitle: t};
const m = t.match(NUMBERED_RE);
if (m) {
const subtitle = (m[2] || "").trim();
// 「第3章 番外·日常」按特殊章处理，不参与章号序列。
if (startsWithSpecial(subtitle)) return { number: null, special: true, subtitle};
const number = parseChineseNumber(m[1]);
return { number, special: false, subtitle};
}
if (startsWithSpecial(t)) return { number: null, special: true, subtitle: t};
let mm = t.match(CHAPTER_EN_RE);
if (mm) return { number: Number(mm[1]), special: false, subtitle: t.slice(mm[0].length).trim()};
mm = t.match(BRACKET_NUM_RE);
if (mm) return { number: Number(mm[1]), special: false, subtitle: t.slice(mm[0].length).trim()};
mm = t.match(PLAIN_NUM_RE);
if (mm) return { number: Number(mm[1]), special: false, subtitle: t.slice(mm[0].length).trim()};
mm = t.match(CN_PLAIN_NUM_RE);
if (mm) {
const number = parseChineseNumber(mm[1]);
if (number!= null && number > 0) {
return { number, special: false, subtitle: t.slice(mm[0].length).trim()};
}
}
return { number: null, special: false, subtitle: t};
}

function titleCheck(chapters, options) {
const opts = isPlainObject(options)? options: {};
const maxTitleLength = clampInt(opts.maxTitleLength, 30, 1, 10000);
const startNumber = Number.isInteger(opts.startNumber) && opts.startNumber >= 0
? opts.startNumber: null;

const active = activeChapters(chapters);
const issues = [];
const rows = [];
let numberedCount = 0, specialCount = 0;
const numbered = []; // { chapterIndex, chapterTitle, number} 按出现顺序
const titleGroups = new Map(); // trimmed title -> [{chapterIndex, chapterTitle}]
const numberGroups = new Map(); // number -> [{chapterIndex, chapterTitle}]

for (const ch of active) {
const parsed = parseChapterNumber(ch.title);
rows.push({
chapterIndex: ch.chapterIndex,
chapterTitle: ch.title,
number: parsed.number,
special: parsed.special
});
if (parsed.special) specialCount++;
if (parsed.number!= null &&!parsed.special) {
numberedCount++;
numbered.push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.title, number: parsed.number});
const g = numberGroups.get(parsed.number) || [];
g.push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.title});
numberGroups.set(parsed.number, g);
}
if (ch.title) {
const g = titleGroups.get(ch.title) || [];
g.push({ chapterIndex: ch.chapterIndex, chapterTitle: ch.title});
titleGroups.set(ch.title, g);
}

// ---- 单章标题问题 ----
if (!ch.title) {
issues.push({
type: "empty-title", severity: "high",
chapterIndex: ch.chapterIndex, chapterTitle: ch.title,
message: "第 " + (ch.chapterIndex + 1) + " 个章节标题为空，读者目录里会显示为无题。"
});
continue; // 空标题不再叠加无章号/格式问题
}
if (parsed.number!= null && parsed.number <= 0) {
issues.push({
type: "invalid-number", severity: "medium",
chapterIndex: ch.chapterIndex, chapterTitle: ch.title,
message: "「" + ch.title + "」章号为 " + parsed.number + "，章号应从 1 起。",
detail: { number: parsed.number}
});
} else if (!parsed.special && parsed.number == null) {
issues.push({
type: "unnumbered", severity: "medium",
chapterIndex: ch.chapterIndex, chapterTitle: ch.title,
message: "「" + ch.title + "」没有可识别的章号，若不是序章/番外等特殊章，建议补上「第X章」。"
});
}
if (ch.title.length > maxTitleLength) {
issues.push({
type: "title-too-long",
severity: ch.title.length > maxTitleLength * 2? "medium": "low",
chapterIndex: ch.chapterIndex, chapterTitle: ch.title,
message: "「" + ch.title + "」标题 " + ch.title.length + " 字，超过 " +
maxTitleLength + " 字，目录里容易折行或被截断。",
detail: { length: ch.title.length, maxTitleLength}
});
}
const formatReasons = [];
if (ch.rawTitle!== ch.title) formatReasons.push("首尾有多余空格");
if (/\s{2,}/.test(ch.title)) formatReasons.push("含连续空格");
if (/\s[，。！？；：、,.!?;:]/.test(ch.title)) formatReasons.push("标点前有空格");
if (/[。；，、]$/.test(ch.title)) formatReasons.push("以句读标点结尾");
if (/([，。！？；：、,.!?;:])\1+/.test(ch.title) &&
!/！{2,}|\?{2,}|？{2,}|…{2,}/.test(ch.title)) formatReasons.push("含重复标点");
if (formatReasons.length) {
issues.push({
type: "title-format", severity: "low",
chapterIndex: ch.chapterIndex, chapterTitle: ch.title,
message: "「" + ch.title + "」标题格式异常：" + formatReasons.join("、") + "。",
detail: { reasons: formatReasons}
});
}
}

// ---- 重复标题 / 重复章号（每组一条） ----
for (const [title, group] of titleGroups) {
if (group.length < 2) continue;
issues.push({
type: "duplicate-title", severity: "medium",
chapterIndex: group[0].chapterIndex, chapterTitle: title,
message: "标题「" + title + "」重复出现 " + group.length + " 次（第 " +
group.map(g => g.chapterIndex + 1).join("、") + " 个章节），目录里难以区分。",
detail: { count: group.length, chapterIndices: group.map(g => g.chapterIndex)}
});
}
for (const [number, group] of numberGroups) {
if (group.length < 2) continue;
issues.push({
type: "duplicate-number", severity: "high",
chapterIndex: group[0].chapterIndex, chapterTitle: group[0].chapterTitle,
message: "章号 " + number + " 重复出现 " + group.length + " 次（" +
group.map(g => "「" + g.chapterTitle + "」").join("、") + "），疑似复制章节未改号。",
detail: { number, count: group.length, chapterIndices: group.map(g => g.chapterIndex)}
});
}

// ---- 倒序（与上一个已编号章比较；相等归重复章号，不重复报） ----
for (let i = 1; i < numbered.length; i++) {
const prev = numbered[i - 1], cur = numbered[i];
if (cur.number < prev.number) {
issues.push({
type: "out-of-order", severity: "high",
chapterIndex: cur.chapterIndex, chapterTitle: cur.chapterTitle,
message: "「" + cur.chapterTitle + "」章号 " + cur.number + " 小于上一编号章「" +
prev.chapterTitle + "」的 " + prev.number + "，章节顺序或章号可能错位。",
detail: { number: cur.number, prevNumber: prev.number, prevChapterIndex: prev.chapterIndex}
});
}
}

// ---- 跳号缺号 ----
const numbers = numbered.map(n => n.number).filter(n => n > 0);
const maxChapterNumber = numbers.length? Math.max.apply(null, numbers): null;
const minChapterNumber = numbers.length? Math.min.apply(null, numbers): null;
const missingNumbers = [];
if (numbers.length) {
const present = new Set(numbers);
const from = startNumber!= null? startNumber: minChapterNumber;
// 缺号清单设上限，避免病态章号（如第99999章）生成巨型数组。
const CAP = 1000;
for (let n = from; n <= maxChapterNumber && missingNumbers.length < CAP; n++) {
if (!present.has(n)) missingNumbers.push(n);
}
if (missingNumbers.length) {
const shown = missingNumbers.slice(0, 20).join("、");
issues.push({
type: "number-gap", severity: "medium",
message: "章号跳号，缺 " + missingNumbers.length + " 个章号：" + shown +
(missingNumbers.length > 20? " 等": "") + "，可能漏章或编号写错。",
detail: { missingNumbers: missingNumbers.slice()}
});
}
}

const severityOrder = { high: 0, medium: 1, low: 2};
issues.sort((a, b) =>
(severityOrder[a.severity] - severityOrder[b.severity]) ||
((a.chapterIndex == null? Infinity: a.chapterIndex) -
(b.chapterIndex == null? Infinity: b.chapterIndex)) ||
(a.type < b.type? -1: a.type > b.type? 1: 0));

return {
issues,
chapters: rows,
numberedCount,
specialCount,
maxChapterNumber,
minChapterNumber,
missingNumbers
};
}

/* ================================================================
* 4. 汇总 narrativeReport
* ================================================================ */

function narrativeReport(chapters, options) {
const opts = isPlainObject(options)? options: {};
// 选项可平铺传（minWords/longSceneWords/maxTitleLength 互不冲突），也可按 pov/scene/title 分组传。
const pov = povCheck(chapters, isPlainObject(opts.pov)? opts.pov: opts);
const scene = sceneCheck(chapters, isPlainObject(opts.scene)? opts.scene: opts);
const title = titleCheck(chapters, isPlainObject(opts.title)? opts.title: opts);

const hints = [];
if (pov.mainPov && pov.driftChapters.length) {
hints.push("全书主视角为" + POV_LABELS[pov.mainPov] +
"，有 " + pov.driftChapters.length + " 章视角与之不一致（如「" +
pov.driftChapters[0].chapterTitle + "」为" + POV_LABELS[pov.driftChapters[0].pov] +
"），若非有意切换建议统一。");
} else if (!pov.mainPov && pov.summary.eligibleCount > 0) {
hints.push("各章视角分布接近、难以判定全书主视角，若非多视角写法建议检查人称使用。");
}
const sceneByType = {};
for (const issue of scene.issues) sceneByType[issue.type] = (sceneByType[issue.type] || 0) + 1;
if (sceneByType["long-chapter-no-separator"]) {
hints.push("有 " + sceneByType["long-chapter-no-separator"] +
" 章超长且无场景分隔，建议插入分隔符（如 ***）或拆章。");
}
if (sceneByType["long-scene"]) {
hints.push("有 " + sceneByType["long-scene"] + " 个超长场景，可在转场处切分以便读者换气。");
}
if (sceneByType["fragment-scene"]) {
hints.push("有 " + sceneByType["fragment-scene"] + " 个碎片场景，可考虑与相邻场景合并或补足内容。");
}
if (title.missingNumbers.length) {
hints.push("章号缺 " + title.missingNumbers.slice(0, 10).join("、") +
(title.missingNumbers.length > 10? " 等": "") + "，请确认是否漏章。");
}
const titleByType = {};
for (const issue of title.issues) titleByType[issue.type] = (titleByType[issue.type] || 0) + 1;
if (titleByType["duplicate-number"] || titleByType["out-of-order"]) {
hints.push("存在章号重复或倒序，目录顺序可能已错位，建议逐章核对编号。");
}
if (titleByType["duplicate-title"]) {
hints.push("有 " + titleByType["duplicate-title"] + " 组章节标题完全相同，目录里难以区分。");
}
if (titleByType["unnumbered"]) {
hints.push("有 " + titleByType["unnumbered"] + " 章没有可识别的章号，若非特殊章建议补上编号。");
}
if (titleByType["empty-title"]) {
hints.push("有 " + titleByType["empty-title"] + " 章标题为空，发布前记得补题。");
}
if (!hints.length) hints.push("叙事体检未发现明显问题：视角、场景切分与章节标题均正常。");

return {
pov,
scene,
title,
hints: hints.slice(0, 8),
summary: {
chapterCount: pov.summary.chapterCount,
mainPov: pov.mainPov,
driftCount: pov.driftChapters.length,
sceneIssueCount: scene.issues.length,
titleIssueCount: title.issues.length,
issueCount: pov.driftChapters.length + scene.issues.length + title.issues.length
}
};
}

return {
povCheck,
sceneCheck,
titleCheck,
narrativeReport,
stripDialogue,
isSceneSeparator,
parseChapterNumber,
parseChineseNumber,
POV_LABELS
};
});
