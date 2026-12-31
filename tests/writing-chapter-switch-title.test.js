"use strict";
/* 写支柱：切章时标题框必须同步新章标题（2026-12-31）
   真实缺陷：renderEditor 同步正文/章纲/摘要都带 chapterSwitched 强制
   条件，唯独章节标题只判「标题框没聚焦才同步」。在标题框里按
   Alt+↓ 切章、或 Ctrl+Enter 新建章时焦点还在标题框，标题框里留的
   是上一章标题；之后在标题框或正文里一打字，touchChapter 把标题框
   的旧标题写进新章，静默覆盖新章标题（两章同名、原标题丢失）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");

function renderEditorBody() {
  const start = app.indexOf("function renderEditor()");
  assert.ok(start >= 0, "应有 renderEditor");
  const end = app.indexOf("\nfunction ", start + 10);
  return app.slice(start, end > start ? end : start + 6000);
}

test("app：切章时即使标题框聚焦也强制同步新章标题（不把上一章标题带进新章）", () => {
  const body = renderEditorBody();
  const m = body.match(/if\s*\((.*)\)\s*\$\("#chapterTitle"\)\.value\s*=\s*chapter\.title/);
  assert.ok(m, "renderEditor 应有标题框同步语句");
  assert.match(m[1], /chapterSwitched/,
    "标题同步条件必须含 chapterSwitched（切章强制同步），实际条件: " + m[1]);
});

test("app：正文/章纲/摘要切章强制同步不回退", () => {
  const body = renderEditorBody();
  assert.match(body, /chapterSwitched \|\| document\.activeElement !== \$\("#editor"\)/,
    "正文切章应强制同步");
  assert.match(body, /outlineEl && \(chapterSwitched/,
    "章纲切章应强制同步");
  assert.match(body, /summaryEl && \(chapterSwitched/,
    "摘要切章应强制同步");
});

test("离线缓存版本升至 v60", () => {
  assert.match(sw, /const CACHE = "mojian-novel-writer-v63";/);
});
