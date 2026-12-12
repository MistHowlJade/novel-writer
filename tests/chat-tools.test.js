"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../chat-tools.js");
const {
createConversation, addMessage, serializeConversation, parseConversation,
conversationStats, estimateTokens, buildChatSystemPrompt, buildChatRequest,
extractSuggestions, conversationTitleFromMessages,
} = tools;

const NOVEL = {
id: "novel-1",
title: "雾海长灯",
genre: "玄幻",
intro: "守灯人林晚在雾海里打捞沉船记忆，寻找失踪的师父。",
notes: [
{ id: "n1", type: "人物", title: "林晚", content: "冷静的守灯人，怕水，左手有旧伤。"},
{ id: "n2", type: "世界观", title: "雾海", content: "雾气会吞噬记忆，灯塔的光能短暂驱散。"},
{ id: "n3", type: "伏笔", title: "玉佩裂纹", content: "每逢月圆扩大一分，与师父失踪有关。"},
{ id: "n4", type: "大纲", title: "第一卷", content: "入雾海，遇沈舟，灯塔熄灭。"},
],
chapters: [
{ id: "c1", title: "雾起", content: "林晚第一次点亮长灯，雾里传来师父的声音。"},
{ id: "c2", title: "沉船", content: "……", summary: "林晚潜入沉船，捞起一块刻字的船板。"},
{ id: "c3", title: "熄灯", content: "长灯忽然熄灭，沈舟在黑暗里握住了她的手腕。"},
],
};

/* ---------- createConversation / addMessage ---------- */

test("createConversation 默认标题与字段，注入 now 可复现", () => {
const conv = createConversation("novel-1", null, 1700000000000);
assert.equal(conv.novelId, "novel-1");
assert.equal(conv.title, "新对话");
assert.deepEqual(conv.messages, []);
assert.equal(conv.createdAt, 1700000000000);
assert.equal(conv.updatedAt, 1700000000000);
assert.ok(conv.id.startsWith("conv-"));
const titled = createConversation("novel-1", "聊聊结局", 1700000000000);
assert.equal(titled.title, "聊聊结局");
assert.notEqual(titled.id, conv.id); // 同一毫秒靠序号区分，不依赖随机
});

test("addMessage 追加消息、更新时间、首条用户消息自动标题", () => {
const conv = createConversation("novel-1", null, 1000);
const m1 = addMessage(conv, "user", "帮我想想第三章怎么收尾", 2000);
assert.equal(m1.role, "user");
assert.equal(m1.createdAt, 2000);
assert.ok(m1.id.startsWith("msg-"));
assert.equal(conv.title, "帮我想想第三章怎么收尾");
const m2 = addMessage(conv, "assistant", "可以让长灯熄灭作钩子。", 3000);
assert.notEqual(m1.id, m2.id);
assert.equal(conv.messages.length, 2);
assert.equal(conv.updatedAt, 3000);
// 已有自定义标题时不覆盖
const conv2 = createConversation("novel-1", "我的标题", 1000);
addMessage(conv2, "user", "你好", 2000);
assert.equal(conv2.title, "我的标题");
});

test("addMessage 非法 role/空内容返回 null 且不改动", () => {
const conv = createConversation("novel-1", null, 1000);
assert.equal(addMessage(conv, "tool", "x", 2000), null);
assert.equal(addMessage(conv, "user", " ", 2000), null);
assert.equal(addMessage(null, "user", "x", 2000), null);
assert.equal(conv.messages.length, 0);
});

/* ---------- 序列化往返 ---------- */

test("serialize/parse 往返一致，恢复后继续加消息 id 不撞", () => {
const conv = createConversation("novel-1", null, 1000);
addMessage(conv, "user", "第一问", 2000);
addMessage(conv, "assistant", "第一答", 3000);
const json = serializeConversation(conv);
assert.equal(typeof json, "string");
const restored = parseConversation(json);
assert.deepEqual(restored, conv);
const m = addMessage(restored, "user", "第二问", 3000); // 与上一条同一毫秒
const ids = restored.messages.map(x => x.id);
assert.equal(new Set(ids).size, ids.length);
assert.ok(m.id);
// 也接受直接传对象
assert.deepEqual(parseConversation(JSON.parse(json)), conv);
});

test("parseConversation 非法输入返回 null", () => {
assert.equal(parseConversation(""), null);
assert.equal(parseConversation("不是 JSON"), null);
assert.equal(parseConversation(null), null);
assert.equal(parseConversation(42), null);
assert.equal(parseConversation({ id: "x"}), null);
const conv = createConversation("novel-1", null, 1000);
addMessage(conv, "user", "问", 2000);
const bad = JSON.parse(serializeConversation(conv));
bad.messages[0].role = "hacker";
assert.equal(parseConversation(bad), null);
const dup = JSON.parse(serializeConversation(conv));
dup.messages.push({...dup.messages[0]});
assert.equal(parseConversation(dup), null); // id 重复
assert.equal(serializeConversation({ hello: 1}), null);
assert.equal(serializeConversation(null), null);
});

/* ---------- conversationStats / estimateTokens ---------- */

test("estimateTokens 口径：中文约 1 字 1 token，英文约 4 字符 1 token", () => {
assert.equal(estimateTokens(""), 0);
assert.equal(estimateTokens("你好世界"), 4);
assert.equal(estimateTokens("abcd"), 1);
assert.equal(estimateTokens("你好 abcd"), 3);
assert.ok(estimateTokens("长".repeat(100)) > estimateTokens("a".repeat(100)));
});

test("conversationStats 轮次、字数与 token", () => {
const conv = createConversation("novel-1", null, 1000);
addMessage(conv, "system", "系统", 1000);
addMessage(conv, "user", "你好呀", 2000);
addMessage(conv, "assistant", "你好，有什么想聊的？", 3000);
addMessage(conv, "user", "聊结局", 4000);
const s = conversationStats(conv);
assert.equal(s.messageCount, 4);
assert.equal(s.userCount, 2);
assert.equal(s.assistantCount, 1);
assert.equal(s.systemCount, 1);
assert.equal(s.rounds, 2);
assert.equal(s.completedRounds, 1);
assert.equal(s.userChars, 6);
assert.ok(s.wordCount > 0 && s.wordCount <= s.totalChars);
assert.ok(s.estimatedTokens > s.wordCount); // 含每条消息结构开销
assert.deepEqual(conversationStats(null).messageCount, 0);
});

/* ---------- buildChatSystemPrompt ---------- */

test("系统提示词含人设、简介、设定卡、最近章节与风格要求", () => {
const prompt = buildChatSystemPrompt(NOVEL);
assert.match(prompt, /写作搭档/);
assert.match(prompt, /雾海长灯/);
assert.match(prompt, /守灯人林晚在雾海里打捞沉船记忆/); // 简介
assert.match(prompt, /【人物设定卡】/);
assert.match(prompt, /林晚：冷静的守灯人/);
assert.match(prompt, /【世界观设定卡】/);
assert.match(prompt, /【伏笔设定卡】/);
assert.match(prompt, /玉佩裂纹/);
assert.match(prompt, /【最近章节】/);
assert.match(prompt, /第2章《沉船》摘要：林晚潜入沉船/); // 有摘要用摘要
assert.match(prompt, /第3章《熄灯》正文节选：/); // 无摘要用正文节选
assert.match(prompt, /中文/);
assert.match(prompt, /可执行/);
assert.match(prompt, /不擅自更改/);
});

test("系统提示词不超长度上限，截断时保留风格要求", () => {
const big = {
...NOVEL,
notes: Array.from({ length: 80}, (_, i) => ({
id: "n" + i, type: "人物", title: "人物" + i, content: "设定内容".repeat(100),
})),
chapters: Array.from({ length: 20}, (_, i) => ({
id: "c" + i, title: "第" + i + "章", content: "正文".repeat(500),
})),
};
const prompt = buildChatSystemPrompt(big, { maxChars: 2000});
assert.ok(prompt.length <= 2000, "实际长度 " + prompt.length);
assert.match(prompt, /回答风格要求/); // 尾部不被截掉
assert.match(prompt, /已截断/);
const tiny = buildChatSystemPrompt(big, { maxChars: 150});
assert.ok(tiny.length <= 150);
// 空作品也不报错
assert.match(buildChatSystemPrompt(null), /写作搭档/);
assert.match(buildChatSystemPrompt({}), /未命名作品/);
});

/* ---------- buildChatRequest ---------- */

test("buildChatRequest 组装 OpenAI 兼容请求体", () => {
const conv = createConversation("novel-1", null, 1000);
addMessage(conv, "user", "第三章怎么收尾？", 2000);
addMessage(conv, "assistant", "让长灯熄灭。", 3000);
addMessage(conv, "user", "具体点", 4000);
const { body, estimatedTokens, droppedCount} = buildChatRequest(conv, NOVEL, {
model: "test-model", temperature: 0.5, maxTokens: 800,
});
assert.equal(body.model, "test-model");
assert.equal(body.temperature, 0.5);
assert.equal(body.max_tokens, 800);
assert.equal(body.messages[0].role, "system");
assert.match(body.messages[0].content, /雾海长灯/);
assert.deepEqual(body.messages.slice(1).map(m => m.role), ["user", "assistant", "user"]);
assert.equal(body.messages[3].content, "具体点");
assert.equal(droppedCount, 0);
assert.ok(estimatedTokens > 0);
// 默认值与 temperature 钳制
const dflt = buildChatRequest(conv, NOVEL, { temperature: 99});
assert.equal(dflt.body.temperature, 2);
assert.ok(dflt.body.model.length > 0);
assert.equal("max_tokens" in dflt.body, false);
});

test("历史过长时裁剪：保 system 与最近轮次，droppedCount 正确", () => {
const conv = createConversation("novel-1", null, 1000);
for (let i = 0; i < 20; i++) {
addMessage(conv, i % 2? "assistant": "user", "第" + i + "条" + "聊".repeat(200), 2000 + i);
}
const { body, estimatedTokens, droppedCount} = buildChatRequest(conv, NOVEL, {
model: "m", contextTokenLimit: 1200,
});
assert.equal(body.messages[0].role, "system"); // system 永不裁
assert.match(body.messages[0].content, /写作搭档/);
assert.ok(droppedCount > 0);
assert.equal(body.messages.length - 1 + droppedCount, 20);
// 保留的是最近的连续后缀
assert.match(body.messages[body.messages.length - 1].content, /^第19条/);
assert.ok(estimatedTokens <= 1200, "估算 " + estimatedTokens);
// maxTokens 预留会进一步收紧预算
const reserved = buildChatRequest(conv, NOVEL, {
model: "m", contextTokenLimit: 1200, maxTokens: 600,
});
assert.ok(reserved.droppedCount > droppedCount); // 预留输出后裁得更多（system 本身不裁）
});

test("单条超长消息也至少保留最后一条；历史 system 不被裁", () => {
const conv = createConversation("novel-1", null, 1000);
addMessage(conv, "system", "作者的额外要求：少用形容词。", 1500);
addMessage(conv, "user", "旧问题" + "啊".repeat(500), 2000);
addMessage(conv, "user", "新问题" + "啊".repeat(500), 3000);
const { body, droppedCount} = buildChatRequest(conv, NOVEL, {
model: "m", contextTokenLimit: 300,
});
assert.equal(body.messages[0].role, "system");
assert.equal(body.messages[1].content, "作者的额外要求：少用形容词。");
assert.match(body.messages[body.messages.length - 1].content, /^新问题/);
assert.equal(droppedCount, 1);
// 自定义 systemPrompt 覆盖自动生成
const custom = buildChatRequest(conv, NOVEL, { systemPrompt: "自定义系统词"});
assert.equal(custom.body.messages[0].content, "自定义系统词");
});

/* ---------- extractSuggestions ---------- */

test("extractSuggestions 识别标记行并归一类型", () => {
const text = [
"我建议这样补：",
"人物：沈舟——表面吊儿郎当的摆渡人，其实在找姐姐。",
"设定：灵气潮汐——每十年涨潮一次，雾海随之扩大。",
"- 伏笔：船板刻字：与林晚左手的旧伤形状一致。",
"【世界观】灯塔守则：灯灭超过一刻，守灯人会被雾记住。",
"这就是我的想法。",
].join("\n");
const got = extractSuggestions(text);
assert.deepEqual(got.map(g => g.type), ["人物", "世界观", "伏笔", "世界观"]);
assert.equal(got[0].title, "沈舟");
assert.match(got[0].content, /摆渡人/);
assert.equal(got[1].title, "灵气潮汐"); // 设定→世界观
assert.equal(got[2].title, "船板刻字");
assert.equal(got[3].title, "灯塔守则");
});

test("extractSuggestions 识别分组小标题下的编号列表与缩进续行", () => {
const text = [
"可以埋这几个伏笔：",
"伏笔建议：",
"1. 长灯的影子——影子比灯慢半拍，暗示雾里有东西在模仿。",
" 回收时让影子先一步熄灭。",
"2. 沈舟的铜钱——从不离身，背面刻着林晚师父的名字。",
"",
"人物建议：",
"1）阿雾：雾里长大的孩子，不会说谎。",
"以上供参考。",
].join("\n");
const got = extractSuggestions(text);
assert.equal(got.length, 3);
assert.deepEqual(got.map(g => g.type), ["伏笔", "伏笔", "人物"]);
assert.equal(got[0].title, "长灯的影子");
assert.match(got[0].content, /回收时让影子先一步熄灭/); // 续行并入
assert.equal(got[2].title, "阿雾");
});

test("extractSuggestions 无标记返回空，去重", () => {
assert.deepEqual(extractSuggestions("这一章写得不错，节奏再紧一点就好。"), []);
assert.deepEqual(extractSuggestions(""), []);
assert.deepEqual(extractSuggestions(null), []);
const dup = extractSuggestions("人物：林晚——守灯人。\n人物：林晚——还是守灯人。");
assert.equal(dup.length, 1);
});

/* ---------- conversationTitleFromMessages ---------- */

test("conversationTitleFromMessages 取首条用户消息并截断", () => {
assert.equal(conversationTitleFromMessages([
{ role: "assistant", content: "你好"},
{ role: "user", content: "帮我想结局"},
{ role: "user", content: "再想一个"},
]), "帮我想结局");
const long = conversationTitleFromMessages([
{ role: "user", content: "这是一个非常非常长的用户问题用来测试标题截断功能是否正常工作"},
]);
assert.ok(long.length <= 25 && long.endsWith("…"));
assert.equal(conversationTitleFromMessages([]), "新对话");
assert.equal(conversationTitleFromMessages([{ role: "assistant", content: "hi"}]), "新对话");
assert.equal(conversationTitleFromMessages([
{ role: "user", content: " **第三章**\n 怎么收尾？ "},
]), "第三章 怎么收尾？");
});
