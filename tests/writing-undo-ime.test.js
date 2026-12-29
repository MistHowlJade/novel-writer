"use strict";
/* 写支柱：撤销粒度与中文输入法（2026-12-27）
   真实缺陷：
   1. 连续打字（间隔 <800ms）撤销合并无总时长上限：一口气写十分钟，
      一次 Ctrl+Z 全没。history-tools 早支持 maxMergeDurationMs，app 没接。
   2. 拼音输入法组合中（composition）的字母串被当正文：进撤销栈
      （选词慢时撤销会恢复出拼音）、计入今日字数（拼音字母数 > 汉字数，
      今日目标系统性虚高约数倍）、随自动保存落盘。
   3. 段落/句末没有撤销边界：撤销粒度只靠停顿，写顺了停不下来就整段没。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const { createUndoStack } = require(path.join(DIR, "history-tools.js"));

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: ms => { t += ms; } };
}
const s = v => ({ value: v, selectionStart: v.length, selectionEnd: v.length });

test("撤销合并有总时长上限：一口气连打超过上限自动分步，一次撤销只退一段", () => {
  const c = clock();
  const stack = createUndoStack({ mergeWindowMs: 800, maxMergeDurationMs: 5000, now: c.now });
  stack.push(s(""), { type: "init" });
  // 每 400ms 打一个字，连打 30 秒（间隔始终 <800ms，旧行为会全合并成一步）
  let text = "";
  for (let i = 0; i < 75; i++) {
    c.advance(400);
    text += "字";
    stack.push(s(text), { type: "typing" });
  }
  const back = stack.undo();
  assert.ok(back, "应可撤销");
  assert.ok(back.value.length > 0, "一次撤销不能把 30 秒连打全删光，实际退到 " + back.value.length + " 字");
  assert.ok(text.length - back.value.length <= 20,
    "一次撤销最多退约一个合并窗口（5 秒≈13 字），实际退了 " + (text.length - back.value.length) + " 字");
});

test("breakAfter：句末/段末之后另起撤销步，撤销只退最后一句", () => {
  const c = clock();
  const stack = createUndoStack({ mergeWindowMs: 800, maxMergeDurationMs: 5000, now: c.now });
  stack.push(s(""), { type: "init" });
  c.advance(300); stack.push(s("第一句"), { type: "typing" });
  c.advance(300); stack.push(s("第一句。"), { type: "typing", breakAfter: true });
  c.advance(300); stack.push(s("第一句。第二句"), { type: "typing" });
  c.advance(300); stack.push(s("第一句。第二句。"), { type: "typing", breakAfter: true });
  assert.equal(stack.undo().value, "第一句。", "撤销应只退第二句");
  assert.equal(stack.undo().value, "", "再撤销退第一句");
  assert.equal(stack.redo().value, "第一句。");
  assert.equal(stack.redo().value, "第一句。第二句。");
});

test("breakAfter 在合并 push 上同样生效，且不影响普通合并", () => {
  const c = clock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: c.now });
  stack.push(s("甲"), { type: "init" });
  c.advance(200);
  const r1 = stack.push(s("甲乙"), { type: "typing" });
  c.advance(200);
  const r2 = stack.push(s("甲乙\n"), { type: "typing", breakAfter: true });
  assert.equal(r1.merged, false);
  assert.equal(r2.merged, true, "回车本身并入当前步");
  c.advance(200);
  const r3 = stack.push(s("甲乙\n丙"), { type: "typing" });
  assert.equal(r3.merged, false, "段落后第一字另起一步");
  assert.equal(stack.undo().value, "甲乙\n");
});

test("app：撤销栈接了合并总时长上限（不再一口气打字一次撤销全没）", () => {
  const m = app.match(/createUndoStack\(\{[^}]*\}\)/);
  assert.ok(m, "app.js 应创建撤销栈");
  assert.match(m[0], /maxMergeDurationMs\s*:\s*[1-9]\d*/, "必须传 maxMergeDurationMs 上限，实际: " + m[0]);
});

test("app：输入法组合中不进撤销栈、不计今日字数、不自动保存拼音", () => {
  const start = app.indexOf('$("#editor").oninput');
  assert.ok(start >= 0, "应有编辑器 oninput");
  const handler = app.slice(start, start + 1400);
  const guardAt = handler.search(/isComposing|editorComposing/);
  assert.ok(guardAt >= 0, "oninput 必须先判组合状态");
  assert.ok(guardAt < handler.indexOf("pushUndo"), "组合守卫必须在 pushUndo 之前");
  assert.ok(guardAt < handler.indexOf("touchChapter"), "组合守卫必须在 touchChapter（计字数/落盘）之前");
  assert.match(handler, /return/, "组合中应直接返回");
});

test("app：组合结束（选词上屏）后同步一次正文与撤销栈", () => {
  const start = app.indexOf('"compositionend"');
  assert.ok(start >= 0, "应监听 compositionend");
  const handler = app.slice(start, start + 900);
  assert.match(handler, /editorComposing\s*=\s*false/, "组合结束要清标志（兼容 Safari 先 input 后 compositionend）");
  assert.match(handler, /pushUndo|syncEditorAfterComposition|handleEditorInput/,
    "上屏后要把最终文本进撤销栈");
  assert.match(handler, /touchChapter|syncEditorAfterComposition|handleEditorInput/,
    "上屏后要落盘并计今日字数");
});

test("app：回车分段与句末标点是撤销边界", () => {
  const start = app.indexOf('$("#editor").oninput');
  const handler = app.slice(start, start + 1600);
  assert.match(handler, /breakAfter/, "oninput 应传 breakAfter");
  assert.match(handler, /insertParagraph|insertLineBreak|\\n/, "回车分段应触发边界");
  assert.match(handler, /。|！|？/, "句末标点应触发边界");
});

test("app：切后台/关页时组合中的文字仍落盘防丢（长组合不丢稿）", () => {
  const start = app.indexOf("const flushPendingSave");
  assert.ok(start >= 0);
  const flush = app.slice(start, start + 700);
  assert.match(flush, /editorComposing/, "flush 应考虑组合中状态，不能因没触发自动保存就丢组合文本");
});
