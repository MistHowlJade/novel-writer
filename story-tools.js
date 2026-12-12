"use strict";
/*
* 墨间 · 故事分析纯函数模块（story-tools）
* 浏览器中挂到 window.MojianStoryTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改 novel。
*
* 数据结构：
* novel = { title, genre, intro,
* chapters: [{ id, title, content, status}],
* notes: [{ id, type: '人物'|'世界观'|'大纲'|'灵感', title, content}]}
*
* API：
* parseCharacterName(title) -> string | null（人物设定卡标题清洗出人名）
* extractCharacterMentions(novel, options?) -> 排序数组（附.skipped 跳过清单）
* buildRelationshipGraph(novel, options?) -> { nodes, edges, skipped}
* buildTimeline(novel, options?) -> 时间线条目数组（附.truncated）
* foreshadowCandidates(novel, options?) -> 伏笔候选数组
* matchForeshadows(candidates, novel, options?) -> 带 status 的候选副本数组（启发式）
* buildAiCheckPrompt(novel, mode, options?) -> string（AI 检查提示词纯文本）
* DEFAULT_FORESHADOW_SIGNALS / AI_CHECK_MODES 常量
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianStoryTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================= 通用小工具 ================= */

function asText(v) { return v == null? "": String(v);}
function chaptersOf(novel) { return novel && Array.isArray(novel.chapters)? novel.chapters: [];}
function notesOf(novel) { return novel && Array.isArray(novel.notes)? novel.notes: [];}
function chapterTitle(ch, i) { return asText(ch && ch.title).trim() || ("第" + (i + 1) + "章");}
function clampInt(v, fallback, min, max) {
const n = Math.floor(Number(v));
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
// 截断到 cap 个字符（含省略标记本身），cap 太小时直接硬切。
function truncateText(text, cap, marker) {
const s = asText(text);
if (cap == null || s.length <= cap) return s;
if (cap <= 0) return "";
const m = marker == null? "……": marker;
if (cap <= m.length) return s.slice(0, cap);
return s.slice(0, cap - m.length) + m;
}

/* ================= 1. 人物名清洗 ================= */

// 角色/身份标签词：出现在标题里时不是人名本身。
const ROLE_WORDS = new Set([
"主角", "女主", "男主", "女配", "男配", "配角", "反派", "人物", "角色", "主人公",
"主要人物", "重要人物", "次要人物", "核心人物", "女主人公", "男主人公",
"师父", "师傅", "徒弟", "父亲", "母亲", "哥哥", "姐姐", "弟弟", "妹妹", "兄长",
"朋友", "敌人", "恋人", "丈夫", "妻子", "儿子", "女儿", "老师", "学生", "老板",
"侍女", "丫鬟", "管家", "皇帝", "皇后", "太子", "公主", "王爷", "将军", "掌门",
"长老", "大侠", "剑客", "侠客", "修士", "剑修", "医生", "大夫", "警察", "侦探",
"少年", "少女", "青年", "老人", "老者", "姑娘", "公子", "小姐", "夫人", "先生",
"前辈", "晚辈", "师兄", "师姐", "师弟", "师妹", "师叔", "师伯", "祖父", "祖母",
"外公", "外婆", "叔叔", "阿姨", "舅舅", "姑姑", "表哥", "表姐", "表弟", "表妹",
"未婚夫", "未婚妻", "青梅竹马", "竹马", "青梅", "搭档", "伙伴", "队友", "对手",
"boss", "npc", "NPC"
]);
// 占位/泛称词：清洗不出具体人名，跳过。
const GENERIC_WORDS = new Set([
"未命名", "待定", "暂无", "无名", "某人", "新人", "新人物", "人物卡", "角色卡",
"设定", "设定卡", "人物设定", "角色设定", "小传", "档案", "介绍", "简介", "无",
"名字", "姓名", "路人", "群像", "其他", "其它", "待补充", "未知"
]);
// 标题里常见的后缀描述词，剥掉后剩下的才是名字（如「林晚的设定」「林晚小传」）。
const NAME_SUFFIXES = ["人物设定卡", "设定卡", "人物卡", "角色卡", "人物设定", "角色设定",
"小传", "档案", "设定", "介绍", "分析", "成长史", "生平", "背景", "性格"];
const LABEL_RE = /人物|角色|姓名|名字|主角|设定|档案|小传/;

function isRoleOrGeneric(s) { return ROLE_WORDS.has(s) || GENERIC_WORDS.has(s);}

// 单个候选片段的清洗+校验；返回名字或 null。
function cleanCandidate(raw) {
let s = asText(raw).trim()
.replace(/^[#>\s]+/, "")
.replace(/^[「『《\u3010\[（(]+/, "")
.replace(/[」』》\u3011\]）)]+$/, "")
.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
.trim();
if (!s) return null;
// 剥后缀描述词
for (const suf of NAME_SUFFIXES) {
if (s.length > suf.length && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break;}
}
// 剥紧贴的角色前缀/后缀（女主林晚 / 林晚女主），但剥完至少剩 2 字
let changed = true;
while (changed) {
changed = false;
for (const w of ROLE_WORDS) {
if (w.length >= 2 && s.length - w.length >= 2 && s.startsWith(w)) { s = s.slice(w.length); changed = true;}
else if (w.length >= 2 && s.length - w.length >= 2 && s.endsWith(w)) { s = s.slice(0, -w.length); changed = true;}
}
}
// 纯中文名中间的空格去掉（林 晚 -> 林晚）
if (/^[一-鿿\s]+$/.test(s)) s = s.replace(/\s+/g, "");
s = s.replace(/[，。！？；、,.!?;:：·•・|/\\~～\-—–_]+$/g, "").trim();
if (s.length < 2 || s.length > 12) return null; // 至少 2 字，避免单字误报
if (isRoleOrGeneric(s)) return null;
if (/[。！？；，。、,.!?;:]/.test(s)) return null; // 含句读的是句子不是名字
if (/^\d+$/.test(s)) return null; // 纯数字
if (/^(.)\1+$/.test(s)) return null; // 哈哈哈哈之类
if (!/[一-鿿A-Za-z]/.test(s)) return null;
return s;
}

// 详细版：{ name, reason}，reason 为跳过原因（中文说明）。
function parseCharacterNameDetailed(title) {
const raw = asText(title).trim();
if (!raw) return { name: null, reason: "标题为空"};
let s = raw.replace(/^[#>\s]+/, "")
.replace(/^(?:\d{1,3}|[①-⑳])\s*[.、)）:：]\s*/, "") // 1. 林晚 / 01、林晚
.trim();

// 括号部分多为角色标注：（女主）等。去掉后若为空，再看括号里面。
const parenInner = [];
const noParen = s.replace(/[（(\u3010\[]([^）)\u3011\]]*)[）)\u3011\]]/g, function (_, inner) {
parenInner.push(inner); return " ";
}).trim();
s = noParen || parenInner.join(" ").trim();
if (!s) return { name: null, reason: "标题只有括号标注，清洗不出人名"};

// 冒号：「人物：沈照」取右边；「沈照：男主」「林晚：一个来自江南的姑娘」取左边。
const colon = s.split(/[:：]/);
if (colon.length > 1) {
const left = colon[0].trim(), right = colon.slice(1).join("：").trim();
const leftIsLabel = isRoleOrGeneric(left) || (left.length <= 6 && LABEL_RE.test(left));
const rightIsLabel = isRoleOrGeneric(right) || right.length > 8;
s = leftIsLabel &&!rightIsLabel? right: left;
}

// 「林晚的设定」取「的」前；「林晚的母亲」是无名亲属称谓，清洗不出本名，跳过。
if (s.indexOf("的") > 0) {
const idx = s.indexOf("的");
const before = s.slice(0, idx).trim(), after = s.slice(idx + 1).trim();
if (ROLE_WORDS.has(after)) return { name: null, reason: "标题是亲属/身份称谓（" + raw + "），无本名"};
if (before.length >= 2 && before.length <= 4) s = before;
}

// 分隔符拆分：「主角 · 林晚」「林晚-女主」「林晚 女主」
const parts = s.split(/[·•・|/、,，;；~～\-—–\s]+/).map(p => p.trim()).filter(Boolean);
if (parts.length > 1) {
// 纯英文名按空格/中点拆开的，拼回去（John Smith）
if (parts.every(p => /^[A-Za-z][A-Za-z.'-]*$/.test(p))) {
const joined = cleanCandidate(parts.join(" "));
if (joined) return { name: joined, reason: null};
}
const candidates = [];
for (const p of parts) {
const c = cleanCandidate(p);
if (c && candidates.indexOf(c) < 0) candidates.push(c);
}
if (candidates.length === 1) return { name: candidates[0], reason: null};
if (candidates.length > 1) {
// 多个候选（如「剑修 · 林晚」）：人名多为 2~3 字，优先最短者，同长取靠前者。
const sorted = candidates.slice().sort((a, b) => a.length - b.length);
return { name: sorted[0], reason: null};
}
return { name: null, reason: "标题各部分均为角色/泛称词，清洗不出人名"};
}

const single = cleanCandidate(s);
if (single) return { name: single, reason: null};
if (s.replace(/\s/g, "").length < 2) return { name: null, reason: "名字不足 2 字，为避免单字误报已跳过"};
if (isRoleOrGeneric(s)) return { name: null, reason: "标题是角色/泛称词，无具体人名"};
return { name: null, reason: "无法从标题清洗出人名"};
}

function parseCharacterName(title) { return parseCharacterNameDetailed(title).name;}

// 从人物设定卡收集人物名单（同名合并），返回 { characters, skipped}。
function collectCharacters(novel) {
const byName = new Map();
const skipped = [];
for (const note of notesOf(novel)) {
if (!note || asText(note.type).trim()!== "人物") continue;
const parsed = parseCharacterNameDetailed(note.title);
if (!parsed.name) {
skipped.push({ noteId: note.id!= null? note.id: null, noteTitle: asText(note.title), reason: parsed.reason});
continue;
}
const existing = byName.get(parsed.name);
if (existing) {
existing.noteIds.push(note.id!= null? note.id: null);
existing.noteTitles.push(asText(note.title));
} else {
byName.set(parsed.name, {
name: parsed.name,
noteId: note.id!= null? note.id: null,
noteTitle: asText(note.title),
noteIds: [note.id!= null? note.id: null],
noteTitles: [asText(note.title)]
});
}
}
return { characters: Array.from(byName.values()), skipped};
}

// 在一段文本里数各人名的出现次数。长名优先并遮罩，避免「林晚」在「林晚晴」里重复计数。
function countNamesInText(text, names) {
const counts = new Map(names.map(n => [n, 0]));
if (!text ||!names.length) return counts;
let masked = text;
const ordered = names.slice().sort((a, b) => b.length - a.length);
for (const name of ordered) {
let idx = masked.indexOf(name), count = 0;
if (idx < 0) continue;
const chars = masked.split("");
while (idx >= 0) {
count++;
for (let i = idx; i < idx + name.length; i++) chars[i] = "\u0000";
idx = masked.indexOf(name, idx + name.length);
}
counts.set(name, count);
masked = chars.join("");
}
return counts;
}

/* ================= 1b. 人物提及统计 =================
* 返回按总提及降序（同数按首次出现章节、再按名字）的数组：
* [{ name, noteId, noteTitle, noteIds, noteTitles, total,
* perChapter: number[]（与 chapters 等长对齐）,
* mentionsByChapter: [{ chapterIndex, chapterTitle, count}]（仅 count>0）,
* chaptersPresent, firstChapterIndex, firstChapterTitle,
* lastChapterIndex, lastChapterTitle}]
* 从未在正文出现的人物 first/last 为 null，仍保留在结果末尾。
* 数组另附.skipped = [{ noteId, noteTitle, reason}]（清洗不出人名的设定卡）。
* options: { includeChapterTitle = false} 是否把章名也计入提及。
*/
function extractCharacterMentions(novel, options) {
const opts = options || {};
const chapters = chaptersOf(novel);
const { characters, skipped} = collectCharacters(novel);
const names = characters.map(c => c.name);
const perChapterCounts = chapters.map(ch => {
const text = (opts.includeChapterTitle? chapterTitle(ch, 0) + "\n": "") + asText(ch && ch.content);
return countNamesInText(text, names);
});

const result = characters.map(c => {
const perChapter = perChapterCounts.map(m => m.get(c.name) || 0);
const mentionsByChapter = [];
let total = 0, first = -1, last = -1;
perChapter.forEach((count, i) => {
total += count;
if (count > 0) {
mentionsByChapter.push({ chapterIndex: i, chapterTitle: chapterTitle(chapters[i], i), count});
if (first < 0) first = i;
last = i;
}
});
return {
name: c.name, noteId: c.noteId, noteTitle: c.noteTitle,
noteIds: c.noteIds, noteTitles: c.noteTitles,
total, perChapter, mentionsByChapter,
chaptersPresent: mentionsByChapter.length,
firstChapterIndex: first >= 0? first: null,
firstChapterTitle: first >= 0? chapterTitle(chapters[first], first): null,
lastChapterIndex: last >= 0? last: null,
lastChapterTitle: last >= 0? chapterTitle(chapters[last], last): null
};
});
result.sort((a, b) =>
b.total - a.total ||
(a.firstChapterIndex == null? Infinity: a.firstChapterIndex) -
(b.firstChapterIndex == null? Infinity: b.firstChapterIndex) ||
a.name.localeCompare(b.name, "zh"));
result.skipped = skipped;
return result;
}

/* ================= 2. 人物共现关系图（纯数据） =================
* options: { granularity: 'chapter'（默认）| 'paragraph', minWeight = 1,
* includeIsolated = true}
* 返回 { nodes: [{ name, mentions, chaptersPresent}],
* edges: [{ source, target, weight}]（按 weight 降序）,
* granularity, skipped}
* 同一章节（或同一段落）共同出现记 1 次共现，weight 为共现单元总数。
*/
function buildRelationshipGraph(novel, options) {
const opts = typeof options === "string"? { granularity: options}: (options || {});
const granularity = opts.granularity === "paragraph"? "paragraph": "chapter";
const minWeight = clampInt(opts.minWeight, 1, 1, 100000);
const mentions = extractCharacterMentions(novel);
const names = mentions.map(m => m.name);

const units = [];
for (const ch of chaptersOf(novel)) {
const content = asText(ch && ch.content);
if (granularity === "paragraph") {
for (const p of content.split(/\n+/)) if (p.trim()) units.push(p);
} else {
units.push(content);
}
}

const order = new Map(names.map((n, i) => [n, i]));
const weights = new Map();
for (const unit of units) {
const counts = countNamesInText(unit, names);
const present = names.filter(n => (counts.get(n) || 0) > 0);
for (let i = 0; i < present.length; i++) {
for (let j = i + 1; j < present.length; j++) {
const key = present[i] + "\u0001" + present[j];
weights.set(key, (weights.get(key) || 0) + 1);
}
}
}

const edges = Array.from(weights.entries())
.map(([key, weight]) => {
const sep = key.indexOf("\u0001");
return { source: key.slice(0, sep), target: key.slice(sep + 1), weight};
})
.filter(e => e.weight >= minWeight)
.sort((a, b) => b.weight - a.weight ||
order.get(a.source) - order.get(b.source) || order.get(a.target) - order.get(b.target));

let nodes = mentions.map(m => ({ name: m.name, mentions: m.total, chaptersPresent: m.chaptersPresent}));
if (opts.includeIsolated === false) {
const linked = new Set();
edges.forEach(e => { linked.add(e.source); linked.add(e.target);});
nodes = nodes.filter(n => linked.has(n.name));
}
return { nodes, edges, granularity, skipped: mentions.skipped};
}

/* ================= 3. 故事时间线提取 ================= */

const CN_NUM = "一二三四五六七八九十百千零两";
// 顺序即优先级：具体日期 > 相对时长 > 第X天 > 年份 > 固定相对词 > 时刻 > 时段 > 节气季节。
const TIME_PATTERNS = [
["date", "(?:\\d{4}|[" + CN_NUM + "]{4})年(?:\\d{1,2}|[" + CN_NUM + "]{1,3})月(?:\\d{1,2}|初[" + CN_NUM + "]|[" + CN_NUM + "]{1,3})日?"],
["date", "(?:正月|腊月|冬月|(?:\\d{1,2}|[" + CN_NUM + "]{1,2})月)(?:初[" + CN_NUM + "]|廿[" + CN_NUM + "]|[" + CN_NUM + "]{2,3}日?|\\d{1,2}日)"],
["date", "(?:\\d{1,2}|[" + CN_NUM + "]{1,2})月(?:初|中|末|底|里)"],
["relative", "(?:\\d+|[" + CN_NUM + "半数几多]+)(?:年|个月|月|星期|周|天|日|夜|小时|时辰)(?:之后|之前|以后|以前|后|前)"],
["relative", "第(?:\\d+|[" + CN_NUM + "]+)(?:天|日|夜|晚|年|月|周|个月|个星期)"],
["year", "(?:公元前?|民国)?(?:\\d{3,4}|[" + CN_NUM + "]{4})年"],
["relative", "多年以前|很久以前|不久之后|不久后|片刻之后|片刻后|一夜之间|转眼间|" +
"翌日|次日|翌晨|次晨|翌年|次年|来年|往年|当年|同年|同月|同日|隔日|隔天|当天|当晚|当夜|" +
"前一天|前一晚|后一天|昨日|昨天|昨晚|昨夜|今晨|今天|今晚|明日|明天|明晚|明早|后天|前天"],
["clock", "(?:凌晨|清晨|上午|下午|晚上|夜里|中午)?(?:\\d{1,2}点(?:\\d{1,2}分|半)?|[" + CN_NUM + "]{1,3}点(?:半|钟|一刻|三刻))"],
["time-of-day", "夜幕降临|黎明时分|清晨时分|傍晚时分|深夜时分|凌晨|清晨|黎明|拂晓|清早|一早|" +
"早晨|上午|中午|正午|晌午|午后|下午|傍晚|黄昏|入夜|夜晚|深夜|午夜|子夜|半夜|夜里|晚上|早上|日落|日出|天亮|天黑"],
["season", "春节|除夕|元宵节|中秋节|端午节|七夕|重阳节|清明节|清明时节|冬至|夏至|立春|立夏|立秋|立冬|" +
"春天|夏天|秋天|冬天|春季|夏季|秋季|冬季|初春|盛夏|深秋|寒冬|隆冬|仲夏"]
];
const TIME_RE = new RegExp(TIME_PATTERNS.map(p => "(" + p[1] + ")").join("|"), "g");

function sentenceContext(text, start, end, cap) {
let a = start;
while (a > 0 &&!"。！？!?；;\n".includes(text[a - 1]) && start - a < cap) a--;
let b = end;
while (b < text.length &&!"。！？!?；;\n".includes(text[b]) && b - end < cap) b++;
if (b < text.length && "。！？!?；;".includes(text[b])) b++;
let ctx = text.slice(a, b).replace(/\s+/g, " ").trim();
if (ctx.length > cap * 2) ctx = truncateText(ctx, cap * 2);
return ctx;
}

/* options: { limit = 200（别名 maxItems）, contextLength = 40}
* 返回按章节顺序、章内按出现位置的数组：
* [{ chapterIndex, chapterTitle, timeExpr, kind, context, offset}]
* kind: date | relative | year | clock | time-of-day | season
* 相邻重复（同章内紧挨着的同一时间表达）只保留一条；数组附.truncated 表示是否因 limit 截断。
*/
function buildTimeline(novel, options) {
const opts = options || {};
const limit = clampInt(opts.limit!= null? opts.limit: opts.maxItems, 200, 0, 100000);
const contextLength = clampInt(opts.contextLength, 40, 10, 200);
const result = [];
let truncated = false;

const chapters = chaptersOf(novel);
outer:
for (let i = 0; i < chapters.length; i++) {
const content = asText(chapters[i] && chapters[i].content);
if (!content) continue;
TIME_RE.lastIndex = 0;
let m, prevKept = null;
while ((m = TIME_RE.exec(content))!== null) {
const expr = m[0];
if (!expr) { TIME_RE.lastIndex++; continue;}
let kind = "relative";
for (let g = 0; g < TIME_PATTERNS.length; g++) {
if (m[g + 1]!= null) { kind = TIME_PATTERNS[g][0]; break;}
}
// 相邻重复去重：同章内与上一条保留项同表达且间隔很近（如「清晨，清晨的雾」）
if (prevKept && prevKept.timeExpr === expr && m.index - prevKept.end <= 30) continue;
if (result.length >= limit) { truncated = true; break outer;}
const entry = {
chapterIndex: i,
chapterTitle: chapterTitle(chapters[i], i),
timeExpr: expr,
kind,
context: sentenceContext(content, m.index, m.index + expr.length, contextLength),
offset: m.index
};
result.push(entry);
prevKept = { timeExpr: expr, end: m.index + expr.length};
}
}
result.truncated = truncated;
return result;
}

/* ================= 4. 伏笔候选与回收匹配（启发式） ================= */

const DEFAULT_FORESHADOW_SIGNALS = [
"似乎", "总觉得", "奇怪的是", "多年后", "他不知道", "她不知道", "命运",
"冥冥之中", "隐隐", "莫名", "不知为何", "说不清", "预感", "征兆", "异样",
"不对劲", "蹊跷", "古怪", "诡异", "仿佛", "好像有什么", "迟早", "总有一天",
"埋下", "种子", "伏笔", "未曾想到", "没想到的是", "谁也没有想到", "无人知晓",
"秘密", "谜团", "真相", "身世", "来历不明", "意味深长", "若有所思"
];

function splitSentences(content) {
const out = [];
const re = /[^。！？!?；;\n]+[。！？!?；;]?/g;
let m;
while ((m = re.exec(content))!== null) {
const sentence = m[0].trim();
if (sentence.length >= 4) out.push({ sentence, offset: m.index});
}
return out;
}

/* options: { signals（覆盖默认信号词表）, limit = 100}，也可直接传信号词数组。
* 返回 [{ chapterIndex, chapterTitle, sentence, signals: [命中的信号词], offset}]
*/
function foreshadowCandidates(novel, options) {
const opts = Array.isArray(options)? { signals: options}: (options || {});
const signals = (Array.isArray(opts.signals) && opts.signals.length
? opts.signals: DEFAULT_FORESHADOW_SIGNALS)
.map(s => asText(s).trim()).filter(Boolean);
const limit = clampInt(opts.limit, 100, 0, 100000);
const result = [];
const chapters = chaptersOf(novel);
for (let i = 0; i < chapters.length && result.length < limit; i++) {
const content = asText(chapters[i] && chapters[i].content);
if (!content) continue;
for (const { sentence, offset} of splitSentences(content)) {
const hit = signals.filter(s => sentence.indexOf(s) >= 0);
if (!hit.length) continue;
result.push({
chapterIndex: i,
chapterTitle: chapterTitle(chapters[i], i),
sentence, signals: hit, offset
});
if (result.length >= limit) break;
}
}
return result;
}

const STOP_CHARS = new Set("的了是在和与及或但而却也都就还又再很更最不没他她它们我你这那有为被把让给向从到对中上下里外前后时着过地得么呢吧啊呀嘛".split(""));
const STOP_BIGRAMS = new Set([
"时候", "什么", "怎么", "自己", "知道", "觉得", "似乎", "总觉", "奇怪", "多年",
"命运", "后来", "已经", "还是", "只是", "不是", "没有", "一个", "一起", "起来",
"出去", "回来", "看着", "说道", "心里", "眼里", "手中", "身上", "面前", "身后",
"突然", "忽然", "慢慢", "轻轻", "静静", "渐渐", "终于", "原来", "其实", "于是",
"然后", "因为", "所以", "如果", "虽然", "但是", "而且", "或者", "应该", "可以",
"这样", "那样", "这里", "那里", "哪里", "为什么", "怎么样", "不知", "意味"
]);

// 从候选句抽关键词：句中出现的人名 + 去信号词/停用字后的中文二元组。
function candidateKeywords(sentence, signals, names) {
const keywords = new Set();
for (const name of names) if (sentence.indexOf(name) >= 0) keywords.add(name);
let cleaned = sentence;
for (const s of signals || []) cleaned = cleaned.split(s).join(" ");
for (const run of cleaned.match(/[一-鿿]+/g) || []) {
let seg = "";
const flush = () => {
if (seg.length >= 2 && seg.length <= 4 &&!STOP_BIGRAMS.has(seg)) keywords.add(seg);
for (let i = 0; i + 1 < seg.length; i++) {
const bg = seg.slice(i, i + 2);
if (!STOP_BIGRAMS.has(bg)) keywords.add(bg);
}
seg = "";
};
for (const ch of run) {
if (STOP_CHARS.has(ch)) flush(); else seg += ch;
}
flush();
}
return Array.from(keywords);
}

/* 粗略判断伏笔是否在后续章节回收：关键词（人名+二元组）在后续章节的重叠。
* 这是启发式估计，不代表语义上真的回收；status 只有 open / possibly-resolved 两档。
* options: { minOverlap = 3} 判定 possibly-resolved 所需的最少重叠关键词数
* （候选句关键词不足时自动降为其总数）。
* 返回候选的副本数组，每条新增：
* { status, matchedChapterIndex, matchedChapterTitle, matchedKeywords,
* overlapScore（0~1）, heuristic: true, heuristicNote}
* 不修改传入的 candidates。
*/
function matchForeshadows(candidates, novel, options) {
const opts = options || {};
const minOverlap = clampInt(opts.minOverlap, 3, 1, 100);
const chapters = chaptersOf(novel);
const names = collectCharacters(novel).characters.map(c => c.name);
const note = "启发式判断：仅按关键词在后续章节的重叠估计，不代表语义上已回收，请人工确认。";

return (Array.isArray(candidates)? candidates: []).map(cand => {
const keywords = candidateKeywords(asText(cand && cand.sentence), cand && cand.signals, names);
let best = null;
for (let i = (cand && cand.chapterIndex!= null? cand.chapterIndex: -1) + 1; i < chapters.length; i++) {
const content = asText(chapters[i] && chapters[i].content);
if (!content) continue;
const matched = keywords.filter(k => content.indexOf(k) >= 0);
if (matched.length && (!best || matched.length > best.matched.length)) {
best = { chapterIndex: i, matched};
}
}
const need = Math.max(1, Math.min(minOverlap, keywords.length));
const resolved =!!best && keywords.length > 0 && best.matched.length >= need;
return Object.assign({}, cand, {
status: resolved? "possibly-resolved": "open",
matchedChapterIndex: resolved? best.chapterIndex: null,
matchedChapterTitle: resolved? chapterTitle(chapters[best.chapterIndex], best.chapterIndex): null,
matchedKeywords: resolved
? best.matched.slice().sort((a, b) => b.length - a.length || a.localeCompare(b, "zh"))
: [],
overlapScore: keywords.length && best
? Math.round((best.matched.length / keywords.length) * 100) / 100: 0,
heuristic: true,
heuristicNote: note
});
});
}

/* ================= 5. AI 检查提示词 ================= */

const AI_CHECK_MODES = {
"consistency": {
label: "一致性检查",
task: "检查人物设定与正文、以及正文前后之间是否存在矛盾。",
points: [
"人物姓名、年龄、身份、能力、性格、关系、称谓前后是否一致，是否与设定卡冲突",
"时间线（年龄、季节、事件先后、间隔时长）是否自洽",
"地点、物品状态、伤势、持有物等细节是否前后对得上",
"人物是否知道了其不该知道的信息，或忘记了已得知的信息"
],
notePriority: ["人物", "世界观", "大纲", "灵感"]
},
"summary": {
label: "全书摘要",
task: "为这部小说生成结构化摘要，帮助作者回顾全书脉络。",
points: [
"全书摘要（300~500 字）：主线、核心冲突、当前进展",
"逐章一句话摘要（按章节目录顺序，节选未覆盖的章节标注「节选未覆盖」）",
"主要人物线：每位主要人物的目标、变化与当前状态",
"未回收的悬念与伏笔清单"
],
notePriority: ["大纲", "人物", "世界观", "灵感"]
},
"plot-hole": {
label: "剧情漏洞检查",
task: "检查剧情逻辑漏洞与不合理之处。",
points: [
"因果链是否成立：事件发生是否有足够铺垫，巧合是否过多",
"人物动机是否合理，行为是否与其目标、性格、能力边界相符",
"信息差是否合理：人物是否知道不该知道的事，关键信息是否无交代地出现或消失",
"时间与空间是否可行：赶路、传讯、伤势恢复等耗时是否合理",
"已埋设的线索/承诺是否被遗忘，重要配角是否无交代地消失"
],
notePriority: ["大纲", "人物", "世界观", "灵感"]
},
"foreshadow": {
label: "伏笔回收检查",
task: "梳理已埋设的伏笔，判断回收情况并给出回收建议。",
points: [
"逐条列出伏笔：埋设章节、原文依据、属于确定伏笔还是疑似伏笔",
"判断是否已回收：已回收的指出回收章节，未回收的标注风险（遗忘/拖太久）",
"对未回收伏笔给出具体的回收方式与建议时机",
"指出可能被误读为伏笔、但其实是闲笔的描写"
],
notePriority: ["大纲", "灵感", "人物", "世界观"]
}
};
const MODE_ALIASES = {
"plot_hole": "plot-hole", "plothole": "plot-hole", "plot": "plot-hole",
"一致性": "consistency", "摘要": "summary", "全书摘要": "summary",
"剧情漏洞": "plot-hole", "漏洞": "plot-hole", "伏笔": "foreshadow", "伏笔回收": "foreshadow"
};

function normalizeMode(mode) {
const key = asText(mode).trim();
if (AI_CHECK_MODES[key]) return key;
if (MODE_ALIASES[key]) return MODE_ALIASES[key];
throw new Error("未知的 AI 检查模式：" + (key || "(空)") +
"，可用模式：" + Object.keys(AI_CHECK_MODES).join("、"));
}

// 设定卡段落：按模式优先级排序，单卡截断 + 总量截断。
function buildNotesSection(novel, modeCfg, totalCap, perNoteCap) {
const notes = notesOf(novel).filter(n => n && (asText(n.title).trim() || asText(n.content).trim()));
if (!notes.length || totalCap <= 0) return "";
const rank = t => {
const i = modeCfg.notePriority.indexOf(asText(t).trim());
return i < 0? modeCfg.notePriority.length: i;
};
const sorted = notes.map((n, i) => ({ n, i}))
.sort((a, b) => rank(a.n.type) - rank(b.n.type) || a.i - b.i)
.map(x => x.n);
const lines = ["\u3010设定卡\u3011"];
let used = lines[0].length, omitted = 0;
for (const note of sorted) {
const head = "- [" + (asText(note.type).trim() || "设定") + "] " + (asText(note.title).trim() || "（无标题）");
const body = truncateText(asText(note.content).trim(), perNoteCap);
const block = body? head + "：" + body: head;
if (used + block.length + 1 > totalCap) { omitted++; continue;}
lines.push(block);
used += block.length + 1;
}
if (omitted) lines.push("（另有 " + omitted + " 张设定卡因长度上限未附上）");
return truncateText(lines.join("\n"), totalCap);
}

// 章节目录：超长时保留开头与最近章节，中间省略。
function buildCatalogSection(novel, cap) {
const chapters = chaptersOf(novel);
if (!chapters.length || cap <= 0) return "";
const lines = chapters.map((ch, i) => {
const len = asText(ch && ch.content).replace(/\s/g, "").length;
const status = asText(ch && ch.status).trim();
return (i + 1) + ". " + chapterTitle(ch, i) + "（" + len + "字" + (status? "，" + status: "") + "）";
});
const full = "\u3010章节目录\u3011共 " + chapters.length + " 章\n" + lines.join("\n");
if (full.length <= cap) return full;
const headCount = Math.min(3, lines.length);
let tailCount = Math.min(10, lines.length - headCount);
while (tailCount > 0) {
const omitted = lines.length - headCount - tailCount;
const text = "\u3010章节目录\u3011共 " + chapters.length + " 章\n" +
lines.slice(0, headCount).join("\n") +
"\n……（中间省略 " + omitted + " 章）……\n" +
lines.slice(lines.length - tailCount).join("\n");
if (text.length <= cap) return text;
tailCount--;
}
return truncateText(full, cap);
}

// 模式相关的自动分析段（人物提及 / 时间线 / 伏笔候选），帮 AI 聚焦。
function buildAnalysisSection(novel, mode, cap) {
if (cap <= 0) return "";
let lines = [];
if (mode === "consistency" || mode === "summary") {
const mentions = extractCharacterMentions(novel).filter(m => m.total > 0).slice(0, 15);
if (mentions.length) {
lines = ["\u3010人物提及统计\u3011（程序自动统计，供参考）"].concat(mentions.map(m =>
"- " + m.name + "：共提及 " + m.total + " 次，出现在 " + m.chaptersPresent +
" 章（" + m.firstChapterTitle + " 至 " + m.lastChapterTitle + "）"));
}
} else if (mode === "plot-hole") {
const timeline = buildTimeline(novel, { limit: 60});
if (timeline.length) {
lines = ["\u3010时间表达摘录\u3011（程序自动提取，供核对时间线）"].concat(timeline.map(t =>
"- " + t.chapterTitle + "：「" + t.timeExpr + "」" + t.context));
}
} else if (mode === "foreshadow") {
const matched = matchForeshadows(foreshadowCandidates(novel, { limit: 40}), novel);
if (matched.length) {
lines = ["\u3010疑似伏笔候选\u3011（程序按信号词启发式提取，回收判断仅供参考）"].concat(matched.map(c =>
"- " + c.chapterTitle + "：" + c.sentence +
"（信号词：" + c.signals.join("、") + "；启发式状态：" +
(c.status === "possibly-resolved"? "疑似已回收于" + c.matchedChapterTitle: "未见回收") + "）"));
}
}
if (!lines.length) return "";
return truncateText(lines.join("\n"), cap);
}

// 正文节选：全文装得下就全附；装不下优先首章 + 最近章节，按章分配预算（短章余量让给长章）。
function buildExcerptSection(novel, budget) {
const chapters = chaptersOf(novel);
if (!chapters.length || budget <= 0) return "";
const header = "\u3010正文节选\u3011";
const avail = budget - header.length - 1 - (chapters.length > 1 ? 80 : 0); // 预留省略说明
if (avail <= 0) return "";
const contents = chapters.map(ch => asText(ch && ch.content).trim());
const blockHead = i => "--- 第" + (i + 1) + "章《" + chapterTitle(chapters[i], i) + "》---\n";
const totalLen = contents.reduce((sum, c, i) => sum + blockHead(i).length + c.length + 1, 0);

let selected;
if (totalLen <= avail) {
selected = chapters.map((_, i) => i);
} else {
let k = Math.max(1, Math.min(chapters.length, Math.floor(avail / 700) || 1));
if (chapters.length >= 2 && avail >= 240) k = Math.max(k, 2); // 至少保留首章与最近一章
const set = new Set([0]);
for (let i = chapters.length - 1; i > 0 && set.size < k; i--) set.add(i);
selected = Array.from(set).sort((a, b) => a - b);
}

// 注水式分配：每章先按均分封顶，短章用不完的预算再分给长章。
const alloc = new Map(selected.map(i => [i, 0]));
let remaining = avail - selected.reduce((s, i) => s + blockHead(i).length + 1, 0) - Math.max(0, selected.length - 1);
let pending = selected.filter(i => contents[i].length > 0);
while (remaining > 0 && pending.length) {
const share = Math.max(1, Math.floor(remaining / pending.length));
const next = [];
for (const i of pending) {
const need = contents[i].length - alloc.get(i);
const give = Math.min(need, share, remaining);
alloc.set(i, alloc.get(i) + give);
remaining -= give;
if (alloc.get(i) < contents[i].length) next.push(i);
}
if (next.length === pending.length && share <= 1) break;
pending = next;
}

const blocks = selected.map(i => {
const content = contents[i], cap = alloc.get(i);
let body;
if (content.length <= cap) body = content;
else if (cap <= 20) body = truncateText(content, cap);
else {
// 长章取头尾：开头交代场景，结尾往往是钩子/转折。
const marker = "\n……（本章节选省略）……\n";
const headLen = Math.floor((cap - marker.length) * 0.6), tailLen = cap - marker.length - headLen;
body = content.slice(0, headLen) + marker + content.slice(content.length - tailLen);
}
return blockHead(i) + body;
});
const omitted = chapters.length - selected.length;
const note = omitted > 0
? "\n（因长度上限，正文仅节选首章与最近章节，中间 " + omitted + " 章未附；判断时请注明节选局限）"
: "";
return truncateText(header + "\n" + blocks.join("\n") + note, budget);
}

/* mode: 'consistency' | 'summary' | 'plot-hole' | 'foreshadow'（含中文别名）
* options: { maxLength = 12000（总字数上限，硬上限）, maxNoteChars = 700（单张设定卡上限）}
* 返回纯文本提示词：任务说明 + 书名/类型/简介 + 设定卡（截断）+ 自动分析 +
* 章节目录 + 正文节选（优先首章与最近章节）+ 中文条目式输出要求。
*/
function buildAiCheckPrompt(novel, mode, options) {
const modeKey = normalizeMode(mode);
const cfg = AI_CHECK_MODES[modeKey];
const opts = options || {};
const maxLength = clampInt(
opts.maxLength!= null? opts.maxLength: opts.maxChars, 12000, 1, 1000000);
const perNoteCap = clampInt(opts.maxNoteChars, 700, 20, 100000);
const n = novel || {};
const short = maxLength < 1500;

const footer = short
? "请用中文按条目输出，每条含\u3010位置\u3011\u3010问题\u3011\u3010修改建议\u3011；无问题请明确说明；不要编造节选之外的内容。"
: "\u3010输出要求\u3011\n" +
"1. 全程使用中文，按条目编号输出，不要写成散文。\n" +
"2. 每条包含：\u3010类别\u3011\u3010位置\u3011（章节名或设定卡名）\u3010问题/内容\u3011\u3010依据\u3011（引用原文关键句）\u3010修改建议\u3011（具体可执行的改法）。\n" +
"3. 按重要程度排序：先列确定存在的问题，再列疑似问题并标注「疑似」。\n" +
"4. 没有发现问题时明确写「未发现明显问题」，不要为了凑数编造问题。\n" +
"5. 正文为节选：无法仅凭节选判断的，标注「需结合全文确认」，不要臆测未附章节的内容。";

const introCap = Math.max(60, Math.floor(maxLength * 0.06));
const headFull =
"你是一位经验丰富的中文小说编辑，请对下面这部小说做「" + cfg.label + "」。" + cfg.task + "\n" +
"书名：《" + (asText(n.title).trim() || "未命名") + "》" +
(asText(n.genre).trim()? "（类型：" + asText(n.genre).trim() + "）": "") + "\n" +
"简介：" + (truncateText(asText(n.intro).trim(), introCap) || "（无）") + "\n" +
"检查要点：\n" + cfg.points.map((p, i) => (i + 1) + ". " + p).join("\n");
const head = truncateText(headFull, Math.max(120, Math.floor(maxLength * 0.16)));

const notesSection = buildNotesSection(n, cfg, Math.floor(maxLength * 0.28), perNoteCap);
const analysisSection = buildAnalysisSection(n, modeKey, Math.floor(maxLength * 0.12));
const catalogSection = buildCatalogSection(n, Math.floor(maxLength * 0.12));

const fixed = [head, notesSection, analysisSection, catalogSection, footer]
.filter(Boolean).join("\n\n");
const excerptBudget = maxLength - fixed.length - 2;
const excerptSection = excerptBudget > 80? buildExcerptSection(n, excerptBudget): "";

let prompt = [head, notesSection, analysisSection, catalogSection, excerptSection, footer]
.filter(Boolean).join("\n\n");
if (prompt.length > maxLength) {
// 硬上限兜底：保留输出要求，中间截断。
const keepFooter = footer.length < maxLength? footer: "";
prompt = truncateText(prompt.slice(0, prompt.length - footer.length),
maxLength - keepFooter.length - 2) + (keepFooter? "\n\n" + keepFooter: "");
if (prompt.length > maxLength) prompt = prompt.slice(0, maxLength);
}
return prompt;
}

return {
parseCharacterName,
extractCharacterMentions,
buildRelationshipGraph,
buildTimeline,
foreshadowCandidates,
matchForeshadows,
buildAiCheckPrompt,
DEFAULT_FORESHADOW_SIGNALS,
AI_CHECK_MODES
};
});
