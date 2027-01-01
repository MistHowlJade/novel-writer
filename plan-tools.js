"use strict";
/*
* 墨间 · AI 章节计划纯函数模块（plan-tools）
* 浏览器中挂到 window.MojianPlanTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 不依赖 DOM、localStorage 或任何第三方库。
*
* 分工（避免与已有模块重复）：
* - outline-tools.js 管「已有大纲设定卡」的结构解析（卷/章/场景/节拍）、覆盖匹配，
* 以及面向整本书的 buildOutlinePrompt；本模块不解析设定卡、不做覆盖匹配。
* - ai-tools.js 的 parseAiChapter 管「单章 AI 正文」的标题/正文清洗；本模块不处理正文。
* - planner-tools.js 管日期/字数进度规划；本模块只管「一批待写章节」的计划本身。
* 本模块聚焦一条链：buildChapterPlanPrompt 生成提示词 -> AI 返回多章计划文本 ->
* parseChapterPlan 解析为计划项 -> validatePlan / allocateWords 校验与分配字数 ->
* planToChapters 批量转章节草案，或 mergePlanIntoOutline 并回大纲文本。
* 章号口径与 outline-tools 一致：认「第X章/节/回」，X 可为阿拉伯或中文数字；
* 此处自带一份简化中文数字解析（零依赖、单文件可独立加载），不跨模块引用。
*
* 计划项形态：{ number, title, outline, targetWords, raw}
* - number：章号（整数）；解析时无章号的项按顺序补号（options.numberMissing=false 时为 null）。
* - title：标题原文规范化结果，带「第X章」前缀时保留前缀（如「第一章 夜探」），
* 编号列表 / 竖线格式则为纯标题（如「夜探」）；缺失时用「第N章」兜底。
* - outline：章纲文本，无则为 ''。targetWords：目标字数，无则为 null。
* - raw：该项对应的原文行（多行以 \n 连接），供 UI 回显/排查；手工构造的项可省略。
*
* 约定：
* - 所有函数对 null / 缺字段 / 类型不对的输入都容忍，按空数据处理，不抛错。
* - 纯函数：不修改入参（数组与对象均复制后再改），文案为简体中文。
*/
(function (root, factory) {
const api = factory();
if (typeof module === "object" && module.exports) module.exports = api;
if (root) root.MojianPlanTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

/* ================================================================
* 通用小工具
* ================================================================ */

function asText(v) { return v == null? "": String(v);}
function asArray(v) { return Array.isArray(v)? v: [];}
function isObject(v) { return v!= null && typeof v === "object" &&!Array.isArray(v);}

// 正整数：接受数字与纯数字字符串；布尔、非有限、<=0 一律返回 null。
function toPositiveInt(v) {
if (typeof v === "boolean") return null;
const n = typeof v === "string"? Number(v.replace(/[,，\s]/g, "")): Number(v);
if (!Number.isFinite(n) || n <= 0) return null;
return Math.floor(n);
}

// 去空白后的字符数（与 core.js / outline-tools 字数口径一致）。
function compactLength(text) { return asText(text).replace(/\s/g, "").length;}

// 全角数字转半角，便于正则统一处理（只用于工作副本，raw 保留原文）。
function normalizeDigits(text) {
return asText(text).replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xFF10));
}

/* ================================================================
* 中文数字 <-> 数值（简化版，口径同 outline-tools 的 cnToNumber）
* ================================================================ */

const CN_DIGITS = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9};
const CN_UNITS = { "十": 10, "百": 100, "千": 1000, "万": 10000};

// 「一百零三」-> 103、「二十」-> 20、「两千」-> 2000；阿拉伯数字串也接受；非法返回 null。
function cnToNumber(s) {
const str = normalizeDigits(asText(s)).trim();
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
section += (pending === null? 1: pending) * unit; // 「十」=10、「十五」=15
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

const CN_DIGIT_CHARS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const CN_UNIT_CHARS = ["", "十", "百", "千"];

// 0~99999 的整数转中文数字：10->十、101->一百零一、1010->一千零一十、10001->一万零一。
// 超出范围或非法时原样返回阿拉伯数字串（标题兜底，不抛错）。
function numberToChinese(n) {
const num = Math.floor(Number(n));
if (!Number.isFinite(num) || num < 0 || num > 99999) return asText(n);
if (num === 0) return "零";
function sectionToChinese(sec) {
// sec 为 1~9999
let out = "";
let zeroPending = false;
const digits = String(sec).padStart(4, "0").split("").map(Number);
digits.forEach((d, i) => {
const unit = CN_UNIT_CHARS[3 - i];
if (d === 0) {
if (out) zeroPending = true;
return;
}
if (zeroPending) { out += "零"; zeroPending = false;}
out += CN_DIGIT_CHARS[d] + unit;
});
return out;
}
const high = Math.floor(num / 10000);
const low = num % 10000;
let out = "";
if (high > 0) {
out += sectionToChinese(high) + "万";
if (low > 0 && low < 1000) out += "零";
}
if (low > 0) out += sectionToChinese(low);
// 「一十」开头的写法省略「一」：「一十五」->「十五」（仅限整串开头，百位后的「一百一十」保留）
if (out.startsWith("一十")) out = out.slice(1);
return out;
}

// 章号 token：阿拉伯数字或中文数字串。
const NUM_TOKEN = "(?:\\d+|[零一二两三四五六七八九十百千万]+)";
const CHAPTER_PREFIX_RE = new RegExp("^第\\s*(" + NUM_TOKEN + ")\\s*[章节回]\\s*[:：、.．\\-—–]?\\s*");
const CHAPTER_ANYWHERE_RE = new RegExp("第\\s*(" + NUM_TOKEN + ")\\s*[章节回]");

// 从标题里取章号（同 outline-tools.chapterNumberOf 口径）；无章号返回 null。
function chapterNumberOf(title) {
const m = normalizeDigits(asText(title)).match(CHAPTER_ANYWHERE_RE);
return m? cnToNumber(m[1]): null;
}

// 去掉「第X章」/ 编号列表前缀后的标题主体；无主体返回 ''。
function titleSuffix(title) {
let t = asText(title).trim();
t = t.replace(CHAPTER_PREFIX_RE, "");
t = t.replace(/^\d+\s*[.、)）]\s*/, "");
return t.trim();
}

// 按 style 生成「第N章」前缀（不含标题主体）。
function chapterLabel(number, titleStyle) {
const n = toPositiveInt(number) || 1;
return "第" + (titleStyle === "chinese"? numberToChinese(n): String(n)) + "章";
}

/* ================================================================
* 1. buildChapterPlanPrompt：生成让 AI 输出结构化章节计划的提示词
*
* input: { novelTitle, genre, intro, worldSummary,
* characters: [{ name, role}], existingOutline,
* recentSummaries: [string | { title?, summary}],
* chapterCount = 10, wordsPerChapter = 3000,
* direction, startNumber?}
* 空字段省略对应段落；chapterCount 夹在 1~100，wordsPerChapter 夹在 100~20000。
* 输出格式被钉死为「每章一行」竖线格式，正是 parseChapterPlan 的首选解析格式，
* 形成提示词 <-> 解析的闭环。
* ================================================================ */

function buildChapterPlanPrompt(input) {
const src = isObject(input)? input: {};
const chapterCount = Math.min(100, Math.max(1, toPositiveInt(src.chapterCount) || 10));
const wordsPerChapter = Math.min(20000, Math.max(100, toPositiveInt(src.wordsPerChapter) || 3000));
const startNumber = toPositiveInt(src.startNumber);

const novelTitle = asText(src.novelTitle).trim();
const genre = asText(src.genre).trim();
const intro = asText(src.intro).trim();
const worldSummary = asText(src.worldSummary).trim();
const existingOutline = asText(src.existingOutline).trim();
const direction = asText(src.direction).trim();

const characters = asArray(src.characters)
.map((c) => {
if (typeof c === "string") return c.trim();
if (!isObject(c)) return "";
const name = asText(c.name).trim();
const role = asText(c.role).trim();
if (!name) return "";
return role? name + "（" + role + "）": name;
})
.filter(Boolean);

const recentSummaries = asArray(src.recentSummaries)
.map((s) => {
if (typeof s === "string") return s.trim();
if (!isObject(s)) return "";
const title = asText(s.title).trim();
const summary = asText(s.summary).trim();
if (!summary) return title;
return title? title + "：" + summary: summary;
})
.filter(Boolean);

const rangeText = startNumber
? "从第" + startNumber + "章起，连续规划接下来的 " + chapterCount + " 章（第" +
startNumber + "章到第" + (startNumber + chapterCount - 1) + "章）"
: "连续规划接下来的 " + chapterCount + " 章";

const parts = [];
parts.push(
"你是一名经验丰富的小说策划编辑。请为下面这部小说" + rangeText +
"的章节计划，只输出计划，不要写小说正文。"
);

const bookLines = [];
if (novelTitle) bookLines.push("书名：《" + novelTitle + "》");
if (genre) bookLines.push("类型：" + genre);
if (intro) bookLines.push("简介：" + intro);
// 段标题用方括号包裹（unicode 转义，避免编辑工具吞掉整段）
const heading = (s) => "\u3010" + s + "\u3011";
if (bookLines.length) parts.push(heading("作品信息") + "\n" + bookLines.join("\n"));
if (worldSummary) parts.push(heading("世界观") + "\n" + worldSummary);
if (characters.length) parts.push(heading("主要人物") + "\n" + characters.join("、"));
if (existingOutline) parts.push(heading("已有大纲") + "\n" + existingOutline);
if (recentSummaries.length) {
parts.push(heading("最近章节摘要") + "\n" + recentSummaries.map((s, i) => (i + 1) + ". " + s).join("\n"));
}
if (direction) parts.push(heading("本次规划方向") + "\n" + direction);

const firstLabel = chapterLabel(startNumber || 1, "arabic");
const continuity = (existingOutline || recentSummaries.length)
? "4. 剧情必须承接已有大纲与最近章节摘要，不要与既有设定、人物关系矛盾；新伏笔要标注埋设、旧伏笔适时回收。"
: "4. 剧情前后连贯、逐章推进，不要与既有设定、人物关系矛盾；新伏笔要标注埋设、旧伏笔适时回收。";
parts.push([
heading("输出要求"),
"1. 严格按下面格式输出，每章占一行，共 " + chapterCount + " 行，不要多也不要少：",
firstLabel + " 标题 | 章纲：…… | 目标字数：" + wordsPerChapter,
"2. 章号连续递增，标题简洁有吸引力且互不重复，不要用「第X章」充当标题主体。",
"3. 每章章纲写 50~120 字，必须包含：本章的冲突或目标、关键转折、章末钩子（悬念或反转，让读者想看下一章）。",
continuity,
"5. 节奏有起伏：不要连续多章都是铺垫或都是高潮，重要事件给足篇幅，过渡章也要有信息增量。",
"6. 每章目标字数以 " + wordsPerChapter + " 字为基准，可按剧情轻重在 ±20% 内调整，写整数。",
"7. 只输出这 " + chapterCount + " 行计划，不要输出正文、解释、前言、结语、Markdown 表格或代码块。",
].join("\n"));

return parts.join("\n\n");
}

  /* ================================================================
   * 2. parseChapterPlan：解析 AI 返回的章节计划文本
   *
   * 容忍的格式（可混排）：
   * a) 竖线格式：「第1章 标题 | 章纲：…… | 目标字数：3000」
   *    以及无章号的「标题 | 章纲 | 3000字」、「第1章 | 标题 | 章纲 | 3000」。
   * b) 章标题行 + 章纲：同行「第一章 夜探：主角潜入」「第2章 决战 — 师徒对峙」
   *    「第3章 归途 - 伏笔回收」，或下一行「章纲：/概要：/内容：/梗概：……」，
   *    或后续普通行作为章纲续行并入本章。
   * c) Markdown：「## 第X章 标题」标题行、「- 第X章 标题」列表行、
   *    「## 纯标题」无章号标题行、「- 纯标题：章纲」列表行。
   * d) 编号列表：「1. 标题：章纲」「2、标题 — 章纲」（编号即章号）。
   * e) 中文数字章号：「第十二章 …」「第一百零三章 …」。
   * f) JSON 数组 / { items: [...] }（AI 不听话时兜底，字段认
   *    number/chapter、title/name、outline/summary/content、targetWords/words）。
   * 前言废话（「以下是章节计划：」等）、代码围栏、分隔线、结尾说明块会被忽略。
   *
   * options: { startNumber = 1, numberMissing = true, defaultTargetWords }
   * 返回 { items, warnings }；解析不到任何项时 items 为 [] 且带一条 warning，不抛错。
   * ================================================================ */

  const OUTLINE_LABELS = "章纲|概要|内容|梗概|情节|大纲|简介";
  const OUTLINE_LABEL_RE = new RegExp("^(" + OUTLINE_LABELS + ")\\s*[:：]\\s*(.*)$");
  const OUTLINE_LABEL_INLINE_RE = new RegExp("(?:^|[\\s|｜:：\\-—–])(" + OUTLINE_LABELS + ")\\s*[:：]\\s*");
  const TARGET_LABEL_RE = /^(?:目标字数|预计字数|字数)\s*[:：]?\s*(?:约|大约)?\s*(\d[\d,，]*)\s*字?\s*$/;
  const TITLE_LABEL_RE = /^(?:章节标题|标题|章名)\s*[:：]\s*(.*)$/;
  const META_HEADING_RE = /^(章节计划|计划|大纲|章节大纲|规划|说明|注意事项|创作说明)/;
  const PREAMBLE_RE = /^(好的|当然|没问题|以下是|下面是|这是|为你|根据|按照|共\s*\d+\s*章|章节计划如下|计划如下|大纲如下)/;
  const TRAILING_RE = /^(说明|备注|注|提示|创作思路|创作说明|写作思路|希望|如果需要|如需)/;
  const SEPARATOR_RE = /^([-*_—=·]{3,})\s*$/;

  // 清洗标题：去 Markdown 加粗/代码标记与包裹引号。
  function cleanTitle(raw) {
    let t = asText(raw).trim();
    t = t.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/`([^`]*)`/g, "$1");
    t = t.replace(/^[「『《""''](.+)[」』》""'']$/, "$1").trim();
    return t.replace(/\s+/g, " ").trim();
  }

  // 从一段文本里抽目标字数并把对应片段剔除，返回 { text, targetWords }。
  // 只认带标签的「目标字数：3000」、括号里的「（3000字）」与行尾的「约3000字」，
  // 避免误删章纲里正常的数字。
  function extractTarget(text) {
    let t = asText(text);
    let targetWords = null;
    const labelled = t.match(/[（(]?\s*(?:目标字数|预计字数|字数)\s*[:：]?\s*(?:约|大约)?\s*(\d[\d,，]*)\s*字?\s*[）)]?/);
    if (labelled) {
      targetWords = toPositiveInt(labelled[1]);
      t = t.replace(labelled[0], " ");
    } else {
      const paren = t.match(/[（(]\s*(?:约|大约)?\s*(\d[\d,，]*)\s*字\s*[）)]/);
      const tail = t.match(/(?:^|[\s|｜:：\-—–])(?:约|大约)?\s*(\d[\d,，]*)\s*字\s*$/);
      const hit = paren || tail;
      if (hit) {
        targetWords = toPositiveInt(hit[1]);
        t = t.replace(hit[0], " ");
      }
    }
    return { text: t.replace(/\s+/g, " ").trim(), targetWords };
  }

  // 把「标题 + 分隔 + 章纲」切开：优先认章纲标签，其次认 — / – / ： / : / 空格- 分隔
  // （与 outline-tools.splitTitleSummary 的口径一致，取第一个分隔符）。
  function splitTitleOutline(text) {
    const t = asText(text).trim();
    const label = t.match(OUTLINE_LABEL_INLINE_RE);
    if (label && label.index != null) {
      const title = t.slice(0, label.index).replace(/[\s|｜:：\-—–]+$/, "").trim();
      const outline = t.slice(label.index + label[0].length).trim();
      return { title, outline };
    }
    const m = t.match(/^(.+?)(?:\s*[—–]\s*|\s+-\s+|\s*[:：]\s*)(.+)$/);
    if (m) return { title: m[1].trim(), outline: m[2].trim() };
    return { title: t, outline: "" };
  }

  // 章纲续行拼接：前文以句末标点结尾则直接接，否则补分号。
  function appendOutline(item, extra) {
    const text = asText(extra).trim();
    if (!text) return;
    if (!item.outline) { item.outline = text; return; }
    item.outline += (/[。！？；;.!?]$/.test(item.outline) ? "" : "；") + text;
  }

  function newItem(fields) {
    return {
      number: fields.number != null ? fields.number : null,
      title: fields.title || "",
      outline: fields.outline || "",
      targetWords: fields.targetWords != null ? fields.targetWords : null,
      rawLines: fields.rawLine ? [fields.rawLine] : [],
      titleMissing: !!fields.titleMissing,
      markerText: fields.markerText || "",
      fromPlain: !!fields.fromPlain,
    };
  }

  // 竖线格式一行 -> 计划项；不是竖线格式返回 null。
  function parsePipeLine(line, rawLine) {
    if (!/[|｜]/.test(line)) return null;
    const parts = line.split(/[|｜]/).map((p) => p.trim()).filter((p) => p !== "");
    if (parts.length < 2) return null;

    let number = null;
    let title = "";
    let outline = "";
    let targetWords = null;
    let markerText = "";

    parts.forEach((part, idx) => {
      const targetOnly = part.match(TARGET_LABEL_RE) ||
        part.match(/^(?:约|大约)?\s*(\d[\d,，]*)\s*字$/) ||
        part.match(/^(\d[\d,，]*)$/); // 纯数字段按目标字数处理
      if (targetOnly && idx > 0) {
        targetWords = toPositiveInt(targetOnly[1]);
        return;
      }
      const label = part.match(OUTLINE_LABEL_RE);
      if (label && idx > 0) {
        const ex = extractTarget(label[2]);
        if (ex.targetWords) targetWords = ex.targetWords;
        outline = outline ? outline + "；" + ex.text : ex.text;
        return;
      }
      if (idx === 0) {
        // 首段：「第X章 标题」/「第X章」/「纯标题」/「1. 标题」
        let head = part.replace(/^#{1,6}\s+/, "").replace(/^[-*+·•]\s+/, "").trim();
        const numbered = head.match(/^(\d+)\s*[.、)）]\s*(.*)$/);
        if (numbered && !CHAPTER_PREFIX_RE.test(head)) {
          number = toPositiveInt(numbered[1]);
          head = numbered[2].trim();
        }
        const chapter = head.match(CHAPTER_PREFIX_RE);
        if (chapter) {
          number = cnToNumber(chapter[1]);
          markerText = "第" + chapter[1] + "章";
          title = head.slice(chapter[0].length).trim();
          title = title ? markerText + " " + cleanTitle(title) : "";
        } else {
          title = cleanTitle(head);
        }
        return;
      }
      // 其余无标签段：第一段无标签文本在标题缺失时作标题，否则作章纲。
      const ex = extractTarget(part);
      if (ex.targetWords && !targetWords) targetWords = ex.targetWords;
      if (!title && ex.text) {
        title = markerText ? markerText + " " + cleanTitle(ex.text) : cleanTitle(ex.text);
      } else if (ex.text) {
        outline = outline ? outline + "；" + ex.text : ex.text;
      }
    });

    if (!title && !outline && number == null) return null;
    return newItem({
      number, title, outline, targetWords, rawLine,
      titleMissing: !title, markerText,
    });
  }

  // JSON 兜底：整段是 JSON 数组或 { items/chapters/plan: [...] } 时解析，否则返回 null。
  function parseJsonPlan(text) {
    const trimmed = asText(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    if (!/^[[{]/.test(trimmed)) return null;
    let data;
    try { data = JSON.parse(trimmed); } catch (e) { return null; }
    const list = Array.isArray(data) ? data
      : isObject(data) ? (asArray(data.items).length ? data.items
        : asArray(data.chapters).length ? data.chapters : data.plan)
      : null;
    if (!Array.isArray(list) || !list.length) return null;
    const items = [];
    list.forEach((entry) => {
      if (typeof entry === "string") {
        if (entry.trim()) items.push(newItem({ title: cleanTitle(entry), rawLine: entry }));
        return;
      }
      if (!isObject(entry)) return;
      const number = toPositiveInt(entry.number != null ? entry.number : entry.chapter) ||
        chapterNumberOf(entry.title || entry.name);
      const title = cleanTitle(entry.title || entry.name || "");
      const outline = asText(entry.outline || entry.summary || entry.description || entry.content).trim();
      const targetWords = toPositiveInt(entry.targetWords != null ? entry.targetWords : entry.words);
      if (!title && !outline && number == null) return;
      items.push(newItem({
        number, title, outline, targetWords,
        rawLine: JSON.stringify(entry),
        titleMissing: !title,
        markerText: number ? chapterLabel(number, "arabic") : "",
      }));
    });
    return items.length ? items : null;
  }

  function parseChapterPlan(text, options) {
    const opts = isObject(options) ? options : {};
    const startNumber = toPositiveInt(opts.startNumber) || 1;
    const numberMissing = opts.numberMissing !== false;
    const defaultTargetWords = toPositiveInt(opts.defaultTargetWords);
    const warnings = [];

    const source = asText(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (!source.trim()) {
      return { items: [], warnings: ["未解析到任何章节计划项：输入为空。"] };
    }

    let items = parseJsonPlan(source);
    if (!items) {
      items = [];
      let current = null;
      let stopped = false; // 进入结尾说明块后，后续普通行一律忽略

      const pushItem = (item) => { items.push(item); current = item; stopped = false; };

      source.split("\n").forEach((rawLine) => {
        const line = normalizeDigits(rawLine).trim();
        if (!line) return;
        if (/^```/.test(line) || SEPARATOR_RE.test(line)) return;

        // 竖线格式优先（提示词约定的首选格式）
        const pipeItem = parsePipeLine(line.replace(/^#{1,6}\s+/, "").replace(/^[-*+·•]\s+/, ""), rawLine.trim());
        if (pipeItem) { pushItem(pipeItem); return; }

        // 剥 Markdown 标题 / 列表符号，记住形态供启发式判断
        let rest = line;
        let isHeading = false;
        let isBullet = false;
        const md = rest.match(/^#{1,6}\s+(.+)$/);
        if (md) { isHeading = true; rest = md[1].trim(); }
        const bullet = rest.match(/^[-*+·•▪◦]\s+(.+)$/);
        if (bullet) { isBullet = true; rest = bullet[1].trim(); }
        rest = rest.replace(/^\u3010([^\u3011]*)\u3011\s*/, "$1 ").trim();

        if (isHeading && META_HEADING_RE.test(rest)) return; // 「## 章节计划」之类元标题
        if (!current && PREAMBLE_RE.test(rest)) return;      // 开头废话
        if (current && TRAILING_RE.test(rest) && !CHAPTER_PREFIX_RE.test(rest)) {
          stopped = true;
          return;
        }

        // 章纲标签行 / 目标字数行 / 标题标签行：并入当前项
        const outlineLabel = rest.match(OUTLINE_LABEL_RE);
        if (outlineLabel && current && !isHeading) {
          const ex = extractTarget(outlineLabel[2]);
          if (ex.targetWords) current.targetWords = ex.targetWords;
          appendOutline(current, ex.text);
          current.rawLines.push(rawLine.trim());
          return;
        }
        const targetOnly = rest.match(TARGET_LABEL_RE);
        if (targetOnly && current) {
          current.targetWords = toPositiveInt(targetOnly[1]);
          current.rawLines.push(rawLine.trim());
          return;
        }
        if ((outlineLabel || targetOnly) && !current) return; // 无当前项的标签行无处安放，忽略
        const titleLabel = rest.match(TITLE_LABEL_RE);
        if (titleLabel && !current) {
          const suffix = cleanTitle(titleLabel[1]);
          if (suffix) pushItem(newItem({ title: suffix, rawLine: rawLine.trim() }));
          return;
        }
        if (titleLabel && current && current.titleMissing) {
          const suffix = cleanTitle(titleLabel[1]);
          if (suffix) {
            current.title = current.markerText ? current.markerText + " " + suffix : suffix;
            current.titleMissing = false;
          }
          current.rawLines.push(rawLine.trim());
          return;
        }

        // 「第X章 …」章标题行
        const chapter = rest.match(CHAPTER_PREFIX_RE);
        if (chapter) {
          const number = cnToNumber(chapter[1]);
          const markerText = "第" + chapter[1] + "章";
          const ex = extractTarget(rest.slice(chapter[0].length));
          const split = splitTitleOutline(ex.text);
          const suffix = cleanTitle(split.title);
          pushItem(newItem({
            number,
            title: suffix ? markerText + " " + suffix : "",
            outline: split.outline,
            targetWords: ex.targetWords,
            rawLine: rawLine.trim(),
            titleMissing: !suffix,
            markerText,
          }));
          return;
        }

        // 编号列表：「1. 标题：章纲」（编号即章号；但纯数字行不算）
        const numbered = rest.match(/^(\d+)\s*[.、)）]\s*(.+)$/);
        if (numbered && !isHeading) {
          const ex = extractTarget(numbered[2]);
          const split = splitTitleOutline(ex.text);
          pushItem(newItem({
            number: toPositiveInt(numbered[1]),
            title: cleanTitle(split.title),
            outline: split.outline,
            targetWords: ex.targetWords,
            rawLine: rawLine.trim(),
            titleMissing: !split.title,
            markerText: chapterLabel(toPositiveInt(numbered[1]) || 1, "arabic"),
          }));
          return;
        }

        // Markdown 纯标题行：「## 夜探王府」下一行跟章纲
        if (isHeading) {
          const ex = extractTarget(rest);
          const split = splitTitleOutline(ex.text);
          pushItem(newItem({
            title: cleanTitle(split.title),
            outline: split.outline,
            targetWords: ex.targetWords,
            rawLine: rawLine.trim(),
            titleMissing: !split.title,
          }));
          return;
        }

        // 列表纯标题行：「- 夜探王府：主角潜入」；长句列表行更像章纲条目，并入当前项。
        if (isBullet) {
          const ex = extractTarget(rest);
          const split = splitTitleOutline(ex.text);
          const titleLike = split.title && compactLength(split.title) <= 24 &&
            !/[。！？!?；;]/.test(split.title);
          // 无分隔符的列表行在已有当前项时一律作章纲条目，避免把
          // 「第一章 …」下的要点列表误拆成新章；纯标题列表请用 Markdown 标题行。
          if (!current || (titleLike && split.outline)) {
            pushItem(newItem({
              title: cleanTitle(split.title),
              outline: split.outline,
              targetWords: ex.targetWords,
              rawLine: rawLine.trim(),
              titleMissing: !split.title,
            }));
            return;
          }
          if (current && !stopped) {
            appendOutline(current, ex.text);
            current.rawLines.push(rawLine.trim());
          }
          return;
        }

        // 普通行：像「标题：章纲」且（尚无当前项，或当前项已有章纲）时开新项——
        // 连续多行纯标题计划、以及 AI 中途丢掉「第X章」前缀的混排都逐行成章；
        // 当前项章纲还空着时则作它的章纲续行。其余普通行并入当前项章纲，
        // 没有当前项又不像标题行时视为前言废话忽略。
        const plainEx = extractTarget(rest);
        const plainSplit = splitTitleOutline(plainEx.text);
        const plainTitleLike = plainSplit.outline && plainSplit.title &&
          compactLength(plainSplit.title) <= 24 && !/[。！？!?；;]/.test(plainSplit.title);
        if (plainTitleLike && (!current || current.outline)) {
          pushItem(newItem({
            title: cleanTitle(plainSplit.title),
            outline: plainSplit.outline,
            targetWords: plainEx.targetWords,
            rawLine: rawLine.trim(),
            fromPlain: true,
          }));
          return;
        }
        if (current) {
          if (!stopped) {
            const ex = extractTarget(rest);
            if (ex.targetWords && !current.targetWords && ex.text !== rest) {
              current.targetWords = ex.targetWords;
            }
            appendOutline(current, ex.text);
            current.rawLines.push(rawLine.trim());
          }
          return;
        }
        // 无当前项且不像标题行：前言废话，忽略。
      });
    }

    if (!items.length) {
      return { items: [], warnings: ["未解析到任何章节计划项，请检查 AI 返回的格式。"] };
    }

    // 补号：无章号的项按出现顺序接着上一个章号往后编（首个无号项从 startNumber 起）。
    let nextNumber = startNumber;
    items.forEach((item) => {
      if (item.number != null) {
        nextNumber = item.number + 1;
      } else if (numberMissing) {
        item.number = nextNumber;
        nextNumber += 1;
      }
    });

    // 标题兜底 + 缺章纲 / 重复章号 warning
    const seenNumbers = new Set();
    items.forEach((item, index) => {
      if (item.titleMissing || !item.title) {
        item.title = item.markerText ||
          (item.number != null ? chapterLabel(item.number, "arabic") : "第" + (index + 1) + "章");
        warnings.push("第 " + (index + 1) + " 项缺少标题，已用「" + item.title + "」兜底。");
      }
      if (!item.outline) {
        warnings.push("「" + item.title + "」缺少章纲。");
      }
      if (item.number != null) {
        if (seenNumbers.has(item.number)) {
          warnings.push("章号重复：第" + item.number + "章出现多次。");
        }
        seenNumbers.add(item.number);
      }
      if (item.targetWords == null && defaultTargetWords) item.targetWords = defaultTargetWords;
    });

    return {
      items: items.map((item) => ({
        number: item.number,
        title: item.title,
        outline: item.outline,
        targetWords: item.targetWords,
        raw: item.rawLines.join("\n"),
      })),
      warnings,
    };
  }

  /* ================================================================
   * 3. planToChapters：计划项 -> 章节草案数组（批量建章）
   *
   * 草案形态与 app 章节约定对齐：{ title, content: '', outline, summary: '',
   * status: 'draft', targetWords }。默认不生成 id（由 UI 层生成），
   * options.idGen(item, index) 注入时把返回值写入 id；idGen 抛错时忽略该 id。
   * options: { startNumber, renumber = false, titleStyle = 'arabic', idGen, status }
   * - renumber=true：从 startNumber（缺省取首项章号或 1）起逐项重排章号，
   *   改写标题的「第X章」前缀、保留标题后缀，titleStyle 决定阿拉伯/中文数字。
   * - renumber=false：已有章号前缀的标题原样保留；无前缀的标题补上
   *   「第N章 」（N 取 item.number，缺失时从 startNumber 起顺序补）。
   * 非对象条目跳过；字符串条目按纯标题处理。
   * ================================================================ */

  function planToChapters(items, options) {
    const opts = isObject(options) ? options : {};
    const titleStyle = opts.titleStyle === "chinese" ? "chinese" : "arabic";
    const renumber = opts.renumber === true;
    const list = asArray(items).filter((it) => isObject(it) || (typeof it === "string" && it.trim()));
    const firstNumber = list.length && isObject(list[0]) ? toPositiveInt(list[0].number) : null;
    let nextNumber = toPositiveInt(opts.startNumber) || firstNumber || 1;

    return list.map((entry, index) => {
      const item = typeof entry === "string" ? { title: entry } : entry;
      const rawTitle = asText(item.title).trim();
      const suffix = titleSuffix(rawTitle);
      const hasPrefix = CHAPTER_PREFIX_RE.test(rawTitle);
      const ownNumber = toPositiveInt(item.number) || chapterNumberOf(rawTitle);

      let title;
      if (renumber) {
        const n = nextNumber;
        nextNumber += 1;
        title = suffix ? chapterLabel(n, titleStyle) + " " + suffix : chapterLabel(n, titleStyle);
      } else if (hasPrefix && rawTitle) {
        title = rawTitle;
        nextNumber = (ownNumber || nextNumber) + 1;
      } else {
        const n = ownNumber || nextNumber;
        nextNumber = n + 1;
        title = suffix ? chapterLabel(n, titleStyle) + " " + suffix : chapterLabel(n, titleStyle);
      }

      const draft = {
        title,
        content: "",
        outline: asText(item.outline).trim(),
        summary: "",
        status: typeof opts.status === "string" && opts.status.trim() ? opts.status.trim() : "draft",
        targetWords: toPositiveInt(item.targetWords),
      };
      if (typeof opts.idGen === "function") {
        try {
          const id = opts.idGen(item, index);
          if (id != null && id !== "") draft.id = id;
        } catch (e) { /* id 生成失败不阻断批量建章，UI 层可再补 */ }
      }
      return draft;
    });
  }

  /* ================================================================
   * 4. allocateWords：把总目标字数分配到各章
   *
   * 权重 = 章纲长度（去空白字符数）+ 10 平滑项：章纲越长分得越多，
   * 空章纲也不会分到 0；全部章纲等长（含全空）时即均分。
   * 每章取整到 100，用最大余数法分配 100 字为单位的份额，
   * 保证各章之和 = round(totalWords / 100) * 100（totalWords 为 100
   * 整数倍时与总目标严格相等）；总份额够分时每章至少 100 字。
   * totalWords 非法（非数字 / 非有限 / <=0）或 items 为空时原样返回
   * （仍返回复制后的新数组与新对象，不改入参）。
   * ================================================================ */

  function allocateWords(items, totalWords) {
    const list = asArray(items);
    const copies = list.map((it) => (isObject(it) ? Object.assign({}, it) : it));
    const total = typeof totalWords === "boolean" ? null : Number(
      typeof totalWords === "string" ? totalWords.replace(/[,，\s]/g, "") : totalWords
    );
    if (!copies.length || !Number.isFinite(total) || total <= 0) return copies;

    const units = Math.round(total / 100);
    const weights = copies.map((it) =>
      compactLength(isObject(it) ? it.outline : "") + 10);
    const weightSum = weights.reduce((a, b) => a + b, 0);

    // 按权重比例用最大余数法分配单位份额，保证总和严格等于 units。
    const exact = weights.map((w) => (units * w) / weightSum);
    const shares = exact.map((v) => Math.floor(v));
    let leftover = units - shares.reduce((a, b) => a + b, 0);
    const byRemainder = exact
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => (b.frac - a.frac) || (a.i - b.i));
    for (let k = 0; k < byRemainder.length && leftover > 0; k += 1) {
      shares[byRemainder[k].i] += 1;
      leftover -= 1;
    }
    // 保底修正：总份额够分时，分到 0 的章从份额最大的章匀 1 个单位过来。
    if (units >= copies.length) {
      shares.forEach((share, i) => {
        if (share > 0) return;
        let donor = -1;
        shares.forEach((s, j) => { if (s > 1 && (donor === -1 || s > shares[donor])) donor = j; });
        if (donor !== -1) { shares[donor] -= 1; shares[i] = 1; }
      });
    }

    return copies.map((it, i) => {
      const targetWords = shares[i] * 100;
      return isObject(it) ? Object.assign({}, it, { targetWords }) : it;
    });
  }

  /* ================================================================
   * 5. validatePlan：计划质量校验
   *
   * options: { minOutlineLength = 10, minTargetWords = 500,
   *            maxTargetWords = 15000, expectedCount }
   * 检查：空计划、章数与 expectedCount 不符、标题缺失/重复（归一化后比较，
   * 忽略章号前缀与标点空白）、章纲为空/过短、目标字数过低/过高（未设
   * targetWords 不算异常，它是可选项）、章号缺失/重复/不连续。
   * 返回 { ok, issues: [{ type, index?, message }], stats }；
   * index 为 0 起的计划项下标（整表问题无 index），ok = issues 为空。
   * ================================================================ */

  function normalizeTitleKey(title) {
    return titleSuffix(title).toLowerCase()
      .replace(/[\s　·・:：,，.。;；!！?？\-—–_~～|/\\()（）「」『』""''《》<>]/g, "");
  }

  function validatePlan(items, options) {
    const opts = isObject(options) ? options : {};
    const minOutlineLength = toPositiveInt(opts.minOutlineLength) || 10;
    const minTargetWords = toPositiveInt(opts.minTargetWords) || 500;
    const maxTargetWords = Math.max(minTargetWords, toPositiveInt(opts.maxTargetWords) || 15000);
    const expectedCount = toPositiveInt(opts.expectedCount != null ? opts.expectedCount : opts.chapterCount);
    const list = asArray(items).filter((it) => isObject(it) || typeof it === "string")
      .map((it) => (typeof it === "string" ? { title: it } : it));

    const issues = [];
    let withOutline = 0;
    let totalTargetWords = 0;

    if (!list.length) {
      issues.push({ type: "empty-plan", message: "章节计划为空，没有可建的章节。" });
    }
    if (expectedCount && list.length !== expectedCount) {
      issues.push({
        type: "count-mismatch",
        message: "计划章数为 " + list.length + " 章，与期望的 " + expectedCount + " 章不符。",
      });
    }

    const titleSeen = new Map();
    let prevNumber = null;
    list.forEach((item, index) => {
      const title = asText(item.title).trim();
      const outline = asText(item.outline).trim();
      const number = toPositiveInt(item.number) || chapterNumberOf(title);
      const label = title || ("第 " + (index + 1) + " 项");

      if (!title) {
        issues.push({ type: "missing-title", index, message: "第 " + (index + 1) + " 项缺少标题。" });
      } else {
        const key = normalizeTitleKey(title);
        if (key && titleSeen.has(key)) {
          issues.push({
            type: "duplicate-title", index,
            message: "标题重复：「" + title + "」与第 " + (titleSeen.get(key) + 1) + " 项相同。",
          });
        } else if (key) {
          titleSeen.set(key, index);
        }
      }

      if (!outline) {
        issues.push({ type: "empty-outline", index, message: "「" + label + "」章纲为空。" });
      } else {
        withOutline += 1;
        if (compactLength(outline) < minOutlineLength) {
          issues.push({
            type: "short-outline", index,
            message: "「" + label + "」章纲过短（" + compactLength(outline) +
              " 字，少于 " + minOutlineLength + " 字）。",
          });
        }
      }

      const target = toPositiveInt(item.targetWords);
      if (target) {
        totalTargetWords += target;
        if (target < minTargetWords) {
          issues.push({
            type: "target-too-low", index,
            message: "「" + label + "」目标字数过低（" + target + " 字，少于 " + minTargetWords + " 字）。",
          });
        } else if (target > maxTargetWords) {
          issues.push({
            type: "target-too-high", index,
            message: "「" + label + "」目标字数过高（" + target + " 字，多于 " + maxTargetWords + " 字）。",
          });
        }
      }

      if (number == null) {
        issues.push({ type: "missing-number", index, message: "「" + label + "」缺少章号。" });
      } else if (prevNumber != null) {
        if (number === prevNumber) {
          issues.push({
            type: "duplicate-number", index,
            message: "章号重复：第" + number + "章出现多次。",
          });
        } else if (number < prevNumber) {
          issues.push({
            type: "number-out-of-order", index,
            message: "章号顺序异常：第" + number + "章排在第" + prevNumber + "章之后。",
          });
        } else if (number > prevNumber + 1) {
          const missing = [];
          for (let n = prevNumber + 1; n < number; n += 1) missing.push("第" + n + "章");
          issues.push({
            type: "number-gap", index,
            message: "章号不连续：缺少" + missing.join("、") + "。",
          });
        }
      }
      if (number != null) prevNumber = number;
    });

    return {
      ok: issues.length === 0,
      issues,
      stats: { count: list.length, withOutline, totalTargetWords },
    };
  }

  /* ================================================================
   * 6. mergePlanIntoOutline：把计划项追加为大纲文本段落
   *
   * 每章一行「第X章 标题：章纲」（标题已带章号前缀时不重复加，
   * 章纲为空时省略冒号段），与已有大纲文本以空行分隔拼接。
   * items 为空时原样返回已有文本；已有文本为空时只返回计划段落。
   * options.startNumber：计划项无章号时的起始章号（缺省 1，按顺序补）。
   * 生成的文本可被 outline-tools.parseOutlineNote 直接解析回章节条目。
   * ================================================================ */

  function mergePlanIntoOutline(existingOutlineText, items, options) {
    const existing = asText(existingOutlineText);
    const opts = isObject(options) ? options : {};
    const list = asArray(items).filter((it) => isObject(it) || (typeof it === "string" && it.trim()));
    if (!list.length) return existing;

    let nextNumber = toPositiveInt(opts.startNumber) || 1;
    const lines = list.map((entry) => {
      const item = typeof entry === "string" ? { title: entry } : entry;
      const title = asText(item.title).trim();
      const outline = asText(item.outline).trim();
      const number = toPositiveInt(item.number) || chapterNumberOf(title) || nextNumber;
      nextNumber = number + 1;
      const head = CHAPTER_PREFIX_RE.test(title)
        ? title
        : (title ? chapterLabel(number, "arabic") + " " + title : chapterLabel(number, "arabic"));
      return outline ? head + "：" + outline : head;
    });

    const block = lines.join("\n");
    const base = existing.replace(/\s+$/, "");
    return base ? base + "\n\n" + block : block;
  }

  /* ================================================================
   * 7. planDraftChangedDuringGeneration：生成等待期间草稿是否被改
   *
   * AI 生成最长等 3 分钟，等待期间作者可能粘贴外部计划、解析后
   * 手改标题/章纲/目标字数/勾选。生成开始时快照草稿
   * {pasteText, items}，返回时与当前草稿比对：改动过且当前仍有
   * 内容（粘贴文本非空或有预览项）返回 true，调用方必须先让作者
   * 选择，禁止静默覆盖；未改动、或草稿已被清空（已建章/主动
   * 清除）返回 false，按旧行为直接填入新生成。目标字数按数值
   * 等值比较（3000 与 "3000" 不算改动），畸形输入按空草稿处理。
   * ================================================================ */
  function planDraftFingerprint(draft) {
    const d = isObject(draft) ? draft : {};
    const items = asArray(d.items).filter(isObject).map((it) => [
      asText(it.title), asText(it.outline),
      toPositiveInt(it.targetWords) || 0, it.selected === false ? 0 : 1,
    ]);
    return JSON.stringify([asText(d.pasteText), items]);
  }
  function planDraftChangedDuringGeneration(before, current) {
    const cur = isObject(current) ? current : {};
    const hasContent = asText(cur.pasteText).trim() !== ""
      || asArray(cur.items).some(isObject);
    if (!hasContent) return false;
    return planDraftFingerprint(before) !== planDraftFingerprint(current);
  }

  return {
    buildChapterPlanPrompt,
    parseChapterPlan,
    planToChapters,
    allocateWords,
    validatePlan,
    mergePlanIntoOutline,
    planDraftChangedDuringGeneration,
    // 小工具（供调用方复用，口径与 outline-tools 一致）
    cnToNumber,
    numberToChinese,
    chapterNumberOf,
  };
});
