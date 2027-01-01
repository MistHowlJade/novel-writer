"use strict";
/*
 * 墨间 · AI 工具纯函数模块（ai-tools）
 * 浏览器中挂到 window.MojianAiTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage、网络或任何第三方库；不发起任何 AI 请求，
 * 只做提示词模板、token 粗估、对话裁剪、AI 章节文本解析与文风指标。
 *
 * 提供：
 * PROMPT_TEMPLATES 内置中文写作提示词模板库（只读）
 * getPromptTemplate(id) 按 id 取模板，找不到返回 null
 * renderTemplate(templateOrId, vars) 填充 {{变量}}，返回 {text, missing}
 * estimateTokens(text) 中文 token 粗估，返回 {tokens, chars, breakdown, note}
 * fitsContext(text, limit, reserve) 文本 + 预留输出是否放得进上下文
 * trimContext(messages, maxTokens) 对话历史裁剪，返回 {messages, droppedCount, estimatedTokens, truncatedCount}
 * parseAiChapter(text) AI 整章文本 -> {title, content}
 * styleFingerprint(text) 文风指标（句长/对话占比/修饰密度等）
 * buildStylePrompt(textOrFingerprint) 生成可附进提示词的中文文风描述段
 * AI_PROVIDER_PRESETS 免费 AI 接口预置（只读，不含任何 API Key）
 * classifyAiError({status, message}) 把接口错误翻成人话中文提示与建议
 * buildAiTestRequest({baseUrl, model, apiKey}) 构造最小测试连接请求 {url, options}
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianAiTools = api;
})(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

  function toStr(v) { return v == null? "": String(v);}
  function round(n, digits) {
    const p = Math.pow(10, digits == null? 3: digits);
    return Math.round(n * p) / p;
  }

  /* ================================================================
   * 1. 提示词模板库
   *
   * 每项 {id, name, category, template, variables}，template 里的
   * {{变量}} 与 variables 一一对应（测试保证不漂移）。模板只写
   * 「任务 + 约束 + 输出格式」，不预设具体作品内容；作者填变量即可用，
   * 没填的变量由 renderTemplate 原样保留占位并在 missing 里报告，
   * 方便界面高亮提醒，而不是悄悄发给模型一个空洞的提示词。
   * ================================================================ */
  const PROMPT_TEMPLATES = Object.freeze([
      {
        id: "opening-hook",
        name: "开篇钩子",
        category: "结构",
        template: [
          "你是一位资深网文编辑，擅长设计抓人的开篇。",
          "请为一部{{题材}}小说设计 3 个不同的开篇钩子，每个钩子给出：",
          "1）第一句话（不超过 40 字，必须有画面或悬念）；",
          "2）前 300 字的场景梗概；3）埋下的核心悬念；4）读者为什么会点下一章。",
          "主角设定：{{主角设定}}",
          "核心卖点：{{核心卖点}}",
          "要求：不要用「穿越醒来」「退婚」等烂大街桥段，除非能写出新意；三个方案的切入点要彼此不同（危机切入 / 异常切入 / 关系切入）。",
        ].join("\n"),
        variables: ["题材", "主角设定", "核心卖点"],
      },
      {
        id: "chapter-cliffhanger",
        name: "章末悬念",
        category: "结构",
        template: [
          "请为下面这一章设计章末悬念（断章点），给出 3 个方案并按推荐程度排序。",
          "本章梗概：{{本章梗概}}",
          "下一章计划：{{下一章计划}}",
          "每个方案包含：断章的最后一句（原文照写，不超过 60 字）、悬念类型（身份揭晓 / 危机降临 / 抉择两难 / 信息反转）、读者追更的理由。",
          "要求：悬念必须由本章已埋的线索自然引出，不许靠「突然天降」硬凑；最后一句要有画面感，戛然而止。",
        ].join("\n"),
        variables: ["本章梗概", "下一章计划"],
      },
      {
        id: "fight-scene",
        name: "打斗场面",
        category: "场景",
        template: [
          "请写一段打斗场面，约 {{字数}} 字。",
          "对战双方：{{对战双方}}",
          "战场环境：{{战场环境}}",
          "胜负走向：{{胜负走向}}",
          "要求：以短句和动作动词推进，写清攻防的因果链（出招—应对—破绽—反击）；环境要参与打斗（借地形、毁道具）；双方各有一次误判；不要堆砌招式名和光效形容词；结尾落在胜负揭晓前一瞬或代价揭晓处。",
        ].join("\n"),
        variables: ["字数", "对战双方", "战场环境", "胜负走向"],
      },
      {
        id: "emotional-tension",
        name: "情感拉扯",
        category: "情感",
        template: [
          "请写一段情感拉扯的对手戏，约 {{字数}} 字。",
          "人物关系：{{人物关系}}",
          "两人各自的心事（不能说出口的）：{{各自心事}}",
          "场景：{{场景}}",
          "要求：两个人说的和想的要错位——嘴上谈正事，心里全是对方；用小动作和停顿代替直白表白；至少一次「差点说出口又咽回去」；结尾留一个未完成的动作或未说完的话，不要当场说破。",
        ].join("\n"),
        variables: ["字数", "人物关系", "各自心事", "场景"],
      },
      {
        id: "dialogue-subtext",
        name: "对话潜台词",
        category: "对话",
        template: [
          "请把下面这段直白的对话改写成带潜台词的版本，信息量不变，但话不说透。",
          "说话人关系与立场：{{人物立场}}",
          "原对话：\n{{原对话}}",
          "要求：每句台词表面在谈一件事，实际在试探、敲打或留后手；加入必要的动作和沉默打断对话；保留关键信息点，但让读者自己拼出来；改写后附 3 条简短说明，点出每处潜台词藏了什么。",
        ].join("\n"),
        variables: ["人物立场", "原对话"],
      },
      {
        id: "atmosphere",
        name: "环境氛围",
        category: "场景",
        template: [
          "请写一段环境描写，为接下来的情节定调，约 {{字数}} 字。",
          "地点与时间：{{地点时间}}",
          "要烘托的情绪：{{情绪基调}}",
          "即将发生的事件（只暗示，不写明）：{{即将发生的事件}}",
          "要求：调动至少三种感官（视觉之外要有声音、气味或触感）；选 2—3 个细节反复照应即将发生的事件，形成预兆；不要罗列景物清单，描写要带人物的主观感受；最后一句把镜头自然引到人物身上。",
        ].join("\n"),
        variables: ["字数", "地点时间", "情绪基调", "即将发生的事件"],
      },
      {
        id: "character-bio",
        name: "人物小传",
        category: "人物",
        template: [
          "请为小说人物写一份人物小传，供作者写作时查阅，不要写成散文。",
          "人物定位：{{人物定位}}",
          "已知设定：{{已知设定}}",
          "请按以下条目输出：姓名与称呼 / 年龄外貌（只写最有辨识度的三处）/ 性格底色与表面性格 / 核心欲望 / 核心恐惧 / 标志性习惯或口头禅 / 与主角的关系张力 / 成长弧线（从什么状态到什么状态）/ 三个能立刻用上的小细节（物件、旧伤、忌口之类）。",
          "要求：性格要带矛盾（如「护短但记仇」），欲望与恐惧要能互相打架；细节要具体到能直接写进正文。",
        ].join("\n"),
        variables: ["人物定位", "已知设定"],
      },
      {
        id: "worldbuilding",
        name: "世界观补全",
        category: "世界观",
        template: [
          "你是一位世界观设定顾问。请补全下面这个世界观，并主动找出逻辑漏洞。",
          "题材与基调：{{题材基调}}",
          "已有设定：{{已有设定}}",
          "请输出：1）核心规则（不超过 5 条，每条写清代价与限制）；2）规则如何影响普通人的日常生活（衣食住行、婚丧嫁娶至少举三例）；3）势力格局（谁受益、谁被压制、矛盾在哪）；4）已有设定中的 3 个潜在漏洞及修补建议；5）两个能由这套规则自然长出来的剧情钩子。",
          "要求：规则宁少勿多，但每条都要能推导出故事；不要照搬常见模板设定。",
        ].join("\n"),
        variables: ["题材基调", "已有设定"],
      },
      {
        id: "plot-twist",
        name: "反转设计",
        category: "情节",
        template: [
          "请为下面的情节设计反转，给出 3 个方案。",
          "当前情节：{{当前情节}}",
          "读者目前的认知：{{读者认知}}",
          "不能推翻的既定事实：{{既定事实}}",
          "每个方案包含：反转内容、需要在前文补埋的 2—3 处伏笔（写明埋在哪类场景里）、揭晓方式（谁在什么场合说破/撞破）、反转后故事走向的变化。",
          "要求：反转要「意料之外、情理之中」——回头看伏笔全对得上；不许靠新人物天降或「其实是做梦」；至少一个方案是情感向反转而非信息向。",
        ].join("\n"),
        variables: ["当前情节", "读者认知", "既定事实"],
      },
      {
        id: "power-fantasy-rhythm",
        name: "爽点节奏",
        category: "情节",
        template: [
          "请帮我排一段爽点节奏，拆成「压抑—蓄势—爆发—余波」四拍。",
          "主角当前处境：{{主角处境}}",
          "要打脸/碾压的对象：{{对手}}",
          "主角的底牌：{{主角底牌}}",
          "每拍写明：发生什么、读者情绪、建议字数占比。爆发拍要给出 2—3 句可直接用的关键台词或动作描写。",
          "要求：压抑要具体（当众羞辱、资源被夺之类），蓄势要有读者看得懂的倒计时，爆发要分层（先小胜再碾压），余波要留新钩子；不要一上来就碾压。",
        ].join("\n"),
        variables: ["主角处境", "对手", "主角底牌"],
      },
      {
        id: "angst-setup",
        name: "虐点铺垫",
        category: "情感",
        template: [
          "请帮我铺垫一个虐点：先写甜或日常，再让刀落下来。",
          "人物关系：{{人物关系}}",
          "最终的虐点事件：{{虐点事件}}",
          "请输出：1）铺垫清单——虐点前要埋的 4—6 个日常细节（物件、承诺、习惯），每个细节在虐点时如何回响；2）虐点场景的节拍拆解（发现—确认—崩溃—收束），每拍一句关键描写示例；3）禁忌提醒：哪些写法会显得狗血或廉价。",
          "要求：虐来自「曾经拥有」而非单纯受苦；崩溃要克制，用细节代替嚎啕；不要靠误会硬撑。",
        ].join("\n"),
        variables: ["人物关系", "虐点事件"],
      },
      {
        id: "naming",
        name: "取名大全",
        category: "工具",
        template: [
          "请为小说批量取名，分组输出，每组 10 个，每个名字附一句寓意或出处说明。",
          "题材与时代背景：{{题材背景}}",
          "需要取名的对象：{{取名对象}}",
          "风格偏好：{{风格偏好}}",
          "要求：名字要符合时代与身份（贵族、江湖人、普通百姓用字要有区别）；避免生僻字和网红感叠字；同组名字读音不要太接近，方便读者区分；标注哪 3 个最推荐及理由。",
        ].join("\n"),
        variables: ["题材背景", "取名对象", "风格偏好"],
      },
      {
        id: "continue-chapter",
        name: "续写下一章",
        category: "结构",
        template: [
          "请续写下一章，约 {{字数}} 字，只输出章名和正文，不要任何说明。",
          "上一章结尾：\n{{上文结尾}}",
          "本章要推进的情节：{{本章情节}}",
          "必须出场的人物与状态：{{出场人物}}",
          "要求：紧接上文结尾的场景与情绪，不要复述前情；对话与描写比例均衡；章末留悬念；第一行写章名（第X章 标题），正文分段，段与段之间空一行。",
        ].join("\n"),
        variables: ["字数", "上文结尾", "本章情节", "出场人物"],
      },
      {
        id: "polish-rewrite",
        name: "润色改写",
        category: "工具",
        template: [
          "请润色下面这段文字，只输出改后文本，不要解释。",
          "润色目标：{{润色目标}}",
          "原文：\n{{原文}}",
          "要求：保留全部情节信息与人物语气；删掉重复的形容词和「的」字堆叠；长句在转折处断开；把抽象情绪词换成具体动作或细节；篇幅与原文相差不超过两成。",
        ].join("\n"),
        variables: ["润色目标", "原文"],
      },
    ].map(function (t) {
        return Object.freeze({
            id: t.id, name: t.name, category: t.category,
            template: t.template, variables: Object.freeze(t.variables.slice()),
          });
      }));

  const TEMPLATE_BY_ID = new Map(PROMPT_TEMPLATES.map(t => [t.id, t]));

  function getPromptTemplate(id) {
    return TEMPLATE_BY_ID.get(toStr(id)) || null;
  }

  const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

  /**
   * 填充模板变量。
   * @param {string|object} templateOrId 模板 id、模板原文，或 {template} 对象。
   * 字符串先按 id 查表，查不到就当模板原文处理（所以拼错的 id 会被
   * 当成一段没有占位符的文本原样返回，调用方可用 getPromptTemplate 先校验）。
   * @param {object} [vars] 变量值；null/undefined 视为未填，
   * 其余值（含空字符串、0、false）都会 String() 后填入。
   * @returns {{text:string, missing:string[]}}
   * 未填变量在 text 中保留 {{变量}} 占位原样，missing 按首次出现顺序去重列出。
   */
  function renderTemplate(templateOrId, vars) {
    let template = "";
    if (templateOrId && typeof templateOrId === "object") {
      template = toStr(templateOrId.template);
    } else {
      const found = getPromptTemplate(templateOrId);
      template = found? found.template: toStr(templateOrId);
    }
    const values = vars && typeof vars === "object"? vars: {};
    const missing = [];
    const seen = new Set();
    const text = template.replace(PLACEHOLDER_RE, function (whole, rawName) {
        const name = rawName.trim();
        const value = values[name];
        if (value == null) {
          if (!seen.has(name)) { seen.add(name); missing.push(name);}
          return "{{" + name + "}}";
        }
        return String(value);
      });
    return { text, missing};
  }

  /* ================================================================
   * 2. Token 粗估
   *
   * 口径（写死在 TOKEN_ESTIMATE_NOTE 里，界面可直接展示）：
   * 汉字/假名/谚文 0.85 token/字 —— 主流模型中文约 0.6—1 token/字，
   * 取偏保守的 0.85，宁可高估也不要把上下文撑爆；
   * 英文单词 ceil(字母数/4)、至少 1；数字串 ceil(位数/3)；
   * 标点 0.5/个；换行 0.1/个，空格与制表符不计；其余字符（emoji 等）1/个。
   * 这只是量级估算，不同模型分词差异可达两三成；做裁剪决策时
   * 请再留一成左右余量（fitsContext 的 reserveForOutput 就是干这个的）。
   * ================================================================ */
  const TOKEN_ESTIMATE_NOTE =
  "粗估口径：汉字约 0.85 token/字，英文词约 4 字母 1 token，标点 0.5/个；" +
  "不同模型分词不同，误差可达两三成，请预留余量。";

  const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
  const PUNCT_SET = new Set(
    "，。！？；：、·…—「」『』“”‘’《》〈〉\u3010\u3011（）〔〕～﹏﹋" +
    ",.!?;:\"'()[]{}<>|/\\@#$%^&*_+=~`-"
  );

  /**
   * @returns {{tokens:number, chars:number, breakdown:object, note:string}}
   * tokens 为向上取整后的估算值；chars 为码点数（emoji 算 1）；
   * breakdown 分项 {count, tokens}（英文为 {words, letters, tokens}），
   * 分项 tokens 保留两位小数，合计与 tokens 可差不到 1（取整所致）。
   * 单调性：往文本末尾追加任何字符，tokens 不会变小。
   */
  function estimateTokens(text) {
    const s = toStr(text);
    const breakdown = {
      cjk: { count: 0, tokens: 0},
      english: { words: 0, letters: 0, tokens: 0},
      numbers: { count: 0, tokens: 0},
      punctuation: { count: 0, tokens: 0},
      whitespace: { count: 0, tokens: 0},
      other: { count: 0, tokens: 0},
    };
    let chars = 0;
    let i = 0;
    while (i < s.length) {
      const ch = String.fromCodePoint(s.codePointAt(i));
      i += ch.length;
      chars++;
      if (/[A-Za-z]/.test(ch)) {
        // 英文单词：连续字母（词内撇号并入，如 don't）
        let letters = 1;
        while (i < s.length) {
          const c = s[i];
          if (/[A-Za-z]/.test(c)) { letters++; i++; chars++;}
          else if (c === "'" && /[A-Za-z]/.test(s[i + 1] || "")) { i++; chars++;}
          else break;
        }
        breakdown.english.words++;
        breakdown.english.letters += letters;
        breakdown.english.tokens += Math.max(1, Math.ceil(letters / 4));
      } else if (/[0-9]/.test(ch)) {
        let digits = 1;
        while (i < s.length && /[0-9]/.test(s[i])) { digits++; i++; chars++;}
        breakdown.numbers.count += digits;
        breakdown.numbers.tokens += Math.ceil(digits / 3);
      } else if (CJK_RE.test(ch)) {
        breakdown.cjk.count++;
        breakdown.cjk.tokens += 0.85;
      } else if (ch === "\n" || ch === "\r") {
        breakdown.whitespace.count++;
        breakdown.whitespace.tokens += 0.1;
      } else if (ch === " " || ch === "\t" || ch === "\u3000" || ch === "\u00a0") {
        breakdown.whitespace.count++;
      } else if (PUNCT_SET.has(ch)) {
        breakdown.punctuation.count++;
        breakdown.punctuation.tokens += 0.5;
      } else {
        breakdown.other.count++;
        breakdown.other.tokens += 1;
      }
    }
    let total = 0;
    for (const key of Object.keys(breakdown)) {
      breakdown[key].tokens = round(breakdown[key].tokens, 2);
      total += breakdown[key].tokens;
    }
    return { tokens: Math.ceil(total), chars, breakdown, note: TOKEN_ESTIMATE_NOTE};
  }

  /**
   * 文本（输入）加上预留的输出额度，是否放得进上下文上限。
   * @param {string} text
   * @param {number} contextLimit 模型上下文总上限（token）
   * @param {number|object} [reserveForOutput=0] 预留给模型输出的 token，
   * 也可传 {reserveForOutput} 对象。
   * @returns {boolean} 上限非法（非正数/NaN）时返回 false。
   */
  function fitsContext(text, contextLimit, reserveForOutput) {
    const limit = Number(contextLimit);
    if (!Number.isFinite(limit) || limit <= 0) return false;
    let reserve = reserveForOutput;
    if (reserve && typeof reserve === "object") reserve = reserve.reserveForOutput;
    reserve = Number(reserve);
    if (!Number.isFinite(reserve) || reserve < 0) reserve = 0;
    return estimateTokens(text).tokens + reserve <= limit;
  }

  /* ================================================================
   * 3. 对话历史裁剪
   *
   * 规则：system 消息永远保留（多条也全保留）；其余消息保留「最近的
   * 连续后缀」——从最新往旧装，装不下就连同更旧的一起丢弃，不跳过
   * 一条大的去捞更旧的小的（那样会把对话逻辑打乱）。
   * 例外：若连最新一条都装不下（单条超长），把它截断（保留头尾、
   * 中间标注省略）而不是整条丢掉；system 本身超限时同样截断 system，
   * 此时非 system 全部丢弃。
   * 每条消息另计 MESSAGE_OVERHEAD_TOKENS 的格式开销（role/分隔符）。
   * 入参不被修改：返回的消息都是浅拷贝（content 数组也逐项浅拷贝）。
   * ================================================================ */
  const MESSAGE_OVERHEAD_TOKENS = 4;
  const TRUNCATE_MARK = "\n…[已截断：中间部分已省略]…\n";
  const TRUNCATE_MARK_SHORT = "[已截断]";

  function messageText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      // OpenAI 多模态格式：只统计文本部分，图片等非文本部分无法估算、按 0 计
      return content
        .map(part => (part && typeof part === "object"
            ? toStr(part.text!= null? part.text: part.content)
            : toStr(part)))
        .filter(Boolean)
        .join("\n");
    }
    return content == null? "": toStr(content);
  }

  function copyMessage(msg) {
    const copy = Object.assign({}, msg);
    if (Array.isArray(msg.content)) {
      copy.content = msg.content.map(part =>
        part && typeof part === "object"? Object.assign({}, part): part);
    }
    return copy;
  }

  function messageCost(msg) {
    return estimateTokens(messageText(msg.content)).tokens + MESSAGE_OVERHEAD_TOKENS;
  }

  // 把文本截到 token 预算内：保留开头约七成、结尾约三成，中间放截断标注。
  // 预算连标注都放不下时退化为短标注；再放不下则只剩标注本身（会超预算，
  // 这是预算小于标注时的无奈之举，调用方靠 estimatedTokens 能看出来）。
  function truncateToTokenBudget(text, budget) {
    const s = toStr(text);
    if (estimateTokens(s).tokens <= budget) return { text: s, truncated: false};
    const mark = estimateTokens(TRUNCATE_MARK).tokens <= budget
      ? TRUNCATE_MARK: TRUNCATE_MARK_SHORT;
    const points = Array.from(s);
    let lo = 0, hi = points.length, best = 0;
    while (lo <= hi) {
      const keep = Math.floor((lo + hi) / 2);
      const headCount = Math.ceil(keep * 0.7);
      const candidate = points.slice(0, headCount).join("") + mark +
      points.slice(points.length - (keep - headCount)).join("");
      if (estimateTokens(candidate).tokens <= budget) { best = keep; lo = keep + 1;}
      else hi = keep - 1;
    }
    const headCount = Math.ceil(best * 0.7);
    return {
      text: points.slice(0, headCount).join("") + mark +
      points.slice(points.length - (best - headCount)).join(""),
      truncated: true,
    };
  }

  /**
   * @param {Array<{role:string, content:*}>} messages
   * @param {number} maxTokens 总预算（含每条 4 token 格式开销）
   * @returns {{messages:Array, droppedCount:number, estimatedTokens:number, truncatedCount:number}}
   * maxTokens 为 Infinity 时原样（拷贝）返回；为非正数/NaN 时返回空
   * （连 system 也不留——预算为零时任何保留都是超支）。
   * 极端情况下（预算小于截断标注本身）estimatedTokens 可能略超 maxTokens。
   */
  function trimContext(messages, maxTokens) {
    const list = Array.isArray(messages)? messages.filter(m => m && typeof m === "object"): [];
    const budget = Number(maxTokens);
    if (!Number.isFinite(budget)) {
      if (budget === Infinity) {
        const copies = list.map(copyMessage);
        return {
          messages: copies, droppedCount: 0, truncatedCount: 0,
          estimatedTokens: copies.reduce((sum, m) => sum + messageCost(m), 0),
        };
      }
      return { messages: [], droppedCount: list.length, estimatedTokens: 0, truncatedCount: 0};
    }
    if (budget <= 0) {
      return { messages: [], droppedCount: list.length, estimatedTokens: 0, truncatedCount: 0};
    }

    const entries = list.map((msg, index) => ({
          index, msg, cost: messageCost(msg), isSystem: msg.role === "system",
        }));
    const total = entries.reduce((sum, e) => sum + e.cost, 0);
    if (total <= budget) {
      return {
        messages: list.map(copyMessage), droppedCount: 0, truncatedCount: 0,
        estimatedTokens: total,
      };
    }

    const systems = entries.filter(e => e.isSystem);
    const others = entries.filter(e =>!e.isSystem);
    const systemCost = systems.reduce((sum, e) => sum + e.cost, 0);
    const kept = new Map(); // index -> 输出消息
    let truncatedCount = 0;
    let droppedCount = 0;

    if (systemCost >= budget) {
      // system 本身就超限：按原占比分配预算逐条截断，非 system 全丢
      let allocated = 0;
      systems.forEach((entry, i) => {
          const share = i === systems.length - 1
            ? budget - allocated
            : Math.floor(budget * entry.cost / systemCost);
          allocated += share;
          const copy = copyMessage(entry.msg);
          const r = truncateToTokenBudget(
            messageText(entry.msg.content), Math.max(0, share - MESSAGE_OVERHEAD_TOKENS));
          copy.content = r.text;
          if (r.truncated) truncatedCount++;
          kept.set(entry.index, copy);
        });
      droppedCount = others.length;
    } else {
      for (const entry of systems) kept.set(entry.index, copyMessage(entry.msg));
      let remaining = budget - systemCost;
      // 从最新往旧装连续后缀
      const suffix = [];
      for (let i = others.length - 1; i >= 0; i--) {
        if (others[i].cost > remaining) break;
        suffix.unshift(others[i]);
        remaining -= others[i].cost;
      }
      if (suffix.length === 0 && others.length > 0) {
        // 连最新一条都装不下：截断它保住最近语境，其余全丢
        const latest = others[others.length - 1];
        const copy = copyMessage(latest.msg);
        const r = truncateToTokenBudget(
          messageText(latest.msg.content), Math.max(0, remaining - MESSAGE_OVERHEAD_TOKENS));
        copy.content = r.text;
        if (r.truncated) truncatedCount++;
        kept.set(latest.index, copy);
        droppedCount = others.length - 1;
      } else {
        for (const entry of suffix) kept.set(entry.index, copyMessage(entry.msg));
        droppedCount = others.length - suffix.length;
      }
    }

    const out = entries.filter(e => kept.has(e.index)).map(e => kept.get(e.index));
    return {
      messages: out,
      droppedCount,
      truncatedCount,
      estimatedTokens: out.reduce((sum, m) => sum + messageCost(m), 0),
    };
  }

  /* ================================================================
   * 4. AI 整章文本解析
   *
   * 模型常在正文前后加废话（「好的，以下是续写的章节：」…「希望对你
   * 有帮助」），章名又可能带 Markdown #、加粗或书名号。这里做保守
   * 清理：只删「整行就是元说明」的行，不动正文句子。
   * 策略：
   * - 在开头若干非空行里找章名行，找到则它之前的一切都视为前言丢弃；
   * - 找不到章名时，逐行剥掉开头的前言废话行与「正文：」标签行；
   * - 结尾逐行剥掉说明/客套行，以及「分隔线 + 说明块」；
   * - 普通短标题行（无句末标点、后跟空行与较长正文）也认作章名，
   * 代价是首段恰好是无标点短句时可能被误认——见限制说明。
   * ================================================================ */
  // 与 core.js / import-tools.js 的切章口径一致
  const CHAPTER_TITLE_RE =
  /^(第[0-9０-９零〇一二三四五六七八九十百千万两]+[章节回卷集部篇](?![里中的]).{0,40}|Chapter\s+\d+.{0,40}|序章.{0,40}|楔子.{0,40}|引子.{0,40}|尾声.{0,40}|后记.{0,40}|番外.{0,40})$/i;

  const PREAMBLE_PATTERNS = [
    // 「好的，我来为你续写…」式客套；正文里「好的，他点了点头」不命中
    /^(好的|当然|没问题|可以)[，。！!、\s]*(我|这就|马上|来|以下|下面|为你|为您)/,
    /^(好的|当然|没问题)[：:]\s*$/,
    /^(以下是|下面是|这是|这就是|为你|为您|根据(你|您)的?(要求|设定|大纲)|按照(你|您)的?(要求|设定))/,
    /(续写|生成|创作|写好|完成)的?(章节|正文|内容|下一章|这一章)[：:]?\s*$/,
    /^\u3010?(正文|章节正文|续写内容)\u3011?[：:]?\s*$/,
    /^(希望|祝).{0,20}(喜欢|满意|有帮助|阅读愉快)/,
    /^#{1,6}\s*(说明|创作说明|写作说明|大纲|设定|注意事项|简介)/,
  ];
  const TRAILING_PATTERNS = [
    /^希望.{0,30}(喜欢|满意|有帮助|对你|对您)/,
    /^(如果|如需|需要).{0,40}(告诉我|继续|调整|修改|续写)/,
    /^(以上|这就是|本章).{0,30}(章节|正文|内容|全部)[。！!]?\s*$/,
    /^[（(【\[]?\s*(注|说明|创作说明|写作说明|备注)[：:]/,
    /^(创作说明|写作思路|创作思路|伏笔解析|下章预告|下一章预告)[：:]/,
    /^字数[：:]\s*(约|共)?\s*[0-9０-９,，]+\s*字?\s*$/,
    /^[（(]\s*(本章完|全文完|完|待续|未完待续)\s*[）)]\s*$/,
    /^(谢谢|感谢).{0,20}(阅读|支持|喜欢)/,
  ];
  const SEPARATOR_RE = /^([-*_—=·]{3,}|\*{3,}|#{3,})\s*$/;

  function cleanTitleLine(raw) {
    let t = raw.trim();
    t = t.replace(/^#{1,6}\s*/, ""); // markdown 标题
    t = t.replace(/^\*\*(.+)\*\*$/, "$1").trim(); // 整行加粗
    t = t.replace(/^__(.+)__$/, "$1").trim();
    t = t.replace(/^\u3010(.+)\u3011$/, "$1").trim();
    t = t.replace(/^《(.+)》$/, "$1").trim();
    t = t.replace(/^(章节标题|标题|章名)[：:]\s*/, "").trim();
    return t;
  }

  // 判断一行是否章名行，返回清洗后的章名或 null。
  // plainTitle=true 时才启用「普通短标题行」启发式（需要下一行信息）。
  function detectTitle(line, nextNonEmpty, plainTitle) {
    const raw = line.trim();
    if (!raw || raw.length > 60) return null;
    const isMarkdown = /^#{1,6}\s+\S/.test(raw);
    const cleaned = cleanTitleLine(raw);
    if (!cleaned) return null;
    if (CHAPTER_TITLE_RE.test(cleaned)) return cleaned;
    if (isMarkdown) return cleaned;
    if (/^(章节标题|标题|章名)[：:]/.test(raw)) return cleaned;
    if (!plainTitle) return null;
    // 普通标题行：短、无句末/句中标点、不是对话，且后面跟着更长的正文
    if (cleaned.length < 2 || cleaned.length > 24) return null;
    if (/[。！？!?；;，,、：:…—「」『』“”"'‘’]/.test(cleaned)) return null;
    if (!nextNonEmpty || nextNonEmpty.trim().length <= cleaned.length) return null;
    return cleaned;
  }

  function isPreambleLine(line) {
    const t = line.trim();
    if (!t) return false;
    if (SEPARATOR_RE.test(t) || /^```/.test(t)) return true;
    if (t.length > 80) return false; // 长行多半是正文，不当废话删
    return PREAMBLE_PATTERNS.some(re => re.test(t));
  }

  // 章名之后、正文之前只剥「标签行」（正文：/分隔线/代码围栏），
  // 不用宽松的前言模式，以免把正文首句误当废话删掉。
  function isLabelLine(line) {
    const t = line.trim();
    if (!t) return false;
    if (SEPARATOR_RE.test(t) || /^```/.test(t)) return true;
    return /^\u3010?(正文|章节正文|续写内容)\u3011?[：:]?\s*$/.test(t);
  }

  function isTrailingLine(line) {
    const t = line.trim();
    if (!t) return false;
    if (SEPARATOR_RE.test(t) || /^```/.test(t)) return true;
    if (t.length > 120) return false;
    return TRAILING_PATTERNS.some(re => re.test(t));
  }

  /**
   * @returns {{title:string, content:string}}
   * 识别不到章名时 title 为 ""（由调用方给默认章名）；
   * content 保留段落结构：段间至多一个空行，首尾无空行。
   */
  function parseAiChapter(text) {
    const raw = toStr(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (!raw.trim()) return { title: "", content: ""};
    let lines = raw.split("\n").map(l => l.replace(/\s+$/, ""));

    const nonEmptyIdx = [];
    lines.forEach((l, i) => { if (l.trim()) nonEmptyIdx.push(i);});

    let title = "";
    let startLine = 0;
    // 在开头 6 个非空行里找章名行：找到则丢弃它之前的一切（前言废话）
    const scanCount = Math.min(nonEmptyIdx.length, 6);
    for (let k = 0; k < scanCount; k++) {
      const idx = nonEmptyIdx[k];
      const nextIdx = nonEmptyIdx[k + 1];
      const nextLine = nextIdx == null? "": lines[nextIdx];
      // 普通短标题只认「第一个非空行」或「紧跟前言废话之后」的行，
      // 避免把正文第二段的短句误认成章名
      const plainOk = k === 0 ||
      nonEmptyIdx.slice(0, k).every(i => isPreambleLine(lines[i]));
      const found = detectTitle(lines[idx], nextLine, plainOk);
      // 「# 创作说明」之类的元标题不是章名，跳过继续往后找
      if (found && /^(说明|创作说明|写作说明|大纲|设定|注意事项|简介)/.test(found)) continue;
      if (found) {
        // 普通标题行还要求与正文之间有空行或它本身是明确章名/markdown，
        // 否则「短句紧贴下一行」更像正文分行
        const explicit = CHAPTER_TITLE_RE.test(found) ||
        /^#{1,6}\s/.test(lines[idx].trim()) ||
        /^(章节标题|标题|章名)[：:]/.test(lines[idx].trim()) ||
        /^[【《]/.test(lines[idx].trim()) || /^\*\*/.test(lines[idx].trim());
        const blankAfter = nextIdx == null || nextIdx > idx + 1;
        if (explicit || blankAfter) {
          title = found;
          startLine = idx + 1;
          break;
        }
      }
    }
    if (!title) {
      // 没找到章名：逐行剥开头的前言废话
      startLine = 0;
      while (startLine < lines.length &&
        (!lines[startLine].trim() || isPreambleLine(lines[startLine]))) {
        startLine++;
      }
    }
    lines = lines.slice(startLine);

    // 结尾说明块：分隔线之后若全是说明/客套行（或带说明关键词），整块切掉
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!SEPARATOR_RE.test(lines[i].trim())) continue;
      const after = lines.slice(i + 1).filter(l => l.trim());
      if (after.length && after.length <= 8 &&
        after.some(l => /(说明|思路|希望|如果需要|下一章|伏笔|字数)/.test(l))) {
        lines = lines.slice(0, i);
      }
      break; // 只看最后一个分隔线
    }
    // 逐行剥结尾废话（空行一并）
    while (lines.length) {
      const last = lines[lines.length - 1];
      if (!last.trim() || isTrailingLine(last)) lines.pop();
      else break;
    }
    // 开头残留的「正文：」标签/分隔线/代码围栏
    while (lines.length && (!lines[0].trim() || isLabelLine(lines[0]))) lines.shift();

    // 段间至多一个空行
    const out = [];
    for (const line of lines) {
      if (!line.trim() && (out.length === 0 || out[out.length - 1] === "")) continue;
      out.push(line.trim()? line: "");
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    return { title, content: out.join("\n")};
  }

  /* AI 结果落正文前的净化（插入光标处/追加章末/替换选中共用）：
     只剥代码围栏、前言客套、正文标签与结尾说明，标题/列表/场景分隔
     （***）与正文逐字保留——大纲、起名类结果同样走插入按钮，不能
     用 parseAiChapter 的章名启发式去吃它们。纯客套返回空串。 */
  function cleanAiInsertText(text) {
    const raw = toStr(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (!raw.trim()) return "";
    let lines = raw.split("\n").map(l => l.replace(/\s+$/, ""));
    // 代码围栏行（``` 或 ```语言）对小说正文永不合法，整行剥掉；
    // 只剥围栏行本身，围栏内的正文保留。
    lines = lines.filter(l => !/^```[^\s`]*\s*$/.test(l.trim()));
    while (lines.length && (!lines[0].trim() || isPreambleLine(lines[0]) || isLabelLine(lines[0]))) {
      lines.shift();
    }
    while (lines.length) {
      const last = lines[lines.length - 1];
      if (!last.trim() || isTrailingLine(last)) lines.pop();
      else break;
    }
    const out = [];
    for (const line of lines) {
      if (!line.trim() && (out.length === 0 || out[out.length - 1] === "")) continue;
      out.push(line.trim() ? line : "");
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  }

  /* AI 结果来源核对：生成是异步的，等待期间作者可能切书/切章。
     origin={novelId,chapterId} 为发起生成时的书/章，current 为当前
     书/章。无来源（作者粘贴/手改的结果）返回 unbound 不拦截；
     来源只有书没有章（全书检查类）同书即 same。 */
  function aiOriginCheck(origin, current) {
    if (!origin || typeof origin !== "object" || !origin.novelId) return "unbound";
    if (!current || typeof current !== "object" || current.novelId !== origin.novelId) return "other-book";
    if (origin.chapterId && current.chapterId && origin.chapterId !== current.chapterId) return "other-chapter";
    return "same";
  }

  /* AI「替换选中文字」的目标核对：润色/扩写/去 AI 腔是拿生成时的
     选区原文生成的，生成最长等 3 分钟，等待期间选区可能丢失、移走
     或原文被改。selection={start,end,text} 为生成时快照：
     - unbound：无快照（手改/粘贴的结果、未选区生成），按旧行为
       替换当前选区；
     - original：原选区处原文还在，替换原处（当前选区在哪都不动它，
       绝不把无关文字删掉）；
     - changed：原选区原文已不在原处（被改/位置漂移/正文删短），
       调用方必须先向作者确认，禁止静默替换当前选区。 */
  function aiReplaceTarget(selection, editorText, currentStart, currentEnd) {
    if (!selection || typeof selection !== "object") return "unbound";
    const { start, end, text } = selection;
    if (!Number.isInteger(start) || !Number.isInteger(end) || typeof text !== "string" || !text
      || start < 0 || end <= start || end - start !== text.length) return "unbound";
    const body = typeof editorText === "string" ? editorText : "";
    return body.slice(start, end) === text ? "original" : "changed";
  }

  /* 重新生成失败/未配置时结果框的去留：框里已有可用结果（上次
     生成、粘贴或手改，kind 为 ok 且非空）时，失败说明/引导文字
     不得覆盖它——上一次好结果还没插入正文就被报错冲掉且无法
     恢复。此时 preserved=true，调用方保留原文、把失败原因改走
     状态行明示；框为空或本就是失败/引导文字时 preserved=false，
     按旧行为显示新说明。previous 原文逐字保留，不 trim。 */
  function aiPreserveResultOnFailure(previous, failureText, failureKind) {
    const kind = failureKind === "guide" ? "guide" : "error";
    const text = typeof failureText === "string" ? failureText : "";
    if (previous && typeof previous === "object"
      && previous.kind === "ok"
      && typeof previous.text === "string" && previous.text.trim()) {
      return { text: previous.text, kind: "ok", preserved: true };
    }
    return { text, kind, preserved: false };
  }

  /* ================================================================
   * 5. 文风指纹
   *
   * 全部是可解释的粗指标，目的是拼进提示词让模型模仿节奏，
   * 不是作者鉴定。「形容词密度」用 的/地/得 频次粗估——它们是
   * 定语/状语/补语的标记，频次高通常意味着修饰成分多，仅作代理。
   * 口径：句长按「去掉标点与空白后的字数」计，短句 = ≤15 字；
   * 对话占比 = 引号内字数 / 全文非空白字数（未闭合引号不计）；
   * 第一人称占比 = 含「我/我们」的句子占全部句子的比例。
   * ================================================================ */
  const SHORT_SENTENCE_MAX = 15;

  function styleFingerprint(text) {
    const raw = toStr(text);
    const chars = raw.replace(/\s/g, "").length;
    const paragraphs = raw.split(/\n+/).map(p => p.trim()).filter(Boolean);
    const sentences = raw
      .split(/[。！？!?…]+/)
      .map(s => s.replace(/[\s，、；：,.·—\-「」『』“”"'‘’()（）《》]/g, ""))
      .filter(s => s.length > 0);
    const sentenceCount = sentences.length;
    const totalSentenceChars = sentences.reduce((sum, s) => sum + s.length, 0);
    const shortSentences = sentences.filter(s => s.length <= SHORT_SENTENCE_MAX).length;

    // 对话：成对引号内的字数（ alternation 避免嵌套重复计数 ）
    let dialogueChars = 0, dialogueCount = 0;
    const dialogueRe = /“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"\n]*)"/g;
    let m;
    while ((m = dialogueRe.exec(raw))!== null) {
      const inner = m[1] || m[2] || m[3] || m[4] || "";
      dialogueChars += inner.replace(/\s/g, "").length;
      dialogueCount++;
    }

    const countOf = ch => raw.split(ch).length - 1;
    const deDiDe = { "的": countOf("的"), "地": countOf("地"), "得": countOf("得")};
    deDiDe.total = deDiDe["的"] + deDiDe["地"] + deDiDe["得"];

    const exclamations = (raw.match(/[！!]/g) || []).length;
    const questions = (raw.match(/[？?]/g) || []).length;

    // 第一人称：「我们」算一次，其余「我」逐个算
    const woMen = (raw.match(/我们/g) || []).length;
    const firstPersonCount = woMen + (raw.replace(/我们/g, "").match(/我/g) || []).length;
    const firstPersonSentences = sentences.filter(s => s.includes("我")).length;

    const per1000 = n => (chars? round(n / chars * 1000, 1): 0);
    const ratio = (n, d) => (d? round(n / d, 3): 0);

    return {
      chars,
      paragraphCount: paragraphs.length,
      avgParagraphLength: paragraphs.length
        ? round(paragraphs.reduce((sum, p) => sum + p.replace(/\s/g, "").length, 0) / paragraphs.length, 1)
        : 0,
      sentenceCount,
      avgSentenceLength: sentenceCount? round(totalSentenceChars / sentenceCount, 1): 0,
      shortSentenceRatio: ratio(shortSentences, sentenceCount),
      dialogueCount,
      dialogueRatio: ratio(dialogueChars, chars),
      deDiDe,
      modifierDensityPer1000: per1000(deDiDe.total),
      exclamations,
      exclamationPer1000: per1000(exclamations),
      questions,
      questionPer1000: per1000(questions),
      firstPersonCount,
      firstPersonPer1000: per1000(firstPersonCount),
      firstPersonRatio: ratio(firstPersonSentences, sentenceCount),
    };
  }

  /**
   * 生成中文文风描述段，可直接附进 AI 提示词。
   * @param {string|object} textOrFingerprint 原文，或 styleFingerprint 的结果。
   * @returns {string} 空文本/空指纹返回 ""；样本少于 200 字时附带
   * 「样本较短，仅供参考」的提醒，指标照常给出。
   */
  function buildStylePrompt(textOrFingerprint) {
    const fp = textOrFingerprint && typeof textOrFingerprint === "object"
      ? textOrFingerprint
      : styleFingerprint(textOrFingerprint);
    if (!fp ||!fp.chars ||!fp.sentenceCount) return "";
    const pct = r => Math.round((r || 0) * 100) + "%";

    const pace = fp.avgSentenceLength <= 18? "短句为主、节奏明快"
      : fp.avgSentenceLength <= 28? "句长适中、节奏平稳"
      : "长句偏多、叙述舒缓绵密";
    const dialogue = fp.dialogueRatio >= 0.35? "对话驱动情节"
      : fp.dialogueRatio >= 0.15? "对话与叙述均衡"
      : "以叙述描写为主、对话较少";
    const modifier = fp.modifierDensityPer1000 >= 45? "修饰成分较多、描写细腻"
      : fp.modifierDensityPer1000 >= 25? "修饰适中"
      : "修饰克制、文风简洁干净";
    const emotion = fp.exclamationPer1000 >= 8? "情绪外放，感叹句较多"
      : fp.questionPer1000 >= 8? "多用疑问句制造悬念与内心活动"
      : "情绪表达克制，少用感叹与疑问";
    const person = fp.firstPersonRatio >= 0.3? "第一人称视角明显"
      : fp.firstPersonRatio >= 0.1? "以第三人称为主，偶有第一人称内心独白"
      : "第三人称叙述";

    let prompt =
    "\u3010文风要求\u3011请模仿以下文风写作（只学句式与节奏，不要照抄原文词句）：" +
    "平均句长约 " + fp.avgSentenceLength + " 字，短句（≤" + SHORT_SENTENCE_MAX + " 字）占 " +
    pct(fp.shortSentenceRatio) + "，" + pace + "；" +
    "对话占比约 " + pct(fp.dialogueRatio) + "，" + dialogue + "；" +
    "的/地/得 每千字约 " + fp.modifierDensityPer1000 + " 次，" + modifier + "；" +
    "感叹每千字约 " + fp.exclamationPer1000 + " 次、疑问每千字约 " + fp.questionPer1000 +
    " 次，" + emotion + "；" + person +
    "（含「我」的句子占 " + pct(fp.firstPersonRatio) + "）。";
    if (fp.chars < 200) prompt += "（注：文风样本较短，以上指标仅供参考。）";
    return prompt;
  }

  /* ================================================================
   * 6. 免费 AI 接口预置与连接测试（纯逻辑，不发请求、不存 Key）
   *
   * 预置只给「去哪申请、填什么地址和模型名」：baseUrl 均为各家
   * OpenAI 兼容端点（界面按 baseUrl + "/chat/completions" 调用，
   * 与 app.js 现有口径一致），model 为默认模型、models 为可选列表
   * （model 恒等于 models[0]）。免费额度与绑卡情况变化很快，
   * note 一律保守措辞并注明以官网为准；这里绝不预置任何真实
   * API Key，Key 只能由用户自己申请后填入。
   * ================================================================ */
  const AI_PROVIDER_PRESETS = Object.freeze([
    {
      id: "zhipu-glm",
      name: "智谱 GLM",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "GLM-4.7-Flash",
      models: ["GLM-4.7-Flash", "GLM-4-Flash"],
      keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
      note: "Flash 系列有免费额度，一般无需绑卡即可申请 Key；额度与可用模型以官网为准。",
    },
    {
      id: "nvidia-nim",
      name: "NVIDIA NIM",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "meta/llama-3.3-70b-instruct",
      models: ["meta/llama-3.3-70b-instruct"],
      keyUrl: "https://build.nvidia.com/",
      note: "注册后通常有免费试用额度，一般无需绑卡；额度与可用模型以官网为准。",
    },
    {
      id: "google-gemini",
      name: "Google Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      models: ["gemini-2.5-flash"],
      keyUrl: "https://aistudio.google.com/apikey",
      note: "有免费层，一般无需绑卡；免费层限额与可用地区以官网为准。",
    },
    {
      id: "groq",
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "llama-3.3-70b-versatile",
      models: ["llama-3.3-70b-versatile"],
      keyUrl: "https://console.groq.com/keys",
      note: "有免费层，一般无需绑卡；速率与额度限制以官网为准。",
    },
    {
      id: "openrouter-free",
      name: "OpenRouter 免费模型",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "deepseek/deepseek-chat-v3-0324:free",
      models: ["deepseek/deepseek-chat-v3-0324:free", "openrouter/free"],
      keyUrl: "https://openrouter.ai/keys",
      note: "带 :free 的模型可免费调用，一般无需绑卡，但有速率限制；可用免费模型以官网为准。",
    },
  ].map(function (p) {
    return Object.freeze({
      id: p.id, name: p.name, baseUrl: p.baseUrl,
      model: p.model, models: Object.freeze(p.models.slice()),
      keyUrl: p.keyUrl, note: p.note,
    });
  }));

  // 错误原文里若混入疑似 Key（服务商回显、用户误粘等），展示前打码，
  // 免得界面把 Key 原样贴出来。只打码不改变分类。
  function redactSecrets(text) {
    return toStr(text)
      .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer ***")
      .replace(/\b(?:sk|nvapi|gsk|AIza)[A-Za-z0-9._\-]{8,}/g, "***");
  }

  /**
   * 把 AI 接口错误翻成人话。入参 {status, message}，也接受 Error
   * 对象（读其 status/message/name）或纯字符串 message。
   * @returns {{code:string, status:number|null, title:string,
   *   message:string, suggestion:string, retryable:boolean, detail:string}}
   * code 为 auth / rate_limit / not_found / bad_request / timeout /
   * server / network / unknown；detail 为打码截断后的原始信息（可空）。
   */
  function classifyAiError(input) {
    let status = null;
    let rawMessage = "";
    let errorName = "";
    if (typeof input === "string") {
      rawMessage = input;
    } else if (input && typeof input === "object") {
      const n = Number(input.status);
      if (Number.isFinite(n) && n > 0) status = n;
      rawMessage = toStr(input.message);
      errorName = toStr(input.name);
    }
    const detail = redactSecrets(rawMessage).trim().slice(0, 200);
    const lower = rawMessage.toLowerCase();

    function result(code, title, message, suggestion, retryable) {
      return { code, status, title, message, suggestion, retryable: !!retryable, detail };
    }

    // 无 HTTP 状态码时的网络层失败：fetch 抛 TypeError / Failed to fetch，
    // 浏览器里也可能是服务商不支持跨域（CORS）——前端无法区分两者。
    const looksNetwork = errorName === "TypeError" ||
      /failed to fetch|fetch failed|networkerror|network request failed|load failed|cors|err_network|err_connection/.test(lower);
    if (status == null && looksNetwork) {
      return result("network", "连不上接口",
        "请求没能发到服务商，可能是网络不通，或该服务商不支持浏览器跨域（CORS）。",
        "先检查网络后重试；若一直如此，换一家预置服务商，或改用「复制提示词」到 AI 工具里生成。", true);
    }
    if (status === 401 || status === 403 ||
      (status == null && /invalid api key|incorrect api key|unauthorized|authentication|api key.*(invalid|not valid)/.test(lower))) {
      return result("auth", "Key 无效或无权限",
        "服务商拒绝了这个 API Key（" + (status ? "HTTP " + status : "鉴权失败") + "），Key 可能填错、已过期，或账号没有该模型的权限。",
        "到服务商官网核对 Key 是否完整复制、是否已开通对应模型；重新申请一个 Key 再填。", false);
    }
    if (status === 429 || status === 402 ||
      (status == null && /rate limit|too many requests|insufficient_quota|insufficient balance|quota|额度|限流|余额不足/.test(lower))) {
      return result("rate_limit", "触发限流或额度用完",
        "请求太频繁，或免费额度已用完（" + (status ? "HTTP " + status : "额度/限流") + "）。",
        "等一会儿再试，或到官网查看剩余额度；也可以换一家免费预置轮换使用。", true);
    }
    if (status === 404 ||
      (status == null && /model.*(not found|does not exist)|no such model|模型.*不存在/.test(lower))) {
      return result("not_found", "模型名或地址不对",
        "服务商找不到这个模型或接口地址（" + (status ? "HTTP " + status : "模型不存在") + "），多半是模型名拼写或 Base URL 填错。",
        "对照预置里的模型名逐字核对（大小写、斜杠、:free 后缀都要一致），Base URL 不要多加路径。", false);
    }
    if (status === 408 || errorName === "AbortError" ||
      (status == null && /timeout|timed out|超时/.test(lower))) {
      return result("timeout", "请求超时",
        "服务商迟迟没有返回，可能是它那边排队或网络太慢。",
        "稍后重试；若反复超时，换一家预置服务商。", true);
    }
    if (status != null && status >= 500 && status <= 599) {
      return result("server", "服务商故障",
        "服务商那边出错了（HTTP " + status + "），不是你的配置问题。",
        "等几分钟再试；持续故障就换一家预置服务商。", true);
    }
    if (status === 400 || status === 422) {
      return result("bad_request", "请求被拒绝",
        "服务商认为请求参数不对（HTTP " + status + "），常见于模型名与该接口不匹配，或内容超长。",
        "核对模型名与 Base URL 是否属于同一家服务商；缩短输入后再试。", false);
    }
    return result("unknown", "接口调用失败",
      status ? "接口返回了未预期的状态（HTTP " + status + "）。" : "接口调用失败，原因不明确。",
      "核对 Base URL、模型名与 Key 后重试；仍失败可换一家免费预置，或用「复制提示词」手动生成。", false);
  }

  /**
   * 构造最小测试连接请求，供界面 fetch(url, options) 验证配置。
   * 只构造不发送；apiKey 只透传用户自己填的值进 Authorization 头，
   * 未填时不带该头（可用来探活公开端点）。baseUrl 已以
   * /chat/completions 结尾时不重复拼接。
   * @returns {{url:string, options:{method:string, headers:object, body:string}}}
   * baseUrl 或 model 为空时抛 Error（中文提示，界面可直接展示）。
   */
  function buildAiTestRequest(config) {
    const cfg = config && typeof config === "object" ? config : {};
    const baseUrl = toStr(cfg.baseUrl).trim().replace(/\/+$/, "");
    const model = toStr(cfg.model).trim();
    const apiKey = toStr(cfg.apiKey).trim();
    if (!baseUrl) throw new Error("请先填写 Base URL。");
    if (!model) throw new Error("请先填写模型名。");
    const url = /\/chat\/completions$/i.test(baseUrl)
      ? baseUrl
      : baseUrl + "/chat/completions";
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = "Bearer " + apiKey;
    return {
      url,
      options: {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 8,
          temperature: 0,
          stream: false,
        }),
      },
    };
  }

  /* ================================================================
   * 真实生成路径共用（AI 助手 / 章节计划 / AI 搭档三处同一口径，
   * 与「测试连接」一致）：端点拼接、返回文本提取、错误人话化。
   * ================================================================ */

  // 生成请求超时：免费接口排队慢，但不能无限挂起让按钮永远「生成中」。
  const AI_REQUEST_TIMEOUT_MS = 180000;

  /* 设定卡上下文选取：新卡在存储里排最前（unshift），只取前 N 张会把
     早期核心设定（主角/世界观）越写越挤出提示词，置顶也白置。按
     置顶 > 标题/别名出现在本章正文或补充要求里（相关）> 类型优先级
     排序，单卡封顶带省略号，预算内装不下的卡明示张数，不硬截一半。
     options: { budgetChars=4000, perCardChars=600, focusText="" } */
  const AI_NOTE_TYPE_ORDER = ["人物", "世界观", "伏笔", "大纲", "地点", "势力"];
  function selectAiNotesContext(notes, options) {
    const opts = options && typeof options === "object" ? options : {};
    const budget = Math.max(200, Math.floor(Number(opts.budgetChars)) || 4000);
    const perCard = Math.max(60, Math.floor(Number(opts.perCardChars)) || 600);
    const focus = toStr(opts.focusText);
    const list = (Array.isArray(notes) ? notes : [])
      .filter(n => n && typeof n === "object" && (toStr(n.title).trim() || toStr(n.content).trim()));
    if (!list.length) return "";
    const relevant = n => {
      if (!focus) return false;
      const names = toStr(n.title).split(/[/／、,，·\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
      const aliasLine = toStr(n.content).match(/别名[:：]([^\n]+)/);
      if (aliasLine) names.push(...aliasLine[1].split(/[/／、,，·\s]+/).map(s => s.trim()).filter(s => s.length >= 2));
      return names.some(name => focus.includes(name));
    };
    const typeRank = n => {
      const i = AI_NOTE_TYPE_ORDER.indexOf(toStr(n.type).trim());
      return i < 0 ? AI_NOTE_TYPE_ORDER.length : i;
    };
    const sorted = list.map((n, i) => ({ n, i }))
      .sort((a, b) =>
        (b.n.pinned ? 1 : 0) - (a.n.pinned ? 1 : 0) ||
        (relevant(b.n) ? 1 : 0) - (relevant(a.n) ? 1 : 0) ||
        typeRank(a.n) - typeRank(b.n) ||
        a.i - b.i)
      .map(x => x.n);
    const lines = [];
    let used = 0, omitted = 0;
    for (const n of sorted) {
      const title = toStr(n.title).trim() || "（无标题）";
      let body = toStr(n.content).trim();
      if (body.length > perCard) body = body.slice(0, perCard).trimEnd() + "…";
      const line = "[" + (toStr(n.type).trim() || "设定") + "] " + title + (body ? "：" + body : "");
      const extra = line.length + (lines.length ? 1 : 0);
      // 预留省略说明的位置，避免说明本身把总长顶过预算
      if (used + extra > budget - 40 && lines.length) { omitted++; continue; }
      if (used + extra > budget) { omitted++; continue; }
      lines.push(line);
      used += extra;
    }
    if (omitted) lines.push("（另有 " + omitted + " 张设定卡因长度上限未附上，不要臆测其内容）");
    return lines.join("\n");
  }

  /** Base URL -> chat completions 端点。用户粘贴完整端点时不重复拼接。 */
  function aiChatUrl(baseUrl) {
    const base = toStr(baseUrl).trim().replace(/\/+$/, "");
    if (!base) return "";
    return /\/chat\/completions$/i.test(base) ? base : base + "/chat/completions";
  }

  /**
   * 从 OpenAI 兼容响应里提取正文。
   * content 可能是字符串，也可能是多段 parts 数组（只拼文本段）；
   * 思考型模型可能只回 reasoning_content——那是思考过程不是正文，
   * 以 reasoningOnly 明示，绝不冒充正文让用户插进稿子。
   * finish_reason=length 表示输出被长度上限截断（truncated）；
   * finish_reason=content_filter 表示被服务商内容过滤拦截（filtered），
   * 即使带回半截正文也不能当完整结果；message.refusal 是模型拒绝
   * 说明（refusal），不是正文；部分服务商 HTTP 200 却带 error 体
   * （apiError），同样不能当成功。
   * @returns {{text:string, finishReason:string, truncated:boolean,
   *   reasoningOnly:boolean, filtered:boolean, refusal:string, apiError:string}}
   */
  function extractAiText(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const message = choice && choice.message && typeof choice.message === "object"
      ? choice.message : {};
    let text = "";
    if (typeof message.content === "string") {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      text = message.content.map(function (part) {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string" &&
          (part.type == null || part.type === "text" || part.type === "output_text")) {
          return part.text;
        }
        return "";
      }).join("");
    }
    text = text.trim();
    const reasoning = toStr(message.reasoning_content || message.reasoning).trim();
    const finishReason = toStr(choice && choice.finish_reason);
    const refusal = toStr(message.refusal).trim();
    let apiError = "";
    const rawError = data && typeof data === "object" ? data.error : null;
    if (typeof rawError === "string") apiError = rawError.trim();
    else if (rawError && typeof rawError === "object") {
      apiError = toStr(rawError.message).trim() || toStr(rawError.code).trim();
    }
    return {
      text,
      finishReason,
      truncated: finishReason === "length",
      reasoningOnly: !text && !!reasoning,
      filtered: finishReason === "content_filter",
      refusal,
      apiError,
    };
  }

  /** 把接口错误格式化成一句人话（标题+说明+建议），原文打码附后。 */
  function formatAiError(input) {
    const c = classifyAiError(input);
    let s = c.title + "：" + c.message + c.suggestion;
    if (c.detail) s += "（接口原文：" + c.detail + "）";
    return s;
  }

  return {
    PROMPT_TEMPLATES,
    getPromptTemplate,
    renderTemplate,
    estimateTokens,
    fitsContext,
    trimContext,
    parseAiChapter,
    cleanAiInsertText,
    aiOriginCheck,
    aiReplaceTarget,
    aiPreserveResultOnFailure,
    styleFingerprint,
    buildStylePrompt,
    AI_PROVIDER_PRESETS,
    classifyAiError,
    buildAiTestRequest,
    aiChatUrl,
    extractAiText,
    formatAiError,
    selectAiNotesContext,
    AI_REQUEST_TIMEOUT_MS,
    TOKEN_ESTIMATE_NOTE,
    MESSAGE_OVERHEAD_TOKENS,
    SHORT_SENTENCE_MAX,
  };
});
