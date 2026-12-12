"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../rhythm-tools.js");

const {
  chapterTension,
  rhythmCurve,
  chapterMentions,
  mentionIndex,
  extractTerms,
  CONFLICT_WORDS
} = tools;

/* ---------- 测试数据 ---------- */

// 平淡章：长段落、长句、无对话/感叹/冲突词。
const CALM_PARA = "清晨的雾气从山谷里缓缓升起来，沿着青石小路一路漫到村口的老槐树下，" +
  "枝叶间漏下的光斑落在石桌上，随着微风轻轻晃动，仿佛谁在慢慢翻动一本旧书的书页，" +
  "让人忍不住放慢脚步多看一会儿。午后的阳光洒在院子里，晾晒的衣物散发着淡淡的皂角香气，" +
  "老人坐在藤椅上摇着蒲扇，听着远处田野里传来的蛙鸣，日子就这样不紧不慢地流淌着。";
function calmChapter(title) {
  return { title: title || "日常", content: [CALM_PARA, CALM_PARA, CALM_PARA].join("\n\n") };
}
// 紧张章：短段落、短句、对话、感叹、冲突词密集。
const TENSE_LINES = [
  "「杀！」他怒吼一声，剑已出鞘！",
  "寒光一闪，血溅长空！",
  "「快逃！」她尖叫着后退，脸色惨白。",
  "追兵已至，危机迫近，退路全无！",
  "他咬牙反击，一拳轰碎了石门！",
  "「你敢？」对方冷笑，杀意如潮！",
  "绝境之中，他拼命搏命，刀光如雨！",
  "轰！墙壁崩溃，碎石飞溅！",
  "她颤抖着嘶吼：「不要死！」",
  "千钧一发，他险些被一剑穿心！"
];
function tenseChapter(title) {
  return { title: title || "决战", content: TENSE_LINES.join("\n") };
}

const NOTES = [
  { id: "n1", type: "人物", title: "沈青/阿青", content: "青云宗弟子。\n别名：青哥\n性格沉稳。" },
  { id: "n2", type: "人物", title: "林晚", content: "别名：晚晚、小晚\n出身江南。" },
  { id: "n3", type: "世界观", title: "青云宗", content: "天下第一宗门。" },
  { id: "n4", type: "世界观", title: "青云", content: "一座山。" },
  { id: "n5", type: "物品", title: "剑", content: "单字词条，默认应被忽略。" }
];

/* ---------- chapterTension ---------- */

test("紧张章评分显著高于平淡章且分档正确", () => {
  const calm = chapterTension(calmChapter());
  const tense = chapterTension(tenseChapter());
  assert.equal(calm.level, "平缓");
  assert.ok(calm.score < 30, "平淡章应 <30，实际 " + calm.score);
  assert.equal(tense.level, "高潮");
  assert.ok(tense.score >= 75, "紧张章应 ≥75，实际 " + tense.score);
  assert.ok(tense.score - calm.score >= 40);
});

test("因子计算：对话占比/感叹密度/短句占比/段长", () => {
  const r = chapterTension({ content: "「走！」" });
  assert.equal(r.words, 4);
  assert.equal(r.factors.dialogueRatio, 0.5); // 引号内「走！」2 字 / 全文 4 字
  assert.equal(r.factors.exclaimPer1k, 250); // 1 个感叹号 / 4 字 * 1000
  assert.equal(r.factors.shortSentenceRatio, 1);
  assert.equal(r.factors.avgParagraphWords, 4);
});

test("冲突词长词优先遮罩：「杀意」只计 1 次不重复计「杀」", () => {
  const r = chapterTension({ content: "杀意" });
  assert.equal(r.factors.conflictPer1k, 500); // 1 次 / 2 字 * 1000
  assert.ok(CONFLICT_WORDS.length >= 40);
  assert.ok(CONFLICT_WORDS.includes("千钧一发"));
});

test("空章与非法入参不抛错，score=0 平缓", () => {
  for (const bad of [null, undefined, {}, { content: "" }, { content: "  \n\n " }, 42, []]) {
    const r = chapterTension(bad);
    assert.equal(r.score, 0);
    assert.equal(r.level, "平缓");
    assert.equal(r.words, 0);
  }
  // 字符串直接当正文
  assert.ok(chapterTension(TENSE_LINES.join("\n")).score >= 75);
});

test("权重可覆盖；全零权重回退默认", () => {
  const ch = tenseChapter();
  const onlyConflict = chapterTension(ch, {
    weights: { dialogue: 0, exclaim: 0, shortSentence: 0, conflict: 1, paragraph: 0 }
  });
  assert.equal(onlyConflict.score, 100); // 冲突密度远超满分锚点
  const zeroed = chapterTension(ch, {
    weights: { dialogue: 0, exclaim: 0, shortSentence: 0, conflict: 0, paragraph: 0 }
  });
  assert.equal(zeroed.score, chapterTension(ch).score);
  assert.equal(chapterTension(ch, { weights: "乱写" }).score, chapterTension(ch).score);
});

/* ---------- rhythmCurve ---------- */

test("rhythmCurve 序列与 summary，回收站跳过且下标保留", () => {
  const chapters = [
    calmChapter("一"),
    Object.assign(tenseChapter("已删决战"), { trashed: true }),
    tenseChapter("三")
  ];
  const r = rhythmCurve(chapters);
  assert.equal(r.chapters.length, 2);
  assert.deepEqual(r.chapters.map(c => c.chapterIndex), [0, 2]);
  assert.equal(r.chapters[1].chapterTitle, "三");
  assert.ok(r.chapters[1].words > 0);
  assert.equal(r.summary.totalChapters, 2);
  assert.equal(r.summary.peak.chapterIndex, 2);
  assert.equal(r.summary.calmCount, 1);
  assert.equal(r.summary.climaxCount, 1);
  assert.ok(r.summary.avgScore > 0);
});

test("连续平缓 ≥3 章检出 calm-run，区间与建议齐全", () => {
  const r = rhythmCurve([calmChapter(), calmChapter(), calmChapter(), tenseChapter()]);
  const issue = r.issues.find(i => i.type === "calm-run");
  assert.ok(issue);
  assert.equal(issue.fromIndex, 0);
  assert.equal(issue.toIndex, 2);
  assert.equal(issue.chapterIndex, 0);
  assert.equal(issue.length, 3);
  assert.ok(issue.message.length > 10);
  // 只有 2 章平缓不误报（calmRun 可调）
  const r2 = rhythmCurve([calmChapter(), calmChapter(), tenseChapter()]);
  assert.ok(!r2.issues.some(i => i.type === "calm-run"));
  const r3 = rhythmCurve([calmChapter(), calmChapter(), tenseChapter()], { calmRun: 2 });
  assert.ok(r3.issues.some(i => i.type === "calm-run"));
});

test("高潮连发 ≥3 章检出 climax-run", () => {
  const r = rhythmCurve([tenseChapter(), tenseChapter(), tenseChapter(), calmChapter()]);
  const issue = r.issues.find(i => i.type === "climax-run");
  assert.ok(issue);
  assert.equal(issue.fromIndex, 0);
  assert.equal(issue.toIndex, 2);
  assert.ok(issue.message.includes("疲劳"));
  const r2 = rhythmCurve([tenseChapter(), tenseChapter(), calmChapter()]);
  assert.ok(!r2.issues.some(i => i.type === "climax-run"));
});

test("最近 5 章无紧张及以上检出；有紧张章不误报；章数不足不报", () => {
  const flat = rhythmCurve([tenseChapter(), calmChapter(), calmChapter(), calmChapter(), calmChapter(), calmChapter()]);
  assert.ok(flat.issues.some(i => i.type === "no-tension-recent"));
  const ok = rhythmCurve([calmChapter(), calmChapter(), calmChapter(), calmChapter(), tenseChapter()]);
  assert.ok(!ok.issues.some(i => i.type === "no-tension-recent"));
  const short = rhythmCurve([calmChapter(), calmChapter(), calmChapter(), calmChapter()]);
  assert.ok(!short.issues.some(i => i.type === "no-tension-recent"));
});

test("开篇 3 章全平缓检出 slow-opening；开篇有紧张不误报", () => {
  const slow = rhythmCurve([calmChapter(), calmChapter(), calmChapter(), tenseChapter()]);
  const issue = slow.issues.find(i => i.type === "slow-opening");
  assert.ok(issue);
  assert.equal(issue.chapterIndex, 0);
  assert.ok(issue.message.includes("钩子"));
  const fast = rhythmCurve([calmChapter(), tenseChapter(), calmChapter(), calmChapter()]);
  assert.ok(!fast.issues.some(i => i.type === "slow-opening"));
  assert.ok(!rhythmCurve([calmChapter(), calmChapter()]).issues.some(i => i.type === "slow-opening"));
});

test("rhythmCurve 空与非法入参", () => {
  for (const bad of [null, undefined, [], "x", 42, [null, { trashed: true, content: "杀！" }]]) {
    const r = rhythmCurve(bad);
    assert.deepEqual(r.chapters, []);
    assert.equal(r.summary.avgScore, 0);
    assert.equal(r.summary.peak, null);
    assert.deepEqual(r.issues, []);
  }
});

/* ---------- 词条提取与 chapterMentions ---------- */

test("extractTerms：标题/别名、卡内别名行、单字词忽略", () => {
  const terms = extractTerms(NOTES);
  const shen = terms.find(t => t.name === "沈青");
  assert.deepEqual(shen.aliases, ["阿青", "青哥"]);
  const lin = terms.find(t => t.name === "林晚");
  assert.deepEqual(lin.aliases, ["晚晚", "小晚"]);
  assert.ok(!terms.some(t => t.name === "剑")); // 1 字默认忽略
  const withShort = extractTerms(NOTES, { minNameLength: 1 });
  assert.ok(withShort.some(t => t.name === "剑"));
});

test("chapterMentions：别名归一计数、matchedNames、按次数降序", () => {
  const text = "沈青走进青云宗，阿青回头，青哥笑了。晚晚站在青云之上，沈青又看了一眼。";
  const r = chapterMentions(text, NOTES);
  const shen = r.find(x => x.name === "沈青");
  assert.equal(shen.count, 4); // 沈青×2 + 阿青 + 青哥
  assert.deepEqual(shen.matchedNames, ["沈青", "阿青", "青哥"]);
  assert.equal(shen.noteId, "n1");
  assert.equal(shen.type, "人物");
  assert.equal(r.find(x => x.name === "林晚").count, 1); // 只命中别名晚晚
  assert.deepEqual(r.find(x => x.name === "林晚").matchedNames, ["晚晚"]);
  assert.equal(r[0].name, "沈青"); // 降序第一
  assert.ok(r.every(x => x.count > 0));
});

test("chapterMentions：长词优先，「青云宗」不重复计「青云」", () => {
  const r = chapterMentions("青云宗青云宗，青云之上。", NOTES);
  assert.equal(r.find(x => x.name === "青云宗").count, 2);
  assert.equal(r.find(x => x.name === "青云").count, 1); // 仅「青云之上」一处
});

test("chapterMentions：1 字词默认忽略，minNameLength=1 可放行；limit 生效", () => {
  const text = "他拔剑，剑光如雪，沈青与林晚都在。";
  const r = chapterMentions(text, NOTES);
  assert.ok(!r.some(x => x.name === "剑"));
  const r1 = chapterMentions(text, NOTES, { minNameLength: 1 });
  assert.equal(r1.find(x => x.name === "剑").count, 2);
  assert.equal(chapterMentions(text, NOTES, { limit: 1 }).length, 1);
  assert.deepEqual(chapterMentions(text, NOTES, { limit: 0 }), []);
});

test("别名与他人主名冲突时以主名为准", () => {
  const notes = [
    { id: "a", type: "人物", title: "沈青/阿青", content: "" },
    { id: "b", type: "人物", title: "阿青", content: "" }
  ];
  const r = chapterMentions("阿青来了。", notes);
  assert.equal(r.length, 1);
  assert.equal(r[0].noteId, "b");
  assert.equal(r[0].count, 1);
});

test("chapterMentions 空与非法入参；章节对象入参", () => {
  assert.deepEqual(chapterMentions(null, null), []);
  assert.deepEqual(chapterMentions("", NOTES), []);
  assert.deepEqual(chapterMentions("沈青", "乱写"), []);
  assert.deepEqual(chapterMentions("沈青", [null, 42, { title: "" }]), []);
  const r = chapterMentions({ title: "章", content: "沈青来了。" }, NOTES);
  assert.equal(r[0].name, "沈青");
});

/* ---------- mentionIndex ---------- */

test("mentionIndex：出现章节数/总次数/首次末次/沉睡章数，回收站不计", () => {
  const chapters = [
    { title: "一", content: "沈青与晚晚同行，沈青在前。" },
    { title: "二", content: CALM_PARA },
    { title: "三", content: "阿青回到了青云宗。" },
    { title: "已删", content: "沈青沈青沈青", trashed: true },
    { title: "五", content: CALM_PARA }
  ];
  const r = mentionIndex(chapters, NOTES);
  const shen = r.find(x => x.name === "沈青");
  assert.equal(shen.totalCount, 3); // 一章 2 次 + 三章阿青 1 次，已删章不计
  assert.equal(shen.chaptersPresent, 2);
  assert.equal(shen.firstChapterIndex, 0);
  assert.equal(shen.lastChapterIndex, 2);
  assert.equal(shen.lastChapterTitle, "三");
  assert.equal(shen.dormantChapters, 1); // 未删序列里末次之后只剩第五章
  assert.deepEqual(shen.mentionsByChapter.map(m => m.chapterIndex), [0, 2]);

  const lin = r.find(x => x.name === "林晚");
  assert.equal(lin.totalCount, 1);
  assert.equal(lin.dormantChapters, 3);

  const never = r.find(x => x.name === "青云"); // 「青云宗」遮罩后从未单独出现
  assert.equal(never.totalCount, 0);
  assert.equal(never.firstChapterIndex, null);
  assert.equal(never.lastChapterIndex, null);
  assert.equal(never.dormantChapters, 4); // 未删章总数
  assert.equal(r[0].name, "沈青"); // 按总次数降序
});

test("mentionIndex 空与非法入参", () => {
  assert.deepEqual(mentionIndex(null, null), []);
  assert.deepEqual(mentionIndex("x", {}), []);
  const r = mentionIndex([], NOTES);
  assert.ok(r.length > 0);
  assert.ok(r.every(x => x.totalCount === 0 && x.dormantChapters === 0));
});

/* ---------- 纯函数性 ---------- */

test("入参不被修改", () => {
  const chapters = [calmChapter("一"), tenseChapter("二")];
  const notes = JSON.parse(JSON.stringify(NOTES));
  const snapshot = JSON.stringify({ chapters, notes });
  chapterTension(chapters[1], { weights: { conflict: 2 } });
  rhythmCurve(chapters);
  chapterMentions(chapters[0].content + "沈青", notes);
  mentionIndex(chapters, notes);
  assert.equal(JSON.stringify({ chapters, notes }), snapshot);
});
