"use strict";
/*
 * 墨间 · 本地校对工具纯函数模块（proofread-tools）
 * 浏览器中挂到 window.MojianProofreadTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage、AI 或任何第三方库；只报告问题，不修改原文。
 *
 * 提供：
 *   proofreadChapter(chapter, options)  校对单章 chapter={title,content}
 *   proofreadNovel(novel, options)      校对全书 novel={chapters:[...]}，跳过 trashed 章节
 *   summarizeIssues(issues)             按 type / severity 计数
 *
 * 问题对象：
 *   { type, severity:'high'|'medium'|'low', chapterIndex, chapterTitle,
 *     index, length, excerpt, message, suggestion }
 *   - index 为 content 中的字符偏移（JS 字符串下标，UTF-16 code unit），可直接
 *     用于 textarea.setSelectionRange(index, index+length) 定位。
 *   - chapterIndex 为章节在 novel.chapters 中的原始下标（trashed 章节被跳过
 *     但不影响其余章节的下标）；单章校对时取 options.chapterIndex，默认 0。
 *   - 重复段落问题另带 relatedChapterIndex / relatedIndex 指向首次出现处。
 *   结果按 severity（high→low）、chapterIndex、index 排序。
 *
 * options：
 *   chapterIndex           单章校对时的问题所属章节下标（默认 0）
 *   checkNumberMixing      中文数字与阿拉伯数字混用提示（默认 true，可关；
 *                          别名 numberMixing）
 *   longParagraphChars     超长段落阈值，非空白字符数（默认 800）
 *   longSentenceChars      无标点停顿的超长句阈值（默认 120）
 *   duplicateParagraphMinChars  重复段落的最小归一化长度（默认 20，防短句复现误报）
 *   includeTrashed         proofreadNovel 是否也校对回收站章节（默认 false）
 *   disabledTypes          要关闭的问题 type 数组
 *
 * 设计取向：保守、低误报。合法叠词（妈妈/看看/渐渐…）、AABB 式（山山水水）、
 * 「？！」「……」「——」等合法用法不报；拿不准的重复只报 low。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianProofreadTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }
  function isHan(ch) { return !!ch && /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(ch); }

  const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

  const DEFAULT_OPTIONS = {
    checkNumberMixing: true,
    longParagraphChars: 800,
    longSentenceChars: 120,
    duplicateParagraphMinChars: 20,
    includeTrashed: false,
  };

  function normalizeOptions(options) {
    const o = options || {};
    const num = (v, dflt) => (Number.isFinite(v) && v > 0 ? v : dflt);
    let checkNumberMixing = DEFAULT_OPTIONS.checkNumberMixing;
    if (o.numberMixing !== undefined) checkNumberMixing = !!o.numberMixing;
    if (o.checkNumberMixing !== undefined) checkNumberMixing = !!o.checkNumberMixing;
    return {
      chapterIndex: Number.isInteger(o.chapterIndex) && o.chapterIndex >= 0 ? o.chapterIndex : 0,
      checkNumberMixing,
      longParagraphChars: num(o.longParagraphChars, DEFAULT_OPTIONS.longParagraphChars),
      longSentenceChars: num(o.longSentenceChars, DEFAULT_OPTIONS.longSentenceChars),
      duplicateParagraphMinChars: num(o.duplicateParagraphMinChars, DEFAULT_OPTIONS.duplicateParagraphMinChars),
      includeTrashed: !!o.includeTrashed,
      disabledTypes: new Set(Array.isArray(o.disabledTypes) ? o.disabledTypes : []),
    };
  }

  /* ================================================================
   * 白名单与词表
   * ================================================================ */

  // 合法叠词（AA 式名词/副词/形容词等）：保守但尽量覆盖小说常用词。
  const REDUPLICATION_WHITELIST = new Set((
    "妈妈 爸爸 爷爷 奶奶 哥哥 姐姐 弟弟 妹妹 叔叔 伯伯 姑姑 舅舅 姨姨 嫂嫂 婶婶 " +
    "公公 婆婆 太太 姥姥 爹爹 娘娘 宝宝 娃娃 宝贝 乖乖 囡囡 猫猫 狗狗 兔兔 猪猪 " +
    "渐渐 慢慢 匆匆 刚刚 明明 偏偏 恰恰 往往 常常 时时 处处 个个 人人 天天 " +
    "年年 日日 夜夜 星星 月月 仅仅 默默 悄悄 静静 暗暗 连连 频频 屡屡 每每 " +
    "迟迟 早早 久久 轻轻 重重 深深 浅浅 高高 低低 大大 小小 长长 短短 远远 " +
    "近近 快快 好好 白白 平平 稳稳 牢牢 紧紧 松松 满满 空空 湿湿 干干 热热 " +
    "冷冷 暖暖 凉凉 香香 甜甜 苦苦 酸酸 辣辣 红红 绿绿 蓝蓝 黑黑 黄黄 灰灰 " +
    "圆圆 方方 扁扁 尖尖 弯弯 直直 斜斜 歪歪 正正 反反 单单 独独 微微 略略 " +
    "稍稍 统统 通通 万万 千千 百百 层层 步步 声声 句句 字字 幕幕 场场 回回 " +
    "次次 遍遍 趟趟 顿顿 家家 户户 条条 件件 样样 种种 事事 山山 水水 花花 " +
    "草草 风风 雨雨 哭哭 笑笑 说说 谈谈 摇摇 晃晃 点点 滴滴 形形 色色 堂堂 " +
    "皇皇 浩浩 荡荡 轰轰 烈烈 战战 兢兢 业业 勤勤 恳恳 彬彬 侃侃 娓娓 源源 " +
    "滚滚 滔滔 汹汹 熊熊 炎炎 昭昭 朗朗 皎皎 灿灿 闪闪 亮亮 晶晶 莹莹 盈盈 " +
    "楚楚 亭亭 栩栩 历历 耿耿 念念 斤斤 津津 井井 生生 活活 亲亲 热热 闹闹 " +
    "清清 密密 麻麻 断断 续续 陆陆 反反 刻刻 分分 秒秒 认认 真真 净净 整整 " +
    "齐齐 慌慌 张张 啼啼 打打 闹闹 进进 出出 来来 回回 上上 下下 前前 后后 " +
    "左左 右右 里里 外外 兴兴 乐乐 安安 健健 康康 忙忙 明明 白白 楚楚 简简 " +
    "单单 容容 易易 辛辛 苦苦 碌碌 漂漂 亮亮 舒舒 服服 方方 便便 仔仔 细细 " +
    "心心 努努 力力 踏踏 实实 本本 分分 老老 实实 规规 矩矩 客客 气气 情情 " +
    "淡淡 温温 柔柔 体体 贴贴 么么 哈哈 呵呵 嘿嘿 嘻嘻 呜呜 啊啊 哇哇 嗯嗯 " +
    "哦哦 呀呀 啦啦 哒哒 咚咚 滴滴 嗡嗡 喵喵 汪汪 咩咩 哞哞 咯咯 嘎嘎 叽叽 " +
    "喳喳 吱吱 咔咔 嚓嚓 哗哗 隆隆 砰砰 啪啪 咕咕 噜噜 呼呼 嘶嘶 沙沙 刷刷 " +
    "咻咻 锵锵 铛铛 铃铃 叮叮 当当 扑扑 通通 怦怦 跳跳 蹦蹦 跑跑 走走 停停 " +
    "看看 想想 听听 读读 写写 画画 唱唱 吃吃 喝喝 睡睡 醒醒 坐坐 站站 躺躺 " +
    "趴趴 爬爬 游游 飞飞 飘飘 摆摆 抖抖 颤颤 谢谢 拜拜 一一 两两 阵阵 丝丝 缕缕 股股 道道 串串 颗颗 粒粒 朵朵 排排 队队"
  ).split(/\s+/).filter(Boolean));

  // AA 式动词：单字动词重叠多为合法（看看/揉揉/擦擦…），按字放行。
  const VERB_CHARS = new Set(
    "看想听走坐站笑哭说谈聊问试尝摸碰找等帮劝哄抱亲拍敲推拉摇晃点挠掐捶踢踩" +
    "蹦跳跑游洗刷梳换挪蹭擦揉捏捡拾拿放抬举搬扛提拎拖拽扯撕咬嚼吞咽舔闻嗅" +
    "眨瞪瞟瞄盯瞧望瞅瞥眯睁闭张合开关锁拴系绑捆解拆装卸堆叠摆排挂贴粘剪裁" +
    "缝补织绣编结扫冲淋浇洒泼倒灌注填塞堵挖埋铲锄耕种收割摘采捕捉抓逮擒握" +
    "攥按压挤剥刮削砍劈剁切剃吹吸呼喊叫嚷吼啸吟唱哼念读背诵讲叙述描绘写画" +
    "涂抹拭翻阅览查检核算数称量测估猜思考虑谋划打算准备安排布置收拾整理清理" +
    "洗涤晾晒烘烤煮炖蒸炒煎炸熬煲焖烧涮烫温热冷冻冰镇腌泡浸漂"
  );

  // AA 式形容词/副词：单字重叠多为合法（轻轻/高高/香香…），按字放行。
  const ADJECTIVE_CHARS = new Set(
    "轻重深浅高低大小长短远近快迟久频连屡每默悄静暗仅单白平稳牢紧松满空湿" +
    "干热冷暖凉香甜苦酸辣红绿蓝黑黄灰圆方扁尖弯直斜歪正反好早晚渐慢匆刚" +
    "明偏恰往常时处微略稍统通万千百层步声句字幕场回次遍趟顿家户条条件样" +
    "种事山水花草风雨堂皇浩荡轰烈战兢业勤恳彬侃娓源滚滔汹熊炎昭朗皎灿闪" +
    "亮晶莹盈楚亭栩历耿念斤津井生生活亲热闹清密麻断续陆反刻分秒认真干净" +
    "整齐慌张啼闹进出来回上下前后左右里外兴快乐安健康忙明白清楚简单容易" +
    "辛苦碌漂亮舒服方便仔细小心努力踏实本分老实规矩客气热情淡温柔体贴"
  );

  // 量词/时间词重叠多为合法（个个/天天/回回…），按字放行。
  const QUANTIFIER_CHARS = new Set("个只条张把件双对群堆片块根支本册页章回次遍趟顿场幕句字声步层样种户家村年天日夜月星颗粒朵道排队串阵丝缕股行列");

  // 代词/虚词重叠几乎必是笔误（的的/他他/是是…），报 medium。
  const FUNCTION_CHARS = new Set(
    "的了是我你他她它这那在有和与及就都也还又再把被让给对从到为以之而但却" +
    "若或不没很太更最已将要会能可应须得地着过吗呢吧谁哪怎为何们"
  );

  // 语气/拟声字可合法连写三字以上（哈哈哈/啊啊啊/咚咚咚…）。
  const EXPRESSIVE_CHARS = new Set("哈呵嘿嘻呜啊哇嗯哦呀啦哒咚滴嗡喵汪咩哞咯嘎叽喳吱咔嚓哗轰隆砰啪咕噜呼嘶沙刷咻锵铛铃叮当扑通怦");

  // AABB 合法成语/短语（含虚词字，绕过上面的虚词判定，如卿卿我我）。
  const AABB_WHITELIST = new Set([
    "是是非非", "卿卿我我", "你你我我", "生生世世", "世世代代", "子子孙孙",
    "祖祖辈辈", "父父子子", "君君臣臣", "山山水水", "花花草草", "风风雨雨",
    "日日夜夜", "家家户户", "明明白白", "认认真真", "干干净净", "整整齐齐",
    "匆匆忙忙", "慌慌张张", "哭哭啼啼", "说说笑笑", "打打闹闹", "进进出出",
    "来来回回", "上上下下", "前前后后", "左左右右", "里里外外", "高高兴兴",
    "快快乐乐", "平平安安", "健健康康", "热热闹闹", "冷冷清清", "密密麻麻",
    "断断续续", "陆陆续续", "反反复复", "时时刻刻", "分分秒秒", "点点滴滴",
    "星星点点", "形形色色", "层层叠叠", "重重叠叠", "浩浩荡荡", "轰轰烈烈",
    "战战兢兢", "兢兢业业", "勤勤恳恳", "堂堂正正", "清清楚楚", "简简单单",
    "容容易易", "辛辛苦苦", "忙忙碌碌", "漂漂亮亮", "舒舒服服", "方方便便",
    "仔仔细细", "小小心心", "努努力力", "踏踏实实", "本本分分", "老老实实",
    "规规矩矩", "客客气气", "热热情情", "冷冷淡淡", "温温柔柔", "体体贴贴",
    "大大方方", "婆婆妈妈", "活活泼泼", "可可爱爱", "亲亲热热",
  ]);

  // ABAB 重复中几乎必是笔误的词（代词/连词/副词等）。
  const REPEATED_WORD_SUSPECTS = new Set([
    "我们", "你们", "他们", "她们", "它们", "自己", "然后", "但是", "因为",
    "所以", "如果", "虽然", "而且", "或者", "还是", "已经", "正在", "这个",
    "那个", "这里", "那里", "什么", "怎么", "这样", "那样", "之后", "之前",
    "现在", "今天", "明天", "昨天", "刚才", "突然", "于是", "因此", "然而",
    "不过", "只是", "就是", "需要", "觉得", "认为", "希望", "开始", "继续",
    "曾经", "将要", "马上", "立刻", "忽然",
  ]);

  // ABAB 合法重叠/强调/应答（非常非常/真的真的/谢谢谢谢/知道知道…），不报。
  const REPEATED_WORD_WHITELIST = new Set([
    "非常", "特别", "真的", "对的", "是的", "好的", "行的", "可以", "谢谢",
    "知道", "明白", "清楚", "简单", "容易", "高兴", "开心", "快乐", "喜欢",
    "漂亮", "干净", "整齐", "热闹", "安静", "舒服", "方便", "重要", "努力",
    "认真", "仔细", "小心", "一定", "千万", "绝对", "实在", "好像", "大概",
    "也许", "可能", "应该", "没事", "对不起", "辛苦", "幸福", "难过", "伤心",
    "生气", "着急", "担心", "害怕", "紧张", "兴奋", "激动", "感动", "满意",
    "失望", "惊喜", "意外", "奇怪", "有趣", "无聊", "麻烦", "困难", "复杂",
    "勇敢", "坚强", "温柔", "体贴", "大方", "小气", "老师", "妈妈", "爸爸",
    "哥哥", "姐姐", "弟弟", "妹妹", "爷爷", "奶奶", "叔叔", "阿姨", "先生",
    "小姐", "同学", "朋友", "老板", "师父", "师傅", "徒弟", "孩子", "宝贝",
    "乖乖", "亲爱", "走吧", "来吧", "去吧", "好吧", "行吧", "算了", "罢了",
    "够了", "好了", "行了", "是啊", "对啊", "好啊", "走了", "来了", "去了",
    "到了",
  ]);

  /* ================================================================
   * 基础工具
   * ================================================================ */

  function excerptAround(content, index, length) {
    const start = Math.max(0, index - 14);
    const end = Math.min(content.length, index + Math.max(length || 0, 1) + 14);
    let s = content.slice(start, end).replace(/\s+/g, " ").trim();
    if (start > 0) s = "…" + s;
    if (end < content.length) s += "…";
    return s;
  }

  function makeIssue(meta, type, severity, index, length, message, suggestion, extra) {
    const issue = {
      type,
      severity,
      chapterIndex: meta.chapterIndex,
      chapterTitle: meta.chapterTitle,
      index,
      length: length || 1,
      excerpt: excerptAround(meta.content, index, length || 1),
      message,
      suggestion: suggestion || "",
    };
    if (extra) Object.assign(issue, extra);
    return issue;
  }

  function sortIssues(issues) {
    return issues.sort((a, b) =>
      (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]) ||
      (a.chapterIndex - b.chapterIndex) ||
      (a.index - b.index) ||
      (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  }

  // 按行切段（网文一段一行），保留每段在 content 中的起始偏移。
  function splitParagraphs(content) {
    const paras = [];
    const re = /[^\n]+/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      const raw = m[0];
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const lead = raw.length - raw.trimStart().length;
      paras.push({ text: trimmed, index: m.index + lead, rawLength: raw.trimEnd().length - lead });
    }
    return paras;
  }

  function normalizeParagraph(text) {
    return toStr(text)
      .toLowerCase()
      .replace(/[\s，。！？；：、…—·“”‘’「」『』《》【】（）()\[\]{}<>〈〉"'.,!?;:~～\-]/g, "");
  }

  /* ================================================================
   * 1. 重复字 / 重复词组
   * ================================================================ */

  function isWhitelistedAA(content, i, ch) {
    const pair = ch + ch;
    if (REDUPLICATION_WHITELIST.has(pair)) return true;
    if (VERB_CHARS.has(ch) || ADJECTIVE_CHARS.has(ch) || QUANTIFIER_CHARS.has(ch)) return true;
    // AABB 式：山山水水 / 风风雨雨（前后紧邻另一组叠字，且不含虚词字）
    const prev2 = content.slice(i - 2, i);
    const next2 = content.slice(i + 2, i + 4);
    if (AABB_WHITELIST.has(prev2 + pair) || AABB_WHITELIST.has(pair + next2)) return true;
    const isAABBPartner = (s) =>
      s.length === 2 && s[0] === s[1] && s[0] !== ch && isHan(s[0]) && !FUNCTION_CHARS.has(s[0]);
    if (!FUNCTION_CHARS.has(ch) && (isAABBPartner(prev2) || isAABBPartner(next2))) return true;
    // 语境例外：不了了之 / 过过瘾
    if (pair === "了了" && content[i - 1] === "不") return true;
    if (pair === "过过" && content[i + 2] === "瘾") return true;
    return false;
  }

  function checkRepeatedChars(meta, issues) {
    const s = meta.content;
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (!isHan(ch)) { i++; continue; }
      let j = i + 1;
      while (j < s.length && s[j] === ch) j++;
      const run = j - i;
      if (run >= 2) {
        if (run >= 3) {
          const legitQuadruple = run === 4 && isWhitelistedAA(s, i, ch);
          if (!EXPRESSIVE_CHARS.has(ch) && !legitQuadruple) {
            issues.push(makeIssue(meta, "repeated-character", "medium", i, run,
              "汉字「" + ch + "」连续重复 " + run + " 次，疑似笔误。",
              "检查是否为误打，保留一个「" + ch + "」或改用合法叠词。"));
          }
        } else if (!isWhitelistedAA(s, i, ch)) {
          const severity = FUNCTION_CHARS.has(ch) ? "medium" : "low";
          issues.push(makeIssue(meta, "repeated-character", severity, i, 2,
            "连续重复汉字「" + ch + ch + "」，疑似笔误。",
            "如非有意叠词，删去一个「" + ch + "」。"));
        }
      }
      i = j;
    }
  }

  function checkRepeatedWords(meta, issues) {
    const s = meta.content;
    let i = 0;
    while (i + 3 < s.length) {
      const a = s[i], b = s[i + 1];
      if (isHan(a) && isHan(b) && a !== b && s[i + 2] === a && s[i + 3] === b) {
        const word = a + b;
        const whitelisted =
          a === "一" ||                       // 一闪一闪/一步一步
          REPEATED_WORD_WHITELIST.has(word) ||
          b === "了" ||                       // 走了走了/算了算了：口语强调
          b === "吧" || b === "啊" || b === "呀" || // 走吧走吧/是啊是啊
          REDUPLICATION_WHITELIST.has(word);
        if (!whitelisted) {
          const suspect = REPEATED_WORD_SUSPECTS.has(word) ||
            FUNCTION_CHARS.has(a) || FUNCTION_CHARS.has(b);
          issues.push(makeIssue(meta, "repeated-word", suspect ? "medium" : "low", i, 4,
            "词组「" + word + "」连续重复（" + word + word + "），疑似笔误。",
            suspect ? "删去一处「" + word + "」。" : "如非有意强调，删去一处「" + word + "」。"));
          i += 4;
          continue;
        }
      }
      i++;
    }
  }

  /* ================================================================
   * 2. 标点连用 / 混用 / 空格 / 省略号 / 破折号
   * ================================================================ */

  function checkPunctuation(meta, issues) {
    const s = meta.content;
    let m;

    // 省略号不规范：... / 。。。（3 个以上句号）/ ．． / 多于两个 …。
    // 先收集区间，后面的标点连用检查跳过这些区间，避免重复报告。
    const ellipsisRanges = [];
    const ellipsisRe = /\.{2,}|。{3,}|．{2,}|…{3,}|(?:…\.)+|(?:\.…)+/g;
    while ((m = ellipsisRe.exec(s)) !== null) {
      ellipsisRanges.push([m.index, m.index + m[0].length]);
      issues.push(makeIssue(meta, "ellipsis", "medium", m.index, m[0].length,
        "省略号写法不规范：「" + m[0] + "」。",
        "中文省略号应写作「……」（两个三连点）。"));
    }
    const inEllipsis = (idx) => ellipsisRanges.some(([a, b]) => idx >= a && idx < b);

    // 破折号误用：--（整行分隔线除外）
    const dashRe = /-{2,}/g;
    while ((m = dashRe.exec(s)) !== null) {
      const lineStart = s.lastIndexOf("\n", m.index - 1) + 1;
      let lineEnd = s.indexOf("\n", m.index);
      if (lineEnd < 0) lineEnd = s.length;
      if (/^[\s\-—–_=~·*]+$/.test(s.slice(lineStart, lineEnd))) continue; // 分隔线
      issues.push(makeIssue(meta, "dash", "medium", m.index, m[0].length,
        "破折号误用：「" + m[0] + "」。",
        "中文破折号应写作「——」。"));
    }

    // 标点连用：。。/，，/、、/；；/：： 及 。，/，。 等混排
    // （？！、！？、……、—— 合法，不在此列）
    const dupRe = /[，。、；：]{2,}/g;
    while ((m = dupRe.exec(s)) !== null) {
      if (inEllipsis(m.index)) continue;
      issues.push(makeIssue(meta, "punctuation-duplicate", "medium", m.index, m[0].length,
        "标点连用：「" + m[0] + "」。",
        "只保留一个标点。"));
    }

    // 过量感叹/疑问：！！！/？？？（！！、？？、？！、！？ 视为合法强调，不报）
    const excessRe = /[！？]{3,}/g;
    while ((m = excessRe.exec(s)) !== null) {
      issues.push(makeIssue(meta, "punctuation-excessive", "low", m.index, m[0].length,
        "感叹/疑问号连用过量：「" + m[0] + "」。",
        "建议收敛为一个，或至多「？！」。"));
    }

    // 中英文标点混用：中文语境中出现英文 , . ; : ? !
    // 小数（3.14）、千分位（1,000）、时间（12:30）及纯英文句不报。
    const asciiPunctRe = /[.,;:?!]+/g;
    while ((m = asciiPunctRe.exec(s)) !== null) {
      const run = m[0];
      if (inEllipsis(m.index)) continue; // ... 已按省略号报告
      const prev = s[m.index - 1] || "";
      const next = s[m.index + run.length] || "";
      if (run.length === 1 && /\d/.test(prev) && /\d/.test(next)) continue;
      if (!isHan(prev) && !isHan(next)) continue; // 纯英文语境
      const suggestionMap = { ",": "，", ".": "。", ";": "；", ":": "：", "?": "？", "!": "！" };
      const suggestion = run.split("").map((c) => suggestionMap[c] || c).join("");
      issues.push(makeIssue(meta, "punctuation-mixed", "medium", m.index, run.length,
        "中文句中混用英文标点：「" + run + "」。",
        "改用中文标点「" + suggestion + "」。"));
    }

    // 标点前空格（段首缩进后直接跟标点的不在此列）
    const spaceRe = /[ \t　]+(?=[，。！？；：、…—”’」』》])/g;
    while ((m = spaceRe.exec(s)) !== null) {
      const lineStart = s.lastIndexOf("\n", m.index - 1) + 1;
      if (/^[ \t　]*$/.test(s.slice(lineStart, m.index))) continue; // 段首缩进
      const punct = s[m.index + m[0].length];
      issues.push(makeIssue(meta, "punctuation-space", "low", m.index, m[0].length + 1,
        "标点「" + punct + "」前有多余空格。",
        "删去标点前的空格。"));
    }
  }

  /* ================================================================
   * 3. 引号 / 书名号配对
   * ================================================================ */

  const QUOTE_PAIRS = { "“": "”", "‘": "’", "《": "》", "「": "」", "『": "』" };
  const QUOTE_CLOSERS = {};
  for (const open of Object.keys(QUOTE_PAIRS)) QUOTE_CLOSERS[QUOTE_PAIRS[open]] = open;

  function checkQuotes(meta, issues) {
    const s = meta.content;
    const stack = []; // {open, index}
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (QUOTE_PAIRS[ch]) {
        // 多段引文惯例：段首重复开引号表示续引，不算新的未闭合。
        const lineStart = s.lastIndexOf("\n", i - 1) + 1;
        const atParaStart = /^[ \t　]*$/.test(s.slice(lineStart, i));
        if (atParaStart && stack.some((e) => e.open === ch)) continue;
        stack.push({ open: ch, index: i });
      } else if (QUOTE_CLOSERS[ch]) {
        // 英文缩写中的 ’（don't）不算中文引号
        if (ch === "’" && /[A-Za-z]/.test(s[i - 1] || "") && /[A-Za-z]/.test(s[i + 1] || "")) continue;
        const open = QUOTE_CLOSERS[ch];
        let pos = -1;
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].open === open) { pos = k; break; }
        }
        if (pos < 0) {
          issues.push(makeIssue(meta, "unmatched-quote", "medium", i, 1,
            "多余的闭合符号「" + ch + "」，找不到对应的「" + open + "」。",
            "删去「" + ch + "」，或在前面补上「" + open + "」。"));
        } else {
          // 闭合外层时内层仍未闭合：逐个报告内层未闭合
          for (let k = stack.length - 1; k > pos; k--) {
            const e = stack[k];
            issues.push(makeIssue(meta, "unclosed-quote", "high", e.index, 1,
              "「" + e.open + "」未闭合，缺少对应的「" + QUOTE_PAIRS[e.open] + "」。",
              "在引文结束处补上「" + QUOTE_PAIRS[e.open] + "」。"));
          }
          stack.length = pos; // 弹出匹配项及其内层
        }
      }
    }
    for (const e of stack) {
      issues.push(makeIssue(meta, "unclosed-quote", "high", e.index, 1,
        "「" + e.open + "」未闭合，缺少对应的「" + QUOTE_PAIRS[e.open] + "」。",
        "在引文结束处补上「" + QUOTE_PAIRS[e.open] + "」。"));
    }
  }

  /* ================================================================
   * 4. 重复段落（归一化后相同；跨章由 proofreadNovel 统一收集）
   * ================================================================ */

  function checkDuplicateParagraphs(entries, opts, issues) {
    // entries: [{meta, paras:[{text,index,rawLength}]}]
    const seen = new Map(); // normalized -> {meta, para}
    for (const { meta, paras } of entries) {
      for (const para of paras) {
        const norm = normalizeParagraph(para.text);
        if (norm.length < opts.duplicateParagraphMinChars) continue;
        const first = seen.get(norm);
        if (first) {
          const sameChapter = first.meta.chapterIndex === meta.chapterIndex;
          issues.push(makeIssue(meta, "duplicate-paragraph", "medium", para.index, para.rawLength,
            "段落与" + (sameChapter
              ? "本章第 " + first.para.index + " 字处"
              : "第 " + (first.meta.chapterIndex + 1) + " 章《" + first.meta.chapterTitle + "》第 " + first.para.index + " 字处") +
              "的段落重复（忽略空白与标点后完全相同）。",
            "如非有意复现，删去或改写其中一处。",
            { relatedChapterIndex: first.meta.chapterIndex, relatedIndex: first.para.index }));
        } else {
          seen.set(norm, { meta, para });
        }
      }
    }
  }

  /* ================================================================
   * 5. 残留标记
   * ================================================================ */

  const PLACEHOLDER_PATTERNS = [
    { re: /\{\{[^{}]*\}\}/g, severity: "high", label: "模板占位符" },
    { re: /【待定】|\[待定\]|（待定）|\(待定\)/g, severity: "high", label: "待定标记" },
    { re: /待补充|待完善|待填写|待添加/g, severity: "high", label: "待补充标记" },
    { re: /\bTODO\b|\bFIXME\b/gi, severity: "high", label: "TODO 标记" },
    { re: /\bTBD\b/g, severity: "high", label: "TBD 标记" },
    { re: /\bX{3,}\b/gi, severity: "medium", label: "XXX 占位" },
    { re: /\blorem(?:\s+ipsum)?\b/gi, severity: "medium", label: "lorem 占位文本" },
  ];

  function checkPlaceholders(meta, issues) {
    const s = meta.content;
    for (const { re, severity, label } of PLACEHOLDER_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s)) !== null) {
        issues.push(makeIssue(meta, "placeholder", severity, m.index, m[0].length,
          "残留" + label + "：「" + m[0] + "」。",
          "发布前补写正文并删去标记。"));
        if (m[0].length === 0) re.lastIndex++;
      }
    }
  }

  /* ================================================================
   * 6. 超长段落 / 超长句（无标点停顿）
   * ================================================================ */

  function checkLongParagraphs(meta, paras, opts, issues) {
    for (const para of paras) {
      const chars = para.text.replace(/\s/g, "").length;
      if (chars > opts.longParagraphChars) {
        issues.push(makeIssue(meta, "long-paragraph", "low", para.index, para.rawLength,
          "段落过长（" + chars + " 字，超过 " + opts.longParagraphChars + " 字）。",
          "在场景或语气转折处分段。"));
      }
    }
  }

  function checkLongSentences(meta, opts, issues) {
    const s = meta.content;
    // 无标点停顿的连续片段：以各类标点/空白/换行切分
    const re = /[^\s，。！？；：、…—·“”‘’「」『』《》【】（）()\[\]{}<>〈〉"'.,!?;:~～\-]+/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (m[0].length > opts.longSentenceChars) {
        issues.push(makeIssue(meta, "long-sentence", "low", m.index, m[0].length,
          "句子过长且无标点停顿（连续 " + m[0].length + " 字，超过 " + opts.longSentenceChars + " 字）。",
          "加入逗号停顿或拆成短句。"));
      }
    }
  }

  /* ================================================================
   * 7. 数字格式混用（low，可选开关）
   * ================================================================ */

  // 保守识别中文数字：序数（第三）、数字+量词（三天/五个/两百元）、
  // 两位以上数字串（三十/一百）。「一下/一起/万一」等不算。
  const CHINESE_NUMBER_RE =
    /第[零一二三四五六七八九十百千万]+|[零一二三四五六七八九十百千万亿两]+[个天年月日岁次回遍趟元块毛角里米斤克秒分时周]|[一二三四五六七八九]十[一二三四五六七八九]?|[一二三四五六七八九]百[一二三四五六七八九十]*/;
  const CHINESE_NUMBER_IDIOMS = new Set(["万一", "千万", "十万", "百万"]);

  function checkNumberMixing(meta, opts, issues) {
    if (!opts.checkNumberMixing) return;
    const s = meta.content;
    const arabic = /\d+/.exec(s);
    if (!arabic) return;
    let chinese = null;
    const re = new RegExp(CHINESE_NUMBER_RE.source, "g");
    let m;
    while ((m = re.exec(s)) !== null) {
      if (CHINESE_NUMBER_IDIOMS.has(m[0])) continue;
      chinese = m;
      break;
    }
    if (!chinese) return;
    const atArabic = arabic.index > chinese.index;
    const index = atArabic ? arabic.index : chinese.index;
    const length = atArabic ? arabic[0].length : chinese[0].length;
    issues.push(makeIssue(meta, "number-mixing", "low", index, length,
      "本章同时使用中文数字（如「" + chinese[0] + "」）与阿拉伯数字（如「" + arabic[0] + "」）。",
      "如非有意区分（如年份用阿拉伯、数量用中文），建议统一数字格式；可在设置中关闭此项。"));
  }

  /* ================================================================
   * 主入口
   * ================================================================ */

  function chapterMeta(chapter, chapterIndex) {
    const ch = typeof chapter === "string" ? { title: "", content: chapter } : (chapter || {});
    return {
      chapterIndex,
      chapterTitle: toStr(ch.title),
      content: toStr(ch.content),
    };
  }

  function proofreadChapterInternal(chapter, opts, chapterIndex, skipDuplicateParagraphs) {
    const meta = chapterMeta(chapter, chapterIndex);
    const issues = [];
    if (!meta.content) return { meta, issues, paras: [] };
    const paras = splitParagraphs(meta.content);
    checkRepeatedChars(meta, issues);
    checkRepeatedWords(meta, issues);
    checkPunctuation(meta, issues);
    checkQuotes(meta, issues);
    if (!skipDuplicateParagraphs) {
      checkDuplicateParagraphs([{ meta, paras }], opts, issues);
    }
    checkPlaceholders(meta, issues);
    checkLongParagraphs(meta, paras, opts, issues);
    checkLongSentences(meta, opts, issues);
    checkNumberMixing(meta, opts, issues);
    return { meta, issues, paras };
  }

  function finalize(issues, opts) {
    const filtered = opts.disabledTypes.size
      ? issues.filter((i) => !opts.disabledTypes.has(i.type))
      : issues;
    return sortIssues(filtered);
  }

  /**
   * 校对单章。
   * @param {{title?:string, content?:string}|string} chapter
   * @param {object} [options] 见文件头说明
   * @returns {Array<object>} 问题数组，按 severity 与位置排序
   */
  function proofreadChapter(chapter, options) {
    const opts = normalizeOptions(options);
    const { issues } = proofreadChapterInternal(chapter, opts, opts.chapterIndex, false);
    return finalize(issues, opts);
  }

  /**
   * 校对全书：跳过 trashed 章节（options.includeTrashed 可关），
   * 重复段落跨章检测；chapterIndex 为原始下标。
   * @param {{chapters?:Array<object>}|Array<object>} novel
   * @param {object} [options]
   * @returns {Array<object>}
   */
  function proofreadNovel(novel, options) {
    const opts = normalizeOptions(options);
    const chapters = Array.isArray(novel)
      ? novel
      : (novel && Array.isArray(novel.chapters) ? novel.chapters : []);
    const issues = [];
    const entries = [];
    chapters.forEach((chapter, i) => {
      if (!opts.includeTrashed && chapter && chapter.trashed) return;
      const r = proofreadChapterInternal(chapter, opts, i, true);
      issues.push(...r.issues);
      entries.push({ meta: r.meta, paras: r.paras });
    });
    checkDuplicateParagraphs(entries, opts, issues);
    return finalize(issues, opts);
  }

  /**
   * 汇总问题计数。
   * @param {Array<object>} issues
   * @returns {{total:number, byType:Object<string,number>,
   *            bySeverity:{high:number, medium:number, low:number}}}
   */
  function summarizeIssues(issues) {
    const list = Array.isArray(issues) ? issues : [];
    const byType = {};
    const bySeverity = { high: 0, medium: 0, low: 0 };
    for (const issue of list) {
      if (!issue) continue;
      if (issue.type) byType[issue.type] = (byType[issue.type] || 0) + 1;
      if (Object.prototype.hasOwnProperty.call(bySeverity, issue.severity)) {
        bySeverity[issue.severity]++;
      }
    }
    return { total: list.filter(Boolean).length, byType, bySeverity };
  }

  return {
    proofreadChapter,
    proofreadNovel,
    summarizeIssues,
    DEFAULT_OPTIONS,
    REDUPLICATION_WHITELIST: Array.from(REDUPLICATION_WHITELIST),
  };
});
