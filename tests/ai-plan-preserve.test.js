"use strict";
/* 创支柱回归：AI 章节计划生成最长等 3 分钟，此前生成返回时无条件
   覆盖 planPaste 与预览 items——等待期间作者粘贴外部计划、解析后
   手改标题/章纲/勾选，迟到的生成结果会把这些修改静默冲掉。
   现生成开始时快照草稿指纹，返回时若草稿已被改动且仍有内容，
   先弹窗让作者选保留自己的修改还是用新生成替换；未改动或草稿
   已清空时按旧行为直接填入。切书丢弃也要明示，不再静默。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../plan-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

const draft = (pasteText, items) => ({ pasteText, items });

test("planDraftChangedDuringGeneration：等待期间粘贴/手改后返回 true", () => {
  assert.equal(typeof tools.planDraftChangedDuringGeneration, "function");
  const before = draft("", []);
  assert.equal(tools.planDraftChangedDuringGeneration(before, draft("第1章 夜探 | 章纲：查账", [])), true);
  const parsed = draft("原文", [{ title: "夜探", outline: "查账", targetWords: 3000, selected: true }]);
  assert.equal(tools.planDraftChangedDuringGeneration(parsed,
    draft("原文", [{ title: "夜探王府", outline: "查账", targetWords: 3000, selected: true }])), true);
  assert.equal(tools.planDraftChangedDuringGeneration(parsed,
    draft("原文", [{ title: "夜探", outline: "查账", targetWords: 3000, selected: false }])), true);
  assert.equal(tools.planDraftChangedDuringGeneration(parsed,
    draft("原文", [{ title: "夜探", outline: "查账改", targetWords: 3000, selected: true }])), true);
});

test("planDraftChangedDuringGeneration：未改动返回 false（旧行为直接填入）", () => {
  const d = draft("原文", [{ title: "夜探", outline: "查账", targetWords: 3000, selected: true }]);
  assert.equal(tools.planDraftChangedDuringGeneration(d, draft("原文",
    [{ title: "夜探", outline: "查账", targetWords: 3000, selected: true }])), false);
  assert.equal(tools.planDraftChangedDuringGeneration(draft("", []), draft("", [])), false);
  // 目标字数数字/字符串等值不算改动
  assert.equal(tools.planDraftChangedDuringGeneration(d, draft("原文",
    [{ title: "夜探", outline: "查账", targetWords: "3000", selected: true }])), false);
});

test("planDraftChangedDuringGeneration：草稿已清空不拦截新生成", () => {
  const before = draft("旧计划", [{ title: "夜探", outline: "查账", targetWords: 3000, selected: true }]);
  assert.equal(tools.planDraftChangedDuringGeneration(before, draft("", [])), false);
  assert.equal(tools.planDraftChangedDuringGeneration(before, draft("  \n ", [])), false);
});

test("planDraftChangedDuringGeneration：畸形输入不抛错", () => {
  for (const bad of [null, undefined, 42, "x", { pasteText: 1, items: "no" }]) {
    assert.equal(typeof tools.planDraftChangedDuringGeneration(bad, draft("新粘贴", [])), "boolean");
    assert.equal(typeof tools.planDraftChangedDuringGeneration(draft("", []), bad), "boolean");
  }
});

test("app 接线：runPlanAi 快照草稿、改动时弹窗选择、切书明示丢弃", () => {
  assert.match(appSrc, /planDraftChangedDuringGeneration/);
  assert.match(appSrc, /保留我的修改/);
  assert.match(appSrc, /用新生成替换/);
  assert.match(appSrc, /已切书.*章节计划|章节计划.*已丢弃/);
});

test("离线缓存版本升至 v68", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
