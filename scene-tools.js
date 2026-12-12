"use strict";
/*
* 墨间 · 场景板数据层纯函数模块（scene-tools）
* 浏览器中挂到 window.MojianSceneTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
* 不修改入参；非法入参一律容忍（返回空结果 / 零值），不抛错。文案为简体中文。
*
* 约定（与 app 其它模块一致）：
* - 字数口径与 core.js 一致：去掉全部空白后的字符数。
* - 段落口径与 core.js / rhythm-tools 一致：以换行分隔的非空行即一段
* （空行只是段间间隔，不另计段；场景分隔行不算段落）。
* - 场景分隔符口径与 narrative-tools 的 sceneCheck / isSceneSeparator 一致：
* 单独成行（整行 trim 后）命中以下任一即为场景分隔行：
* · 纯符号行：由 * - — – · •. … ~ = # _ ※ ☆ ★ ◆ ◇ ○ ● × ＊ － 等符号与空格
* 组成，符号个数 >= 3（如 ***、* * *、---、———、· · ·、※※※、###、===、~~~、……）；
* 例外：——（双破折号）单独成行也算分隔。
* · 场景标记行：方括号 / 圆括号包裹的场景、转场类标记（如全角方括号的
* 「场景二」、[场景]、（场景切换）、全角方括号的「第二幕」；括号内以
* 场景/转场/场次/切换/scene 开头，
* 或为「第X幕/场」）。
* 空行本身不算分隔。连续分隔行、章首 / 章尾分隔行产生的空场景不计数；
* 无分隔符时整章一场；正文为空（或只有空白 / 分隔符）时场景数为 0。
* - 对话字数口径与 rhythm-tools 一致：引号栈扫描「」『』“”‘’ 与英文双引号，
* 嵌套整段算一句、未闭合丢弃，只数引号内去空白字符；
* dialogueRatio = 对话字数 / 本场字数（均去空白，含引号本身），保留 4 位小数。
* - 出场人物口径与 cast-tools / rhythm-tools 一致：只认人物设定卡
* （notes 中 type 为「人物」，兼容「角色」）；标题以「/」「／」「|」分隔时
* 第一段为主名、其余段为别名（如「沈青/阿青」）；卡内正文「别名：晚晚、小晚」
* 一行（「又称 / 外号 / 昵称」同等对待）冒号后按「、，,/／|；;」拆出别名。
* 同名卡合并、别名并集；别名与他人主名冲突时以主名为准，重复别名只保留
* 先出现者。提及计数长词优先并遮罩命中区间，避免「青云」在「青云宗」里
* 重复计数；别名提及归一计入主名。主名 / 别名短于 options.minNameLength
* （默认 2）者忽略防误报。提及只数本场正文，不数分隔行与设定卡内容。
* - 本模块是单章工具：sceneBoard 不因 chapter.trashed 排除整章（是否展示
* 回收站章节由调用方决定，同 rhythm-tools 的 chapterTension）。
*
* API：
* splitScenes(content, options?) -> [{ index, startOffset, endOffset, text,
* words, paragraphs, dialogueWords, dialogueRatio, firstSentence, lastSentence}]
* content 可传正文字符串或章节对象（取.content）。
* startOffset / endOffset 为原文字符下标（UTF-16 code unit，同 String.slice），
* 已收紧到本场首尾非空白字符，故恒有 text === 原文.slice(startOffset, endOffset)，
* UI 可直接据此定位选中本场（不含分隔行与首尾空行）。
* firstSentence / lastSentence 为首 / 末句（以 。！？!? 断句，含紧随的闭引号），
* 截断到 options.sentenceLength（默认 40）字以内，超长以「…」收尾（总长不超上限）。
* sceneBoard(chapter, notes, options?) -> { title, scenes, summary, hints}
* chapter 可传章节对象或正文字符串；notes 为设定卡数组（或 { notes: [...]}）。
* scenes 在 splitScenes 基础上每场加 characters / flags：
* characters = [{ noteId, name, aliases, count, matchedNames}]，只含本场
* 提及 > 0 者，按提及数降序（同数按设定卡顺序）；
* flags = [{ type, label, message}]，提醒类型（阈值均可由 options 覆盖）：
* fragment-scene 碎片场景：words < fragmentWords（默认 100），且本章不止一场
* （同 narrative-tools：整章只有一场且很短是短章，不报碎片）；
* long-scene 超长场景：words > longWords（默认 4000）；
* low-dialogue-long-scene 无对话长场：words > noDialogueWords（默认 1500）
* 且 dialogueRatio < noDialogueRatio（默认 0.05）；
* dialogue-dense-scene 对话过密：dialogueRatio > denseDialogueRatio（默认 0.7）
* 且 words > denseMinWords（默认 500）。占比类 options 取 0~1。
* summary = { sceneCount, totalWords, avgSceneWords, dialogueWords,
* dialogueRatio, totalParagraphs, separatorCount}；totalWords 为各场字数之和
* （不含分隔行本身的符号），avgSceneWords 保留 2 位小数。
* hints 为按提醒类型汇总的一句话提示数组；无问题时给一句正常提示。
* sceneListText(board, chapterTitle?) -> 场景清单纯文本（每场一行：
* 场次 / 字数 / 段落 / 对话占比 / 人物 / 首句 / 提醒）。
* board 可传 sceneBoard 的返回值，也容忍直接传 scenes 数组；chapterTitle
* 缺省取 board.title。非法入参返回带「暂无场景」的清单文本，不抛错。
* paragraphAtOffset(content, offset) -> { start, end, index, text}
* 光标所在段落（段落口径见上），供段落聚焦用。start / end 为原文下标，
* 已收紧到该段首尾非空白字符，text === 原文.slice(start, end)；
* index 为段落在全章段落中的序号（0 起，分隔行与空行不计数）。
* offset 越界钳制到 [0, 原文长度]，非数字按 0 处理；光标落在空行 /
* 分隔行上时归到其前一段（前面没有则归到后一段）；全章无段落时
* 返回 { start: 0, end: 0, index: -1, text: ""}。
* selectionWords(text) -> 选中文本字数（去空白口径）；非字符串按空处理
* （数字 / 布尔值先转字符串），不抛错。
* 附带导出：isSceneSeparator / FLAG_LABELS / DEFAULT_OPTIONS。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianSceneTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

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
function round2(n) { return Math.round(n * 100) / 100;}
function round4(n) { return Math.round(n * 10000) / 10000;}
function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim();}
function pct(rate) {
const p = Math.round((Number(rate) || 0) * 1000) / 10;
return (p % 1 === 0? String(Math.round(p)): String(p)) + "%";
}
// 章节入参容忍：对象取.content，字符串直接当正文。
function contentOf(chapter) {
if (typeof chapter === "string") return chapter;
return isObj(chapter)? asText(chapter.content): "";
}
function noteList(notes) {
if (Array.isArray(notes)) return notes;
if (isObj(notes) && Array.isArray(notes.notes)) return notes.notes;
return [];
}

const DEFAULT_OPTIONS = Object.freeze({
sentenceLength: 40,
fragmentWords: 100,
longWords: 4000,
noDialogueWords: 1500,
noDialogueRatio: 0.05,
denseDialogueRatio: 0.7,
denseMinWords: 500,
minNameLength: 2
});

const FLAG_LABELS = Object.freeze({
"fragment-scene": "碎片场景",
"long-scene": "超长场景",
"low-dialogue-long-scene": "无对话长场",
"dialogue-dense-scene": "对话过密"
});

/* ================= 场景分隔符（口径同 narrative-tools） ================= */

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
// …… /... 单独成行在网文里常作转场，算分隔（双省略号只有 2 个符号，单独放行）。
if (/^…{2,}$/.test(symbols) || /^\.{3,}$/.test(symbols)) return true;
return symbols.length >= 3;
}

/* ================= 行扫描 / 对话 / 句子 ================= */

// 逐行扫描并保留原文下标：[{ start, end, next}]，end 为行尾（不含换行符），
// next 为下一行行首。兼容 \n / \r\n / \r。空字符串返回 []。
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

// 对话字数：引号栈扫描（同 rhythm-tools 口径），只数引号内去空白字符。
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

// 句子切分：以 。！？!? 断句，句末标点连同紧随的闭引号 / 闭括号归入本句；
// 无句末标点的尾巴自成一句。展示用文本先压平空白（中文标点旁的空格去掉）。
const SENTENCE_END = "。！？!?";
const SENTENCE_CLOSERS = "」』”’\")）】》";
function sentencesOf(text) {
const flat = asText(text).replace(/\s+/g, " ").trim()
.replace(/([\u3400-\u9fff，。！？；：、…—「」『』“”‘’]) /g, "$1")
.replace(/ ([\u3400-\u9fff，。！？；：、…—「」『』“”‘’])/g, "$1");
const out = [];
let start = 0;
for (let i = 0; i < flat.length; i++) {
if (SENTENCE_END.indexOf(flat[i]) < 0) continue;
let end = i + 1;
while (end < flat.length &&
(SENTENCE_END.indexOf(flat[end]) >= 0 || SENTENCE_CLOSERS.indexOf(flat[end]) >= 0)) end++;
const sentence = flat.slice(start, end).trim();
if (sentence) out.push(sentence);
start = end;
i = end - 1;
}
const tail = flat.slice(start).trim();
if (tail) out.push(tail);
return out;
}

function truncateSentence(sentence, maxLen) {
const s = asText(sentence);
if (s.length <= maxLen) return s;
return s.slice(0, Math.max(1, maxLen - 1)) + "…";
}

/* ================= 1. 场景切分 ================= */

function splitScenes(content, options) {
const opts = isObj(options)? options: {};
const sentenceLength = clampInt(opts.sentenceLength, DEFAULT_OPTIONS.sentenceLength, 5, 500);
const raw = contentOf(content);
const scenes = [];

// 把 [segStart, segEnd) 一段原文收紧到首尾非空白字符后成场；空段不计数。
function pushSegment(segStart, segEnd) {
let start = segStart;
let end = segEnd;
while (start < end && /\s/.test(raw[start])) start++;
while (end > start && /\s/.test(raw[end - 1])) end--;
if (start >= end) return;
const text = raw.slice(start, end);
const words = wordCount(text);
const dialogue = dialogueWords(text);
const sentences = sentencesOf(text);
scenes.push({
index: scenes.length,
startOffset: start,
endOffset: end,
text,
words,
paragraphs: text.split(/\n+/).filter((p) => wordCount(p) > 0).length,
dialogueWords: dialogue,
dialogueRatio: words? round4(dialogue / words): 0,
firstSentence: sentences.length? truncateSentence(sentences[0], sentenceLength): "",
lastSentence: sentences.length? truncateSentence(sentences[sentences.length - 1], sentenceLength): ""
});
}

let segStart = 0;
for (const line of lineRanges(raw)) {
if (!isSceneSeparator(raw.slice(line.start, line.end))) continue;
pushSegment(segStart, line.start);
segStart = line.next;
}
pushSegment(segStart, raw.length);
return scenes;
}

/* ================= 人物卡提取（口径同 cast-tools / rhythm-tools） ================= */

const ALIAS_LINE_RE = /(?:别名|又称|外号|昵称)\s*[:：]\s*([^\n。]+)/g;
const TITLE_LABEL_RE = /^(人物|角色|设定|世界观|地点|势力|组织|物品|功法|技能|大纲|灵感|词条|名称|名字|姓名)$/;

function cleanTermName(raw, minLen) {
let s = asText(raw).trim()
.replace(/^[#>·\s]+/, "")
.replace(/[（(\]]*[）)】\]]\s*$/, "") // 去尾部括号标注，如「沈青（女主）」
.replace(/^[「『《\]）)”"']+$/, "")
.replace(/[，。！？；、,.!?;:：·•・~～\-—–_]+$/, "")
.trim();
if (s.indexOf("：") > 0 || s.indexOf(":") > 0) {
const parts = s.split(/[:：]/);
const left = parts[0].trim(), right = parts.slice(1).join("：").trim();
// 「人物：沈青」取右边；「沈青：女主」取左边（同 rhythm-tools 冒号口径）。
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

function isCharacterNote(note) {
if (!isObj(note)) return false;
const t = asText(note.type).trim();
return t === "人物" || t === "角色";
}

// 人物词条表：同名合并、别名并集、冲突处理（只收人物 / 角色卡）。
function extractCharacters(notes, minLen) {
const terms = [];
const byName = new Map();
for (const note of noteList(notes)) {
if (!isCharacterNote(note)) continue;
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
for (const rawAlias of rawAliases) {
const a = cleanTermName(rawAlias, minLen);
if (a && a!== name && aliases.indexOf(a) < 0) aliases.push(a);
}
const existing = byName.get(name);
if (existing) {
for (const a of aliases) if (existing.aliases.indexOf(a) < 0) existing.aliases.push(a);
} else {
const term = {
noteId: note.id!= null? note.id: null,
name,
aliases,
order: terms.length
};
byName.set(name, term);
terms.push(term);
}
}
// 别名冲突：与他人主名冲突以主名为准；重复别名只保留先出现者。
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

// 在一段正文里数各人物提及：全部名字长词优先遮罩，别名计入主名。
// 返回与 terms 等长的 [{ count, matchedNames:Set}]。
function countTermsInText(text, terms) {
const result = terms.map(() => ({ count: 0, matchedNames: new Set()}));
if (!text ||!terms.length) return result;
const flat = [];
terms.forEach((term, ti) => {
for (const name of term.names) flat.push({ name, ti, order: term.order});
});
flat.sort((a, b) => b.name.length - a.name.length || a.order - b.order);
let masked = text;
for (const item of flat) {
let idx = masked.indexOf(item.name);
if (idx < 0) continue;
const chars = masked.split("");
const entry = result[item.ti];
while (idx >= 0) {
entry.count++;
entry.matchedNames.add(item.name);
for (let i = idx; i < idx + item.name.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(item.name, idx + item.name.length);
}
masked = chars.join("");
}
return result;
}

/* ================= 2. 场景板 ================= */

function sceneFlags(scene, sceneCount, opts) {
const flags = [];
const no = scene.index + 1;
const add = (type, message) => flags.push({ type, label: FLAG_LABELS[type], message});
if (sceneCount > 1 && scene.words < opts.fragmentWords) {
add("fragment-scene",
"第 " + no + " 场只有 " + scene.words + " 字，少于 " + opts.fragmentWords +
" 字，可考虑与相邻场景合并或补足。");
}
if (scene.words > opts.longWords) {
add("long-scene",
"第 " + no + " 场 " + scene.words + " 字，超过 " + opts.longWords +
" 字，可考虑在转场处切分。");
}
if (scene.words > opts.noDialogueWords && scene.dialogueRatio < opts.noDialogueRatio) {
add("low-dialogue-long-scene",
"第 " + no + " 场 " + scene.words + " 字但对话占比只有 " + pct(scene.dialogueRatio) +
"，长段叙述容易发闷，可考虑加入对话或动作。");
}
if (scene.words > opts.denseMinWords && scene.dialogueRatio > opts.denseDialogueRatio) {
add("dialogue-dense-scene",
"第 " + no + " 场对话占比高达 " + pct(scene.dialogueRatio) +
"，可考虑补一点叙述、动作或环境描写。");
}
return flags;
}

function sceneBoard(chapter, notes, options) {
const rawOpts = isObj(options)? options: {};
const opts = {
fragmentWords: clampInt(rawOpts.fragmentWords, DEFAULT_OPTIONS.fragmentWords, 0, 10000000),
longWords: clampInt(rawOpts.longWords, DEFAULT_OPTIONS.longWords, 0, 10000000),
noDialogueWords: clampInt(rawOpts.noDialogueWords, DEFAULT_OPTIONS.noDialogueWords, 0, 10000000),
noDialogueRatio: clampNum(rawOpts.noDialogueRatio, DEFAULT_OPTIONS.noDialogueRatio, 0, 1),
denseDialogueRatio: clampNum(rawOpts.denseDialogueRatio, DEFAULT_OPTIONS.denseDialogueRatio, 0, 1),
denseMinWords: clampInt(rawOpts.denseMinWords, DEFAULT_OPTIONS.denseMinWords, 0, 10000000),
minNameLength: clampInt(rawOpts.minNameLength, DEFAULT_OPTIONS.minNameLength, 1, 20)
};
const content = contentOf(chapter);
const title = isObj(chapter)? oneLine(chapter.title): "";
const baseScenes = splitScenes(content, rawOpts);
const terms = extractCharacters(notes, opts.minNameLength);
const separatorCount = lineRanges(content)
.filter((line) => isSceneSeparator(content.slice(line.start, line.end))).length;

const scenes = baseScenes.map((scene) => {
const counts = countTermsInText(scene.text, terms);
const characters = [];
terms.forEach((term, ti) => {
const entry = counts[ti];
if (!entry || entry.count <= 0) return;
characters.push({
noteId: term.noteId,
name: term.name,
aliases: term.aliases.slice(),
count: entry.count,
// 命中的名字按「主名在前、别名按卡内顺序」排列，便于 UI 展示。
matchedNames: term.names.filter((n) => entry.matchedNames.has(n)),
_order: term.order
});
});
characters.sort((a, b) => b.count - a.count || a._order - b._order);
return Object.assign({}, scene, {
characters: characters.map(({ _order,...rest}) => rest),
flags: sceneFlags(scene, baseScenes.length, opts)
});
});

const totalWords = scenes.reduce((sum, s) => sum + s.words, 0);
const totalDialogue = scenes.reduce((sum, s) => sum + s.dialogueWords, 0);
const summary = {
sceneCount: scenes.length,
totalWords,
avgSceneWords: scenes.length? round2(totalWords / scenes.length): 0,
dialogueWords: totalDialogue,
dialogueRatio: totalWords? round4(totalDialogue / totalWords): 0,
totalParagraphs: scenes.reduce((sum, s) => sum + s.paragraphs, 0),
separatorCount
};

const hints = [];
if (!scenes.length) {
hints.push("本章暂无正文，暂无场景。");
} else {
const byType = {};
for (const scene of scenes) {
for (const flag of scene.flags) byType[flag.type] = (byType[flag.type] || 0) + 1;
}
if (byType["fragment-scene"]) {
hints.push("有 " + byType["fragment-scene"] + " 个碎片场景，可考虑与相邻场景合并或补足内容。");
}
if (byType["long-scene"]) {
hints.push("有 " + byType["long-scene"] + " 个超长场景，可在转场处切分以便读者换气。");
}
if (byType["low-dialogue-long-scene"]) {
hints.push("有 " + byType["low-dialogue-long-scene"] + " 个无对话长场，可考虑加入对话或动作。");
}
if (byType["dialogue-dense-scene"]) {
hints.push("有 " + byType["dialogue-dense-scene"] + " 个对话过密的场景，可考虑补一点叙述或环境描写。");
}
if (terms.length && scenes.every((s) =>!s.characters.length)) {
hints.push("人物设定卡中的人物均未在本章出现，请确认本章出场人物或设定卡名称。");
}
if (!hints.length) hints.push("本章场景节奏未发现明显问题。");
}

return { title, scenes, summary, hints};
}

/* ================= 3. 场景清单文本 ================= */

function sceneListText(board, chapterTitle) {
let scenes = [];
let summary = null;
let boardTitle = "";
if (Array.isArray(board)) {
scenes = board.filter(isObj);
} else if (isObj(board)) {
if (Array.isArray(board.scenes)) scenes = board.scenes.filter(isObj);
if (isObj(board.summary)) summary = board.summary;
boardTitle = oneLine(board.title);
}
const title = oneLine(chapterTitle) || boardTitle;

const totalWords = summary && Number.isFinite(Number(summary.totalWords))
? Number(summary.totalWords)
: scenes.reduce((sum, s) => sum + (Number(s.words) || 0), 0);
const avgSceneWords = summary && Number.isFinite(Number(summary.avgSceneWords))
? Number(summary.avgSceneWords)
: (scenes.length? round2(totalWords / scenes.length): 0);
const dialogueRatio = summary && Number.isFinite(Number(summary.dialogueRatio))
? Number(summary.dialogueRatio)
: 0;

const lines = [];
lines.push((title? "《" + title + "》场景清单": "场景清单") +
"（共 " + scenes.length + " 场，" + totalWords + " 字，平均每场 " +
avgSceneWords + " 字，对话占比 " + pct(dialogueRatio) + "）");
if (!scenes.length) {
lines.push("暂无场景（本章暂无正文）。");
return lines.join("\n");
}
scenes.forEach((scene, i) => {
const characters = (Array.isArray(scene.characters)? scene.characters: [])
.map((c) => oneLine(isObj(c)? c.name: c)).filter(Boolean);
const flags = (Array.isArray(scene.flags)? scene.flags: [])
.map((f) => {
if (typeof f === "string") return FLAG_LABELS[f] || oneLine(f);
if (isObj(f)) return oneLine(f.label) || FLAG_LABELS[f.type] || oneLine(f.type);
return "";
}).filter(Boolean);
lines.push(
"第" + (i + 1) + "场｜" + (Number(scene.words) || 0) + "字｜" +
(Number(scene.paragraphs) || 0) + "段｜对话" + pct(scene.dialogueRatio) +
"｜人物：" + (characters.length? characters.join("、"): "无") +
"｜首句：" + (oneLine(scene.firstSentence) || "（空）") +
"｜提醒：" + (flags.length? flags.join("、"): "无"));
});
return lines.join("\n");
}

/* ================= 4. 段落定位 / 5. 选中字数 ================= */

function paragraphAtOffset(content, offset) {
const raw = contentOf(content);
const paragraphs = [];
for (const line of lineRanges(raw)) {
const lineText = raw.slice(line.start, line.end);
if (!lineText.trim() || isSceneSeparator(lineText)) continue;
let start = line.start;
let end = line.end;
while (start < end && /\s/.test(raw[start])) start++;
while (end > start && /\s/.test(raw[end - 1])) end--;
paragraphs.push({
start, end, index: paragraphs.length, text: raw.slice(start, end),
lineStart: line.start, lineEnd: line.end
});
}
if (!paragraphs.length) return { start: 0, end: 0, index: -1, text: ""};

const n = Number(offset);
const pos = Number.isFinite(n)
? Math.min(raw.length, Math.max(0, Math.floor(n))): 0;

let chosen = null;
for (const p of paragraphs) {
// 光标在本段所在行内（含行首缩进与行尾换行符处）即归本段。
if (pos >= p.lineStart && pos <= p.lineEnd) { chosen = p; break;}
// 光标在空行 / 分隔行上：先记下最近的前一段，继续找是否落入后一段。
if (p.lineEnd < pos) chosen = p;
else break;
}
if (!chosen) chosen = paragraphs[0];
return { start: chosen.start, end: chosen.end, index: chosen.index, text: chosen.text};
}

function selectionWords(text) {
return wordCount(text);
}

return {
splitScenes,
sceneBoard,
sceneListText,
paragraphAtOffset,
selectionWords,
isSceneSeparator,
FLAG_LABELS,
DEFAULT_OPTIONS
};
});
