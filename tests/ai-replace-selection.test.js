"use strict";
/* 创支柱回归：AI 润色/扩写/去 AI 腔是拿选中文字生成的，生成最长等
   3 分钟。此前结果只绑书/章不绑选区：等待期间作者点开别处、改选
   另一段、甚至改了原文，回来点「替换选中文字」会把当前选中的
   无关文字删掉换成润色结果，原选区反而留着。现生成时快照选区
   （起止+原文），替换时先核对：原选区原文还在就替换原处（选区
   丢了也能换），原选区已被改动则先弹窗确认、绝不静默错删；
   手改/粘贴的结果无快照，保持旧行为（替换当前选区）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

const TEXT = "开头。需要润色的旧句。结尾。";
const SEL = { start: 3, end: 10, text: "需要润色的旧句" };

test("aiReplaceTarget：原选区原文还在，选区丢了/移走了都替换原处", () => {
  assert.equal(typeof tools.aiReplaceTarget, "function");
  // 选区还在原处
  assert.equal(tools.aiReplaceTarget(SEL, TEXT, 3, 10), "original");
  // 点击别处选区丢失（光标在文末）
  assert.equal(tools.aiReplaceTarget(SEL, TEXT, TEXT.length, TEXT.length), "original");
  // 改选了另一段无关文字：不能删它，仍替换原处
  assert.equal(tools.aiReplaceTarget(SEL, TEXT, 11, 13), "original");
});

test("aiReplaceTarget：原选区已被改动返回 changed，不静默错删", () => {
  // 原文被改写
  assert.equal(tools.aiReplaceTarget(SEL, "开头。作者自己改的新句。结尾。", 11, 13), "changed");
  // 原文前插入文字导致位置漂移：原处对不上，按 changed 处理（宁可确认不误删）
  assert.equal(tools.aiReplaceTarget(SEL, "新开头。需要润色的旧句。结尾。", 0, 0), "changed");
  // 正文被删短、原范围越界
  assert.equal(tools.aiReplaceTarget(SEL, "开头。", 0, 2), "changed");
});

test("aiReplaceTarget：无快照（手改/粘贴/未选区生成）unbound，畸形输入不崩", () => {
  assert.equal(tools.aiReplaceTarget(null, TEXT, 0, 2), "unbound");
  assert.equal(tools.aiReplaceTarget(undefined, TEXT, 0, 2), "unbound");
  assert.equal(tools.aiReplaceTarget({}, TEXT, 0, 2), "unbound");
  assert.equal(tools.aiReplaceTarget({ start: 3, end: 3, text: "" }, TEXT, 0, 2), "unbound");
  assert.equal(tools.aiReplaceTarget({ start: "x", end: 10, text: SEL.text }, TEXT, 0, 2), "unbound");
  assert.equal(tools.aiReplaceTarget(SEL, null, 0, 0), "changed");
});

test("app 接线：生成时快照选区、替换前核对、原选区变化先确认", () => {
  assert.match(appSrc, /aiReplaceTarget/);
  // currentAiOrigin 带选区快照（起止+原文）
  assert.match(appSrc, /selection: selStart < selEnd \? \{ start: selStart, end: selEnd, text: editor\.value\.slice\(selStart, selEnd\) \} : null/);
  // 替换路径按核对结果走：original 换原处、changed 弹窗确认
  assert.match(appSrc, /aiReplaceTarget\(aiResultOrigin && aiResultOrigin\.selection, editor\.value, editor\.selectionStart, editor\.selectionEnd\)/);
  assert.match(appSrc, /原选区文字已变化/);
});

test("离线缓存版本升至 v61", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v62";/);
});
