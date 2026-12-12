"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUndoStack, diffSummary, shouldAutoSnapshot, DEFAULTS } = require("../history-tools.js");

// 假时钟：手动推进，绝不真实等待。
function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    set: (ms) => { t = ms; },
  };
}
const s = (value, sel = value.length) => ({ value, selectionStart: sel, selectionEnd: sel });

/* ---------- createUndoStack：基本撤销/重做 ---------- */

test("空栈：undo/redo 返回 null，canUndo/canRedo 为 false", () => {
  const stack = createUndoStack();
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, false);
  assert.equal(stack.current, null);
  assert.equal(stack.undo(), null);
  assert.equal(stack.redo(), null);
  assert.deepEqual(stack.getState(), {
    depth: 0, index: -1, undoDepth: 0, redoDepth: 0,
    canUndo: false, canRedo: false,
    limit: 100, mergeWindowMs: 800,
    lastType: null, lastPushTime: null, current: null,
  });
});

test("撤销/重做往返：push 初始状态后逐步回退再前进", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ now: clock.now });
  stack.push(s(""), { type: "init" });
  assert.equal(stack.canUndo, false); // 只有初始状态，无可撤销
  clock.advance(1000);
  stack.push(s("你"), { type: "paste" });
  clock.advance(1000);
  stack.push(s("你好"), { type: "paste" });
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);

  assert.deepEqual(stack.undo(), s("你"));
  assert.equal(stack.canRedo, true);
  assert.deepEqual(stack.undo(), s(""));
  assert.equal(stack.canUndo, false);
  assert.equal(stack.undo(), null); // 到头返回 null 且指针不动
  assert.deepEqual(stack.current, s(""));

  assert.deepEqual(stack.redo(), s("你"));
  assert.deepEqual(stack.redo(), s("你好"));
  assert.equal(stack.canRedo, false);
  assert.equal(stack.redo(), null);
  assert.deepEqual(stack.current, s("你好"));
});

test("新 push 清空 redo 分支", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ now: clock.now });
  stack.push(s("甲"), { type: "init" });
  clock.advance(1000);
  stack.push(s("甲乙"), { type: "paste" });
  stack.undo();
  assert.equal(stack.canRedo, true);
  clock.advance(1000);
  stack.push(s("甲丙"), { type: "paste" }); // 改走新分支
  assert.equal(stack.canRedo, false);
  assert.equal(stack.redo(), null);
  assert.deepEqual(stack.undo(), s("甲"));
  assert.deepEqual(stack.redo(), s("甲丙"));
});

test("与当前状态完全相同的 push 被忽略，redo 分支保留", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ now: clock.now });
  stack.push(s("甲"), { type: "init" });
  clock.advance(1000);
  stack.push(s("甲乙"), { type: "paste" });
  stack.undo();
  const r = stack.push(s("甲"), { type: "typing" }); // 没变化
  assert.deepEqual(r, { pushed: false, merged: false, depth: 2 });
  assert.equal(stack.canRedo, true);
  assert.deepEqual(stack.redo(), s("甲乙"));
});

/* ---------- typing 合并窗口 ---------- */

test("合并窗口内连续 typing 合并为一步，undo 回到合并前状态", () => {
  const clock = fakeClock(10000);
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(1000);
  let r = stack.push(s("你"), { type: "typing" });
  assert.equal(r.merged, false);
  clock.advance(300);
  r = stack.push(s("你好"), { type: "typing" });
  assert.equal(r.merged, true);
  clock.advance(300);
  r = stack.push(s("你好呀"), { type: "typing" });
  assert.equal(r.merged, true);
  assert.equal(stack.getState().depth, 2); // 初始 + 合并后的一步
  assert.deepEqual(stack.undo(), s(""));   // 一次撤销整串打字
  assert.deepEqual(stack.redo(), s("你好呀"));
});

test("合并窗口是滑动的：每次间隔都在窗口内则一直合并", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(1000);
  stack.push(s("一"), { type: "typing" });
  for (const v of ["一二", "一二三", "一二三四"]) {
    clock.advance(700); // 总时长已超 800，但每次间隔 < 800
    assert.equal(stack.push(s(v), { type: "typing" }).merged, true);
  }
  assert.equal(stack.getState().depth, 2);
});

test("恰好等于 mergeWindowMs 合并，超过则另起一步", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(1000);
  stack.push(s("你"), { type: "typing" });
  clock.advance(800);
  assert.equal(stack.push(s("你好"), { type: "typing" }).merged, true);
  clock.advance(801);
  assert.equal(stack.push(s("你好呀"), { type: "typing" }).merged, false);
  assert.equal(stack.getState().depth, 3);
  assert.deepEqual(stack.undo(), s("你好"));
});

test("mergeWindowMs=0 表示不合并", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 0, now: clock.now });
  stack.push(s(""), { type: "init" });
  stack.push(s("你"), { type: "typing" });
  assert.equal(stack.push(s("你好"), { type: "typing" }).merged, false);
  assert.equal(stack.getState().depth, 3);
});

test("非 typing 不合并，且打断后续 typing 的合并", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(100);
  stack.push(s("你"), { type: "typing" });
  clock.advance(100);
  // paste 即使在窗口内也不并入 typing
  assert.equal(stack.push(s("你好世界"), { type: "paste" }).merged, false);
  clock.advance(100);
  // paste 之后的 typing 不与 paste 合并，另起一步
  assert.equal(stack.push(s("你好世界！"), { type: "typing" }).merged, false);
  clock.advance(100);
  assert.equal(stack.push(s("你好世界！！"), { type: "typing" }).merged, true);
  assert.equal(stack.getState().depth, 4);
});

test("meta.merge=false 强制另起一步；缺省 type 不合并", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(100);
  stack.push(s("你"), { type: "typing" });
  clock.advance(100);
  assert.equal(stack.push(s("你。"), { type: "typing", merge: false }).merged, false);
  clock.advance(100);
  assert.equal(stack.push(s("你。你")).merged, false); // 无 meta -> edit，不合并
  assert.equal(stack.getState().depth, 4);
});

test("undo 后重新 typing 不与撤销前的串合并，并清空 redo", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(100);
  stack.push(s("你"), { type: "typing" });
  clock.advance(100);
  stack.push(s("你好"), { type: "typing" }); // 合并
  stack.undo();
  clock.advance(100); // 仍在原窗口内
  const r = stack.push(s("他"), { type: "typing" });
  assert.equal(r.merged, false);
  assert.equal(stack.canRedo, false);
  assert.deepEqual(stack.current, s("他"));
  assert.deepEqual(stack.undo(), s(""));
});

test("maxMergeDurationMs 限制一串 typing 的合并总时长", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ mergeWindowMs: 800, maxMergeDurationMs: 1000, now: clock.now });
  stack.push(s(""), { type: "init" });
  clock.advance(10000);
  stack.push(s("一"), { type: "typing" });
  clock.advance(600);
  assert.equal(stack.push(s("一二"), { type: "typing" }).merged, true);
  clock.advance(600); // 距串首 1200 > 1000，尽管间隔 600 < 800
  assert.equal(stack.push(s("一二三"), { type: "typing" }).merged, false);
});

/* ---------- limit / clear / getState ---------- */

test("limit 截断最旧状态", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ limit: 3, now: clock.now });
  for (const v of ["", "一", "一二", "一二三", "一二三四"]) {
    clock.advance(1000);
    stack.push(s(v), { type: "paste" });
  }
  const st = stack.getState();
  assert.equal(st.depth, 3);
  assert.equal(st.undoDepth, 2);
  assert.deepEqual(stack.undo(), s("一二三"));
  assert.deepEqual(stack.undo(), s("一二")); // 最旧只剩这一步
  assert.equal(stack.canUndo, false);
  assert.equal(stack.undo(), null);
});

test("limit=1 实际禁用撤销；非法 limit 回退默认值", () => {
  const stack = createUndoStack({ limit: 1 });
  stack.push(s("甲"), { type: "init" });
  stack.push(s("甲乙"), { type: "paste" });
  assert.equal(stack.getState().depth, 1);
  assert.equal(stack.canUndo, false);
  assert.equal(createUndoStack({ limit: NaN }).getState().limit, DEFAULTS.limit);
  assert.equal(createUndoStack({ limit: 0 }).getState().limit, 1);
});

test("clear 清空；clear(seed) 以种子状态重新开始（切换章节）", () => {
  const stack = createUndoStack();
  stack.push(s("旧章"), { type: "init" });
  stack.push(s("旧章续"), { type: "paste" });
  stack.clear(s("新章"));
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, false);
  assert.deepEqual(stack.current, s("新章"));
  assert.equal(stack.getState().depth, 1);
  stack.clear();
  assert.equal(stack.getState().depth, 0);
  assert.equal(stack.current, null);
});

test("getState 报告 depth/index/undoDepth/redoDepth", () => {
  const clock = fakeClock();
  const stack = createUndoStack({ now: clock.now });
  for (const v of ["", "一", "一二", "一二三"]) {
    clock.advance(1000);
    stack.push(s(v), { type: "paste" });
  }
  stack.undo();
  const st = stack.getState();
  assert.equal(st.depth, 4);
  assert.equal(st.index, 2);
  assert.equal(st.undoDepth, 2);
  assert.equal(st.redoDepth, 1);
  assert.equal(st.lastType, null); // undo 后合并被打断
  assert.deepEqual(st.current, s("一二"));
});

/* ---------- 状态规范化与副本隔离 ---------- */

test("选区规范化：缺省取文末、钳制、交换、取整", () => {
  const stack = createUndoStack();
  stack.push({ value: "你好世界" }, { type: "init" });
  assert.deepEqual(stack.current, { value: "你好世界", selectionStart: 4, selectionEnd: 4 });
  stack.push({ value: "你好", selectionStart: 99, selectionEnd: -3 }, { type: "paste" });
  assert.deepEqual(stack.current, { value: "你好", selectionStart: 0, selectionEnd: 2 });
  stack.push({ value: "你好", selectionStart: 1.9 }, { type: "paste" });
  assert.deepEqual(stack.current, { value: "你好", selectionStart: 1, selectionEnd: 1 });
  stack.push(null, { type: "paste" });
  assert.deepEqual(stack.current, { value: "", selectionStart: 0, selectionEnd: 0 });
});

test("副本隔离：改 push 的对象、undo 返回值、getState 都不影响栈内", () => {
  const stack = createUndoStack();
  const input = s("甲");
  stack.push(input, { type: "init" });
  input.value = "被改了";
  stack.push(s("甲乙"), { type: "paste" });
  const prev = stack.undo();
  assert.equal(prev.value, "甲");
  prev.value = "也被改了";
  const st = stack.getState();
  st.current.value = "还是改";
  st.depth = 999;
  assert.deepEqual(stack.current, s("甲"));
  assert.equal(stack.getState().depth, 2);
  assert.deepEqual(stack.redo(), s("甲乙"));
});

/* ---------- diffSummary ---------- */

test("diffSummary 相同文本与空文本", () => {
  assert.deepEqual(diffSummary("你好世界", "你好世界"),
    { addedChars: 0, removedChars: 0, commonPrefix: 4, commonSuffix: 0 });
  assert.deepEqual(diffSummary("", ""),
    { addedChars: 0, removedChars: 0, commonPrefix: 0, commonSuffix: 0 });
  assert.deepEqual(diffSummary(null, undefined),
    { addedChars: 0, removedChars: 0, commonPrefix: 0, commonSuffix: 0 });
  assert.deepEqual(diffSummary("", "新章"),
    { addedChars: 2, removedChars: 0, commonPrefix: 0, commonSuffix: 0 });
  assert.deepEqual(diffSummary("旧章", ""),
    { addedChars: 0, removedChars: 2, commonPrefix: 0, commonSuffix: 0 });
});

test("diffSummary 中文插入/删除/替换", () => {
  assert.deepEqual(diffSummary("你好世界", "你好呀世界"),
    { addedChars: 1, removedChars: 0, commonPrefix: 2, commonSuffix: 2 });
  assert.deepEqual(diffSummary("他推开门走了", "他推开窗走了"),
    { addedChars: 1, removedChars: 1, commonPrefix: 3, commonSuffix: 2 });
  assert.deepEqual(diffSummary("第一章 雨夜", "第二章 晴天"),
    { addedChars: 5, removedChars: 5, commonPrefix: 1, commonSuffix: 0 });
});

test("diffSummary 前后缀不重叠计数", () => {
  assert.deepEqual(diffSummary("aaa", "aa"),
    { addedChars: 0, removedChars: 1, commonPrefix: 2, commonSuffix: 0 });
  assert.deepEqual(diffSummary("aa", "aaa"),
    { addedChars: 1, removedChars: 0, commonPrefix: 2, commonSuffix: 0 });
});

test("diffSummary 按码点计 emoji，不按 UTF-16 单元", () => {
  // 😀 在 UTF-16 占 2 单元，但只计 1 个码点
  assert.deepEqual(diffSummary("你好", "你好😀"),
    { addedChars: 1, removedChars: 0, commonPrefix: 2, commonSuffix: 0 });
  assert.deepEqual(diffSummary("a😀b", "a😀😀b"),
    { addedChars: 1, removedChars: 0, commonPrefix: 2, commonSuffix: 1 });
  assert.deepEqual(diffSummary("😀", "😭"),
    { addedChars: 1, removedChars: 1, commonPrefix: 0, commonSuffix: 0 });
  // 口径锁定：ZWJ 组合 emoji 是多个码点（👨 ZWJ 👩 ZWJ 👧 = 5），不是 1 个字素簇
  assert.equal(diffSummary("", "👨‍👩‍👧").addedChars, 5);
});

/* ---------- shouldAutoSnapshot ---------- */

const T0 = 1700000000000;
const MIN = 60 * 1000;

test("shouldAutoSnapshot 大改动立即快照（不看时间，删字也算）", () => {
  let r = shouldAutoSnapshot(T0, 1000, T0 + 1000, 2000); // +1000，刚过 1 秒
  assert.equal(r.should, true);
  assert.equal(r.reason, "large-change");
  assert.equal(r.wordDelta, 1000);
  r = shouldAutoSnapshot(T0, 5000, T0 + 1000, 3900); // 删了 1100
  assert.equal(r.should, true);
  assert.equal(r.reason, "large-change");
});

test("shouldAutoSnapshot 满 10 分钟且变化满 200 才快照（边界含等号）", () => {
  let r = shouldAutoSnapshot(T0, 1000, T0 + 10 * MIN, 1200);
  assert.equal(r.should, true);
  assert.equal(r.reason, "interval-and-change");
  assert.equal(r.elapsedMs, 10 * MIN);
  // 差 1 毫秒
  r = shouldAutoSnapshot(T0, 1000, T0 + 10 * MIN - 1, 1200);
  assert.equal(r.should, false);
  assert.equal(r.reason, "too-soon");
  // 差 1 字
  r = shouldAutoSnapshot(T0, 1000, T0 + 10 * MIN, 1199);
  assert.equal(r.should, false);
  assert.equal(r.reason, "insufficient-change");
});

test("shouldAutoSnapshot 时间与变化都不足 -> waiting", () => {
  const r = shouldAutoSnapshot(T0, 1000, T0 + 5 * MIN, 1100);
  assert.equal(r.should, false);
  assert.equal(r.reason, "waiting");
  assert.equal(r.wordDelta, 100);
  assert.ok(r.message.length > 0);
});

test("shouldAutoSnapshot 从未快照：有内容先留底，空内容不快照", () => {
  let r = shouldAutoSnapshot(null, 0, T0, 50);
  assert.equal(r.should, true);
  assert.equal(r.reason, "no-snapshot");
  assert.equal(r.elapsedMs, null);
  r = shouldAutoSnapshot(null, 0, T0, 0);
  assert.equal(r.should, false);
  assert.equal(r.reason, "empty");
  r = shouldAutoSnapshot(undefined, undefined, T0, 10);
  assert.equal(r.should, true);
});

test("shouldAutoSnapshot 时钟回拨不误触发；支持 Date 与自定义 options", () => {
  let r = shouldAutoSnapshot(T0, 1000, T0 - 60 * MIN, 1300);
  assert.equal(r.should, false);
  assert.equal(r.elapsedMs, 0);
  assert.equal(r.reason, "too-soon");

  r = shouldAutoSnapshot(new Date(T0), 100, new Date(T0 + 2 * MIN), 160,
    { minIntervalMs: 2 * MIN, minWordDelta: 50, largeWordDelta: 500 });
  assert.equal(r.should, true);
  assert.equal(r.reason, "interval-and-change");

  // 自定义大改动阈值
  r = shouldAutoSnapshot(T0, 100, T0, 600, { largeWordDelta: 500 });
  assert.equal(r.should, true);
  assert.equal(r.reason, "large-change");
});
