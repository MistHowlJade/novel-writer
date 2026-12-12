"use strict";
/*
 * 墨间 · 叙事体检扩展纯函数模块（storycheck-tools）
 * 浏览器中挂到 window.MojianStorycheckTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools 模块。所有函数只读入参，
 * 不修改入参；非法入参一律容忍（按空数据处理），不抛错。文案为简体中文。
 *
 * 入参约定（与 app.js / core.js 一致）：
 * chapters = [{ id?, title, content, outline?, trashed?, ... }]；也容忍直接传 novel 对象（取其 .chapters）。
 * - 回收站章节（trashed 为真值）一律排除；chapterIndex 始终是入参数组中的原始下标，方便 UI 定位。
 * - 字数口径与 core.wordCount 一致：去掉全部空白后的字符数。
 * - outline 为章纲文本（可空）。
 *
 * API：
 * openingCheck(chapters, options?) 开头钩子检查
 * emotionCurve(chapters, options?) 情绪曲线
 * outlineFulfillment(chapters, options?) 章纲落实检查
 * storycheckReport(chapters, options?) 三项汇总 + hints 一句话提示
 * 附带导出：splitOutlinePoints / extractOutlineKeywords /
 *           OPENING_LABELS / EMOTION_LEXICON / EMOTION_LABELS
 *
 * ---- openingCheck 分类口径 ----
 * 每章取开头 options.openingChars（默认 300）字（去空白计数），在其首段 / 首句上分类，
 * 优先级（先命中先定，避免一章多义时摇摆）：
 * 1. dialogue 对话开头：首段以引号开头，或首段对话字数占比 >= 0.5。
 *    引号口径：「」『』“”‘’ 与英文双引号（嵌套整段算一句，未闭合不计）。
 * 2. question 疑问开头：首句含 ？/?，或含疑问词（为什么/怎么/难道/莫非/究竟/谁/什么/哪里…），
 *    或以 吗/呢 收尾发问。对话里的问句已在第 1 步归 dialogue。
 * 3. memory 回忆开头：首段含回忆词（回忆/想起/当年/曾经/那年/往事/从前…）。
 * 4. action 动作开头：首段动作动词（冲/跃起/挥剑/扑向…，长词优先遮罩计数）>= 3 个，
 *    或 >= 2 个且短句（<=15 字）占比 >= 0.5。
 * 5. scenery 景物氛围：首段景物词 >= 4 个且密度 >= 5 个/百字，且无对话、动作动词 <= 1 个
 *    （纯氛围铺陈、人物未登场动作）。
 * 6. plain 平铺直叙：以上都不命中（含空章）。
 * firstDialogueAt = 全章第一句对话的开引号之前已有多少字（去空白计数，章首即对话为 0，
 * 全章无对话为 null）。openingPreview 为开头前 80 字预览（空白折叠，超长加省略号）。
 * issues：
 * - slow-opening 慢热开头：type 为 scenery/plain 且 firstDialogueAt > options.slowDialogueAt
 *   （默认 500）；或全章无对话且开头为 scenery。plain 且全章无对话不报（可能是纯叙事章，
 *   仅凭无对话不足以判慢热，避免误报）。
 * - same-opening-run 连续同型开头 >= options.sameRun（默认 3）章，每段连续区间只报一条。
 * distribution 为六种类型的章数统计（平铺对象）。
 *
 * ---- emotionCurve 口径 ----
 * 内置六类情绪词典 EMOTION_LEXICON（喜悦/温情/愤怒/悲伤/恐惧/惊讶，每类 20 词，
 * 均为双字以上词组以降低单字误报；类内长词优先遮罩计数，避免「万万没想到」重复计「没想到」）。
 * densities 为每千字命中数。dominant = 密度最高且 >= options.dominantThreshold
 * （默认 3/千字）的情绪，并列时取词典顺序靠前者；不达阈值为 'none'（无明显情绪）。
 * intensity = 主导密度 / options.intensityFullDensity（默认 20/千字）归一到 0-100 取整，
 * dominant 为 'none' 时为 0。
 * issues：
 * - flat-emotion 情绪平淡章：六类总密度 < options.flatThreshold（默认 5/千字）
 *   且字数 >= options.minWords（默认 500，短章样本太小不判）。
 * - same-emotion-run 连续同主导情绪 >= options.sameRun（默认 4）章（'none' 不算情绪，不报单调）。
 * distribution 为各主导情绪（含 none）的章数统计。
 *
 * ---- outlineFulfillment 口径 ----
 * 章纲拆要点：先按换行 / 句读标点（。；;！？!?）/ 逗号顿号拆分，剥掉行首序号与项目符号
 * （1. / 一、/ （1）/ - 等）；过短片段（去空白 < 4 字）并入上一要点（无上一要点则与下一段合并），
 * 提不出关键词的片段丢弃（如「他来了」全是功能词，无法判定落实与否）。
 * 要点提关键词（2-4 字汉字片段，另保留 >=2 字的字母数字串如人名英文/编号）：
 * 无分词词典的启发式切分——以功能词（的了着把被…、之后/然后/于是…）为边界跳过，
 * 常见叙事动词（潜入/发现/逃走…）本身作为关键词并作边界，其余未知汉字串整段保留
 * （<=4 字）或切成 2-3 字块（如「青云宗长老」-> 青云宗/长老）。
 * 章纲元话语词（本章/铺垫/伏笔/剧情…）过滤掉，不参与判定。
 * 这样「沈青潜入藏经阁偷残卷」提得 沈青/潜入/藏经阁/残卷，正文换说法
 * （「沈青摸进藏经阁拿走残卷」）仍能命中大半，不至于因动词同义替换整点落空。
 * 要点落实 = 关键词在正文中出现的比例 >= options.threshold（默认 0.5）；
 * 章落实度 fulfillmentRate = 落实要点 / 总要点（无章纲、要点为空、或正文过短未判定时为 null）。
 * summary：
 * - outlineCoverage = 有章纲的未删章 / 全部未删章（无章纲章计入分母；无章节时为 0）。
 * - avgFulfillment = 已判定章（有章纲、正文达标、要点非空）落实度均值，无已判定章时为 null。
 * - unwrittenChapters = 有章纲但正文 < options.minContentWords（默认 100）字的章清单，
 *   这类章不参与落实统计、不报低落实（还没写，不误报）。
 * - lowFulfillmentChapters = 落实度 < 0.5 且正文达标的章清单。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianStorycheckTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================================================================
   * 通用小工具
   * ================================================================ */

  function asText(v) { return v == null ? "" : String(v); }
  function isPlainObject(v) { return v != null && typeof v === "object" && !Array.isArray(v); }
  // 与 core.js 一致的字数口径：去全部空白后计字符。
  function wordCount(text) { return asText(text).replace(/\s/g, "").length; }
  function clampNum(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function clampInt(v, fallback, min, max) { return Math.floor(clampNum(v, fallback, min, max)); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function round4(n) { return Math.round(n * 10000) / 10000; }

  // 入参容忍：数组直接用；novel 对象取 .chapters；其余按空处理。
  function chapterList(input) {
    if (Array.isArray(input)) return input;
    if (input && Array.isArray(input.chapters)) return input.chapters;
    return [];
  }

  // 有效章节（排除回收站与非对象），保留原始下标。
  function activeChapters(input) {
    const out = [];
    chapterList(input).forEach((ch, i) => {
      if (!ch || typeof ch !== "object" || ch.trashed) return;
      out.push({
        chapter: ch,
        chapterIndex: i,
        title: asText(ch.title).trim() || ("第" + (i + 1) + "章"),
        content: asText(ch.content),
        outline: asText(ch.outline)
      });
    });
    return out;
  }

  // 长词优先遮罩计数：返回总命中数。避免「杀意」同时计「杀」之类的重复计数。
  function countWordsMasked(text, words) {
    if (!text || !words.length) return 0;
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

  // 连续同值区间检出：values 为每章的分类值，minRun 为最短连续章数；
  // skip(value) 为真时该章不参与（如情绪 'none'）。返回 [{from, to, value}]（序列下标）。
  function sameRuns(values, minRun, skip) {
    const runs = [];
    let start = -1;
    for (let i = 0; i <= values.length; i++) {
      const hit = i < values.length && !skip(values[i]) &&
        (start < 0 || values[i] === values[start]);
      if (hit && start < 0) start = i;
      if (!hit && start >= 0) {
        if (i - start >= minRun) runs.push({ from: start, to: i - 1, value: values[start] });
        // 当前章若是新值的起点（与上一段不同值），从它重新起段。
        start = (i < values.length && !skip(values[i])) ? i : -1;
      }
    }
    return runs;
  }

  /* ================================================================
   * 1. 开头钩子检查 openingCheck
   * ================================================================ */

  const OPENING_LABELS = {
    dialogue: "对话开头",
    question: "疑问开头",
    action: "动作开头",
    memory: "回忆开头",
    scenery: "景物氛围",
    plain: "平铺直叙"
  };
  const OPENING_TYPES = Object.keys(OPENING_LABELS);

  const MEMORY_WORDS = [
    "回忆", "想起", "记起", "当年", "曾经", "那年", "往事", "从前", "昔日",
    "小时候", "儿时", "多年以前", "很多年前", "回想", "忆起", "旧事", "那时"
  ];
  const QUESTION_WORDS = [
    "为什么", "怎么会", "怎么", "难道", "莫非", "究竟", "到底", "是否",
    "谁", "什么", "哪里", "哪儿", "何时", "为何", "凭什么", "怎能", "岂能"
  ];
  const ACTION_WORDS = [
    "冲向", "扑向", "跃起", "跳起", "挥剑", "挥刀", "拔剑", "出拳", "踢开",
    "撞开", "推开", "抓住", "握紧", "闪身", "躲开", "追上", "逃跑", "翻身",
    "奔跑", "狂奔", "疾驰", "劈下", "刺向", "砍向", "打向", "扑倒", "掀翻",
    "砸下", "踹开", "跃下", "跳下", "冲出", "冲进", "杀出", "一跃", "猛扑",
    "冲", "跑", "跃", "扑", "砍", "刺", "劈", "踢", "踹", "砸", "撞"
  ];
  const SCENERY_WORDS = [
    "夜色", "月光", "阳光", "夕阳", "朝阳", "晨光", "晚霞", "星光", "雾气",
    "微风", "寒风", "清风", "细雨", "大雪", "落叶", "松林", "竹林", "山谷",
    "群山", "远山", "湖面", "溪水", "江水", "河畔", "原野", "田野", "石径",
    "小路", "寒气", "寂静", "宁静", "暮色", "天边", "云层", "乌云", "白云",
    "蓝天", "大地", "荒野", "森林", "草原", "沙漠", "海面", "浪花", "雪花",
    "雨声", "风声", "鸟鸣", "蝉鸣", "蛙鸣", "花香", "桃花", "梅花", "柳树",
    "槐树", "屋檐", "炊烟", "灯火", "月色", "星空", "银河", "瀑布", "悬崖"
  ];

  const OPEN_TO_CLOSE = { "「": "」", "『": "』", "“": "”", "‘": "’", "\"": "\"" };

  // 对话字数：引号栈扫描（嵌套整段算一句，未闭合丢弃），只数引号内去空白字符。
  function dialogueWords(content) {
    let total = 0;
    const stack = [];
    let start = -1;
    for (let i = 0; i < content.length; i++) {
      const ch = content[i];
      if (!stack.length) {
        if (OPEN_TO_CLOSE[ch]) { start = i; stack.push(OPEN_TO_CLOSE[ch]); }
        continue;
      }
      if (ch === stack[stack.length - 1]) {
        stack.pop();
        if (!stack.length) { total += wordCount(content.slice(start + 1, i)); start = -1; }
      } else if (OPEN_TO_CLOSE[ch]) {
        stack.push(OPEN_TO_CLOSE[ch]);
      }
    }
    return total;
  }

  // 第一句对话位置：第一个开引号之前已有字数（去空白）；无开引号为 null。
  // 注：只认开引号出现，不要求闭合——对话开始的位置就是钩子出现的位置。
  function firstDialogueAt(content) {
    for (let i = 0; i < content.length; i++) {
      if (OPEN_TO_CLOSE[content[i]]) return wordCount(content.slice(0, i));
    }
    return null;
  }

  // 取开头约 n 字（去空白计数），保留原文换行供分段。
  function takeOpening(content, n) {
    let count = 0;
    for (let i = 0; i < content.length; i++) {
      if (!/\s/.test(content[i])) count++;
      if (count >= n) return content.slice(0, i + 1);
    }
    return content;
  }

  function firstParagraph(text) {
    for (const part of asText(text).split(/\n+/)) {
      if (part.trim()) return part.trim();
    }
    return "";
  }

  // 首句（含句末标点）；无句读时取首段前 60 字，避免长段里后文的疑问词误判。
  function firstSentence(text) {
    const para = firstParagraph(text);
    const m = para.match(/^[^。！？!?…\n]*[。！？!?…]/);
    return m ? m[0] : para.slice(0, 60);
  }

  function classifyOpening(opening) {
    const para = firstParagraph(opening);
    if (!wordCount(para)) return "plain";
    const paraWords = wordCount(para);
    const dlgWords = dialogueWords(para);
    // 1. 对话：首段以引号开头，或对话占首段一半以上。
    if (OPEN_TO_CLOSE[para[0]] || (dlgWords > 0 && dlgWords / paraWords >= 0.5)) {
      return "dialogue";
    }
    // 2. 疑问：首句含问号 / 疑问词 / 以吗呢发问。
    const sentence = firstSentence(opening);
    if (/[？?]/.test(sentence) ||
        QUESTION_WORDS.some(w => sentence.indexOf(w) >= 0) ||
        /[吗呢][。！？!?\s]*$/.test(sentence)) {
      return "question";
    }
    // 3. 回忆：首段含回忆词。
    if (MEMORY_WORDS.some(w => para.indexOf(w) >= 0)) return "memory";
    // 4. 动作：动作动词密度高，或动词不少且短句多。
    const actionCount = countWordsMasked(para, ACTION_WORDS);
    const sentences = para.split(/[。！？!?；;…]+/)
      .map(s => wordCount(s)).filter(n => n > 0);
    const shortRatio = sentences.length
      ? sentences.filter(n => n <= 15).length / sentences.length : 0;
    if (actionCount >= 3 || (actionCount >= 2 && shortRatio >= 0.5)) return "action";
    // 5. 景物：景物词密、无对话、几乎无人物动作。
    const sceneryCount = countWordsMasked(para, SCENERY_WORDS);
    if (sceneryCount >= 4 && sceneryCount / paraWords * 100 >= 5 &&
        dlgWords === 0 && actionCount <= 1) {
      return "scenery";
    }
    return "plain";
  }

  function openingCheck(chapters, options) {
    const opts = isPlainObject(options) ? options : {};
    const openingChars = clampInt(opts.openingChars, 300, 20, 100000);
    const slowDialogueAt = clampInt(opts.slowDialogueAt, 500, 0, 10000000);
    const sameRun = clampInt(opts.sameRun, 3, 2, 1000);

    const rows = activeChapters(chapters).map(ch => {
      const opening = takeOpening(ch.content, openingChars);
      const type = classifyOpening(opening);
      const previewRaw = ch.content.replace(/\s+/g, " ").trim();
      return {
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.title,
        words: wordCount(ch.content),
        type,
        typeLabel: OPENING_LABELS[type],
        firstDialogueAt: firstDialogueAt(ch.content),
        openingPreview: previewRaw.length > 80
          ? previewRaw.slice(0, 80) + "…" : previewRaw
      };
    });

    const distribution = {};
    for (const t of OPENING_TYPES) distribution[t] = 0;
    for (const row of rows) distribution[row.type]++;

    const issues = [];
    for (const row of rows) {
      const slowByLateDialogue = (row.type === "scenery" || row.type === "plain") &&
        row.firstDialogueAt != null && row.firstDialogueAt > slowDialogueAt;
      const slowByNoDialogue = row.type === "scenery" && row.firstDialogueAt == null;
      if (!slowByLateDialogue && !slowByNoDialogue) continue;
      issues.push({
        type: "slow-opening",
        severity: "medium",
        chapterIndex: row.chapterIndex,
        chapterTitle: row.chapterTitle,
        openingType: row.type,
        firstDialogueAt: row.firstDialogueAt,
        message: slowByNoDialogue
          ? "「" + row.chapterTitle + "」以景物氛围开头且全章没有对话，钩子偏弱、容易慢热。" +
            "可把人物登场或一句对话提前到开头，景物描写压缩到点缀即可。"
          : "「" + row.chapterTitle + "」是" + row.typeLabel + "，第一句对话出现在 " +
            row.firstDialogueAt + " 字处（超过 " + slowDialogueAt + " 字），开头偏慢热。" +
            "可把对话 / 冲突提前，背景与氛围拆散到后文边走边补。"
      });
    }
    for (const run of sameRuns(rows.map(r => r.type), sameRun, () => false)) {
      issues.push({
        type: "same-opening-run",
        severity: "low",
        chapterIndex: rows[run.from].chapterIndex,
        chapterTitle: rows[run.from].chapterTitle,
        fromIndex: rows[run.from].chapterIndex,
        toIndex: rows[run.to].chapterIndex,
        length: run.to - run.from + 1,
        openingType: run.value,
        message: "连续 " + (run.to - run.from + 1) + " 章都是" + OPENING_LABELS[run.value] +
          "（第 " + (rows[run.from].chapterIndex + 1) + "–" + (rows[run.to].chapterIndex + 1) +
          " 章），开章方式容易显得套路化。可换一种入场方式，如对话、疑问或动作开场轮换。"
      });
    }

    return {
      chapters: rows,
      distribution,
      issues,
      summary: {
        chapterCount: rows.length,
        slowOpeningCount: issues.filter(i => i.type === "slow-opening").length,
        sameRunCount: issues.filter(i => i.type === "same-opening-run").length,
        distribution
      }
    };
  }

  /* ================================================================
   * 2. 情绪曲线 emotionCurve
   * ================================================================ */

  const EMOTION_LABELS = {
    joy: "喜悦",
    warmth: "温情",
    anger: "愤怒",
    sorrow: "悲伤",
    fear: "恐惧",
    surprise: "惊讶",
    none: "无明显情绪"
  };
  const EMOTION_LEXICON = Object.freeze({
    joy: Object.freeze([
      "开心", "高兴", "喜悦", "欢喜", "快乐", "笑容", "大笑", "欢笑", "兴奋",
      "雀跃", "欣喜", "愉快", "畅快", "眉开眼笑", "喜出望外", "心花怒放",
      "乐呵呵", "笑出声", "满心欢喜", "欢天喜地"
    ]),
    warmth: Object.freeze([
      "温暖", "温柔", "心疼", "怜惜", "拥抱", "牵手", "依偎", "关怀", "体贴",
      "柔情", "亲昵", "安心", "踏实", "呵护", "宠溺", "柔声", "轻抚", "暖意",
      "温馨", "心头一暖"
    ]),
    anger: Object.freeze([
      "愤怒", "怒火", "恼怒", "暴怒", "怒吼", "咬牙切齿", "怒目", "气得",
      "恼火", "发怒", "怒气", "愤恨", "暴跳如雷", "火冒三丈", "怒不可遏",
      "瞪眼", "拍桌", "怒斥", "怒喝", "怒视"
    ]),
    sorrow: Object.freeze([
      "悲伤", "难过", "眼泪", "哭泣", "哽咽", "心痛", "悲痛", "哀伤", "落泪",
      "抽泣", "心酸", "黯然", "泪水", "痛哭", "悲凉", "凄凉", "心碎",
      "泣不成声", "泪流满面", "悲恸"
    ]),
    fear: Object.freeze([
      "恐惧", "害怕", "颤抖", "惊恐", "畏惧", "胆寒", "毛骨悚然", "不寒而栗",
      "心惊胆战", "瑟瑟发抖", "脸色惨白", "冷汗", "慌张", "惊慌", "畏缩",
      "发抖", "战栗", "惶恐", "心慌", "吓得"
    ]),
    surprise: Object.freeze([
      "惊讶", "震惊", "吃惊", "愕然", "目瞪口呆", "难以置信", "出乎意料",
      "惊呆", "愣住", "瞪大眼睛", "倒吸一口凉气", "万万没想到", "没想到",
      "惊呼", "诧异", "错愕", "大吃一惊", "瞠目结舌", "惊愕", "呆住"
    ])
  });
  const EMOTION_KEYS = Object.keys(EMOTION_LEXICON);

  function emotionCurve(chapters, options) {
    const opts = isPlainObject(options) ? options : {};
    const dominantThreshold = clampNum(opts.dominantThreshold, 3, 0, 100000);
    const flatThreshold = clampNum(opts.flatThreshold, 5, 0, 100000);
    const minWords = clampInt(opts.minWords, 500, 0, 10000000);
    const sameRun = clampInt(opts.sameRun, 4, 2, 1000);
    const intensityFull = clampNum(opts.intensityFullDensity, 20, 0.01, 100000);

    const rows = activeChapters(chapters).map(ch => {
      const words = wordCount(ch.content);
      const counts = {};
      const densities = {};
      let totalCount = 0;
      let bestKey = "none";
      let bestDensity = 0;
      for (const key of EMOTION_KEYS) {
        const count = countWordsMasked(ch.content, EMOTION_LEXICON[key]);
        counts[key] = count;
        totalCount += count;
        const density = words > 0 ? count / words * 1000 : 0;
        densities[key] = round2(density);
        if (density > bestDensity) { bestDensity = density; bestKey = key; }
      }
      const dominant = bestDensity >= dominantThreshold && bestDensity > 0 ? bestKey : "none";
      return {
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.title,
        words,
        dominant,
        dominantLabel: EMOTION_LABELS[dominant],
        intensity: dominant === "none"
          ? 0 : Math.round(Math.min(1, bestDensity / intensityFull) * 100),
        counts,
        densities,
        totalDensity: round2(words > 0 ? totalCount / words * 1000 : 0)
      };
    });

    const distribution = {};
    for (const key of EMOTION_KEYS.concat(["none"])) distribution[key] = 0;
    for (const row of rows) distribution[row.dominant]++;

    const issues = [];
    for (const row of rows) {
      if (row.words >= minWords && row.totalDensity < flatThreshold) {
        issues.push({
          type: "flat-emotion",
          severity: "medium",
          chapterIndex: row.chapterIndex,
          chapterTitle: row.chapterTitle,
          words: row.words,
          totalDensity: row.totalDensity,
          message: "「" + row.chapterTitle + "」" + row.words + " 字，六类情绪词总密度只有 " +
            row.totalDensity + "/千字（低于 " + flatThreshold + "/千字），读起来偏平淡。" +
            "可给关键场景加一处情绪落点：人物的喜怒、恐惧或温情反应，让读者有代入感。"
        });
      }
    }
    for (const run of sameRuns(rows.map(r => r.dominant), sameRun, v => v === "none")) {
      issues.push({
        type: "same-emotion-run",
        severity: "low",
        chapterIndex: rows[run.from].chapterIndex,
        chapterTitle: rows[run.from].chapterTitle,
        fromIndex: rows[run.from].chapterIndex,
        toIndex: rows[run.to].chapterIndex,
        length: run.to - run.from + 1,
        dominant: run.value,
        message: "连续 " + (run.to - run.from + 1) + " 章主导情绪都是" + EMOTION_LABELS[run.value] +
          "（第 " + (rows[run.from].chapterIndex + 1) + "–" + (rows[run.to].chapterIndex + 1) +
          " 章），情绪单调容易让读者麻木。可在中间穿插一章反差情绪，如大战后加温情喘息、" +
          "喜悦之后埋一记惊讶转折。"
      });
    }

    return {
      chapters: rows,
      distribution,
      issues,
      summary: {
        chapterCount: rows.length,
        flatCount: issues.filter(i => i.type === "flat-emotion").length,
        sameRunCount: issues.filter(i => i.type === "same-emotion-run").length,
        distribution
      }
    };
  }

  /* ================================================================
   * 3. 章纲落实检查 outlineFulfillment
   * ================================================================ */

  // 功能词 / 连接词：切分边界，本身不作关键词（长词在前匹配）。
  const OUTLINE_STOP_WORDS = [
    "与此同时", "另一方面", "紧接着", "接下来", "随后", "然后", "于是", "之后",
    "之前", "以前", "以后", "最终", "最后", "终于", "突然", "忽然", "这时",
    "此时", "当时", "同时", "并且", "而且", "但是", "然而", "因为", "所以",
    "如果", "虽然", "尽管", "为了", "通过", "关于", "对于", "已经", "正在",
    "还是", "或者", "以及", "还有", "一个", "一种", "一些", "这个", "那个",
    "这些", "那些", "自己", "他们", "她们", "它们", "我们", "你们", "什么",
    "怎么", "如何", "为何", "为什么", "之间", "之上", "之下", "之中",
    "里面", "外面", "上面", "下面", "前面", "后面", "旁边", "一起", "一同",
    "分别", "各自", "互相", "彼此", "非常", "十分", "特别", "比较", "更加",
    "越来越", "开始", "继续", "准备", "打算", "决定", "试图", "想要", "需要",
    "可以", "能够", "应该", "必须", "可能", "也许", "大概", "似乎", "好像"
  ];
  // 章纲元话语：写纲时的说明词，不参与落实判定。
  const OUTLINE_META_WORDS = [
    "本章", "这一章", "章节", "剧情", "情节", "内容", "故事", "描写", "交代",
    "铺垫", "伏笔", "重点", "主要", "讲述", "叙述", "展开", "推进", "发展",
    "高潮", "转折", "冲突", "结尾", "开头", "主线", "支线", "大纲", "章纲"
  ];
  // 常见叙事动词：本身作关键词，同时是切分边界（让两侧的名词串干净分离）。
  const OUTLINE_VERB_WORDS = [
    "潜入", "进入", "离开", "回到", "来到", "前往", "赶往", "逃离", "逃走",
    "逃出", "追赶", "追杀", "追上", "发现", "遇到", "碰见", "相遇", "告诉",
    "询问", "回答", "看见", "听见", "获得", "得到", "夺取", "偷取", "偷走",
    "拿走", "带走", "交出", "救下", "救出", "帮助", "保护", "阻止", "攻击",
    "打败", "击败", "杀死", "受伤", "昏迷", "醒来", "突破", "修炼", "炼制",
    "购买", "出售", "参加", "加入", "退出", "成为", "变成", "揭露", "揭开",
    "得知", "知道", "想起", "回忆", "寻找", "找到", "打开", "关闭", "推开",
    "接应", "汇合", "告别", "重逢", "背叛", "投靠", "结盟", "决裂",
    "挑战", "比试", "切磋", "偷袭", "埋伏", "包围", "突围", "撤退", "进攻",
    "防守", "守护", "争夺", "抢夺", "献上", "送给", "交给", "传授", "学习",
    "领悟", "参悟", "觉醒", "进化", "升级", "晋升", "陨落", "消失", "出现",
    "登场", "出场", "现身", "隐藏", "伪装", "易容", "乔装", "混入", "闯入",
    "攻入", "杀入", "冲入", "逃入", "躲入", "藏入", "带回", "送回", "取回"
  ];
  // 单字功能词 / 轻动词：作边界跳过（不作关键词，关键词须 2-4 字）。
  const OUTLINE_STOP_CHARS = "的了着过在到把被让给和与及或而就都也还又再将向从对为是没不无有这那他她它我你谁什吗呢吧啊呀么之其此该每各某另先后再刚正才便却只仅共约被使令叫请愿肯敢会能要想去来回见说问答打杀救找买卖送带逃追偷拿走跑站坐躺看听笑哭喊叫";
  const STOP_WORD_SET = new Set(OUTLINE_STOP_WORDS.concat(OUTLINE_META_WORDS));
  const VERB_WORD_SET = new Set(OUTLINE_VERB_WORDS);
  const STOP_CHAR_SET = new Set(OUTLINE_STOP_CHARS.split(""));

  // 未知汉字串分块：<=4 字整段；更长切成 2-3 字块（5->3+2，6->3+3，7->3+2+2…）。
  function chunkHanRun(run, out) {
    if (run.length < 2) return;
    if (run.length <= 4) { out.push(run); return; }
    let i = 0;
    while (i < run.length) {
      const rest = run.length - i;
      if (rest <= 4) { out.push(run.slice(i)); break; }
      // 先切 3 字：余 5 字成 3+2，余 6 字成 3+3，余 7 字成 3+2+2。
      out.push(run.slice(i, i + 3));
      i += 3;
    }
  }

  // 从一个要点文本提取关键词（去重保序，上限 12 个）。
  function extractOutlineKeywords(pointText) {
    const text = asText(pointText);
    const keywords = [];
    const push = w => {
      if (w && w.length >= 2 && keywords.indexOf(w) < 0 && keywords.length < 12) {
        keywords.push(w);
      }
    };
    // 字母数字串（英文名 / 编号等）单独保留。
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_-]*|[0-9]+[A-Za-z]+/g)) {
      if (m[0].length >= 2) push(m[0]);
    }
    // 汉字串逐段扫描：功能词跳过、动词作关键词、未知串分块。
    for (const runMatch of text.matchAll(/[\u4e00-\u9fff]+/g)) {
      const run = runMatch[0];
      let unknown = "";
      const flush = () => {
        if (unknown) {
          const chunks = [];
          chunkHanRun(unknown, chunks);
          chunks.forEach(push);
          unknown = "";
        }
      };
      let i = 0;
      while (i < run.length) {
        // 最长优先匹配功能词 / 元话语（跳过）与动词（作关键词）。
        let matched = null;
        let matchedKind = null;
        for (let len = Math.min(4, run.length - i); len >= 2; len--) {
          const cand = run.slice(i, i + len);
          if (STOP_WORD_SET.has(cand)) { matched = cand; matchedKind = "stop"; break; }
          if (VERB_WORD_SET.has(cand)) { matched = cand; matchedKind = "verb"; break; }
        }
        if (matched) {
          flush();
          if (matchedKind === "verb") push(matched);
          i += matched.length;
          continue;
        }
        if (STOP_CHAR_SET.has(run[i])) { flush(); i++; continue; }
        unknown += run[i];
        i++;
      }
      flush();
    }
    return keywords;
  }

  // 剥行首序号 / 项目符号：1. / 一、/ （1）/ 第1点：/ - / * / • 等。
  const POINT_PREFIX_RE = /^\s*(?:[-*•·▪◦]\s*)?(?:[（(]\s*[0-9０-９一二三四五六七八九十]+\s*[）)]\s*|第\s*[0-9０-９一二三四五六七八九十]+\s*[点章节部分]\s*[:：、.．]?\s*|[0-9０-９]+\s*[、.．:：)）]\s*|[一二三四五六七八九十]+\s*[、.．:：]\s*)?/;

  // 章纲拆要点：按换行 / 句读 / 逗号顿号拆，过短片段并入相邻要点，
  // 提不出关键词的片段丢弃。返回要点文本数组。
  function splitOutlinePoints(outline) {
    const raw = asText(outline);
    if (!raw.trim()) return [];
    const pieces = [];
    for (const line of raw.split(/\r?\n+/)) {
      const cleaned = line.replace(POINT_PREFIX_RE, "");
      for (const piece of cleaned.split(/[。；;！？!?，,、…]+/)) {
        const p = piece.replace(POINT_PREFIX_RE, "").trim();
        if (p) pieces.push(p);
      }
    }
    // 过短片段（<4 字）并入上一要点；首个过短则先暂存与下一段合并。
    const merged = [];
    let pendingShort = "";
    for (const piece of pieces) {
      const text = pendingShort ? pendingShort + piece : piece;
      pendingShort = "";
      if (wordCount(text) < 4) {
        if (merged.length) merged[merged.length - 1] += text;
        else pendingShort = text;
      } else {
        merged.push(text);
      }
    }
    if (pendingShort) {
      if (merged.length) merged[merged.length - 1] += pendingShort;
      else merged.push(pendingShort);
    }
    // 提不出关键词的片段无法判定，丢弃（不拖累落实度）。
    return merged.filter(p => extractOutlineKeywords(p).length > 0);
  }

  function outlineFulfillment(chapters, options) {
    const opts = isPlainObject(options) ? options : {};
    const threshold = clampNum(opts.threshold, 0.5, 0, 1);
    const minContentWords = clampInt(opts.minContentWords, 100, 0, 10000000);

    const active = activeChapters(chapters);
    const rows = active.map(ch => {
      const words = wordCount(ch.content);
      const hasOutline = ch.outline.trim().length > 0;
      const pointTexts = hasOutline ? splitOutlinePoints(ch.outline) : [];
      const points = pointTexts.map(text => {
        const keywords = extractOutlineKeywords(text);
        const matchedKeywords = keywords.filter(k => ch.content.indexOf(k) >= 0);
        const missingKeywords = keywords.filter(k => ch.content.indexOf(k) < 0);
        return {
          text,
          keywords,
          matchedKeywords,
          missingKeywords,
          hitRate: keywords.length ? round4(matchedKeywords.length / keywords.length) : 0,
          fulfilled: keywords.length > 0 &&
            matchedKeywords.length / keywords.length >= threshold
        };
      });
      const unwritten = hasOutline && words < minContentWords;
      const judged = hasOutline && !unwritten && points.length > 0;
      return {
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.title,
        words,
        hasOutline,
        unwritten,
        points,
        fulfillmentRate: judged
          ? round4(points.filter(p => p.fulfilled).length / points.length)
          : null
      };
    });

    const outlineRows = rows.filter(r => r.hasOutline);
    const judgedRows = rows.filter(r => r.fulfillmentRate != null);
    const unwrittenChapters = rows
      .filter(r => r.unwritten)
      .map(r => ({ chapterIndex: r.chapterIndex, chapterTitle: r.chapterTitle, words: r.words }));
    const lowFulfillmentChapters = judgedRows
      .filter(r => r.fulfillmentRate < 0.5)
      .map(r => ({
        chapterIndex: r.chapterIndex,
        chapterTitle: r.chapterTitle,
        fulfillmentRate: r.fulfillmentRate
      }));

    return {
      chapters: rows,
      summary: {
        totalChapters: rows.length,
        outlineChapters: outlineRows.length,
        judgedChapters: judgedRows.length,
        outlineCoverage: rows.length ? round4(outlineRows.length / rows.length) : 0,
        avgFulfillment: judgedRows.length
          ? round4(judgedRows.reduce((s, r) => s + r.fulfillmentRate, 0) / judgedRows.length)
          : null,
        unwrittenChapters,
        lowFulfillmentChapters
      }
    };
  }

  /* ================================================================
   * 4. 汇总 storycheckReport
   * ================================================================ */

  function storycheckReport(chapters, options) {
    const opts = isPlainObject(options) ? options : {};
    // 选项可平铺传（同名 sameRun 会同时作用于开头/情绪），也可按 opening/emotion/outline 分组传。
    const opening = openingCheck(chapters, isPlainObject(opts.opening) ? opts.opening : opts);
    const emotion = emotionCurve(chapters, isPlainObject(opts.emotion) ? opts.emotion : opts);
    const outline = outlineFulfillment(chapters, isPlainObject(opts.outline) ? opts.outline : opts);

    const hints = [];
    const slow = opening.issues.filter(i => i.type === "slow-opening");
    if (slow.length) {
      hints.push("有 " + slow.length + " 章开头慢热（如「" + slow[0].chapterTitle +
        "」），可把对话 / 冲突提前到开头几百字内。");
    }
    const sameOpening = opening.issues.filter(i => i.type === "same-opening-run");
    if (sameOpening.length) {
      hints.push("存在连续同型开头（" + OPENING_LABELS[sameOpening[0].openingType] +
        "连开 " + sameOpening[0].length + " 章），可轮换对话、疑问、动作等入场方式。");
    }
    const flat = emotion.issues.filter(i => i.type === "flat-emotion");
    if (flat.length) {
      hints.push("有 " + flat.length + " 章情绪偏平淡（如「" + flat[0].chapterTitle +
        "」），可给关键场景补一处人物情绪落点。");
    }
    const sameEmotion = emotion.issues.filter(i => i.type === "same-emotion-run");
    if (sameEmotion.length) {
      hints.push("连续 " + sameEmotion[0].length + " 章主导情绪都是" +
        EMOTION_LABELS[sameEmotion[0].dominant] + "，可穿插一章反差情绪避免单调。");
    }
    const os = outline.summary;
    if (os.totalChapters > 0 && os.outlineCoverage < 0.5) {
      hints.push("章纲覆盖率只有 " + Math.round(os.outlineCoverage * 100) +
        "%，过半章节没有章纲，写前列要点更容易把控节奏与伏笔。");
    }
    if (os.unwrittenChapters.length) {
      hints.push("有 " + os.unwrittenChapters.length + " 章已列章纲但正文未写（如「" +
        os.unwrittenChapters[0].chapterTitle + "」），可按章纲要点逐条展开。");
    }
    if (os.lowFulfillmentChapters.length) {
      hints.push("有 " + os.lowFulfillmentChapters.length + " 章章纲落实度低于五成（如「" +
        os.lowFulfillmentChapters[0].chapterTitle + "」），请核对未落实的要点是漏写还是改纲未同步。");
    }
    if (!hints.length) {
      hints.push("叙事体检扩展未发现明显问题：开头钩子、情绪曲线与章纲落实均正常。");
    }

    return {
      opening,
      emotion,
      outline,
      hints: hints.slice(0, 8),
      summary: {
        chapterCount: opening.summary.chapterCount,
        slowOpeningCount: slow.length,
        flatEmotionCount: flat.length,
        outlineCoverage: os.outlineCoverage,
        avgFulfillment: os.avgFulfillment,
        issueCount: opening.issues.length + emotion.issues.length +
          os.unwrittenChapters.length + os.lowFulfillmentChapters.length
      }
    };
  }

  return {
    openingCheck,
    emotionCurve,
    outlineFulfillment,
    storycheckReport,
    splitOutlinePoints,
    extractOutlineKeywords,
    OPENING_LABELS,
    EMOTION_LEXICON,
    EMOTION_LABELS
  };
});
