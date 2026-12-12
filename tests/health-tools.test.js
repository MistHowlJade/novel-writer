"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../health-tools.js");

const {
  nearDuplicateParagraphs,
  suspectedNameTypos,
  dormantCharacters,
  chapterPaceIssues,
  chapterHookStats,
  healthCheck
} = tools;

/* ---------- 测试数据小工具 ---------- */

function ch(title, content, extra) {
  return Object.assign({ id: title, title, content, status: "草稿" }, extra || {});
}
function novel(chapters, notes) {
  return { title: "测试书", chapters, notes: notes || [] };
}
// 确定性伪随机中文文本（避免重复字符段落被判近似重复），字数约等于 n。
// 字池足够大 + 混入高频字，近似真实正文的二元组分布；段落约 90 字。
function makeText(n, seed) {
  const common = "的了是在有和与对向跟把被给让就也都还又再很不没说走看笑问听想去来回上下里外中边间前后这那他她我你";
  let s = (seed || 1) >>> 0;
  const rand = () => { // mulberry32
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let out = "", count = 0, sinceBreak = 0;
  while (count < n) {
    const r = rand();
    out += r < 0.3
      ? common[Math.floor(rand() * common.length)]
      : String.fromCharCode(0x4e00 + Math.floor(rand() * 2500));
    count++; sinceBreak++;
    if (sinceBreak % 18 === 0) { out += "。"; count++; }
    if (sinceBreak >= 90) { out += "\n"; sinceBreak = 0; }
  }
  return out;
}

const PARA_A = "林晚秋站在雾桥的桥头，望着桥下缓缓流淌的河水，袖口里的铜镜微微发烫，她知道那个人今晚一定会回来赴约。";
const PARA_A2 = "林晚秋站在雾桥的桥头，望着桥下缓缓流淌的江水，袖口里的铜镜微微发烫，她知道那个人今晚一定会回来赴约。";
const PARA_B = "沈照在祠堂的偏殿里翻检族谱，烛火摇曳不定，纸页边缘的霉斑像一张张沉默的嘴，诉说着百年前的旧事。";

/* ---------- 1. 近似重复段落 ---------- */

test("nearDuplicateParagraphs 检出改了几个字的近似重复段落", () => {
  const n = novel([
    ch("第一章", "开篇。\n" + PARA_A + "\n" + PARA_B),
    ch("第二章", "过渡。\n" + PARA_A2)
  ]);
  const out = nearDuplicateParagraphs(n);
  assert.equal(out.length, 1);
  assert.equal(out[0].a.chapterIndex, 0);
  assert.equal(out[0].b.chapterIndex, 1);
  assert.ok(out[0].similarity >= 0.85 && out[0].similarity < 1, "similarity=" + out[0].similarity);
  assert.ok(out[0].a.excerpt.includes("雾桥"));
});

test("nearDuplicateParagraphs 完全相同段落 similarity=1，同章内也检出", () => {
  const n = novel([ch("第一章", PARA_A + "\n" + PARA_B + "\n" + PARA_A)]);
  const out = nearDuplicateParagraphs(n);
  assert.equal(out.length, 1);
  assert.equal(out[0].similarity, 1);
  assert.equal(out[0].a.chapterIndex, 0);
  assert.equal(out[0].b.chapterIndex, 0);
  assert.notEqual(out[0].a.paragraphIndex, out[0].b.paragraphIndex);
});

test("nearDuplicateParagraphs 不误报无关段落与短段落", () => {
  const n = novel([
    ch("第一章", PARA_A + "\n他点了点头。"),
    ch("第二章", PARA_B + "\n他点了点头。")
  ]);
  assert.deepEqual(nearDuplicateParagraphs(n), []);
  // minChars 放宽后短句重复才会被检出
  const relaxed = nearDuplicateParagraphs(n, { minChars: 5 });
  assert.ok(relaxed.some(d => d.similarity === 1));
  // threshold 拉到 1 时近似（非完全相同）不再报
  const strict = nearDuplicateParagraphs(
    novel([ch("一", PARA_A), ch("二", PARA_A2)]), { threshold: 1 });
  assert.deepEqual(strict, []);
});

test("nearDuplicateParagraphs 排除回收站章节", () => {
  const n = novel([
    ch("第一章", PARA_A),
    ch("删掉的章", PARA_A, { trashed: true })
  ]);
  assert.deepEqual(nearDuplicateParagraphs(n), []);
});

test("nearDuplicateParagraphs 大书性能保护：数百章仍能检出埋藏的重复", () => {
  const chapters = [];
  for (let i = 0; i < 300; i++) {
    chapters.push(ch("第" + (i + 1) + "章", makeText(1500, i * 7 + 3)));
  }
  chapters[10] = ch("第十一章", chapters[10].content + "\n" + PARA_A);
  chapters[290] = ch("第二百九十一章", chapters[290].content + "\n" + PARA_A2);
  const start = Date.now();
  const out = nearDuplicateParagraphs(novel(chapters));
  const elapsed = Date.now() - start;
  assert.ok(out.some(d => d.a.chapterIndex === 10 && d.b.chapterIndex === 290),
    "应检出埋藏的近似重复，实际 " + JSON.stringify(out.slice(0, 3)));
  assert.ok(elapsed < 5000, "耗时过长: " + elapsed + "ms");
});

/* ---------- 2. 疑似人名错字 ---------- */

function typoNovel() {
  return novel([
    ch("第一章", "林晚秋推开门，林晚秋看见沈照站在院中。林晚秋说道：“你来了。”"),
    ch("第二章", "夜里，林晚湫说道：“走吧。”沈照点了点头，林晚秋跟在后面。"),
    ch("第三章", "林晚秋望着远山，林晚秋想起昨夜的话。")
  ], [
    { type: "人物", title: "主角 · 林晚秋", content: "女主。" },
    { type: "人物", title: "沈照（男主）", content: "守桥人。" }
  ]);
}

test("suspectedNameTypos 检出相差一字的人名变体", () => {
  const out = suspectedNameTypos(typoNovel());
  assert.equal(out.length, 1);
  assert.equal(out[0].name, "林晚秋");
  assert.equal(out[0].variant, "林晚湫");
  assert.equal(out[0].chapterIndex, 1);
  assert.equal(out[0].count, 1);
  assert.ok(out[0].excerpt.includes("林晚湫"));
});

test("suspectedNameTypos 变体不少于正名时不报（可能是别名/另一人）", () => {
  const n = novel([
    ch("第一章", "林晚秋推开门。林晚湫说道：“走。”林晚湫又道：“快。”林晚湫转身离开。")
  ], [{ type: "人物", title: "林晚秋", content: "" }]);
  assert.deepEqual(suspectedNameTypos(n), []);
});

test("suspectedNameTypos 不误报切分假象与常见词", () => {
  const n = novel([
    ch("第一章",
      "王小明推开门，王小明看见林晚站在林间小路上。王小明和林晚一起走，王小明对林晚说道：“跟我来。”" +
      "他们穿过林间，来到江边。王小明望着江面，林晚站在他身旁。林晚走得很慢，王小明回头等她。")
  ], [
    { type: "人物", title: "王小明", content: "" },
    { type: "人物", title: "林晚", content: "" }
  ]);
  // 「和小明」「对小明」「林间」「林晚走」都不应被报为错字
  assert.deepEqual(suspectedNameTypos(n), []);
});

test("suspectedNameTypos 另一位人物的正名不算错字", () => {
  const n = novel([
    ch("第一章", "林晚秋推开门，林晚秋看见林晚晴。林晚秋说道：“姐姐。”林晚晴笑了，林晚秋也笑了。")
  ], [
    { type: "人物", title: "林晚秋", content: "" },
    { type: "人物", title: "林晚晴", content: "" }
  ]);
  assert.deepEqual(suspectedNameTypos(n), []);
});

test("suspectedNameTypos 回收站章节里的变体不报、正名不计数", () => {
  const n = typoNovel();
  n.chapters[1].trashed = true; // 变体所在章进回收站
  assert.deepEqual(suspectedNameTypos(n), []);
});

/* ---------- 3. 久未出场 / 从未登场 ---------- */

test("dormantCharacters 久未出场与从未登场，近期出场不报", () => {
  const chapters = [ch("第一章", "林晚秋走进房间，沈照跟在后面。")];
  for (let i = 1; i < 25; i++) chapters.push(ch("第" + (i + 1) + "章", "众人继续赶路，夜色渐深。"));
  chapters[24] = ch("第二十五章", "苏晴推门进来，众人抬头。");
  const n = novel(chapters, [
    { type: "人物", title: "林晚秋", content: "" },
    { type: "人物", title: "苏晴", content: "" },
    { type: "人物", title: "顾青", content: "只在设定里。" },
    { type: "世界观", title: "雾桥镇", content: "" }
  ]);
  const out = dormantCharacters(n);
  const byName = Object.fromEntries(out.map(d => [d.name, d]));
  assert.equal(byName["顾青"].status, "never");
  assert.equal(byName["顾青"].mentions, 0);
  assert.equal(byName["顾青"].lastChapterIndex, null);
  assert.equal(byName["林晚秋"].status, "dormant");
  assert.equal(byName["林晚秋"].lastChapterIndex, 0);
  assert.equal(byName["林晚秋"].chaptersSinceLast, 24);
  assert.ok(!byName["苏晴"], "近期出场不应报");
  assert.equal(out[0].status, "never", "从未登场排在前面");
});

test("dormantCharacters 阈值边界与回收站排除", () => {
  const notes = [{ type: "人物", title: "林晚秋", content: "" }];
  const mk = (total, trashedLast) => {
    const chapters = [ch("第一章", "林晚秋出场。")];
    for (let i = 1; i < total; i++) chapters.push(ch("章" + i, "赶路。"));
    if (trashedLast) chapters.push(ch("删章", "林晚秋又出场。", { trashed: true }));
    return novel(chapters, notes);
  };
  // gap 恰好等于阈值 -> 报；差一章 -> 不报
  assert.equal(dormantCharacters(mk(4), { dormantChapters: 3 }).length, 1);
  assert.equal(dormantCharacters(mk(3), { dormantChapters: 3 }).length, 0);
  // 回收站里的出场不算数
  const out = dormantCharacters(mk(4, true), { dormantChapters: 3 });
  assert.equal(out.length, 1);
  assert.equal(out[0].lastChapterIndex, 0);
});

/* ---------- 4. 章节节奏异常 ---------- */

test("chapterPaceIssues 中间空章、超长、过短", () => {
  const n = novel([
    ch("第一章", makeText(2000, 11)),
    ch("第二章", ""),
    ch("第三章", makeText(9000, 22)),
    ch("第四章", makeText(300, 33)),
    ch("第五章", "") // 末章为空不报
  ]);
  const out = chapterPaceIssues(n);
  const kinds = out.map(i => i.kind + "@" + i.chapterIndex);
  assert.ok(kinds.includes("empty-chapter@1"), kinds.join(","));
  assert.ok(kinds.includes("too-long@2"), kinds.join(","));
  assert.ok(kinds.includes("too-short@3"), kinds.join(","));
  assert.ok(!kinds.some(k => k.startsWith("empty-chapter@4")), "末章空章不应报");
});

test("chapterPaceIssues 相邻章腰斩与翻倍", () => {
  const drop = chapterPaceIssues(novel([
    ch("第一章", makeText(2400, 5)),
    ch("第二章", makeText(900, 6))
  ]));
  const dropIssue = drop.find(i => i.kind === "pace-drop");
  assert.ok(dropIssue);
  assert.equal(dropIssue.chapterIndex, 1);
  assert.ok(dropIssue.ratio <= 0.5);
  assert.ok(dropIssue.prevWordCount >= 2400);

  const surge = chapterPaceIssues(novel([
    ch("第一章", makeText(900, 7)),
    ch("第二章", makeText(2400, 8))
  ]));
  assert.ok(surge.some(i => i.kind === "pace-surge" && i.chapterIndex === 1));

  // 字数接近时不报节奏异常
  const calm = chapterPaceIssues(novel([
    ch("第一章", makeText(2000, 9)),
    ch("第二章", makeText(2100, 10))
  ]));
  assert.deepEqual(calm, []);
});

test("chapterPaceIssues 回收站排除且相邻关系按有效章节算", () => {
  const n = novel([
    ch("第一章", makeText(2400, 13)),
    ch("删章", "", { trashed: true }),
    ch("第二章", makeText(900, 14))
  ]);
  const out = chapterPaceIssues(n);
  assert.ok(!out.some(i => i.chapterIndex === 1), "回收站章节不应出现");
  assert.ok(out.some(i => i.kind === "pace-drop" && i.chapterIndex === 2),
    "应跨过回收站与上一有效章比较");
});

/* ---------- 5. 章末钩子 ---------- */

test("chapterHookStats 四类钩子分类与占比", () => {
  const n = novel([
    ch("第一章", "她推开门，屋里空无一人。\n那封信，到底是谁写的？"),
    ch("第二章", "两人对视良久。\n“我们走吧。”"),
    ch("第三章", "她刚要睡下。\n就在这时，门外突然传来脚步声。"),
    ch("第四章", "她吃完饭，洗了碗，早早睡下。"),
    ch("第五章", "他收拾好行囊，吹熄了灯。"),
    ch("第六章", ""), // 空章不计入
    ch("删章", "他到底去了哪里？", { trashed: true }) // 回收站不计入
  ]);
  const stats = chapterHookStats(n);
  assert.equal(stats.total, 5);
  assert.equal(stats.emptyChapters, 1);
  assert.deepEqual(stats.counts, { question: 1, dialogue: 1, suspense: 1, flat: 2 });
  assert.equal(stats.ratios.flat, 0.4);
  const ratioSum = Object.values(stats.ratios).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(ratioSum - 1) < 0.001);
  assert.deepEqual(stats.flatChapters.map(c => c.chapterIndex), [3, 4]);
  assert.ok(stats.flatChapters[0].excerpt.includes("睡下"));
});

test("chapterHookStats 对话里的问句优先算问句，省略号收束算悬念", () => {
  const n = novel([
    ch("第一章", "黑影逼近。\n“你到底是谁？”"),
    ch("第二章", "他伸出手，却只抓到一片衣角……")
  ]);
  const stats = chapterHookStats(n);
  assert.equal(stats.counts.question, 1);
  assert.equal(stats.counts.suspense, 1);
});

/* ---------- 6. 汇总 ---------- */

test("healthCheck 汇总各类问题与 summary", () => {
  const chapters = [
    ch("第一章", PARA_A + "\n林晚秋说道：“走。”林晚秋点头。林晚秋转身。"),
    ch("第二章", PARA_A2 + "\n林晚湫说道：“好。”"),
    ch("第三章", ""),
    ch("第四章", makeText(300, 41) + "\n她吃完饭，洗了碗，早早睡下。")
  ];
  const n = novel(chapters, [
    { type: "人物", title: "林晚秋", content: "" },
    { type: "人物", title: "顾青", content: "" }
  ]);
  const { issues, summary } = healthCheck(n);
  const kinds = new Set(issues.map(i => i.kind));
  assert.ok(kinds.has("near-duplicate"), [...kinds].join(","));
  assert.ok(kinds.has("name-typo"));
  assert.ok(kinds.has("never-appeared"));
  assert.ok(kinds.has("empty-chapter"));
  assert.ok(kinds.has("too-short"));
  for (const issue of issues) {
    assert.ok(["high", "medium", "low"].includes(issue.severity));
    assert.ok(typeof issue.message === "string" && issue.message.length > 0);
    assert.ok("chapterIndex" in issue && "excerpt" in issue);
  }
  // high 排在最前
  assert.equal(issues[0].severity, "high");
  assert.equal(summary.chapterCount, 4);
  assert.equal(summary.characterCount, 2);
  assert.equal(summary.issueCount, issues.length);
  assert.equal(summary.nearDuplicateCount, 1);
  assert.equal(summary.nameTypoCount, 1);
  assert.ok(summary.totalWords > 0);
  assert.ok(summary.score >= 0 && summary.score < 100);
  assert.ok(summary.hookStats.total >= 1);
});

test("healthCheck 平淡收束占比过高时汇总报一条", () => {
  const chapters = [];
  for (let i = 0; i < 6; i++) {
    chapters.push(ch("第" + (i + 1) + "章", makeText(1200, i * 3 + 51) + "\n她吃完饭，洗了碗，早早睡下。"));
  }
  const { issues, summary } = healthCheck(novel(chapters));
  assert.equal(summary.hookStats.ratios.flat, 1);
  assert.equal(issues.filter(i => i.kind === "flat-ending").length, 1);
});

test("空书 / 非法入参不崩溃，且不修改入参", () => {
  for (const bad of [null, undefined, {}, { chapters: "x", notes: 1 }]) {
    assert.deepEqual(nearDuplicateParagraphs(bad), []);
    assert.deepEqual(suspectedNameTypos(bad), []);
    assert.deepEqual(dormantCharacters(bad), []);
    assert.deepEqual(chapterPaceIssues(bad), []);
    assert.equal(chapterHookStats(bad).total, 0);
    const { issues, summary } = healthCheck(bad);
    assert.deepEqual(issues, []);
    assert.equal(summary.score, 100);
  }
  const n = typoNovel();
  const snapshot = JSON.stringify(n);
  healthCheck(n);
  assert.equal(JSON.stringify(n), snapshot, "不应修改 novel");
});
