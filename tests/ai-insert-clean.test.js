"use strict";
/* 创支柱回归：AI 结果落正文此前走原文——代码围栏、「以下是续写」客套、
   结尾说明全进正文（解析为新章有净化、插入/追加/替换没有）；且生成失败
   或未配置的引导文字写进结果框后，点插入会把报错文字插进正文。
   现插入前净化（围栏/前言/结尾客套），失败/引导文本标记后拒绝插入，
   用户手动改动结果框后解除标记。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

test("cleanAiInsertText：剥代码围栏包裹与语言标记", () => {
  const out = tools.cleanAiInsertText("```markdown\n沈青推开门，江风扑面。\n\n他握紧了刀。\n```");
  assert.equal(out, "沈青推开门，江风扑面。\n\n他握紧了刀。");
});

test("cleanAiInsertText：剥前言客套、正文标签与结尾说明", () => {
  const out = tools.cleanAiInsertText(
    "好的，以下是为你续写的内容：\n\n【正文】\n沈青推开门。\n\n他握紧了刀。\n\n---\n希望你喜欢这段续写，如果需要调整请告诉我。");
  assert.equal(out, "沈青推开门。\n\n他握紧了刀。");
});

test("cleanAiInsertText：正常正文逐字保留（好的开头、场景分隔、对话）", () => {
  const prose = "好的，他点了点头。\n\n「走吧。」\n\n***\n\n夜色压下来。";
  assert.equal(tools.cleanAiInsertText(prose), prose);
});

test("cleanAiInsertText：大纲/起名类列表与标题不被净化吃掉", () => {
  const outline = "## 本章大纲\n\n1. 目标：潜入码头\n2. 冲突：巡逻队盘查\n3. 结尾钩子：货箱里传来敲击声";
  assert.equal(tools.cleanAiInsertText(outline), outline);
});

test("cleanAiInsertText：空/纯客套返回空串，畸形输入不崩", () => {
  assert.equal(tools.cleanAiInsertText(""), "");
  assert.equal(tools.cleanAiInsertText(null), "");
  assert.equal(tools.cleanAiInsertText(undefined), "");
  assert.equal(tools.cleanAiInsertText("好的，以下是续写内容："), "");
});

test("app 接线：插入走净化，失败/引导文本标记后拒绝插入与解析为新章", () => {
  assert.match(appSrc, /cleanAiInsertText/);
  assert.match(appSrc, /function setAiResult\(/);
  assert.match(appSrc, /aiResultBlocked\(\)/);
  // 失败/引导经 applyAiFailureResult 落框（已有好结果时保留不覆盖，
  // 无好结果时 setAiResult 标明 guide/error 拒绝插入）；成功标 ok
  assert.match(appSrc, /applyAiFailureResult\(prevResult, origin,[\s\S]*?"guide"\)/);
  assert.match(appSrc, /applyAiFailureResult\(prevResult, origin,[\s\S]*?"error"\)/);
  assert.match(appSrc, /setAiResult\(decision\.text, decision\.kind, origin\)/);
  assert.match(appSrc, /setAiResult\(out\.text, "ok", origin\)/);
  // 用户手动改结果框解除标记
  assert.match(appSrc, /#aiResult"\)\.addEventListener\("input"/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
