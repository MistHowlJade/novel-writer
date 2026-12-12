"use strict";
/*
* 墨间 · 大纲 / 场景规划纯函数模块（outline-tools）
* 浏览器中挂到 window.MojianOutlineTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 不依赖 DOM、localStorage 或任何第三方库。
*
* 数据形态：
* novel —— { title, intro?, genre?, chapters: [{ id, title, content, status}],
* notes: [{ type, title, content}]}
* 章节 status 沿用 app 约定：'done' 已完成，其余（'draft' 等）视为草稿；
* 设定卡 type 沿用 app 约定：'人物' / '世界观' / '大纲' / '灵感'。
* 字数口径与 core.js 一致：去掉所有空白后的字符数（中文按字计）。
*
* 提供：
* parseOutlineNote(content) 大纲设定卡文本 -> 结构化条目
* outlineCoverage(novel, options?) 大纲章节与实际章节的覆盖匹配
* chapterTargets(novel, targetPerChapter) 每章字数目标差 / 达标率 / 欠字排序
* sceneCardsFromChapter(chapter) 一章按场景分隔启发式切成场景卡
* buildOutlinePrompt(novel, scope, options?) 生成 AI 大纲提示词
* wordCount(text) / chapterNumberOf(title) 小工具（供调用方复用）
*
* 约定：
* - 所有函数对 null / 缺字段 / 类型不对的输入都容忍，按空数据处理，不抛错。
* - 比率（coverageRate / metRate / ratio / dialogueRatio）均为 0~1，保留 4 位小数。
* - parseOutlineNote 的条目只有 { level, title, summary, lineIndex} 四个字段；
* sceneCardsFromChapter 的卡只有 { index, heading, words, preview, dialogueRatio}。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianOutlineTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 通用小工具
* ================================================================ */

function asText(v) { return v == null? "": String(v);}
function asArray(v) { return Array.isArray(v)? v: [];}
function round4(n) { return Math.round(n * 10000) / 10000;}

// 与 core.js 一致：去掉所有空白后计字符数。
function wordCount(text) {
return asText(text).replace(/\s/g, "").length;
}

// 中文数字 -> 数值：支持 一..九、十、百、千、万、两、零，如「一百零三」「二十」「两千」。
// 无法解析返回 null。阿拉伯数字字符串也接受。
const CN_DIGITS = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9};
const CN_UNITS = { "十": 10, "百": 100, "千": 1000, "万": 10000};
function cnToNumber(s) {
const str = asText(s).trim();
if (!str) return null;
if (/^\d+$/.test(str)) return Number(str);
let result = 0; // 已结算的高位段（万以上）
let section = 0; // 当前段
let pending = null; // 等待单位的数字
let seen = false;
for (const ch of str) {
if (ch in CN_DIGITS) {
if (pending!== null && pending!== 0) return null; // 「一二」这类非法写法
pending = CN_DIGITS[ch];
seen = true;
} else if (ch in CN_UNITS) {
const unit = CN_UNITS[ch];
if (unit === 10000) {
section = (section + (pending || 0)) || 1;
result += section * unit;
section = 0;
} else {
section += (pending === null? 1: pending) * unit; // 「十」= 10、「十五」= 15
}
pending = null;
seen = true;
} else {
return null;
}
}
if (!seen) return null;
return result + section + (pending || 0);
}

const NUM_TOKEN = "[0-9]+|[零一二两三四五六七八九十百千万]+";
const CHAPTER_NUM_RE = new RegExp("第\\s*(" + NUM_TOKEN + ")\\s*[章节回]");
const CHAPTER_EN_RE = /chapter\s+(\d+)/i;

// 从标题里取章号：「第三章 夜探」-> 3、「Chapter 12」-> 12；无章号返回 null。
function chapterNumberOf(title) {
const t = asText(title);
const m = t.match(CHAPTER_NUM_RE) || t.match(CHAPTER_EN_RE);
return m? cnToNumber(m[1]): null;
}

// 无章号的特殊章节键：序章 / 楔子 / 引子 / 尾声 / 后记 / 番外（番外带序号时拼上序号）。
const SPECIAL_CHAPTER_RE = new RegExp("^(序章|楔子|引子|尾声|后记|番外)\\s*(" + NUM_TOKEN + ")?");
function specialChapterKey(title) {
const m = asText(title).trim().match(SPECIAL_CHAPTER_RE);
if (!m) return null;
const n = m[2]? cnToNumber(m[2]): null;
return n === null? m[1]: m[1] + n;
}

// 标题归一化：去空白与常见标点、转小写，用于匹配比较。
function normalizeTitle(title) {
return asText(title).toLowerCase().replace(/[\s　·・:：,，.。;；!！?？\-—–_~～|/\\()（）\[\]\u3010\u3011「」『』“”"'‘’《》<>]/g, "");
}

// 去掉「第X章」等前缀后的标题主体：「第三章 夜探王府」->「夜探王府」；无主体返回 ''。
function titleBody(title) {
let t = asText(title).trim();
t = t.replace(new RegExp("^第\\s*(?:" + NUM_TOKEN + ")\\s*[章节回卷部篇集]\\s*"), "");
t = t.replace(/^chapter\s+\d+\s*/i, "");
t = t.replace(/^(序章|楔子|引子|尾声|后记|番外)\s*/, "");
return normalizeTitle(t);
}

/* ================================================================
* 1. parseOutlineNote：大纲文本 -> 结构化条目
*
* 逐行识别（空行跳过，lineIndex 为原文 0 起的行号）：
* volume 「第一卷 风起」「卷一 风起」「第1部」「Volume 2」、Markdown 一级标题「# xxx」
* chapter 「第三章 夜探王府」「第3节」「Chapter 3」「序章/楔子/引子/尾声/后记/番外 …」、
* Markdown 二级标题「## xxx」
* scene 「- 场景：茶馆对峙」「场景一 茶馆」「茶馆」「Scene 2 …」、
* Markdown 三级标题「### xxx」
* beat 编号行「1. …」「1、…」「(1) …」、普通条目行「- …」「* …」「· …」，
* 以及一切识别不了的杂行（不丢弃，归为 beat）。
* 标题与摘要的切分：取第一个「：」/「:」/「 — 」/「 – 」/「 | 」/「 - 」分隔，
* 左边为 title、右边为 summary；没有分隔则整行是 title、summary 为 ''。
* 例：「第三章 夜探王府：主角潜入」-> title「第三章 夜探王府」summary「主角潜入」；
* 「- 场景：茶馆对峙：互相试探」-> title「茶馆对峙」summary「互相试探」
* （场景行先剥掉「场景：」前缀再切分）。
* 行首的包裹会剥掉：「风起」按卷识别，title 为「第一卷 风起」。
* ================================================================ */

const VOLUME_RE = new RegExp("^(?:第\\s*(?:" + NUM_TOKEN + ")\\s*[卷部篇集]|卷\\s*(?:" + NUM_TOKEN + ")|volume\\s+\\d+)", "i");
const CHAPTER_RE = new RegExp("^(?:第\\s*(?:" + NUM_TOKEN + ")\\s*[章节回]|chapter\\s+\\d+|序章|楔子|引子|尾声|后记|番外)", "i");
// 场景行要求「场景」后跟序号 / 冒号 / 空格，避免把「场景描写很细腻」这类杂行误判。
  const SCENE_PREFIX_RE = new RegExp("^(?:场景(?:\\s*(?:" + NUM_TOKEN + ")\\s*[:：、.．\\-—–]?\\s*|\\s*[:：]\\s*|\\s+)|scene\\s+\\d+\\s*[:：.．\\-—–]?\\s*)", "i");
const BULLET_RE = /^[-*+·•▪◦]\s+/;
const NUMBERED_RE = /^(?:\d+\s*[.、)）]|[（(]\d+[)）]|[①-⑳])\s*/;

// 按第一个标题/摘要分隔符切分；找不到则整段为 title。
function splitTitleSummary(text) {
const m = text.match(/^(.+?)(?:\s*[:：]\s*|\s+[—–|]\s+|\s+-\s+)(.+)$/);
if (!m) return { title: text.trim(), summary: ""};
return { title: m[1].trim(), summary: m[2].trim()};
}

function parseOutlineNote(content) {
const lines = asText(content).replace(/\r\n?/g, "\n").split("\n");
const entries = [];
lines.forEach((rawLine, lineIndex) => {
let line = rawLine.trim();
if (!line) return; // 空行跳过

// Markdown 标题：# 卷 / ## 章 / ### 场景（更深层级按场景）；标题正文仍走下面的关键词识别，
// 关键词识别不到时用 Markdown 层级兜底。
let mdLevel = null;
const md = line.match(/^(#{1,6})\s+(.+)$/);
if (md) {
mdLevel = md[1].length === 1? "volume": md[1].length === 2? "chapter": "scene";
line = md[2].trim();
}

// 剥掉行首方括号包裹：如「(第一卷)风起」->「第一卷 风起」（此处用圆括号示意）
line = line.replace(/^\u3010([^\u3011]*)\u3011\s*/, "$1 ").trim();

const hadBullet = BULLET_RE.test(line);
const hadNumber = NUMBERED_RE.test(line);
const bare = line.replace(BULLET_RE, "").replace(NUMBERED_RE, "").trim();

let level;
let text = bare;
if (VOLUME_RE.test(bare)) {
level = "volume";
} else if (CHAPTER_RE.test(bare)) {
level = "chapter";
} else if (SCENE_PREFIX_RE.test(bare) && /^场景|^scene/i.test(bare)) {
level = "scene";
text = bare.replace(SCENE_PREFIX_RE, "").trim() || bare;
} else if (mdLevel) {
level = mdLevel;
} else {
// 编号行、普通条目行、杂行都归为 beat；text 已剥掉编号/条目符。
level = "beat";
void hadBullet; void hadNumber;
}

const { title, summary} = splitTitleSummary(text);
entries.push({ level, title: title || text, summary, lineIndex});
});
return entries;
}

/* ================================================================
* 2. outlineCoverage：大纲章节 vs 实际章节
*
* 大纲来源：notes 中 type 为「大纲」的设定卡（多张按顺序合并解析）；
* options.outlineText 给定时改用该文本（单份大纲，忽略设定卡）。
* 匹配（每章实际章节最多被一条大纲条目占用，三轮依次进行）：
* ① 归一化全标题相同；② 章号相同（第X章 / Chapter X），或特殊章键相同（序章/番外…）；
* ③ 去掉「第X章」前缀后的标题主体相同或互相包含（主体非空）。
* 每条大纲章节的状态：
* done 匹配到实际章节且其 status === 'done'；
* draft 匹配到实际章节、有正文（字数 > 0）但未标完成；
* missing 未匹配到，或匹配到的章节是空章（有章名没正文也算未写）。
* coverageRate = (done + draft) / 大纲章节总数；doneRate = done / 总数；
* 大纲里没有章节条目时两者均为 0（无从谈覆盖）。
* 返回 {
* totalOutline, doneCount, draftCount, missingCount, coverageRate, doneRate,
* entries: 大纲章节条目逐条结果（含 status 与匹配到的章节信息），
* missing: entries 中 status 为 missing 的子集（未写清单），
* extraChapters: 实际有、大纲里没有的章节 [{ id, index, title, status, words}],
* outline: 全部大纲条目（含卷/场景/节拍，供 UI 展示结构）
*}
* entries 元素 = 大纲条目字段 + { noteTitle, status, matchedChapterId,
* matchedChapterIndex（0 起，未匹配为 -1）, matchedChapterTitle（未匹配为 null）, words}。
* ================================================================ */

function outlineNotesOf(novel) {
return asArray(novel && novel.notes).filter(n => n && (n.type === "大纲" || n.type === "outline"));
}

function collectOutlineEntries(novel, options) {
if (options && typeof options.outlineText === "string") {
return parseOutlineNote(options.outlineText).map(e => ({...e, noteTitle: ""}));
}
const all = [];
for (const note of outlineNotesOf(novel)) {
for (const e of parseOutlineNote(note.content)) {
all.push({...e, noteTitle: asText(note.title)});
}
}
return all;
}

function outlineCoverage(novel, options) {
const chapters = asArray(novel && novel.chapters).map((c, index) => ({
id: c && c.id!== undefined? c.id: null,
index,
title: asText(c && c.title),
status: asText(c && c.status) || "draft",
words: wordCount(c && c.content),
}));
const outline = collectOutlineEntries(novel, options || {});
const outlineChapters = outline.filter(e => e.level === "chapter");

const used = new Set(); // 已被占用的实际章节 index
const matchedIndex = new Map(); // outlineChapters 下标 -> 实际章节 index

const matchPass = (predicate) => {
outlineChapters.forEach((entry, i) => {
if (matchedIndex.has(i)) return;
const hit = chapters.find(c =>!used.has(c.index) && predicate(entry, c));
if (hit) { used.add(hit.index); matchedIndex.set(i, hit.index);}
});
};

// ① 归一化全标题相同
matchPass((e, c) => {
const a = normalizeTitle(e.title);
return a!== "" && a === normalizeTitle(c.title);
});
// ② 章号相同 / 特殊章键相同
matchPass((e, c) => {
const en = chapterNumberOf(e.title), cn = chapterNumberOf(c.title);
if (en!== null && cn!== null) return en === cn;
const ek = specialChapterKey(e.title), ck = specialChapterKey(c.title);
return ek!== null && ek === ck;
});
// ③ 标题主体相同或互相包含
matchPass((e, c) => {
const a = titleBody(e.title), b = titleBody(c.title);
return a!== "" && b!== "" && (a === b || a.includes(b) || b.includes(a));
});

const entries = outlineChapters.map((entry, i) => {
const ci = matchedIndex.has(i)? matchedIndex.get(i): -1;
const chapter = ci >= 0? chapters[ci]: null;
const status =!chapter || (chapter.words === 0 && chapter.status!== "done")
? "missing"
: chapter.status === "done"? "done": "draft";
return {
...entry,
status,
matchedChapterId: chapter? chapter.id: null,
matchedChapterIndex: ci,
matchedChapterTitle: chapter? chapter.title: null,
words: chapter? chapter.words: 0,
};
});

const doneCount = entries.filter(e => e.status === "done").length;
const draftCount = entries.filter(e => e.status === "draft").length;
const missing = entries.filter(e => e.status === "missing");
const totalOutline = entries.length;

return {
totalOutline,
doneCount,
draftCount,
missingCount: missing.length,
coverageRate: totalOutline? round4((doneCount + draftCount) / totalOutline): 0,
doneRate: totalOutline? round4(doneCount / totalOutline): 0,
entries,
missing,
extraChapters: chapters.filter(c =>!used.has(c.index)),
outline,
};
}

/* ================================================================
* 3. chapterTargets：每章字数 vs 目标
*
* targetPerChapter 非法（非有限数 / <= 0）时回落到 2000（与 app 的 dailyGoal 默认一致）。
* 返回 {
* target, totalChapters, metCount, metRate, totalWords, totalTarget, totalDiff,
* averageWords（保留 1 位小数）,
* chapters: [{ id, index, title, status, words, target, diff, shortfall, met, ratio}],
* shortfallRanking: 只含欠字章（shortfall > 0），按欠字从多到少、同欠字按章序，
* 元素与 chapters 中同形（同一对象引用）。
*}
* diff = words - target（负数即欠字）；shortfall = max(0, target - words)；
* met = words >= target；ratio = words / target。
* 没有章节时 metRate 为 0。
* ================================================================ */

function chapterTargets(novel, targetPerChapter) {
const raw = Number(targetPerChapter);
const target = Number.isFinite(raw) && raw > 0? Math.floor(raw): 2000;
const chapters = asArray(novel && novel.chapters).map((c, index) => {
const words = wordCount(c && c.content);
return {
id: c && c.id!== undefined? c.id: null,
index,
title: asText(c && c.title),
status: asText(c && c.status) || "draft",
words,
target,
diff: words - target,
shortfall: Math.max(0, target - words),
met: words >= target,
ratio: round4(words / target),
};
});
const totalWords = chapters.reduce((s, c) => s + c.words, 0);
const metCount = chapters.filter(c => c.met).length;
return {
target,
totalChapters: chapters.length,
metCount,
metRate: chapters.length? round4(metCount / chapters.length): 0,
totalWords,
totalTarget: target * chapters.length,
totalDiff: totalWords - target * chapters.length,
averageWords: chapters.length? Math.round((totalWords / chapters.length) * 10) / 10: 0,
chapters,
shortfallRanking: chapters
.filter(c => c.shortfall > 0)
.sort((a, b) => b.shortfall - a.shortfall || a.index - b.index),
};
}

/* ================================================================
* 4. sceneCardsFromChapter：一章切场景卡
*
* 入参可以是章节对象 { title, content}，也可以直接是正文字符串。
* 场景边界（启发式，保守优先，宁可少切不错切）：
* a) 分隔行：整行只有符号且长度 >= 3，如 ***、---、———、···、===、✦✦✦、※※※；
* b) 场景标题行：「场景一 茶馆」「茶馆」「Scene 2 …」；
* c) 时间/地点行：位于章首或空行之后、长度 <= 30、无句末标点（。！？…），且
* 以时间词开头（清晨/夜里/翌日/三日后/与此同时/另一边…），或为短行，
* 或以「时间：」「地点：」开头。普通短段落（如「他推开门，走了进去」）不会误切。
* 单纯的空行只是分段，不切场景。
* 卡片 { index（1 起）, heading, words, preview, dialogueRatio}：
* heading —— 显式标题行原文；没有显式标题时为「场景 N」；
* words —— 场景正文字数（不含标题行与分隔行）；
* preview —— 正文压平空白后的前 60 字，超长加「…」；
* dialogueRatio —— 引号内对话字数 / words（引号口径与 core.analyzeText 一致），
* 空场景为 0。
* 空章 / 只有分隔行 -> 返回 []。连续分隔行、章首分隔行不产生空卡；
* 只有标题没有正文的场景保留（words 0），方便看出预留的场景。
* ================================================================ */

const SEPARATOR_RE = /^[\s*\-—–·•=~#✦※◇◆○●+]{3,}$/;
const TIME_WORD_RE = /^(?:清晨|早晨|上午|中午|午后|下午|傍晚|黄昏|入夜|夜里|深夜|午夜|凌晨|黎明|天亮|天黑|翌日|次日|第二天|三日后|数日后|几日后|多年后|数年后|与此同时|另一边|同一时间|片刻后|不久后|转眼|这时|此时|当夜|当晚|那天|那夜)/;
const SCENE_HEADING_RE = new RegExp("^(?:\u3010?场景\\s*(?:" + NUM_TOKEN + ")?\u3011?|scene\\s+\\d+)", "i");

function isTimePlaceHeading(line, prevBlankOrStart) {
if (!prevBlankOrStart) return false;
if (line.length > 30) return false;
if (/[。！？…]/.test(line)) return false; // 带句末标点的是正文句子
if (/^\u3010[^\u3011]{1,28}\u3011$/.test(line)) return true;
if (/^(?:时间|地点)[:：]/.test(line)) return true;
return TIME_WORD_RE.test(line);
}

function dialogueWordsOf(text) {
const re = /“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"\n]*)"/g;
let total = 0, m;
while ((m = re.exec(text))!== null) {
total += wordCount(m[1]?? m[2]?? m[3]?? m[4]?? "");
}
return total;
}

function sceneCardsFromChapter(chapter) {
const content = typeof chapter === "string"? chapter: asText(chapter && chapter.content);
const lines = content.replace(/\r\n?/g, "\n").split("\n");

const scenes = []; // { heading: string|null, bodyLines: []}
let current = null;
let prevBlankOrStart = true;
const startScene = (heading) => {
current = { heading: heading || null, bodyLines: []};
scenes.push(current);
};

for (const rawLine of lines) {
const line = rawLine.trim();
if (!line) { prevBlankOrStart = true; continue;}

if (SEPARATOR_RE.test(line)) {
current = null; // 下一段正文开新场景；连续/章首分隔不产生空卡
prevBlankOrStart = true;
continue;
}
if (SCENE_HEADING_RE.test(line) || isTimePlaceHeading(line, prevBlankOrStart)) {
startScene(line);
prevBlankOrStart = false;
continue;
}
if (!current) startScene(null);
current.bodyLines.push(line);
prevBlankOrStart = false;
}

return scenes
.filter(s => s.heading!== null || s.bodyLines.length > 0)
.map((s, i) => {
const body = s.bodyLines.join("\n");
const words = wordCount(body);
const flat = body.replace(/\s+/g, " ").trim();
return {
index: i + 1,
heading: s.heading || "场景 " + (i + 1),
words,
preview: flat.length > 60? flat.slice(0, 60) + "…": flat,
dialogueRatio: words? round4(dialogueWordsOf(body) / words): 0,
};
});
}

/* ================================================================
* 5. buildOutlinePrompt：AI 大纲提示词
*
* scope：'book' 全书 / 'volume' 分卷 / 'next-chapter' 下一章；
* 也接受别名 '全书' / '分卷' / '下一章' / 'nextChapter' / 'chapter'；
* 无法识别时按 'book' 处理。
* options：{ maxLength = 6000（提示词总长上限，字符数）, recentChapters = 3}
* 提示词包含：任务说明、书名/类型、简介（novel.intro）、人物设定卡、世界观设定卡、
* 已有大纲、最近章节的位置与节选（标题 + 开头/结尾节选，标注为摘要参考；
* 还没有章节时给出占位说明与下一章章号），以及输出格式要求——
* 要求 AI 用 parseOutlineNote 能直接解析的中文条目格式输出
* （第一卷 / 第X章 标题：摘要 / - 场景：… / 1. 节拍…），生成结果可粘回大纲卡。
* 超长时优先截断材料段（已有大纲、人物、世界观、简介、章节节选），
* 截断处标注「…（已截断）」；任务说明与输出要求始终保留。
* maxLength 小于固定文本时做最后兜底截断，保证返回值长度 <= maxLength。
* ================================================================ */

const SCOPE_ALIASES = {
book: "book", "全书": "book", whole: "book",
volume: "volume", "分卷": "volume", "卷": "volume",
"next-chapter": "next-chapter", nextChapter: "next-chapter",
chapter: "next-chapter", "下一章": "next-chapter", next: "next-chapter",
};

function truncateText(text, limit) {
const t = asText(text).trim();
if (t.length <= limit) return t;
if (limit <= 8) return t.slice(0, Math.max(0, limit));
return t.slice(0, limit - 6) + "…（已截断）";
}

function notesText(novel, type, perNoteLimit) {
return asArray(novel && novel.notes)
.filter(n => n && n.type === type && (asText(n.title).trim() || asText(n.content).trim()))
.map(n => {
const title = asText(n.title).trim();
const body = truncateText(n.content, perNoteLimit);
return title? title + "：" + body: body;
})
.join("\n");
}

// 最近章节节选：开头 + 结尾各一段，中间省略；短章整段给出。
function chapterExcerpt(chapter) {
const flat = asText(chapter && chapter.content).replace(/\s+/g, " ").trim();
if (!flat) return "（本章暂无正文）";
if (flat.length <= 240) return flat;
return flat.slice(0, 120) + " …… " + flat.slice(-120);
}

function buildOutlinePrompt(novel, scope, options) {
const opts = options || {};
const maxLength = Number.isFinite(Number(opts.maxLength)) && Number(opts.maxLength) > 0
? Math.floor(Number(opts.maxLength)): 6000;
const recentCount = Number.isFinite(Number(opts.recentChapters)) && Number(opts.recentChapters) >= 0
? Math.floor(Number(opts.recentChapters)): 3;
const kind = SCOPE_ALIASES[asText(scope).trim()] || "book";

const n = novel || {};
const chapters = asArray(n.chapters);
const nextChapterNo = chapters.length + 1;

const taskByScope = {
book: "请为这部小说规划全书大纲：划分 3-5 卷，每卷 8-15 章，写清每卷的主线目标、核心冲突与卷末高潮，并让伏笔有埋有收。",
volume: "请为这部小说规划下一卷的分卷大纲：共 10-15 章，承接已有大纲与最近章节，写清本卷的主线目标、核心冲突、关键转折与卷末高潮，章号从第" + nextChapterNo + "章起连续编号。",
"next-chapter": "请为这部小说规划下一章（第" + nextChapterNo + "章）的场景大纲：拆成 3-6 个场景，紧接最近章节的结尾，写清每个场景的目标、冲突、转折，章末留一个钩子。",
};

const head = [
"你是一位资深中文小说大纲策划，擅长结构清晰、冲突递进的长篇规划。",
taskByScope[kind],
"",
"\u3010作品\u3011" + (asText(n.title).trim() || "（未命名）") + (asText(n.genre).trim()? "（类型：" + asText(n.genre).trim() + "）": ""),
].join("\n");

const requirements = [
"\u3010输出要求\u3011",
"只输出大纲条目，不要写正文，不要解释你的思路，用中文，严格按以下格式逐行输出：",
"第一卷 卷名：本卷主线一句话",
"第X章 章节标题：本章目标、冲突与转折一句话",
"- 场景：地点与事件一句话",
"1. 关键节拍一句话",
kind === "next-chapter"
? "先写一行「第" + nextChapterNo + "章 标题：本章一句话梗概」，再逐个场景列出场景行与节拍行。"
: "每一章下面跟 2-4 行场景或节拍；人物言行与已有设定保持一致，不要推翻已有大纲，只在其基础上续排与细化。",
].join("\n");

// 材料段：[标题, 正文, 初始预算]；正文为空的段整段省略（最近章节段除外，始终给出位置说明）。
const recent = chapters.slice(-recentCount);
const recentText = recent.length
? "已写到第" + chapters.length + "章，下一章是第" + nextChapterNo + "章。最近章节摘要参考（正文节选）：\n" +
recent.map(c => "《" + (asText(c && c.title).trim() || "未命名章节") + "》" + chapterExcerpt(c)).join("\n")
: "尚无已写章节，下一章是第" + nextChapterNo + "章（第一章），请从开篇规划。";

const sections = [
["\u3010简介\u3011", asText(n.intro).trim(), 600],
["\u3010人物\u3011", notesText(n, "人物", 300), 1200],
["\u3010世界观\u3011", notesText(n, "世界观", 300), 800],
["\u3010已有大纲\u3011", notesText(n, "大纲", 2000), 2000],
["\u3010最近章节\u3011", recentText, 1500],
].filter(([, body]) => body);

const assemble = (budgets) => {
const parts = [head];
sections.forEach(([title, body], i) => {
parts.push(title + "\n" + truncateText(body, budgets[i]));
});
parts.push(requirements);
return parts.join("\n\n");
};

let budgets = sections.map(([,, budget]) => budget);
let prompt = assemble(budgets);
// 超长时轮流砍当前最长的材料段预算，直到装得下（每段至少保留 60 字）。
while (prompt.length > maxLength) {
let longest = -1;
budgets.forEach((b, i) => {
if (b > 60 && (longest === -1 || b > budgets[longest])) longest = i;
});
if (longest === -1) break;
budgets[longest] = Math.max(60, Math.floor(budgets[longest] * 0.7));
prompt = assemble(budgets);
}
if (prompt.length > maxLength) {
// 兜底：保留任务说明与输出要求，中间硬截断。
const keepTail = Math.min(requirements.length + 2, Math.floor(maxLength / 2));
const keepHead = Math.max(0, maxLength - keepTail - 8);
prompt = prompt.slice(0, keepHead) + "\n…（已截断）\n" + prompt.slice(prompt.length - keepTail);
if (prompt.length > maxLength) prompt = prompt.slice(0, maxLength);
}
return prompt;
}

return {
parseOutlineNote,
outlineCoverage,
chapterTargets,
sceneCardsFromChapter,
buildOutlinePrompt,
wordCount,
chapterNumberOf,
};
});
