"use strict";
/*
 * 墨间 · 黄金三章体检 / 我的错别字词典 / 稿费与完结测算纯函数模块（golden-tools）
 * 浏览器中挂到 window.MojianGoldenTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络 / 其它 *-tools。所有函数只读入参，
 * 不修改入参（返回的都是新对象 / 新数组）；非法入参一律容忍，不抛错。
 * 文案为简体中文。
 *
 * 约定（与 app 其它模块一致）：
 * - 入参 novel = { title?, intro?（也认 description / synopsis）, chapters:
 *   [{ id?, title, content, trashed? }], notes?: [{ type, title, content }] }，
 *   也容忍直接传 chapters 数组。人物卡 = notes 中 type 为「人物」的设定卡，
 *   标题即人名（可带「主角：」前缀 / 括号说明 / 「人物卡」等后缀），卡内
 *   「别名：甲、乙」一行可登记别名；也认 novel.protagonist / mainCharacter /
 *   characters / cards 与 options.protagonistName(s)。
 * - 已删章节 = chapter.trashed 为真值，一律排除（回收站跳过）；chapterIndex
 *   始终是原 chapters 数组下标，方便 UI 跳章定位。
 * - 字数口径与 core.wordCount 一致：去掉全部空白后的字符数。
 *
 * API：
 * goldenThreeCheck(novel, options?) 黄金三章体检（规则评分，非 AI 判断）
 * parseTypoDictionary(text) 解析「错形=正形」对照表
 * scanTypoDictionary(novel, entries) 全书扫描错形
 * fixTypoDictionary(chapterText, entries) 单章一键修复
 * royaltyEstimate(novel, params?) 稿费与完结测算
 * goldenText(result, novelTitle?) 黄金三章报告纯文本
 * 附带导出：HOOK_WORDS / CONFLICT_WORDS / SETTING_WORDS / DEFAULT_OPTIONS
 *
 * ---- 1. goldenThreeCheck 口径（固定满分 100，缺章如实标注、不缩水换算）----
 * 这是「信号词 + 位置 + 体量」的启发式规则体检，只核对可量化的开局信号，
 * 不评价文笔与剧情好坏，更不假装 AI 判断；detail 里会写清命中了什么信号。
 * 权重：书名 8 / 简介 12 / 第一章开头钩子 16 / 对话出现时机 8 /
 *       主角出场 12 / 三章章末钩子各 6（共 18）/ 信息倾倒 8 /
 *       冲突与卖点信号 10 / 单章体量 8。合计 100。
 * 每项 { key, label, score, maxScore, status, detail, suggestion, chapterIndex? }，
 * status 按得分率：>= 0.75 pass，>= 0.4 warn，否则 fail；无法判断为 na
 * （score 记 0、满分仍计入 100，并在 detail 说明原因，如缺章 / 无人物卡
 * 且近似识别失败）。总分 score = 各项得分之和（0-100），另给
 * applicableMax（非 na 项满分和）与 normalizedScore（按 applicableMax 折算）
 * 供 UI 参考；等级 grade 按总分：>=85 优秀 / >=70 良好 / >=55 及格 /
 * >=40 偏弱 / <40 危险（慢热标红）。suggestions 汇总 warn/fail 项建议，
 * fail 在前、去重。
 * 各项阈值：
 * - 书名：长度（去空白）4-15 字最优，2-3 / 16-20 次之，1 / 21-30 偏弱，
 *   0 / >30 差（占 5 分）；可读性占 3 分：标点符号占比 <= 20%、无连续
 *   重复字刷屏、无生僻控制符时满分，逐项扣分。
 * - 简介：长度 50-300 字最优，30-49 / 301-500 次之，<30 / >500 偏弱，
 *   空为 0（占 6 分）；钩子词（HOOK_WORDS）命中不同词 >=3 个满分、
 *   2 个 4 分、1 个 2 分，问号/感叹号可补 1 分（上限 6 分）。
 * - 开头钩子：第一章前 options.openingChars（默认 300）字内按五类信号计：
 *   冲突 / 悬念 / 对话 / 危险动作 / 异常反转。命中类别 0=0 分、1=6、
 *   2=10、3=13、>=4=16。纯景物慢热开篇通常 0-6 分，会被标红。
 * - 对话时机：第一章首个对话引号（“「『"）位置占本章字数比例：
 *   <=10% 满分，<=25% 6 分，<=50% 4 分，<=80% 2 分，更晚 1 分，
 *   全章无对话 0 分。
 * - 主角出场：人物卡主角名（或别名）在前三章首现位置。第一章前 300 字
 *   或前 10% 内满分，第一章前 30% 内 10 分，第一章内 7 分，第二章
 *   4 分，第三章 2 分，前三章未出现 0 分。无人物卡时用高频人名近似
 *   （「X说/道/问…」归属 + 常见姓氏开头的 2-3 字高频串，出现 >=3 次），
 *   近似结果在 detail 明示且得分封顶 9 分；近似也失败则 na。
 * - 章末钩子（逐章）：末段（最后一段与末尾 200 字取并集）信号类别：
 *   悬念词 / 疑问感叹省略号 / 对话收尾 / 突发转折词。>=3 类 6 分、
 *   2 类 4 分、1 类 2 分、0 类 0 分；缺章为 na 并标注缺第几章。
 * - 信息倾倒：前三章设定词（SETTING_WORDS）密度（次/千字）<=5 满分档、
 *   <=10 / <=20 递减、>20 差（占 4 分）；长段落（>300 字）字数占比
 *   <=10% 满分档、<=25% / <=40% 递减、>40% 差（占 4 分）。
 *   前三章总字数 <300 时样本太小，密度照算但 detail 明示仅供参考。
 * - 冲突与卖点：简介 + 前三章中 CONFLICT_WORDS 不同词命中数：
 *   >=8 满分、6-7 得 8、4-5 得 6、2-3 得 4、1 得 2、0 得 0。
 * - 单章体量：每章字数在 options.chapterWordRange（默认 1800-3500）
 *   内记 1，1200-1799 / 3501-4500 记 0.7，800-1199 / 4501-6000 记 0.4，
 *   有字但更偏记 0.2，空章/缺章记 0；三章平均后折算到 8 分。
 * options: { protagonistName, protagonistNames, openingChars = 300,
 *   chapterWordRange = [1800, 3500], extraHookWords, extraConflictWords }。
 * 返回 { title, score, totalScore（同 score）, maxScore: 100, grade,
 *   gradeLabel, items, suggestions, summary, disclaimer }；summary 含
 *   chapterCount / checkedChapterCount / missingChapters / firstThreeWords /
 *   passCount / warnCount / failCount / naCount / protagonistName /
 *   protagonistSource / firstDialogueRatio 等。
 *
 * ---- 2. 错别字词典 ----
 * parseTypoDictionary(text)：每行一条「错形=正形」，分隔符认 = ＝ : ：
 * （取第一个分隔符），容忍空行与 # / ＃ 注释行、首尾空白与包裹引号。
 * 无分隔符 / 错形或正形为空 / 错形与正形相同记入 errors
 * [{ line, reason, text }]（line 为 1 起行号）；重复错形后者覆盖前者，
 * 并记入 conflicts [{ line, wrong, previousRight, right, reason }]，
 * entries 保持首次出现顺序。text 也可传字符串数组；非法入参返回空表。
 * scanTypoDictionary(novel, entries)：entries 可传 parse 结果、entries
 * 数组或词典文本。全书（未删章节）左到右单趟扫描：同一位置长词优先
 * （长错形遮盖其内部的短错形，不重复计数）；正形作为保护词参与匹配，
 * 正形出现处不误报其内部的短错形（同长同位时错形优先，保证 A→B、B→C
 * 这类链式词条里 B 仍能被检出）。返回 { entries: [{ wrong, right,
 * totalCount, chapters: [{ chapterIndex, chapterTitle, count }] }]（按
 * totalCount 降序、并列按词典顺序，零次也列出）, summary }。
 * fixTypoDictionary(chapterText, entries)：同一套遮盖规则单趟替换，
 * 替换结果不再回扫（不链式二次替换）；返回 { text, replacements（次数）,
 * details: [{ wrong, right, count }] }。全书修复由 UI 逐章调用并存快照。
 *
 * ---- 3. royaltyEstimate 口径 ----
 * params: { pricePerThousand（千字单价，元）, dailyWords（日更字数）,
 *   targetTotalWords（目标总字数）, fullAttendanceMonthly（全勤月奖，可选）,
 *   monthlyIncomeGoal（月入目标，可选）, today / startDate（可注入
 *   'YYYY-MM-DD' / Date / 时间戳） }。
 * 当前字数 = 未删章节字数和。已挣稿费 = 当前字数/1000*单价；完结总稿费
 * 按 max(目标, 当前) 计算（目标小于当前时明示）；剩余天数 =
 * ceil(剩余字数/日更)，完结日期 = 测算日 + 剩余天数；月收入 =
 * 日更*30/1000*单价 + 全勤（按每月 30 天估算）；达到月入目标所需日更 =
 * ceil(max(0, 目标-全勤)*1000/(单价*30))。today 为测算日，startDate 为
 * 开书日：两者都给时另算已连载天数与实际日均；只给 startDate 时以它为
 * 测算基准日。缺省/非法参数不臆测：单价/日更缺省按 0、目标缺省按当前
 * 字数、全勤缺省 0、月入目标缺省为 null，全部写入 assumptions 明示；
 * 日更为 0 时剩余天数/完结日期为 null，单价为 0 时所需日更为 null。
 * 金额保留 2 位小数。返回字段见函数内组装，另带 params 回显与 summary。
 *
 * ---- 4. goldenText ----
 * goldenText(result, novelTitle?)：黄金三章报告纯文本（总分/等级/逐项
 * 状态与建议/改进汇总/规则说明），换行结尾可直接复制；非法入参返回
 * 占位文本，不抛错。novelTitle 可传字符串或 { title }。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianGoldenTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================= 通用小工具 ================= */

  function asText(v) {
    if (v == null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    return "";
  }
  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function oneLine(s) { return asText(s).replace(/\s+/g, " ").trim(); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function round2(n) { return Math.round(n * 100) / 100; }
  function round4(n) { return Math.round(n * 10000) / 10000; }
  // 与 core.js 一致的字数口径：去全部空白后计字符。
  function wordCount(text) { return asText(text).replace(/\s/g, "").length; }
  function compact(text) { return asText(text).replace(/\s/g, ""); }
  function clampNum(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function countOccurrences(text, word) {
    if (!word) return 0;
    let n = 0, i = 0;
    while ((i = text.indexOf(word, i)) !== -1) { n++; i += word.length; }
    return n;
  }
  // 命中词表中的不同词（保持词表顺序），返回词数组。
  function hitWords(text, words) {
    const out = [];
    for (const w of words) if (w && text.indexOf(w) !== -1) out.push(w);
    return out;
  }
  function paragraphsOf(content) {
    return asText(content).split(/\r\n|\r|\n/)
      .map((p) => p.trim()).filter((p) => p.length > 0);
  }

  const DEFAULT_OPTIONS = Object.freeze({
    openingChars: 300,
    chapterWordRange: Object.freeze([1800, 3500])
  });

  // 入参容忍：novel 对象取 .chapters；数组直接用；其余按空处理。
  // 返回 { title, intro, notes, raw, chapters }，chapters 只含未删章并保留原下标。
  function activeChapters(input) {
    let title = "", intro = "", notes = [], raw = null, list = [];
    if (Array.isArray(input)) {
      list = input;
    } else if (isObj(input)) {
      raw = input;
      title = oneLine(input.title);
      intro = asText(input.intro != null ? input.intro
        : input.description != null ? input.description : input.synopsis).trim();
      notes = Array.isArray(input.notes) ? input.notes : [];
      list = Array.isArray(input.chapters) ? input.chapters : [];
    }
    const chapters = [];
    list.forEach((ch, i) => {
      if (!isObj(ch) || ch.trashed) return; // 回收站章节跳过
      chapters.push({
        chapterIndex: i,
        chapterId: ch.id != null ? ch.id : null,
        chapterTitle: asText(ch.title).trim() || ("第" + (i + 1) + "章"),
        content: asText(ch.content)
      });
    });
    return { title, intro, notes, raw, chapters };
  }

  /* ================= 信号词表 ================= */

  // 简介钩子词：卖点/反转/处境信号（不同词命中数计分）。
  const HOOK_WORDS = Object.freeze([
    "重生", "穿越", "系统", "金手指", "退婚", "离婚", "复仇", "逆袭", "打脸",
    "觉醒", "废柴", "天才", "无敌", "最强", "第一", "开局", "签到", "抽奖",
    "绝境", "追杀", "秘密", "真相", "阴谋", "背叛", "羞辱", "破产", "传承",
    "宝物", "没想到", "谁知", "竟然", "却不料", "危机", "生死", "绝世",
    "神医", "战神", "赘婿", "替嫁", "马甲", "掉马", "团宠", "双强"
  ]);
  // 冲突与卖点信号词（简介 + 前三章，不同词命中数计分）。
  const CONFLICT_WORDS = Object.freeze([
    "退婚", "复仇", "逆袭", "打脸", "觉醒", "系统", "重生", "穿越", "无敌",
    "最强", "天才", "废柴", "绝境", "追杀", "阴谋", "秘密", "真相", "宝物",
    "传承", "金手指", "签到", "抽奖", "离婚", "破产", "羞辱", "背叛", "生死",
    "决斗", "考核", "大比", "危机", "陷害", "冤枉", "夺舍", "血仇", "灭门",
    "通缉", "悬赏", "赌约", "挑战", "争夺", "抢夺", "刺杀", "围攻", "绝杀",
    "突破", "瓶颈", "奇遇", "秘境", "遗迹", "神器", "功法", "血脉", "体质"
  ]);
  // 设定词：密度过高提示信息倾倒（长词在前，计数时单趟遮盖避免重复）。
  const SETTING_WORDS = Object.freeze([
    "多年以前", "上古时期", "修炼体系", "力量体系", "等级划分", "宗门", "门派",
    "学院", "家族", "势力", "王朝", "帝国", "大陆", "境界", "灵气", "功法",
    "异能", "规则", "传说", "据说", "所谓", "分为", "共有", "上古", "血脉",
    "体质", "职业", "等级", "修炼", "修为", "灵石", "丹药", "法宝", "阵法",
    "秘境", "遗迹", "位面", "星域", "联邦", "王国", "部落", "种族"
  ]);
  // 开头钩子五类信号。
  const OPENING_SIGNALS = Object.freeze([
    { key: "conflict", label: "冲突", words: ["退婚", "羞辱", "背叛", "陷害", "冤枉", "决斗", "挑战", "争夺", "打脸", "离婚", "破产", "灭门", "血仇", "围攻", "刺杀", "追杀", "通缉", "赌约", "考核", "大比"] },
    { key: "suspense", label: "悬念", words: ["秘密", "真相", "为什么", "谁", "竟然", "没想到", "不料", "诡异", "离奇", "失踪", "消失", "重生", "穿越", "醒来", "睁开眼", "梦", "信", "遗书", "墓碑"] },
    { key: "danger", label: "危险/动作", words: ["死", "杀", "血", "刀", "剑", "枪", "逃", "追", "爆炸", "坠落", "刑场", "绝境", "危机", "中毒", "受伤", "昏迷", "绑架", "勒索"] },
    { key: "anomaly", label: "异常/反转", words: ["系统", "金手指", "觉醒", "异能", "灵气", "复活", "回到", "前世", "今生", "十年前", "三年前", "突然", "忽然", "竟然", "却", "竟"] }
  ]);
  // 章末钩子信号词（悬念 + 突发转折）。
  const END_HOOK_WORDS = Object.freeze([
    "突然", "忽然", "竟然", "没想到", "不料", "岂料", "原来", "竟是", "谁",
    "为什么", "怎么会", "秘密", "真相", "身后", "敲门", "声音", "来了",
    "出现", "睁开眼", "醒来", "死", "杀", "血", "危机", "就在这时", "下一刻",
    "话音未落", "戛然而止", "不祥", "预感", "异变", "变故"
  ]);
  const DIALOGUE_CHARS = "“「『\"";

  function statusOf(score, maxScore) {
    if (maxScore <= 0) return "na";
    const r = score / maxScore;
    if (r >= 0.75) return "pass";
    if (r >= 0.4) return "warn";
    return "fail";
  }
  function makeItem(key, label, score, maxScore, detail, suggestion, chapterIndex) {
    const item = {
      key, label,
      score: round1(Math.max(0, Math.min(maxScore, score))),
      maxScore,
      status: statusOf(score, maxScore),
      detail: asText(detail),
      suggestion: asText(suggestion)
    };
    if (chapterIndex != null) item.chapterIndex = chapterIndex;
    return item;
  }
  function naItem(key, label, maxScore, detail, suggestion, chapterIndex) {
    const item = {
      key, label, score: 0, maxScore, status: "na",
      detail: asText(detail), suggestion: asText(suggestion)
    };
    if (chapterIndex != null) item.chapterIndex = chapterIndex;
    return item;
  }

  /* ================= 1. 黄金三章体检 ================= */

  function checkTitle(title) {
    const t = compact(title);
    const len = t.length;
    let lenScore;
    if (len >= 4 && len <= 15) lenScore = 5;
    else if ((len >= 2 && len <= 3) || (len >= 16 && len <= 20)) lenScore = 3.5;
    else if (len === 1 || (len >= 21 && len <= 30)) lenScore = 2;
    else if (len > 30) lenScore = 1;
    else lenScore = 0;
    let readScore = 3;
    const issues = [];
    if (!len) { readScore = 0; issues.push("尚未填写书名"); }
    else {
      const punct = (t.match(/[^\u4e00-\u9fffA-Za-z0-9]/g) || []).length;
      if (punct / len > 0.2) { readScore -= 1.5; issues.push("标点/符号占比过高"); }
      if (/(.)\1{2,}/.test(t)) { readScore -= 1; issues.push("有连续重复字"); }
      if (/[\x00-\x1f\x7f]/.test(t)) { readScore -= 0.5; issues.push("含控制字符"); }
      readScore = Math.max(0, readScore);
    }
    const score = lenScore + readScore;
    return makeItem("title", "书名长度与可读性", score, 8,
      len ? "书名《" + title + "》共 " + len + " 字" +
        (issues.length ? "；" + issues.join("、") : "，长度与可读性无明显问题") + "。"
        : "尚未填写书名，读者无从判断题材与卖点。",
      score >= 6 ? "书名基本合格，可再确认是否点出题材或核心卖点。"
        : "书名建议控制在 4-15 字，点出题材/身份/核心卖点，少用标点堆砌。");
  }

  function checkIntro(intro, extraHookWords) {
    const len = wordCount(intro);
    let lenScore;
    if (len >= 50 && len <= 300) lenScore = 6;
    else if ((len >= 30 && len < 50) || (len > 300 && len <= 500)) lenScore = 4;
    else if (len > 0 && len < 30) lenScore = 2;
    else if (len > 500) lenScore = 2.5;
    else lenScore = 0;
    const words = HOOK_WORDS.concat(
      Array.isArray(extraHookWords) ? extraHookWords.map(oneLine).filter(Boolean) : []);
    const hits = hitWords(intro, words);
    let hookScore = hits.length >= 3 ? 6 : hits.length === 2 ? 4 : hits.length === 1 ? 2 : 0;
    if (hookScore < 6 && /[？?！!]/.test(intro)) hookScore = Math.min(6, hookScore + 1);
    const score = lenScore + hookScore;
    return makeItem("intro", "简介长度与钩子", score, 12,
      len ? "简介 " + len + " 字，钩子词命中 " + hits.length + " 个" +
        (hits.length ? "（" + hits.slice(0, 8).join("、") + "）" : "") + "。"
        : "尚未填写简介。",
      score >= 9 ? "简介基本合格，可再确认首句是否直接抛出主角处境与冲突。"
        : "简介建议 50-300 字：首句抛钩子（处境/反转/金手指），再点核心冲突，少堆设定名词。");
  }

  function checkOpening(first, openingChars) {
    if (!first) {
      return naItem("openingHook", "第一章开头钩子", 16,
        "尚无未删章节，无法核对第一章开头。", "先写出第一章，开头 300 字内抛出冲突、悬念或对话。");
    }
    const head = compact(first.content).slice(0, openingChars);
    if (!head) {
      return makeItem("openingHook", "第一章开头钩子", 0, 16,
        "第一章正文为空。", "开头 300 字内抛出冲突、悬念或对话，别从景物与身世介绍写起。",
        first.chapterIndex);
    }
    const cats = [];
    for (const sig of OPENING_SIGNALS) {
      const hits = hitWords(head, sig.words);
      if (hits.length) cats.push(sig.label + "（" + hits.slice(0, 4).join("、") + "）");
    }
    const hasDialogue = DIALOGUE_CHARS.split("").some((c) => head.indexOf(c) !== -1);
    if (hasDialogue) cats.push("对话");
    const n = cats.length;
    const score = n >= 4 ? 16 : n === 3 ? 13 : n === 2 ? 10 : n === 1 ? 6 : 0;
    return makeItem("openingHook", "第一章开头钩子", score, 16,
      "第一章前 " + openingChars + " 字命中 " + n + " 类开局信号" +
        (cats.length ? "：" + cats.join("；") : "，未检出冲突/悬念/对话/危险/异常信号，疑似慢热开篇") + "。",
      score >= 12 ? "开头信号充足，注意钩子之后尽快落到主角处境。"
        : "把冲突、悬念或一句有信息量的对话提前到前 300 字内，景物与背景介绍往后挪。",
      first.chapterIndex);
  }

  function firstDialogueRatio(chapter) {
    const text = compact(chapter ? chapter.content : "");
    if (!text) return null;
    let pos = -1;
    for (const c of DIALOGUE_CHARS) {
      const i = text.indexOf(c);
      if (i !== -1 && (pos === -1 || i < pos)) pos = i;
    }
    if (pos === -1) return null;
    return { pos, ratio: pos / text.length, total: text.length };
  }

  function checkDialogue(first) {
    if (!first) {
      return { item: naItem("dialogueTiming", "对话出现时机", 8,
        "尚无未删章节，无法核对对话出现时机。", "第一章尽早让人物开口说话。"),
        ratio: null };
    }
    const found = firstDialogueRatio(first);
    if (!found) {
      const empty = wordCount(first.content) === 0;
      return { item: makeItem("dialogueTiming", "对话出现时机", 0, 8,
        empty ? "第一章正文为空，尚无对话。" : "第一章全章未检出对话引号，人物一直没开口。",
        "让人物在第一章前段开口，一句对话就能交代关系与冲突。",
        first.chapterIndex), ratio: null };
    }
    const r = found.ratio;
    const score = r <= 0.1 ? 8 : r <= 0.25 ? 6 : r <= 0.5 ? 4 : r <= 0.8 ? 2 : 1;
    return { item: makeItem("dialogueTiming", "对话出现时机", score, 8,
      "第一章首个对话出现在约第 " + (found.pos + 1) + " 字处，占本章 " +
        Math.round(r * 100) + "%。",
      score >= 6 ? "对话出现及时。" : "把首个对话提前到本章前 10%-25%，别让读者先读大段叙述。",
      first.chapterIndex), ratio: round4(r) };
  }

  // 人物卡标题 -> 人名（与 world-tools 同口径的轻量清洗）。
  function characterNameOf(title) {
    let s = asText(title).trim();
    if (!s) return "";
    const colon = s.match(/^[^：:]{1,8}[：:]\s*(.+)$/);
    if (colon) s = colon[1].trim();
    s = s.replace(/[（(].*$/, "").trim();
    s = s.replace(/(人物设定卡|设定卡|人物卡|角色卡|人物小传|小传|档案|设定|介绍)$/, "").trim();
    s = s.replace(/的$/, "").trim();
    if (!s || s.length > 8) return "";
    if (["未命名", "待定", "无名", "人物", "角色", "主角", "女主", "男主"].indexOf(s) !== -1) return "";
    return s;
  }
  function aliasesOf(content) {
    const m = asText(content).match(/别名\s*[：:]\s*([^\n\r]+)/);
    if (!m) return [];
    return m[1].split(/[、，,；;\/\s]+/).map((s) => s.trim())
      .filter((s) => s && s.length <= 8);
  }

  // 主角候选：显式入参 > 标了主角/男主/女主的人物卡 > 第一张人物卡。
  function protagonistCandidate(book, opts) {
    const explicit = []
      .concat(Array.isArray(opts.protagonistNames) ? opts.protagonistNames : [])
      .concat(opts.protagonistName != null ? [opts.protagonistName] : [])
      .concat(book.raw && book.raw.protagonist != null ? [book.raw.protagonist] : [])
      .concat(book.raw && book.raw.mainCharacter != null ? [book.raw.mainCharacter] : []);
    for (const e of explicit) {
      const name = characterNameOf(isObj(e) ? e.name || e.title : e) || oneLine(isObj(e) ? e.name : e);
      if (name) return { name, aliases: [], source: "explicit" };
    }
    const cards = [];
    for (const n of book.notes) {
      if (!isObj(n) || asText(n.type).trim() !== "人物") continue;
      const name = characterNameOf(n.title);
      if (name) cards.push({ name, aliases: aliasesOf(n.content),
        marked: /主角|男主|女主/.test(asText(n.title) + "\n" + asText(n.content).slice(0, 200)) });
    }
    const extra = []
      .concat(book.raw && Array.isArray(book.raw.characters) ? book.raw.characters : [])
      .concat(book.raw && Array.isArray(book.raw.cards) ? book.raw.cards : []);
    for (const c of extra) {
      if (!isObj(c)) continue;
      if (c.type != null && asText(c.type).trim() !== "人物") continue;
      const name = characterNameOf(c.name || c.title);
      if (name) cards.push({ name, aliases: aliasesOf(c.content),
        marked: /主角|男主|女主/.test(asText(c.role) + asText(c.title)) });
    }
    if (!cards.length) return null;
    const marked = cards.filter((c) => c.marked);
    const pick = marked[0] || cards[0];
    return { name: pick.name, aliases: pick.aliases,
      source: marked.length ? "card-marked" : "card-first" };
  }

  const SURNAMES = "王李张刘陈杨黄赵周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武莫贺赖龚文";
  const NAME_STOP = new Set(["王朝", "李子", "张开", "刘海", "陈旧", "杨柳", "黄昏", "赵钱",
    "周身", "吴国", "徐徐", "孙子", "胡说", "朱红", "高兴", "林立", "何必", "郭外",
    "马路", "罗列", "梁上", "宋朝", "郑重", "谢绝", "韩信", "唐朝", "冯虚", "董卓",
    "萧条", "程门", "曹营", "袁术", "邓林", "许久", "傅粉", "沈默", "曾几何时",
    "彭城", "吕布", "苏醒", "卢舍", "蒋干", "蔡邕", "贾宝玉", "丁香", "魏国",
    "薛定谔", "叶落", "阎王", "余生", "潘安", "杜绝", "戴上", "夏天", "钟声",
    "汪洋", "田野", "任由", "姜黄", "范畴", "方法", "石头", "姚黄", "谭天",
    "廖廓", "邹忌", "熊熊", "金色", "陆地", "郝然", "孔明", "白天", "崔巍",
    "康庄", "毛笔", "邱壑", "秦朝", "江湖", "史书", "顾盼", "侯门", "邵阳",
    "孟子", "龙王", "万一", "段落", "雷声", "钱财", "汤药", "尹始", "黎明",
    "易经", "常人", "武功", "莫非", "贺喜", "赖以", "龚行", "文字"]);
  // 无人物卡时的高频人名近似：对话归属「X说/道/问…」权重高，
  // 姓氏开头的 2-3 字高频串为辅；出现 >=3 次才认，纯属近似。
  function approximateProtagonist(chapters) {
    const text = chapters.map((c) => compact(c.content)).join("\n");
    if (text.length < 100) return null;
    const score = new Map();
    const bump = (name, w) => {
      if (!name || NAME_STOP.has(name)) return;
      score.set(name, (score.get(name) || 0) + w);
    };
    const attr = /([\u4e00-\u9fff]{2,3})(?:说道|说|道|问|喊|叫|笑|叹|怒|喝|应|答)/g;
    let m;
    while ((m = attr.exec(text)) !== null) {
      // 归属串常带前置字（如「只见沈青说」），优先取姓氏开头的后缀。
      let name = m[1];
      if (name.length === 3 && SURNAMES.indexOf(name[0]) === -1 &&
          SURNAMES.indexOf(name[1]) !== -1) name = name.slice(1);
      if (SURNAMES.indexOf(name[0]) !== -1) bump(name, 2);
    }
    const surnameRe = new RegExp("[" + SURNAMES + "][\\u4e00-\\u9fff]{1,2}", "g");
    while ((m = surnameRe.exec(text)) !== null) {
      bump(m[0].slice(0, 2), 1);
      if (m[0].length === 3) bump(m[0], 0.5);
    }
    let best = null;
    for (const [name, s] of score) {
      const count = countOccurrences(text, name);
      if (count < 3) continue;
      const total = s + count;
      if (!best || total > best.total ||
          (total === best.total && name.length < best.name.length)) {
        best = { name, count, total };
      }
    }
    return best ? { name: best.name, aliases: [], source: "approximate", count: best.count } : null;
  }

  function checkProtagonist(book, firstThree, opts) {
    const candidate = protagonistCandidate(book, opts) || approximateProtagonist(firstThree);
    if (!candidate) {
      return { item: naItem("protagonistEntry", "主角出场位置", 12,
        firstThree.length
          ? "无人物卡，且前三章未识别出高频人名，无法判断主角出场位置。"
          : "尚无未删章节，无法判断主角出场位置。",
        "建一张主角人物卡（标题写人名），或在体检时指定主角名，再核对出场位置。"),
        name: "", source: "none" };
    }
    const names = [candidate.name].concat(candidate.aliases || []);
    let found = null;
    firstThree.forEach((ch, order) => {
      if (found) return;
      const text = compact(ch.content);
      for (const name of names) {
        const pos = text.indexOf(name);
        if (pos !== -1 && (!found || pos < found.pos)) {
          found = { order, pos, total: text.length, chapterIndex: ch.chapterIndex,
            chapterTitle: ch.chapterTitle, usedName: name };
        }
      }
    });
    const approx = candidate.source === "approximate";
    const sourceNote = approx
      ? "无人物卡，按高频人名近似识别主角为「" + candidate.name + "」（前三章出现约 " +
        candidate.count + " 次，仅供参考）"
      : "主角「" + candidate.name + "」" +
        (candidate.source === "card-first" ? "（取第一张人物卡）" : "");
    if (!found) {
      return { item: makeItem("protagonistEntry", "主角出场位置", 0, 12,
        sourceNote + "，但前三章未检出其姓名出场。",
        "让主角在第一章前段以姓名正式出场，别只用代词或称谓拖到后面。"),
        name: candidate.name, source: candidate.source };
    }
    const ratio = found.total ? found.pos / found.total : 0;
    let score;
    if (found.order === 0 && (found.pos < 300 || ratio <= 0.1)) score = 12;
    else if (found.order === 0 && ratio <= 0.3) score = 10;
    else if (found.order === 0) score = 7;
    else if (found.order === 1) score = 4;
    else score = 2;
    if (approx) score = Math.min(score, 9);
    return { item: makeItem("protagonistEntry", "主角出场位置", score, 12,
      sourceNote + "，首现于第 " + (found.order + 1) + " 章《" + found.chapterTitle +
        "》约第 " + (found.pos + 1) + " 字处（占本章 " + Math.round(ratio * 100) + "%）。",
      score >= 10 ? "主角出场及时。" : "把主角出场提前到第一章前 300 字 / 前 10% 内，读者先认人再读设定。",
      found.chapterIndex), name: candidate.name, source: candidate.source };
  }

  function checkEndHook(chapter, order) {
    const label = "第" + (order + 1) + "章章末钩子";
    const key = "chapterEndHook" + (order + 1);
    if (!chapter) {
      return naItem(key, label, 6,
        "尚缺第 " + (order + 1) + " 章（未删章节不足三章），无法核对章末钩子。",
        "补齐前三章后，每章结尾留一个悬念或转折再收章。");
    }
    const paras = paragraphsOf(chapter.content);
    const tail = compact(chapter.content).slice(-200);
    const lastPara = paras.length ? paras[paras.length - 1] : "";
    const probe = tail + "\n" + lastPara;
    if (!compact(chapter.content)) {
      return makeItem(key, label, 0, 6, "本章正文为空，尚无章末钩子。",
        "章末留悬念：突发变故、未解疑问或一句吊胃口的对话。", chapter.chapterIndex);
    }
    const cats = [];
    const hits = hitWords(probe, END_HOOK_WORDS);
    if (hits.length) cats.push("悬念/转折词（" + hits.slice(0, 4).join("、") + "）");
    if (/[？?！!…]|\.\.\./.test(probe)) cats.push("疑问/感叹/省略号");
    if (/[”」』"]\s*$/.test(lastPara) || DIALOGUE_CHARS.split("").some((c) => lastPara.indexOf(c) !== -1)) {
      cats.push("对话收尾");
    }
    const score = cats.length >= 3 ? 6 : cats.length === 2 ? 4 : cats.length === 1 ? 2 : 0;
    return makeItem(key, label, score, 6,
      "《" + chapter.chapterTitle + "》末段命中 " + cats.length + " 类钩子信号" +
        (cats.length ? "：" + cats.join("；") : "，结尾较平") + "。",
      score >= 4 ? "章末有钩子，注意别每章都用同一种收尾。"
        : "章末加一个钩子：突发变故、未解疑问，或把关键信息卡在揭晓前一刻。",
      chapter.chapterIndex);
  }

  function checkInfoDump(firstThree) {
    const text = firstThree.map((c) => compact(c.content)).join("");
    const total = text.length;
    if (!total) {
      return naItem("infoDump", "信息倾倒（设定密度）", 8,
        "前三章尚无正文，无法核对设定密度。", "设定随剧情一点点放，别在开篇集中交代世界观。");
    }
    // 设定词单趟长词遮盖计数，避免「修炼体系」再计一次「修炼」。
    const words = SETTING_WORDS.slice().sort((a, b) => b.length - a.length);
    let settingCount = 0, i = 0;
    while (i < text.length) {
      let matched = null;
      for (const w of words) {
        if (text.startsWith(w, i)) { matched = w; break; }
      }
      if (matched) { settingCount++; i += matched.length; } else i++;
    }
    const density = settingCount / total * 1000;
    const densityScore = density <= 5 ? 4 : density <= 10 ? 3 : density <= 20 ? 1.5 : 0.5;
    let longWords = 0, paraWords = 0;
    for (const ch of firstThree) {
      for (const p of paragraphsOf(ch.content)) {
        const w = wordCount(p);
        paraWords += w;
        if (w > 300) longWords += w;
      }
    }
    const longRatio = paraWords ? longWords / paraWords : 0;
    const longScore = longRatio <= 0.1 ? 4 : longRatio <= 0.25 ? 3 : longRatio <= 0.4 ? 1.5 : 0.5;
    const score = densityScore + longScore;
    return makeItem("infoDump", "信息倾倒（设定密度）", score, 8,
      "前三章设定词约 " + settingCount + " 次，密度 " + round1(density) +
        " 次/千字；300 字以上长段落占正文 " + Math.round(longRatio * 100) + "%" +
        (total < 300 ? "（正文不足 300 字，样本太小，仅供参考）" : "") + "。",
      score >= 6 ? "设定投放节奏基本可控。"
        : "拆长段、删集中交代的设定段落，把世界观信息摊到冲突与对话里一点点给。");
  }

  function checkConflict(book, firstThree, extraWords) {
    const text = book.intro + "\n" + firstThree.map((c) => c.content).join("\n");
    if (!compact(text)) {
      return naItem("conflictSelling", "冲突与卖点信号", 10,
        "简介与前三章均为空，无法核对冲突与卖点信号。",
        "在简介和前三章里明确核心冲突与卖点（退婚/复仇/金手指/绝境等）。");
    }
    const words = CONFLICT_WORDS.concat(
      Array.isArray(extraWords) ? extraWords.map(oneLine).filter(Boolean) : []);
    const hits = hitWords(text, words);
    const n = hits.length;
    const score = n >= 8 ? 10 : n >= 6 ? 8 : n >= 4 ? 6 : n >= 2 ? 4 : n === 1 ? 2 : 0;
    return makeItem("conflictSelling", "冲突与卖点信号", score, 10,
      "简介与前三章命中冲突/卖点信号词 " + n + " 个" +
        (hits.length ? "（" + hits.slice(0, 10).join("、") + "）" : "，未检出明确冲突或卖点信号") + "。",
      score >= 8 ? "冲突与卖点信号充足，注意卖点要在剧情里兑现。"
        : "把核心冲突与卖点写进简介和前三章：主角的绝境、对手、金手指或逆袭目标要看得见。");
  }

  function checkVolume(firstThree, range) {
    const min = range[0], max = range[1];
    const parts = [];
    let sum = 0;
    for (let order = 0; order < 3; order++) {
      const ch = firstThree[order];
      if (!ch) { parts.push("第" + (order + 1) + "章缺失"); continue; }
      const w = wordCount(ch.content);
      let s;
      if (w >= min && w <= max) s = 1;
      else if ((w >= 1200 && w < min) || (w > max && w <= 4500)) s = 0.7;
      else if ((w >= 800 && w < 1200) || (w > 4500 && w <= 6000)) s = 0.4;
      else if (w > 0) s = 0.2;
      else s = 0;
      sum += s;
      parts.push("第" + (order + 1) + "章 " + w + " 字");
    }
    const score = sum / 3 * 8;
    return makeItem("chapterVolume", "单章体量", score, 8,
      parts.join("；") + "（参考区间 " + min + "-" + max + " 字/章）。",
      score >= 6 ? "单章体量基本合适。"
        : "单章建议 " + min + "-" + max + " 字：太短读者没看过瘾，太长拆章或删水。");
  }

  function gradeOf(score) {
    if (score >= 85) return { grade: "A", gradeLabel: "优秀（黄金开局）" };
    if (score >= 70) return { grade: "B", gradeLabel: "良好" };
    if (score >= 55) return { grade: "C", gradeLabel: "及格（可打磨）" };
    if (score >= 40) return { grade: "D", gradeLabel: "偏弱（慢热风险）" };
    return { grade: "E", gradeLabel: "危险（慢热标红）" };
  }

  function goldenThreeCheck(novel, options) {
    const opts = isObj(options) ? options : {};
    const book = activeChapters(novel);
    const firstThree = book.chapters.slice(0, 3);
    const openingChars = Math.floor(clampNum(opts.openingChars,
      DEFAULT_OPTIONS.openingChars, 50, 2000));
    let range = DEFAULT_OPTIONS.chapterWordRange.slice();
    if (Array.isArray(opts.chapterWordRange) && opts.chapterWordRange.length >= 2) {
      const lo = Number(opts.chapterWordRange[0]), hi = Number(opts.chapterWordRange[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi >= lo) range = [lo, hi];
    }

    const dialogue = checkDialogue(firstThree[0] || null);
    const protagonist = checkProtagonist(book, firstThree, opts);
    const items = [
      checkTitle(book.title),
      checkIntro(book.intro, opts.extraHookWords),
      checkOpening(firstThree[0] || null, openingChars),
      dialogue.item,
      protagonist.item,
      checkEndHook(firstThree[0] || null, 0),
      checkEndHook(firstThree[1] || null, 1),
      checkEndHook(firstThree[2] || null, 2),
      checkInfoDump(firstThree),
      checkConflict(book, firstThree, opts.extraConflictWords),
      checkVolume(firstThree, range)
    ];
    const score = round1(items.reduce((s, it) => s + it.score, 0));
    const applicableMax = items.filter((it) => it.status !== "na")
      .reduce((s, it) => s + it.maxScore, 0);
    const counts = { pass: 0, warn: 0, fail: 0, na: 0 };
    for (const it of items) counts[it.status]++;
    const suggestions = [];
    for (const status of ["fail", "warn", "na"]) {
      for (const it of items) {
        if (it.status === status && it.suggestion &&
            suggestions.indexOf(it.suggestion) === -1) {
          suggestions.push(it.suggestion);
        }
      }
    }
    const g = gradeOf(score);
    return {
      title: book.title,
      score, totalScore: score, maxScore: 100,
      applicableMax,
      normalizedScore: applicableMax ? round1(score / applicableMax * 100) : 0,
      grade: g.grade, gradeLabel: g.gradeLabel,
      items, suggestions,
      summary: {
        chapterCount: book.chapters.length,
        checkedChapterCount: firstThree.length,
        missingChapters: Math.max(0, 3 - firstThree.length),
        firstThreeWords: firstThree.reduce((s, c) => s + wordCount(c.content), 0),
        passCount: counts.pass, warnCount: counts.warn,
        failCount: counts.fail, naCount: counts.na,
        protagonistName: protagonist.name,
        protagonistSource: protagonist.source,
        firstDialogueRatio: dialogue.ratio
      },
      disclaimer: "规则体检（信号词/位置/体量启发式），非 AI 判断，不评价文笔与剧情好坏。"
    };
  }

  /* ================= 2. 错别字词典 ================= */

  function stripQuotes(s) {
    return s.replace(/^[「『“”"'《〈]+/, "").replace(/[」』“”"'》〉]+$/, "").trim();
  }

  function parseTypoDictionary(text) {
    const lines = Array.isArray(text) ? text.map(asText)
      : asText(text).split(/\r\n|\r|\n/);
    const entries = [];
    const errors = [];
    const conflicts = [];
    const byWrong = new Map();
    lines.forEach((raw, idx) => {
      const line = idx + 1;
      const s = asText(raw).trim();
      if (!s) return; // 空行
      if (/^[#＃]/.test(s)) return; // 注释行
      const m = s.match(/[=＝:：]/);
      if (!m) {
        errors.push({ line, reason: "缺少分隔符（应为「错形=正形」）", text: s });
        return;
      }
      const wrong = stripQuotes(s.slice(0, m.index).trim());
      const right = stripQuotes(s.slice(m.index + 1).trim());
      if (!wrong || !right) {
        errors.push({ line, reason: !wrong ? "错形为空" : "正形为空", text: s });
        return;
      }
      if (wrong === right) {
        errors.push({ line, reason: "错形与正形相同", text: s });
        return;
      }
      const existing = byWrong.get(wrong);
      if (existing) {
        conflicts.push({ line, wrong, previousRight: existing.right, right,
          reason: "重复错形，后者覆盖前者" });
        existing.right = right; // 后者覆盖，保持首次出现顺序
      } else {
        const entry = { wrong, right };
        byWrong.set(wrong, entry);
        entries.push(entry);
      }
    });
    return { entries, errors, conflicts };
  }

  // 词典入参容忍：parse 结果 / entries 数组 / 词典文本；去重（后者覆盖）、
  // 丢弃非法与错正相同项。返回新数组，不改入参。
  function normalizeEntries(input) {
    let list = [];
    if (typeof input === "string") list = parseTypoDictionary(input).entries;
    else if (Array.isArray(input)) list = input;
    else if (isObj(input) && Array.isArray(input.entries)) list = input.entries;
    const byWrong = new Map();
    const out = [];
    for (const e of list) {
      if (!isObj(e)) continue;
      const wrong = asText(e.wrong).trim();
      const right = asText(e.right).trim();
      if (!wrong || !right || wrong === right) continue;
      const existing = byWrong.get(wrong);
      if (existing) existing.right = right;
      else {
        const entry = { wrong, right };
        byWrong.set(wrong, entry);
        out.push(entry);
      }
    }
    return out;
  }

  // 单趟左到右扫描：同一位置长词优先（长错形遮盖内部短错形）；
  // 正形作保护词，正形出现处不误报其内部短错形；同长同位错形优先
  // （链式词条 A→B、B→C 时 B 仍可检出）。返回命中 [{ entry, pos }]。
  function scanText(text, entries) {
    const tokens = [];
    entries.forEach((entry, order) => {
      tokens.push({ word: entry.wrong, entry, order, protect: false });
      tokens.push({ word: entry.right, entry, order, protect: true });
    });
    // 按首字分组，避免逐字全表比对。
    const byFirst = new Map();
    for (const t of tokens) {
      const key = t.word[0];
      if (!byFirst.has(key)) byFirst.set(key, []);
      byFirst.get(key).push(t);
    }
    for (const group of byFirst.values()) {
      group.sort((a, b) => b.word.length - a.word.length ||
        (a.protect === b.protect ? a.order - b.order : a.protect ? 1 : -1));
    }
    const hits = [];
    let i = 0;
    while (i < text.length) {
      const group = byFirst.get(text[i]);
      let matched = null;
      if (group) {
        for (const t of group) {
          if (text.startsWith(t.word, i)) { matched = t; break; }
        }
      }
      if (matched) {
        if (!matched.protect) hits.push({ entry: matched.entry, pos: i });
        i += matched.word.length;
      } else i++;
    }
    return hits;
  }

  function scanTypoDictionary(novel, entriesInput) {
    const entries = normalizeEntries(entriesInput);
    const book = activeChapters(novel);
    const stats = entries.map((entry, order) => ({
      wrong: entry.wrong, right: entry.right, totalCount: 0,
      chapters: [], _order: order, _byChapter: new Map()
    }));
    const statOf = new Map(stats.map((s) => [s.wrong, s]));
    let totalWords = 0;
    for (const ch of book.chapters) {
      totalWords += wordCount(ch.content);
      for (const hit of scanText(ch.content, entries)) {
        const st = statOf.get(hit.entry.wrong);
        st.totalCount++;
        const cur = st._byChapter.get(ch.chapterIndex);
        if (cur) cur.count++;
        else st._byChapter.set(ch.chapterIndex, {
          chapterIndex: ch.chapterIndex, chapterTitle: ch.chapterTitle, count: 1
        });
      }
    }
    const out = stats
      .sort((a, b) => b.totalCount - a.totalCount || a._order - b._order)
      .map((st) => ({
        wrong: st.wrong, right: st.right, totalCount: st.totalCount,
        chapters: Array.from(st._byChapter.values())
          .sort((a, b) => a.chapterIndex - b.chapterIndex)
      }));
    return {
      entries: out,
      summary: {
        entryCount: entries.length,
        hitEntryCount: out.filter((e) => e.totalCount > 0).length,
        totalCount: out.reduce((s, e) => s + e.totalCount, 0),
        chapterCount: book.chapters.length,
        totalWords
      }
    };
  }

  function fixTypoDictionary(chapterText, entriesInput) {
    const text = asText(chapterText);
    const entries = normalizeEntries(entriesInput);
    if (!text || !entries.length) return { text, replacements: 0, details: [] };
    const hits = scanText(text, entries);
    if (!hits.length) return { text, replacements: 0, details: [] };
    let out = "", cursor = 0;
    const counts = new Map();
    for (const hit of hits) {
      out += text.slice(cursor, hit.pos) + hit.entry.right;
      cursor = hit.pos + hit.entry.wrong.length;
      const cur = counts.get(hit.entry.wrong);
      if (cur) cur.count++;
      else counts.set(hit.entry.wrong,
        { wrong: hit.entry.wrong, right: hit.entry.right, count: 1 });
    }
    out += text.slice(cursor);
    return {
      text: out,
      replacements: hits.length,
      details: Array.from(counts.values())
    };
  }

  /* ================= 3. 稿费与完结测算 ================= */

  // 日期注入容忍：'YYYY-MM-DD'（按 UTC 解析防时区漂移）/ Date / 时间戳。
  function parseDate(v) {
    if (v == null || v === "") return null;
    if (v instanceof Date) {
      return Number.isFinite(v.getTime())
        ? new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()))
        : null;
    }
    if (typeof v === "number" && Number.isFinite(v)) return parseDate(new Date(v));
    const m = asText(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return Number.isFinite(d.getTime()) ? d : null;
  }
  function fmtDate(d) { return d ? d.toISOString().slice(0, 10) : null; }
  function addDays(d, days) {
    return new Date(d.getTime() + days * 86400000);
  }
  // 非负有限数才认；其余返回 null 表示缺省/非法。
  function nonNeg(v) {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function royaltyEstimate(novel, params) {
    const p = isObj(params) ? params : {};
    const book = activeChapters(novel);
    const currentWords = book.chapters.reduce((s, c) => s + wordCount(c.content), 0);
    const assumptions = [];

    let price = nonNeg(p.pricePerThousand);
    if (price === null) {
      price = 0;
      assumptions.push("未提供有效的千字单价，稿费按 0 元测算。");
    }
    let daily = nonNeg(p.dailyWords);
    if (daily === null) {
      daily = 0;
      assumptions.push("未提供有效的日更字数，剩余天数与完结日期无法测算。");
    }
    daily = Math.floor(daily);
    let target = nonNeg(p.targetTotalWords);
    if (target === null) {
      target = currentWords;
      assumptions.push("未提供目标总字数，按当前字数视为已达目标。");
    }
    target = Math.floor(target);
    let fullAttendance = nonNeg(p.fullAttendanceMonthly);
    if (fullAttendance === null) {
      fullAttendance = 0;
      if (p.fullAttendanceMonthly != null) {
        assumptions.push("全勤月奖参数无效，按 0 元测算。");
      }
    }
    const goal = nonNeg(p.monthlyIncomeGoal);
    if (p.monthlyIncomeGoal != null && goal === null) {
      assumptions.push("月入目标参数无效，未测算所需日更。");
    }

    const effectiveTarget = Math.max(target, currentWords);
    if (target < currentWords) {
      assumptions.push("目标总字数小于当前字数，完结总稿费按当前字数计算。");
    }
    const remainingWords = Math.max(0, effectiveTarget - currentWords);
    const earnedRoyalty = round2(currentWords / 1000 * price);
    const totalRoyalty = round2(effectiveTarget / 1000 * price);
    const remainingRoyalty = round2(remainingWords / 1000 * price);

    const today = parseDate(p.today);
    const start = parseDate(p.startDate);
    if ((p.today != null && !today) || (p.startDate != null && !start)) {
      assumptions.push("日期参数无效，已改用今天作为测算日。");
    }
    const base = today || start || parseDate(new Date());
    if (!today && start) assumptions.push("未提供测算日，以开书日为测算基准日。");
    let elapsedDays = null, actualDailyAverage = null;
    if (today && start) {
      elapsedDays = Math.max(0, Math.round((today - start) / 86400000));
      actualDailyAverage = elapsedDays > 0
        ? Math.round(currentWords / elapsedDays) : null;
    }

    let remainingDays = null, finishDate = null;
    if (remainingWords === 0) {
      remainingDays = 0;
      finishDate = fmtDate(base);
    } else if (daily > 0) {
      remainingDays = Math.ceil(remainingWords / daily);
      finishDate = fmtDate(addDays(base, remainingDays));
    }
    assumptions.push("月收入按每月 30 天估算；全勤按整月发放估算，未考虑请假与平台规则。");

    const monthlyWords = daily * 30;
    const monthlyRoyalty = round2(monthlyWords / 1000 * price);
    const monthlyIncome = round2(monthlyRoyalty + fullAttendance);
    let requiredDailyWords = null;
    if (goal !== null) {
      if (goal <= fullAttendance) requiredDailyWords = 0;
      else if (price > 0) {
        requiredDailyWords = Math.ceil((goal - fullAttendance) * 1000 / (price * 30));
      } else {
        assumptions.push("千字单价为 0，无法反推达到月入目标所需日更。");
      }
    }
    const fullMonths = remainingDays === null ? null : Math.floor(remainingDays / 30);
    const estimatedFullAttendanceTotal = fullMonths === null
      ? null : round2(fullMonths * fullAttendance);

    return {
      title: book.title,
      currentWords,
      chapterCount: book.chapters.length,
      targetTotalWords: target,
      effectiveTargetWords: effectiveTarget,
      remainingWords,
      pricePerThousand: price,
      dailyWords: daily,
      earnedRoyalty,
      totalRoyalty,
      remainingRoyalty,
      remainingDays,
      monthsToFinish: remainingDays === null ? null : round2(remainingDays / 30),
      baseDate: fmtDate(base),
      startDate: fmtDate(start),
      elapsedDays,
      actualDailyAverage,
      finishDate,
      monthlyWords,
      monthlyRoyalty,
      fullAttendanceMonthly: fullAttendance,
      monthlyIncome,
      monthlyIncomeGoal: goal,
      requiredDailyWords,
      estimatedFullAttendanceTotal,
      estimatedTotalIncome: estimatedFullAttendanceTotal === null
        ? totalRoyalty : round2(totalRoyalty + estimatedFullAttendanceTotal),
      assumptions,
      params: {
        pricePerThousand: price, dailyWords: daily,
        targetTotalWords: target, fullAttendanceMonthly: fullAttendance,
        monthlyIncomeGoal: goal
      }
    };
  }

  /* ================= 4. 文本报告 ================= */

  const STATUS_MARK = { pass: "✓", warn: "!", fail: "✗", na: "—" };
  const STATUS_LABEL = { pass: "通过", warn: "待改进", fail: "标红", na: "无法判断" };

  function goldenText(result, novelTitle) {
    const title = oneLine(isObj(novelTitle) ? novelTitle.title : novelTitle) ||
      (isObj(result) ? oneLine(result.title) : "");
    const head = (title ? "《" + title + "》" : "") + "黄金三章体检报告";
    if (!isObj(result) || !Array.isArray(result.items)) {
      return head + "\n\n（暂无体检结果）\n";
    }
    const lines = [head, ""];
    const score = Number.isFinite(Number(result.score)) ? result.score : 0;
    lines.push("总分：" + score + " / " + (result.maxScore || 100) +
      (result.gradeLabel ? "（" + result.gradeLabel + "）" : ""));
    const s = isObj(result.summary) ? result.summary : {};
    if (s.checkedChapterCount != null) {
      lines.push("核对范围：书名、简介与前 " + s.checkedChapterCount + " 章" +
        (s.missingChapters ? "（尚缺 " + s.missingChapters + " 章）" : "") +
        (s.firstThreeWords != null ? "，前三章共 " + s.firstThreeWords + " 字" : "") + "。");
    }
    lines.push("");
    for (const it of result.items) {
      if (!isObj(it)) continue;
      lines.push("[" + (STATUS_MARK[it.status] || "—") + "] " + asText(it.label) +
        " " + it.score + "/" + it.maxScore +
        "（" + (STATUS_LABEL[it.status] || it.status) + "）");
      if (it.detail) lines.push("    " + it.detail);
      if (it.suggestion && it.status !== "pass") lines.push("    建议：" + it.suggestion);
    }
    const suggestions = Array.isArray(result.suggestions) ? result.suggestions : [];
    if (suggestions.length) {
      lines.push("", "改进建议汇总：");
      suggestions.forEach((sg, i) => lines.push((i + 1) + ". " + sg));
    }
    lines.push("", asText(result.disclaimer) ||
      "规则体检（信号词/位置/体量启发式），非 AI 判断，不评价文笔与剧情好坏。");
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  }

  return {
    goldenThreeCheck,
    parseTypoDictionary,
    scanTypoDictionary,
    fixTypoDictionary,
    royaltyEstimate,
    goldenText,
    // 附带导出（副本，改动不影响模块内部表）。
    HOOK_WORDS: HOOK_WORDS.slice(),
    CONFLICT_WORDS: CONFLICT_WORDS.slice(),
    SETTING_WORDS: SETTING_WORDS.slice(),
    DEFAULT_OPTIONS
  };
});
