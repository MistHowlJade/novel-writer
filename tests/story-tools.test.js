"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../story-tools.js");

const {
parseCharacterName,
extractCharacterMentions,
buildRelationshipGraph,
buildTimeline,
foreshadowCandidates,
matchForeshadows,
buildAiCheckPrompt,
DEFAULT_FORESHADOW_SIGNALS
} = tools;

function sampleNovel() {
return {
title: "雾桥",
genre: "悬疑",
intro: "林晚回到雾桥镇，追查十年前的失踪案。",
chapters: [
{
id: "c1", title: "第一章 归乡", status: "已发布",
content: "清晨，林晚站在雾桥上。林晚总觉得袖口里的铜镜似乎在发烫，他不知道这意味着什么。\n沈照远远看着林晚，没有上前。"
},
{
id: "c2", title: "第二章 夜访", status: "草稿",
content: "深夜，沈照敲响了林晚的门。三年前，沈照曾在这里失踪过一次。\n奇怪的是，门外只有一封没有署名的信。"
},
{
id: "c3", title: "第三章 铜镜", status: "草稿",
content: "第七天，铜镜再次发烫，林晚握紧袖口，终于想起沈照说过的话。"
}
],
notes: [
{ id: "n1", type: "人物", title: "主角 · 林晚", content: "女主，二十六岁，记者。"},
{ id: "n2", type: "人物", title: "沈照（男主）", content: "雾桥镇的守桥人。"},
{ id: "n3", type: "人物", title: "人物：顾青", content: "只在设定里出现的人。"},
{ id: "n4", type: "人物", title: "晚", content: "单字名应跳过。"},
{ id: "n5", type: "人物", title: "林晚的母亲", content: "无本名的亲属称谓应跳过。"},
{ id: "n6", type: "世界观", title: "雾桥镇", content: "常年有雾的小镇。"},
{ id: "n7", type: "大纲", title: "主线", content: "追查失踪案。"}
]
};
}

/* ---------- 名字清洗 ---------- */

test("parseCharacterName 清洗各种人物卡标题", () => {
assert.equal(parseCharacterName("主角 · 林晚"), "林晚");
assert.equal(parseCharacterName("林晚（女主）"), "林晚");
assert.equal(parseCharacterName("人物：沈照"), "沈照");
assert.equal(parseCharacterName("沈照：男主"), "沈照");
assert.equal(parseCharacterName("\u3010人物\u3011顾青"), "顾青");
assert.equal(parseCharacterName("女主林晚"), "林晚");
assert.equal(parseCharacterName("林晚-女主"), "林晚");
assert.equal(parseCharacterName("林晚的设定"), "林晚");
assert.equal(parseCharacterName("1. 林晚"), "林晚");
assert.equal(parseCharacterName("林晚晴"), "林晚晴");
});

test("parseCharacterName 清洗不出时返回 null（单字/泛称/亲属称谓）", () => {
assert.equal(parseCharacterName("晚"), null);
assert.equal(parseCharacterName("主角"), null);
assert.equal(parseCharacterName("未命名"), null);
assert.equal(parseCharacterName("林晚的母亲"), null);
assert.equal(parseCharacterName(""), null);
assert.equal(parseCharacterName(null), null);
});

/* ---------- 提及统计 ---------- */

test("extractCharacterMentions 统计次数、首末章并排序", () => {
const result = extractCharacterMentions(sampleNovel());
assert.deepEqual(result.map(r => r.name), ["林晚", "沈照", "顾青"]);

const lin = result[0];
assert.equal(lin.total, 5); // 第1章3次 + 第2章1次 + 第3章1次
assert.deepEqual(lin.perChapter, [3, 1, 1]);
assert.equal(lin.firstChapterIndex, 0);
assert.equal(lin.firstChapterTitle, "第一章 归乡");
assert.equal(lin.lastChapterIndex, 2);
assert.equal(lin.chaptersPresent, 3);
assert.deepEqual(lin.mentionsByChapter.map(m => m.count), [3, 1, 1]);

const shen = result[1];
assert.equal(shen.total, 4);
assert.deepEqual(shen.perChapter, [1, 2, 1]);

const gu = result[2]; // 只在设定卡、正文未出现
assert.equal(gu.total, 0);
assert.equal(gu.firstChapterIndex, null);
assert.equal(gu.lastChapterIndex, null);
});

test("extractCharacterMentions 跳过清单标注原因，且不统计非人物设定卡", () => {
const result = extractCharacterMentions(sampleNovel());
assert.equal(result.skipped.length, 2);
assert.deepEqual(result.skipped.map(s => s.noteTitle), ["晚", "林晚的母亲"]);
assert.ok(result.skipped.every(s => typeof s.reason === "string" && s.reason.length > 0));
assert.ok(!result.some(r => r.name === "雾桥镇")); // 世界观卡不算人物
});

test("extractCharacterMentions 长名优先，避免短名在长名中重复计数；同名设定卡合并", () => {
const novel = {
title: "x", chapters: [{ id: "c", title: "第一章", content: "林晚晴看着林晚，林晚晴笑了。"}],
notes: [
{ id: "a", type: "人物", title: "林晚", content: ""},
{ id: "b", type: "人物", title: "林晚晴", content: ""},
{ id: "c", type: "人物", title: "主角 · 林晚", content: "重复卡"}
]
};
const result = extractCharacterMentions(novel);
assert.equal(result.length, 2);
const byName = Object.fromEntries(result.map(r => [r.name, r]));
assert.equal(byName["林晚晴"].total, 2);
assert.equal(byName["林晚"].total, 1); // 不是 3
assert.deepEqual(byName["林晚"].noteIds, ["a", "c"]);
});

/* ---------- 关系图 ---------- */

test("buildRelationshipGraph 章节粒度共现权重", () => {
const graph = buildRelationshipGraph(sampleNovel());
assert.equal(graph.granularity, "chapter");
assert.deepEqual(graph.nodes.map(n => n.name), ["林晚", "沈照", "顾青"]);
assert.equal(graph.nodes[0].mentions, 5);
assert.equal(graph.edges.length, 1);
assert.deepEqual(
{ source: graph.edges[0].source, target: graph.edges[0].target, weight: graph.edges[0].weight},
{ source: "林晚", target: "沈照", weight: 3} // 三章都共同出现
);
});

test("buildRelationshipGraph 段落粒度与 minWeight / includeIsolated", () => {
const novel = sampleNovel();
const para = buildRelationshipGraph(novel, { granularity: "paragraph"});
// 第1章第2段、第2章第1段、第3章整段共现 = 3；第1章第1段只有林晚
assert.equal(para.edges[0].weight, 3);

const novel2 = {
title: "x",
chapters: [
{ id: "1", title: "一", content: "甲一和乙二同行。\n甲一独行。"},
{ id: "2", title: "二", content: "甲一遇见丙三。"}
],
notes: ["甲一", "乙二", "丙三", "丁四"].map((name, i) =>
({ id: String(i), type: "人物", title: name, content: ""}))
};
const g = buildRelationshipGraph(novel2, { granularity: "paragraph"});
assert.equal(g.edges.length, 2);
assert.ok(g.edges.every(e => e.weight === 1));
const filtered = buildRelationshipGraph(novel2, { minWeight: 2, includeIsolated: false});
assert.equal(filtered.edges.length, 0);
assert.equal(filtered.nodes.length, 0);
// 字符串参数简写
assert.equal(buildRelationshipGraph(novel2, "paragraph").granularity, "paragraph");
});

/* ---------- 时间线 ---------- */

test("buildTimeline 提取相对时间、时段与具体日期，按章节顺序", () => {
const novel = {
title: "x",
chapters: [
{ id: "1", title: "第一章", content: "清晨，他在三月十五日出发。三年前他也来过这里。三年后，他还会再来。"},
{ id: "2", title: "第二章", content: "第七天深夜，2024年的冬天格外冷。凌晨三点半，钟声响起。"}
],
notes: []
};
const timeline = buildTimeline(novel);
const exprs = timeline.map(t => t.timeExpr);
assert.deepEqual(exprs, ["清晨", "三月十五日", "三年前", "三年后", "第七天", "深夜", "2024年", "冬天", "凌晨三点半"]);
assert.equal(timeline[0].chapterIndex, 0);
assert.equal(timeline[0].chapterTitle, "第一章");
assert.equal(timeline[0].kind, "time-of-day");
assert.equal(timeline[1].kind, "date");
assert.ok(timeline[0].context.includes("清晨"));
assert.equal(timeline.truncated, false);
});

test("buildTimeline 相邻重复去重、limit 限量", () => {
const novel = {
title: "x",
chapters: [{ id: "1", title: "第一章", content: "清晨，清晨的雾还没散。到了中午，太阳出来了。清晨的约定他还记得。"}],
notes: []
};
const timeline = buildTimeline(novel);
assert.deepEqual(timeline.map(t => t.timeExpr), ["清晨", "中午", "清晨"]); // 相邻的第二个清晨被去重

const limited = buildTimeline(sampleNovel(), { limit: 2});
assert.equal(limited.length, 2);
assert.equal(limited.truncated, true);
});

/* ---------- 伏笔 ---------- */

test("foreshadowCandidates 命中默认信号词，支持自定义词表覆盖", () => {
const candidates = foreshadowCandidates(sampleNovel());
assert.ok(candidates.length >= 2);
const first = candidates[0];
assert.equal(first.chapterIndex, 0);
assert.ok(first.sentence.includes("铜镜"));
assert.ok(first.signals.includes("似乎"));
assert.ok(first.signals.includes("总觉得"));
assert.ok(candidates.some(c => c.signals.includes("奇怪的是")));
assert.ok(DEFAULT_FORESHADOW_SIGNALS.includes("命运"));

const custom = foreshadowCandidates(sampleNovel(), { signals: ["铜镜"]});
assert.ok(custom.length >= 1);
assert.ok(custom.every(c => c.signals.join() === "铜镜"));
});

test("matchForeshadows 启发式判断回收状态且不修改入参", () => {
const novel = sampleNovel();
const candidates = foreshadowCandidates(novel);
const matched = matchForeshadows(candidates, novel);
const copper = matched.find(c => c.sentence.includes("铜镜"));
assert.equal(copper.status, "possibly-resolved"); // 第3章铜镜/发烫/袖口重现
assert.equal(copper.matchedChapterIndex, 2);
assert.ok(copper.matchedKeywords.includes("铜镜"));
assert.equal(copper.heuristic, true);
assert.ok(copper.heuristicNote.includes("启发式"));

const letter = matched.find(c => c.sentence.includes("没有署名的信"));
assert.equal(letter.status, "open");
assert.equal(letter.matchedChapterIndex, null);

assert.equal(candidates[0].status, undefined); // 入参未被修改
});

/* ---------- AI 检查提示词 ---------- */

test("buildAiCheckPrompt 四种模式包含关键信息与条目输出要求", () => {
const novel = sampleNovel();
const expectations = {
"consistency": "一致性检查",
"summary": "全书摘要",
"plot-hole": "剧情漏洞检查",
"foreshadow": "伏笔回收检查"
};
for (const [mode, label] of Object.entries(expectations)) {
const prompt = buildAiCheckPrompt(novel, mode);
assert.ok(prompt.includes(label), mode);
assert.ok(prompt.includes("《雾桥》"), mode);
assert.ok(prompt.includes("追查十年前的失踪案"), mode); // 简介
assert.ok(prompt.includes("林晚"), mode); // 设定卡
assert.ok(prompt.includes("第一章 归乡"), mode); // 章节目录
assert.ok(prompt.includes("中文"), mode);
assert.ok(prompt.includes("修改建议"), mode);
    assert.ok(prompt.includes("\u3010设定卡\u3011"), mode);
assert.ok(prompt.length <= 12000, mode + " 默认不超 12000 字，实际 " + prompt.length);
}
// 模式专属自动分析段
assert.ok(buildAiCheckPrompt(novel, "consistency").includes("人物提及统计"));
assert.ok(buildAiCheckPrompt(novel, "plot-hole").includes("时间表达摘录"));
assert.ok(buildAiCheckPrompt(novel, "foreshadow").includes("疑似伏笔候选"));
// 中文别名
assert.ok(buildAiCheckPrompt(novel, "伏笔").includes("伏笔回收检查"));
assert.throws(() => buildAiCheckPrompt(novel, "nope"), /未知的 AI 检查模式/);
});

test("buildAiCheckPrompt 超长时截断且优先首章与最近章节", () => {
const chapters = [];
for (let i = 0; i < 30; i++) {
chapters.push({
id: "c" + i, title: "第" + (i + 1) + "章",
content: ("标记" + i + "。").padEnd(4, "字") + "正文内容".repeat(500) + "结尾标记" + i
});
}
const novel = {
title: "长篇", genre: "玄幻", intro: "简介".repeat(500),
chapters,
notes: Array.from({ length: 20}, (_, i) => ({
id: "n" + i, type: "人物", title: "人物" + i + "号角色甲乙", content: "设定".repeat(1000)
}))
};
const prompt = buildAiCheckPrompt(novel, "consistency", { maxLength: 4000});
assert.ok(prompt.length <= 4000, "实际 " + prompt.length);
assert.ok(prompt.includes("《长篇》"));
assert.ok(prompt.includes("标记0")); // 首章节选保留
assert.ok(prompt.includes("结尾标记29")); // 最近章节节选保留
assert.ok(!prompt.includes("标记15")); // 中间章节被省略
assert.ok(prompt.includes("修改建议")); // 输出要求保留

const tiny = buildAiCheckPrompt(novel, "summary", { maxLength: 600});
assert.ok(tiny.length <= 600, "实际 " + tiny.length);
assert.ok(tiny.includes("《长篇》"));
});

/* ---------- 空数据容错 ---------- */

test("空 novel / 缺字段不抛错", () => {
for (const novel of [null, undefined, {}, { chapters: null, notes: "x"}]) {
assert.deepEqual([...extractCharacterMentions(novel)], []);
assert.deepEqual(buildRelationshipGraph(novel).edges, []);
assert.deepEqual([...buildTimeline(novel)], []);
assert.deepEqual(foreshadowCandidates(novel), []);
assert.deepEqual(matchForeshadows(null, novel), []);
const prompt = buildAiCheckPrompt(novel, "consistency");
assert.ok(prompt.includes("未命名"));
assert.ok(prompt.length <= 12000);
}
});
