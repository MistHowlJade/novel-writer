"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../volume-tools.js");
const {
normalizeVolumes, groupChaptersByVolume, assignChapterVolume,
createVolume, renameVolume, deleteVolume, moveVolume,
volumeStats, exportWithVolumes, splitIntoVolumes, volumeOutline,
} = tools;

function sampleVolumes() {
return [
{ id: "v1", title: "第一卷 风起", intro: "少年出山"},
{ id: "v2", title: "第二卷 云涌"},
{ id: "v3", title: "第三卷 空卷"},
];
}

function sampleChapters() {
return [
{ id: "a", title: "序章", content: "序 正文", status: "done", outline: "序章纲"},
{ id: "b", title: "第1章 出发", content: "正文一二三", status: "done", volumeId: "v1",
outline: "出发纲", snapshots: [{ id: "s0", time: 1, title: "第1章 出发", content: "旧稿"}]},
{ id: "c", title: "第2章 遇敌", content: "正文四五", status: "draft", volumeId: "v1", summary: "遇敌摘要"},
{ id: "d", title: "第3章 决战", content: "正文六", status: "draft", volumeId: "v2"},
{ id: "e", title: "废稿", content: "废稿正文", status: "done", volumeId: "v1", trashed: true},
{ id: "f", title: "孤儿章", content: "孤儿正文", status: "draft", volumeId: "ghost"},
];
}

function assertUnchanged(value, before) {
assert.equal(JSON.stringify(value), before, "入参不应被修改");
}

/* ---------- 挂载方式 ---------- */

test("UMD：Node 导出与 globalThis.MojianVolumeTools 一致", () => {
assert.equal(globalThis.MojianVolumeTools, tools);
for (const name of ["normalizeVolumes", "groupChaptersByVolume", "assignChapterVolume",
"createVolume", "renameVolume", "deleteVolume", "moveVolume",
"volumeStats", "exportWithVolumes", "splitIntoVolumes",
"volumeOutline", "wordCount"]) {
assert.equal(typeof tools[name], "function", name);
}
assert.equal(tools.wordCount(" a b\n中 文 "), 4);
assert.equal(tools.wordCount(null), 0);
});

/* ---------- 1. normalizeVolumes ---------- */

test("normalizeVolumes：去重、补默认标题、丢弃非法项、清洗 intro，入参不变", () => {
const volumes = [
{ id: " v1 ", title: " 第一卷 ", intro: " 简介 ", extra: { keep: true}},
{ id: "v1", title: "重复卷"},
{ id: "", title: "无 id"},
{ title: "缺 id"},
null,
"不是对象",
{ id: "v2"},
{ id: 3, title: " ", intro: 42},
{ id: "3", title: "数字 id 重复"},
];
const before = JSON.stringify(volumes);
const { volumes: cleaned, orphanVolumeIds} = normalizeVolumes(volumes, []);
assertUnchanged(volumes, before);
assert.deepEqual(cleaned, [
{ id: "v1", title: "第一卷", intro: "简介", extra: { keep: true}},
{ id: "v2", title: "第2卷"},
{ id: 3, title: "第3卷"},
]);
assert.deepEqual(orphanVolumeIds, []);
// 深拷贝脱钩
cleaned[0].extra.keep = false;
assertUnchanged(volumes, before);
});

test("normalizeVolumes：孤儿 volumeId 清单（含回收站章、去重、顺序），空/非法入参容忍", () => {
const chapters = [
{ id: "a", volumeId: "v1"},
{ id: "b", volumeId: "ghost"},
{ id: "c", volumeId: " ghost "},
{ id: "d", volumeId: "gone", trashed: true},
{ id: "e"},
{ id: "f", volumeId: ""},
{ id: "g", volumeId: null},
null,
];
const { orphanVolumeIds} = normalizeVolumes([{ id: "v1", title: "一"}], chapters);
assert.deepEqual(orphanVolumeIds, ["ghost", "gone"]);

assert.deepEqual(normalizeVolumes(null, null), { volumes: [], orphanVolumeIds: []});
assert.deepEqual(normalizeVolumes("x", "y"), { volumes: [], orphanVolumeIds: []});
assert.deepEqual(normalizeVolumes(), { volumes: [], orphanVolumeIds: []});
});

/* ---------- 2. groupChaptersByVolume ---------- */

test("groupChaptersByVolume：未分卷在前、空卷保留、孤儿进未分卷、回收站默认不计", () => {
const chapters = sampleChapters();
const volumes = sampleVolumes();
const before = JSON.stringify({ chapters, volumes});
const groups = groupChaptersByVolume(chapters, volumes);
assertUnchanged({ chapters, volumes}, before);

assert.deepEqual(groups.map(g => [g.volumeId, g.title]), [
[null, "未分卷"],
["v1", "第一卷 风起"],
["v2", "第二卷 云涌"],
["v3", "第三卷 空卷"],
]);
// 未分卷：序章 a + 孤儿章 f，按书序，index 为原下标
assert.deepEqual(groups[0].chapters.map(e => [e.chapter.id, e.index]), [["a", 0], ["f", 5]]);
assert.equal(groups[0].chapterCount, 2);
assert.equal(groups[0].liveChapterCount, 2);
assert.equal(groups[0].wordCount, 3 + 4); // 序正文 / 孤儿正文
assert.equal(groups[0].doneCount, 1);
assert.equal(groups[0].intro, "");

assert.deepEqual(groups[1].chapters.map(e => e.chapter.id), ["b", "c"]); // e 已删不计
assert.equal(groups[1].intro, "少年出山");
assert.equal(groups[1].wordCount, 5 + 4);
assert.equal(groups[1].doneCount, 1);
assert.equal(groups[1].trashedCount, 0);

assert.deepEqual(groups[3].chapters, []); // 空卷保留
assert.equal(groups[3].chapterCount, 0);

// 分组里的 chapter 是深拷贝
groups[1].chapters[0].chapter.snapshots.push({ id: "x"});
assertUnchanged({ chapters, volumes}, before);
});

test("groupChaptersByVolume：unassignedFirst=false 未分卷排最后；includeTrashed 单独计数", () => {
const groups = groupChaptersByVolume(sampleChapters(), sampleVolumes(), {
unassignedFirst: false,
includeTrashed: true,
});
assert.deepEqual(groups.map(g => g.volumeId), ["v1", "v2", "v3", null]);
const v1 = groups[0];
assert.deepEqual(v1.chapters.map(e => e.chapter.id), ["b", "c", "e"]);
assert.equal(v1.chapterCount, 3); // 列出的章节数
assert.equal(v1.liveChapterCount, 2); // 未删章数
assert.equal(v1.trashedCount, 1);
assert.equal(v1.wordCount, 9); // 字数仍只算未删
assert.equal(v1.doneCount, 1); // e 虽 done 但已删，不计
});

test("groupChaptersByVolume：空/非法入参只有一个空未分卷组；无卷时全进未分卷", () => {
for (const groups of [groupChaptersByVolume([], []), groupChaptersByVolume(null, null),
groupChaptersByVolume("x", 42, "y")]) {
assert.equal(groups.length, 1);
assert.equal(groups[0].volumeId, null);
assert.equal(groups[0].title, "未分卷");
assert.deepEqual(groups[0].chapters, []);
}
const groups = groupChaptersByVolume(sampleChapters(), []);
assert.equal(groups.length, 1);
assert.deepEqual(groups[0].chapters.map(e => e.chapter.id), ["a", "b", "c", "d", "f"]);
});

/* ---------- 3. assignChapterVolume ---------- */

test("assignChapterVolume：批量归卷（含回收站章），报告区分 changed/unchanged/missing", () => {
const chapters = sampleChapters();
const before = JSON.stringify(chapters);
const { chapters: next, report} = assignChapterVolume(chapters, ["c", "a", "e", "missing", "a"], "v2");
assertUnchanged(chapters, before);
assert.equal(report.ok, true);
assert.equal(report.volumeId, "v2");
assert.deepEqual(report.changedIds, ["a", "c", "e"]); // 书序，e 是回收站章也可归卷
assert.deepEqual(report.unchangedIds, []);
assert.deepEqual(report.missingIds, ["missing"]);
assert.equal(report.changedCount, 3);
assert.ok(report.message.includes("3 章"));
assert.deepEqual(next.map(c => c.volumeId || null), ["v2", "v1", "v2", "v2", "v2", "ghost"]);

// 已在目标卷 -> unchanged；单个 id / Set 也可
const again = assignChapterVolume(next, new Set(["a", "b"]), "v2");
assert.deepEqual(again.report.changedIds, ["b"]);
assert.deepEqual(again.report.unchangedIds, ["a"]);
const single = assignChapterVolume(chapters, "d", "v2");
assert.deepEqual(single.report.unchangedIds, ["d"]);

// 返回值深脱钩
next[1].snapshots.push({ id: "x"});
assertUnchanged(chapters, before);
});

test("assignChapterVolume：volumeId=null 移出分卷删字段；空字符串同义；非法 volumeId 不改动", () => {
const chapters = sampleChapters();
const { chapters: next, report} = assignChapterVolume(chapters, ["b", "a", "f"], null);
assert.deepEqual(report.changedIds, ["b", "f"]);
assert.deepEqual(report.unchangedIds, ["a"]); // 本来未分卷
assert.equal("volumeId" in next[1], false);
assert.equal("volumeId" in next[5], false);
assert.ok(report.message.includes("移出分卷"));

const byEmpty = assignChapterVolume(chapters, ["b"], " ");
assert.equal("volumeId" in byEmpty.chapters[1], false);

// 字段存在但为空值时，移出分卷会清理字段并算 changed
const dirty = assignChapterVolume([{ id: "x", title: "t", content: "", volumeId: ""}], ["x"], null);
assert.deepEqual(dirty.report.changedIds, ["x"]);
assert.equal("volumeId" in dirty.chapters[0], false);

const bad = assignChapterVolume(chapters, ["a"], { id: "v1"});
assert.equal(bad.report.ok, false);
assert.deepEqual(bad.chapters, chapters);
assert.notEqual(bad.chapters, chapters);

const none = assignChapterVolume(chapters, [], "v1");
assert.deepEqual(none.report.changedIds, []);
assert.ok(none.report.message.includes("没有选中"));
assert.deepEqual(assignChapterVolume(null, null, "v1").chapters, []);
});

/* ---------- 4. createVolume / renameVolume / deleteVolume ---------- */

test("createVolume：追加末尾、默认标题、idGen 注入与重复/非法回退", () => {
const volumes = sampleVolumes();
const before = JSON.stringify(volumes);

const created = createVolume(volumes, " 第四卷 决战 ", () => "v4");
assertUnchanged(volumes, before);
assert.equal(created.volumes.length, 4);
assert.deepEqual(created.volume, { id: "v4", title: "第四卷 决战"});
assert.deepEqual(created.volumes[3], created.volume);
assert.notEqual(created.volumes[3], created.volume);
assert.equal(created.report.createdId, "v4");
assert.ok(created.report.message.includes("第四卷 决战"));

const autoTitle = createVolume(volumes, "", () => "vx");
assert.equal(autoTitle.volume.title, "第4卷");

// idGen 返回已存在的 id -> 自动加后缀保证唯一
const dup = createVolume(volumes, "新卷", () => "v1");
assert.equal(dup.volume.id, "v1-2");
// idGen 返回非法 / 抛错 -> 回退默认生成
for (const gen of [() => "", () => null, () => { throw new Error("boom");}]) {
const r = createVolume(volumes, "新卷", gen);
assert.equal(typeof r.volume.id, "string");
assert.ok(r.volume.id.length > 0);
assert.ok(!volumes.some(v => v.id === r.volume.id));
}
// { idGen} 形式与无 idGen
assert.equal(createVolume([], "一", { idGen: () => "only"}).volume.id, "only");
assert.ok(createVolume(null, null).volume.id);
assert.equal(createVolume(null, null).volume.title, "第1卷");
});

test("renameVolume：改名、空白恢复默认、找不到卷不改动", () => {
const volumes = sampleVolumes();
const before = JSON.stringify(volumes);
const renamed = renameVolume(volumes, "v2", " 第二卷 暗流 ");
assertUnchanged(volumes, before);
assert.equal(renamed.volumes[1].title, "第二卷 暗流");
assert.equal(renamed.report.ok, true);
assert.equal(renamed.report.changed, true);

const cleared = renameVolume(volumes, "v2", " ");
assert.equal(cleared.volumes[1].title, "第2卷");

const same = renameVolume(volumes, "v2", "第二卷 云涌");
assert.equal(same.report.changed, false);

const missing = renameVolume(volumes, "nope", "新名");
assert.equal(missing.report.ok, false);
assert.deepEqual(missing.volumes, volumes);
assert.equal(renameVolume(null, null, "x").report.ok, false);
});

test("deleteVolume：删卷后其章节（含回收站）回未分卷，其余不受影响", () => {
const volumes = sampleVolumes();
const chapters = sampleChapters();
const before = JSON.stringify({ volumes, chapters});
const result = deleteVolume(volumes, chapters, "v1");
assertUnchanged({ volumes, chapters}, before);

assert.deepEqual(result.volumes.map(v => v.id), ["v2", "v3"]);
assert.equal(result.report.ok, true);
assert.equal(result.report.deletedVolumeId, "v1");
assert.equal(result.report.deletedTitle, "第一卷 风起");
assert.deepEqual(result.report.unassignedChapterIds, ["b", "c", "e"]); // e 回收站章也回未分卷
assert.deepEqual(result.chapters.map(c => c.volumeId || null),
[null, null, null, "v2", null, "ghost"]); // 孤儿引用原样保留
assert.equal("volumeId" in result.chapters[1], false);
assert.ok(result.report.message.includes("回到未分卷"));

const missing = deleteVolume(volumes, chapters, "nope");
assert.equal(missing.report.ok, false);
assert.deepEqual(missing.volumes, volumes);
assert.deepEqual(missing.chapters, chapters);
assert.deepEqual(deleteVolume(null, null, "v1").chapters, []);
});

/* ---------- 5. moveVolume ---------- */

test("moveVolume：上移/下移、边界不动、非法方向与找不到卷", () => {
const volumes = sampleVolumes();
const before = JSON.stringify(volumes);

const up = moveVolume(volumes, "v2", "up");
assertUnchanged(volumes, before);
assert.equal(up.moved, true);
assert.deepEqual(up.volumes.map(v => v.id), ["v2", "v1", "v3"]);
assert.equal(up.report.fromIndex, 1);
assert.equal(up.report.toIndex, 0);

const down = moveVolume(volumes, "v2", 1);
assert.deepEqual(down.volumes.map(v => v.id), ["v1", "v3", "v2"]);
assert.equal(moveVolume(volumes, "v2", "下移").moved, true);
assert.equal(moveVolume(volumes, "v2", -1).moved, true);

const top = moveVolume(volumes, "v1", "up");
assert.equal(top.moved, false);
assert.equal(top.report.ok, true);
assert.deepEqual(top.volumes.map(v => v.id), ["v1", "v2", "v3"]);
assert.ok(top.report.message.includes("最前"));
assert.equal(moveVolume(volumes, "v3", "down").moved, false);

const badDir = moveVolume(volumes, "v2", "left");
assert.equal(badDir.moved, false);
assert.equal(badDir.report.ok, false);
const missing = moveVolume(volumes, "nope", "up");
assert.equal(missing.moved, false);
assert.equal(missing.report.ok, false);
assert.deepEqual(moveVolume(null, "v1", "up").volumes, []);
});

/* ---------- 6. volumeStats ---------- */

test("volumeStats：每卷章数/字数/完成/平均/比例，未分卷与全书汇总，空卷为零", () => {
const chapters = sampleChapters();
const volumes = sampleVolumes();
const before = JSON.stringify({ chapters, volumes});
const stats = volumeStats(chapters, volumes);
assertUnchanged({ chapters, volumes}, before);

// 未删：a3字 b5 c4 d3 f4，共 19 字
assert.deepEqual(stats.volumes.map(v => v.volumeId), ["v1", "v2", "v3"]);
const v1 = stats.volumes[0];
assert.equal(v1.chapterCount, 2);
assert.equal(v1.wordCount, 9);
assert.equal(v1.doneCount, 1);
assert.equal(v1.trashedCount, 1);
assert.equal(v1.averageChapterWords, 4.5);
assert.equal(v1.avgChapterWords, 4.5);
assert.equal(v1.wordRatio, 0.4737);
assert.equal(v1.wordPercent, 47.4);

const v3 = stats.volumes[2]; // 空卷
assert.deepEqual(
[v3.chapterCount, v3.wordCount, v3.averageChapterWords, v3.wordRatio], [0, 0, 0, 0]);

assert.equal(stats.unassigned.volumeId, null);
assert.equal(stats.unassigned.title, "未分卷");
assert.equal(stats.unassigned.chapterCount, 2); // a + 孤儿 f
assert.equal(stats.unassigned.wordCount, 7);
assert.equal(stats.unassigned.wordPercent, 36.8);

assert.deepEqual(stats.total, {
volumeCount: 3, chapterCount: 5, wordCount: 19, doneCount: 2,
trashedCount: 1, averageChapterWords: 3.8, avgChapterWords: 3.8,
});
const ratioSum = stats.volumes.reduce((s, v) => s + v.wordRatio, 0) + stats.unassigned.wordRatio;
assert.ok(Math.abs(ratioSum - 1) < 0.001);
});

test("volumeStats：空/非法入参全零不抛错", () => {
const stats = volumeStats(null, null);
assert.deepEqual(stats.volumes, []);
assert.equal(stats.unassigned.chapterCount, 0);
assert.equal(stats.total.wordCount, 0);
assert.equal(stats.total.averageChapterWords, 0);
});

/* ---------- 7. exportWithVolumes ---------- */

function sampleNovel() {
return {
title: "测试/书:名",
author: "作者甲",
intro: "这是一个简介。",
volumes: sampleVolumes(),
chapters: sampleChapters(),
};
}

test("exportWithVolumes：TXT 带卷标题、未分卷在最前、只导出未删、空卷不输出", () => {
const novel = sampleNovel();
const before = JSON.stringify(novel);
const { text, fileName, format, report} = exportWithVolumes(novel);
assertUnchanged(novel, before);
assert.equal(format, "txt");
assert.equal(fileName, "测试 书 名-带分卷.txt");
assert.deepEqual(
[report.chapterCount, report.wordCount, report.volumeCount], [5, 19, 2]);
assert.ok(!text.includes("废稿"), "回收站章不导出");
assert.ok(!text.includes("第三卷 空卷"), "空卷不输出标题行");
assert.ok(!text.includes("未分卷"), "默认不加未分卷标题行");
assert.equal(text, [
"测试/书:名",
"作者：作者甲",
"这是一个简介。",
"序章",
"序 正文",
"孤儿章",
"孤儿正文",
"第一卷 风起",
"少年出山",
"第1章 出发",
"正文一二三",
"第2章 遇敌",
"正文四五",
"第二卷 云涌",
"第3章 决战",
"正文六",
].join("\n\n") + "\n");
});

test("exportWithVolumes：Markdown 用 #/##/###，includeUnassignedHeading 可加未分卷标题", () => {
const { text, fileName, format} = exportWithVolumes(sampleNovel(), { format: "md"});
assert.equal(format, "md");
assert.equal(fileName, "测试 书 名-带分卷.md");
assert.ok(text.startsWith("---\ntitle: \"测试/书:名\"\nauthor: \"作者甲\"\n---\n\n# 测试/书:名\n"));
assert.ok(text.includes("\n\n### 序章\n\n序 正文\n"));
assert.ok(text.includes("\n\n## 第一卷 风起\n\n少年出山\n\n### 第1章 出发\n"));
assert.ok(text.includes("\n\n## 第二卷 云涌\n\n### 第3章 决战\n\n正文六\n"));
assert.ok(!text.includes("## 未分卷"));

const withHeading = exportWithVolumes(sampleNovel(),
{ format: "markdown", includeUnassignedHeading: true});
assert.ok(withHeading.text.includes("## 未分卷\n\n### 序章"));
});

test("exportWithVolumes：无卷/无章/非法入参容忍，空正文章只留标题", () => {
const noVolumes = exportWithVolumes({
title: "无卷书",
chapters: [
{ id: "a", title: "第1章", content: " 正文 ", status: "draft"},
{ id: "b", title: "", content: "", status: "draft"},
],
});
assert.equal(noVolumes.text, "无卷书\n\n第1章\n\n正文\n\n未命名章节\n");
assert.equal(noVolumes.report.volumeCount, 0);
assert.equal(noVolumes.fileName, "无卷书.txt");

const empty = exportWithVolumes({ title: "空书", chapters: [], volumes: sampleVolumes()});
assert.equal(empty.text, "空书\n");
assert.equal(empty.report.chapterCount, 0);
assert.ok(empty.report.message.includes("没有可导出"));

const bad = exportWithVolumes(null, { format: "pdf"});
assert.equal(bad.format, "txt");
assert.equal(bad.text, "未命名作品\n");
assert.equal(bad.fileName, "未命名作品.txt");
});

/* ---------- 8. splitIntoVolumes ---------- */

function plainChapters(n) {
return Array.from({ length: n}, (_, i) => ({
id: "c" + (i + 1),
title: "第" + (i + 1) + "章",
content: "正文" + (i + 1),
status: "draft",
}));
}

test("splitIntoVolumes：按 chapterCount 切卷，剩余未分卷，idGen 注入，入参不变", () => {
const chapters = plainChapters(7);
chapters[2].volumeId = "old"; // 旧归属应被整表重建清掉/覆盖
const plan = [
{ title: "第一卷", chapterCount: 3},
{ title: "", chapterCount: 2},
];
const before = JSON.stringify({ chapters, plan});
let seq = 0;
const { volumes, chapters: next, report} = splitIntoVolumes(chapters, plan,
{ idGen: () => "vol" + (++seq)});
assertUnchanged({ chapters, plan}, before);

assert.deepEqual(volumes, [
{ id: "vol1", title: "第一卷"},
{ id: "vol2", title: "第2卷"},
]);
assert.deepEqual(next.map(c => c.volumeId || null),
["vol1", "vol1", "vol1", "vol2", "vol2", null, null]);
assert.equal(report.volumeCount, 2);
assert.equal(report.assignedChapterCount, 5);
assert.equal(report.unassignedChapterCount, 2);
assert.deepEqual(report.volumes.map(v => [v.title, v.chapterCount, v.chapterIds]),
[["第一卷", 3, ["c1", "c2", "c3"]], ["第2卷", 2, ["c4", "c5"]]]);
assert.ok(report.message.includes("2 卷"));
});

test("splitIntoVolumes：数量超出/不足/非法容忍，回收站章不占名额且回未分卷", () => {
const chapters = plainChapters(4);
chapters.splice(1, 0, { id: "trash", title: "废稿", content: "x", trashed: true, volumeId: "old"});
let seq = 0;
const { volumes, chapters: next, report} = splitIntoVolumes(chapters, [
{ title: "一", chapterCount: 10}, // 超出：取完剩余
{ title: "二", chapterCount: 2}, // 无章可取：空卷保留
{ title: "三", chapterCount: -5}, // 非法按 0
null, // 非法项跳过，不建卷
{ title: "四", chapterCount: "x"},
], () => "s" + (++seq)); // 第三参直接传函数也可
assert.deepEqual(volumes.map(v => v.title), ["一", "二", "三", "四"]);
assert.deepEqual(next.map(c => [c.id, c.volumeId || null]), [
["c1", "s1"], ["trash", null], ["c2", "s1"], ["c3", "s1"], ["c4", "s1"],
]);
assert.equal(report.assignedChapterCount, 4);
assert.equal(report.unassignedChapterCount, 0);
assert.equal(report.trashedCount, 1);
assert.deepEqual(report.volumes.map(v => v.chapterCount), [4, 0, 0, 0]);
});

test("splitIntoVolumes：按 fromIndex/toIndex 区间切卷（含两端、钳制、重叠后者覆盖）", () => {
const chapters = plainChapters(6);
let seq = 0;
const { chapters: next, report} = splitIntoVolumes(chapters, [
{ title: "前段", fromIndex: 0, toIndex: 2},
{ title: "后段", fromIndex: 5, toIndex: 3}, // 两端颠倒自动交换，覆盖下标 3
{ title: "越界", fromIndex: 100, toIndex: 200}, // 完全越界：空卷
{ title: "负界", fromIndex: -10, toIndex: -1}, // 完全在序列外：空卷
], { idGen: () => "r" + (++seq)});
assert.deepEqual(next.map(c => c.volumeId || null),
["r1", "r1", "r1", "r2", "r2", "r2"]);
assert.deepEqual(report.volumes.map(v => v.chapterCount), [3, 3, 0, 0]);
assert.equal(report.unassignedChapterCount, 0);

// 区间只覆盖一部分时其余未分卷
const partial = splitIntoVolumes(plainChapters(5),
[{ title: "中段", fromIndex: 1, toIndex: 2}], { idGen: () => "mid"});
assert.deepEqual(partial.chapters.map(c => c.volumeId || null),
[null, "mid", "mid", null, null]);
assert.equal(partial.report.unassignedChapterCount, 3);
});

test("splitIntoVolumes：空计划/非法入参全部未分卷，默认 id 唯一", () => {
const chapters = plainChapters(3);
chapters[0].volumeId = "old";
const empty = splitIntoVolumes(chapters, []);
assert.deepEqual(empty.volumes, []);
assert.deepEqual(empty.chapters.map(c => c.volumeId || null), [null, null, null]);
assert.ok(empty.report.message.includes("计划为空"));

const bad = splitIntoVolumes(null, null);
assert.deepEqual(bad.volumes, []);
assert.deepEqual(bad.chapters, []);

const auto = splitIntoVolumes(plainChapters(2),
[{ chapterCount: 1}, { chapterCount: 1}]);
assert.equal(auto.volumes.length, 2);
assert.notEqual(auto.volumes[0].id, auto.volumes[1].id);
assert.deepEqual(auto.volumes.map(v => v.title), ["第1卷", "第2卷"]);
});

/* ---------- 9. volumeOutline ---------- */

test("volumeOutline：卷名+章数+字数，每章标题/字数/状态/章纲，空卷保留", () => {
const chapters = sampleChapters();
const volumes = sampleVolumes();
const before = JSON.stringify({ chapters, volumes});
const outline = volumeOutline(chapters, volumes);
assertUnchanged({ chapters, volumes}, before);
assert.equal(outline, [
"全书结构大纲（共 3 卷，未分卷 2 章，共 5 章，19 字）",
"",
"\u3010未分卷\u30112 章 · 7 字",
"- 序章（3 字 · 已完成）— 序章纲",
"- 孤儿章（4 字 · 草稿）— （无章纲）",
"",
"\u3010第一卷 风起\u30112 章 · 9 字",
"  少年出山",
"- 第1章 出发（5 字 · 已完成）— 出发纲",
"- 第2章 遇敌（4 字 · 草稿）— 遇敌摘要",
"",
"\u3010第二卷 云涌\u30111 章 · 3 字",
"- 第3章 决战（3 字 · 草稿）— （无章纲）",
"",
"\u3010第三卷 空卷\u30110 章 · 0 字",
].join("\n"));
assert.ok(!outline.includes("废稿"), "回收站章默认不列");
});

test("volumeOutline：章纲截断与空白折叠、includeTrashed 标注、空书", () => {
const long = "纲".repeat(80);
const chapters = [
{ id: "a", title: "第1章", content: "正文", status: "draft", outline: " " + long + "\n第二行 "},
{ id: "b", title: "废稿", content: "废", status: "done", trashed: true, volumeId: "v1"},
];
const volumes = [{ id: "v1", title: "第一卷"}];
const outline = volumeOutline(chapters, volumes, { maxSummaryLength: 10});
assert.ok(outline.includes("- 第1章（2 字 · 草稿）— " + "纲".repeat(10) + "…"));
assert.ok(!outline.includes("废稿"));

const withTrashed = volumeOutline(chapters, volumes, { includeTrashed: true});
assert.ok(withTrashed.includes("\u3010第一卷\u30110 章 · 0 字（含回收站 1 章）"));
assert.ok(withTrashed.includes("- 废稿（1 字 · 回收站）— （无章纲）"));

assert.equal(volumeOutline([], []),
"全书结构大纲（共 0 卷，共 0 章，0 字）\n\n（暂无章节）");
assert.equal(typeof volumeOutline(null, null), "string");
});

/* ---------- 综合：切卷 -> 分组/统计/导出一致 ---------- */

test("综合：splitIntoVolumes 结果可直接喂给分组/统计/导出/大纲", () => {
let seq = 0;
const { volumes, chapters} = splitIntoVolumes(plainChapters(4), [
{ title: "第一卷", chapterCount: 2},
{ title: "第二卷", chapterCount: 2},
], { idGen: () => "k" + (++seq)});

const groups = groupChaptersByVolume(chapters, volumes);
assert.deepEqual(groups.map(g => [g.title, g.chapterCount]),
[["未分卷", 0], ["第一卷", 2], ["第二卷", 2]]);
assert.equal(volumeStats(chapters, volumes).total.chapterCount, 4);
const exported = exportWithVolumes({ title: "合集", chapters, volumes}, { format: "md"});
assert.ok(exported.text.includes("## 第一卷\n\n### 第1章"));
assert.ok(exported.text.includes("## 第二卷\n\n### 第3章"));
assert.equal(exported.report.volumeCount, 2);
assert.ok(volumeOutline(chapters, volumes).includes("\u3010第二卷\u30112 章"));
assert.deepEqual(normalizeVolumes(volumes, chapters).orphanVolumeIds, []);
});
