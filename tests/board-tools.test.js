"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../board-tools.js");
const { chapterBoard, boardText, wordCloud, selectChaptersExport } = tools;

function sampleNovel() {
  return {
    title: "青云传",
    author: "某人",
    intro: "少年出山，剑指青云。",
    defaultChapterTarget: 1000,
    volumes: [
      { id: "v1", title: "第一卷 风起" },
      { id: "v2", title: "第二卷 云涌" },
      { id: "v3", title: "第三卷 空卷" },
    ],
    chapters: [
      { id: "a", title: "序章", content: "序章正文", status: "done", outline: "序纲" },
      { id: "b", title: "第1章 出发", content: "沈青走进青云宗。沈青抬头。", status: "done", volumeId: "v1", outline: "出发纲" },
      { id: "c", title: "第2章 遇敌", content: "打斗场面 ".repeat(10), status: "draft", volumeId: "v1", targetWords: 200 },
      { id: "d", title: "第3章 夜话", content: "", status: "draft", volumeId: "v2", outline: "夜话纲" },
      { id: "e", title: "废稿", content: "废稿正文", status: "done", volumeId: "v1", trashed: true },
      { id: "f", title: "第4章 决战", content: "决战将至", status: "draft", volumeId: "ghost" },
    ],
  };
}

function assertUnchanged(value, before) {
  assert.equal(JSON.stringify(value), before, "入参不应被修改");
}

/* ---------- 挂载方式 ---------- */

test("UMD：Node 导出与 globalThis.MojianBoardTools 一致", () => {
  assert.equal(globalThis.MojianBoardTools, tools);
  for (const name of ["chapterBoard", "boardText", "wordCloud", "selectChaptersExport"]) {
    assert.equal(typeof tools[name], "function", name);
  }
});

/* ---------- 1. chapterBoard ---------- */

test("chapterBoard：草稿/已完成两列、书序、原下标、回收站跳过", () => {
  const board = chapterBoard(sampleNovel());
  assert.deepEqual(board.columns.draft.map((c) => c.title),
    ["第2章 遇敌", "第3章 夜话", "第4章 决战"]);
  assert.deepEqual(board.columns.done.map((c) => c.title), ["序章", "第1章 出发"]);
  assert.equal(board.draft, board.columns.draft);
  assert.equal(board.done, board.columns.done);
  // chapterIndex 为原数组下标（废稿在下标 4 被跳过，决战仍是 5）
  assert.deepEqual(board.columns.draft.map((c) => c.chapterIndex), [2, 3, 5]);
  assert.deepEqual(board.columns.draft.map((c) => c.chapterId), ["c", "d", "f"]);
  assert.equal(board.trashedCount, 1);
  assert.equal(board.totalChapters, 5);
  // 字数去空白：「打斗场面 」x10 = 40
  assert.equal(board.columns.draft[0].words, 40);
  assert.equal(board.columns.draft[1].isEmpty, true);
  assert.equal(board.columns.draft[0].hasOutline, false);
  assert.equal(board.columns.draft[1].hasOutline, true);
});

test("chapterBoard：目标字数本章优先、全书兜底、goalPercent 与卷名", () => {
  const board = chapterBoard(sampleNovel());
  const [c, d, f] = board.columns.draft;
  assert.equal(c.targetWords, 200);
  assert.equal(c.goalPercent, 20);
  assert.equal(c.volumeTitle, "第一卷 风起");
  assert.equal(d.targetWords, 1000); // defaultChapterTarget 兜底
  assert.equal(d.goalPercent, 0);
  assert.equal(d.volumeTitle, "第二卷 云涌");
  assert.equal(f.volumeTitle, null); // 孤儿 volumeId 按未分卷
  assert.equal(f.volumeId, null);
  assert.equal(board.columns.done[0].volumeTitle, null);
});

test("chapterBoard：无目标时 targetWords/goalPercent 为 null，超目标封顶 100", () => {
  const board = chapterBoard({
    chapters: [
      { title: "无目标", content: "正文", status: "draft" },
      { title: "超目标", content: "一二三四五六", status: "draft", targetWords: 3 },
      { title: "坏目标", content: "正文", status: "draft", targetWords: -5 },
    ],
  });
  assert.equal(board.draft[0].targetWords, null);
  assert.equal(board.draft[0].goalPercent, null);
  assert.equal(board.draft[1].goalPercent, 100);
  assert.equal(board.draft[2].targetWords, null);
  // options.defaultChapterTarget 可覆盖兜底
  const board2 = chapterBoard(
    { chapters: [{ title: "章", content: "一二三四五", status: "draft" }] },
    { defaultChapterTarget: 10 }
  );
  assert.equal(board2.draft[0].targetWords, 10);
  assert.equal(board2.draft[0].goalPercent, 50);
});

test("chapterBoard：完成率与分卷进度（空卷保留、未分卷单列）", () => {
  const board = chapterBoard(sampleNovel());
  assert.equal(board.doneCount, 2);
  assert.equal(board.draftCount, 3);
  assert.equal(board.completionRate, 0.4);
  assert.equal(board.completionPercent, 40);
  assert.equal(board.totalWords, 61);
  assert.equal(board.volumeProgress, board.volumes);
  assert.deepEqual(board.volumes.map((v) => [v.title, v.chapterCount, v.doneCount, v.completionPercent]), [
    ["第一卷 风起", 2, 1, 50],
    ["第二卷 云涌", 1, 0, 0],
    ["第三卷 空卷", 0, 0, 0],
    ["未分卷", 2, 1, 50],
  ]);
  assert.equal(board.volumes[3].volumeId, null);
  assert.equal(board.summary.emptyCount, 1);
  assert.equal(board.summary.missingOutlineCount, 2);
  assert.match(board.summary.message, /共 5 章，已完成 2 章（40%）/);
});

test("chapterBoard：无卷时未分卷单列；全部分卷时不出现未分卷行", () => {
  const noVolumes = chapterBoard({ chapters: [{ title: "章", content: "文", status: "done" }] });
  assert.deepEqual(noVolumes.volumes.map((v) => [v.title, v.chapterCount, v.completionPercent]),
    [["未分卷", 1, 100]]);
  const allAssigned = chapterBoard({
    volumes: [{ id: "v1", title: "第一卷" }],
    chapters: [{ title: "章", content: "文", status: "draft", volumeId: "v1" }],
  });
  assert.deepEqual(allAssigned.volumes.map((v) => v.title), ["第一卷"]);
  // 卷 id 数字与字符串等值、卷名缺失补「第N卷」
  const numeric = chapterBoard({
    volumes: [{ id: 1 }],
    chapters: [{ title: "章", content: "文", status: "draft", volumeId: "1" }],
  });
  assert.equal(numeric.draft[0].volumeTitle, "第1卷");
});

test("chapterBoard：推荐三梯队各一（续写字数最多→空章→缺章纲）含理由", () => {
  const board = chapterBoard(sampleNovel());
  assert.equal(board.nextUp, board.recommendations);
  assert.deepEqual(board.recommendations.map((r) => [r.title, r.kind]), [
    ["第2章 遇敌", "continue"],
    ["第3章 夜话", "empty"],
    ["第4章 决战", "missing-outline"],
  ]);
  assert.match(board.recommendations[0].reason, /已开写 40 字，距目标 200 字还差 160 字/);
  assert.match(board.recommendations[0].reason, /尚缺章纲/);
  assert.match(board.recommendations[1].reason, /已有章纲，可直接按纲开写/);
  assert.match(board.recommendations[2].reason, /先补章纲/);
});

test("chapterBoard：推荐补齐与上限（只有续写候选时按字数降序补满）", () => {
  const novel = {
    chapters: [100, 300, 200, 50].map((n, i) => ({
      title: "章" + i, content: "字".repeat(n), status: "draft", outline: "纲",
    })),
  };
  const board = chapterBoard(novel);
  assert.deepEqual(board.recommendations.map((r) => r.words), [300, 200, 100]);
  assert.ok(board.recommendations.every((r) => r.kind === "continue"));
  assert.equal(chapterBoard(novel, { recommendLimit: 1 }).recommendations.length, 1);
  assert.equal(chapterBoard(novel, { recommendLimit: 0 }).recommendations.length, 0);
  assert.equal(chapterBoard(novel, { recommendLimit: 99 }).recommendations.length, 3);
  assert.equal(chapterBoard(novel, { recommendLimit: "x" }).recommendations.length, 3);
});

test("chapterBoard：空章推荐有章纲者优先；全部完成/无章时无推荐", () => {
  const board = chapterBoard({
    chapters: [
      { title: "空章无纲", content: "", status: "draft" },
      { title: "空章有纲", content: "  ", status: "draft", outline: "纲" },
      { title: "已完成空章", content: "", status: "done" },
    ],
  });
  assert.equal(board.recommendations[0].title, "空章有纲");
  assert.equal(board.recommendations[0].kind, "empty");
  // 已完成章永不推荐
  assert.ok(!board.recommendations.some((r) => r.title === "已完成空章"));

  const allDone = chapterBoard({ chapters: [{ title: "章", content: "文", status: "done" }] });
  assert.deepEqual(allDone.recommendations, []);
  assert.match(allDone.summary.message, /全部 1 章已完成/);
  const empty = chapterBoard({ chapters: [] });
  assert.equal(empty.completionRate, 0);
  assert.deepEqual(empty.recommendations, []);
  assert.match(empty.summary.message, /暂无章节/);
});

test("chapterBoard：未知 status 按草稿、缺标题补未命名、容忍章节数组入参", () => {
  const board = chapterBoard([
    { content: "正文", status: "连载中" },
    null,
    "不是对象",
    { title: "  ", content: { bad: true }, status: "done" },
  ]);
  assert.equal(board.totalChapters, 2);
  assert.equal(board.draft[0].title, "未命名章节");
  assert.equal(board.draft[0].chapterId, null);
  assert.equal(board.done[0].words, 0);
});

/* ---------- 2. boardText ---------- */

test("boardText：进度清单文本（完成率/分卷/推荐/勾选清单）", () => {
  const text = boardText(chapterBoard(sampleNovel()));
  const lines = text.split("\n");
  assert.equal(lines[0], "《青云传》章节进度清单");
  assert.equal(lines[1], "完成率：40%（已完成 2 / 共 5 章，草稿 3 章，共 61 字）");
  assert.ok(text.includes("- 第一卷 风起：1/2 章完成（50%）· 53 字"));
  assert.ok(text.includes("- 未分卷：1/2 章完成（50%）· 8 字"));
  assert.ok(text.includes("接下来先写："));
  assert.ok(text.includes("1. 「第2章 遇敌」（40 字）— 已开写 40 字"));
  assert.ok(text.includes("草稿（3）："));
  assert.ok(text.includes("- [ ] 第2章 遇敌 · 40 字 · 第一卷 风起 · 目标 200 字（20%）"));
  assert.ok(text.includes("- [ ] 第3章 夜话 · 0 字 · 第二卷 云涌 · 目标 1,000 字（0%）"));
  assert.ok(text.includes("已完成（2）："));
  assert.ok(text.includes("- [x] 序章 · 4 字 · 目标 1,000 字（0.4%）"));
  assert.ok(!text.endsWith("\n"));
});

test("boardText：标题覆盖、直接传 novel、空与非法入参", () => {
  const novel = sampleNovel();
  assert.ok(boardText(chapterBoard(novel), "别名书").startsWith("《别名书》"));
  assert.ok(boardText(chapterBoard(novel), { title: "对象书名" }).startsWith("《对象书名》"));
  assert.ok(boardText(novel).startsWith("《青云传》章节进度清单"));
  const emptyText = boardText(null);
  assert.ok(emptyText.startsWith("《未命名作品》章节进度清单"));
  assert.ok(emptyText.includes("完成率：0%（已完成 0 / 共 0 章"));
  assert.ok(emptyText.includes("草稿（0）：\n（暂无）"));
  assert.ok(emptyText.includes("已完成（0）：\n（暂无）"));
  assert.equal(typeof boardText(42, null), "string");
});

/* ---------- 3. wordCloud ---------- */

function cloudChapters() {
  return [
    { title: "一", content: "剑气纵横，剑气纵横。沈青拔剑，剑气纵横！他说道不知道了，他说道不知道了，他说道不知道了。" },
    { title: "二", content: "剑气纵横，阿青走进青云宗。剑气纵横。青云宗山门大开。" },
    { title: "三", content: "夜色沉沉，夜色沉沉，夜色沉沉。沈青望着夜色。" },
    { title: "废", content: "剑气纵横".repeat(20), trashed: true },
  ];
}
function cloudNotes() {
  return [
    { id: "n1", type: "人物", title: "沈青/阿青", content: "别名：青哥" },
    { id: "n2", type: "世界观", title: "青云宗", content: "山门所在" },
    { id: "n3", type: "灵感", title: "剑气纵横", content: "灵感卡不算设定词条" },
    { id: "n4", type: "人物", title: "路人甲", content: "从未登场" },
  ];
}

test("wordCloud：高频词组频次/分布/权重/排序，回收站不计", () => {
  const cloud = wordCloud(cloudChapters(), cloudNotes(), { minCount: 3, limit: 20 });
  const top = cloud[0];
  assert.equal(top.word, "剑气纵横");
  assert.equal(top.count, 5); // 回收站章的 20 次不计
  assert.equal(top.chapterCount, 2);
  assert.equal(top.isSettingTerm, false);
  assert.equal(top.type, null);
  assert.equal(top.weight, 1);
  assert.deepEqual(top.distribution, [
    { chapterIndex: 0, chapterTitle: "一", count: 3 },
    { chapterIndex: 1, chapterTitle: "二", count: 2 },
  ]);
  // 按 count 降序，weight 归一 0~1
  for (let i = 1; i < cloud.length; i++) {
    assert.ok(cloud[i - 1].count >= cloud[i].count);
    assert.ok(cloud[i].weight > 0 && cloud[i].weight <= 1);
  }
  const night = cloud.find((w) => w.word === "夜色");
  assert.equal(night.count, 4);
  assert.equal(night.weight, 0.8);
});

test("wordCloud：功能词过滤与包含去重", () => {
  const cloud = wordCloud(cloudChapters(), [], { minCount: 3, limit: 50 });
  const words = cloud.map((w) => w.word);
  // 功能词组合不进榜
  for (const noise of ["他说道", "不知道", "知道", "说道", "他说", "道了", "不知道了"]) {
    assert.ok(!words.includes(noise), noise);
  }
  // 被「剑气纵横」包含且同频的碎片被去重
  for (const frag of ["剑气", "气纵", "纵横", "剑气纵", "气纵横"]) {
    assert.ok(!words.includes(frag), frag);
  }
  assert.ok(words.includes("剑气纵横"));
});

test("wordCloud：设定词条主名+别名归一、低频保留、未登场不入云", () => {
  const cloud = wordCloud(cloudChapters(), cloudNotes(), { minCount: 3, limit: 20 });
  const shen = cloud.find((w) => w.word === "沈青");
  assert.equal(shen.isSettingTerm, true);
  assert.equal(shen.type, "人物");
  assert.deepEqual(shen.aliases, ["阿青", "青哥"]);
  assert.equal(shen.count, 3); // 沈青x2 + 别名阿青x1 归一
  assert.equal(shen.chapterCount, 3);
  assert.deepEqual(shen.distribution.map((d) => [d.chapterIndex, d.count]),
    [[0, 1], [1, 1], [2, 1]]);
  // 别名不单列
  assert.ok(!cloud.some((w) => w.word === "阿青"));
  // 青云宗 count=2 < minCount=3，设定词条低频仍保留并突出标记
  const sect = cloud.find((w) => w.word === "青云宗");
  assert.equal(sect.count, 2);
  assert.equal(sect.isSettingTerm, true);
  assert.equal(sect.type, "世界观");
  // 被设定词条包含的碎片「青云」不单列
  assert.ok(!cloud.some((w) => w.word === "青云"));
  // 灵感卡不算设定词条；从未登场的设定词条不进词云
  assert.equal(cloud.find((w) => w.word === "剑气纵横").isSettingTerm, false);
  assert.ok(!cloud.some((w) => w.word === "路人甲"));
});

test("wordCloud：keepSettingTerms=false 同等竞争；true 时名额内优先", () => {
  const chapters = cloudChapters(), notes = cloudNotes();
  const noKeep = wordCloud(chapters, notes, { minCount: 3, limit: 20, keepSettingTerms: false });
  assert.ok(!noKeep.some((w) => w.word === "青云宗")); // 2 < minCount 被滤
  assert.ok(noKeep.some((w) => w.word === "沈青")); // 3 达到门槛仍在
  // limit=2：优先设定词条占位；不优先时取最高频词组
  const keepTop2 = wordCloud(chapters, notes, { minCount: 3, limit: 2 });
  assert.deepEqual(keepTop2.map((w) => w.word), ["沈青", "青云宗"]);
  const noKeepTop2 = wordCloud(chapters, notes,
    { minCount: 3, limit: 2, keepSettingTerms: false });
  assert.deepEqual(noKeepTop2.map((w) => w.word), ["剑气纵横", "夜色"]);
});

test("wordCloud：分布用原下标（回收站章在中间）、novel 对象入参、参数容忍", () => {
  const chapters = [
    { title: "甲", content: "长剑出鞘，长剑出鞘，长剑出鞘。" },
    { title: "废", content: "长剑出鞘".repeat(9), trashed: true },
    { content: "长剑出鞘。" },
  ];
  const cloud = wordCloud(chapters, null, { minCount: 3 });
  const sword = cloud.find((w) => w.word === "长剑出鞘");
  assert.equal(sword.count, 4);
  assert.deepEqual(sword.distribution.map((d) => d.chapterIndex), [0, 2]);
  assert.equal(sword.distribution[1].chapterTitle, "未命名章节");

  const novel = { chapters: cloudChapters(), notes: cloudNotes() };
  assert.ok(wordCloud(novel).some((w) => w.word === "沈青"));
  assert.deepEqual(wordCloud(cloudChapters(), cloudNotes(), { limit: 0 }), []);
  assert.deepEqual(wordCloud(null, null), []);
  assert.deepEqual(wordCloud([], []), []);
  assert.deepEqual(wordCloud("x", 42, "y"), []);
  // minCount 非法按默认 3；调高 minCount 后低频词组消失、设定词条仍保留
  const strict = wordCloud(cloudChapters(), cloudNotes(), { minCount: 99 });
  assert.deepEqual(strict.map((w) => w.word).sort(), ["沈青", "青云宗"]);
});

/* ---------- 4. selectChaptersExport ---------- */

test("selectChaptersExport：区间导出（颠倒交换、文件头、空章提示）", () => {
  const out = selectChaptersExport(sampleNovel(),
    { fromIndex: 3, toIndex: 1, date: "2026-12-12" });
  assert.equal(out.chapterCount, 3);
  assert.deepEqual(out.range, { fromIndex: 1, toIndex: 3 });
  assert.equal(out.totalChapters, 5);
  assert.equal(out.fileName, "青云传-第2-4章.txt");
  assert.equal(out.wordCount, 53);
  assert.deepEqual(out.emptyChapters, ["第3章 夜话"]);
  assert.ok(out.text.startsWith("青云传\n\n作者：某人\n\n节选范围：第2-4章（共导出 3 章 / 全书共 5 章）\n\n导出日期：2026-12-12\n"));
  assert.ok(out.text.includes("第1章 出发\n\n沈青走进青云宗。沈青抬头。"));
  assert.ok(out.text.endsWith("第3章 夜话\n")); // 空章只留标题
  assert.ok(!out.text.includes("序章")); // 区间外不导出
  assert.ok(!out.text.includes("废稿")); // 回收站不导出
  assert.ok(!out.text.includes("少年出山")); // 默认不带简介
});

test("selectChaptersExport：区间钳制与缺省端点", () => {
  const novel = sampleNovel();
  const clamped = selectChaptersExport(novel, { fromIndex: -10, toIndex: 999, date: "2026-12-12" });
  assert.deepEqual(clamped.range, { fromIndex: 0, toIndex: 4 });
  assert.ok(clamped.text.includes("节选范围：第1-5章"));
  const beyond = selectChaptersExport(novel, { fromIndex: 100, toIndex: 200, date: "2026-12-12" });
  assert.deepEqual(beyond.range, { fromIndex: 4, toIndex: 4 }); // 钳制到末章
  assert.ok(beyond.text.includes("节选范围：第5章"));
  assert.equal(beyond.fileName, "青云传-第5章.txt");
  const fromOnly = selectChaptersExport(novel, { fromIndex: 3, date: "2026-12-12" });
  assert.deepEqual(fromOnly.range, { fromIndex: 3, toIndex: 4 });
  const all = selectChaptersExport(novel, { date: "2026-12-12" });
  assert.equal(all.chapterCount, 5);
  assert.deepEqual(all.range, { fromIndex: 0, toIndex: 4 });
});

test("selectChaptersExport：预设 first3 / last10 / done-only", () => {
  const many = {
    title: "长篇",
    chapters: Array.from({ length: 12 }, (_, i) => ({
      title: "第" + (i + 1) + "章",
      content: "正文" + i,
      status: i % 3 === 0 ? "done" : "draft",
    })),
  };
  const first3 = selectChaptersExport(many, { preset: "first3", date: "2026-12-12" });
  assert.equal(first3.chapterCount, 3);
  assert.deepEqual(first3.range, { fromIndex: 0, toIndex: 2 });
  assert.ok(first3.text.includes("节选范围：第1-3章（共导出 3 章 / 全书共 12 章）"));
  assert.equal(first3.fileName, "长篇-第1-3章.txt");

  const last10 = selectChaptersExport(many, { preset: "last10", date: "2026-12-12" });
  assert.equal(last10.chapterCount, 10);
  assert.deepEqual(last10.range, { fromIndex: 2, toIndex: 11 });
  assert.ok(last10.text.includes("第12章"));
  assert.ok(!last10.text.includes("第1章\n"));

  const doneOnly = selectChaptersExport(many, { preset: "done-only", date: "2026-12-12" });
  assert.equal(doneOnly.chapterCount, 4);
  assert.equal(doneOnly.range, null);
  assert.ok(doneOnly.text.includes("节选范围：已完成章节（共导出 4 章 / 全书共 12 章）"));
  assert.equal(doneOnly.fileName, "长篇-已完成章节.txt");
  assert.ok(doneOnly.text.includes("第10章"));
  assert.ok(!doneOnly.text.includes("第2章\n"));

  // 合法 preset 优先于区间；非法 preset 回退区间；章数不足时预设取全部
  const presetWins = selectChaptersExport(many,
    { preset: "first3", fromIndex: 5, toIndex: 6, date: "2026-12-12" });
  assert.equal(presetWins.chapterCount, 3);
  const badPreset = selectChaptersExport(many,
    { preset: "first99", fromIndex: 5, toIndex: 6, date: "2026-12-12" });
  assert.equal(badPreset.chapterCount, 2);
  assert.equal(badPreset.preset, null);
  const short = selectChaptersExport(sampleNovel(), { preset: "last10", date: "2026-12-12" });
  assert.equal(short.chapterCount, 5);
});

test("selectChaptersExport：md 格式、带简介、卷名行随卷变化出现", () => {
  const out = selectChaptersExport(sampleNovel(), {
    fromIndex: 0, toIndex: 4, format: "md", includeIntro: true, date: "2026-12-12",
  });
  assert.equal(out.format, "md");
  assert.equal(out.fileName, "青云传-第1-5章.md");
  assert.ok(out.text.startsWith("# 青云传\n"));
  assert.ok(out.text.includes("少年出山，剑指青云。"));
  // 序章未分卷无卷名行；进入第一卷出卷名行；第二卷变化再出；末章转未分卷带行
  const headings = out.text.split("\n").filter((l) => l.startsWith("## "));
  assert.deepEqual(headings, ["## 第一卷 风起", "## 第二卷 云涌", "## 未分卷"]);
  assert.ok(out.text.includes("### 第2章 遇敌"));
  // 同卷连续章不重复卷名行
  assert.equal(out.text.split("## 第一卷 风起").length - 1, 1);
  // 节选从卷中间开始：首章所在卷名行也要带
  const mid = selectChaptersExport(sampleNovel(),
    { fromIndex: 2, toIndex: 2, format: "markdown", date: "2026-12-12" });
  assert.ok(mid.text.includes("## 第一卷 风起\n\n### 第2章 遇敌"));
  // 非法 format 按 txt；includeIntro 但简介为空不带空块
  const bad = selectChaptersExport({ title: "书", intro: "  ", chapters: [{ title: "章", content: "文" }] },
    { format: "docx", includeIntro: true, date: "2026-12-12" });
  assert.equal(bad.format, "txt");
  assert.ok(!bad.text.includes("\n\n\n"));
});

test("selectChaptersExport：卷归属来回变化时卷名行重复出现（done-only）", () => {
  const novel = {
    title: "书",
    volumes: [{ id: "v1", title: "第一卷" }, { id: "v2", title: "第二卷" }],
    chapters: [
      { title: "甲", content: "文", status: "done", volumeId: "v1" },
      { title: "乙", content: "文", status: "draft", volumeId: "v2" },
      { title: "丙", content: "文", status: "done", volumeId: "v2" },
      { title: "丁", content: "文", status: "done", volumeId: "v1" },
    ],
  };
  const out = selectChaptersExport(novel, { preset: "done-only", date: "2026-12-12" });
  const volumeLines = out.text.split("\n\n")
    .filter((b) => ["第一卷", "第二卷", "未分卷"].includes(b));
  assert.deepEqual(volumeLines, ["第一卷", "第二卷", "第一卷"]);
});

test("selectChaptersExport：导出日期注入（字符串/Date/时间戳/缺省）", () => {
  const novel = sampleNovel();
  assert.equal(selectChaptersExport(novel, { date: "2026年12月12日" }).exportDate, "2026年12月12日");
  const byDate = selectChaptersExport(novel, { date: new Date(2026, 11, 12) });
  assert.equal(byDate.exportDate, "2026-12-12");
  assert.ok(byDate.text.includes("导出日期：2026-12-12"));
  const byTs = selectChaptersExport(novel, { now: new Date(2026, 0, 5).getTime() });
  assert.equal(byTs.exportDate, "2026-01-05");
  assert.match(selectChaptersExport(novel).exportDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(selectChaptersExport(novel, { date: new Date("invalid") }).exportDate,
    /^\d{4}-\d{2}-\d{2}$/);
});

test("selectChaptersExport：空书/全回收站/done-only 无完成章", () => {
  const empty = selectChaptersExport({ title: "空书", chapters: [] }, { date: "2026-12-12" });
  assert.equal(empty.chapterCount, 0);
  assert.equal(empty.wordCount, 0);
  assert.equal(empty.range, null);
  assert.deepEqual(empty.emptyChapters, []);
  assert.ok(empty.text.includes("节选范围：无可导出章节（共导出 0 章 / 全书共 0 章）"));
  assert.ok(empty.text.includes("（暂无可导出章节）"));
  assert.equal(empty.fileName, "空书-节选.txt");

  const trashed = selectChaptersExport(
    { chapters: [{ title: "废", content: "文", status: "done", trashed: true }] },
    { preset: "done-only", date: "2026-12-12" });
  assert.equal(trashed.chapterCount, 0);
  assert.equal(trashed.totalChapters, 0);
  assert.ok(trashed.text.startsWith("未命名作品\n"));
});

/* ---------- 通用：非法入参 / 入参不变 ---------- */

test("非法入参一律容忍不抛错", () => {
  for (const bad of [null, undefined, 42, "x", true]) {
    const board = chapterBoard(bad, bad);
    assert.equal(board.totalChapters, 0);
    assert.equal(typeof boardText(bad, bad), "string");
    assert.deepEqual(wordCloud(bad, bad, bad), []);
    const out = selectChaptersExport(bad, bad);
    assert.equal(out.chapterCount, 0);
    assert.equal(typeof out.text, "string");
  }
  const weird = chapterBoard({ chapters: "x", volumes: "y" }, { recommendLimit: NaN });
  assert.equal(weird.totalChapters, 0);
  assert.deepEqual(wordCloud([{ title: "章", content: null }], [{ type: "人物" }]), []);
});

test("纯函数：入参不变，返回值与入参脱钩", () => {
  const novel = sampleNovel();
  const notes = cloudNotes();
  const options = { fromIndex: 0, toIndex: 2, format: "md", includeIntro: true, date: "2026-12-12" };
  const novelBefore = JSON.stringify(novel);
  const notesBefore = JSON.stringify(notes);
  const optionsBefore = JSON.stringify(options);

  const board = chapterBoard(novel, options);
  boardText(board, novel.title);
  wordCloud(novel.chapters, notes, { minCount: 2, limit: 10 });
  selectChaptersExport(novel, options);

  assertUnchanged(novel, novelBefore);
  assertUnchanged(notes, notesBefore);
  assertUnchanged(options, optionsBefore);

  // 改返回值不影响入参
  board.draft[0].title = "改掉";
  board.volumes[0].title = "改掉";
  board.recommendations[0].reason = "改掉";
  assertUnchanged(novel, novelBefore);
});
