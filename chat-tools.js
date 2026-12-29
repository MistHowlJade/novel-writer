"use strict";
/*
* 墨间 · AI 对话搭档数据层（chat-tools）
* 浏览器中挂到 window.MojianChatTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖纯函数：不依赖 DOM、localStorage、网络，不发起任何 AI 请求，
* 只做对话数据结构、系统提示词组装、OpenAI 兼容请求体组装与回复建议提取。
*
* 数据结构：
* Conversation { id, novelId, title, messages: Message[], createdAt, updatedAt, seq}
* Message { id, role: "user"|"assistant"|"system", content, createdAt}
* id 由「时间戳(base36) + 单调序号」生成，不依赖随机数；注入 now 即可复现测试。
* seq 是该对话下一条消息的序号，随序列化保存，避免恢复后 id 撞车。
*
* 提供：
* createConversation(novelId, title?, now?) 新建空对话（title 可省略，now 可注入）
* addMessage(conv, role, content, now?) 追加消息并返回该消息；非法输入返回 null 不改动
* serializeConversation(conv) 校验后转 JSON 字符串，非法返回 null
* parseConversation(input) 解析 JSON 字符串/对象并校验，非法返回 null
* conversationStats(conv) 轮次 / 字数 / 估算 token
* estimateTokens(text) token 粗估（口径见函数注释）
* buildChatSystemPrompt(novel, options?) 作者搭档系统提示词（带长度上限截断）
* buildChatRequest(conv, novel, options?) 组装 chat/completions 请求体（历史裁剪保 system）
* extractSuggestions(assistantText) 从 AI 回复提取可存设定卡的条目
* conversationTitleFromMessages(messages) 由首条用户消息生成自动标题
*
* novel 形状与 app.js 一致：{ id, title, genre?, intro?, notes?: [{type,title,content}],
* chapters?: [{title, content, summary?}]}。设定卡 type 现有 人物/世界观/大纲/灵感，
* 本模块另识别「伏笔」卡（UI 未支持该类型时可自行映射，如存为大纲/灵感）。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianChatTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

const ROLES = ["user", "assistant", "system"];
const DEFAULT_TITLE = "新对话";
const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_SYSTEM_MAX_CHARS = 6000;
const DEFAULT_CONTEXT_TOKEN_LIMIT = 8000;
const MESSAGE_TOKEN_OVERHEAD = 4; // 每条消息的 role/分隔符等结构开销粗估

function toStr(v) { return v == null? "": String(v);}
function isPlainObject(v) { return v!= null && typeof v === "object" &&!Array.isArray(v);}
function clampInt(v, fallback, min, max) {
const n = Math.floor(Number(v));
if (!Number.isFinite(n)) return fallback;
return Math.min(max, Math.max(min, n));
}
// now 可为毫秒数、Date 或可调用函数；非法/缺省时取 Date.now()
function resolveNow(now) {
let t = typeof now === "function"? now(): now;
if (t instanceof Date) t = t.getTime();
t = Number(t);
return Number.isFinite(t) && t >= 0? Math.floor(t): Date.now();
}

/* ================================================================
* token 粗估
* 口径（自带简单估算，偏保守、宁可高估以免超上下文）：
* CJK 汉字/假名/谚文 1 字 ≈ 1 token；ASCII 字母数字 4 字符 ≈ 1 token；
* 其它非空白字符（标点、符号）2 字符 ≈ 1 token；空白不计。结果向上取整。
* ================================================================ */
const CJK_RE = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;
function estimateTokens(text) {
const s = toStr(text);
let cjk = 0, ascii = 0, other = 0;
for (const ch of s) {
if (/\s/.test(ch)) continue;
if (CJK_RE.test(ch)) cjk++;
else if (/[A-Za-z0-9]/.test(ch)) ascii++;
else other++;
}
return Math.ceil(cjk + ascii / 4 + other / 2);
}
function messageTokens(msg) {
return estimateTokens(msg && msg.content) + MESSAGE_TOKEN_OVERHEAD;
}

/* ================================================================
* 1. 对话与消息
* ================================================================ */
// 模块级单调序号：同一毫秒内多次建对话/加消息也不撞 id，且不依赖随机。
let globalSeq = 0;
function nextId(prefix, nowMs, seq) {
return prefix + "-" + nowMs.toString(36) + "-" + seq.toString(36);
}

function createConversation(novelId, title, now) {
// 允许 createConversation(novelId, now) 省略标题
if (title!= null && typeof title!== "string") { now = title; title = null;}
const t = resolveNow(now);
const cleanTitle = toStr(title).trim();
return {
id: nextId("conv", t, ++globalSeq),
novelId: toStr(novelId),
title: cleanTitle || DEFAULT_TITLE,
messages: [],
createdAt: t,
updatedAt: t,
seq: 0,
};
}

function isValidMessage(m) {
return isPlainObject(m)
&& typeof m.id === "string" && m.id.length > 0
&& ROLES.indexOf(m.role)!== -1
&& typeof m.content === "string"
&& Number.isFinite(m.createdAt) && m.createdAt >= 0;
}
function isValidConversation(c) {
if (!isPlainObject(c)) return false;
if (typeof c.id!== "string" ||!c.id) return false;
if (typeof c.novelId!== "string") return false;
if (typeof c.title!== "string") return false;
if (!Array.isArray(c.messages) ||!c.messages.every(isValidMessage)) return false;
if (!Number.isFinite(c.createdAt) || c.createdAt < 0) return false;
if (!Number.isFinite(c.updatedAt) || c.updatedAt < 0) return false;
const ids = new Set(c.messages.map(m => m.id));
if (ids.size!== c.messages.length) return false; // 消息 id 不得重复
return true;
}
// 归一化拷贝：只保留已知字段，避免把 UI 临时字段写进存档
function normalizeConversation(c) {
const seq = Number.isInteger(c.seq) && c.seq >= 0? c.seq: c.messages.length;
return {
id: c.id,
novelId: c.novelId,
title: c.title,
messages: c.messages.map(m => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt})),
createdAt: c.createdAt,
updatedAt: c.updatedAt,
seq,
};
}

/*
* 追加一条消息（原地修改 conv 并返回新消息）。role 非法、content 为空、
* conv 结构非法时返回 null 且不改动 conv。首条用户消息且标题仍是默认时自动生成标题。
*/
function addMessage(conv, role, content, now) {
if (!isValidConversation(conv)) return null;
if (ROLES.indexOf(role) === -1) return null;
const text = toStr(content);
if (!text.trim()) return null;
const t = resolveNow(now);
if (!Number.isInteger(conv.seq) || conv.seq < 0) conv.seq = conv.messages.length;
const msg = { id: nextId("msg", t, ++globalSeq * 100000 + conv.seq), role, content: text, createdAt: t};
conv.seq += 1;
conv.messages.push(msg);
conv.updatedAt = t;
if (role === "user" && (conv.title === DEFAULT_TITLE ||!conv.title.trim())) {
conv.title = conversationTitleFromMessages(conv.messages);
}
return msg;
}

function serializeConversation(conv) {
if (!isValidConversation(conv)) return null;
return JSON.stringify(normalizeConversation(conv));
}

function parseConversation(input) {
let data = input;
if (typeof input === "string") {
if (!input.trim()) return null;
try { data = JSON.parse(input);} catch (e) { return null;}
}
if (!isValidConversation(data)) return null;
return normalizeConversation(data);
}

/*
* 对话统计。rounds = 用户消息数（一问一轮）；completedRounds = 已有助手回复的轮数
* （按 user→assistant 配对顺序计）。chars 为含空白字符数，wordCount 为去空白字数
* （与 core.js wordCount 口径一致）。estimatedTokens 含每条消息结构开销。
*/
function conversationStats(conv) {
const messages = isPlainObject(conv) && Array.isArray(conv.messages)
? conv.messages.filter(isValidMessage): [];
const stats = {
messageCount: messages.length,
userCount: 0, assistantCount: 0, systemCount: 0,
rounds: 0, completedRounds: 0,
totalChars: 0, wordCount: 0, userChars: 0, assistantChars: 0,
estimatedTokens: 0,
};
let awaitingReply = false;
for (const m of messages) {
const chars = m.content.length;
stats.totalChars += chars;
stats.wordCount += m.content.replace(/\s/g, "").length;
stats.estimatedTokens += messageTokens(m);
if (m.role === "user") { stats.userCount++; stats.userChars += chars; awaitingReply = true;}
else if (m.role === "assistant") {
stats.assistantCount++; stats.assistantChars += chars;
if (awaitingReply) { stats.completedRounds++; awaitingReply = false;}
} else stats.systemCount++;
}
stats.rounds = stats.userCount;
return stats;
}

/* ================================================================
* 5. 自动标题：首条用户消息截断
* ================================================================ */
function conversationTitleFromMessages(messages, maxLength) {
const list = Array.isArray(messages)? messages
: (isPlainObject(messages) && Array.isArray(messages.messages)? messages.messages: []);
const max = clampInt(maxLength, 24, 4, 200);
const first = list.find(m => m && m.role === "user" && toStr(m.content).trim());
if (!first) return DEFAULT_TITLE;
let title = toStr(first.content)
.replace(/```[\s\S]*?```/g, " ") // 去代码块
.replace(/[#>*_`~[\]()]/g, " ") // 去常见 Markdown 符号
.replace(/\s+/g, " ")
.trim()
.replace(/^[「『“"']+|[」』”"']+$/g, "")
.trim();
if (!title) return DEFAULT_TITLE;
if (title.length > max) title = title.slice(0, max).trimEnd() + "…";
return title;
}

/* ================================================================
* 2. 系统提示词
* ================================================================ */
function excerpt(text, maxChars) {
const s = toStr(text).replace(/\s+/g, " ").trim();
if (s.length <= maxChars) return s;
return s.slice(0, Math.max(0, maxChars - 1)).trimEnd() + "…";
}
const CARD_TYPE_ORDER = ["人物", "世界观", "伏笔", "大纲", "灵感"];
function cardSections(novel, perCardChars, maxCards) {
const notes = novel && Array.isArray(novel.notes)? novel.notes.filter(n => n && (n.title || n.content)): [];
if (!notes.length) return "";
const groups = new Map();
const ordered = notes.map((n, i) => ({ n, i })).sort((a, b) => (b.n.pinned ? 1 : 0) - (a.n.pinned ? 1 : 0) || a.i - b.i).map(x => x.n);
for (const n of ordered.slice(0, maxCards)) {
const type = toStr(n.type).trim() || "设定";
if (!groups.has(type)) groups.set(type, []);
groups.get(type).push(n);
}
const types = [...groups.keys()].sort((a, b) => {
const ia = CARD_TYPE_ORDER.indexOf(a), ib = CARD_TYPE_ORDER.indexOf(b);
return (ia === -1? 99: ia) - (ib === -1? 99: ib);
});
const blocks = types.map(type => {
const lines = groups.get(type).map(n => {
const title = excerpt(n.title, 60) || "（未命名）";
const body = excerpt(n.content, perCardChars);
return "- " + title + (body? "：" + body: "");
});
return "【" + type + "设定卡】\n" + lines.join("\n");
});
if (notes.length > maxCards) blocks.push("（另有 " + (notes.length - maxCards) + " 张设定卡未列入）");
return blocks.join("\n\n");
}
function recentChapterSection(novel, count, perChapterChars) {
const chapters = novel && Array.isArray(novel.chapters)? novel.chapters: [];
if (!chapters.length || count <= 0) return "";
const recent = chapters.slice(-count);
const startIndex = chapters.length - recent.length;
const lines = recent.map((ch, i) => {
const title = excerpt(ch && ch.title, 60) || ("第" + (startIndex + i + 1) + "章");
const summary = ch && toStr(ch.summary).trim();
// 有摘要用摘要；没有则用正文开头节选占位，并标注是节选而非摘要
const body = summary? excerpt(summary, perChapterChars)
: excerpt(ch && ch.content, perChapterChars);
return "- 第" + (startIndex + i + 1) + "章《" + title + "》"
+ (body? (summary? "摘要：": "正文节选：") + body: "（暂无正文）");
});
return "【最近章节】（共 " + chapters.length + " 章，以下为最近 " + recent.length + " 章）\n" + lines.join("\n");
}

/*
* options: { maxChars=6000, recentChapterCount=3, cardContentChars=300,
* chapterExcerptChars=300, maxCards=60, extraInstructions?}
* 截断策略：人设/作品/风格要求（头尾）优先保留，设定卡与章节节选（中段）按预算截断；
* 无论如何返回值长度不超过 maxChars（maxChars 过小时硬截断）。
*/
function buildChatSystemPrompt(novel, options) {
const opts = isPlainObject(options)? options: {};
const maxChars = clampInt(opts.maxChars, DEFAULT_SYSTEM_MAX_CHARS, 100, 100000);
const n = isPlainObject(novel)? novel: {};

const head = [
"你是一位中文小说作者的写作搭档，陪作者一起打磨这部作品：讨论剧情、人物、设定与伏笔，帮作者把想法变成能落笔的方案。",
"【作品】《" + (excerpt(n.title, 80) || "未命名作品") + "》"
+ (toStr(n.genre).trim()? "（类型：" + excerpt(n.genre, 40) + "）": ""),
toStr(n.intro).trim()? "【作品简介】" + excerpt(n.intro, 600): "",
].filter(Boolean).join("\n\n");

const middle = [
cardSections(n, clampInt(opts.cardContentChars, 300, 20, 5000), clampInt(opts.maxCards, 60, 1, 1000)),
recentChapterSection(n, clampInt(opts.recentChapterCount, 3, 0, 50),
clampInt(opts.chapterExcerptChars, 300, 20, 5000)),
].filter(Boolean).join("\n\n");

const tail = [
"【回答风格要求】",
"- 全程用中文回答，语气像并肩写作的搭档，不说空话套话。",
"- 建议要具体、可执行：指出改哪里、怎么改、改完有什么效果，必要时给出示例句或场景 beats。",
"- 严格尊重已有设定：不擅自更改人物、世界观与既定剧情；发现与设定卡/前文冲突时先明确指出，再给调和方案。",
"- 不确定的信息不要编造；信息不足时先说明缺什么，并基于现有设定给暂定方案。",
"- 当你提出可长期保存的新设定时，单独成行并以「人物：」「设定：」「伏笔：」等标记开头（如「伏笔：玉佩裂纹——每逢月圆扩大一分」），方便作者一键存为设定卡。",
toStr(opts.extraInstructions).trim()? "- " + excerpt(opts.extraInstructions, 500): "",
].filter(Boolean).join("\n");

const full = [head, middle, tail].filter(Boolean).join("\n\n");
if (full.length <= maxChars) return full;

// 中段超预算：保留头尾，中段截断并注明
const note = "\n…（设定与章节节选过长，已截断）";
const middleBudget = maxChars - head.length - tail.length - note.length - 4; // 两个 \n\n
if (middleBudget >= 50) {
return head + "\n\n" + middle.slice(0, middleBudget).trimEnd() + note + "\n\n" + tail;
}
// 预算极小：头+尾仍放不下则硬截断，保证不超上限
return (head + "\n\n" + tail).slice(0, maxChars);
}

/* ================================================================
* 3. 请求体组装（纯组装，不发请求）
* options: { model, temperature=0.7, maxTokens, contextTokenLimit=8000,
* systemPrompt（覆盖自动生成）, maxSystemChars}
* 裁剪：system（自动生成 + 历史中的 system 消息）永不裁剪；其余历史保留
* 最近的连续后缀直到放进预算；至少保留最后一条非 system 消息（哪怕超预算，
* 也不擅自改写/截断作者刚发的内容）。maxTokens 会从上下文预算中预留。
* 返回 { body, estimatedTokens, droppedCount}，droppedCount 为被裁掉的历史条数。
* ================================================================ */
function buildChatRequest(conv, novel, options) {
const opts = isPlainObject(options)? options: {};
const model = toStr(opts.model).trim() || DEFAULT_MODEL;
let temperature = Number(opts.temperature);
if (!Number.isFinite(temperature)) temperature = 0.7;
temperature = Math.min(2, Math.max(0, temperature));
const maxTokens = Number.isInteger(opts.maxTokens) && opts.maxTokens > 0? opts.maxTokens: null;
const limit = clampInt(opts.contextTokenLimit, DEFAULT_CONTEXT_TOKEN_LIMIT, 100, 10000000);
const budget = Math.max(0, limit - (maxTokens || 0));

const systemText = typeof opts.systemPrompt === "string" && opts.systemPrompt.trim()
? opts.systemPrompt
: buildChatSystemPrompt(novel, { maxChars: opts.maxSystemChars});
const systemMsg = { role: "system", content: systemText};

const history = isPlainObject(conv) && Array.isArray(conv.messages)
? conv.messages.filter(isValidMessage): [];
const historySystem = history.filter(m => m.role === "system");
const rest = history.filter(m => m.role!== "system");

let used = messageTokens(systemMsg)
+ historySystem.reduce((sum, m) => sum + messageTokens(m), 0);

// 从最新往旧保留连续后缀
let keepFrom = rest.length;
for (let i = rest.length - 1; i >= 0; i--) {
const cost = messageTokens(rest[i]);
if (used + cost > budget && keepFrom < rest.length) break; // 已至少保留一条
used += cost;
keepFrom = i;
if (used > budget) break; // 最后一条本身超预算：保留它并停止
}
const kept = rest.slice(keepFrom);
const droppedCount = keepFrom;

// 历史 system 保持原相对位置的近似：紧跟自动 system 之后、对话之前
const messages = [systemMsg]
.concat(historySystem.map(m => ({ role: m.role, content: m.content})))
.concat(kept.map(m => ({ role: m.role, content: m.content})));

const body = { model, messages, temperature};
if (maxTokens) body.max_tokens = maxTokens;
return { body, estimatedTokens: used, droppedCount};
}

/* ================================================================
* 4. 从 AI 回复提取可存设定卡的条目
* 识别：
* 标记行：人物：林晚——冷静的剑修 / 【伏笔】玉佩裂纹：每逢月圆扩大
* （可带 - * • 或 1. 2、 等列表前缀，可带 **加粗**）
* 分组编号列表：先出现「人物建议：」「【伏笔】」等小标题，
* 其后编号/项目列表每条都按该类型提取，直到出现普通段落。
* 类型归一：设定/地点/势力/物品/功法/规则→世界观，剧情/情节→大纲，
* 点子→灵感；人物/世界观/伏笔/大纲/灵感 原样保留。
* 标题与内容以 —— / — / ： /: / - 等分隔；无分隔时取首句为标题。
* 缩进的续行并入上一条内容。无任何标记返回 []。同 type+title 去重。
* ================================================================ */
const TYPE_ALIASES = {
"人物": "人物", "角色": "人物",
"世界观": "世界观", "设定": "世界观", "地点": "世界观", "势力": "世界观",
"物品": "世界观", "功法": "世界观", "规则": "世界观", "体系": "世界观",
"伏笔": "伏笔", "悬念": "伏笔",
"大纲": "大纲", "剧情": "大纲", "情节": "大纲",
"灵感": "灵感", "点子": "灵感",
};
const MARKER_NAMES = Object.keys(TYPE_ALIASES).join("|");
const LIST_PREFIX = "(?:[-*•·]\\s+|\\d{1,3}\\s*[.、)）]\\s*)?";
const MARKER_LINE_RE = new RegExp(
"^\\s*" + LIST_PREFIX + "(?:【\\s*(" + MARKER_NAMES + ")\\s*】|\\*{0,2}(" + MARKER_NAMES + ")\\*{0,2}\\s*[:：])\\s*(.*)$");
const HEADING_RE = new RegExp(
"^\\s*#{0,6}\\s*(?:【\\s*(" + MARKER_NAMES + ")\\s*】|\\*{0,2}(" + MARKER_NAMES + ")(?:建议|条目|清单|列表)?\\*{0,2}\\s*[:：]?)\\s*$");
const LIST_ITEM_RE = /^\s*(?:[-*•·]\s+|\d{1,3}\s*[.、)）]\s*)(.+)$/;

function cleanInline(s) {
return toStr(s).replace(/\*\*/g, "").replace(/`/g, "").trim();
}
function splitTitleContent(raw) {
const text = cleanInline(raw);
if (!text) return null;
const sep = text.match(/^(.{1,60}?)\s*(?:——|—|–|\||[:：])\s*(.+)$/)
|| text.match(/^(.{1,40}?)\s+-\s+(.+)$/);
if (sep) {
const title = sep[1].replace(/^[「『“"']+|[」』”"']+$/g, "").trim();
const content = sep[2].trim();
if (title && content) return { title: title.slice(0, 60), content: content.slice(0, 2000)};
}
// 无分隔符：首句（。！？或逗号前）作标题，整句作内容
const firstClause = text.split(/[。！？；;]/)[0].trim();
const title = (firstClause.length > 24? firstClause.slice(0, 24) + "…": firstClause) || text.slice(0, 24);
return { title: title.slice(0, 60), content: text.slice(0, 2000)};
}

function extractSuggestions(assistantText) {
const text = toStr(assistantText);
if (!text.trim()) return [];
const results = [];
const seen = new Set();
let currentType = null; // 分组小标题设定的当前类型
let last = null; // 最近一条建议（供缩进续行并入）

function push(type, raw) {
const parsed = splitTitleContent(raw);
if (!parsed) return;
const key = type + "\n" + parsed.title;
if (seen.has(key)) { last = null; return;}
seen.add(key);
last = { type, title: parsed.title, content: parsed.content};
results.push(last);
}

for (const line of text.split(/\r?\n/)) {
if (!line.trim()) { last = null; continue;} // 空行结束续行，但保留分组类型

const marker = line.match(MARKER_LINE_RE);
if (marker && marker[3].trim()) {
currentType = null;
push(TYPE_ALIASES[marker[1] || marker[2]], marker[3]);
continue;
}
const heading = line.match(HEADING_RE);
if (heading) {
currentType = TYPE_ALIASES[heading[1] || heading[2]];
last = null;
continue;
}
// 缩进续行并入上一条
if (last && /^\s+\S/.test(line) && !LIST_ITEM_RE.test(line)) {
last.content = (last.content + "\n" + cleanInline(line)).slice(0, 2000);
continue;
}
const item = line.match(LIST_ITEM_RE);
if (item && currentType) {
// 列表项内部若自带标记已在上面处理；这里按分组类型提取
push(currentType, item[1]);
continue;
}
// 普通段落：结束分组与续行
currentType = null;
last = null;
}
return results;
}

return {
ROLES, DEFAULT_TITLE, DEFAULT_MODEL,
DEFAULT_SYSTEM_MAX_CHARS, DEFAULT_CONTEXT_TOKEN_LIMIT,
createConversation, addMessage,
serializeConversation, parseConversation, isValidConversation,
conversationStats, estimateTokens,
buildChatSystemPrompt, buildChatRequest,
extractSuggestions, conversationTitleFromMessages,
};
});
