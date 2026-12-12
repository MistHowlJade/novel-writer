"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../worduse-tools.js");
const {
  COMMON_TYPOS, CATCHPHRASES,
  scanTypos, frequentPhrases, catchphraseDensity,
  readingTime, formatDuration, worduseReport,
} = tools;

const ch = (content, title, extra) =>
  Object.assign({ title: title || "第一章", content }, extra || {});
const FILLER = "山川河流湖海星辰日月风云雨雪春夏秋冬东南西北金木水火土。";
const phrasesOf = (list) => list.map((x) => x.phrase);

/* ---------- 词典自检 ---------- */

test("COMMON_TYPOS 自检：>=80 条、无重复 wrong、wrong≠right 且非 right 子串", () => {
  assert.ok(COMMON_TYPOS.length >= 80, "实际 " + COMMON_TYPOS.length + " 条");
  const seen = new Set();
  for (const e of COMMON_TYPOS) {
    assert.equal(typeof e.wrong, "string");
    assert.equal(typeof e.right, "string");
    assert.ok(e.wrong.length >= 2 && e.right.length >= 2, JSON.stringify(e));
    assert.notEqual(e.wrong, e.right);
    assert.ok(!e.right.includes(e.wrong), "wrong 是 right 子串: " + e.wrong);
    assert.ok(!seen.has(e.wrong), "重复 wrong: " + e.wrong);
    seen.add(e.wrong);
    if ("note" in e) assert.equal(typeof e.note, "string");
  }
  assert.ok(Object.isFrozen(COMMON_TYPOS));
  assert.ok(Object.isFrozen(COMMON_TYPOS[0]));
});

test("词典包含任务给出的高频错别字，且不收争议/正确写法", () => {
  const byWrong = new Map(COMMON_TYPOS.map((e) => [e.wrong, e.right]));
  const expected = {
    "莫明其妙": "莫名其妙", "迫不急待": "迫不及待", "走头无路": "走投无路",
    "再接再励": "再接再厉", "一愁莫展": "一筹莫展", "甘败下风": "甘拜下风",
    "穿流不息": "川流不息", "美仑美奂": "美轮美奂", "快炙人口": "脍炙人口",
    "趋之若骛": "趋之若鹜", "滥芋充数": "滥竽充数", "世外桃园": "世外桃源",
    "默守成规": "墨守成规", "针贬": "针砭", "脉膊": "脉搏", "松驰": "松弛",
    "渡假": "度假", "装祯": "装帧", "气慨": "气概", "修茸": "修葺",
    "峻工": "竣工", "渲泄": "宣泄", "寒喧": "寒暄", "九宵": "九霄",
    "幅射": "辐射", "膺品": "赝品", "蜇伏": "蛰伏", "坐阵": "坐镇",
    "凑和": "凑合", "哈蜜瓜": "哈密瓜", "老俩口": "老两口", "姿式": "姿势",
    "陷井": "陷阱", "兰天": "蓝天", "忘纪": "忘记", "打腊": "打蜡",
  };
  for (const [wrong, right] of Object.entries(expected)) {
    assert.equal(byWrong.get(wrong), right, wrong);
  }
  // 有争议或本身正确的写法不得收录，避免误报
  for (const ok of ["帐号", "定单", "度过难关", "度过", "欢渡", "账号", "订单"]) {
    assert.ok(!byWrong.has(ok), "不应收录: " + ok);
  }
  // 正形本身不能是任何条目的 wrong
  for (const right of Object.values(expected)) {
    assert.ok(!byWrong.has(right), "正形被当作错形: " + right);
  }
});

test("CATCHPHRASES 自检：>=40 个、无重复、含代表词", () => {
  assert.ok(CATCHPHRASES.length >= 40, "实际 " + CATCHPHRASES.length + " 个");
  assert.equal(new Set(CATCHPHRASES).size, CATCHPHRASES.length);
  for (const w of ["突然", "忽然", "微微", "淡淡", "缓缓", "仿佛", "竟然",
    "顿时", "猛然", "不禁", "忍不住", "下意识", "不由自主", "情不自禁",
    "微微一笑", "嘴角上扬", "眉头一皱", "心中一动", "眼中闪过", "深吸一口气"]) {
    assert.ok(CATCHPHRASES.includes(w), "缺词: " + w);
  }
  assert.ok(Object.isFrozen(CATCHPHRASES));
});

test("UMD：Node 导出与 globalThis.MojianWorduseTools 一致", () => {
  assert.equal(globalThis.MojianWorduseTools, tools);
  for (const fn of ["scanTypos", "frequentPhrases", "catchphraseDensity",
    "readingTime", "formatDuration", "worduseReport"]) {
    assert.equal(typeof tools[fn], "function", fn);
  }
});

/* ---------- scanTypos ---------- */

test("scanTypos：标题+正文命中、跨章计数、跳过 trashed、按种类总次数降序", () => {
  const chapters = [
    ch("他迫不急待地跑出去，迫不急待地喊。莫明其妙！", "莫明其妙的清晨"),
    ch("莫明其妙迫不急待", "已删章", { trashed: true }),
    ch("走头无路，又莫明其妙。", "第二章"),
  ];
  const r = scanTypos(chapters);
  assert.equal(r.totalHits, 6);
  assert.equal(r.totalKinds, 3);
  assert.deepEqual(
    r.hits.map((h) => [h.wrong, h.chapterIndex, h.count]),
    [["莫明其妙", 0, 2], ["莫明其妙", 2, 1], ["迫不急待", 0, 2], ["走头无路", 2, 1]]
  );
  const first = r.hits[0];
  assert.equal(first.right, "莫名其妙");
  assert.equal(first.chapterTitle, "莫明其妙的清晨");
  // 上下文：标题处在前，正文处在后
  assert.equal(first.contexts.length, 2);
  assert.equal(first.contexts[0].before, "");
  assert.equal(first.contexts[0].match, "莫明其妙");
  assert.equal(first.contexts[0].after, "的清晨");
  assert.ok(first.contexts[1].before.includes("喊。"));
  assert.equal(first.contexts[1].after, "！");
  for (const h of r.hits) {
    assert.ok(h.contexts.length <= 3);
    for (const c of h.contexts) {
      assert.ok(c.before.length <= 15 && c.after.length <= 15);
      assert.equal(c.match, h.wrong);
    }
  }
});

test("scanTypos：contexts 每种每章最多 3 条，count 为全部次数", () => {
  const r = scanTypos([ch("莫明其妙。".repeat(5))]);
  assert.equal(r.totalHits, 5);
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].count, 5);
  assert.equal(r.hits[0].contexts.length, 3);
});

test("scanTypos：正形出现不误报（含度过难关/账号/订单等正确写法）", () => {
  const text = "他莫名其妙地迫不及待，走投无路时再接再厉。" +
    "度过难关后用账号下订单，去度假，渡河渡劫，蓝天白云，忘记打蜡。";
  const r = scanTypos([ch(text, "莫名其妙")]);
  assert.deepEqual(r, { hits: [], totalHits: 0, totalKinds: 0 });
});

test("scanTypos：extraTypos 追加/覆盖，非法条目忽略", () => {
  const chapters = [ch("他使出剑决，又莫明其妙。")];
  const r = scanTypos(chapters, {
    extraTypos: [
      { wrong: "剑决", right: "剑诀" },
      { wrong: "莫明其妙", right: "莫名其妙啊" }, // 覆盖内置 right
      { wrong: "", right: "x" },
      { wrong: "同", right: "同" },
      { wrong: "名其", right: "莫名其妙" }, // wrong 是 right 子串，拒绝
      { wrong: 123, right: "x" },
      null, "剑决", {},
    ],
  });
  assert.equal(r.totalKinds, 2);
  const byWrong = new Map(r.hits.map((h) => [h.wrong, h.right]));
  assert.equal(byWrong.get("剑决"), "剑诀");
  assert.equal(byWrong.get("莫明其妙"), "莫名其妙啊");
  // extraTypos 非数组时忽略，不抛错
  assert.equal(scanTypos(chapters, { extraTypos: "剑决" }).totalKinds, 1);
});

test("scanTypos：includeTrashed 与 novel 对象 / 字符串章节容忍", () => {
  const chapters = [ch("莫明其妙", "删", { trashed: 1 })];
  assert.equal(scanTypos(chapters).totalHits, 0);
  assert.equal(scanTypos(chapters, { includeTrashed: true }).totalHits, 1);
  assert.equal(scanTypos({ chapters: [ch("莫明其妙")] }).totalHits, 1);
  assert.equal(scanTypos(["莫明其妙"]).totalHits, 1);
});

/* ---------- frequentPhrases ---------- */

test("frequentPhrases：跨章计数、chapterCount、per10k、包含去重", () => {
  const chapters = [
    ch("宗门弟子纷纷抬头。".repeat(8), "一"),
    ch("宗门弟子纷纷抬头。".repeat(4), "二"),
  ];
  const list = frequentPhrases(chapters);
  const hit = list.find((x) => x.phrase === "宗门弟子");
  assert.ok(hit, "应有宗门弟子: " + phrasesOf(list).join(","));
  assert.equal(hit.count, 12);
  assert.equal(hit.chapterCount, 2);
  // 全书 9 字/句 * 12 = 108 字，12*10000/108 ≈ 1111.11
  assert.equal(hit.per10k, 1111.11);
  // 被同频长词组包含的短词组被淘汰
  for (const sub of ["宗门弟", "门弟子", "宗门", "门弟", "弟子"]) {
    assert.ok(!phrasesOf(list).includes(sub), "应被包含去重淘汰: " + sub);
  }
  // 按次数降序
  for (let i = 1; i < list.length; i++) {
    assert.ok(list[i - 1].count >= list[i].count);
  }
});

test("frequentPhrases：包含去重 90% 边界（恰好 90% 淘汰、约 82% 保留）", () => {
  const base = "宗门弟子。".repeat(9) + FILLER.repeat(3);
  const at90 = frequentPhrases([ch(base + "宗门。")]); // 宗门 10 次，长词组 9 次
  assert.ok(phrasesOf(at90).includes("宗门弟子"));
  assert.ok(!phrasesOf(at90).includes("宗门"), "90% 应淘汰短词组");

  const below = frequentPhrases([ch(base + "宗门。".repeat(2))]); // 9/11≈82%
  const kept = below.find((x) => x.phrase === "宗门");
  assert.ok(kept, "低于 90% 应保留短词组");
  assert.equal(kept.count, 11);
});

test("frequentPhrases：纯功能词组合被过滤，含单个功能字的内容词保留", () => {
  const funcOnly = frequentPhrases([
    ch("他说他知道了什么，怎么没有一个。".repeat(10)),
  ]);
  assert.deepEqual(funcOnly, []);

  const content = frequentPhrases([ch("人物大山上山说话看见。".repeat(10))]);
  const names = phrasesOf(content);
  assert.ok(names.includes("人物"), names.join(","));
  assert.ok(names.includes("物大山"), names.join(","));
  // 大山/说话 被同频的物大山/山说话包含而淘汰（包含去重），非功能词过滤
  assert.ok(!names.includes("大山"));
  assert.ok(!names.includes("说话"));
  for (const w of ["知道", "没有", "一个", "什么", "怎么", "他说", "想要"]) {
    assert.ok(!names.includes(w));
  }
});

test("frequentPhrases：跨标点/空白/拉丁字母断开，不拼假词组", () => {
  const unit = "青云，宗门。青云abc宗门。青云 宗门。";
  const list = frequentPhrases([ch(unit.repeat(6))]);
  assert.ok(phrasesOf(list).includes("青云"));
  assert.ok(phrasesOf(list).includes("宗门"));
  assert.ok(!list.some((x) => x.phrase.includes("青云宗")),
    "不应跨界拼出青云宗: " + phrasesOf(list).join(","));
});

test("frequentPhrases：minCount / limit / nRange 选项", () => {
  const chapters = [ch("宗门弟子纷纷抬头。".repeat(12))];
  assert.deepEqual(frequentPhrases(chapters, { minCount: 13 }), []);
  const twoOnly = frequentPhrases(chapters, { nRange: [2], limit: 3 });
  assert.equal(twoOnly.length, 3);
  assert.ok(twoOnly.every((x) => x.phrase.length === 2));
  assert.deepEqual(frequentPhrases(chapters, { limit: 0 }), []);
  // 非法选项回落默认
  assert.ok(frequentPhrases(chapters,
    { minCount: "x", limit: -1, nRange: "x" }).length > 0);
});

test("frequentPhrases：全书字数太少返回空数组，minTotalWords 可调", () => {
  const small = [ch("宗门弟子。".repeat(5))]; // 30 字
  assert.deepEqual(frequentPhrases(small), []);
  const lowered = frequentPhrases(small, { minTotalWords: 0 });
  assert.ok(phrasesOf(lowered).includes("宗门弟子"));
  assert.deepEqual(frequentPhrases([]), []);
  assert.deepEqual(frequentPhrases([ch("")]), []);
});

/* ---------- catchphraseDensity ---------- */

test("catchphraseDensity：每万字密度分级边界", () => {
  const densityFor = (count) => {
    const content = "突然".repeat(count) + "山".repeat(10000 - count * 2);
    const list = catchphraseDensity([ch(content)]);
    assert.equal(list.totalWords, 10000);
    return list.find((x) => x.word === "突然");
  };
  assert.deepEqual(densityFor(1),
    { word: "突然", count: 1, per10k: 1, level: "正常" });
  assert.equal(densityFor(2).level, "偏多");   // 恰好 2
  assert.equal(densityFor(4).level, "偏多");
  assert.equal(densityFor(5).level, "过多");   // 恰好 5
  assert.equal(densityFor(10).level, "过多");  // 恰好 10 仍为过多
  assert.equal(densityFor(11).level, "泛滥");  // >10
  // count=0 的词不返回
  const none = catchphraseDensity([ch("山".repeat(100))]);
  assert.deepEqual(none.slice(), []);
  assert.equal(none.totalWords, 100);
});

test("catchphraseDensity：排序、totalWords、微微一笑与微微独立计数", () => {
  const list = catchphraseDensity([
    ch("微微一笑，微微一笑。突然突然突然。"),
    ch("突然", "已删", { trashed: true }),
  ]);
  assert.equal(list.totalWords, 17);
  assert.deepEqual(list.map((x) => [x.word, x.count]),
    [["突然", 3], ["微微", 2], ["微微一笑", 2]]);
  assert.ok(list.every((x) => x.level === "泛滥"));
  assert.equal(list[0].per10k, 1764.71);
});

test("catchphraseDensity：thresholds 覆盖（对象/数组）、非法回落默认", () => {
  const chapters = [ch("突然".repeat(3) + "山".repeat(10000 - 6))]; // per10k=3
  assert.equal(catchphraseDensity(chapters)[0].level, "偏多");
  assert.equal(catchphraseDensity(chapters,
    { thresholds: { normal: 1, high: 3, excessive: 6 } })[0].level, "过多");
  assert.equal(catchphraseDensity(chapters,
    { thresholds: [1, 3, 6] })[0].level, "过多");
  assert.equal(catchphraseDensity(chapters,
    { thresholds: { normal: 5, high: 2, excessive: 1 } })[0].level, "偏多");
  assert.equal(catchphraseDensity(chapters,
    { thresholds: "x" })[0].level, "偏多");
});

test("catchphraseDensity：words 替换 / extraWords 追加并去重", () => {
  const chapters = [ch("剑光剑光刀芒突然")];
  const custom = catchphraseDensity(chapters,
    { words: ["剑光"], extraWords: ["剑光", "刀芒", "", 42] });
  assert.deepEqual(custom.map((x) => [x.word, x.count]).sort(),
    [["刀芒", 1], ["剑光", 2]]);
  // 非法 words 回落内置表
  const fallback = catchphraseDensity(chapters, { words: "剑光", extraWords: 42 });
  assert.deepEqual(fallback.map((x) => x.word), ["突然"]);
});

/* ---------- readingTime / formatDuration ---------- */

test("readingTime：全书字数、默读/朗读时长、每章平均、跳过 trashed", () => {
  const r = readingTime([
    ch("山".repeat(4000), "一"),
    ch("山".repeat(9999), "已删", { trashed: true }),
    ch("水 ".repeat(2000), "二"), // 空白不计字数
  ]);
  assert.equal(r.totalWords, 6000);
  assert.equal(r.chapterCount, 2);
  assert.equal(r.avgChapterWords, 3000);
  assert.equal(r.silentMinutes, 15);   // 6000/400
  assert.equal(r.aloudMinutes, 25);    // 6000/240
  assert.equal(r.avgChapterSilentMinutes, 7.5);
  assert.equal(r.avgChapterAloudMinutes, 12.5);
  assert.deepEqual(r.chapters.map((c) => [c.chapterIndex, c.words]),
    [[0, 4000], [2, 2000]]);
  assert.equal(r.chapters[0].silentMinutes, 10);
  assert.equal(r.chapters[1].aloudMinutes, 8.33);
});

test("readingTime：自定义速度、非法速度回落默认、空书为零", () => {
  const chapters = [ch("山".repeat(6000))];
  const custom = readingTime(chapters,
    { silentPerMinute: 1000, aloudPerMinute: 500 });
  assert.equal(custom.silentMinutes, 6);
  assert.equal(custom.aloudMinutes, 12);
  const fallback = readingTime(chapters,
    { silentPerMinute: 0, aloudPerMinute: -5 });
  assert.equal(fallback.silentPerMinute, 400);
  assert.equal(fallback.aloudPerMinute, 240);

  const empty = readingTime([]);
  assert.equal(empty.totalWords, 0);
  assert.equal(empty.chapterCount, 0);
  assert.equal(empty.avgChapterWords, 0);
  assert.equal(empty.silentMinutes, 0);
  assert.deepEqual(empty.chapters, []);
});

test("formatDuration：分钟/小时/天与非法入参", () => {
  assert.equal(formatDuration(0), "约 0 分钟");
  assert.equal(formatDuration(0.2), "不足 1 分钟");
  assert.equal(formatDuration(1), "约 1 分钟");
  assert.equal(formatDuration(45), "约 45 分钟");
  assert.equal(formatDuration(60), "约 1 小时");
  assert.equal(formatDuration(90), "约 1 小时 30 分钟");
  assert.equal(formatDuration(205), "约 3 小时 25 分钟");
  assert.equal(formatDuration(59.6), "约 1 小时"); // 四舍五入
  assert.equal(formatDuration(1440), "约 1 天");
  assert.equal(formatDuration(1500), "约 1 天 1 小时");
  assert.equal(formatDuration(1565), "约 1 天 2 小时 5 分钟");
  for (const bad of [null, undefined, NaN, Infinity, -10, "90", {}]) {
    assert.equal(formatDuration(bad), "约 0 分钟", String(bad));
  }
});

/* ---------- worduseReport ---------- */

test("worduseReport：汇总四项 + 健康提示（错别字/泛滥口头禅/阅读时长）", () => {
  const chapters = [
    ch("他莫明其妙地微微一笑，微微一笑，微微一笑。" +
      "宗门弟子纷纷抬头。".repeat(12), "一"),
  ];
  const r = worduseReport(chapters);
  assert.equal(r.chapterCount, 1);
  assert.equal(r.totalWords, r.readingTime.totalWords);
  assert.ok(r.totalWords > 100);
  assert.equal(r.typos.totalHits, 1);
  assert.ok(r.frequentPhrases.length > 0);
  assert.ok(r.catchphrases.some((c) => c.word === "微微" && c.level === "泛滥"));
  // catchphrases 为普通数组，JSON 往返不丢数据
  assert.equal(JSON.parse(JSON.stringify(r.catchphrases)).length,
    r.catchphrases.length);
  assert.equal(r.summary.typoHits, 1);
  assert.ok(r.summary.floodedCatchphrases.includes("微微"));
  assert.ok(r.hints.some((h) => h.includes("错别字") && h.includes("莫明其妙")));
  assert.ok(r.hints.some((h) => h.includes("泛滥") && h.includes("微微")));
  assert.ok(r.hints.some((h) => h.includes("默读") && h.includes("朗读")));
});

test("worduseReport：空书提示与分组/扁平选项透传", () => {
  const empty = worduseReport([]);
  assert.equal(empty.totalWords, 0);
  assert.equal(empty.hints.length, 1);
  assert.ok(empty.hints[0].includes("暂无正文"));
  assert.deepEqual(empty.summary, {
    typoHits: 0, typoKinds: 0,
    floodedCatchphrases: [], excessiveCatchphrases: [],
  });

  const chapters = [ch("剑决。" + "宗门弟子纷纷抬头。".repeat(12))];
  const grouped = worduseReport(chapters, {
    extraTypos: [{ wrong: "剑决", right: "剑诀" }],
    frequent: { minCount: 100 },
  });
  assert.equal(grouped.typos.totalHits, 1);
  assert.deepEqual(grouped.frequentPhrases, []);
});

/* ---------- 非法入参 / 入参不变 ---------- */

test("非法入参容忍不抛错", () => {
  for (const bad of [null, undefined, 42, "", {}, true]) {
    assert.deepEqual(scanTypos(bad), { hits: [], totalHits: 0, totalKinds: 0 });
    assert.deepEqual(frequentPhrases(bad), []);
    assert.deepEqual(catchphraseDensity(bad).slice(), []);
    assert.equal(catchphraseDensity(bad).totalWords, 0);
    assert.equal(readingTime(bad).totalWords, 0);
    assert.ok(worduseReport(bad).hints.length >= 1);
  }
  const messy = [null, 42, {}, { title: 1, content: {} }, { content: "莫明其妙" }];
  assert.equal(scanTypos(messy).totalHits, 1);
  assert.equal(readingTime(messy).chapterCount, 3); // {}、{title,content 非法}、正常章
  // options 非法
  assert.equal(scanTypos(messy, "x").totalHits, 1);
  assert.ok(Array.isArray(frequentPhrases(messy, null)));
  assert.ok(Array.isArray(catchphraseDensity(messy, 42)));
  assert.equal(readingTime(messy, "x").silentPerMinute, 400);
});

test("入参不变：深冻结 chapters/options 调用全部函数不抛错且内容不变", () => {
  const deepFreeze = (v) => {
    if (v && typeof v === "object") {
      for (const k of Object.keys(v)) deepFreeze(v[k]);
      Object.freeze(v);
    }
    return v;
  };
  const chapters = deepFreeze([
    ch("他莫明其妙地微微一笑。" + "宗门弟子纷纷抬头。".repeat(12), "一"),
    ch("已删莫明其妙", "删", { trashed: true }),
  ]);
  const options = deepFreeze({
    extraTypos: [{ wrong: "剑决", right: "剑诀" }],
    extraWords: ["剑光"],
    thresholds: { normal: 2, high: 5, excessive: 10 },
    nRange: [2, 3, 4],
  });
  const before = JSON.stringify({ chapters, options });
  scanTypos(chapters, options);
  frequentPhrases(chapters, options);
  catchphraseDensity(chapters, options);
  readingTime(chapters, options);
  worduseReport(chapters, options);
  assert.equal(JSON.stringify({ chapters, options }), before);
});
