"use strict";
/* 创支柱回归：AI 结果框里已有可用结果（上次生成/粘贴/手改）时，
   再次点「生成」若失败（Key 无效/限流/超时）或未配置接口，此前
   失败说明/引导文字直接覆盖结果框并写入按书暂存，上一次好结果
   静默丢失、无法恢复。现失败/引导不覆盖已有可用结果：结果框
   保留原文，失败原因改走结果框上方状态行明示；结果框为空或
   本就是失败/引导文字时保持旧行为（显示失败说明）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const indexSrc = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

test("aiPreserveResultOnFailure：已有可用结果时保留原文，不被失败说明覆盖", () => {
  assert.equal(typeof tools.aiPreserveResultOnFailure, "function");
  const prev = { text: "上一次续写的好结果。", kind: "ok" };
  const out = tools.aiPreserveResultOnFailure(prev, "生成失败：Key 无效", "error");
  assert.equal(out.preserved, true);
  assert.equal(out.text, "上一次续写的好结果。");
  assert.equal(out.kind, "ok");
  // 未配置引导同样不覆盖粘贴进来的结果
  const guide = tools.aiPreserveResultOnFailure(prev, "尚未配置 AI 接口……", "guide");
  assert.equal(guide.preserved, true);
  assert.equal(guide.text, prev.text);
});

test("aiPreserveResultOnFailure：无可用结果时显示失败说明（旧行为）", () => {
  for (const prev of [null, undefined, {}, { text: "", kind: "ok" }, { text: "  \n ", kind: "ok" }]) {
    const out = tools.aiPreserveResultOnFailure(prev, "生成失败：超时", "error");
    assert.equal(out.preserved, false);
    assert.equal(out.text, "生成失败：超时");
    assert.equal(out.kind, "error");
  }
});

test("aiPreserveResultOnFailure：上一条本就是失败/引导文字时用新说明替换", () => {
  const err = tools.aiPreserveResultOnFailure({ text: "生成失败：旧原因", kind: "error" }, "生成失败：新原因", "error");
  assert.equal(err.preserved, false);
  assert.equal(err.text, "生成失败：新原因");
  const guide = tools.aiPreserveResultOnFailure({ text: "尚未配置……", kind: "guide" }, "生成失败：限流", "error");
  assert.equal(guide.preserved, false);
  assert.equal(guide.kind, "error");
});

test("aiPreserveResultOnFailure：畸形输入不崩、原文逐字保留", () => {
  const prev = { text: "  带首尾空白的结果\n第二行  ", kind: "ok" };
  const out = tools.aiPreserveResultOnFailure(prev, null, undefined);
  assert.equal(out.preserved, true);
  assert.equal(out.text, prev.text);
  const bad = tools.aiPreserveResultOnFailure({ text: 123, kind: "ok" }, "生成失败", "error");
  assert.equal(bad.preserved, false);
  assert.equal(bad.text, "生成失败");
});

test("app 接线：生成前快照已有结果，失败/未配置走保留逻辑并明示状态行", () => {
  assert.match(appSrc, /aiPreserveResultOnFailure/);
  assert.match(indexSrc, /id="aiResultStatus"/);
  // runAi 捕获生成前暂存，失败与未配置两条路径都核对保留
  assert.match(appSrc, /const prevResult = origin && aiResultStash\[origin\.novelId\]/);
  assert.match(appSrc, /上一次结果已保留/);
});

test("离线缓存版本升至 v64", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
