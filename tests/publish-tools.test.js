"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../publish-tools.js");
const {
  formatChapterForPublish, splitChapterForPublish, publishChecklist,
  updateScheduleStats, introVariants, countWords,
} = tools;

const INDENT = "　　"; // 两个全角空格
const para = (ch, n) => ch.repeat(n); // n 字一段（无标点，字数好算）

/* ---------- formatChapterForPublish：平台预设 ---------- */

const CHAPTER = {
  title: "第一章 雪夜",
  content: "雪下了一整夜。\n\n\n  他推开门,看见院子里站着一个人!  \n\"你来了?\"他问。",
};

test("format generic：全角缩进 + 段间空行 + 标点转中文", () => {
  const out = formatChapterForPublish(CHAPTER, { platform: "generic" });
  assert.equal(out, [
    "第一章 雪夜",
    "",
    INDENT + "雪下了一整夜。",
    "",
    INDENT + "他推开门，看见院子里站着一个人！",
    "",
    INDENT + "“你来了？”他问。",
  ].join("\n"));
});

test("format qidian：全角缩进但段间不空行", () => {
  const out = formatChapterForPublish(CHAPTER, { platform: "qidian" });
  assert.equal(out, [
    "第一章 雪夜",
    "",
    INDENT + "雪下了一整夜。",
    INDENT + "他推开门，看见院子里站着一个人！",
    INDENT + "“你来了？”他问。",
  ].join("\n"));
});

test("format fanqie：无缩进 + 段间空行；jinjiang：缩进 + 空行", () => {
  const fanqie = formatChapterForPublish(CHAPTER, { platform: "fanqie" });
  assert.ok(!fanqie.includes("　"));
  assert.ok(fanqie.includes("雪下了一整夜。\n\n他推开门"));
  const jinjiang = formatChapterForPublish(CHAPTER, { platform: "jinjiang" });
  assert.ok(jinjiang.includes(INDENT + "雪下了一整夜。\n\n" + INDENT + "他推开门"));
});

test("format 未知平台按 generic；缺省也是 generic", () => {
  assert.equal(
    formatChapterForPublish(CHAPTER, { platform: "unknown" }),
    formatChapterForPublish(CHAPTER)
  );
});

test("format indent / blankLineBetweenParagraphs 可覆盖平台预设", () => {
  const noIndent = formatChapterForPublish(CHAPTER, { platform: "qidian", indent: "none" });
  assert.ok(!noIndent.includes("　"));
  const indentFanqie = formatChapterForPublish(CHAPTER, { platform: "fanqie", indent: "fullwidth" });
  assert.ok(indentFanqie.includes(INDENT + "雪下了一整夜。"));
  const blankQidian = formatChapterForPublish(CHAPTER, { platform: "qidian", blankLineBetweenParagraphs: true });
  assert.ok(blankQidian.includes("雪下了一整夜。\n\n" + INDENT));
  const tightGeneric = formatChapterForPublish(CHAPTER, { blankLineBetweenParagraphs: false });
  assert.ok(tightGeneric.includes("雪下了一整夜。\n" + INDENT + "他推开门"));
});

test("format 去多余空行与行首尾空格（含全角空格），段内连续空白压成一个", () => {
  const out = formatChapterForPublish({
    title: "  第二章  ",
    content: "\n\n　　第一段  有  空格。　\n\n\n\n第二段。\n\n",
  }, { indent: "none" });
  assert.equal(out, "第二章\n\n第一段 有 空格。\n\n第二段。");
});

test("format 正文首段与标题相同时不重复标题；includeTitle 可关", () => {
  const ch = { title: "第三章 风起", content: "第三章 风起\n正文第一段。" };
  const out = formatChapterForPublish(ch, { indent: "none" });
  assert.equal(out, "第三章 风起\n\n正文第一段。");
  assert.equal(formatChapterForPublish(ch, { indent: "none", includeTitle: false }), "正文第一段。");
});

test("format 标点统一：括号 / 引号 / 省略号 / 破折号，数字语境保留半角", () => {
  const out = formatChapterForPublish({
    title: "第四章",
    content: "他说:'走吧...'然后(慢慢地)站起来--外面是12:30,温度3.14度,共1,000人;没人说话.",
  }, { indent: "none" });
  assert.ok(out.includes("他说：‘走吧……’然后（慢慢地）站起来——外面是12:30，温度3.14度，共1,000人；没人说话。"));
});

test("format normalizePunctuation 可关（别名 punctuation:false）", () => {
  const ch = { title: "第五章", content: "Hello, world!" };
  assert.ok(formatChapterForPublish(ch, { indent: "none" }).includes("Hello， world！"));
  assert.ok(formatChapterForPublish(ch, { indent: "none", normalizePunctuation: false }).includes("Hello, world!"));
  assert.ok(formatChapterForPublish(ch, { indent: "none", punctuation: false }).includes("Hello, world!"));
});

test("format 作者的话：各平台分隔标记，附在末尾并同样缩进", () => {
  const note = "今天加更一章,求收藏!";
  const generic = formatChapterForPublish(CHAPTER, { authorNote: note });
  assert.ok(generic.endsWith("—— 作者的话 ——\n" + INDENT + "今天加更一章，求收藏！"));
  assert.ok(formatChapterForPublish(CHAPTER, { platform: "qidian", authorNote: note })
    .includes("\n\n作者的话：\n" + INDENT));
  assert.ok(formatChapterForPublish(CHAPTER, { platform: "jinjiang", authorNote: note })
    .includes("\n\n作者有话要说：\n" + INDENT));
  const fanqie = formatChapterForPublish(CHAPTER, { platform: "fanqie", authorNote: note });
  assert.ok(fanqie.endsWith("【作者的话】\n今天加更一章，求收藏！"));
  // 空作者的话不附标记
  assert.ok(!formatChapterForPublish(CHAPTER, { authorNote: "  \n " }).includes("作者的话"));
});

test("format 空章节 / 字符串入参 / 无标题", () => {
  assert.equal(formatChapterForPublish(null), "");
  assert.equal(formatChapterForPublish({ title: "第六章", content: "" }), "第六章");
  assert.equal(formatChapterForPublish("只有正文。", { indent: "none" }), "只有正文。");
  assert.equal(formatChapterForPublish({ content: "只有正文。" }, { indent: "none" }), "只有正文。");
});

/* ---------- splitChapterForPublish ---------- */

test("split 短章原样返回一份（不清洗、不加后缀）", () => {
  const content = "  第一段。\n\n\n第二段。  ";
  const parts = splitChapterForPublish({ title: "第一章", content }, 2000);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].title, "第一章");
  assert.equal(parts[0].content, content);
  assert.equal(parts[0].words, countWords(content));
  // 恰好等于 maxChars 也不切
  assert.equal(splitChapterForPublish({ title: "第一章", content: para("字", 2000) }, 2000).length, 1);
});

test("split 长章按段落切分：标题后缀、每份接近上限、不丢字", () => {
  const paras = Array.from({ length: 10 }, (_, i) => para(String(i), 600));
  const parts = splitChapterForPublish({ title: "第十章 决战", content: paras.join("\n\n") }, 2000);
  // 600*3=1800 一份，6000 字切 4 份（1800/1800/1800/600）
  assert.equal(parts.length, 4);
  assert.deepEqual(parts.map(p => p.title),
    ["第十章 决战（1）", "第十章 决战（2）", "第十章 决战（3）", "第十章 决战（4）"]);
  assert.deepEqual(parts.map(p => p.words), [1800, 1800, 1800, 600]);
  assert.equal(parts.reduce((s, p) => s + p.words, 0), 6000);
  // 段落边界：每份内容是完整段落以空行连接
  assert.equal(parts[0].content, paras.slice(0, 3).join("\n\n"));
});

test("split 略超上限且更接近上限时并入（不超太多）", () => {
  // 1000 + 1050 = 2050，只超 2.5% 且比 1000 更接近 2000 -> 并入；
  // 但整章必须切出至少两份，所以后面再跟一段
  const content = [para("甲", 1000), para("乙", 1050), para("丙", 1500)].join("\n\n");
  const parts = splitChapterForPublish({ title: "第一章", content }, 2000);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(p => p.words), [2050, 1500]);
});

test("split 超出太多则不在段落中间硬切", () => {
  // 1500 + 1500 = 3000，超 50%，必须分开
  const content = [para("甲", 1500), para("乙", 1500)].join("\n\n");
  const parts = splitChapterForPublish({ title: "第一章", content }, 2000);
  assert.deepEqual(parts.map(p => p.words), [1500, 1500]);
});

test("split 单段超长按句子切，单句超长硬切", () => {
  const sentence = para("句", 499) + "。"; // 500 字一句
  const content = sentence.repeat(10); // 一段 5000 字
  const parts = splitChapterForPublish({ title: "第一章", content }, 2000);
  assert.deepEqual(parts.map(p => p.words), [2000, 2000, 1000]);
  assert.equal(parts[0].content, sentence.repeat(4)); // 句间不加空行

  const noPunct = splitChapterForPublish({ title: "第一章", content: para("字", 4500) }, 2000);
  assert.deepEqual(noPunct.map(p => p.words), [2000, 2000, 500]);
});

test("split 尾巴太短时并回上一份（仍至少两份）", () => {
  // 1900 + 1900 + 200：尾巴 200 < 500 且 1900+200=2100 <= 2300 -> 合并
  const content = [para("甲", 1900), para("乙", 1900), para("丙", 200)].join("\n\n");
  const parts = splitChapterForPublish({ title: "第一章", content }, 2000);
  assert.deepEqual(parts.map(p => p.words), [1900, 2100]);
});

test("split 标题已有（n）后缀先去掉；无标题用未命名章节；maxChars 非法回退 2000", () => {
  const content = [para("甲", 1500), para("乙", 1500)].join("\n\n");
  const parts = splitChapterForPublish({ title: "第一章（9）", content }, 2000);
  assert.deepEqual(parts.map(p => p.title), ["第一章（1）", "第一章（2）"]);
  assert.equal(splitChapterForPublish({ content: "短。" }, 2000)[0].title, "未命名章节");
  for (const bad of [0, -5, "x", null, undefined]) {
    assert.equal(splitChapterForPublish({ title: "第一章", content: para("字", 3000) }, bad).length, 2);
  }
});

/* ---------- publishChecklist ---------- */

const GOOD_NOVEL = {
  title: "雪夜行",
  intro: "这是一个关于雪夜与江湖的故事，主角在风雪中踏上复仇之路，一路上结识了许多伙伴，也揭开了尘封多年的秘密。",
  status: "连载中",
  chapters: [{ title: "第一章 雪夜", content: Array.from({ length: 10 }, () => para("字", 250)).join("\n\n"), status: "done" }],
};
const byItem = list => Object.fromEntries(list.map(i => [i.item, i]));

test("checklist 全部达标时六项 ok 且顺序固定", () => {
  const list = publishChecklist(GOOD_NOVEL);
  assert.deepEqual(list.map(i => i.item),
    ["章节标题", "章节字数", "敏感占位符", "段落长度", "作品简介", "更新状态"]);
  assert.ok(list.every(i => i.level === "ok"), JSON.stringify(list));
  assert.ok(list.every(i => typeof i.detail === "string" && i.detail.length > 0));
});

test("checklist 标题格式：规范 / 特殊章 / 不规范 / 为空 / 过长", () => {
  const check = title => byItem(publishChecklist(GOOD_NOVEL, { title, content: para("字", 2500) }))["章节标题"];
  assert.equal(check("第十二章 风起").level, "ok");
  assert.equal(check("第12章").level, "ok");
  assert.equal(check("序章").level, "ok");
  assert.equal(check("番外：多年以后").level, "ok");
  assert.equal(check("雪夜").level, "warn");
  assert.equal(check("").level, "error");
  assert.equal(check("第一章 " + para("长", 40)).level, "warn");
});

test("checklist 字数下限 2000：过少 error、偏少 warn、过长 warn", () => {
  const check = n => byItem(publishChecklist(GOOD_NOVEL,
    { title: "第一章", content: para("字", n) }))["章节字数"];
  assert.equal(check(0).level, "error");
  assert.equal(check(500).level, "error");
  assert.equal(check(1500).level, "warn");
  assert.match(check(1500).detail, /1500/);
  assert.equal(check(2000).level, "ok");
  assert.equal(check(9000).level, "warn");
});

test("checklist 敏感占位符检出并列举", () => {
  const ch = { title: "第一章", content: para("字", 2100) + "\nTODO 这里待补，名字先用XXX代替{{name}}【】" };
  const item = byItem(publishChecklist(GOOD_NOVEL, ch))["敏感占位符"];
  assert.equal(item.level, "error");
  assert.match(item.detail, /TODO/);
  assert.match(item.detail, /待补/);
  const clean = byItem(publishChecklist(GOOD_NOVEL, { title: "第一章", content: para("字", 2100) }))["敏感占位符"];
  assert.equal(clean.level, "ok");
});

test("checklist 段落过长 warn / error", () => {
  const check = content => byItem(publishChecklist(GOOD_NOVEL, { title: "第一章", content }))["段落长度"];
  // 最长一段 600 字 -> warn
  assert.equal(check([para("字", 600), para("字", 400), para("字", 400)].join("\n\n")).level, "warn");
  assert.equal(check(para("字", 2500)).level, "error"); // 一段到底
  assert.equal(check("").level, "error");
});

test("checklist 简介长度：空 error、过短 / 过长 warn", () => {
  const check = intro => byItem(publishChecklist({ ...GOOD_NOVEL, intro }))["作品简介"];
  assert.equal(check("").level, "error");
  assert.equal(check("一个故事。").level, "warn");
  assert.equal(check(para("字", 400)).level, "warn");
  assert.equal(check(para("字", 100)).level, "ok");
});

test("checklist 更新状态：连载 / 完结 / 暂停 / 未设 / 草稿章", () => {
  const check = (status, chapter) =>
    byItem(publishChecklist({ ...GOOD_NOVEL, status }, chapter))["更新状态"];
  assert.equal(check("连载中").level, "ok");
  assert.equal(check("已完结").level, "ok");
  assert.equal(check("暂停更新").level, "warn");
  assert.equal(check("").level, "warn");
  assert.equal(check("连载中", { title: "第一章", content: para("字", 2500), status: "draft" }).level, "warn");
});

test("checklist 无章节 / 空 novel 不崩，chapter 缺省取最后一章", () => {
  const empty = publishChecklist(null);
  assert.equal(empty.length, 6);
  assert.equal(byItem(empty)["章节标题"].level, "error");
  const novel = { ...GOOD_NOVEL, chapters: [
    { title: "第一章", content: para("字", 100) },
    { title: "第二章", content: para("字", 2500) },
  ] };
  assert.equal(byItem(publishChecklist(novel))["章节字数"].level, "ok"); // 取最后一章
});

/* ---------- updateScheduleStats ---------- */

test("schedule 近 7 天更新天数、字数与达标天数", () => {
  const daily = {
    "2026-12-11": 2500, "2026-12-10": 0, "2026-12-09": 2000,
    "2026-12-07": 3000, "2026-12-05": 1000, // 12-05 在近 7 天内（12-05..12-11）
    "2026-12-04": 9999,                     // 近 7 天外
    "2026-12-12": 9999,                     // 未来，忽略
  };
  const r = updateScheduleStats(daily, "2026-12-11", 2000);
  assert.equal(r.todayWords, 2500);
  assert.equal(r.wroteToday, true);
  assert.equal(r.last7.activeDays, 4);
  assert.equal(r.last7.totalWords, 8500);
  assert.equal(r.last7.goalDays, 3);
  assert.equal(r.last7Days.length, 7);
  assert.equal(r.last7Days[0].dateKey, "2026-12-05");
  assert.equal(r.last7Days[6].dateKey, "2026-12-11");
  assert.equal(r.last7Days[6].goalMet, true);
  assert.equal(r.daysSinceLastUpdate, 0);
  assert.equal(r.breakDays, 0);
  assert.equal(r.lastUpdateKey, "2026-12-11");
});

test("schedule 断更计算：昨天更新不算断更，3 天前更新断更 2 天", () => {
  const yesterday = updateScheduleStats({ "2026-12-10": 2000 }, "2026-12-11");
  assert.equal(yesterday.daysSinceLastUpdate, 1);
  assert.equal(yesterday.breakDays, 0);
  assert.equal(yesterday.wroteToday, false);

  const threeDays = updateScheduleStats({ "2026-12-08": 2000 }, "2026-12-11");
  assert.equal(threeDays.daysSinceLastUpdate, 3);
  assert.equal(threeDays.breakDays, 2); // 完整错过 12-09、12-10
  assert.equal(threeDays.lastUpdateKey, "2026-12-08");

  const never = updateScheduleStats({}, "2026-12-11");
  assert.equal(never.lastUpdateKey, null);
  assert.equal(never.daysSinceLastUpdate, null);
  assert.equal(never.breakDays, null);
  // 只有未来记录也算从未更新
  assert.equal(updateScheduleStats({ "2026-12-20": 2000 }, "2026-12-11").lastUpdateKey, null);
  // 0 字记录不算更新
  assert.equal(updateScheduleStats({ "2026-12-11": 0 }, "2026-12-11").lastUpdateKey, null);
});

test("schedule 本月字数 / 天数 / 更新率，跨月不串", () => {
  const daily = {
    "2026-11-30": 5000, // 上月
    "2026-12-01": 2000, "2026-12-02": 2000, "2026-12-11": 1000,
  };
  const r = updateScheduleStats(daily, "2026-12-11", { goal: 2000 });
  assert.equal(r.month.year, 2026);
  assert.equal(r.month.month, 12);
  assert.equal(r.month.totalWords, 5000);
  assert.equal(r.month.activeDays, 3);
  assert.equal(r.month.goalDays, 2);
  assert.equal(r.month.elapsedDays, 11);
  assert.equal(r.month.daysInMonth, 31);
  assert.equal(r.month.updateRate, 27.3); // 3/11
  assert.equal(r.goal, 2000);
});

test("schedule 无 goal 时 goalDays 为 null；非法 todayKey 与脏数据", () => {
  const r = updateScheduleStats({ "2026-12-11": "abc", "bad": 100, "2026-12-10": -50 }, "2026-12-11");
  assert.equal(r.goal, null);
  assert.equal(r.last7.goalDays, null);
  assert.equal(r.month.goalDays, null);
  assert.equal(r.todayWords, 0);
  assert.equal(r.lastUpdateKey, null);

  const bad = updateScheduleStats({ "2026-12-11": 2000 }, "not-a-date", 2000);
  assert.equal(bad.todayWords, 0);
  assert.equal(bad.month, null);
  assert.equal(bad.breakDays, null);
  assert.deepEqual(bad.last7Days, []);
});

/* ---------- introVariants ---------- */

test("intro 短简介四版一致，hook 为首句", () => {
  const intro = "他重生了。这一世，他要拿回属于自己的一切。";
  const v = introVariants(intro);
  assert.equal(v.hook, "他重生了。");
  assert.equal(v.oneLiner, "他重生了。");
  assert.equal(v.short, intro);
  assert.equal(v.long, intro);
});

test("intro 一句话版 <=30 字：首句太长时在标点处截断", () => {
  const intro = "三年前他被逐出师门，流落江湖受尽白眼，如今他带着一身绝学归来，只为查清当年真相。" +
    "而等待他的，是更大的阴谋。";
  const v = introVariants(intro);
  assert.ok(Array.from(v.oneLiner).length <= 30);
  assert.ok(v.oneLiner.endsWith("…"));
  assert.ok(intro.startsWith(v.oneLiner.slice(0, -1)));
  assert.equal(v.hook, "三年前他被逐出师门，流落江湖受尽白眼，如今他带着一身绝学归来，只为查清当年真相。");
});

test("intro 短版 <=100 字，长版保留原文段落", () => {
  const sentence = "江湖夜雨十年灯，他提着一盏旧灯走过长街，寻找失散多年的故人。";
  const intro = sentence.repeat(6) + "\n\n" + sentence.repeat(2);
  const v = introVariants(intro);
  assert.ok(Array.from(v.short).length <= 100);
  assert.ok(!v.short.includes("\n"));
  assert.equal(v.long, intro);
  assert.equal(v.hook, sentence);
  // 首句 31 字 > 30，一句话版从全文截断
  assert.ok(Array.from(v.oneLiner).length <= 30);
});

test("intro 无标点长文硬切加省略号；空简介全空", () => {
  const v = introVariants(para("字", 200));
  assert.equal(Array.from(v.oneLiner).length, 30);
  assert.ok(v.oneLiner.endsWith("…"));
  assert.equal(Array.from(v.short).length, 100);
  assert.equal(v.hook, para("字", 200)); // 无句末标点，hook 为全文
  assert.deepEqual(introVariants(""), { oneLiner: "", short: "", long: "", hook: "" });
  assert.deepEqual(introVariants(null), { oneLiner: "", short: "", long: "", hook: "" });
  assert.deepEqual(introVariants("  \n "), { oneLiner: "", short: "", long: "", hook: "" });
});

test("intro 截断恰好落在句末时不加省略号", () => {
  const intro = para("甲", 29) + "。" + para("乙", 50) + "。";
  const v = introVariants(intro);
  assert.equal(v.oneLiner, para("甲", 29) + "。"); // 恰好 30 字且是首句
});

/* ---------- 导出 ---------- */

test("模块导出 API 齐全", () => {
  for (const name of ["formatChapterForPublish", "splitChapterForPublish", "publishChecklist",
    "updateScheduleStats", "introVariants"]) {
    assert.equal(typeof tools[name], "function", name);
  }
});
