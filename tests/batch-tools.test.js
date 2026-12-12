"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../batch-tools.js");
const {
  batchSetStatus, batchTrash, batchRestore, batchExportText,
  batchMove, selectRange, chapterOutlineStats, mergeSelectedChapters,
} = tools;

function sampleChapters() {
  return [
    { id: "a", title: "第1章 风起", content: "正文一。\n\n第二段。", status: "draft",
      outline: "纲一", summary: "摘一",
      snapshots: [{ id: "s0", time: 1, title: "第1章 风起", content: "旧稿" }] },
    { id: "b", title: "第2章 云涌", content: "正文二。", status: "done",
      outline: "", summary: "摘二", snapshots: [] },
    { id: "c", title: "第3章 决战", content: "  正文三。  ", status: "draft", snapshots: [] },
    { id: "d", title: "废稿", content: "废稿正文", status: "draft",
      trashed: true, trashedAt: 111, snapshots: [] },
    { id: "e", title: "第4章 尾声", content: "", status: "draft", snapshots: [] },
  ];
}

function assertUnchanged(chapters, before) {
  assert.equal(JSON.stringify(chapters), before, "入参不应被修改");
}

/* ---------- 挂载方式 ---------- */

test("UMD：Node 导出与 globalThis.MojianBatchTools 一致", () => {
  assert.equal(globalThis.MojianBatchTools, tools);
  for (const name of ["batchSetStatus", "batchTrash", "batchRestore", "batchExportText",
                      "batchMove", "selectRange", "chapterOutlineStats", "mergeSelectedChapters"]) {
    assert.equal(typeof tools[name], "function", name);
  }
});

/* ---------- 1. batchSetStatus ---------- */

test("batchSetStatus：批量标完成，报告区分 changed/unchanged/skipped/missing，入参不变", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  const { chapters: next, report } = batchSetStatus(chapters, ["b", "a", "d", "missing", "a"], "done");

  assertUnchanged(chapters, before);
  assert.notEqual(next, chapters);
  assert.deepEqual(next.map(c => c.status), ["done", "done", "draft", "draft", "draft"]);
  assert.equal(report.ok, true);
  assert.equal(report.status, "done");
  assert.deepEqual(report.changedIds, ["a"]);
  assert.deepEqual(report.unchangedIds, ["b"], "本来已完成");
  assert.deepEqual(report.skippedIds, ["d"], "回收站章不标状态");
  assert.deepEqual(report.missingIds, ["missing"]);
  assert.equal(report.changedCount, 1);
  assert.ok(report.message.includes("1 章"));

  // 返回值与入参深脱钩：改返回值快照不影响入参
  next[0].snapshots.push({ id: "x", time: 2, title: "t", content: "c" });
  next[0].content = "改过";
  assertUnchanged(chapters, before);
});

test("batchSetStatus：中文别名标草稿；非法状态不改动；数字 id 可用字符串匹配", () => {
  const chapters = sampleChapters();
  const { chapters: next, report } = batchSetStatus(chapters, ["b", "c"], "草稿");
  assert.deepEqual(next.map(c => c.status), ["draft", "draft", "draft", "draft", "draft"]);
  assert.deepEqual(report.changedIds, ["b"]);
  assert.deepEqual(report.unchangedIds, ["c"]);

  const bad = batchSetStatus(chapters, ["a"], "publishing");
  assert.equal(bad.report.ok, false);
  assert.equal(bad.report.status, null);
  assert.deepEqual(bad.chapters.map(c => c.status), chapters.map(c => c.status));

  const numeric = batchSetStatus(
    [{ id: 1, title: "一", status: "draft" }, { id: 2, title: "二", status: "draft" }],
    ["2"], "done");
  assert.deepEqual(numeric.report.changedIds, [2], "报告回填章节自身 id 原值");
  assert.equal(numeric.chapters[1].status, "done");

  // ids 可传 Set / 单个 id
  assert.deepEqual(batchSetStatus(chapters, new Set(["a"]), "done").report.changedIds, ["a"]);
  assert.deepEqual(batchSetStatus(chapters, "a", "done").report.changedIds, ["a"]);
  assert.deepEqual(batchSetStatus(null, ["a"], "done").chapters, []);
});

/* ---------- 2. batchTrash / batchRestore ---------- */

test("batchTrash：部分移入回收站写 trashedAt，已删章跳过，入参不变", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  const { chapters: next, report } = batchTrash(chapters, ["c", "a", "d"], 555000);

  assertUnchanged(chapters, before);
  assert.equal(next[0].trashed, true);
  assert.equal(next[0].trashedAt, 555000);
  assert.equal(next[2].trashed, true);
  assert.equal(next[2].trashedAt, 555000);
  assert.equal(next[1].trashed, undefined);
  assert.equal(next[3].trashedAt, 111, "已在回收站的章不刷新 trashedAt");
  assert.deepEqual(report.changedIds, ["a", "c"], "按书序报告");
  assert.deepEqual(report.skippedIds, ["d"]);
  assert.equal(report.protectedId, null);
});

test("batchTrash：全选时保留书序第一章未删并在报告标注", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  // ids 逆序传入，保护的仍是书序第一章 a
  const { chapters: next, report } = batchTrash(chapters, ["e", "c", "b", "a", "d"], 555000);

  assertUnchanged(chapters, before);
  assert.deepEqual(next.filter(c => !c.trashed).map(c => c.id), ["a"], "至少保留一章未删");
  assert.equal(next[0].trashed, undefined);
  assert.deepEqual(report.changedIds, ["b", "c", "e"]);
  assert.deepEqual(report.skippedIds, ["d"]);
  assert.equal(report.protectedId, "a");
  assert.deepEqual(report.protectedIds, ["a"]);
  assert.equal(report.protectedTitle, "第1章 风起");
  assert.ok(report.message.includes("至少保留一章"));
  assert.ok(report.message.includes("第1章 风起"));
});

test("batchTrash：只剩一章未删时删它会被保护；本来无未删章则无保护对象", () => {
  const one = [
    { id: "a", title: "唯一章", content: "正文", status: "draft" },
    { id: "d", title: "废稿", content: "", status: "draft", trashed: true, trashedAt: 1 },
  ];
  const kept = batchTrash(one, ["a"], 999);
  assert.equal(kept.chapters[0].trashed, undefined);
  assert.deepEqual(kept.report.changedIds, []);
  assert.equal(kept.report.protectedId, "a");

  const noneLive = batchTrash(one.slice(1), ["d"], 999);
  assert.deepEqual(noneLive.report.changedIds, []);
  assert.deepEqual(noneLive.report.skippedIds, ["d"]);
  assert.equal(noneLive.report.protectedId, null);
});

test("batchRestore：移出回收站删除 trashed/trashedAt，未删章记 unchanged", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  const { chapters: next, report } = batchRestore(chapters, ["d", "a", "missing"]);

  assertUnchanged(chapters, before);
  assert.equal("trashed" in next[3], false);
  assert.equal("trashedAt" in next[3], false);
  assert.deepEqual(report.changedIds, ["d"]);
  assert.deepEqual(report.unchangedIds, ["a"]);
  assert.deepEqual(report.missingIds, ["missing"]);
});

/* ---------- 3. batchExportText ---------- */

test("batchExportText：按书序导出 TXT 与 Markdown，回收站章跳过", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  const result = batchExportText(chapters, ["c", "a", "d", "missing"], "江湖夜雨");

  assertUnchanged(chapters, before);
  assert.equal(result.txt,
    "江湖夜雨\n\n第1章 风起\n\n正文一。\n\n第二段。\n\n\n第3章 决战\n\n正文三。\n");
  assert.equal(result.markdown,
    "# 江湖夜雨\n\n## 第1章 风起\n\n正文一。\n\n第二段。\n\n## 第3章 决战\n\n正文三。\n");
  assert.equal(result.text, result.txt, "默认 format 为 txt");
  assert.equal(result.format, "txt");
  assert.equal(result.fileName, "江湖夜雨.txt");
  assert.equal(result.markdownFileName, "江湖夜雨.md");
  assert.deepEqual(result.report.exportedIds, ["a", "c"]);
  assert.deepEqual(result.report.skippedIds, ["d"]);
  assert.deepEqual(result.report.missingIds, ["missing"]);
  assert.equal(result.report.chapterCount, 2);
  assert.equal(result.report.wordCount, 12);
});

test("batchExportText：format=markdown、includeTrashed、空选与文件名清洗", () => {
  const chapters = sampleChapters();

  const md = batchExportText(chapters, ["e"], "江湖/夜雨:外传", { format: "md" });
  assert.equal(md.format, "markdown");
  assert.equal(md.text, md.markdown);
  assert.equal(md.markdown, "# 江湖/夜雨:外传\n\n## 第4章 尾声\n", "空正文章只留标题行");
  assert.equal(md.fileName, "江湖 夜雨 外传.md");

  const withTrashed = batchExportText(chapters, ["d"], "书", { includeTrashed: true });
  assert.deepEqual(withTrashed.report.exportedIds, ["d"]);
  assert.ok(withTrashed.txt.includes("废稿正文"));

  const empty = batchExportText(chapters, ["d"], "书");
  assert.equal(empty.report.ok, false);
  assert.equal(empty.text, "");
  assert.equal(empty.txt, "");
  assert.equal(empty.markdown, "");
  assert.equal(empty.report.chapterCount, 0);

  const untitled = batchExportText([{ id: "x", title: "", content: "正文" }], ["x"], "");
  assert.equal(untitled.txt, "未命名作品\n\n未命名章节\n\n正文\n");
});

/* ---------- 4. batchMove ---------- */

function moveChapters() {
  return ["a", "b", "c", "d", "e"].map(id => ({
    id, title: "章" + id, content: id, status: "draft",
  }));
}
const idsOf = chapters => chapters.map(c => c.id);

test("batchMove：连续多选整块上移/下移，保持相对顺序，入参不变", () => {
  const chapters = moveChapters();
  const before = JSON.stringify(chapters);

  const up = batchMove(chapters, ["c", "b"], "up");
  assertUnchanged(chapters, before);
  assert.deepEqual(idsOf(up.chapters), ["b", "c", "a", "d", "e"]);
  assert.deepEqual(up.report.movedIds, ["b", "c"]);
  assert.equal(up.report.moved, true);
  assert.equal(up.report.direction, "up");

  const down = batchMove(chapters, ["b", "c"], "down");
  assert.deepEqual(idsOf(down.chapters), ["a", "d", "b", "c", "e"]);
  assert.deepEqual(down.report.movedIds, ["b", "c"]);

  // 方向别名
  assert.deepEqual(idsOf(batchMove(chapters, ["b"], -1).chapters), ["b", "a", "c", "d", "e"]);
  assert.deepEqual(idsOf(batchMove(chapters, ["b"], "下移").chapters), ["a", "c", "b", "d", "e"]);
});

test("batchMove：不连续多选各自挪一步；到边界的章不动、其余照常挪", () => {
  const chapters = moveChapters();

  const up = batchMove(chapters, ["a", "c"], "up");
  assert.deepEqual(idsOf(up.chapters), ["a", "c", "b", "d", "e"],
    "a 已在首位不动，c 与 b 交换");
  assert.deepEqual(up.report.movedIds, ["c"]);
  assert.deepEqual(up.report.unchangedIds, ["a"]);

  const down = batchMove(chapters, ["a", "c"], "down");
  assert.deepEqual(idsOf(down.chapters), ["b", "a", "d", "c", "e"]);
  assert.deepEqual(down.report.movedIds, ["a", "c"]);

  const blocked = batchMove(chapters, ["a"], "up");
  assert.deepEqual(idsOf(blocked.chapters), ["a", "b", "c", "d", "e"]);
  assert.equal(blocked.report.moved, false);
  assert.deepEqual(blocked.report.unchangedIds, ["a"]);

  const bad = batchMove(chapters, ["b"], "left");
  assert.equal(bad.report.ok, false);
  assert.deepEqual(idsOf(bad.chapters), ["a", "b", "c", "d", "e"]);
});

test("batchMove：回收站章下标纹丝不动，只在未删序列内移动", () => {
  const chapters = [
    { id: "a", title: "甲", content: "", status: "draft" },
    { id: "t", title: "废稿", content: "", status: "draft", trashed: true, trashedAt: 1 },
    { id: "b", title: "乙", content: "", status: "draft" },
    { id: "c", title: "丙", content: "", status: "draft" },
  ];
  const before = JSON.stringify(chapters);

  // 未删序列 [a,b,c] 中 b 上移 -> [b,a,c]，回填槽位 0/2/3，t 仍在下标 1
  const up = batchMove(chapters, ["b"], "up");
  assertUnchanged(chapters, before);
  assert.deepEqual(idsOf(up.chapters), ["b", "t", "a", "c"]);
  assert.equal(up.chapters[1].id, "t");
  assert.equal(up.chapters[1].trashed, true);

  // 选中回收站章不移动，进 skippedIds
  const skip = batchMove(chapters, ["t", "c"], "up");
  assert.deepEqual(idsOf(skip.chapters), ["a", "t", "c", "b"]);
  assert.deepEqual(skip.report.skippedIds, ["t"]);
  assert.deepEqual(skip.report.movedIds, ["c"]);
});

/* ---------- 5. selectRange ---------- */

test("selectRange：Shift 连选含两端、只含未删章、逆序点选结果相同", () => {
  const chapters = sampleChapters(); // a b c d(回收站) e
  assert.deepEqual(selectRange(chapters, "a", "c"), ["a", "b", "c"]);
  assert.deepEqual(selectRange(chapters, "c", "a"), ["a", "b", "c"]);
  assert.deepEqual(selectRange(chapters, "b", "e"), ["b", "c", "e"], "范围内的回收站章不包含");
  assert.deepEqual(selectRange(chapters, "e", "b"), ["b", "c", "e"]);
  assert.deepEqual(selectRange(chapters, "c", "c"), ["c"]);
});

test("selectRange：端点在回收站或不存在时返回空数组", () => {
  const chapters = sampleChapters();
  assert.deepEqual(selectRange(chapters, "d", "e"), []);
  assert.deepEqual(selectRange(chapters, "a", "d"), []);
  assert.deepEqual(selectRange(chapters, "a", "missing"), []);
  assert.deepEqual(selectRange(chapters, null, "a"), []);
  assert.deepEqual(selectRange(null, "a", "b"), []);
});

/* ---------- 6. chapterOutlineStats ---------- */

test("chapterOutlineStats：覆盖率与缺失清单（回收站章不进分母）", () => {
  const chapters = sampleChapters();
  const before = JSON.stringify(chapters);
  const stats = chapterOutlineStats(chapters);
  assertUnchanged(chapters, before);

  assert.equal(stats.totalChapters, 4);
  assert.equal(stats.trashedCount, 1);
  assert.equal(stats.outlineCount, 1);
  assert.equal(stats.summaryCount, 2);
  assert.equal(stats.bothCount, 1);
  assert.equal(stats.eitherCount, 2);
  assert.equal(stats.neitherCount, 2);
  assert.equal(stats.outlineRate, 0.25);
  assert.equal(stats.summaryRate, 0.5);
  assert.equal(stats.outlinePercent, 25);
  assert.equal(stats.summaryPercent, 50);

  assert.deepEqual(stats.missingOutline.map(m => m.id), ["b", "c", "e"]);
  assert.deepEqual(stats.missingOutline.map(m => m.index), [1, 2, 4], "index 为原数组下标");
  assert.deepEqual(stats.missingSummary.map(m => m.id), ["c", "e"]);
  assert.deepEqual(stats.missingBoth.map(m => m.id), ["c", "e"]);
  assert.deepEqual(stats.missing.map(m => [m.id, m.missing]), [
    ["b", ["outline"]],
    ["c", ["outline", "summary"]],
    ["e", ["outline", "summary"]],
  ]);
  assert.equal(stats.chapters[0].hasOutline, true);
  assert.equal(stats.chapters[0].outlineLength, 2);
});

test("chapterOutlineStats：空白算缺失；空输入比率为 0", () => {
  const stats = chapterOutlineStats([
    { id: "x", title: "一", outline: "  \n ", summary: "有" },
    { id: "y", title: "二", outline: "纲", summary: "摘" },
    { id: "z", title: "三", outline: "纲", summary: "摘" },
  ]);
  assert.equal(stats.outlineCount, 2);
  assert.equal(stats.outlineRate, 0.6667);
  assert.equal(stats.outlinePercent, 66.7);
  assert.deepEqual(stats.missingOutline.map(m => m.id), ["x"]);

  const empty = chapterOutlineStats([]);
  assert.equal(empty.totalChapters, 0);
  assert.equal(empty.outlineRate, 0);
  assert.deepEqual(empty.missing, []);
  assert.equal(chapterOutlineStats(null).totalChapters, 0);
});

/* ---------- 7. mergeSelectedChapters ---------- */

function mergeChapters() {
  return [
    { id: "m1", title: "第1章", content: " 一。 ", status: "done",
      outline: "纲一", summary: "摘一",
      snapshots: [{ id: "old", time: 1, title: "第1章", content: "更旧" }] },
    { id: "m2", title: "第2章", content: "", status: "done",
      outline: "纲二", summary: "", snapshots: [] },
    { id: "m3", title: "第3章", content: "三。", status: "draft",
      outline: "", summary: "摘三", snapshots: [] },
    { id: "m4", title: "废稿", content: "废", status: "draft",
      trashed: true, trashedAt: 7, snapshots: [] },
    { id: "m5", title: "第4章", content: "四。", status: "draft", snapshots: [] },
  ];
}

test("mergeSelectedChapters：按书序合并、其余入回收站、合并前快照标记在报告中", () => {
  const chapters = mergeChapters();
  const before = JSON.stringify(chapters);
  const { chapters: next, mergedId, report } =
    mergeSelectedChapters(chapters, ["m3", "m1", "m2", "m4"], 999000);

  assertUnchanged(chapters, before);
  assert.equal(mergedId, "m1", "标题/位置取书序第一章，与 ids 顺序无关");
  assert.equal(next[0].title, "第1章");
  assert.equal(next[0].content, "一。\n\n三。", "空正文章跳过，空行拼接");
  assert.equal(next[0].status, "draft", "含未完成章，合并章标草稿");
  assert.equal(next[0].updatedAt, 999000);
  assert.equal(next[0].outline, "【第1章】\n纲一\n\n【第2章】\n纲二");
  assert.equal(next[0].summary, "【第1章】\n摘一\n\n【第3章】\n摘三");

  assert.equal(next[1].trashed, true);
  assert.equal(next[1].trashedAt, 999000);
  assert.equal(next[2].trashed, true);
  assert.equal(next[4].trashed, undefined, "未选中章不受影响");
  assert.deepEqual(next.filter(c => !c.trashed).map(c => c.id), ["m1", "m5"]);

  // 合并前快照：每章参与章各一份，内容为合并前原文
  assert.equal(next[0].snapshots.length, 2);
  const snap1 = next[0].snapshots[1];
  assert.equal(snap1.label, "合并前快照");
  assert.equal(snap1.time, 999000);
  assert.equal(snap1.content, " 一。 ");
  assert.equal(snap1.mergedIntoId, "m1");
  assert.equal(next[1].snapshots.length, 1);
  assert.equal(next[2].snapshots[0].content, "三。");

  assert.equal(report.ok, true);
  assert.equal(report.preMergeSnapshot, true);
  assert.deepEqual(report.sourceIds, ["m1", "m2", "m3"]);
  assert.deepEqual(report.mergedFromIds, ["m2", "m3"]);
  assert.deepEqual(report.skippedIds, ["m4"]);
  assert.deepEqual(report.snapshotMarkedIds, ["m1", "m2", "m3"]);
  assert.equal(report.snapshots.length, 3);
  assert.deepEqual(report.snapshots.map(s => s.chapterId), ["m1", "m2", "m3"]);
  assert.deepEqual(report.snapshotIds, report.snapshots.map(s => s.snapshotId));
  assert.equal(new Set(report.snapshotIds).size, 3, "快照 id 互不重复");
  assert.ok(report.snapshots.every(s => s.label === "合并前快照" && s.time === 999000));
  assert.equal(report.wordCount, 4);
});

test("mergeSelectedChapters：全选合并仍剩合并章；全 done 才标 done；includeTitles", () => {
  const chapters = mergeChapters().slice(0, 3).map(c => ({ ...c, status: "done" }));
  const { chapters: next, mergedId, report } = mergeSelectedChapters(chapters, ["m1", "m2", "m3"], 1000);
  assert.equal(mergedId, "m1");
  assert.deepEqual(next.filter(c => !c.trashed).map(c => c.id), ["m1"], "至少保留合并章一章未删");
  assert.equal(next[0].status, "done");
  assert.equal(report.ok, true);

  const titled = mergeSelectedChapters(mergeChapters(), ["m1", "m2", "m3"], 1000,
    { includeTitles: true });
  assert.equal(titled.chapters[0].content, "一。\n\n第3章\n\n三。",
    "后续章正文前加章名，空正文章不加");
});

test("mergeSelectedChapters：少于两章不改动；快照上限 30", () => {
  const chapters = mergeChapters();
  const before = JSON.stringify(chapters);

  const one = mergeSelectedChapters(chapters, ["m1", "m4"], 1000);
  assert.equal(one.mergedId, null);
  assert.equal(one.report.ok, false);
  assert.deepEqual(one.chapters, chapters);
  assertUnchanged(chapters, before);

  const none = mergeSelectedChapters(chapters, [], 1000);
  assert.equal(none.mergedId, null);
  assert.equal(none.report.ok, false);
  assert.deepEqual(none.chapters, chapters);

  const many = mergeChapters();
  many[0].snapshots = Array.from({ length: 30 }, (_, i) => (
    { id: "s" + i, time: i, title: "第1章", content: "稿" + i }));
  const merged = mergeSelectedChapters(many, ["m1", "m3"], 2000);
  assert.equal(merged.chapters[0].snapshots.length, 30);
  assert.equal(merged.chapters[0].snapshots[29].label, "合并前快照", "新快照保留、最旧被挤掉");
  assert.equal(merged.chapters[0].snapshots[0].id, "s1");
});

/* ---------- 入参容忍 ---------- */

test("非法入参不抛错、按空数据处理", () => {
  assert.deepEqual(batchTrash(null, null, 1).chapters, []);
  assert.deepEqual(batchRestore(undefined, undefined).chapters, []);
  assert.equal(batchExportText(null, null, null).report.ok, false);
  assert.deepEqual(batchMove(null, null, "up").chapters, []);
  assert.equal(mergeSelectedChapters(null, null, 1).mergedId, null);
  // now 传 Date / ISO 字符串
  const byDate = batchTrash(sampleChapters(), ["a"], new Date(123456));
  assert.equal(byDate.chapters[0].trashedAt, 123456);
  const byIso = batchTrash(sampleChapters(), ["a"], "1970-01-01T00:00:01.000Z");
  assert.equal(byIso.chapters[0].trashedAt, 1000);
});
