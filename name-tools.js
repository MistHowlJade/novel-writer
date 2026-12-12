"use strict";
/*
 * 墨间 · 本地起名器纯函数模块（name-tools，不用 AI、零依赖）
 * 浏览器中挂到 window.MojianNameTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库，也不使用 Math.random。
 *
 * 可复现性：所有生成函数都接受 seed（数字或字符串）。同 seed + 同参数 => 同结果。
 * 省略 seed 时使用固定默认种子，因此每次调用结果相同；UI 若想每点一次换一批，
 * 应由调用方传入变化的 seed（例如 Date.now() 或递增计数）。
 *
 * API：
 *   generatePersonNames({count=20, gender, style, surname, seed})
 *     gender: 'male'|'female'|'any'（默认 any）；style: 'modern'|'ancient'|'xianxia'|'wuxia'（默认 modern）
 *     surname: 指定姓氏（含复姓，如 '欧阳'），省略则随机抽（约 12% 复姓）
 *     => [{name, surname, givenName, meaningHint, gender, style}]，已去重，单/双字名混合
 *   generatePlaceNames({count=20, style, seed})
 *     style: 'modern'|'ancient'|'xianxia'|'wuxia'|'any'（默认 any）
 *     => [{name, style, kind, suffix}]，kind 如 城市/街道/宗门/山庄，suffix 为实际后缀
 *   generateItemNames({count=20, kind, seed})
 *     kind: 'weapon'|'skill'|'pill'|'treasure'|'any'（默认 any）
 *     => [{name, kind, grade, displayName}]，grade 为品阶（灵器/玄阶中品/三品…），
 *        displayName = name + '·' + grade（品阶后缀版，name 本身不带品阶，方便直接用作设定名）
 *   generateBookTitles({count=20, genre, keywords, seed})
 *     genre: 'xianxia'|'wuxia'|'urban'|'romance'|'scifi'|'fantasy'|'history'|'mystery'|'any'
 *            也接受中文别名（仙侠/武侠/都市/言情/科幻/玄幻/历史/悬疑），默认 any
 *     keywords: 字符串数组（或单个字符串）；非空时每个书名都至少包含一个关键词
 *     => [{title, genre, genreLabel, form, formLabel}]，form: 'web'（网文风）|'literary'（文艺风）
 *   nameScore(name) => {score, warnings, length, rareChars, tones}
 *     顺口度粗评（0–100）：长度、重复/叠字、生僻字（常用字表子集）、声调搭配（小声调表）。
 *     tones 为逐字声调（1–4，表外字为 null）；仅作参考，不是语言学结论。
 *   createRng(seed) => () => [0,1)  mulberry32 PRNG，供调用方复用同一可复现随机源。
 *
 * 通用约定：
 *   - count 取整并钳制到 0–200；count=0 返回 []；非法 count 用默认值 20。
 *   - 非法 gender/style/kind/genre 不抛错，分别回退到 any/modern/any/any。
 *   - 结果去重；若组合空间不足以凑满 count（尝试上限 count*80+200 次），返回少于 count 条。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianNameTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  /* ---------------- PRNG：mulberry32 + 种子哈希 ---------------- */

  // 任意 seed -> uint32。数字直接取整；字符串走 FNV-1a；省略用固定默认种子 1。
  function hashSeed(seed) {
    if (seed == null) return 1;
    if (typeof seed === "number" && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
    const s = String(seed);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function createRng(seed) {
    let a = hashSeed(seed);
    return function rng() {
      a = (a + 0x6d2b79f5) | 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), 1 | t);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

  /* ---------------- 参数归一化 ---------------- */

  const MAX_COUNT = 200;
  function normCount(v, fallback) {
    if (v == null) return fallback;
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(MAX_COUNT, Math.max(0, n));
  }
  function normEnum(v, allowed, fallback) {
    return allowed.indexOf(v) !== -1 ? v : fallback;
  }
  function optsOf(v) { return v && typeof v === "object" ? v : {}; }

  // 反复调用 make() 直到凑满 count 条不重复（keyFn 取去重键），有尝试上限防死循环。
  function generateUnique(count, make, keyFn) {
    const out = [];
    const seen = new Set();
    const maxAttempts = count * 80 + 200;
    for (let i = 0; i < maxAttempts && out.length < count; i++) {
      const item = make();
      const key = keyFn(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  /* ---------------- 姓氏库 ---------------- */

  // 常见单姓：前段按常见程度排序，后段补百家姓常见姓；抽取时偏向靠前（更常见）的姓。
  const SURNAMES = Array.from(new Set(Array.from(
    "王李张刘陈杨黄赵吴周徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武莫贺赖龚文" +
    "褚卫尤施严华陶戚喻柏窦章云葛奚郎鲁韦昌苗凤花俞柳鲍费廉岑贺倪滕殷毕邬安乐时皮卞齐伍元卜孟平和穆邵祁禹狄米贝臧计伏成谈茅庞纪舒屈项祝阮蓝闵席季麻强路娄危童颜梅盛刁骆樊凌霍虞"
  )));
  const COMPOUND_SURNAMES = [
    "欧阳", "司马", "上官", "夏侯", "诸葛", "东方", "皇甫", "尉迟",
    "公孙", "慕容", "令狐", "宇文", "长孙", "司徒", "司空", "南宫",
    "独孤", "西门", "百里", "呼延", "拓跋", "轩辕", "澹台", "申屠",
    "钟离", "仲孙", "濮阳", "淳于", "单于", "太叔", "公冶", "宗政",
    "濮阳", "淳于", "单于", "太叔", "申屠", "公孙", "仲孙", "轩辕",
    "令狐", "钟离", "宇文", "长孙", "慕容", "鲜于", "闾丘", "司徒",
    "司空", "亓官", "司寇", "仉督", "子车中", "颛孙", "端木", "巫马",
    "公西", "漆雕", "乐正", "壤驷", "公良", "拓跋", "夹谷", "宰父",
    "谷梁", "晋楚", "闫法", "汝鄢", "涂钦", "段干", "百里", "东郭",
    "南门", "呼延", "归海", "羊舌", "微生", "岳帅", "缑亢", "况后",
    "有琴", "梁丘", "左丘", "东门", "西门", "商牟", "佘佴", "伯赏",
    "南宫", "墨哈", "谯笪", "年爱", "阳佟", "第五", "言福",
  ].filter(function (v, i, a) { return a.indexOf(v) === i; });

  /* ---------------- 名字字库（按风格/性别，每组 48 字，带字义） ---------------- */
  // 编码：空格分隔的词元，首字为名字用字，其余为字义简注，如「伟宏大」=> 伟：宏大。
  function parsePool(text) {
    return text.trim().split(/\s+/).map(function (tok) {
      const chars = Array.from(tok);
      return { char: chars[0], meaning: chars.slice(1).join("") };
    });
  }

  const GIVEN_NAME_POOLS = {
    modern: {
      male: parsePool(
        "伟宏大 强强健 磊磊落 洋广阔 勇勇敢 杰杰出 涛波涛 明光明 " +
        "超超越 刚刚毅 平平安 辉光辉 亮明亮 飞飞翔 斌文武 宇宇宙 " +
        "浩浩大 凯凯旋 健健康 俊英俊 峰高峰 鑫兴盛 波波浪 宁安宁 " +
        "军军旅 锋锋芒 晨清晨 阳阳光 子君子 涵涵养 轩轩昂 瑞祥瑞 " +
        "哲哲思 昊昊天 宸宸极 铭铭记 泽恩泽 文文采 武武勇 毅毅力 " +
        "恒恒心 远远大 鹏鹏程 旭旭日 东东方 彬文雅 乐快乐 天天空"
      ),
      female: parsePool(
        "芳芬芳 娜婀娜 敏敏捷 静安静 丽美丽 艳艳丽 娟秀娟 英英华 " +
        "华华彩 慧智慧 巧灵巧 美美好 秀秀丽 霞晚霞 萍浮萍 雪白雪 " +
        "云云朵 梦梦想 婷美好 雅高雅 欣欣喜 怡怡然 妍妍丽 诗诗意 " +
        "语语言 桐梧桐 梓梓木 悦喜悦 心心灵 灵灵秀 珊珊瑚 瑾美玉 " +
        "瑜美玉 璇美玉 琪美玉 瑶美玉 璐美玉 彤彤红 丹丹红 红红色 " +
        "桃桃花 梅梅花 兰兰花 菊菊花 莲莲花 荷荷花 蓉芙蓉 蕾花蕾"
      ),
    },
    ancient: {
      male: parsePool(
        "子君子 墨笔墨 轩轩昂 逸飘逸 渊深渊 衡衡平 谦谦逊 礼礼仪 " +
        "义义气 仁仁爱 德品德 贤贤能 圣圣贤 哲哲思 睿睿智 智智慧 " +
        "谋谋略 策策略 韬韬略 昭昭明 晟晟明 昱昱日 曜曜光 煜煜光 " +
        "景景致 晖晖光 晨清晨 旭旭日 阳阳光 昊昊天 朗朗明 晏晏安 " +
        "松松柏 柏松柏 竹翠竹 枫枫叶 梧梧桐 柳柳树 楠楠木 杉杉木 " +
        "棠海棠 桂桂花 樱樱花 怀怀抱 思思念 慕仰慕 敬敬重 诚诚实"
      ),
      female: parsePool(
        "婉婉约 柔柔美 媚妩媚 娇娇美 妍妍丽 姝姝美 姣姣美 娴娴静 " +
        "淑淑女 贞贞洁 静安静 慧智慧 敏敏捷 秀秀丽 丽美丽 华华彩 " +
        "英英华 芳芬芳 馨馨香 香香气 馥馥郁 郁郁香 兰兰花 蕙蕙兰 " +
        "芷香草 若若兰 杜杜若 梅梅花 菊菊花 莲莲花 荷荷花 蓉芙蓉 " +
        "葵葵花 薇蔷薇 蔷蔷薇 桃桃花 杏杏花 梨梨花 棠海棠 樱樱花 " +
        "桂桂花 月月亮 星星辰 云云朵 霞晚霞 霓霓虹 虹彩虹 雪白雪"
      ),
    },
    xianxia: {
      male: parsePool(
        "凌凌云 云云霄 霄云霄 天天空 玄玄妙 虚虚空 空空灵 灵灵气 " +
        "尘尘世 凡凡尘 仙仙气 神神明 圣圣贤 道道法 法法则 剑宝剑 " +
        "锋锋芒 刃利刃 寒寒冷 霜霜雪 雪白雪 冰冰清 炎炎热 火火焰 " +
        "雷雷电 电闪电 风清风 雨雨水 雾雾气 岚山岚 岳山岳 峰高峰 " +
        "崖山崖 渊深渊 海海洋 江大江 河河流 湖湖泊 泽恩泽 溟溟海 " +
        "沧沧海 澜波澜 涛波涛 浪波浪 潮潮汐 汐潮汐 星星辰 月月亮"
      ),
      female: parsePool(
        "灵灵秀 汐潮汐 月月亮 星星辰 云云朵 霞晚霞 霓霓虹 雪白雪 " +
        "霜霜雪 冰冰清 玉玉石 瑶美玉 璇美玉 琪美玉 瑾美玉 瑜美玉 " +
        "璐美玉 珑玲珑 玲玲珑 珊珊瑚 珠珍珠 莲莲花 荷荷花 蓉芙蓉 " +
        "兰兰花 蕙蕙兰 芷香草 若若兰 萱萱草 菱菱角 菰菰草 蒹蒹葭 " +
        "葭蒹葭 苇芦苇 芦芦苇 蒲蒲草 荻荻花 凤凤凰 鸾鸾鸟 鹤仙鹤 " +
        "燕燕子 莺黄莺 蝶蝴蝶 蜂蜜蜂 蜻蜻蜓 蜓蜻蜓 清清澈 澈清澈"
      ),
    },
    wuxia: {
      male: parsePool(
        "风清风 云云朵 天天空 山山岳 海海洋 江大江 河河流 湖湖泊 " +
        "林森林 森茂盛 松松柏 柏松柏 竹翠竹 梅梅花 剑宝剑 刀宝刀 " +
        "枪长枪 戟画戟 弓弓箭 箭弓箭 鞭长鞭 扇折扇 琴琴瑟 笛竹笛 " +
        "箫洞箫 啸长啸 吟吟唱 歌歌曲 舞舞蹈 醉醉酒 酒美酒 茶清茶 " +
        "客侠客 侠侠义 义义气 仁仁爱 勇勇敢 猛勇猛 刚刚毅 烈刚烈 " +
        "雄雄壮 豪豪杰 杰杰出 英英杰 霸霸气 王王者 君君子 子君子"
      ),
      female: parsePool(
        "雪白雪 月月亮 星星辰 云云朵 风清风 雨雨水 霜霜雪 露露水 " +
        "冰冰清 玉玉石 珠珍珠 梅梅花 兰兰花 菊菊花 竹翠竹 桃桃花 " +
        "杏杏花 梨梨花 棠海棠 樱樱花 桂桂花 莲莲花 荷荷花 蓉芙蓉 " +
        "菱菱角 萍浮萍 柳柳树 杨杨树 枫枫叶 梧梧桐 桐梧桐 桑桑树 " +
        "榆榆树 槐槐树 樟樟树 楠楠木 杉杉木 桦桦树 松松柏 柏松柏 " +
        "凤凤凰 鸾鸾鸟 鹤仙鹤 燕燕子 莺黄莺 蝶蝴蝶 蜂蜜蜂 蜻蜻蜓"
      ),
    },
  };

  const PERSON_STYLES = ["modern", "ancient", "xianxia", "wuxia"];

  function generatePersonNames(options) {
    const o = optsOf(options);
    const count = normCount(o.count, 20);
    const gender = normEnum(o.gender, ["male", "female", "any"], "any");
    const style = normEnum(o.style, PERSON_STYLES, "modern");
    const fixedSurname = typeof o.surname === "string" && o.surname.trim()
      ? Array.from(o.surname.trim()).slice(0, 4).join("")
      : null;
    const rng = createRng(o.seed);

    return generateUnique(count, function () {
      const resolvedGender = gender === "any" ? (rng() < 0.5 ? "male" : "female") : gender;
      const surname = fixedSurname || (rng() < 0.12
        ? COMPOUND_SURNAMES[Math.floor(Math.pow(rng(), 1.3) * COMPOUND_SURNAMES.length)]
        : SURNAMES[Math.floor(Math.pow(rng(), 1.5) * SURNAMES.length)]);
      const pool = GIVEN_NAME_POOLS[style][resolvedGender];
      const surnameChars = new Set(Array.from(surname));
      // 复姓配单字名更常见；单姓以双字名为主。
      const single = rng() < (Array.from(surname).length > 1 ? 0.45 : 0.32);
      const chosen = [];
      let guard = 0;
      while (chosen.length < (single ? 1 : 2) && guard++ < 50) {
        const entry = pick(rng, pool);
        if (surnameChars.has(entry.char)) continue;
        if (chosen.some(function (c) { return c.char === entry.char; })) continue;
        chosen.push(entry);
      }
      const givenName = chosen.map(function (c) { return c.char; }).join("");
      return {
        name: surname + givenName,
        surname: surname,
        givenName: givenName,
        meaningHint: chosen.map(function (c) { return c.char + "：" + c.meaning; }).join("；"),
        gender: resolvedGender,
        style: style,
      };
    }, function (p) { return p.name; });
  }

  /* ---------------- 地名 ---------------- */
  // 每种风格 3 类地点：核心词（各 28 个）+ 后缀，组合空间足够去重。
  const PLACE_DATA = {
    modern: [
      { kind: "城市", cores: "临江 滨海 望海 江城 海城 山城 湖城 河城 星城 月城 云城 风城 雪城 春城 秋城 锦城 蓉城 榕城 泉城 岛城 港城 桥城 林城 花城 枫城 柳城 杨城 松城".split(" "), suffixes: ["市", "区", "县"] },
      { kind: "街道", cores: "人民 新华 解放 建设 和平 光明 幸福 安康 长安 永安 平安 康宁 梧桐 白杨 青松 翠竹 梅园 桃园 杏花 梨园 桂花 樱花 海棠 紫薇 丁香 茉莉 芙蓉 莲花".split(" "), suffixes: ["路", "街道", "巷", "大道"] },
      { kind: "场所", cores: "星河 月光 阳光 朝阳 夕阳 晨光 星光 云海 雪山 冰河 春风 秋月 夏荷 冬梅 枫林 柳岸 杨柳 荷塘 莲池 菊园 兰苑 竹苑 松苑 梅苑 桃苑 樱苑 桂苑 枫苑".split(" "), suffixes: ["广场", "花园", "小区", "大厦", "公园", "中心"] },
    ],
    ancient: [
      { kind: "州府", cores: "临渊 望京 安平 平阳 晋安 汴梁 燕京 盛京 江陵 沧澜 云梦 洞庭 潇湘 汉江 淮水 渭水 洛水 汾水 江南 岭南 河西 关中 蜀中 吴中 齐鲁 燕赵 秦川 陇西".split(" "), suffixes: ["城", "州", "府", "郡", "县"] },
      { kind: "城镇", cores: "青石 白石 黑石 红石 黄石 青山 白山 黑山 红山 黄山 青水 白水 黑水 红水 黄水 青林 白林 青竹 白竹 青松 白松 青梅 白梅 青桃 白桃 青柳 白柳 青枫 白枫".split(" "), suffixes: ["镇", "村", "关", "渡", "驿", "集", "堡", "寨"] },
      { kind: "楼阁", cores: "听雨 听风 听雪 听涛 望月 望江 望海 望山 临风 临水 临江 临湖 迎客 迎宾 迎春 迎秋 醉仙 醉月 醉花 醉春 赏月 赏花 赏雪 赏梅 观澜 观海 观山 观云".split(" "), suffixes: ["楼", "阁", "寺", "塔", "院", "轩", "斋", "堂"] },
    ],
    xianxia: [
      { kind: "宗门", cores: "青云 玄天 太虚 太清 上清 玉清 灵虚 灵霄 紫霄 碧霄 九霄 凌霄 天剑 天刀 天机 天枢 天璇 天玑 天权 玉衡 开阳 摇光 北斗 南斗 东华 西华 南华 北华 中华 太华".split(" "), suffixes: ["宗", "门", "派", "宫", "殿", "阁", "府"] },
      { kind: "秘境", cores: "青冥 紫府 碧落 黄泉 九幽 幽冥 冥河 血海 剑冢 刀山 火海 冰原 雪原 雷池 风眼 云海 雾海 星海 月海 天河 银河 星河 云河 雪河 冰河 灵泉 灵山 灵渊".split(" "), suffixes: ["山", "峰", "谷", "岛", "崖", "渊", "泽", "洞天", "福地", "秘境"] },
      { kind: "仙市", cores: "望仙 迎仙 飞仙 登仙 成仙 修仙 炼丹 炼器 御剑 御兽 灵兽 灵药 灵石 灵矿 灵田 灵脉 灵气 灵根 灵宝 灵符 灵阵 灵丹 灵器 灵剑 灵刀 灵枪 灵弓 灵扇".split(" "), suffixes: ["城", "坊", "市", "镇", "阁", "楼", "轩", "斋"] },
    ],
    wuxia: [
      { kind: "江湖势力", cores: "听雨 听风 听雪 听涛 望月 望江 望海 望山 临风 临水 临江 临湖 长风 长空 长剑 长刀 青锋 青衫 青衣 青竹 白衣 白衫 白马 黑马 红袖 红尘 紫衣 紫衫 金刀 银剑".split(" "), suffixes: ["山庄", "镖局", "客栈", "帮", "寨", "楼", "堂", "馆", "会"] },
      { kind: "城镇", cores: "青石 白石 黑石 红石 黄石 青山 白山 黑山 青水 白水 青林 白林 青竹 白竹 青松 白松 青梅 白梅 青桃 白桃 青柳 白柳 青枫 白枫 江口 河口 湖口 山口 渡口".split(" "), suffixes: ["镇", "村", "集", "堡", "寨", "关"] },
      { kind: "山水", cores: "落雁 沉鱼 闭月 羞花 飞花 落花 飞雪 落雪 飞云 落云 飞雨 落雨 飞风 落风 飞月 落月 飞星 落星 飞剑 落剑 飞刀 落刀 飞枪 落枪 飞箭 落箭 飞鞭 落鞭 飞扇 落扇".split(" "), suffixes: ["山", "湖", "林", "峰", "崖", "谷", "岛", "渡口"] },
    ],
  };

  function generatePlaceNames(options) {
    const o = optsOf(options);
    const count = normCount(o.count, 20);
    const style = normEnum(o.style, PERSON_STYLES.concat(["any"]), "any");
    const rng = createRng(o.seed);
    return generateUnique(count, function () {
      const resolved = style === "any" ? pick(rng, PERSON_STYLES) : style;
      const cat = pick(rng, PLACE_DATA[resolved]);
      const suffix = pick(rng, cat.suffixes);
      return { name: pick(rng, cat.cores) + suffix, style: resolved, kind: cat.kind, suffix: suffix };
    }, function (p) { return p.name; });
  }

  /* ---------------- 物品名（武器/功法/丹药/法宝） ---------------- */
  const ITEM_DATA = {
    weapon: {
      cores: "青冥 玄铁 烈焰 寒霜 破军 斩龙 屠龙 倚天 青锋 紫电 青霜 白虹 长虹 贯日 追风 逐月 流星 陨星 天罡 地煞 玄武 朱雀 青龙 白虎 麒麟 凤凰 鸾凤 鹤鸣 龙吟 虎啸 狮吼 狼嚎 熊咆 豹吼 蛇嘶 蝎刺".split(" "),
      types: Array.from("剑刀枪戟斧锤弓鞭扇琴笛箫杖钩刺轮伞"),
      grades: ["凡器", "凡器", "灵器", "灵器", "灵器", "法器", "法器", "宝器", "仙器", "神器"],
    },
    skill: {
      cores: "九阳 九阴 太玄 太清 上清 玉清 紫霞 青冥 玄冥 幽冥 黄泉 碧落 九幽 天罡 地煞 玄武 朱雀 青龙 白虎 麒麟 凤凰 鸾凤 鹤鸣 龙吟 虎啸 狮吼 狼嚎 熊咆 豹吼 蛇嘶 蝎刺 蜂针 蝶舞 蜓飞 莺歌 燕舞".split(" "),
      types: ["诀", "功", "经", "典", "术", "法", "掌", "拳", "指", "步", "剑法", "刀法", "枪法", "心法", "秘录"],
      grades: null, // 功法品阶单独拼：阶 + 品
    },
    pill: {
      cores: "聚气 筑基 洗髓 易筋 锻骨 强身 健体 益气 补血 回春 还魂 续命 延寿 长生 不老 青春 美颜 驻颜 定颜 养颜 润肤 生发 明目 聪耳 健齿 强心 护肝 补肾 健脾 润肺 养胃 清肠 补脑 安神 定魂 镇魂 摄魂 辟谷 御风 遁地 隐身 变身 化形 渡劫 飞升 成仙 成神 成圣 成佛".split(" "),
      types: ["丹", "丹", "丹", "丹", "丸", "散", "膏", "液", "锭"],
      grades: ["一品", "二品", "二品", "三品", "三品", "四品", "五品", "六品", "七品", "八品", "九品"],
    },
    treasure: {
      cores: "乾坤 玄黄 山河 日月 星辰 天地 阴阳 五行 八卦 九宫 七星 六合 五方 四象 三才 两仪 太极 无极 混沌 鸿蒙 洪荒 太古 上古 中古 近古 现代 未来 过去 现在 将来 昨日 今日 明日 晨光 夕阳 朝阳 晚霞 彩虹 雷电 风雨 雪霜".split(" "),
      types: Array.from("塔鼎镜珠印图钟壶旗盘舟戒镯幡钵盂"),
      grades: ["下品法宝", "下品法宝", "中品法宝", "中品法宝", "上品法宝", "上品法宝", "极品法宝", "仙器", "神器", "后天灵宝", "先天灵宝"],
    },
  };
  const SKILL_TIERS = ["黄阶", "黄阶", "玄阶", "玄阶", "地阶", "天阶", "仙阶", "神阶"];
  const SKILL_GRADES = ["下品", "中品", "上品", "极品"];
  const ITEM_KINDS = ["weapon", "skill", "pill", "treasure"];

  function generateItemNames(options) {
    const o = optsOf(options);
    const count = normCount(o.count, 20);
    const kind = normEnum(o.kind, ITEM_KINDS.concat(["any"]), "any");
    const rng = createRng(o.seed);
    return generateUnique(count, function () {
      const resolved = kind === "any" ? pick(rng, ITEM_KINDS) : kind;
      const data = ITEM_DATA[resolved];
      const name = pick(rng, data.cores) + pick(rng, data.types);
      const grade = resolved === "skill"
        ? pick(rng, SKILL_TIERS) + pick(rng, SKILL_GRADES)
        : pick(rng, data.grades);
      return { name: name, kind: resolved, grade: grade, displayName: name + "·" + grade };
    }, function (it) { return it.name; });
  }

  /* ---------------- 书名 ---------------- */
  const GENRE_DATA = {
    xianxia: { label: "仙侠", places: "修仙界 仙界 凡界 灵界 魔界 妖界 鬼界 冥界 天界 地界 人界 神界".split(" "), roles: "剑仙 丹师 器师 符师 阵师 御兽师 炼丹师 炼器师 修士 散修 魔修 妖修".split(" "), things: "仙剑 灵丹 法宝 仙府 洞府 灵脉 灵根 仙骨 神体 圣体 道体 灵体".split(" ") },
    wuxia: { label: "武侠", places: "江湖 武林 中原 江南 塞北 漠北 河西 关中 蜀中 吴中 越中 齐鲁".split(" "), roles: "侠客 剑客 刀客 枪客 拳师 掌门 帮主 盟主 教主 庄主 镖师 捕快".split(" "), things: "宝剑 宝刀 秘籍 心法 剑法 刀法 拳法 掌法 轻功 内功 外功 硬功".split(" ") },
    urban: { label: "都市", places: "都市 城市 小城 大城 新城 老城 江城 海城 山城 湖城 河城 星城".split(" "), roles: "总裁 学霸 医生 律师 教师 警察 司机 厨师 快递员 外卖员 程序员 设计师".split(" "), things: "豪车 豪宅 公司 集团 酒店 餐厅 商场 学校 医院 银行 机场 车站".split(" ") },
    romance: { label: "言情", places: "校园 小城 江南 海边 山间 湖边 河边 林间 花园 庭院 阳台 窗前".split(" "), roles: "学霸 校草 校花 总裁 医生 教师 律师 警察 厨师 歌手 画家 作家".split(" "), things: "初恋 情书 心动 眼泪 微笑 拥抱 亲吻 告白 约会 婚礼 蜜月 余生".split(" ") },
    scifi: { label: "科幻", places: "星际 宇宙 银河 地球 火星 月球 太阳系 银河系 外星球 异世界 未来世界 平行世界".split(" "), roles: "舰长 机甲师 科学家 工程师 宇航员 外星人 机器人 人工智能 克隆人 变异人 超能力者 时空旅行者".split(" "), things: "机甲 飞船 星舰 武器 装甲 能源 芯片 系统 空间站 基地 殖民地 星球".split(" ") },
    fantasy: { label: "玄幻", places: "异世界 异大陆 玄幻世界 魔法世界 斗气世界 武魂世界 魂师世界 御兽世界 召唤世界 穿越世界 重生世界 系统世界".split(" "), roles: "魔法师 斗者 武魂师 魂师 御兽师 召唤师 穿越者 重生者 系统宿主 天选之子 命运之子 世界之子".split(" "), things: "武魂 斗气 魔法 魂环 魂骨 异火 异水 异木 异金 异土 系统 金手指".split(" ") },
    history: { label: "历史", places: "古代 宫廷 朝堂 边关 江南 中原 塞北 漠北 河西 关中 蜀中 吴中".split(" "), roles: "皇帝 王爷 将军 丞相 太傅 太师 太保 尚书 侍郎 御史 知府 知县".split(" "), things: "江山 社稷 天下 朝堂 宫廷 后宫 前朝 边关 战场 军营 粮草 兵马".split(" ") },
    mystery: { label: "悬疑", places: "小城 老宅 古宅 密室 孤岛 山村 小镇 老街 旧巷 废墟 地下室 阁楼".split(" "), roles: "侦探 警察 法医 记者 作家 教师 医生 律师 司机 厨师 管家 园丁".split(" "), things: "秘密 真相 谎言 阴谋 陷阱 诅咒 宝藏 遗产 日记 信件 照片 录音".split(" ") },
  };
  const GENRE_ALIASES = {
    "仙侠": "xianxia", "武侠": "wuxia", "都市": "urban", "言情": "romance",
    "科幻": "scifi", "玄幻": "fantasy", "历史": "history", "悬疑": "mystery",
    "sci-fi": "scifi", "love": "romance",
  };
  const GENRES = Object.keys(GENRE_DATA);

  function normKeywords(v) {
    const list = Array.isArray(v) ? v : (typeof v === "string" && v.trim() ? [v] : []);
    const out = [];
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const kw = Array.from(raw.trim()).slice(0, 12).join("");
      if (kw && out.indexOf(kw) === -1) out.push(kw);
      if (out.length >= 10) break;
    }
    return out;
  }

  function generateBookTitles(options) {
    const o = optsOf(options);
    const count = normCount(o.count, 20);
    let genre = typeof o.genre === "string" ? (GENRE_ALIASES[o.genre] || o.genre) : "any";
    genre = normEnum(genre, GENRES.concat(["any"]), "any");
    const keywords = normKeywords(o.keywords);
    const rng = createRng(o.seed);

    return generateUnique(count, function () {
      const resolved = genre === "any" ? pick(rng, GENRES) : genre;
      const data = GENRE_DATA[resolved];
      const place = function () { return pick(rng, data.places); };
      const role = function () { return pick(rng, data.roles); };
      const thing = function () { return pick(rng, data.things); };
      const literary = rng() < 0.3;
      let title;
      if (keywords.length) {
        // 有关键词时只用含关键词的模板，保证每个书名都至少带一个关键词。
        const kw = pick(rng, keywords);
        title = literary ? pick(rng, [
          kw + "与" + thing(),
          thing() + "里的" + kw,
          place() + "有" + kw,
          kw + "之" + thing(),
          kw + "如" + thing(),
          "半生" + kw,
        ]) : pick(rng, [
          "重生之" + kw,
          kw + "之" + thing(),
          thing() + "之" + kw,
          "带着" + kw + "闯" + place(),
          "开局获得" + kw,
          "开局" + kw + "无敌",
          kw + "的" + thing(),
          place() + "的" + kw,
          kw + "无双",
          "无敌" + kw,
          "我有一" + kw + "，可镇" + place(),
          kw + "日记",
          kw + "：" + place() + thing(),
          "绝世" + kw,
          kw + "降临",
          place() + kw + "录",
          "从" + kw + "开始，制霸" + place(),
          role() + "的" + kw,
        ]);
      } else if (literary) {
        title = pick(rng, [
          thing() + "与" + thing(),
          place() + "的" + thing(),
          thing() + "之" + thing(),
          thing() + "如" + thing(),
          place() + "有" + thing(),
          "半生" + thing(),
        ]);
      } else {
        title = pick(rng, [
          "重生之" + place(),
          "我在" + place() + "当" + role(),
          role() + "的" + thing(),
          "开局" + thing() + "无敌",
          place() + thing() + "录",
          "绝世" + role(),
          thing() + "无双",
          "从" + place() + "开始无敌",
          "我有一" + thing() + "，可镇" + place(),
          role() + "归来",
          place() + "之" + thing(),
          thing() + "降临" + place(),
          "带着" + thing() + "闯" + place(),
          thing() + "之" + thing(),
        ]);
      }
      return {
        title: title,
        genre: resolved,
        genreLabel: data.label,
        form: literary ? "literary" : "web",
        formLabel: literary ? "文艺风" : "网文风",
      };
    }, function (t) { return t.title; });
  }

  /* ---------------- nameScore：顺口度粗评 ---------------- */

  // 常用字表子集：各字库/词库用字自动收录，再加一段高频常用字。
  // 表外汉字按「生僻字」标记——这是粗评，合法但少见的名字用字也可能被标。
  const COMMON_EXTRA =
    "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞";

  const COMMON_CHARS = (function () {
    const set = new Set(Array.from(COMMON_EXTRA));
    const add = function (s) { for (const ch of Array.from(String(s))) set.add(ch); };
    SURNAMES.forEach(add);
    COMPOUND_SURNAMES.forEach(add);
    for (const style of PERSON_STYLES) {
      for (const g of ["male", "female"]) {
        for (const e of GIVEN_NAME_POOLS[style][g]) { add(e.char); add(e.meaning); }
      }
      for (const cat of PLACE_DATA[style]) { cat.cores.forEach(add); cat.suffixes.forEach(add); add(cat.kind); }
    }
    for (const kind of ITEM_KINDS) {
      ITEM_DATA[kind].cores.forEach(add);
      ITEM_DATA[kind].types.forEach(add);
    }
    for (const genre of GENRES) {
      const d = GENRE_DATA[genre];
      d.places.forEach(add); d.roles.forEach(add); d.things.forEach(add); add(d.label);
    }
    return set;
  })();

  // 小声调表（只覆盖常见姓氏与名字用字；多音字按名字里最常见读音取一）。
  const TONE_TABLE = (function () {
    const byTone = {
      1: "张方江山天星花春风清青香轩涛飞辉刚超峰军锋彬斌威英芳娟欣诗心珊珍冰朱苏薛邹钟汪姜崔康邱金郭高萧丁曾潘汤龚渊谦韬晖松枫杉樱思忠书娇姝姣贞馨虚仙沧汐刀枪弓箫歌君菰蒹葭蜻莺蜂洲帆鑫东森根昭薇桑包嵇翁甄曲家封巫乌焦巴车",
      2: "王刘陈杨黄吴徐胡林何罗梁韩唐冯于曹袁彭卢程裴荣邢滑糜汲侯姚谭熊秦黎常文强洋杰明平宁涵哲宸铭泽恒鹏晨阳华桐瑜璇琪瑶彤红桃梅兰菊莲荷蓉茹晴灵霞萍婷怡妍衡贤谋竹楠棠怀诚柔娴蔷云霓虹凌玄尘凡神寒炎雷崖溟澜潮岚岩泉河湖航桥源葵菱芦蒲荻鸾蝶蜓吟茶侠雄豪臣爵榆槐樟桦吉石田龙余洁",
      3: "李伟磊勇子小远海本敏巧美雪雅语梓蕾蕊芷暖晓宝礼朗柏柳耻广董沈吕许郝孔史尹武蒋贾钮储邴井谷隗婉苇戟猛舞酒宇凯法雨左",
      4: "赵郑谢宋邓傅大上魏叶阎杜戴夏任范廖蔡陆邵孟万段贺赖莫惠芮靳富牧娜静丽艳慧秀梦悦璐月玉贝亮浩健俊毅旭义圣睿智策晟昱曜煜晏桂慕敬信孝媚馥郁蕙若露刃雾岳浪凤鹤燕澈箭扇啸醉客烈霸帅瑞昊路栋柱树剑道气电项",
    };
    const map = {};
    for (const tone of [1, 2, 3, 4]) {
      for (const ch of Array.from(byTone[tone])) {
        if (!(ch in map)) map[ch] = tone;
      }
    }
    return map;
  })();

  function nameScore(name) {
    const text = typeof name === "string" ? name.trim() : "";
    const chars = Array.from(text);
    if (!chars.length) {
      return { score: 0, warnings: ["名字为空"], length: 0, rareChars: [], tones: [] };
    }
    let score = 100;
    const warnings = [];

    // 长度：全名 2–4 字为宜（复姓+双字名=4 正常）。
    if (chars.length === 1) { score -= 25; warnings.push("名字过短：只有一个字"); }
    else if (chars.length === 5) { score -= 10; warnings.push("名字偏长：5 个字"); }
    else if (chars.length >= 6) { score -= 20; warnings.push("名字过长：" + chars.length + " 个字"); }

    // 重复字：相邻叠字扣分较轻（娜娜一类常见），非相邻重复扣分较重。
    const counts = {};
    chars.forEach(function (ch) { counts[ch] = (counts[ch] || 0) + 1; });
    for (const ch of Object.keys(counts)) {
      if (counts[ch] < 2) continue;
      const adjacent = chars.some(function (c, i) { return c === ch && chars[i + 1] === ch; });
      if (adjacent) { score -= 5; warnings.push("叠字：「" + ch + ch + "」"); }
      else { score -= 10; warnings.push("重复字：「" + ch + "」出现 " + counts[ch] + " 次"); }
    }

    // 生僻字与非汉字。
    const rareChars = [];
    let nonHan = 0;
    for (const ch of chars) {
      if (!/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) { nonHan++; continue; }
      if (!COMMON_CHARS.has(ch) && rareChars.indexOf(ch) === -1) rareChars.push(ch);
    }
    if (rareChars.length) {
      score -= Math.min(45, rareChars.length * 15);
      warnings.push("生僻字：" + rareChars.join("、") + "（不在常用字表内，可能难认难打）");
    }
    if (nonHan) {
      score -= Math.min(30, nonHan * 10);
      warnings.push("含非汉字字符 " + nonHan + " 个");
    }

    // 声调搭配：全名字声调都已知且完全相同，读起来较平。
    const tones = chars.map(function (ch) { return ch in TONE_TABLE ? TONE_TABLE[ch] : null; });
    if (chars.length >= 2 && tones.every(function (t) { return t != null; }) &&
        tones.every(function (t) { return t === tones[0]; })) {
      score -= 8;
      warnings.push("声调相同：全名都是第 " + tones[0] + " 声，读起来较平");
    }

    return {
      score: Math.max(0, Math.min(100, Math.round(score))),
      warnings: warnings,
      length: chars.length,
      rareChars: rareChars,
      tones: tones,
    };
  }

  /* ---------------- 导出 ---------------- */

  function deepFreeze(v) {
    if (v && typeof v === "object") {
      Object.keys(v).forEach(function (k) { deepFreeze(v[k]); });
      Object.freeze(v);
    }
    return v;
  }

  return {
    generatePersonNames: generatePersonNames,
    generatePlaceNames: generatePlaceNames,
    generateItemNames: generateItemNames,
    generateBookTitles: generateBookTitles,
    nameScore: nameScore,
    createRng: createRng,
    SURNAMES: deepFreeze(SURNAMES.slice()),
    COMPOUND_SURNAMES: deepFreeze(COMPOUND_SURNAMES.slice()),
    GIVEN_NAME_POOLS: deepFreeze(GIVEN_NAME_POOLS),
    PERSON_STYLES: deepFreeze(PERSON_STYLES.slice()),
    ITEM_KINDS: deepFreeze(ITEM_KINDS.slice()),
    GENRES: deepFreeze(GENRES.slice()),
    MAX_COUNT: MAX_COUNT,
  };
});
