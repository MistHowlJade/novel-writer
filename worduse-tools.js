"use strict";
/*
 * 墨间 · 用词工具纯函数模块（worduse-tools）
 * 浏览器中挂到 window.MojianWorduseTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM、localStorage 或任何第三方库；只报告/统计，不修改入参。
 *
 * 与已有模块的分工：
 *   - proofread-tools 查「形式」问题（重复字/词、标点、引号、长句长段、数字混用等），
 *     本模块不重复那些规则，只聚焦「用词」层面：错别字词典、高频词组、口头禅密度。
 *   - text-tools.repeatedPhrases 是单段文本的高频短语；本模块的 frequentPhrases 是
 *     跨章版本，另带出现章节数与每万字密度，并做更强的功能词过滤。
 *
 * 约定（与 app / 其它 *-tools 一致）：
 *   - chapters 为章节数组 [{ title, content, trashed }]；也容忍传入 novel 对象
 *     { chapters: [...] } 或单个字符串章节（视为正文）。非法入参一律容忍、不抛错。
 *   - 已删 = chapter.trashed 为真值，默认跳过（options.includeTrashed=true 时才纳入）；
 *     chapterIndex 始终是原数组下标，方便 UI 定位。
 *   - 字数 = 去掉全部空白后的字符数（与 core.js wordCount 口径一致），只数正文
 *     content、不数标题（scanTypos 例外：标题里的错别字也要查，见下）。
 *   - 所有函数不修改 chapters / options / 词典；导出的词表为冻结副本。
 *
 * 提供：
 *   COMMON_TYPOS                       常见错别字词典 [{ wrong, right, note? }]
 *   CATCHPHRASES                       内置口头禅/副词词表 [string]
 *   scanTypos(chapters, options?)      错别字扫描（标题+正文）
 *   frequentPhrases(chapters, options?) 2~4 字高频重复词组榜（正文）
 *   catchphraseDensity(chapters, options?) 口头禅/副词密度榜（正文）
 *   readingTime(chapters, options?)    全书字数与默读/朗读时长
 *   formatDuration(minutes)            分钟数 -> 「约 3 小时 25 分钟」
 *   worduseReport(chapters, options?)  汇总以上四项 + 一句话健康提示
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianWorduseTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ================================================================
   * 基础工具
   * ================================================================ */

  function toStr(v) {
    if (typeof v === "string") return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
    return "";
  }
  function nonSpaceLen(s) { return s.replace(/\s/g, "").length; }
  function round2(n) { return Math.round(n * 100) / 100; }
  function posInt(v, dflt) {
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
  }
  function posNum(v, dflt) {
    return Number.isFinite(v) && v > 0 ? v : dflt;
  }
  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  // 把入参归一化为未删章节列表（新对象，不改入参）。
  // 返回 [{ index, title, content }]，index 为原数组下标。
  function liveChapters(input, includeTrashed) {
    let list = null;
    if (Array.isArray(input)) list = input;
    else if (input && typeof input === "object" && Array.isArray(input.chapters)) {
      list = input.chapters;
    }
    if (!list) return [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const ch = list[i];
      if (typeof ch === "string") {
        out.push({ index: i, title: "", content: ch });
      } else if (ch && typeof ch === "object") {
        if (!includeTrashed && ch.trashed) continue;
        out.push({ index: i, title: toStr(ch.title), content: toStr(ch.content) });
      }
      // null / 数字 / 其它非法章节直接跳过，不抛错
    }
    return out;
  }

  function totalWordsOf(chapters) {
    let n = 0;
    for (const ch of chapters) n += nonSpaceLen(ch.content);
    return n;
  }

  // 非重叠出现次数 + 前 maxContexts 处上下文（before/after 各截约 15 字，
  // 换行等空白压成单个空格方便 UI 展示）。
  function findOccurrences(text, needle, maxContexts, contexts) {
    let count = 0;
    if (!text || !needle) return 0;
    let from = 0;
    for (;;) {
      const at = text.indexOf(needle, from);
      if (at === -1) break;
      count++;
      if (contexts && contexts.length < maxContexts) {
        contexts.push({
          before: text.slice(Math.max(0, at - 15), at).replace(/\s+/g, " "),
          match: needle,
          after: text.slice(at + needle.length, at + needle.length + 15)
            .replace(/\s+/g, " "),
        });
      }
      from = at + needle.length;
    }
    return count;
  }

  /* ================================================================
   * 1. 常见错别字词典
   *
   * 收录原则（宁缺毋滥）：wrong 形式在正常文本中几乎不可能是正确用法，
   * 只匹配 wrong 串、正形出现永不误报。因此：
   *   - 不收有争议的异形词（如 帐号/账号、定单/订单、临危授命/受命）；
   *   - 不收「度过难关」这类本身正确的写法（「度过」正确，勿误报）；
   *   - 不收容易跨词界误伤的短串（如「欢渡」会命中「喜欢渡过」）；
   *   - 每条 wrong 不得是 right 的子串、不得与 right 相同（测试自检）。
   * 以四字成语/固定搭配与网文高频易错词为主。
   * ================================================================ */

  const TYPO_PAIRS = [
    // —— 成语 / 固定搭配 ——
    ["莫明其妙", "莫名其妙", "「名」是说出，不能写「明」"],
    ["迫不急待", "迫不及待"],
    ["走头无路", "走投无路", "「投」是投奔"],
    ["再接再励", "再接再厉", "「厉」是磨砺"],
    ["一愁莫展", "一筹莫展", "「筹」是计策"],
    ["甘败下风", "甘拜下风"],
    ["穿流不息", "川流不息"],
    ["美仑美奂", "美轮美奂"],
    ["快炙人口", "脍炙人口", "「脍」是切细的肉"],
    ["趋之若骛", "趋之若鹜", "「鹜」是野鸭；「骛」用于好高骛远"],
    ["滥芋充数", "滥竽充数", "「竽」是乐器"],
    ["世外桃园", "世外桃源"],
    ["默守成规", "墨守成规"],
    ["按步就班", "按部就班"],
    ["不径而走", "不胫而走"],
    ["不落巢臼", "不落窠臼"],
    ["出奇不意", "出其不意"],
    ["唇枪舌箭", "唇枪舌剑"],
    ["大有稗益", "大有裨益"],
    ["分庭抗理", "分庭抗礼"],
    ["丰功伟迹", "丰功伟绩"],
    ["浮想连篇", "浮想联翩"],
    ["釜底抽新", "釜底抽薪"],
    ["甘之若怡", "甘之如饴"],
    ["功亏一溃", "功亏一篑"],
    ["故伎重演", "故技重演"],
    ["鬼鬼崇崇", "鬼鬼祟祟"],
    ["汗流夹背", "汗流浃背"],
    ["涣然一新", "焕然一新", "「涣然」用于涣然冰释"],
    ["黄梁美梦", "黄粱美梦"],
    ["记忆尤新", "记忆犹新"],
    ["坚苦奋斗", "艰苦奋斗"],
    ["金榜提名", "金榜题名"],
    ["精兵减政", "精兵简政"],
    ["刻不容暖", "刻不容缓"],
    ["雷励风行", "雷厉风行"],
    ["厉精图治", "励精图治"],
    ["络意不绝", "络绎不绝"],
    ["名符其实", "名副其实"],
    ["明查秋毫", "明察秋毫"],
    ["磨拳擦掌", "摩拳擦掌"],
    ["目不遐接", "目不暇接"],
    ["呕心历血", "呕心沥血"],
    ["旁证博引", "旁征博引"],
    ["破斧沉舟", "破釜沉舟"],
    ["铺张浪废", "铺张浪费"],
    ["前赴后继", "前仆后继"],
    ["巧夺天功", "巧夺天工"],
    ["惹事生非", "惹是生非"],
    ["人情事故", "人情世故"],
    ["如火如茶", "如火如荼"],
    ["山青水秀", "山清水秀"],
    ["身体历行", "身体力行"],
    ["声名雀起", "声名鹊起"],
    ["食不裹腹", "食不果腹"],
    ["始作勇者", "始作俑者"],
    ["试目以待", "拭目以待"],
    ["随声附合", "随声附和"],
    ["谈笑风声", "谈笑风生"],
    ["提纲契领", "提纲挈领"],
    ["天翻地复", "天翻地覆"],
    ["挺而走险", "铤而走险"],
    ["推心至腹", "推心置腹"],
    ["完壁归赵", "完璧归赵"],
    ["委屈求全", "委曲求全"],
    ["无耻之忧", "无耻之尤"],
    ["无精打彩", "无精打采"],
    ["没精打彩", "没精打采"],
    ["无庸置疑", "毋庸置疑"],
    ["兴高彩烈", "兴高采烈"],
    ["修养生息", "休养生息"],
    ["悬梁刺骨", "悬梁刺股"],
    ["掩耳盗玲", "掩耳盗铃"],
    ["杨长避短", "扬长避短"],
    ["一如继往", "一如既往"],
    ["一泄千里", "一泻千里"],
    ["义气用事", "意气用事"],
    ["因地治宜", "因地制宜"],
    ["饮鸠止渴", "饮鸩止渴"],
    ["忧柔寡断", "优柔寡断"],
    ["有持无恐", "有恃无恐"],
    ["余音绕粱", "余音绕梁"],
    ["怨天由人", "怨天尤人"],
    ["张慌失措", "张皇失措"],
    ["真知卓见", "真知灼见"],
    ["震耳欲笼", "震耳欲聋"],
    ["直接了当", "直截了当"],
    ["指手划脚", "指手画脚"],
    ["众口烁金", "众口铄金"],
    ["诛连九族", "株连九族"],
    ["自爆自弃", "自暴自弃"],
    ["白壁微瑕", "白璧微瑕"],
    ["斑门弄斧", "班门弄斧"],
    ["暴珍天物", "暴殄天物"],
    ["变本加利", "变本加厉"],
    ["不寒而粟", "不寒而栗"],
    ["不加思索", "不假思索"],
    ["不记其数", "不计其数"],
    ["不削一顾", "不屑一顾"],
    ["惨绝人环", "惨绝人寰"],
    ["曾出不穷", "层出不穷"],
    ["查言观色", "察言观色"],
    ["称人之危", "乘人之危"],
    ["出类拔粹", "出类拔萃"],
    ["粗制烂造", "粗制滥造"],
    ["大发雷庭", "大发雷霆"],
    ["大名顶顶", "大名鼎鼎"],
    ["带罪立功", "戴罪立功"],
    ["淡薄名利", "淡泊名利"],
    ["得不尝失", "得不偿失"],
    ["顶礼模拜", "顶礼膜拜"],
    ["断章取意", "断章取义"],
    ["对证下药", "对症下药"],
    ["耳儒目染", "耳濡目染"],
    ["发人深醒", "发人深省"],
    ["翻天复地", "翻天覆地"],
    ["飞扬拔扈", "飞扬跋扈"],
    ["风驰电彻", "风驰电掣"],
    ["风糜一时", "风靡一时"],
    ["凤毛鳞角", "凤毛麟角"],
    ["付衍了事", "敷衍了事"],
    ["高瞻远嘱", "高瞻远瞩"],
    ["隔靴骚痒", "隔靴搔痒"],
    ["孤注一执", "孤注一掷"],
    ["顾名思意", "顾名思义"],
    ["冠免堂皇", "冠冕堂皇"],
    ["过尤不及", "过犹不及"],
    ["海市唇楼", "海市蜃楼"],
    ["含辛如苦", "含辛茹苦"],
    ["好高鹜远", "好高骛远", "「骛」是追求；「鹜」用于趋之若鹜"],
    ["轰堂大笑", "哄堂大笑"],
    ["乎之欲出", "呼之欲出"],
    ["虎视耽耽", "虎视眈眈"],
    ["划蛇添足", "画蛇添足"],
    ["换然冰释", "涣然冰释"],
    ["挥撒自如", "挥洒自如"],
    ["浑浑恶恶", "浑浑噩噩"],
    ["混水摸鱼", "浑水摸鱼"],
    ["既往不究", "既往不咎"],
    ["坚韧不拨", "坚韧不拔"],
    ["娇揉造作", "矫揉造作"],
    ["金壁辉煌", "金碧辉煌"],
    ["竞竞业业", "兢兢业业"],
    ["久负胜名", "久负盛名"],
    ["鞠躬尽粹", "鞠躬尽瘁"],
    ["开诚不公", "开诚布公"],
    ["苦心孤旨", "苦心孤诣"],
    ["宽洪大量", "宽宏大量"],
    ["老奸巨滑", "老奸巨猾"],
    ["雷霆万均", "雷霆万钧"],
    ["力挽狂蓝", "力挽狂澜"],
    ["连篇累椟", "连篇累牍"],
    ["良秀不齐", "良莠不齐"],
    ["廖廖无几", "寥寥无几"],
    ["流言非语", "流言蜚语"],
    ["另辟溪径", "另辟蹊径"],
    ["龙盘虎据", "龙盘虎踞"],
    ["买牍还珠", "买椟还珠"],
    ["满腹经伦", "满腹经纶"],
    ["茅舍顿开", "茅塞顿开"],
    ["迷天大谎", "弥天大谎"],
    ["密而不宣", "秘而不宣"],
    ["面面相虚", "面面相觑"],
    ["名列前矛", "名列前茅"],
    ["明火执杖", "明火执仗"],
    ["瞑思苦想", "冥思苦想"],
    ["模凌两可", "模棱两可"],
    ["莫不关心", "漠不关心"],
    ["目登口呆", "目瞪口呆"],
    ["南辕北撤", "南辕北辙"],
    ["凭心而论", "平心而论"],
    ["千均一发", "千钧一发"],
    ["前车之监", "前车之鉴"],
    ["潜移墨化", "潜移默化"],
    ["强努之末", "强弩之末"],
    ["巧装打扮", "乔装打扮"],
    ["青出于兰", "青出于蓝"],
    ["轻歌慢舞", "轻歌曼舞"],
    ["磬竹难书", "罄竹难书"],
    ["穷兵独武", "穷兵黩武"],
    ["曲指可数", "屈指可数"],
    ["人才倍出", "人才辈出"],
    ["忍俊不经", "忍俊不禁"],
    ["如愿以尝", "如愿以偿"],
    ["入不付出", "入不敷出"],
    ["弱不经风", "弱不禁风"],
    ["三翻五次", "三番五次"],
    ["杀一警百", "杀一儆百"],
    ["身临其镜", "身临其境"],
    ["生灵涂碳", "生灵涂炭"],
    ["声色俱历", "声色俱厉"],
    ["拾人牙惠", "拾人牙慧"],
    ["守株待免", "守株待兔"],
    ["受益非浅", "受益匪浅"],
    ["水乳交溶", "水乳交融"],
    ["司空见贯", "司空见惯"],
    ["肆无忌弹", "肆无忌惮"],
    ["唐而皇之", "堂而皇之"],
    ["蹄笑皆非", "啼笑皆非"],
    ["提心掉胆", "提心吊胆"],
    ["挑拔离间", "挑拨离间"],
    ["同仇敌慨", "同仇敌忾"],
    ["脱影而出", "脱颖而出"],
    ["歪风斜气", "歪风邪气"],
    ["万赖俱寂", "万籁俱寂"],
    ["妄自非薄", "妄自菲薄"],
    ["望风披糜", "望风披靡"],
    ["望文生意", "望文生义"],
    ["温文而雅", "温文尔雅"],
    ["无动于中", "无动于衷"],
    ["无记于事", "无济于事"],
    ["无可耐何", "无可奈何"],
    ["喜出忘外", "喜出望外"],
    ["先发治人", "先发制人"],
    ["相辅相承", "相辅相成"],
    ["相孺以沫", "相濡以沫"],
    ["想入菲菲", "想入非非"],
    ["消声匿迹", "销声匿迹"],
    ["小心亦亦", "小心翼翼"],
    ["笑容可菊", "笑容可掬"],
    ["秀外惠中", "秀外慧中"],
    ["新陈代射", "新陈代谢"],
    ["循规导矩", "循规蹈矩"],
    ["拔苗助长", "揠苗助长"],
    ["言简意该", "言简意赅"],
    ["眼花撩乱", "眼花缭乱"],
    ["杨眉吐气", "扬眉吐气"],
    ["洋洋撒撒", "洋洋洒洒"],
    ["一股作气", "一鼓作气"],
    ["一气喝成", "一气呵成"],
    ["一踏糊涂", "一塌糊涂"],
    ["一文不明", "一文不名"],
    ["义无返顾", "义无反顾"],
    ["与日具增", "与日俱增"],
    ["渊远流长", "源远流长"],
    ["战战竞竞", "战战兢兢"],
    ["重蹈复辙", "重蹈覆辙"],
    ["珠联壁合", "珠联璧合"],
    ["专心至志", "专心致志"],
    ["装腔作式", "装腔作势"],
    ["坐想其成", "坐享其成"],
    ["毛骨耸然", "毛骨悚然"],
    ["胆颤心惊", "胆战心惊"],
    // —— 常用词 / 网文高频易错词 ——
    ["针贬", "针砭"],
    ["脉膊", "脉搏"],
    ["松驰", "松弛"],
    ["渡假", "度假", "「度」用于度假、度过；「渡」用于渡河、渡劫"],
    ["装祯", "装帧"],
    ["气慨", "气概"],
    ["修茸", "修葺"],
    ["峻工", "竣工"],
    ["渲泄", "宣泄"],
    ["寒喧", "寒暄"],
    ["九宵", "九霄"],
    ["幅射", "辐射"],
    ["膺品", "赝品"],
    ["蜇伏", "蛰伏"],
    ["坐阵", "坐镇"],
    ["凑和", "凑合"],
    ["哈蜜瓜", "哈密瓜"],
    ["老俩口", "老两口"],
    ["姿式", "姿势"],
    ["陷井", "陷阱"],
    ["兰天", "蓝天"],
    ["忘纪", "忘记"],
    ["打腊", "打蜡"],
    ["膨涨", "膨胀"],
    ["糟踏", "糟蹋"],
    ["沉缅", "沉湎"],
    ["防碍", "妨碍"],
    ["震憾", "震撼"],
    ["涅盘", "涅槃"],
    ["殒落", "陨落"],
    ["桎锢", "桎梏"],
    ["杀戳", "杀戮"],
    ["震摄", "震慑"],
    ["威摄", "威慑"],
    ["连漪", "涟漪"],
    ["班斓", "斑斓"],
    ["挣嵘", "峥嵘"],
    ["徜佯", "徜徉"],
    ["排徊", "徘徊"],
    ["滂礴", "磅礴"],
    ["暴唳", "暴戾"],
    ["桀傲", "桀骜"],
    ["宠逆", "宠溺"],
    ["暖昧", "暧昧"],
    ["决别", "诀别"],
    ["决窍", "诀窍"],
  ];

  const COMMON_TYPOS = Object.freeze(TYPO_PAIRS.map(function (p) {
    const entry = { wrong: p[0], right: p[1] };
    if (p[2]) entry.note = p[2];
    return Object.freeze(entry);
  }));

  // 校验并归一化一条词典条目；非法返回 null（容忍不抛错）。
  function normalizeTypo(entry) {
    if (!entry || typeof entry !== "object") return null;
    const wrong = typeof entry.wrong === "string" ? entry.wrong : "";
    const right = typeof entry.right === "string" ? entry.right : "";
    if (!wrong || !right || wrong === right) return null;
    if (right.indexOf(wrong) !== -1) return null; // 正形包含错形会误报，拒绝
    const out = { wrong: wrong, right: right };
    if (typeof entry.note === "string" && entry.note) out.note = entry.note;
    return out;
  }

  /**
   * 错别字扫描：逐章扫描标题+正文，只匹配 wrong 串，正形出现不误报。
   * @param {Array|object} chapters 章节数组（或 { chapters }）
   * @param {object} [options]
   * @param {Array} [options.extraTypos] 追加自定义词典 [{wrong,right,note?}]；
   *   与内置同 wrong 时以自定义为准；非法条目忽略。
   * @param {boolean} [options.includeTrashed=false]
   * @returns {{hits:Array<{wrong:string,right:string,chapterIndex:number,
   *   chapterTitle:string,count:number,
   *   contexts:Array<{before:string,match:string,after:string}>}>,
   *   totalHits:number, totalKinds:number}}
   *   hits 每种错别字每章一条，contexts 每条最多 3 处；
   *   按该错别字的全书总次数降序，其次本章次数降序、章节下标升序。
   */
  function scanTypos(chapters, options) {
    const opts = options && typeof options === "object" ? options : {};
    const live = liveChapters(chapters, !!opts.includeTrashed);

    const dict = new Map();
    for (const e of COMMON_TYPOS) dict.set(e.wrong, e);
    if (Array.isArray(opts.extraTypos)) {
      for (const raw of opts.extraTypos) {
        const e = normalizeTypo(raw);
        if (e) dict.set(e.wrong, e); // 自定义覆盖内置
      }
    }
    const entries = Array.from(dict.values());

    const hits = [];
    const kindTotals = new Map();
    let totalHits = 0;
    for (const ch of live) {
      for (const e of entries) {
        const contexts = [];
        let count = findOccurrences(ch.title, e.wrong, 3, contexts);
        count += findOccurrences(ch.content, e.wrong, 3, contexts);
        if (count > 0) {
          hits.push({
            wrong: e.wrong,
            right: e.right,
            chapterIndex: ch.index,
            chapterTitle: ch.title,
            count: count,
            contexts: contexts,
          });
          kindTotals.set(e.wrong, (kindTotals.get(e.wrong) || 0) + count);
          totalHits += count;
        }
      }
    }
    hits.sort(function (a, b) {
      return (kindTotals.get(b.wrong) - kindTotals.get(a.wrong)) ||
        (b.count - a.count) ||
        (a.chapterIndex - b.chapterIndex) ||
        cmpStr(a.wrong, b.wrong);
    });
    return { hits: hits, totalHits: totalHits, totalKinds: kindTotals.size };
  }

  /* ================================================================
   * 2. 高频重复词组
   *
   * 统计口径：只在汉字序列内切 n-gram，标点/空白/拉丁字母/数字都会断开，
   * 不会拼出跨句的假词组；只数正文。
   *
   * 功能词过滤策略（宁可漏掉弱信号，也不让榜单被语法组合占满）：
   *   STOP_CHARS 收高频虚词与高频功能字（的了是我你他她它们这那在有和就都
   *   不也人个上中大来去说看想知道没有一个什么怎么 等）。
   *   - 2 字词组：两字皆为 STOP（如 知道/没有/一个/什么/怎么/他说/想要）
   *     或命中功能词组表（现在/今天/开始/马上…）才过滤；只含一个功能字
   *     的内容词保留（如 人物/大山/上山/说话/看见/山上），它们正是作者
   *     需要自查的重复用词。
   *   - 3~4 字词组：含 >=2 个 STOP 字（如 心中一动、看得见他）、首字为
   *     代词/指示词（我你他她它这那，如 他微微）、首字为语气助词
   *     （的着吗呢吧…）、尾字为助词（的了着过地得吗呢吧…，如 慢慢地、
   *     笑得开心）、命中功能词组表、或全为同一字（哈哈哈）时过滤；
   *     只含 1 个功能字的保留（如 眼中闪过、微微一笑、嘴角上扬）。
   *   代价：个别含两个功能字的真词组（如 与众不同、地下城堡）会被过滤，
   *   口头禅榜（catchphraseDensity）可补上这类固定搭配的检查。
   *
   * 包含去重：按长度从长到短处理；短词组若被某个已保留的长词组包含，
   * 且长词组次数 >= 短词组次数的 90%，只保留长词组（如 宗门弟子 与
   * 宗门 同频时只留前者）。长词组本身被更长词组淘汰时，不再用它淘汰
   * 短词组，避免连锁过度删除。
   * ================================================================ */

  const STOP_CHARS = new Set(
    "的了是我你他她它们这那在有和就都不也人个上中大来去说看想知道没有一个什么怎么" +
    "还又再把被让给为以之而但却若或已将要会能可应须必得地着过吗呢吧啊呀哦嗯嘛啦哇" +
    "谁哪为何此其与及于向往朝跟同共并且则便即乃每各某另该时候后未曾刚仅只皆俱均" +
    "现经需因所且者里样前起听下外"
  );
  const EDGE_FIRST = new Set("的着吗呢吧啊呀哦嗯嘛啦哇");
  const EDGE_LAST = new Set("的了着过地得吗呢吧啊呀哦嗯嘛啦哇");
  const PRONOUN_FIRST = new Set("我你他她它这那们"); // 「们」打头几乎必是切分碎片
  const STOP_PHRASES = new Set([
    "现在", "今天", "明天", "昨天", "刚才", "开始", "继续", "马上", "立刻",
    "然后", "虽然", "然而", "如果", "自己", "认为", "觉得", "应当", "其实",
    "哪怕", "即使", "况且", "否则", "总共", "经常", "各种", "各自", "每天",
    "每次", "每当", "早上", "晚上", "中午", "下午", "夜里", "今晚", "明早",
    "走了", "来了", "去了", "到了", "好了", "行了", "算了", "罢了", "够了",
    "好的", "的确", "就算", "都好", "也好", "也许", "只好", "太多", "太好",
    "更加", "最好", "最后", "最多", "最少", "下次", "正在", "需要",
    "这时候", "那时候", "什么时候", "怎么样", "什么样", "没什么", "不知道",
    "有没有", "是不是", "会不会", "能不能", "要不要", "想不想",
  ]);

  function isNoisePhrase(p) {
    if (STOP_PHRASES.has(p)) return true;
    let stopCount = 0;
    let allSame = true;
    for (let i = 0; i < p.length; i++) {
      if (STOP_CHARS.has(p[i])) stopCount++;
      if (p[i] !== p[0]) allSame = false;
    }
    if (allSame) return true;
    if (p.length <= 2) return stopCount >= 2;
    if (stopCount >= 2) return true;
    if (PRONOUN_FIRST.has(p[0])) return true;
    if (EDGE_FIRST.has(p[0])) return true;
    if (EDGE_LAST.has(p[p.length - 1])) return true;
    return false;
  }

  const HAN_RUN = /[㐀-䶿一-鿿豈-﫿]+/g;

  /**
   * 2~4 字高频重复词组榜（跨章，正文）。
   * @param {Array|object} chapters
   * @param {object} [options]
   * @param {number} [options.minCount=5] 最低出现次数
   * @param {number} [options.limit=30] 返回条数上限
   * @param {number[]} [options.nRange=[2,3,4]] 词组长度集合
   * @param {number} [options.minTotalWords=100] 全书字数低于此值直接返回 []
   *   （样本太少时每万字密度没有意义；可调低以便短篇/测试使用）
   * @param {boolean} [options.includeTrashed=false]
   * @returns {Array<{phrase:string,count:number,chapterCount:number,per10k:number}>}
   *   按次数降序、长度降序、词组字典序升序；per10k 为每万字出现次数。
   */
  function frequentPhrases(chapters, options) {
    const opts = options && typeof options === "object" ? options : {};
    const live = liveChapters(chapters, !!opts.includeTrashed);
    const totalWords = totalWordsOf(live);
    const minTotalWords = Number.isFinite(opts.minTotalWords) && opts.minTotalWords >= 0
      ? opts.minTotalWords : 100;
    if (totalWords < minTotalWords || totalWords === 0) return [];

    const minCount = posInt(opts.minCount, 5);
    const limit = opts.limit === 0 ? 0 : posInt(opts.limit, 30);
    if (limit === 0) return [];
    let nRange = [2, 3, 4];
    if (Array.isArray(opts.nRange)) {
      const cleaned = Array.from(new Set(
        opts.nRange.filter(function (n) {
          return Number.isInteger(n) && n >= 1 && n <= 8;
        })
      )).sort(function (a, b) { return a - b; });
      if (cleaned.length) nRange = cleaned;
    }

    // phrase -> { count, chapters:Set<chapterIndex> }
    const stats = new Map();
    for (const ch of live) {
      const runs = ch.content.match(HAN_RUN) || [];
      for (const run of runs) {
        for (const n of nRange) {
          for (let i = 0; i + n <= run.length; i++) {
            const phrase = run.slice(i, i + n);
            let s = stats.get(phrase);
            if (!s) { s = { count: 0, chapters: new Set() }; stats.set(phrase, s); }
            s.count++;
            s.chapters.add(ch.index);
          }
        }
      }
    }

    const candidates = [];
    for (const pair of stats) {
      const phrase = pair[0], s = pair[1];
      if (s.count >= minCount && !isNoisePhrase(phrase)) {
        candidates.push({
          phrase: phrase,
          count: s.count,
          chapterCount: s.chapters.size,
        });
      }
    }

    // 包含去重：长 -> 短；已保留长词组的子串且次数比 >=90% 的短词组淘汰。
    // 枚举长词组的全部真子串查表，避免候选两两比较的 O(n^2)。
    const byPhrase = new Map(candidates.map(function (c) { return [c.phrase, c]; }));
    const removed = new Set();
    const lengthsDesc = Array.from(new Set(candidates.map(function (c) {
      return c.phrase.length;
    }))).sort(function (a, b) { return b - a; });
    for (const len of lengthsDesc) {
      for (const c of candidates) {
        if (c.phrase.length !== len || removed.has(c.phrase)) continue;
        // c 已保留（更长者处理完后它未被淘汰），用它淘汰其子串
        for (let subLen = 1; subLen < len; subLen++) {
          for (let i = 0; i + subLen <= len; i++) {
            const sub = c.phrase.slice(i, i + subLen);
            const target = byPhrase.get(sub);
            if (target && !removed.has(sub) && c.count >= target.count * 0.9) {
              removed.add(sub);
            }
          }
        }
      }
    }

    const kept = candidates.filter(function (c) { return !removed.has(c.phrase); });
    kept.sort(function (a, b) {
      return (b.count - a.count) ||
        (b.phrase.length - a.phrase.length) ||
        cmpStr(a.phrase, b.phrase);
    });
    return kept.slice(0, limit).map(function (c) {
      return {
        phrase: c.phrase,
        count: c.count,
        chapterCount: c.chapterCount,
        per10k: round2(c.count * 10000 / totalWords),
      };
    });
  }

  /* ================================================================
   * 3. 口头禅 / 副词密度
   * ================================================================ */

  const CATCHPHRASES = Object.freeze([
    "突然", "忽然", "微微", "淡淡", "缓缓", "轻轻", "静静", "默默", "悄悄",
    "渐渐", "慢慢", "冷冷", "狠狠", "死死", "紧紧", "深深", "浅浅", "幽幽",
    "悠悠", "仿佛", "似乎", "好像", "竟然", "居然", "果然", "当然", "显然",
    "顿时", "瞬间", "刹那", "猛然", "陡然", "蓦然", "倏然", "赫然", "霍然",
    "哗然", "不禁", "忍不住", "下意识", "不由自主", "情不自禁", "不由得",
    "微微一笑", "嘴角上扬", "嘴角勾起", "眉头一皱", "眉头紧锁", "心中一动",
    "心头一震", "眼中闪过", "瞳孔一缩", "深吸一口气", "倒吸一口凉气",
    "微微颔首", "点了点头", "摇了摇头", "叹了口气", "愣了一下", "回过神来",
    "若有所思", "不动声色", "面无表情", "似笑非笑", "哭笑不得",
  ]);

  // 密度分级阈值：per10k < normal 正常；[normal, high) 偏多；
  // [high, excessive] 过多；> excessive 泛滥。
  const DEFAULT_THRESHOLDS = { normal: 2, high: 5, excessive: 10 };

  function normalizeThresholds(raw) {
    let t = null;
    if (Array.isArray(raw) && raw.length >= 3) {
      t = { normal: raw[0], high: raw[1], excessive: raw[2] };
    } else if (raw && typeof raw === "object") {
      t = { normal: raw.normal, high: raw.high, excessive: raw.excessive };
    }
    if (t && Number.isFinite(t.normal) && Number.isFinite(t.high) &&
        Number.isFinite(t.excessive) &&
        t.normal > 0 && t.normal < t.high && t.high < t.excessive) {
      return t;
    }
    return { normal: 2, high: 5, excessive: 10 };
  }

  function densityLevel(per10k, t) {
    if (per10k < t.normal) return "正常";
    if (per10k < t.high) return "偏多";
    if (per10k <= t.excessive) return "过多";
    return "泛滥";
  }

  /**
   * 口头禅/副词密度榜（正文）。每个词独立计数（「微微一笑」同时计入
   * 「微微」与「微微一笑」），非重叠匹配。
   * @param {Array|object} chapters
   * @param {object} [options]
   * @param {string[]} [options.words] 自定义词表（替换内置表）
   * @param {string[]} [options.extraWords] 追加到词表（与内置/words 去重）
   * @param {object|number[]} [options.thresholds] 分级阈值，
   *   {normal:2, high:5, excessive:10} 或 [2,5,10]；非法时用默认值。
   * @param {boolean} [options.includeTrashed=false]
   * @returns {Array<{word:string,count:number,per10k:number,level:string}>}
   *   只含 count>0，按每万字密度降序（同密度按次数降序、词字典序升序）；
   *   数组上另挂 totalWords 属性（全书正文字数，JSON 序列化时不保留，
   *   需要持久化时请用 worduseReport 的 totalWords 字段）。
   */
  function catchphraseDensity(chapters, options) {
    const opts = options && typeof options === "object" ? options : {};
    const live = liveChapters(chapters, !!opts.includeTrashed);
    const totalWords = totalWordsOf(live);
    const thresholds = normalizeThresholds(opts.thresholds);

    let words = Array.isArray(opts.words) ? opts.words.slice() : CATCHPHRASES.slice();
    if (Array.isArray(opts.extraWords)) words = words.concat(opts.extraWords);
    const seen = new Set();
    words = words.filter(function (w) {
      if (typeof w !== "string" || !w || seen.has(w)) return false;
      seen.add(w);
      return true;
    });

    const result = [];
    if (totalWords > 0) {
      for (const word of words) {
        let count = 0;
        for (const ch of live) count += findOccurrences(ch.content, word, 0, null);
        if (count > 0) {
          const per10k = count * 10000 / totalWords; // 先乘后除，避免密度恰在分级边界时浮点误差
          result.push({
            word: word,
            count: count,
            per10k: round2(per10k),
            level: densityLevel(per10k, thresholds),
          });
        }
      }
      result.sort(function (a, b) {
        return (b.per10k - a.per10k) || (b.count - a.count) || cmpStr(a.word, b.word);
      });
    }
    result.totalWords = totalWords;
    return result;
  }

  /* ================================================================
   * 4. 阅读时长
   * ================================================================ */

  /**
   * 分钟数格式化：「约 3 小时 25 分钟」。
   * 非法/负数按 0 处理（「约 0 分钟」）；不足 1 分钟为「不足 1 分钟」；
   * 四舍五入到整分钟；>=24 小时带天数；为 0 的单位省略。
   */
  function formatDuration(minutes) {
    const m = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
    if (m === 0) return "约 0 分钟";
    const total = Math.round(m);
    if (total === 0) return "不足 1 分钟";
    const days = Math.floor(total / 1440);
    const hours = Math.floor((total % 1440) / 60);
    const mins = total % 60;
    const parts = [];
    if (days) parts.push(days + " 天");
    if (hours) parts.push(hours + " 小时");
    if (mins || !parts.length) parts.push(mins + " 分钟");
    return "约 " + parts.join(" ");
  }

  /**
   * 全书字数与阅读时长（正文）。
   * @param {Array|object} chapters
   * @param {object} [options]
   * @param {number} [options.silentPerMinute=400] 默读速度（字/分钟）
   * @param {number} [options.aloudPerMinute=240] 朗读速度（字/分钟）
   * @param {boolean} [options.includeTrashed=false]
   * @returns {{totalWords:number, chapterCount:number, avgChapterWords:number,
   *   silentPerMinute:number, aloudPerMinute:number,
   *   silentMinutes:number, aloudMinutes:number,
   *   avgChapterSilentMinutes:number, avgChapterAloudMinutes:number,
   *   chapters:Array<{chapterIndex:number,chapterTitle:string,words:number,
   *     silentMinutes:number,aloudMinutes:number}>}}
   *   分钟数保留 2 位小数，展示时可用 formatDuration 格式化。
   */
  function readingTime(chapters, options) {
    const opts = options && typeof options === "object" ? options : {};
    const live = liveChapters(chapters, !!opts.includeTrashed);
    const silentPerMinute = posNum(opts.silentPerMinute, 400);
    const aloudPerMinute = posNum(opts.aloudPerMinute, 240);

    let totalWords = 0;
    const perChapter = live.map(function (ch) {
      const words = nonSpaceLen(ch.content);
      totalWords += words;
      return {
        chapterIndex: ch.index,
        chapterTitle: ch.title,
        words: words,
        silentMinutes: round2(words / silentPerMinute),
        aloudMinutes: round2(words / aloudPerMinute),
      };
    });
    const chapterCount = live.length;
    const avgChapterWords = chapterCount ? totalWords / chapterCount : 0;
    return {
      totalWords: totalWords,
      chapterCount: chapterCount,
      avgChapterWords: round2(avgChapterWords),
      silentPerMinute: silentPerMinute,
      aloudPerMinute: aloudPerMinute,
      silentMinutes: round2(totalWords / silentPerMinute),
      aloudMinutes: round2(totalWords / aloudPerMinute),
      avgChapterSilentMinutes: round2(avgChapterWords / silentPerMinute),
      avgChapterAloudMinutes: round2(avgChapterWords / aloudPerMinute),
      chapters: perChapter,
    };
  }

  /* ================================================================
   * 5. 汇总报告
   * ================================================================ */

  /**
   * 用词健康报告：汇总错别字 / 高频词组 / 口头禅密度 / 阅读时长，
   * 并给出一句话健康提示数组。
   * @param {Array|object} chapters
   * @param {object} [options] 透传给各子函数的选项：
   *   - 扁平写法：extraTypos、minCount、limit、nRange、minTotalWords、
   *     words、extraWords、thresholds、silentPerMinute、aloudPerMinute、
   *     includeTrashed 直接写在 options 上即可；
   *   - 分组写法：options.typos / options.frequent / options.catchphrase /
   *     options.reading 分别传给对应子函数（同名字段以分组为准）。
   * @returns {{totalWords:number, chapterCount:number,
   *   typos:object, frequentPhrases:Array, catchphrases:Array,
   *   readingTime:object, hints:string[],
   *   summary:{typoHits:number, typoKinds:number,
   *     floodedCatchphrases:string[], excessiveCatchphrases:string[]}}}
   */
  function worduseReport(chapters, options) {
    const opts = options && typeof options === "object" ? options : {};
    const sub = function (group) {
      const g = opts[group] && typeof opts[group] === "object" ? opts[group] : {};
      return Object.assign({}, opts, g);
    };

    const typos = scanTypos(chapters, sub("typos"));
    const frequent = frequentPhrases(chapters, sub("frequent"));
    const catchphrases = catchphraseDensity(chapters, sub("catchphrase"));
    const reading = readingTime(chapters, sub("reading"));
    const totalWords = reading.totalWords;

    const flooded = catchphrases.filter(function (c) { return c.level === "泛滥"; });
    const excessive = catchphrases.filter(function (c) { return c.level === "过多"; });

    const hints = [];
    if (reading.chapterCount === 0 || totalWords === 0) {
      hints.push("暂无正文，先写一章再来看用词报告。");
    } else {
      if (typos.totalHits > 0) {
        const top = typos.hits[0];
        let topTotal = 0;
        for (const h of typos.hits) if (h.wrong === top.wrong) topTotal += h.count;
        hints.push("发现 " + typos.totalHits + " 处疑似错别字（" + typos.totalKinds +
          " 种），最常见的是「" + top.wrong + "」应为「" + top.right + "」（" +
          topTotal + " 次），建议逐章核对。");
      } else {
        hints.push("未发现词典内的常见错别字。");
      }
      if (flooded.length) {
        hints.push("口头禅泛滥：" + flooded.map(function (c) {
          return "「" + c.word + "」每万字约 " + c.per10k + " 次";
        }).join("、") + "，建议替换或删减一部分。");
      }
      if (excessive.length) {
        hints.push("口头禅偏多：" + excessive.slice(0, 5).map(function (c) {
          return "「" + c.word + "」每万字约 " + c.per10k + " 次";
        }).join("、") + "，留意是否可换一种说法。");
      }
      if (frequent.length && frequent[0].per10k >= 10) {
        hints.push("最高频词组是「" + frequent[0].phrase + "」，全书出现 " +
          frequent[0].count + " 次（每万字约 " + frequent[0].per10k +
          " 次），留意是否重复用词。");
      }
      hints.push("全书约 " + totalWords + " 字，默读" +
        formatDuration(reading.silentMinutes) + "，朗读" +
        formatDuration(reading.aloudMinutes) + "。");
    }

    return {
      totalWords: totalWords,
      chapterCount: reading.chapterCount,
      typos: typos,
      frequentPhrases: frequent,
      // 转为普通数组（去掉 totalWords 附加属性），保证 JSON 序列化干净
      catchphrases: catchphrases.slice(),
      readingTime: reading,
      hints: hints,
      summary: {
        typoHits: typos.totalHits,
        typoKinds: typos.totalKinds,
        floodedCatchphrases: flooded.map(function (c) { return c.word; }),
        excessiveCatchphrases: excessive.map(function (c) { return c.word; }),
      },
    };
  }

  return {
    COMMON_TYPOS: COMMON_TYPOS,
    CATCHPHRASES: CATCHPHRASES,
    DEFAULT_THRESHOLDS: Object.freeze({
      normal: DEFAULT_THRESHOLDS.normal,
      high: DEFAULT_THRESHOLDS.high,
      excessive: DEFAULT_THRESHOLDS.excessive,
    }),
    scanTypos: scanTypos,
    frequentPhrases: frequentPhrases,
    catchphraseDensity: catchphraseDensity,
    readingTime: readingTime,
    formatDuration: formatDuration,
    worduseReport: worduseReport,
  };
});
