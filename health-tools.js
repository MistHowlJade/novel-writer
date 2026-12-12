"use strict";
/*
* 墨间 · 全书健康检查纯函数模块（health-tools）
* 浏览器中挂到 window.MojianHealthTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / story-tools。所有函数只读入参，不修改 novel。
*
* 数据结构：
* novel = { title,
* chapters: [{ id, title, content, status, trashed}],
* notes: [{ type, title, content}]} // type === '人物' 为人物卡
* 约定：
* - 回收站章节（trashed 为真值）一律排除；chapterIndex 始终是 novel.chapters 中的原始下标，
* 方便 UI 定位回原章节（被排除的章节不会出现在结果里）。
* - 字数口径与 core.js 一致：去掉全部空白后的字符数。
* - 人物名从人物卡标题清洗（取首个有效候选，一卡一人），提及统计只数正文 content，
* 不数章节标题与设定卡内容。
*
* API：
* nearDuplicateParagraphs(novel, { minChars=30, threshold=0.85, maxResults=200})
* -> [{ a:{chapterIndex,paragraphIndex,excerpt}, b:{...}, similarity}]
* suspectedNameTypos(novel, options?)
* -> [{ name, variant, chapterIndex, count, excerpt, diffIndex}]
* dormantCharacters(novel, { dormantChapters=20})
* -> [{ name, status:'never'|'dormant', mentions, firstChapterIndex,
* lastChapterIndex, chaptersSinceLast}]
* chapterPaceIssues(novel, { longChapter=8000, shortChapter=500, ratioThreshold=2})
* -> [{ kind, chapterIndex, chapterTitle, wordCount, prevWordCount?, ratio?, message}]
* chapterHookStats(novel)
* -> { total, emptyChapters, counts, ratios, flatChapters, chapters}
* healthCheck(novel, options) -> { issues:[{kind,severity,chapterIndex,message,excerpt}], summary}
*
* 近似重复的性能策略（避免大书 O(n²) 全比较卡死）：
* 1. 段落先归一化（去空白/标点/符号），长度 < minChars 的段落直接丢弃；
* 2. 完全相同的段落先按归一化文本哈希分组，组内直接 similarity=1，不做两两 Dice；
* 近似比较只在每组的「代表段落」之间进行，命中后再展开到组内成员（展开有上限）；
* 3. 代表段落之间用字符二元组集合的 Dice 相似度，但候选对不做全比较：
* Dice >= t 等价于 Jaccard >= t/(2-t)，据此做经典的 prefix filtering——
* 二元组按全书文档频率升序（稀有在前）排序，每段只把前
* |A| - ceil(J*|A|) + 1 个二元组放入倒排索引；两段若 Dice 达标必然共享
* 至少一个前缀二元组，所以只需比较共享前缀二元组的段落对；
* 4. 候选对再过长度过滤（集合大小比必须落在 [J, 1/J] 内）才算 Dice 交集；
* 5. 兜底上限：单个二元组的倒排桶超过 MAX_BUCKET 段时跳过该桶（多为套话段落，
* 完全相同的已由哈希分组检出）；候选对与结果生成都有硬上限，超限截断并在
* 结果上以 similarity 降序保留最可疑的 maxResults 条。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianHealthTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) { return v == null? "": String(v);}
function chaptersOf(novel) { return novel && Array.isArray(novel.chapters)? novel.chapters: [];}
function notesOf(novel) { return novel && Array.isArray(novel.notes)? novel.notes: [];}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
// 与 core.js 一致的字数口径：去全部空白后计字符。
function wordCount(text) { return asText(text).replace(/\s/g, "").length;}
function clampNum(v, fallback, min, max) {
const n = Number(v);
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max));}
function round4(n) { return Math.round(n * 10000) / 10000;}

// 有效章节（排除回收站与非对象），保留原始下标与在有效序列中的位置。
function activeChapters(novel) {
const out = [];
chaptersOf(novel).forEach((ch, i) => {
if (!ch || typeof ch!== "object" || ch.trashed) return;
out.push({
chapter: ch,
chapterIndex: i,
activePos: out.length,
title: chapterTitle(ch, i),
content: asText(ch.content)
});
});
return out;
}

// 截断摘录：压空白，超长时保留头部 + 省略号。
function excerptOf(text, cap) {
const s = asText(text).replace(/\s+/g, " ").trim();
const limit = cap || 80;
return s.length <= limit? s: s.slice(0, limit - 1) + "…";
}
// 命中点上下文摘录：前后各取 radius 字。
function contextExcerpt(text, index, length, radius) {
const r = radius == null? 20: radius;
const start = Math.max(0, index - r);
const end = Math.min(text.length, index + length + r);
let s = text.slice(start, end).replace(/\s+/g, " ").trim();
if (start > 0) s = "…" + s;
if (end < text.length) s += "…";
return s;
}
// 非重叠出现次数（indexOf 扫描）。
function countOccurrences(text, needle) {
if (!needle) return 0;
let count = 0, from = 0;
for (;;) {
const i = text.indexOf(needle, from);
if (i < 0) return count;
count++;
from = i + needle.length;
}
}

/* ================= 人物名清洗（自实现，不依赖 story-tools） ================= */

const ROLE_WORDS = new Set([
"主角", "女主", "男主", "女配", "男配", "配角", "反派", "人物", "角色", "主人公",
"主要人物", "重要人物", "次要人物", "核心人物", "女主人公", "男主人公",
"师父", "师傅", "徒弟", "父亲", "母亲", "哥哥", "姐姐", "弟弟", "妹妹",
"朋友", "敌人", "恋人", "丈夫", "妻子", "老师", "学生", "侍女", "丫鬟", "管家",
"皇帝", "皇后", "太子", "公主", "王爷", "将军", "掌门", "长老", "少年", "少女",
"姑娘", "公子", "小姐", "夫人", "先生", "师兄", "师姐", "师弟", "师妹",
"boss", "npc", "NPC"
]);
const GENERIC_WORDS = new Set([
"未命名", "待定", "暂无", "无名", "某人", "新人", "新人物", "人物卡", "角色卡",
"设定", "设定卡", "人物设定", "角色设定", "小传", "档案", "介绍", "简介", "无",
"名字", "姓名", "路人", "群像", "其他", "其它", "待补充", "未知"
]);
const NAME_SUFFIXES = ["人物设定卡", "设定卡", "人物卡", "角色卡", "人物设定", "角色设定",
"小传", "档案", "设定", "介绍", "分析", "成长史", "生平", "背景", "性格"];

// 单个候选片段清洗+校验，返回名字或 null。
function cleanNameCandidate(raw) {
let s = asText(raw).trim()
.replace(/^[#>\s]+/, "")
.replace(/^[「『《\]）)]+$/, "")
.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
.trim();
if (!s) return null;
for (const suf of NAME_SUFFIXES) {
if (s.length > suf.length && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break;}
}
// 剥紧贴的角色词前缀/后缀（女主林晚 / 林晚女主），剥完至少剩 2 字。
let changed = true;
while (changed) {
changed = false;
for (const w of ROLE_WORDS) {
if (w.length >= 2 && s.length - w.length >= 2 && s.startsWith(w)) { s = s.slice(w.length); changed = true;}
else if (w.length >= 2 && s.length - w.length >= 2 && s.endsWith(w)) { s = s.slice(0, -w.length); changed = true;}
}
}
if (/^[一-鿿\s]+$/.test(s)) s = s.replace(/\s+/g, "");
s = s.replace(/[，。！？；、,.!?;:：·•・|/\\~～\-—–_]+$/g, "").trim();
if (s.length < 2 || s.length > 8) return null; // 单字名误报太多，跳过
if (ROLE_WORDS.has(s) || GENERIC_WORDS.has(s)) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null; // 含句读的是句子不是名字
if (/^\d+$/.test(s)) return null;
if (/^(.)\1+$/.test(s)) return null;
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

// 人物卡标题 -> 人名：先去掉括号标注，再按分隔符切段取首个有效候选。
// 「主角 · 林晚秋」-> 林晚秋；「林晚秋（女主）」-> 林晚秋；「人物：沈照」-> 沈照。
function parseCharacterName(title) {
let s = asText(title).trim()
.replace(/^[#>\s]+/, "")
.replace(/^(?:\d{1,3}|[①-⑳])\s*[.、)）:：]\s*/, "")
.replace(/[（(\]]*[）)】\]]/g, " ")
.trim();
if (!s) return null;
const segments = s.split(/[·•・|/／、:：\-—–~～]+/).map(x => x.trim()).filter(Boolean);
for (const seg of segments) {
const name = cleanNameCandidate(seg);
if (name) return name;
}
return cleanNameCandidate(s);
}

function isCharacterNote(note) {
if (!note || typeof note!== "object") return false;
const t = asText(note.type).trim();
return t === "人物" || t.indexOf("人物") >= 0 || /^character$/i.test(t);
}

// 人物卡人名清单（去重，一卡一人，保留卡顺序）。
function characterNames(novel) {
const seen = new Set();
const out = [];
for (const note of notesOf(novel)) {
if (!isCharacterNote(note)) continue;
const name = parseCharacterName(note.title);
if (name &&!seen.has(name)) { seen.add(name); out.push(name);}
}
return out;
}

/* ================= 1. 近似重复段落 ================= */

const MAX_BUCKET = 100; // 单个二元组倒排桶上限，超限跳过（套话段落）
const MAX_CANDIDATES = 200000; // 候选对硬上限，防病态输入卡死

// 归一化：去空白/标点/符号，只留文字本身参与比较。
function normalizeParagraph(text) {
return asText(text).replace(/[\s\p{P}\p{S}]/gu, "");
}
function bigramSet(s) {
const set = new Set();
for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
return set;
}
// minInter：交集至少要达到的个数，达不到时提前退出（返回 -1 表示肯定不达标）。
function diceSimilarity(setA, setB, minInter) {
if (!setA.size ||!setB.size) return 0;
const small = setA.size <= setB.size? setA: setB;
const large = small === setA? setB: setA;
let inter = 0, seen = 0;
for (const g of small) {
if (large.has(g)) inter++;
seen++;
if (minInter && inter + (small.size - seen) < minInter) return -1;
}
return (2 * inter) / (setA.size + setB.size);
}

function nearDuplicateParagraphs(novel, options) {
const opts = options || {};
const minChars = clampInt(opts.minChars, 30, 2, 100000);
const threshold = clampNum(opts.threshold, 0.85, 0.1, 1);
const maxResults = clampInt(opts.maxResults, 200, 1, 10000);
// 结果生成上限：先多生成一些再排序截断，避免病态重复把内存撑爆。
const genCap = Math.max(1000, maxResults * 5);

// 收集段落（按行切分，空行/单换行都算段界）。
const paras = [];
for (const ch of activeChapters(novel)) {
const lines = ch.content.split(/\n+/);
let paraIndex = 0;
for (const line of lines) {
const raw = line.trim();
if (!raw) continue;
const normalized = normalizeParagraph(raw);
if (normalized.length >= minChars) {
paras.push({
chapterIndex: ch.chapterIndex,
paragraphIndex: paraIndex,
excerpt: excerptOf(raw, 80),
normalized
});
}
paraIndex++;
}
}
if (paras.length < 2) return [];

const results = [];
function emit(a, b, similarity) {
if (results.length >= genCap) return;
// a 在前（按章节、段落序），保证输出稳定。
const first = (a.chapterIndex < b.chapterIndex ||
(a.chapterIndex === b.chapterIndex && a.paragraphIndex <= b.paragraphIndex))? a: b;
const second = first === a? b: a;
results.push({
a: { chapterIndex: first.chapterIndex, paragraphIndex: first.paragraphIndex, excerpt: first.excerpt},
b: { chapterIndex: second.chapterIndex, paragraphIndex: second.paragraphIndex, excerpt: second.excerpt},
similarity: round4(similarity)
});
}

// 第一步：完全相同段落哈希分组，组内 similarity=1。
const groups = new Map(); // normalized -> [para...]
for (const p of paras) {
const g = groups.get(p.normalized);
if (g) g.push(p); else groups.set(p.normalized, [p]);
}
const reps = []; // 每组代表段落（首个成员）+ 组员
for (const members of groups.values()) {
for (let i = 0; i < members.length; i++) {
for (let j = i + 1; j < members.length; j++) emit(members[i], members[j], 1);
}
reps.push({ para: members[0], members, bigrams: bigramSet(members[0].normalized)});
}
if (reps.length < 2) return sortAndCap(results, maxResults);

// 第二步：代表段落间近似比较，prefix filtering 生成候选对。
// Dice >= t <=> Jaccard >= t/(2-t)。
const jaccard = threshold / (2 - threshold);
// 二元组全书文档频率（在代表段落中出现于几段），用于前缀排序（稀有在前）。
const df = new Map();
for (const rep of reps) for (const g of rep.bigrams) df.set(g, (df.get(g) || 0) + 1);

const index = new Map(); // prefix bigram -> [repIdx...]
reps.forEach((rep, idx) => {
const sorted = Array.from(rep.bigrams).sort((x, y) => (df.get(x) - df.get(y)) || (x < y? -1: 1));
const prefixLen = Math.max(1, sorted.length - Math.ceil(jaccard * sorted.length) + 1);
rep.prefix = sorted.slice(0, prefixLen);
for (const g of rep.prefix) {
const bucket = index.get(g);
if (bucket) bucket.push(idx); else index.set(g, [idx]);
}
});

const seenPairs = new Set();
let candidateCount = 0;
outer:
for (const bucket of index.values()) {
if (bucket.length < 2 || bucket.length > MAX_BUCKET) continue; // 套话桶跳过
for (let i = 0; i < bucket.length; i++) {
for (let j = i + 1; j < bucket.length; j++) {
const x = bucket[i], y = bucket[j];
const ra = reps[x], rb = reps[y];
// 长度过滤：集合大小比超出 [J, 1/J] 不可能达标（先过滤再去重，省内存）。
const sizeRatio = ra.bigrams.size / rb.bigrams.size;
if (sizeRatio < jaccard || sizeRatio > 1 / jaccard) continue;
const key = x < y? x * reps.length + y: y * reps.length + x;
if (seenPairs.has(key)) continue;
seenPairs.add(key);
if (++candidateCount > MAX_CANDIDATES) break outer;
const minInter = Math.ceil(threshold * (ra.bigrams.size + rb.bigrams.size) / 2);
const sim = diceSimilarity(ra.bigrams, rb.bigrams, minInter);
if (sim < threshold) continue;
// 展开到两组全部成员（受 genCap 限制）。
for (const pa of ra.members) {
for (const pb of rb.members) emit(pa, pb, sim);
}
}
}
}
return sortAndCap(results, maxResults);
}

function sortAndCap(results, maxResults) {
results.sort((x, y) =>
(y.similarity - x.similarity) ||
(x.a.chapterIndex - y.a.chapterIndex) ||
(x.b.chapterIndex - y.b.chapterIndex) ||
(x.a.paragraphIndex - y.a.paragraphIndex) ||
(x.b.paragraphIndex - y.b.paragraphIndex));
return results.slice(0, maxResults);
}

/* ================= 2. 疑似人名错字 ================= */

// 差异字若是这类高频虚词/动词，多半是切分假象（如「和小明」的和、「林晚走」的走），
// 不是错字——真错字通常是形近/音近的实字（如秋->湫）。
const FUNCTION_CHARS = new Set(Array.from(
"的了着过是在有和与对向跟把被给让就也都还又再很不没说走看笑问听想去来回" +
"上下里外中边间前后时后前这那他她它们我你您谁什么怎么为何因为所以但是" +
"却而或若如当从到于为以之其此该已将要会能可得地么呢吗吧啊呀哦嗯"
));
// 变体本身是常见词时不报（多为两字名撞上普通词，如林晚->林间、江枫->江边）。
const COMMON_WORDS = new Set([
"林间", "林下", "江边", "江南", "江北", "河边", "海边", "山间", "山上", "山下",
"水边", "天边", "云端", "风中", "雨中", "雪地", "月下", "日出", "白天", "黑夜",
"清晨", "黄昏", "夜晚", "晚间", "早上", "晚上", "中午", "今天", "明天", "昨天",
"时间", "时候", "地方", "东西", "事情", "问题", "朋友", "老师", "学生", "家人",
"窗外", "门外", "屋里", "房里", "路上", "桥上", "城里", "村里", "院里", "心里",
"手里", "眼前", "身后", "身前", "旁边", "对面", "远处", "近处", "深处", "高处",
"低处", "暗处", "明处", "空中", "地下", "地上", "天上", "水里", "火里", "梦里",
"林晚间", "清风明月", "明月清风"
]);
// 变体后接这些字，多半是方位/普通名词用法（林间里、江边上），不像人名。
const LOCATIVE_AFTER = new Set(Array.from("里上下中外边间旁内"));
// 变体后接这些字/词，像人名作主语（说道、点头、转身……）或宾语收束。
const NAME_LIKE_AFTER = new Set(Array.from(
"说道问笑哭喊叫看望听想点头摇头走站坐躺跑跳伸抬低转回睁闭皱叹愣怔惊" +
"是是在被把将向对跟和与的，。！？：；、…—）」』”’"
));
// 变体前接这些字，像人名作宾语（看见林晚湫、对林晚湫说……）。
const NAME_LIKE_BEFORE = new Set(Array.from(
"见着了过对向跟和与被把将叫喊问看望听是，。！？：；、…—（「『“‘"
));

function isCjk(ch) { return ch >= "一" && ch <= "鿿";}

function suspectedNameTypos(novel, options) {
const opts = options || {};
const minExact = clampInt(opts.minExactMentions, 2, 1, 1000);
// 只查纯中文名（2~6 字）：带字母/间隔号的名字一字之差的扫描口径不成立。
const names = characterNames(novel).filter(n =>
n.length >= 2 && n.length <= 6 && Array.from(n).every(isCjk));
if (!names.length) return [];
const nameSet = new Set(names);
const chapters = activeChapters(novel);
if (!chapters.length) return [];

// 正名全书出现次数（变体必须比正名少，才像偶发错字而非另一人/别名）。
const exactCounts = new Map(names.map(n => [n, 0]));
for (const ch of chapters) {
for (const name of names) {
exactCounts.set(name, exactCounts.get(name) + countOccurrences(ch.content, name));
}
}
const candidates = names.filter(n => exactCounts.get(n) >= minExact);
if (!candidates.length) return [];

// 设定卡里出现过的变体视为有意为之（别名/另一人），不报。
const notesText = notesOf(novel)
.map(n => asText(n && n.title) + "\n" + asText(n && n.content)).join("\n");

// 扫描索引：相差一字 => 前两位至少一位相同，按 (长度, 位置0/1 的字) 建索引，
// 每章正文单遍扫描，只对索引命中的名字算 Hamming 距离，避免 名字数×全文 的全比较。
const lengths = Array.from(new Set(candidates.map(n => n.length)));
const anchor = new Map(); // "len:pos:char" -> [name...]
for (const name of candidates) {
for (const pos of [0, 1]) {
const key = name.length + ":" + pos + ":" + name[pos];
const arr = anchor.get(key);
if (arr) arr.push(name); else anchor.set(key, [name]);
}
}

// (name|variant) -> { name, variant, diffIndex, total, nameLike, byChapter: Map}
const found = new Map();

for (const ch of chapters) {
const text = ch.content;
// 本章所有正名的出现区间：与正名重叠的变体窗口不算（如长名里截出的短窗口）。
const exactIntervals = [];
for (const name of names) {
let from = 0;
for (;;) {
const i = text.indexOf(name, from);
if (i < 0) break;
exactIntervals.push([i, i + name.length]);
from = i + 1;
}
}
const overlapsExact = (start, end) =>
exactIntervals.some(([s, e]) => start < e && s < end);

for (let i = 0; i + 1 < text.length; i++) {
if (!isCjk(text[i]) ||!isCjk(text[i + 1])) continue;
const hitNames = new Set();
for (const len of lengths) {
if (i + len > text.length) continue;
for (const pos of [0, 1]) {
const arr = anchor.get(len + ":" + pos + ":" + text[i + pos]);
if (arr) for (const n of arr) hitNames.add(n);
}
}
if (!hitNames.size) continue;
for (const name of hitNames) {
const len = name.length;
if (i + len > text.length) continue;
const window = text.slice(i, i + len);
if (!Array.from(window).every(isCjk)) continue; // 跨标点窗口不算
let diff = -1, diffs = 0;
for (let k = 0; k < len; k++) {
if (window[k]!== name[k]) { diffs++; diff = k; if (diffs > 1) break;}
}
if (diffs!== 1) continue;
const variant = window;
if (nameSet.has(variant)) continue; // 是另一位人物的正名
if (COMMON_WORDS.has(variant)) continue; // 常见词
if (FUNCTION_CHARS.has(variant[diff])) continue; // 切分假象（和小明/林晚走）
if (overlapsExact(i, i + len)) continue; // 与正名出现重叠
const before = i > 0? text[i - 1]: "";
const after = i + len < text.length? text[i + len]: "";
if (LOCATIVE_AFTER.has(after)) continue; // 方位用法，不像人名
const nameLike =!after || NAME_LIKE_AFTER.has(after) ||
!before || NAME_LIKE_BEFORE.has(before);
const key = name + "|" + variant;
let rec = found.get(key);
if (!rec) {
rec = { name, variant, diffIndex: diff, total: 0, nameLike: 0, byChapter: new Map()};
found.set(key, rec);
}
rec.total++;
if (nameLike) rec.nameLike++;
let per = rec.byChapter.get(ch.chapterIndex);
if (!per) {
per = { count: 0, excerpt: contextExcerpt(text, i, len, 20)};
rec.byChapter.set(ch.chapterIndex, per);
}
per.count++;
}
}
}

const out = [];
for (const rec of found.values()) {
// 变体必须比正名少见；且至少半数出现处上下文像人名（防常见词误报）。
if (rec.total >= exactCounts.get(rec.name)) continue;
if (rec.nameLike < Math.ceil(rec.total / 2)) continue;
if (notesText.indexOf(rec.variant) >= 0) continue;
for (const [chapterIndex, per] of rec.byChapter) {
out.push({
name: rec.name,
variant: rec.variant,
chapterIndex,
count: per.count,
excerpt: per.excerpt,
diffIndex: rec.diffIndex
});
}
}
out.sort((x, y) =>
(x.chapterIndex - y.chapterIndex) || (y.count - x.count) ||
(x.name < y.name? -1: x.name > y.name? 1: 0));
return out;
}

/* ================= 3. 久未出场 / 从未登场人物 ================= */

function dormantCharacters(novel, options) {
const opts = options || {};
const dormantChapters = clampInt(opts.dormantChapters, 20, 1, 100000);
const names = characterNames(novel);
const chapters = activeChapters(novel);
const out = [];
for (const name of names) {
let mentions = 0;
let firstChapterIndex = null, lastChapterIndex = null, lastActivePos = -1;
for (const ch of chapters) {
const c = countOccurrences(ch.content, name);
if (c > 0) {
mentions += c;
if (firstChapterIndex === null) firstChapterIndex = ch.chapterIndex;
lastChapterIndex = ch.chapterIndex;
lastActivePos = ch.activePos;
}
}
if (mentions === 0) {
out.push({
name, status: "never", mentions: 0,
firstChapterIndex: null, lastChapterIndex: null, chaptersSinceLast: null
});
} else {
const chaptersSinceLast = chapters.length - 1 - lastActivePos;
if (chaptersSinceLast >= dormantChapters) {
out.push({
name, status: "dormant", mentions,
firstChapterIndex, lastChapterIndex, chaptersSinceLast
});
}
}
}
// 从未登场在前，其次按久未出场章数降序。
out.sort((x, y) => {
if (x.status!== y.status) return x.status === "never"? -1: 1;
return ((y.chaptersSinceLast || 0) - (x.chaptersSinceLast || 0)) ||
(x.name < y.name? -1: x.name > y.name? 1: 0);
});
return out;
}

/* ================= 4. 章节字数节奏异常 ================= */

function chapterPaceIssues(novel, options) {
const opts = options || {};
const longChapter = clampInt(opts.longChapter, 8000, 1, 10000000);
const shortChapter = clampInt(opts.shortChapter, 500, 0, 10000000);
const ratioThreshold = clampNum(opts.ratioThreshold, 2, 1.01, 100);
const chapters = activeChapters(novel);
const counts = chapters.map(ch => wordCount(ch.content));
const out = [];

chapters.forEach((ch, pos) => {
const wc = counts[pos];
const base = { chapterIndex: ch.chapterIndex, chapterTitle: ch.title, wordCount: wc};
if (wc === 0) {
// 中间空章才报；末章为空多半是刚新建的章节，不打扰。
if (pos < chapters.length - 1) {
out.push(Object.assign({}, base, {
kind: "empty-chapter",
message: "「" + ch.title + "」是空章，后面还有章节，可能是漏写或误建。"
}));
}
} else if (wc > longChapter) {
out.push(Object.assign({}, base, {
kind: "too-long",
message: "「" + ch.title + "」" + wc + " 字，超过 " + longChapter + " 字，可考虑拆章。"
}));
} else if (wc < shortChapter) {
out.push(Object.assign({}, base, {
kind: "too-short",
message: "「" + ch.title + "」只有 " + wc + " 字，少于 " + shortChapter + " 字。"
}));
}
// 相邻章字数腰斩/翻倍：两章都非空且较大者至少 1000 字才报，
// 避免短章之间（100 -> 300 字）也触发噪声。
if (pos > 0) {
const prev = counts[pos - 1];
if (prev > 0 && wc > 0 && Math.max(prev, wc) >= 1000) {
const ratio = wc / prev;
if (ratio <= 1 / ratioThreshold) {
out.push(Object.assign({}, base, {
kind: "pace-drop", prevWordCount: prev, ratio: round4(ratio),
message: "「" + ch.title + "」" + wc + " 字，不到上一章 " + prev + " 字的一半，节奏明显变短。"
}));
} else if (ratio >= ratioThreshold) {
out.push(Object.assign({}, base, {
kind: "pace-surge", prevWordCount: prev, ratio: round4(ratio),
message: "「" + ch.title + "」" + wc + " 字，是上一章 " + prev + " 字的 " +
(Math.round(ratio * 10) / 10) + " 倍，节奏明显变长。"
}));
}
}
}
});

const kindOrder = { "empty-chapter": 0, "too-long": 1, "too-short": 2, "pace-drop": 3, "pace-surge": 4};
out.sort((x, y) =>
(x.chapterIndex - y.chapterIndex) || ((kindOrder[x.kind] || 9) - (kindOrder[y.kind] || 9)));
return out;
}

/* ================= 5. 章末钩子分类 ================= */

const HOOK_LABELS = { question: "问句", dialogue: "对话", suspense: "悬念", flat: "平淡收束"};
// 悬念信号词（多字为主，避免单字「却/竟」把平淡收束也算成钩子）。
const SUSPENSE_SIGNALS = [
"突然", "忽然", "竟然", "没想到", "谁知", "就在这时", "就在此时", "下一刻",
"原来", "秘密", "真相", "危险", "消失", "响起", "传来", "黑影", "脚步声",
"敲门", "不对劲", "异样", "诡异", "尖叫", "救命", "住手", "等等", "尚未",
"即将", "却见", "只见", "门外", "身后", "倒吸", "心头一紧", "愣住", "怔住",
"惊醒", "惊呼", "失踪", "尸体", "鲜血", "刀光", "剑光", "杀气", "陷阱",
"阴谋", "背叛", "身份", "竟然是", "居然", "莫非", "难道", "究竟", "到底",
"未曾", "还没", "来不及", "千钧一发", "生死", "绝境", "异变", "异象"
];
const QUOTE_RE = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/;

// 单章章末分类：优先级 问句 > 对话 > 悬念 > 平淡收束。
function classifyEnding(content) {
const paragraphs = asText(content).split(/\n+/).map(p => p.trim()).filter(Boolean);
if (!paragraphs.length) return null;
const last = paragraphs[paragraphs.length - 1];
// 去掉尾部闭合引号/括号，看真正的收束标点。
const stripped = last.replace(/[\s”’」』）)\]】]+$/g, "");
const tail = stripped.slice(-80);
let kind = "flat";
if (/[？?]$/.test(stripped) || /(吗|呢|么)[。．.]$/.test(stripped)) {
kind = "question";
} else if (QUOTE_RE.test(last) &&
(/[”」』"]$/.test(last) || /(说|道|问|喊|叫|笑|叹)[。！？…]*$/.test(stripped))) {
kind = "dialogue";
} else if (/[！!]$/.test(stripped) || /(……|\.\.\.|——|—)$/.test(stripped) ||
SUSPENSE_SIGNALS.some(w => tail.indexOf(w) >= 0)) {
kind = "suspense";
}
// 摘录取章末尾部，太长时前面加省略号。
const excerpt = last.length <= 60? last: "…" + last.slice(-59);
return { kind, excerpt: excerpt.replace(/\s+/g, " ")};
}

function chapterHookStats(novel) {
const chapters = activeChapters(novel);
const counts = { question: 0, dialogue: 0, suspense: 0, flat: 0};
const flatChapters = [];
const perChapter = [];
let emptyChapters = 0;
for (const ch of chapters) {
const ending = classifyEnding(ch.content);
if (!ending) { emptyChapters++; continue;}
counts[ending.kind]++;
perChapter.push({
chapterIndex: ch.chapterIndex, title: ch.title,
kind: ending.kind, excerpt: ending.excerpt
});
if (ending.kind === "flat") {
flatChapters.push({ chapterIndex: ch.chapterIndex, title: ch.title, excerpt: ending.excerpt});
}
}
const total = perChapter.length;
const ratios = {};
for (const k of Object.keys(counts)) ratios[k] = total? round4(counts[k] / total): 0;
return { total, emptyChapters, counts, ratios, flatChapters, chapters: perChapter};
}

/* ================= 6. 汇总健康检查 ================= */

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2};

function healthCheck(novel, options) {
const opts = options || {};
const chapters = activeChapters(novel);
const trashedCount = chaptersOf(novel).filter(c => c && typeof c === "object" && c.trashed).length;
const issues = [];

const nearDups = nearDuplicateParagraphs(novel, opts);
for (const d of nearDups) {
issues.push({
kind: "near-duplicate",
severity: d.similarity >= 0.95? "high": "medium",
chapterIndex: d.a.chapterIndex,
message: "第 " + (d.a.chapterIndex + 1) + " 章与第 " + (d.b.chapterIndex + 1) +
" 章有近似重复段落（相似度 " + Math.round(d.similarity * 100) + "%），疑似复制未改。",
excerpt: d.a.excerpt
});
}

const typos = suspectedNameTypos(novel, opts);
for (const t of typos) {
issues.push({
kind: "name-typo",
severity: "medium",
chapterIndex: t.chapterIndex,
message: "疑似人名错字：「" + t.variant + "」应为「" + t.name + "」（本章出现 " + t.count + " 次）。",
excerpt: t.excerpt
});
}

const dormant = dormantCharacters(novel, opts);
for (const d of dormant) {
if (d.status === "never") {
issues.push({
kind: "never-appeared",
severity: "medium",
chapterIndex: null,
message: "人物「" + d.name + "」有设定卡但从未在正文中登场。",
excerpt: ""
});
} else {
issues.push({
kind: "dormant-character",
severity: d.chaptersSinceLast >= (opts.dormantChapters || 20) * 2? "medium": "low",
chapterIndex: d.lastChapterIndex,
message: "人物「" + d.name + "」已 " + d.chaptersSinceLast + " 章未出场（上次在第 " +
(d.lastChapterIndex + 1) + " 章）。",
excerpt: ""
});
}
}

const pace = chapterPaceIssues(novel, opts);
const paceSeverity = {
"empty-chapter": "high", "too-long": "medium", "too-short": "low",
"pace-drop": "low", "pace-surge": "low"
};
for (const p of pace) {
let severity = paceSeverity[p.kind] || "low";
if ((p.kind === "pace-drop" && p.ratio <= 1 / 3) ||
(p.kind === "pace-surge" && p.ratio >= 3)) severity = "medium";
issues.push({
kind: p.kind, severity, chapterIndex: p.chapterIndex,
message: p.message, excerpt: ""
});
}

const hookStats = chapterHookStats(novel);
// 平淡收束只在占比过高时汇总报一条，避免逐章刷屏；逐章清单在 summary.hookStats。
if (hookStats.total >= 5 && hookStats.ratios.flat >= 0.5) {
issues.push({
kind: "flat-ending",
severity: "low",
chapterIndex: null,
message: "章末平淡收束占 " + Math.round(hookStats.ratios.flat * 100) + "%（" +
hookStats.counts.flat + "/" + hookStats.total + " 章），可考虑在章末留钩子。",
excerpt: hookStats.flatChapters.length? hookStats.flatChapters[0].excerpt: ""
});
}

issues.sort((x, y) =>
(SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity]) ||
((x.chapterIndex == null? Infinity: x.chapterIndex) -
(y.chapterIndex == null? Infinity: y.chapterIndex)) ||
(x.kind < y.kind? -1: x.kind > y.kind? 1: 0));

const bySeverity = { high: 0, medium: 0, low: 0};
const byKind = {};
for (const issue of issues) {
bySeverity[issue.severity]++;
byKind[issue.kind] = (byKind[issue.kind] || 0) + 1;
}
// 粗略健康分：100 起扣，high -8 / medium -4 / low -1，下限 0。仅供 UI 参考。
const score = Math.max(0, 100 - bySeverity.high * 8 - bySeverity.medium * 4 - bySeverity.low);

const summary = {
chapterCount: chapters.length,
trashedCount,
totalWords: chapters.reduce((sum, ch) => sum + wordCount(ch.content), 0),
characterCount: characterNames(novel).length,
issueCount: issues.length,
bySeverity,
byKind,
nearDuplicateCount: nearDups.length,
nameTypoCount: typos.length,
dormantCount: dormant.length,
paceIssueCount: pace.length,
hookStats: {
total: hookStats.total,
emptyChapters: hookStats.emptyChapters,
counts: hookStats.counts,
ratios: hookStats.ratios,
flatChapters: hookStats.flatChapters
},
score
};
return { issues, summary};
}

return {
nearDuplicateParagraphs,
suspectedNameTypos,
dormantCharacters,
chapterPaceIssues,
chapterHookStats,
healthCheck,
// 附带导出（UI/测试可用）：人物名清洗与钩子中文标签。
parseCharacterName,
HOOK_LABELS
};
});
