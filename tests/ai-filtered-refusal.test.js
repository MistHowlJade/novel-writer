"use strict";
/* 创支柱回归：AI 返回被内容过滤 / 模型拒绝 / HTTP 200 带 error 体时，
   此前 extractAiText 只认 finish_reason=length：过滤掉一半的正文会被当
   完整结果提示「生成完成」，拒绝与 200-error 只剩一句笼统的「没有返回
   文本」，测试连接甚至会把 200-error 报成连接成功。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

test("extractAiText：finish_reason=content_filter 明示 filtered，有正文也不冒充完整", () => {
  const partial = tools.extractAiText({ choices: [{ message: { content: "写到一半被拦" }, finish_reason: "content_filter" }] });
  assert.equal(partial.text, "写到一半被拦");
  assert.equal(partial.filtered, true);
  assert.equal(partial.truncated, false);
  const empty = tools.extractAiText({ choices: [{ message: { content: "" }, finish_reason: "content_filter" }] });
  assert.equal(empty.text, "");
  assert.equal(empty.filtered, true);
  const ok = tools.extractAiText({ choices: [{ message: { content: "正文" }, finish_reason: "stop" }] });
  assert.equal(ok.filtered, false);
});

test("extractAiText：message.refusal 原样带出，不当正文也不丢弃", () => {
  const out = tools.extractAiText({ choices: [{ message: { content: null, refusal: "  我无法生成这段内容。  " }, finish_reason: "stop" }] });
  assert.equal(out.text, "");
  assert.equal(out.refusal, "我无法生成这段内容。");
  const ok = tools.extractAiText({ choices: [{ message: { content: "正文" }, finish_reason: "stop" }] });
  assert.equal(ok.refusal, "");
});

test("extractAiText：HTTP 200 带 error 体时带出 apiError（message 优先、code 兜底）", () => {
  const a = tools.extractAiText({ error: { message: "content policy violation", code: "policy" } });
  assert.equal(a.text, "");
  assert.equal(a.apiError, "content policy violation");
  const b = tools.extractAiText({ error: { code: "quota_exceeded" } });
  assert.equal(b.apiError, "quota_exceeded");
  const c = tools.extractAiText({ error: "upstream unavailable" });
  assert.equal(c.apiError, "upstream unavailable");
  const ok = tools.extractAiText({ choices: [{ message: { content: "正文" }, finish_reason: "stop" }] });
  assert.equal(ok.apiError, "");
  assert.equal(tools.extractAiText(null).apiError, "");
  assert.equal(tools.extractAiText(null).filtered, false);
  assert.equal(tools.extractAiText(null).refusal, "");
});

test("app.js：空结果按 apiError/拒绝/过滤分别人话报错，三处调用方对过滤正文有提示", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  assert.ok(app.includes("out.apiError"), "fetchAiChatText 应处理 200-error 体");
  assert.ok(app.includes("out.refusal"), "fetchAiChatText 应处理模型拒绝");
  assert.ok(app.includes("out.filtered"), "应处理内容过滤");
  assert.match(app, /内容过滤/, "过滤提示须是中文人话");
  // AI 助手 / 章节计划 / AI 搭档三处都不能把过滤后的半截当完整结果
  const notes = app.split("aiIncompleteNote(").length - 1;
  assert.ok(notes >= 4, "aiIncompleteNote 定义 + 三处调用，实际 " + notes);
});

test("app.js：测试连接遇 200-error 体不报连接成功", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const idx = app.indexOf("testBtn.onclick");
  assert.ok(idx >= 0);
  const segment = app.slice(idx, idx + 2500);
  assert.ok(segment.includes("apiError"), "测试连接应检查响应体 error 字段");
});
