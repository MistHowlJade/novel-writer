"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../golden-tools.js");

const {
  goldenThreeCheck, parseTypoDictionary, scanTypoDictionary,
  fixTypoDictionary, royaltyEstimate, goldenText
} = tools;

const itemOf = (result, key) => result.items.find((it) => it.key === key);

// 好开局样本：钩子/对话/主角靠前、章末留钩、单章体量达标。
function goodChapter(opening, ending) {
  const filler = "沈青沿着青石路往前走，雨水打湿了衣角，他把伞压低了些，听见远处传来更鼓声。" +
    "街边的铺子陆续亮起灯，伙计搬着木箱进进出出，偶尔有人回头看他一眼，又很快低下头去忙自己的事。";
  const paras = [opening];
  for (let i = 0; i < 24; i++) paras.push(filler);
  paras.push(ending);
  return paras.join("\n");
}
function goodNovel() {
  const ending = "就在这时，身后忽然传来敲门声。“谁？”沈青猛地回头，竟然看见一张熟悉的脸……";
  return {
    title: "退婚后我觉醒了系统",
    intro: "沈青被当众退婚羞辱，绝境之中觉醒系统金手指，从此逆袭打脸。" +
      "背叛他的未婚妻、追杀他的仇家、藏在身世里的秘密与真相，他都要一一讨回来。复仇之路，就此开始！",
    notes: [{ type: "人物", title: "主角：沈青", content: "别名：阿青\n身份：落魄少爷" }],
    chapters: [
      { id: "c1", title: "第一章 退婚", content: goodChapter(
        "“沈青，你被退婚了！”大厅里一片哗然，沈青攥紧拳头，血顺着指缝滴下来。" +
        "他没想到，背叛自己的竟是青梅竹马。就在这时，脑海中突然响起一个声音：系统觉醒，秘密即将揭晓。", ending) },
      { id: "c2", title: "第二章 追杀", content: goodChapter(
        "“站住！”追杀的人堵住了巷口，沈青转身就逃，心里却在盘算如何逆袭。", ending) },
      { id: "c3", title: "第三章 真相", content: goodChapter(
        "“真相只有一个。”沈青推开祠堂的门，秘密就在眼前，他却忽然停住了脚步。", ending) }
    ]
  };
}
// 慢热样本：纯景物、长段落、无对话、无冲突信号。
function slowNovel() {
  const scenery = "山间云雾缓缓流动，溪水绕过岩壁，草木在风里轻轻摇晃，远处峰峦层层叠叠，" +
    "天光一点点漫过山脊，鸟鸣声从谷底传来，又慢慢散进雾气里。";
  const chapter = scenery.repeat(14);
  return {
    title: "山",
    intro: "这是一个故事。",
    chapters: [1, 2, 3].map((i) => ({ id: "s" + i, title: "第" + i + "章", content: chapter }))
  };
}

/* ---------- goldenThreeCheck ---------- */

test("黄金三章：好开局高分，逐项结构完整", () => {
  const result = goldenThreeCheck(goodNovel());
  assert.equal(result.maxScore, 100);
  assert.equal(result.items.length, 11);
  assert.equal(result.items.reduce((s, it) => s + it.maxScore, 0), 100);
  for (const it of result.items) {
    assert.ok(it.key && it.label && it.detail && it.suggestion);
    assert.ok(["pass", "warn", "fail", "na"].includes(it.status));
    assert.ok(it.score >= 0 && it.score <= it.maxScore);
  }
  assert.ok(result.score >= 70, "score=" + result.score);
  assert.equal(result.totalScore, result.score);
  assert.ok(["A", "B"].includes(result.grade));
  assert.equal(itemOf(result, "openingHook").status, "pass");
  assert.equal(itemOf(result, "dialogueTiming").status, "pass");
  assert.equal(itemOf(result, "protagonistEntry").status, "pass");
  assert.equal(result.summary.protagonistName, "沈青");
  assert.equal(result.summary.protagonistSource, "card-marked");
  assert.equal(result.summary.checkedChapterCount, 3);
  assert.equal(result.summary.missingChapters, 0);
  assert.ok(result.disclaimer.includes("非 AI"));
});

test("黄金三章：慢热无钩子样本低分标红", () => {
  const result = goldenThreeCheck(slowNovel());
  assert.ok(result.score < 40, "score=" + result.score);
  assert.equal(result.grade, "E");
  assert.ok(result.gradeLabel.includes("慢热"));
  assert.equal(itemOf(result, "openingHook").status, "fail");
  assert.equal(itemOf(result, "openingHook").score, 0);
  assert.equal(itemOf(result, "dialogueTiming").status, "fail");
  assert.equal(itemOf(result, "chapterEndHook1").status, "fail");
  assert.equal(itemOf(result, "conflictSelling").status, "fail");
  assert.ok(result.summary.failCount >= 5);
  assert.ok(result.suggestions.length >= 3);
});

test("黄金三章：空书/非法入参安全，缺章如实标注", () => {
  for (const input of [null, undefined, 42, "x", {}, { chapters: "no" }]) {
    const result = goldenThreeCheck(input);
    assert.equal(result.items.length, 11);
    assert.ok(result.score >= 0 && result.score < 40);
    assert.equal(result.summary.missingChapters, 3);
    assert.equal(itemOf(result, "chapterEndHook2").status, "na");
    assert.ok(itemOf(result, "chapterEndHook2").detail.includes("缺第 2 章"));
  }
  const one = goldenThreeCheck({ title: "青云逆袭录", intro: "x".repeat(80),
    chapters: [{ title: "第一章", content: "“走！”沈青转身离开。" }] });
  assert.equal(one.summary.checkedChapterCount, 1);
  assert.equal(one.summary.missingChapters, 2);
  assert.equal(itemOf(one, "chapterEndHook3").status, "na");
});

test("黄金三章：回收站跳过，chapterIndex 为原下标", () => {
  const novel = goodNovel();
  novel.chapters.unshift({ id: "trash", title: "废稿", trashed: true,
    content: "山".repeat(5000) });
  const result = goldenThreeCheck(novel);
  assert.equal(result.summary.chapterCount, 3);
  assert.equal(itemOf(result, "openingHook").chapterIndex, 1);
  assert.equal(itemOf(result, "chapterEndHook1").chapterIndex, 1);
  assert.equal(itemOf(result, "chapterEndHook3").chapterIndex, 3);
});

test("黄金三章：无人物卡时高频人名近似并明示，指定主角名优先", () => {
  const novel = goodNovel();
  delete novel.notes;
  const approx = goldenThreeCheck(novel);
  assert.equal(approx.summary.protagonistName, "沈青");
  assert.equal(approx.summary.protagonistSource, "approximate");
  assert.ok(itemOf(approx, "protagonistEntry").detail.includes("近似"));
  assert.ok(itemOf(approx, "protagonistEntry").score <= 9);

  const named = goldenThreeCheck(slowNovel(), { protagonistName: "不存在的人" });
  assert.equal(named.summary.protagonistSource, "explicit");
  assert.equal(itemOf(named, "protagonistEntry").score, 0);
  assert.equal(itemOf(named, "protagonistEntry").status, "fail");
});

test("黄金三章：信息倾倒——设定词密 + 长段落扣分", () => {
  const dump = ("所谓修炼体系，分为九大境界，宗门与家族势力遍布大陆，灵气、功法、" +
    "血脉、体质、等级、修为、灵石、丹药、法宝、阵法、秘境、遗迹、位面、星域、" +
    "联邦、王国、部落、种族、职业、学院、门派、王朝、帝国，传说上古时期据说共有九十九种规则。").repeat(4);
  const result = goldenThreeCheck({ title: "设定集", intro: "简介".repeat(40),
    chapters: [{ title: "第一章", content: dump }] });
  const item = itemOf(result, "infoDump");
  assert.ok(item.score < 4, "score=" + item.score);
  assert.ok(item.detail.includes("次/千字"));
});

test("黄金三章：入参不变", () => {
  const novel = goodNovel();
  const snapshot = JSON.stringify(novel);
  goldenThreeCheck(novel);
  assert.equal(JSON.stringify(novel), snapshot);
});

/* ---------- 错别字词典解析 ---------- */

test("词典解析：分隔符容忍、注释空行、错误行与冲突覆盖", () => {
  const parsed = parseTypoDictionary([
    "# 我的词典",
    "",
    "登陆=登录",
    "帐号＝账号",
    "做为：作为",
    "既使:即使",
    "没有分隔符的一行",
    "=正形缺错形",
    "错形缺正形=",
    "相同=相同",
    "登陆=登入", // 重复错形，后者覆盖
    "＃ 全角注释"
  ].join("\n"));
  assert.deepEqual(parsed.entries, [
    { wrong: "登陆", right: "登入" },
    { wrong: "帐号", right: "账号" },
    { wrong: "做为", right: "作为" },
    { wrong: "既使", right: "即使" }
  ]);
  assert.equal(parsed.errors.length, 4);
  assert.deepEqual(parsed.errors.map((e) => e.line), [7, 8, 9, 10]);
  assert.equal(parsed.conflicts.length, 1);
  assert.equal(parsed.conflicts[0].wrong, "登陆");
  assert.equal(parsed.conflicts[0].previousRight, "登录");
  assert.equal(parsed.conflicts[0].right, "登入");
  assert.deepEqual(parseTypoDictionary(null), { entries: [], errors: [], conflicts: [] });
  assert.deepEqual(parseTypoDictionary(42).entries, []);
});

/* ---------- 错别字扫描与修复 ---------- */

test("词典扫描：长词遮盖短词、正形不误报、按章计数", () => {
  const novel = { title: "测试", chapters: [
    { title: "第一章", content: "帐号和帐本，账号是正形，登陆一次。" },
    { title: "废稿", trashed: true, content: "帐号帐号登陆登陆" },
    { title: "第三章", content: "又登陆了，帐号也错了。" }
  ] };
  const entries = [
    { wrong: "帐", right: "账" },
    { wrong: "帐号", right: "账号" },
    { wrong: "登陆", right: "登录" },
    { wrong: "没出现", right: "未出现" }
  ];
  const result = scanTypoDictionary(novel, entries);
  const byWrong = Object.fromEntries(result.entries.map((e) => [e.wrong, e]));
  assert.equal(byWrong["帐号"].totalCount, 2); // 长词优先，回收站不计
  assert.deepEqual(byWrong["帐号"].chapters, [
    { chapterIndex: 0, chapterTitle: "第一章", count: 1 },
    { chapterIndex: 2, chapterTitle: "第三章", count: 1 }
  ]);
  assert.equal(byWrong["帐"].totalCount, 1); // 只剩「帐本」，帐号内不重复计
  assert.equal(byWrong["登陆"].totalCount, 2);
  assert.equal(byWrong["没出现"].totalCount, 0);
  assert.equal(result.summary.totalCount, 5);
  assert.equal(result.summary.hitEntryCount, 3);
  assert.equal(result.summary.chapterCount, 2);
  // 按次数降序
  assert.ok(result.entries[0].totalCount >= result.entries[result.entries.length - 1].totalCount);
});

test("词典扫描：正形内部含错形时不误报", () => {
  const result = scanTypoDictionary(
    { chapters: [{ title: "一", content: "人们都来了，人人有份，登录后登陆。" }] },
    [{ wrong: "人", right: "人们" }, { wrong: "登陆", right: "登录" }]);
  const byWrong = Object.fromEntries(result.entries.map((e) => [e.wrong, e]));
  assert.equal(byWrong["人"].totalCount, 2); // 「人们」不计，后面两个人计
  assert.equal(byWrong["登陆"].totalCount, 1); // 「登录」不误报
});

test("单章修复：长词优先、正形不动、不链式二次替换", () => {
  const fixed = fixTypoDictionary("帐号和帐本，账号正确，登陆登陆。",
    [{ wrong: "帐", right: "账" }, { wrong: "帐号", right: "账号" },
     { wrong: "登陆", right: "登录" }]);
  assert.equal(fixed.text, "账号和账本，账号正确，登录登录。");
  assert.equal(fixed.replacements, 4);
  assert.equal(fixed.details.length, 3);

  const chain = fixTypoDictionary("甲乙", [
    { wrong: "甲", right: "乙" }, { wrong: "乙", right: "丙" }]);
  assert.equal(chain.text, "乙丙"); // 替换出的乙不再被改成丙
  assert.equal(chain.replacements, 2);

  assert.deepEqual(fixTypoDictionary(null, null),
    { text: "", replacements: 0, details: [] });
  assert.equal(fixTypoDictionary("原文", "登陆=登录").text, "原文");
  // parse 结果可直接传入
  const parsed = parseTypoDictionary("登陆=登录");
  assert.equal(fixTypoDictionary("登陆", parsed).text, "登录");
  assert.equal(scanTypoDictionary({ chapters: [{ content: "登陆" }] }, parsed)
    .summary.totalCount, 1);
});

test("词典扫描/修复：入参不变、非法入参安全", () => {
  const entries = [{ wrong: "登陆", right: "登录" }, { wrong: "登陆", right: "登入" },
    null, { wrong: "", right: "x" }, { wrong: "同", right: "同" }];
  const snapshot = JSON.stringify(entries);
  const result = scanTypoDictionary(null, entries);
  assert.equal(result.summary.entryCount, 1); // 重复后者覆盖、非法丢弃
  assert.equal(result.entries[0].right, "登入");
  fixTypoDictionary("登陆", entries);
  assert.equal(JSON.stringify(entries), snapshot);
});

/* ---------- 稿费与完结测算 ---------- */

function royaltyNovel() {
  return { title: "测算书", chapters: [
    { title: "第一章", content: "字".repeat(6000) },
    { title: "废稿", trashed: true, content: "字".repeat(9999) },
    { title: "第二章", content: "字".repeat(4000) }
  ] };
}

test("稿费测算：已挣/完结/天数/日期/月入/目标反推", () => {
  const r = royaltyEstimate(royaltyNovel(), {
    pricePerThousand: 20, dailyWords: 4000, targetTotalWords: 50000,
    fullAttendanceMonthly: 1000, monthlyIncomeGoal: 7000,
    startDate: "2025-12-02", today: "2026-01-01"
  });
  assert.equal(r.currentWords, 10000); // 回收站不计
  assert.equal(r.earnedRoyalty, 200);
  assert.equal(r.totalRoyalty, 1000);
  assert.equal(r.remainingWords, 40000);
  assert.equal(r.remainingRoyalty, 800);
  assert.equal(r.remainingDays, 10);
  assert.equal(r.finishDate, "2026-01-11");
  assert.equal(r.baseDate, "2026-01-01");
  assert.equal(r.elapsedDays, 30);
  assert.equal(r.actualDailyAverage, 333);
  assert.equal(r.monthlyWords, 120000);
  assert.equal(r.monthlyRoyalty, 2400);
  assert.equal(r.monthlyIncome, 3400); // 含全勤
  assert.equal(r.requiredDailyWords, 10000); // (7000-1000)*1000/(20*30)
  assert.ok(r.assumptions.some((a) => a.includes("30 天")));
});

test("稿费测算：已达目标、目标小于当前、全勤覆盖月入目标", () => {
  const done = royaltyEstimate(royaltyNovel(), {
    pricePerThousand: 30, dailyWords: 4000, targetTotalWords: 8000,
    fullAttendanceMonthly: 5000, monthlyIncomeGoal: 4000, today: "2026-06-15"
  });
  assert.equal(done.remainingWords, 0);
  assert.equal(done.remainingDays, 0);
  assert.equal(done.finishDate, "2026-06-15");
  assert.equal(done.totalRoyalty, 300); // 按当前 10000 字
  assert.equal(done.requiredDailyWords, 0); // 全勤已覆盖目标
  assert.ok(done.assumptions.some((a) => a.includes("小于当前字数")));
});

test("稿费测算：非法/缺省参数安全处理并标注 assumptions", () => {
  const r = royaltyEstimate(null, { pricePerThousand: -5, dailyWords: "abc",
    today: "不是日期" });
  assert.equal(r.currentWords, 0);
  assert.equal(r.pricePerThousand, 0);
  assert.equal(r.dailyWords, 0);
  assert.equal(r.earnedRoyalty, 0);
  assert.ok(r.assumptions.length >= 3);
  assert.ok(r.assumptions.some((a) => a.includes("千字单价")));
  assert.ok(r.assumptions.some((a) => a.includes("目标总字数")));

  const noDaily = royaltyEstimate(royaltyNovel(), {
    pricePerThousand: 20, targetTotalWords: 100000, monthlyIncomeGoal: 5000,
    today: "2026-01-01"
  });
  assert.equal(noDaily.remainingDays, null);
  assert.equal(noDaily.finishDate, null);
  assert.equal(noDaily.requiredDailyWords, 8334); // ceil(5000*1000/(20*30))

  const noPrice = royaltyEstimate(royaltyNovel(), {
    dailyWords: 4000, targetTotalWords: 20000, monthlyIncomeGoal: 5000,
    today: new Date(Date.UTC(2026, 0, 1))
  });
  assert.equal(noPrice.requiredDailyWords, null);
  assert.equal(noPrice.remainingDays, 3); // ceil(10000/4000)
  assert.equal(noPrice.finishDate, "2026-01-04");
  assert.deepEqual(royaltyEstimate().assumptions.length > 0, true);
});

/* ---------- 文本报告 ---------- */

test("goldenText：纯文本报告含总分/逐项/建议/说明", () => {
  const result = goldenThreeCheck(slowNovel());
  const text = goldenText(result);
  assert.ok(text.startsWith("《山》黄金三章体检报告"));
  assert.ok(text.includes("总分：" + result.score + " / 100"));
  assert.ok(text.includes("慢热"));
  assert.ok(text.includes("第一章开头钩子"));
  assert.ok(text.includes("改进建议汇总"));
  assert.ok(text.includes("非 AI"));
  assert.ok(text.endsWith("\n"));

  const renamed = goldenText(result, "新书名");
  assert.ok(renamed.startsWith("《新书名》"));
  assert.ok(goldenText(null).includes("暂无体检结果"));
  assert.ok(goldenText({}).includes("暂无体检结果"));
});
