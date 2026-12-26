"use strict";
/* 创支柱回归：真实 AI 生成路径（AI 助手 / 章节计划 / AI 搭档）此前与
   「测试连接」不一致——原始英文报错、无超时永久卡「生成中」、Base URL
   已带 /chat/completions 时重复拼接、content 为数组时 .trim() 崩溃、
   finish_reason=length 截断无提示。纯函数在 ai-tools.js，app.js 三处共用。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

test("aiChatUrl：普通 Base URL 拼接端点，已带完整端点不重复拼", () => {
  assert.equal(tools.aiChatUrl("https://api.example.com/v1"),
    "https://api.example.com/v1/chat/completions");
  assert.equal(tools.aiChatUrl("https://api.example.com/v1/"),
    "https://api.example.com/v1/chat/completions");
  assert.equal(tools.aiChatUrl("https://api.example.com/v1/chat/completions"),
    "https://api.example.com/v1/chat/completions");
  assert.equal(tools.aiChatUrl("  https://api.example.com/v1/chat/completions/  "),
    "https://api.example.com/v1/chat/completions");
  assert.equal(tools.aiChatUrl(""), "");
  assert.equal(tools.aiChatUrl(null), "");
});

test("extractAiText：字符串 content 正常提取并报告截断", () => {
  const ok = tools.extractAiText({ choices: [{ message: { content: "  正文  " }, finish_reason: "stop" }] });
  assert.equal(ok.text, "正文");
  assert.equal(ok.truncated, false);
  const cut = tools.extractAiText({ choices: [{ message: { content: "写了一半" }, finish_reason: "length" }] });
  assert.equal(cut.text, "写了一半");
  assert.equal(cut.truncated, true);
});

test("extractAiText：数组 content（多段 parts）不崩溃、只拼文本段", () => {
  const out = tools.extractAiText({ choices: [{ message: { content: [
    { type: "text", text: "第一段" },
    { type: "image_url", image_url: { url: "x" } },
    { type: "text", text: "第二段" },
    "第三段",
    null,
  ] }, finish_reason: "stop" }] });
  assert.equal(out.text, "第一段第二段第三段");
});

test("extractAiText：只有思考过程时明示 reasoningOnly，不拿思考当正文", () => {
  const out = tools.extractAiText({ choices: [{ message: { content: "", reasoning_content: "先想想……" } }] });
  assert.equal(out.text, "");
  assert.equal(out.reasoningOnly, true);
  const empty = tools.extractAiText({ choices: [] });
  assert.equal(empty.text, "");
  assert.equal(empty.reasoningOnly, false);
  assert.equal(tools.extractAiText(null).text, "");
  assert.equal(tools.extractAiText("junk").text, "");
});

test("classifyAiError：超时中断（AbortError）与 402 额度不足有人话分类", () => {
  const abort = new Error("The operation was aborted");
  abort.name = "AbortError";
  assert.equal(tools.classifyAiError(abort).code, "timeout");
  assert.equal(tools.classifyAiError({ status: 402, message: "insufficient balance" }).code, "rate_limit");
});

test("formatAiError：人话标题+建议，原始信息打码不回显 Key", () => {
  const fakeKey = "sk-" + "a".repeat(24);
  const s = tools.formatAiError({ status: 401, message: "bad key " + fakeKey });
  assert.match(s, /Key 无效或无权限/);
  assert.ok(!s.includes(fakeKey), "不得回显 Key");
  assert.match(tools.formatAiError({ status: 429, message: "" }), /限流或额度/);
});

test("AI_REQUEST_TIMEOUT_MS 为有限正数（生成不能无限挂起）", () => {
  assert.ok(Number.isFinite(tools.AI_REQUEST_TIMEOUT_MS));
  assert.ok(tools.AI_REQUEST_TIMEOUT_MS >= 30000 && tools.AI_REQUEST_TIMEOUT_MS <= 600000);
});

test("app.js 三条生成路径共用 fetchAiChatText，不再各自裸 fetch 拼端点", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  assert.ok(app.includes("async function fetchAiChatText"), "应有共享生成请求函数");
  assert.ok(app.includes("AbortController"), "生成请求应带超时中断");
  const handBuilt = app.split('state.ai.baseUrl.replace(/\\/+$/, "") + "/chat/completions"').length - 1;
  assert.ok(handBuilt <= 1,
    "手拼端点至多保留在共享函数的模块缺失兜底里，实际 " + handBuilt);
  const uses = app.split("fetchAiChatText(").length - 1;
  assert.ok(uses >= 4, "定义 + 三处调用，实际 " + uses);
  assert.ok(!app.includes("接口返回 ${res.status}"), "不得再把原始英文报错直接给用户");
});
