"use strict";
/*
* 墨间 · 章节工具数据层（chapter-tools）
* 浏览器中挂到 window.MojianChapterTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参，不修改入参。
*
* 数据形状（与 app.js / core.js 一致，字段均可缺省）：
* chapter = { id, title, content, status, trashed?, outline?, summary?, updatedAt?, snapshots?}
* novel = { id, title, genre?, intro?, author?, status?, targetWords?, dailyGoal?,
* deadlineDate?, createdAt?, updatedAt?, chapters: [chapter],
* notes: [设定卡 { id, type, title, content, updatedAt?}], lastChapterId?}
* 字数口径与 core.wordCount 一致：去掉全部空白后的字符数；回收站章节不计字数。
*
* API：
* toChineseNumber(n) 1–9999（及 0）-> 中文数字，非法返回 null
* parseChineseNumber(str) 中文数字（含两/廿/全角或阿拉伯数字）-> 整数，非法返回 null
* renumberChapters(chapters, opts?) 编号预览 [{ id, oldTitle, newTitle, changed, number, skipped}]
* applyRenumber(chapters, preview) 按预览返回新章节数组（不修改入参）
* scanMarkers(novel, opts?) 待补标记清单 [{ chapterIndex, chapterId, chapterTitle,
* index, marker, kind, excerpt}]
* duplicateNovelData(novel, idFactory?, opts?) 整书复制：深拷贝 + 全部 id 重生成 + 标题加「副本」
* shelfFilterSort(novels, opts?) 书架筛选排序，返回带 words/chapterCount 的浅拷贝数组
* deadlinePlan(novel, todayKey?, opts?) 截稿日计划（剩余天数 / 每天至少字数 / 状态文案）
* chapterAfterRemoval(beforeIds, afterIds, activeId) 删章后落点：下一章优先、无则上一章
* wordCount(text) / novelWordCount(novel) / isSpecialChapterTitle(title) 辅助
*/
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianChapterTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

  /* ================================================================
  * 通用小工具
  * ================================================================ */

  function isPlainObject(v) {
    return v!= null && typeof v === "object" &&!Array.isArray(v);
  }

  function wordCount(text) {
    return String(text == null? "": text).replace(/\s/g, "").length;
  }

  function liveChapters(novel) {
    const chapters = novel && Array.isArray(novel.chapters)? novel.chapters: [];
    return chapters.filter(c => c &&!c.trashed);
  }

  function novelWordCount(novel) {
    return liveChapters(novel).reduce((sum, c) => sum + wordCount(c.content), 0);
  }

  // 时间戳归一化：number / 数字字符串 / ISO 字符串 / Date -> 毫秒数，非法返回 0
  function toTimeMs(value) {
    if (value instanceof Date) {
      const t = value.getTime();
      return Number.isFinite(t)? t: 0;
    }
    if (typeof value === "number") return Number.isFinite(value)? value: 0;
    if (typeof value === "string" && value.trim()) {
      const s = value.trim();
      if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
      const t = Date.parse(s);
      return Number.isFinite(t)? t: 0;
    }
    return 0;
  }

  /* ================================================================
  * 1. 中文数字互转（1–9999，含十百千、零、两）
  * ================================================================ */

  const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const CN_DIGIT_VALUE = {
    "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
    // 大写数字容错
    "壹": 1, "贰": 2, "叁": 3, "肆": 4, "伍": 5, "陆": 6, "柒": 7, "捌": 8, "玖": 9,
  };
  const CN_UNIT_VALUE = { "十": 10, "拾": 10, "百": 100, "佰": 100, "千": 1000, "仟": 1000};

  function toChineseNumber(n) {
    if (typeof n === "string" && /^-?\d+$/.test(n.trim())) n = Number(n.trim());
    if (typeof n!== "number" ||!Number.isInteger(n) || n < 0 || n > 9999) return null;
    if (n === 0) return "零";

    const units = ["", "十", "百", "千"];
    const digits = String(n).split("").map(Number); // 高位在前
    let out = "";
    let pendingZero = false;
    digits.forEach((d, i) => {
        const pos = digits.length - 1 - i; // 0=个位
        if (d === 0) {
          // 末尾的零不读；中间的零先记下，后面有非零数字时只补一个「零」
          if (pos > 0) pendingZero = true;
          return;
        }
        if (pendingZero) { out += "零"; pendingZero = false;}
        // 十位上的 1 在最高位时省略「一」：10=十、15=十五；但 110=一百一十、1010=一千零一十
        const omitOne = d === 1 && pos === 1 && i === 0;
        if (!omitOne) out += CN_DIGITS[d];
        out += units[pos];
      });
    return out;
  }

  function parseChineseNumber(str) {
    if (typeof str === "number") {
      return Number.isInteger(str) && str >= 0 && str <= 9999? str: null;
    }
    if (typeof str!== "string") return null;
    // 去空白、全角数字转半角
    let s = str.replace(/\s/g, "").replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xFF10));
    if (!s) return null;
    if (/^\d+$/.test(s)) {
      const v = Number(s);
      return v <= 9999? v: null;
    }
    if (s === "零") return 0;
    // 廿/卅/卌 为二十/三十/四十的合字，展开后走同一套校验
    s = s.replace(/廿/g, "二十").replace(/卅/g, "三十").replace(/卌/g, "四十");

    let result = 0;
    let pendingDigit = null; // 已读到、还没配单位的数字
    let lastUnit = 10000; // 单位必须严格递减（千>百>十）
    let zeroPending = false; // 刚读过「零」，后面必须跟非零数字且不能再跟同级/更高级单位
    let zeroCeiling = null; // 「零」跳过的量级：其后单位必须更小（一千零一十可，一百零一十不可）
    let sawAny = false;

    for (const ch of s) {
      if (Object.prototype.hasOwnProperty.call(CN_DIGIT_VALUE, ch)) {
        const d = CN_DIGIT_VALUE[ch];
        if (d === 0) {
          // 「零」只能出现在已读到高位、且当前没有待配数字时，且不能连用、不能收尾
          if (!sawAny || pendingDigit!= null || zeroPending) return null;
          zeroPending = true;
          zeroCeiling = lastUnit / 10;
          continue;
        }
        if (pendingDigit!= null) return null; // 一二 / 二三 这类连写非法
        pendingDigit = d;
        zeroPending = false; // 零后已跟数字；zeroCeiling 留待单位校验
        sawAny = true;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(CN_UNIT_VALUE, ch)) {
        const unit = CN_UNIT_VALUE[ch];
        if (unit >= lastUnit) return null; // 十十 / 一百百 / 十百 非法
        if (zeroCeiling != null && unit >= zeroCeiling) return null; // 一百零一十 / 一千零一百 非法
        if (pendingDigit == null) {
          if (unit!== 10) return null; // 只有「十」可省数字（十、十五）；百/千不行
          pendingDigit = 1;
        }
        result += pendingDigit * unit;
        pendingDigit = null;
        lastUnit = unit;
        zeroPending = false;
        zeroCeiling = null;
        sawAny = true;
        continue;
      }
      return null; // 万 / 其它字符：超出 1–9999 范围或非法
    }
    if (!sawAny || zeroPending) return null; // 二十零 / 一千零 非法收尾
    if (pendingDigit!= null) result += pendingDigit;
    return result >= 1 && result <= 9999? result: null;
  }

  /* ================================================================
  * 2. 章节自动编号
  * ================================================================ */

  // 特殊章：跳过不占号。含任务要求的序章/楔子/番外/尾声/后记，
  // 另加同类的引子/前言/序言/卷首语/终章之后记类标题与「第X卷」卷标题。
  const SPECIAL_PREFIXES = ["序章", "楔子", "番外", "尾声", "后记", "引子", "前言", "序言", "卷首语"];
  const NUMBERED_TITLE_RE = /^第\s*([0-9０-９]+|[零一二两三四五六七八九十百千廿卅]+)\s*[章节回集部篇]\s*[:：、·.\-—]?\s*(.*)$/;
  const VOLUME_TITLE_RE = /^第\s*([0-9０-９]+|[零一二两三四五六七八九十百千廿卅]+)\s*卷/;
  const CHAPTER_EN_RE = /^chapter\s+\d+\s*[:：.\-—]?\s*(.*)$/i;
  const PLAIN_NUMBERED_RE = /^[0-9０-９]+\s*[.、．:：]\s*(.+)$/;

  function isSpecialChapterTitle(title) {
    const t = String(title == null? "": title).trim();
    if (!t) return false;
    if (VOLUME_TITLE_RE.test(t)) return true;
    if (SPECIAL_PREFIXES.some(p => t.startsWith(p))) return true;
    // 「第3章 番外·日常」：副标题以特殊词开头也算特殊章
    const m = t.match(NUMBERED_TITLE_RE);
    if (m && SPECIAL_PREFIXES.some(p => (m[2] || "").trim().startsWith(p))) return true;
    return false;
  }

  // 提取副标题：「第3章 风起」->「风起」；无编号的普通标题整体作副标题；纯编号标题 -> ""
  function chapterSubtitle(title) {
    const t = String(title == null? "": title).trim();
    if (!t) return "";
    let m = t.match(NUMBERED_TITLE_RE);
    if (m) return (m[2] || "").trim();
    m = t.match(CHAPTER_EN_RE);
    if (m) return (m[1] || "").trim();
    m = t.match(PLAIN_NUMBERED_RE);
    if (m) return (m[1] || "").trim();
    return t;
  }

  /*
  * renumberChapters(chapters, { start=1, style='arabic'|'chinese', skipSpecial=true, includeTrashed=false})
  * 返回预览数组（与入参同序同长），不修改入参：
  * [{ id, oldTitle, newTitle, changed, number, skipped}]
  * number 为新章号（跳过的为 null）；skipped 表示特殊章/回收站章未占号。
  * 回收站章节（trashed）默认不占号、不改名；includeTrashed=true 时一并编号。
  */
  function renumberChapters(chapters, options) {
    const opts = isPlainObject(options)? options: {};
    let next = Number.isInteger(opts.start) && opts.start >= 1? opts.start: 1;
    const style = opts.style === "chinese"? "chinese": "arabic";
    const skipSpecial = opts.skipSpecial!== false;
    const includeTrashed = opts.includeTrashed === true;
    const list = Array.isArray(chapters)? chapters: [];

    return list.map(chapter => {
        const oldTitle = chapter && typeof chapter.title === "string"? chapter.title: "";
        const id = chapter && chapter.id!= null? chapter.id: null;
        const trashed =!!(chapter && chapter.trashed);
        if ((trashed &&!includeTrashed) || (skipSpecial && isSpecialChapterTitle(oldTitle))) {
          return { id, oldTitle, newTitle: oldTitle, changed: false, number: null, skipped: true};
        }
        const number = next++;
        const numText = style === "chinese"? (toChineseNumber(number) || String(number)): String(number);
        const subtitle = chapterSubtitle(oldTitle);
        const newTitle = "第" + numText + "章" + (subtitle? " " + subtitle: "");
        return { id, oldTitle, newTitle, changed: newTitle!== oldTitle, number, skipped: false};
      });
  }

  /*
  * applyRenumber(chapters, preview) -> 新数组（每章为浅拷贝，title 按预览更新），不修改入参。
  * 预览与章节优先按同位置 + id 匹配；位置对不上时按 id 查找，找不到的章节原样保留。
  */
  function applyRenumber(chapters, preview) {
    const list = Array.isArray(chapters)? chapters: [];
    const plan = Array.isArray(preview)? preview: [];
    const byId = new Map();
    plan.forEach(entry => {
        if (entry && entry.id!= null &&!byId.has(entry.id)) byId.set(entry.id, entry);
      });
    return list.map((chapter, i) => {
        const copy = isPlainObject(chapter)? Object.assign({}, chapter): chapter;
        if (!isPlainObject(copy)) return copy;
        let entry = null;
        const atIndex = plan[i];
        if (atIndex && (atIndex.id == null || copy.id == null || atIndex.id === copy.id)) entry = atIndex;
        else if (copy.id!= null && byId.has(copy.id)) entry = byId.get(copy.id);
        if (entry && typeof entry.newTitle === "string") copy.title = entry.newTitle;
        return copy;
      });
  }

  /* ================================================================
  * 3. 待补清单扫描
  * ================================================================ */

  /*
  * scanMarkers(novel, options?) -> [{ chapterIndex, chapterId, chapterTitle, index, marker, kind, excerpt}]
  * chapterIndex 为章节在 novel.chapters 中的原始下标（回收站章默认跳过，includeTrashed 可含）；
  * index 为标记在正文中的字符下标；excerpt 为标记前后各约 20 字的上下文（空白折叠）。
  *
  * 识别的标记：
  * 等带待办词的方括号、TODO/FIXME/TBD、待补/待定/待写/待改/待查/待完善/待确认、
  *???/？？？（3 个以上）、XXX（3 个以上 X 且不与字母相连，避免 XXXL 尺码误报）、
  * （此处省略）类括号省略、此处省略、____（3 个以上下划线）、□□（2 个以上）。
  * 误报控制：
  * - 默认只报含待办词（备注/TODO/待…/省略/XXX/??? 等）的；options.bracketMode:
  * 'todo'（默认）只报待办类；'all' 报全部；'none' 不报。
  * 'all' 模式下可用 excludeSystemBrackets（等）与
  * excludeBookTitleBrackets（）排除正常系统提示/书名括号。
  * - 重叠命中只保留最长一条（如只报一条，不重复报 TODO 与待补）。
  * - options.excludePatterns: 字符串/正则数组，命中标记文本或摘录的条目被排除。
  * - options.fields 默认 ['content']，可加 'outline'/'summary' 一并扫描（条目带 field 字段）。
  */
  const TODO_WORDS = ["待补", "待定", "待写", "待改", "待查", "待完善", "待确认", "待补充", "待填"];
  const BRACKET_TODO_RE = /备注|TODO|FIXME|TBD|待[补定写改查填]|省略|此处|\?{3,}|？{3,}|X{3,}|_{3,}/i;
  const SYSTEM_BRACKET_RE = /^(叮|系统|提示|警告|任务|获得|恭喜|成就|技能|属性|面板|公告|通知)/;

  function makeExcerpt(content, index, markerLength, radius) {
    const start = Math.max(0, index - radius);
    const end = Math.min(content.length, index + markerLength + radius);
    let text = content.slice(start, end).replace(/\s+/g, " ").trim();
    if (start > 0) text = "…" + text;
    if (end < content.length) text += "…";
    return text;
  }

  function scanTextMarkers(content, opts) {
    const hits = []; // { index, marker, kind}
    const push = (index, marker, kind) => {
      if (marker) hits.push({ index, marker, kind});
    };
    const collect = (re, kind, filter) => {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(content))!== null) {
        if (m[0] === "") { re.lastIndex++; continue;}
        if (!filter || filter(m)) push(m.index, m[0], kind);
      }
    };

    // 方括号（不跨行、长度受限，避免吞掉整段）
    if (opts.bracketMode!== "none") {
      collect(/【[^【】\n]{0,60}】/g, "bracket", m => {
          const inner = m[0].slice(1, -1).trim();
          if (!inner) return false;
          if (opts.bracketMode === "all") {
            if (opts.excludeSystemBrackets && (SYSTEM_BRACKET_RE.test(inner) || /[！!]$/.test(inner))) return false;
            if (opts.excludeBookTitleBrackets && /^《[^》]+》$/.test(inner)) return false;
            return true;
          }
          return BRACKET_TODO_RE.test(inner);
        });
    }
    // （此处省略）/ (备注：…) 类括号
    collect(/[（(][^（）()\n]{0,40}[）)]/g, "paren", m => /省略|备注|TODO|待[补定写改查填]/i.test(m[0]));
    // TODO / FIXME / TBD，可带冒号后的说明（到句末标点或行尾，限长）
    collect(/\b(?:TODO|FIXME|TBD)\b\s*[:：]?\s*[^\n。；;]{0,30}/gi, "todo", m => {
        // 收尾去掉被顺带吞入的空白
        m[0] = m[0].replace(/\s+$/, "");
        return m[0].length > 0;
      });
    // 待补 / 待定 等中文待办词
    collect(new RegExp(TODO_WORDS.join("|"), "g"), "todo-word");
    // 此处省略（裸写，未被括号包住的由去重处理）
    collect(/此处省略[^\n。；;]{0,10}/g, "omit");
    //??? / ？？？
    collect(/\?{3,}|？{3,}/g, "question");
    // XXX（不与英文字母相连，排除 XXXL 等）
    collect(/X{3,}/gi, "placeholder", m => {
        const before = content[m.index - 1] || "";
        const after = content[m.index + m[0].length] || "";
        return !/[A-Za-z]/.test(before) && !/[A-Za-z]/.test(after);
      });
    // ____ / □□
    collect(/_{3,}|□{2,}/g, "placeholder");

    // 去重：按起点排序、同起点长者优先，丢弃与已保留条目重叠的命中
    hits.sort((a, b) => a.index - b.index || b.marker.length - a.marker.length);
    const kept = [];
    let coveredUntil = -1;
    for (const hit of hits) {
      if (hit.index < coveredUntil) continue;
      // 同位置同文本的完全重复
      if (kept.length && kept[kept.length - 1].index === hit.index &&
        kept[kept.length - 1].marker === hit.marker) continue;
      kept.push(hit);
      coveredUntil = hit.index + hit.marker.length;
    }
    return kept;
  }

  function scanMarkers(novel, options) {
    const opts = isPlainObject(options)? options: {};
    const scanOpts = {
      bracketMode: ["all", "none"].includes(opts.bracketMode)? opts.bracketMode: "todo",
      excludeSystemBrackets: opts.excludeSystemBrackets === true,
      excludeBookTitleBrackets: opts.excludeBookTitleBrackets === true,
    };
    const includeTrashed = opts.includeTrashed === true;
    const fields = Array.isArray(opts.fields) && opts.fields.length
    ? opts.fields.filter(f => ["content", "outline", "summary"].includes(f))
    : ["content"];
    const radius = Number.isInteger(opts.excerptRadius) && opts.excerptRadius >= 0? opts.excerptRadius: 20;
    const excludePatterns = (Array.isArray(opts.excludePatterns)? opts.excludePatterns: [])
    .map(p => (p instanceof RegExp? p: typeof p === "string" && p? new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")): null))
    .filter(Boolean);

    const chapters = novel && Array.isArray(novel.chapters)? novel.chapters: [];
    const results = [];
    chapters.forEach((chapter, chapterIndex) => {
        if (!chapter || (chapter.trashed &&!includeTrashed)) return;
        const chapterTitle = typeof chapter.title === "string"? chapter.title: "";
        fields.forEach(field => {
            const content = typeof chapter[field] === "string"? chapter[field]: "";
            if (!content) return;
            scanTextMarkers(content, scanOpts).forEach(hit => {
                const excerpt = makeExcerpt(content, hit.index, hit.marker.length, radius);
                if (excludePatterns.some(re => re.test(hit.marker) || re.test(excerpt))) return;
                const entry = {
                  chapterIndex,
                  chapterId: chapter.id!= null? chapter.id: null,
                  chapterTitle,
                  index: hit.index,
                  marker: hit.marker,
                  kind: hit.kind,
                  excerpt,
                };
                if (field!== "content") entry.field = field;
                results.push(entry);
              });
          });
      });
    return results;
  }

  /* ================================================================
  * 4. 整书复制（数据层）
  * ================================================================ */

  function deepCopy(value, seen) {
    if (value == null || typeof value!== "object") return value;
    if (value instanceof Date) return new Date(value.getTime());
    seen = seen || new WeakMap();
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
      const arr = [];
      seen.set(value, arr);
      value.forEach(item => arr.push(deepCopy(item, seen)));
      return arr;
    }
    const out = {};
    seen.set(value, out);
    Object.keys(value).forEach(key => { out[key] = deepCopy(value[key], seen);});
    return out;
  }

  /*
  * duplicateNovelData(novel, idFactory?, options?) -> 新 novel（深拷贝），不修改入参；novel 非对象返回 null。
  * idFactory(kind, oldId) -> 新 id；kind 为 'novel'|'chapter'|'note'|'item'。
  * 也可写 duplicateNovelData(novel, { idFactory, now})。
  * options.now: 注入的时间戳（毫秒数 / Date / ISO 字符串 / 返回这些的函数），默认 Date.now()。
  * 行为：
  * - 作品、章节、设定卡（notes，及 cards/settingCards 等数组）乃至任意嵌套对象上的 id 全部重生成；
  * idFactory 返回空/重复值时自动加后缀保证唯一。
  * - 引用字段（lastChapterId / activeChapterId / chapterId / noteId / parentId 等及 *Ids 数组）
  * 若指向旧 id，同步改指向新 id。
  * - 标题加「（副本）」；已是「（副本）」则递增为「（副本2）」等。
  * - createdAt / updatedAt 更新为 now；章节与设定卡的 updatedAt 同步更新（快照时间保留）。
  * - 云同步标识（cloudId / remoteId / syncId / shareId）不带到副本，避免同步串号。
  */
  function duplicateNovelData(novel, idFactory, options) {
    if (!isPlainObject(novel)) return null;
    let factory = typeof idFactory === "function"? idFactory: null;
    let opts = isPlainObject(options)? options: {};
    if (!factory && isPlainObject(idFactory)) {
      opts = idFactory;
      if (typeof opts.idFactory === "function") factory = opts.idFactory;
    }
    let nowRaw = typeof opts.now === "function"? opts.now(): opts.now;
    const now = nowRaw == null? Date.now(): (toTimeMs(nowRaw) || Date.now());

    const copy = deepCopy(novel);
    const usedIds = new Set();
    let counter = 0;
    const makeId = (kind, oldId) => {
      counter++;
      let candidate = factory? factory(kind, oldId): null;
      if (candidate == null || candidate === "") {
        candidate = "copy-" + kind + "-" + now.toString(36) + "-" + counter;
      }
      candidate = String(candidate);
      if (usedIds.has(candidate)) {
        let suffix = 2;
        while (usedIds.has(candidate + "-" + suffix)) suffix++;
        candidate = candidate + "-" + suffix;
      }
      usedIds.add(candidate);
      return candidate;
    };

    // 第一遍：重生成所有 id，并记录旧 -> 新映射（同旧 id 多处出现时引用指向第一个）
    const idMap = new Map();
    const kindOf = (obj, path) => {
      if (obj === copy) return "novel";
      if (path.includes("chapters")) return "chapter";
      if (path.includes("notes") || path.includes("cards") || path.includes("settingCards")) return "note";
      return "item";
    };
    const visited = new WeakSet();
    const regenerate = (node, path) => {
      if (node == null || typeof node!== "object" || visited.has(node)) return;
      visited.add(node);
      if (Array.isArray(node)) {
        node.forEach((item, i) => regenerate(item, path));
        return;
      }
      if (Object.prototype.hasOwnProperty.call(node, "id") &&
        (typeof node.id === "string" || typeof node.id === "number")) {
        const oldId = node.id;
        const newId = makeId(kindOf(node, path), oldId);
        node.id = newId;
        if (!idMap.has(oldId)) idMap.set(oldId, newId);
        if (!idMap.has(String(oldId))) idMap.set(String(oldId), newId);
      }
      Object.keys(node).forEach(key => {
          if (key!== "id") regenerate(node[key], path.concat(key));
        });
    };
    regenerate(copy, []);

    // 第二遍：修复引用字段
    const REFERENCE_KEYS = new Set([
        "lastChapterId", "activeChapterId", "currentChapterId", "chapterId",
        "noteId", "cardId", "parentId", "novelId", "bookId", "targetId", "sourceId",
      ]);
    (function fixAll(node, seen) {
        if (node == null || typeof node!== "object" || seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node)) { node.forEach(item => fixAll(item, seen)); return;}
        Object.keys(node).forEach(key => {
            const value = node[key];
            if (REFERENCE_KEYS.has(key) && (typeof value === "string" || typeof value === "number")) {
              if (idMap.has(value)) node[key] = idMap.get(value);
              else if (idMap.has(String(value))) node[key] = idMap.get(String(value));
            } else if (/Ids$/.test(key) && Array.isArray(value)) {
              node[key] = value.map(v =>
                idMap.has(v)? idMap.get(v): idMap.has(String(v))? idMap.get(String(v)): v);
            } else {
              fixAll(value, seen);
            }
          });
      })(copy, new WeakSet());

    // 标题加「副本」
    const baseTitle = typeof copy.title === "string" && copy.title.trim()? copy.title.trim(): "未命名作品";
    const copySuffix = baseTitle.match(/^(.*?)（副本(\d*)）$/);
    if (copySuffix) {
      const n = copySuffix[2]? Number(copySuffix[2]) + 1: 2;
      copy.title = copySuffix[1] + "（副本" + n + "）";
    } else {
      copy.title = baseTitle + "（副本）";
    }

    // 时间戳与同步标识
    copy.createdAt = now;
    copy.updatedAt = now;
    ["cloudId", "remoteId", "syncId", "shareId"].forEach(key => { delete copy[key];});
    const touch = list => {
      if (Array.isArray(list)) list.forEach(item => {
          if (isPlainObject(item) && "updatedAt" in item) item.updatedAt = now;
        });
    };
    touch(copy.chapters);
    touch(copy.notes);
    touch(copy.cards);
    touch(copy.settingCards);
    // lastChapterId 指向不存在的章节时，落到第一章（未删除优先）
    if (copy.lastChapterId!= null && Array.isArray(copy.chapters)) {
      const exists = copy.chapters.some(c => c && c.id === copy.lastChapterId);
      if (!exists) {
        const first = copy.chapters.find(c => c &&!c.trashed) || copy.chapters[0];
        copy.lastChapterId = first? first.id: null;
      }
    }
    return copy;
  }

  /* ================================================================
  * 5. 书架筛选排序
  * ================================================================ */

  /*
  * shelfFilterSort(novels, { status, sortBy='updated', query, includeTrashed=false})
  * status: 状态字符串（'all'/''/null 表示全部）或状态数组；作品缺 status 按「连载中」。
  * sortBy: 'updated'（最近更新）| 'created'（最近创建）| 'words'（字数多→少）| 'title'（标题拼音/字典序）。
  * query: 关键词，空格分词后需全部命中（书名/类型/简介/作者/状态/章节标题/设定卡标题与内容）。
  * 回收站作品（trashed/deleted）默认排除；字数不含回收站章节。
  * 返回新数组，元素为带 words 与 chapterCount（未删除章节数）的浅拷贝，不修改入参。
  */
  function shelfFilterSort(novels, options) {
    const opts = isPlainObject(options)? options: {};
    const sortBy = ["updated", "created", "words", "title"].includes(opts.sortBy)? opts.sortBy: "updated";
    const includeTrashed = opts.includeTrashed === true;
    const statuses = Array.isArray(opts.status)
    ? opts.status.filter(s => typeof s === "string" && s && s!== "all")
    : (typeof opts.status === "string" && opts.status && opts.status!== "all"? [opts.status]: []);
    const terms = String(opts.query == null? "": opts.query).trim().toLowerCase().split(/\s+/).filter(Boolean);

    const list = Array.isArray(novels)? novels: [];
    const decorated = [];
    list.forEach((novel, index) => {
        if (!isPlainObject(novel)) return;
        if (!includeTrashed && (novel.trashed || novel.deleted)) return;
        const status = typeof novel.status === "string" && novel.status? novel.status: "连载中";
        if (statuses.length &&!statuses.includes(status)) return;
        if (terms.length) {
          const chapters = liveChapters(novel);
          const notes = Array.isArray(novel.notes)? novel.notes: [];
          const haystack = [
            novel.title, novel.genre, novel.intro, novel.author, status,
            ...chapters.map(c => c.title),
            ...notes.flatMap(n => (n? [n.title, n.content]: [])),
          ].join("\n").toLowerCase();
          if (!terms.every(term => haystack.includes(term))) return;
        }
        decorated.push({
            index,
            novel: Object.assign({}, novel, {
                words: novelWordCount(novel),
                chapterCount: liveChapters(novel).length,
              }),
          });
      });

    const byTitle = (a, b) =>
    String(a.novel.title || "").localeCompare(String(b.novel.title || ""), "zh-Hans-CN", { numeric: true});
    const byUpdated = (a, b) => toTimeMs(b.novel.updatedAt) - toTimeMs(a.novel.updatedAt);

    decorated.sort((a, b) => {
        let diff = 0;
        if (sortBy === "created") diff = toTimeMs(b.novel.createdAt) - toTimeMs(a.novel.createdAt);
        else if (sortBy === "words") diff = b.novel.words - a.novel.words;
        else if (sortBy === "title") diff = byTitle(a, b);
        else diff = byUpdated(a, b);
        if (diff!== 0) return diff;
        // 次级排序保证结果稳定：更新时间 -> 标题 -> 原始顺序
        diff = byUpdated(a, b);
        if (diff!== 0) return diff;
        diff = byTitle(a, b);
        if (diff!== 0) return diff;
        return a.index - b.index;
      });
    return decorated.map(d => d.novel);
  }

  /* ================================================================
  * 6. 截稿日计划
  * ================================================================ */

  const DAY_MS = 24 * 60 * 60 * 1000;

  function parseDateKey(key) {
    if (typeof key!== "string") return null;
    const m = key.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const utc = Date.UTC(year, month - 1, day);
    const d = new Date(utc);
    if (d.getUTCFullYear()!== year || d.getUTCMonth()!== month - 1 || d.getUTCDate()!== day) return null;
    return { year, month, day, utc};
  }

  function pad2(n) { return String(n).padStart(2, "0");}

  function dateKeyFromUtc(utc) {
    const d = new Date(utc);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function localTodayKey() {
    const d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  // deadlineDate 可为 'YYYY-MM-DD'、ISO 字符串、时间戳或 Date，归一化为日期键
  function normalizeDeadlineKey(value) {
    if (value == null || value === "") return null;
    if (typeof value === "string") {
      const parsed = parseDateKey(value);
      if (parsed) return dateKeyFromUtc(parsed.utc);
    }
    const ms = toTimeMs(value);
    if (!ms) return null;
    const d = new Date(ms);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  /*
  * deadlinePlan(novel, todayKey?, options?) -> {
  * hasDeadline, deadlineDate, todayKey,
  * daysRemaining, // 截稿日 - 今天（天），可为负；无截稿日为 null
  * writingDays, // 含今天与截稿日在内的可写天数（已逾期为 0）
  * currentWords, targetWords, remainingWords, progressPercent,
  * wordsPerDay, // 每天至少字数（向上取整）；无法计算为 null，已达标为 0
  * dailyCapacity, // 判断吃紧的参照：novel.dailyGoal 或 options.dailyCapacity，默认 3000
  * status, // 'ample'|'tight'|'overdue'|'done'|'none'
  * statusText, // '充足'|'吃紧'|'逾期'|'已达标'|'未设置'
  * message, // 中文说明文案
  * isOverdue, isDone,
  *}
  * 当前字数按未删除章节正文计算；无章节数据时回退 novel.words / totalWords / currentWords。
  */
  function deadlinePlan(novel, todayKey, options) {
    const opts = isPlainObject(options)? options: {};
    const book = isPlainObject(novel)? novel: {};
    const todayParsed = parseDateKey(todayKey) || parseDateKey(localTodayKey());
    const today = dateKeyFromUtc(todayParsed.utc);
    const deadlineDate = normalizeDeadlineKey(book.deadlineDate);
    const deadlineParsed = deadlineDate? parseDateKey(deadlineDate): null;

    const targetWords = Math.max(0, Math.floor(Number(book.targetWords) || 0));
    let currentWords = novelWordCount(book);
    if (!Array.isArray(book.chapters) ||!book.chapters.length) {
      const fallback = Number(book.currentWords!= null? book.currentWords
        : book.totalWords!= null? book.totalWords: book.words);
      if (Number.isFinite(fallback) && fallback > 0) currentWords = Math.floor(fallback);
    }
    const remainingWords = Math.max(0, targetWords - currentWords);
    const progressPercent = targetWords > 0
    ? Math.min(100, Math.round((currentWords / targetWords) * 1000) / 10)
    : 0;
    const dailyCapacity = Math.max(0, Math.floor(
        Number(opts.dailyCapacity) || Number(book.dailyGoal) || 3000));
    const daysRemaining = deadlineParsed
    ? Math.round((deadlineParsed.utc - todayParsed.utc) / DAY_MS)
    : null;
    const writingDays = daysRemaining == null? null: Math.max(0, daysRemaining + 1);
    const isDone = targetWords > 0 && remainingWords === 0;
    const isOverdue = daysRemaining!= null && daysRemaining < 0 &&!isDone;

    let status, statusText, message, wordsPerDay;
    if (isDone) {
      status = "done"; statusText = "已达标"; wordsPerDay = 0;
      message = "已达标：当前 " + currentWords.toLocaleString() + " 字，已达到目标 " +
      targetWords.toLocaleString() + " 字。";
    } else if (!deadlineParsed || targetWords <= 0) {
      status = "none"; statusText = "未设置"; wordsPerDay = null;
      message =!deadlineParsed && targetWords <= 0
      ? "尚未设置截稿日和目标字数，设置后可生成截稿计划。"
      :!deadlineParsed
      ? "尚未设置截稿日，设置后可计算每天至少要写多少字。"
      : "尚未设置目标字数，设置后可计算每天至少要写多少字。";
    } else if (isOverdue) {
      status = "overdue"; statusText = "逾期"; wordsPerDay = remainingWords;
      message = "已逾期 " + Math.abs(daysRemaining) + " 天，还差 " +
      remainingWords.toLocaleString() + " 字，建议尽快补齐或顺延截稿日。";
    } else {
      wordsPerDay = Math.ceil(remainingWords / Math.max(1, writingDays));
      if (wordsPerDay <= dailyCapacity) {
        status = "ample"; statusText = "充足";
        message = "距截稿还有 " + daysRemaining + " 天，还差 " + remainingWords.toLocaleString() +
        " 字，每天至少写 " + wordsPerDay.toLocaleString() + " 字即可，时间充足。";
      } else {
        status = "tight"; statusText = "吃紧";
        message = "距截稿还有 " + daysRemaining + " 天，还差 " + remainingWords.toLocaleString() +
        " 字，每天至少要写 " + wordsPerDay.toLocaleString() + " 字，高于每日目标 " +
        dailyCapacity.toLocaleString() + " 字，时间吃紧。";
      }
    }

    return {
      hasDeadline:!!deadlineParsed,
      deadlineDate: deadlineDate || null,
      todayKey: today,
      daysRemaining,
      writingDays,
      currentWords,
      targetWords,
      remainingWords,
      progressPercent,
      wordsPerDay,
      dailyWords: wordsPerDay,
      dailyCapacity,
      status,
      statusText,
      message,
      isOverdue,
      isDone,
    };
  }

  /* ================================================================
  * 删除当前章后的落点：下一章优先，没有下一章落上一章。
  * 此前单章/批量删除当前章一律跳回全书第一章，写到后面删一章位置全丢。
  * beforeIds/afterIds 为删除前/后的未删章 id 序列（书序）；当前章未被删
  * 原地不动；连续删多章含当前章时落删除组之后第一章存活章；全删光或
  * 无存活章返回 null（调用方走 ensureLiveChapter 补空章）。id 按字符串
  * 等值比较，返回 afterIds 里的原值。
  * ================================================================ */

  function chapterAfterRemoval(beforeIds, afterIds, activeId) {
    const after = Array.isArray(afterIds) ? afterIds : [];
    if (!after.length) return null;
    const surviving = new Map(after.map(id => [String(id), id]));
    if (activeId != null && surviving.has(String(activeId))) {
      return surviving.get(String(activeId));
    }
    const before = Array.isArray(beforeIds) ? beforeIds : [];
    const at = before.findIndex(id => String(id) === String(activeId));
    if (at < 0) return after[0];
    for (let i = at + 1; i < before.length; i++) {
      if (surviving.has(String(before[i]))) return surviving.get(String(before[i]));
    }
    for (let i = at - 1; i >= 0; i--) {
      if (surviving.has(String(before[i]))) return surviving.get(String(before[i]));
    }
    return after[0];
  }

  /* ================================================================
  * 重复 id 去重：首个出现保留原 id，后续重复/缺失重新生成。
  * 此前加载清洗只补缺失 id、不查重复：同步包/旧数据混入重复作品或
  * 章节 id 时，按 id 查找只命中首个（第二章永远打不开），回收站彻底
  * 删除与删书按 id 过滤会把两份一起删掉。引用（lastChapterId/书签/
  * 待办 chapterId）本就指向首个，故首个保留、引用行为不变。
  * 作品 id 与章节 id 全书架唯一（chapterById 跨书查找）；设定卡与
  * 分卷在书内唯一。id 按字符串等值判重（数字 1 与 "1" 在 DOM
  * dataset 里同形）。不改入参：只复制 id 变化的条目与所属作品。
  * ================================================================ */

  function dedupeNovelIds(novels, idFactory) {
    if (!Array.isArray(novels)) return [];
    const makeId = typeof idFactory === "function" ? idFactory : null;
    let counter = 0;
    const freshId = seen => {
      let candidate = makeId ? makeId() : null;
      // 工厂缺失或返回已占用/空 id 时用计数后缀兜底，绝不死循环
      while (candidate == null || candidate === "" || seen.has(String(candidate))) {
        counter += 1;
        candidate = (candidate == null || candidate === "" ? "id" : String(candidate)) + "-" + counter;
      }
      return candidate;
    };
    const claim = (item, seen) => {
      const id = item && typeof item === "object" ? item.id : null;
      if (id != null && id !== "" && !seen.has(String(id))) {
        seen.add(String(id));
        return item;
      }
      const next = freshId(seen);
      seen.add(String(next));
      return { ...item, id: next };
    };
    const novelIds = new Set();
    const chapterIds = new Set();
    return novels.map(novel => {
      if (!novel || typeof novel !== "object" || Array.isArray(novel)) return novel;
      let out = claim(novel, novelIds);
      const dedupeList = (list, seen) => {
        if (!Array.isArray(list)) return list;
        let changed = false;
        const next = list.map(item => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          const claimed = claim(item, seen);
          if (claimed !== item) changed = true;
          return claimed;
        });
        return changed ? next : list;
      };
      const chapters = dedupeList(novel.chapters, chapterIds);
      const notes = dedupeList(novel.notes, new Set());
      const volumes = dedupeList(novel.volumes, new Set());
      if (chapters !== novel.chapters || notes !== novel.notes || volumes !== novel.volumes) {
        out = { ...out };
        if (chapters !== novel.chapters) out.chapters = chapters;
        if (notes !== novel.notes) out.notes = notes;
        if (volumes !== novel.volumes) out.volumes = volumes;
      }
      return out;
    });
  }

  return {
    toChineseNumber,
    parseChineseNumber,
    chapterAfterRemoval,
    dedupeNovelIds,
    isSpecialChapterTitle,
    chapterSubtitle,
    renumberChapters,
    applyRenumber,
    scanMarkers,
    duplicateNovelData,
    shelfFilterSort,
    deadlinePlan,
    wordCount,
    novelWordCount,
    SPECIAL_PREFIXES: SPECIAL_PREFIXES.slice(),
  };
});
