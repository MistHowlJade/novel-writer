"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../glossary-tools.js");

const {
recapText, placeStats, glossaryCheck, glossaryText,
inboxTools, normalizeInbox, addInboxItem, removeInboxItem, inboxToNote, sortInbox
} = tools;

/* ---------- 测试数据 ---------- */

// 未删序列共 4 章（原下标 0,1,3,4），原下标 2 在回收站。
const RECAP_CHAPTERS = [
{ title: "相遇", content: "正文一", summary: "沈青与林晚相遇。", outline: "相遇章纲"},
{ title: "市集", content: "正文二", summary: "", outline: "逛市集遇王五"},
{ title: "已删章", content: "正文删", summary: "不该出现的摘要", trashed: true},
{ title: "独行", content: "正文三", summary: " ", outline: ""},
{ title: "重逢", content: "正文四", summary: "多年后重逢。"}
];

const PLACE_NOTES = [
{ id: "p1", type: "世界观", title: "青云宗/青云", content: "天下第一宗门。"},
{ id: "p2", type: "地点", title: "江南城", content: "水乡大城。"},
{ id: "p3", type: "势力", title: "魔教", content: "潜伏多年。"},
{ id: "p4", type: "人物", title: "沈青", content: "不是地点，不计。"},
// 同名地点卡合并，别名并集：
{ id: "p5", type: "世界观", title: "青云宗", content: "又称：山门"}
];

// 未删 4 章（原下标 0,1,2,4），原下标 3 在回收站。
const PLACE_CHAPTERS = [
{ title: "下山", content: "青云宗内，青云弟子下山去江南城。"},
{ title: "夜市", content: "山门钟声传到江南城。"},
{ title: "风雪", content: "风雪封山，无人出行。"},
{ title: "已删章", content: "青云宗江南城魔教全到齐。", trashed: true},
{ title: "归乡", content: "回到江南城。"}
];

const GLOSSARY_NOTES = [
{ id: "n1", type: "人物", title: "沈青/阿青", content: "青云宗弟子。\n别名：青哥"},
{ id: "n2", type: "人物", title: "林晚", content: ""},
{ id: "n3", type: "世界观", title: "青云宗", content: "天下第一宗门。"},
{ id: "n4", type: "世界观", title: "蓬莱岛", content: "海外仙岛，只在设定里。"},
// 与 n1 同名：duplicate-name 冲突，逐卡保留：
{ id: "n5", type: "人物", title: "沈青", content: "又称：小沈"},
// 别名撞他人主名（林晚）：alias-main-conflict：
{ id: "n6", type: "人物", title: "王五", content: "别名：林晚"},
// 同一别名（晚晚）归属两卡：shared-alias，只记先出现者赵六：
{ id: "n7", type: "人物", title: "赵六", content: "别名：晚晚"},
{ id: "n8", type: "角色", title: "孙七", content: "外号：晚晚"},
// 非人物 / 世界观类不核对：
{ id: "n9", type: "大纲", title: "决战大纲", content: "沈青决战。"},
{ id: "n10", type: "灵感", title: "蓬莱岛灵感", content: "以后写蓬莱岛。"}
];

const GLOSSARY_CHAPTERS = [
{ title: "相遇", content: "沈青与林晚在青云宗，阿青笑了，晚晚点头，小沈旁观。王五、赵六、孙七都在。"},
{ title: "已删章", content: "蓬莱岛现世。", trashed: true}
];

function placeByName(result, name) {
const found = result.places.find((p) => p.name === name);
assert.ok(found, "应找到地点 " + name);
return found;
}
function termById(result, noteId) {
const found = result.terms.find((t) => t.noteId === noteId);
assert.ok(found, "应找到词条 " + noteId);
return found;
}
function deepFreeze(v) {
if (v && typeof v === "object") {
Object.keys(v).forEach((k) => deepFreeze(v[k]));
Object.freeze(v);
}
return v;
}

/* ---------- recapText：前情提要 ---------- */

test("提要拼接：逐章摘要成文，缺摘要标注并以章纲兜底注明来源", () => {
const r = recapText(RECAP_CHAPTERS);
assert.equal(r.totalChapters, 4);
assert.equal(r.coveredChapters, 4);
assert.deepEqual(r.missingSummary, [
{ chapterIndex: 1, chapterTitle: "市集"},
{ chapterIndex: 3, chapterTitle: "独行"}
]);
assert.ok(r.text.includes("第1章《相遇》：沈青与林晚相遇。"));
assert.ok(r.text.includes("第2章《市集》：（缺摘要，以下为章纲）逛市集遇王五"));
assert.ok(r.text.includes("第4章《独行》：（缺摘要）"));
assert.ok(r.text.includes("第5章《重逢》：多年后重逢。"));
assert.deepEqual(r.chapters.map((c) => c.source), ["summary", "outline", "missing", "summary"]);
});

test("提要跳过回收站：已删章摘要不出现、原下标保留", () => {
const r = recapText(RECAP_CHAPTERS);
assert.ok(!r.text.includes("不该出现的摘要"));
assert.ok(!r.text.includes("已删章"));
assert.deepEqual(r.chapters.map((c) => c.chapterIndex), [0, 1, 3, 4]);
});

test("提要 recentN 只取最近 N 章，missingSummary 只算覆盖范围内", () => {
const r = recapText(RECAP_CHAPTERS, { recentN: 2});
assert.equal(r.coveredChapters, 2);
assert.equal(r.totalChapters, 4);
assert.deepEqual(r.missingSummary, [{ chapterIndex: 3, chapterTitle: "独行"}]);
assert.ok(r.text.startsWith("第4章《独行》"));
assert.ok(!r.text.includes("相遇"));
// recentN 超过总章数取全部；0 取零章；非法取全部
assert.equal(recapText(RECAP_CHAPTERS, { recentN: 99}).coveredChapters, 4);
assert.deepEqual(recapText(RECAP_CHAPTERS, { recentN: 0}),
{ text: "", coveredChapters: 0, missingSummary: [], totalChapters: 4, chapters: []});
assert.equal(recapText(RECAP_CHAPTERS, { recentN: "x"}).coveredChapters, 4);
});

test("提要 includeTitles=false 只留梗概行；useOutlineFallback=false 不兜底", () => {
const noTitles = recapText(RECAP_CHAPTERS, { includeTitles: false});
assert.ok(!noTitles.text.includes("《"));
assert.ok(noTitles.text.includes("沈青与林晚相遇。"));
assert.ok(noTitles.text.includes("（缺摘要，以下为章纲）逛市集遇王五"));
const noFallback = recapText(RECAP_CHAPTERS, { useOutlineFallback: false});
assert.ok(noFallback.text.includes("第2章《市集》：（缺摘要）"));
assert.ok(!noFallback.text.includes("逛市集遇王五"));
assert.equal(noFallback.chapters[1].source, "missing");
});

test("提要 novelTitle 给了才加标题行；整本书对象入参容忍", () => {
const r = recapText({ chapters: RECAP_CHAPTERS}, { novelTitle: "青云录"});
assert.ok(r.text.startsWith("《青云录》前情提要\n\n第1章"));
assert.ok(!recapText(RECAP_CHAPTERS).text.includes("前情提要"));
});

/* ---------- placeStats：地点势力统计 ---------- */

test("地点统计：别名归一、同名卡合并、长词优先不重复计数", () => {
const r = placeStats(PLACE_CHAPTERS, PLACE_NOTES);
assert.equal(r.totalChapters, 4);
assert.equal(r.places.length, 3); // 人物卡不计
const qingyun = placeByName(r, "青云宗");
assert.deepEqual(qingyun.aliases, ["青云", "山门"]);
assert.deepEqual(qingyun.noteIds, ["p1", "p5"]);
// 第1章 青云宗+青云=2（「青云宗」里的青云不重复计），第2章 山门=1
assert.equal(qingyun.totalMentions, 3);
assert.equal(qingyun.chaptersPresent, 2);
assert.equal(qingyun.presenceRate, 0.5);
assert.equal(qingyun.firstChapterIndex, 0);
assert.equal(qingyun.firstChapterTitle, "下山");
assert.equal(qingyun.lastChapterIndex, 1);
assert.equal(qingyun.absentChapters, 2);
});

test("地点统计 summary：主舞台 / 设定未落地 / 无场景章节", () => {
const r = placeStats(PLACE_CHAPTERS, PLACE_NOTES);
assert.equal(r.summary.placeCount, 3);
assert.equal(r.summary.appearedCount, 2);
assert.equal(r.summary.mainStage.name, "江南城"); // 登场 3/4 章最高
assert.equal(r.summary.mainStage.presenceRate, 0.75);
assert.deepEqual(r.summary.neverAppeared, ["魔教"]); // 只在已删章出现不算落地
assert.equal(r.summary.neverAppearedCount, 1);
assert.deepEqual(r.summary.noSceneChapters, [{ chapterIndex: 2, chapterTitle: "风雪"}]);
assert.equal(r.summary.noSceneChapterCount, 1);
assert.deepEqual(r.summary.longAbsent, []); // 缺席未达默认 15
assert.equal(r.summary.absentThreshold, 15);
// places 按登场率降序
assert.deepEqual(r.places.map((p) => p.name), ["江南城", "青云宗", "魔教"]);
assert.ok(r.hints.some((h) => h.includes("主舞台是「江南城」")));
});

test("地点久未登场：缺席达阈值入列，未落地者不入此列，阈值可调", () => {
const chapters = [{ title: "开篇", content: "青云宗开山收徒。"}];
for (let i = 1; i < 18; i++) chapters.push({ title: "江南" + i, content: "江南城日常。"});
const r = placeStats(chapters, PLACE_NOTES);
assert.equal(placeByName(r, "青云宗").absentChapters, 17);
assert.deepEqual(r.summary.longAbsent.map((p) => p.name), ["青云宗"]);
assert.equal(r.summary.longAbsent[0].lastChapterIndex, 0);
assert.ok(r.summary.longAbsent[0].message.includes("已连续 17 章未登场"));
assert.deepEqual(r.summary.neverAppeared, ["魔教"]);
assert.equal(placeStats(chapters, PLACE_NOTES, { absentThreshold: 20}).summary.longAbsent.length, 0);
assert.equal(placeStats(chapters, PLACE_NOTES, { absentThreshold: 17}).summary.longAbsent.length, 1);
});

test("地点统计：无地点卡时主舞台为 null、全部章算无场景并给出提示", () => {
const r = placeStats(PLACE_CHAPTERS, [{ id: "x", type: "人物", title: "沈青", content: "人"}]);
assert.deepEqual(r.places, []);
assert.equal(r.summary.mainStage, null);
assert.equal(r.summary.noSceneChapterCount, 4);
assert.ok(r.hints[0].includes("还没有世界观"));
// 无未删章时登场率 0、主舞台 null
const empty = placeStats([], PLACE_NOTES);
assert.equal(empty.totalChapters, 0);
assert.equal(empty.summary.mainStage, null);
assert.equal(placeByName(empty, "青云宗").presenceRate, 0);
});

/* ---------- glossaryCheck：设定落地核对 ---------- */

test("落地核对：逐卡词条、首现章节、未落地与空卡", () => {
const r = glossaryCheck(GLOSSARY_CHAPTERS, GLOSSARY_NOTES);
assert.equal(r.terms.length, 8); // 大纲 / 灵感卡不核对
assert.equal(r.summary.totalChapters, 1); // 已删章不计
const shen = termById(r, "n1");
assert.deepEqual(shen.aliases, ["阿青", "青哥"]);
assert.equal(shen.totalMentions, 2); // 沈青 + 阿青
assert.equal(shen.firstChapterIndex, 0);
assert.equal(shen.firstChapterTitle, "相遇");
assert.equal(shen.landed, true);
assert.equal(shen.emptyCard, false);
const lin = termById(r, "n2");
assert.equal(lin.emptyCard, true);
assert.equal(lin.landed, true);
const penglai = termById(r, "n4");
assert.equal(penglai.landed, false); // 只在已删章出现
assert.equal(penglai.firstChapterIndex, null);
assert.deepEqual(r.summary.unlanded, ["蓬莱岛"]);
assert.deepEqual(r.summary.emptyCards, ["林晚"]);
assert.equal(r.summary.landedCount, 7);
assert.deepEqual(r.summary.byType, { "人物": 5, "世界观": 2, "角色": 1});
});

test("落地核对冲突三类：同名 / 别名撞主名 / 别名多属", () => {
const r = glossaryCheck(GLOSSARY_CHAPTERS, GLOSSARY_NOTES);
assert.equal(r.summary.conflictCount, 3);
const byType = {};
r.conflicts.forEach((c) => { byType[c.type] = c;});
assert.deepEqual(Object.keys(byType).sort(),
["alias-main-conflict", "duplicate-name", "shared-alias"]);
assert.deepEqual(byType["duplicate-name"].names, ["沈青"]);
assert.deepEqual(byType["duplicate-name"].noteIds, ["n1", "n5"]);
assert.deepEqual(byType["alias-main-conflict"].names, ["林晚", "王五"]);
assert.deepEqual(byType["shared-alias"].names, ["晚晚", "赵六", "孙七"]);
r.conflicts.forEach((c) => assert.ok(c.message.length > 0));
});

test("冲突别名计数口径：撞主名以主名为准、多属只记先出现者、同名卡各记主名", () => {
const r = glossaryCheck(GLOSSARY_CHAPTERS, GLOSSARY_NOTES);
assert.equal(termById(r, "n6").totalMentions, 1); // 王五：别名林晚不给王五计数
assert.equal(termById(r, "n2").totalMentions, 1); // 林晚主名记自己
assert.equal(termById(r, "n7").totalMentions, 2); // 赵六 + 晚晚（先声明者）
assert.equal(termById(r, "n8").totalMentions, 1); // 孙七：晚晚不再重复记
assert.equal(termById(r, "n5").totalMentions, 2); // 同名卡：沈青 + 小沈
assert.equal(termById(r, "n5").landed, true);
});

test("落地核对全绿时给出正向提示；无词条时提示建卡", () => {
const clean = glossaryCheck(
[{ title: "一", content: "沈青在青云宗。"}],
[
{ id: "a", type: "人物", title: "沈青", content: "主角。"},
{ id: "b", type: "世界观", title: "青云宗", content: "宗门。"}
]);
assert.equal(clean.summary.conflictCount, 0);
assert.ok(clean.hints.some((h) => h.includes("全部词条都已落地")));
const none = glossaryCheck([], []);
assert.deepEqual(none.terms, []);
assert.ok(none.hints[0].includes("还没有人物"));
});

/* ---------- glossaryText：术语表导出 ---------- */

test("术语表文本：词条/类型/首现/提及/别名，未落地分段单独标注", () => {
const check = glossaryCheck(GLOSSARY_CHAPTERS, GLOSSARY_NOTES);
const text = glossaryText(check, "青云录");
assert.ok(text.startsWith("《青云录》术语表\n"));
assert.ok(text.includes("共 8 个词条，已落地 7 个，未落地 1 个。"));
assert.ok(text.includes("- 沈青\u3010人物\u3011首现：第1章《相遇》；提及 2 次；别名：阿青、青哥"));
assert.ok(text.includes("- 林晚\u3010人物\u3011首现：第1章《相遇》；提及 1 次（空卡）"));
const unlandedSection = text.split("\u3010未落地\u3011")[1];
assert.ok(unlandedSection.includes("- 蓬莱岛\u3010世界观\u3011首现：未出现；提及 0 次（未落地）"));
assert.ok(text.includes("\u3010词条冲突\u3011"));
assert.ok(text.endsWith("\n"));
});

test("术语表文本容忍：terms 数组直传、无标题、空与非法入参", () => {
const check = glossaryCheck(GLOSSARY_CHAPTERS, GLOSSARY_NOTES);
const fromArray = glossaryText(check.terms);
assert.ok(fromArray.startsWith("术语表\n"));
assert.ok(!fromArray.includes("\u3010词条冲突\u3011")); // 数组入参无冲突信息
assert.equal(glossaryText(null), "术语表\n\n（暂无词条）\n");
assert.equal(glossaryText({ terms: []}, { title: "空书"}), "《空书》术语表\n\n（暂无词条）\n");
assert.ok(glossaryText("乱传").includes("暂无词条"));
});

/* ---------- inboxTools：灵感收件箱 ---------- */

test("收件箱清洗：丢空白/非法项、补 id 与时间、重复 id 加后缀、tag 保留", () => {
const list = normalizeInbox([
{ id: "a", text: " 第一条灵感 ", createdAt: 1000, tag: " 伏笔 "},
"字符串速记",
{ text: " "},
null,
42,
{ id: "a", text: "重复 id 的一条", createdAt: "2026-01-01T00:00:00Z"},
{ content: "用 content 字段的旧数据", createdAt: 2000}
], { now: 5000});
assert.equal(list.length, 4);
assert.deepEqual(list[0], { id: "a", text: "第一条灵感", createdAt: 1000, tag: "伏笔"});
assert.equal(list[1].text, "字符串速记");
assert.equal(list[1].createdAt, 5000);
assert.ok(list[1].id);
assert.equal(list[2].id, "a-2");
assert.equal(list[3].text, "用 content 字段的旧数据");
assert.deepEqual(normalizeInbox(null), []);
assert.deepEqual(normalizeInbox("乱传"), []);
});

test("收件箱增删：追加到末尾、空白不添加、按 id 删除", () => {
let inbox = addInboxItem([], "开局想法", { id: "i1", now: 1000, tag: "开局"});
assert.deepEqual(inbox, [{ id: "i1", text: "开局想法", createdAt: 1000, tag: "开局"}]);
inbox = addInboxItem(inbox, { text: "第二条", tag: "人物"}, { id: "i2", now: 2000});
assert.deepEqual(inbox.map((it) => it.id), ["i1", "i2"]);
// 空白文本不添加；重复 id 自动加后缀
assert.equal(addInboxItem(inbox, " ").length, 2);
const dup = addInboxItem(inbox, "撞 id", { id: "i1", now: 3000});
assert.equal(dup[2].id, "i1-2");
// 删除：命中删一条，未命中原样，非法 id 原样
assert.deepEqual(removeInboxItem(inbox, "i1").map((it) => it.id), ["i2"]);
assert.equal(removeInboxItem(inbox, "不存在").length, 2);
assert.equal(removeInboxItem(inbox, null).length, 2);
assert.deepEqual(removeInboxItem(null, "i1"), []);
});

test("收件箱排序：新→旧，同刻保持原顺序", () => {
const sorted = sortInbox([
{ id: "old", text: "旧", createdAt: 1000},
{ id: "new", text: "新", createdAt: 3000},
{ id: "mid1", text: "中一", createdAt: 2000},
{ id: "mid2", text: "中二", createdAt: 2000}
]);
assert.deepEqual(sorted.map((it) => it.id), ["new", "mid1", "mid2", "old"]);
assert.deepEqual(sortInbox(undefined), []);
});

test("速记转设定卡：默认灵感、首行作标题、全文作内容、类型可指定", () => {
const note = inboxToNote({ id: "i1", text: "# 镜湖秘境\n湖底有座倒悬的城。\n主角在此结丹。", createdAt: 1});
assert.deepEqual(note, {
type: "灵感",
title: "镜湖秘境",
content: "# 镜湖秘境\n湖底有座倒悬的城。\n主角在此结丹。"
});
assert.equal(inboxToNote("一条伏笔想法", "伏笔").type, "伏笔");
assert.equal(inboxToNote("一条想法", { type: "世界观"}).type, "世界观");
const long = inboxToNote("灵".repeat(50) + "\n正文");
assert.equal(long.title, "灵".repeat(30) + "…");
assert.equal(inboxToNote({ text: " "}), null);
assert.equal(inboxToNote(null), null);
assert.equal(inboxToNote(42), null);
});

test("inboxTools 与顶层导出是同一引用", () => {
assert.equal(inboxTools.normalizeInbox, normalizeInbox);
assert.equal(inboxTools.addInboxItem, addInboxItem);
assert.equal(inboxTools.removeInboxItem, removeInboxItem);
assert.equal(inboxTools.inboxToNote, inboxToNote);
assert.equal(inboxTools.sortInbox, sortInbox);
});

/* ---------- 通用：非法入参 / 入参不变 ---------- */

test("非法入参一律容忍不抛错", () => {
assert.deepEqual(recapText(null),
{ text: "", coveredChapters: 0, missingSummary: [], totalChapters: 0, chapters: []});
assert.equal(recapText("乱传", "乱传").totalChapters, 0);
assert.equal(recapText([null, 42, { title: "真章", summary: "有摘要"}]).coveredChapters, 1);
const ps = placeStats(null, null, null);
assert.deepEqual(ps.places, []);
assert.equal(ps.summary.mainStage, null);
const gc = glossaryCheck(undefined, "乱传", 42);
assert.deepEqual(gc.terms, []);
assert.deepEqual(gc.conflicts, []);
assert.equal(placeStats(PLACE_CHAPTERS, PLACE_NOTES, { absentThreshold: "x"}).summary.absentThreshold, 15);
});

test("纯函数不改入参（深冻结入参也不抛错）", () => {
const chapters = deepFreeze(JSON.parse(JSON.stringify(PLACE_CHAPTERS)));
const notes = deepFreeze(JSON.parse(JSON.stringify(PLACE_NOTES)));
const recapChapters = deepFreeze(JSON.parse(JSON.stringify(RECAP_CHAPTERS)));
const glossaryNotes = deepFreeze(JSON.parse(JSON.stringify(GLOSSARY_NOTES)));
const inbox = deepFreeze([{ id: "i1", text: "想法", createdAt: 1000}]);
const before = JSON.stringify({ chapters, notes, recapChapters, glossaryNotes, inbox});
recapText(recapChapters, { recentN: 2});
placeStats(chapters, notes);
glossaryCheck(chapters, glossaryNotes);
addInboxItem(inbox, "新想法", { now: 2000});
removeInboxItem(inbox, "i1");
sortInbox(inbox);
assert.equal(JSON.stringify({ chapters, notes, recapChapters, glossaryNotes, inbox}), before);
});
