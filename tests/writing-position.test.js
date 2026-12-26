"use strict";
/* 写支柱：每章光标/滚动位置记忆（2026-12-26）
   切章、切书、刷新后回到上次写到的位置；位置变化不冒充内容修改
   （不 bump updatedAt，避免污染同步 newer-wins 与书架排序）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const { normalizeEditorPosition } = require(path.join(DIR, "history-tools.js"));

test("normalizeEditorPosition：无记录/畸形记录返回 null（保持旧行为：章首）", () => {
  assert.equal(typeof normalizeEditorPosition, "function");
  assert.equal(normalizeEditorPosition(null, 100), null);
  assert.equal(normalizeEditorPosition(undefined, 100), null);
  assert.equal(normalizeEditorPosition({}, 100), null);
  assert.equal(normalizeEditorPosition({ cursorPos: "abc", scrollTop: NaN }, 100), null);
  assert.equal(normalizeEditorPosition({ cursorPos: -5 }, 100), null);
  assert.equal(normalizeEditorPosition("x", 100), null);
});

test("normalizeEditorPosition：合法位置原样保留，章首 0 是合法记录", () => {
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 0, scrollTop: 0 }, 100), { cursor: 0, scroll: 0 });
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 42, scrollTop: 300 }, 100), { cursor: 42, scroll: 300 });
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 42.9, scrollTop: 300.5 }, 100), { cursor: 42, scroll: 300.5 });
});

test("normalizeEditorPosition：正文被同步/导入改短时光标钳制到文末，不越界", () => {
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 9999, scrollTop: 5000 }, 100), { cursor: 100, scroll: 5000 });
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 10, scrollTop: -20 }, 100), { cursor: 10, scroll: 0 });
  assert.deepEqual(normalizeEditorPosition({ cursorPos: 10 }, 0), { cursor: 0, scroll: 0 });
  // 只有滚动记录、没有光标记录时光标回章首但滚动保留
  assert.deepEqual(normalizeEditorPosition({ scrollTop: 240 }, 100), { cursor: 0, scroll: 240 });
});

function fnBody(src, name) {
  const start = src.indexOf("function " + name);
  assert.ok(start >= 0, "app.js 应有 function " + name);
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("函数体未闭合: " + name);
}

test("app：切章前捕获旧章位置、切章后恢复新章位置（renderEditor 中央处理）", () => {
  const body = fnBody(app, "renderEditor");
  assert.match(body, /chapterSwitched/);
  assert.match(body, /captureEditorPosition\(\)/);
  assert.match(body, /restoreEditorPosition\(chapter\)/);
  // 捕获必须发生在覆盖编辑器正文之前，恢复必须在正文同步之后
  assert.ok(body.indexOf("captureEditorPosition()") < body.indexOf('$("#editor").value = chapter.content'),
    "捕获应在覆盖正文之前");
  assert.ok(body.indexOf("restoreEditorPosition(chapter)") > body.indexOf('$("#editor").value = chapter.content'),
    "恢复应在正文同步之后");
});

test("app：恢复位置不抢焦点（手机不弹键盘）、不改内容", () => {
  const body = fnBody(app, "restoreEditorPosition");
  assert.doesNotMatch(body, /\.focus\(\)/);
  assert.match(body, /setSelectionRange|selectionStart\s*=/);
  assert.match(body, /scrollTop\s*=/);
  assert.doesNotMatch(body, /updatedAt/);
});

test("app：捕获位置不 bump updatedAt（不冒充内容修改、不扰动同步）", () => {
  const body = fnBody(app, "captureEditorPosition");
  assert.doesNotMatch(body, /updatedAt\s*=/);
  assert.match(body, /cursorPos/);
  assert.match(body, /scrollTop/);
});

test("app：打字、移光标、滚动、切后台/关页都捕获位置", () => {
  assert.match(fnBody(app, "touchChapter"), /captureEditorPosition\(\)/);
  assert.match(app, /selectionchange[\s\S]{0,400}captureEditorPosition/);
  assert.match(app, /addEventListener\("scroll"[\s\S]{0,300}captureEditorPosition/);
  const flush = app.slice(app.indexOf("const flushPendingSave"), app.indexOf("const flushPendingSave") + 600);
  assert.match(flush, /captureEditorPosition\(\)/);
  assert.match(flush, /positionDirty/);
});

test("app：旧数据/同步来的畸形位置字段在清洗时被规范化", () => {
  const body = fnBody(app, "sanitizeNovels");
  assert.match(body, /cursorPos/);
  assert.match(body, /scrollTop/);
});
