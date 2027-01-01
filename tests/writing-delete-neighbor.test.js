"use strict";
/*
 * 写支柱回归：删除当前章后落到相邻章（sw v65）。
 * 缺陷：单章删除当前章、批量删除含当前章时，编辑器一律跳到全书第一章——
 * 写到第 50 章删掉本章，人被甩回第 1 章，位置全丢，要自己翻目录找回来。
 * 口径：下一章优先（删章后自然接着往下写），没有下一章落上一章；
 * 连续删多章含当前章时落到删除组之后第一章存活章；全删光返回 null
 * （调用方走既有 ensureLiveChapter 补空章）。当前章未被删则原地不动。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const chapterTools = require(path.join(root, "chapter-tools.js"));
const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(root, "sw.js"), "utf8");

const pick = chapterTools.chapterAfterRemoval;

test("删中间当前章落到下一章，不再跳回第一章", () => {
  assert.equal(typeof pick, "function");
  assert.equal(pick(["c1", "c2", "c3", "c4"], ["c1", "c2", "c4"], "c3"), "c4");
});

test("删最后一章落到上一章；删第一章落到新的第一章", () => {
  assert.equal(pick(["c1", "c2", "c3"], ["c1", "c2"], "c3"), "c2");
  assert.equal(pick(["c1", "c2", "c3"], ["c2", "c3"], "c1"), "c2");
});

test("批量连续删除含当前章：落到删除组之后第一章存活章，组后无存活则向前找", () => {
  assert.equal(pick(["c1", "c2", "c3", "c4", "c5"], ["c1", "c5"], "c3"), "c5");
  assert.equal(pick(["c1", "c2", "c3", "c4"], ["c1"], "c3"), "c1");
});

test("当前章未被删原地不动；全删光返回 null 交调用方补空章", () => {
  assert.equal(pick(["c1", "c2", "c3"], ["c1", "c3"], "c3"), "c3");
  assert.equal(pick(["c1", "c2"], [], "c1"), null);
});

test("畸形入参不崩：当前章不在删除前序列时落存活第一章，无存活返回 null", () => {
  assert.equal(pick(null, ["c1"], "gone"), "c1");
  assert.equal(pick(["c1"], null, "c1"), null);
  assert.equal(pick(undefined, undefined, undefined), null);
  // 数字/字符串 id 等值比较，返回存活序列里的原值
  assert.equal(pick([1, 2, 3], [1, 3], "2"), 3);
});

test("app 单章删除与批量结果修正都接线相邻章口径", () => {
  assert.match(appSrc, /chapterAfterRemoval/);
  // 单章删除：删除前先记未删章序列
  assert.match(appSrc, /const liveBeforeDelete = liveChapters\(novel\)\.map\(c => c\.id\)/);
  // 批量：applyBatchResult 写回前记序列，当前章消失时按相邻口径选章
  assert.match(appSrc, /const liveBeforeBatch = liveChapters\(novel\)\.map\(c => c\.id\)/);
  // 旧口径「跳第一章」在删除路径上不得残留
  assert.doesNotMatch(appSrc, /state\.activeChapterId === target\.id\) state\.activeChapterId = remaining\[0\]\.id/);
});

test("离线缓存版本升至 v68（本轮 v65 含 v64 一并发布）", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
