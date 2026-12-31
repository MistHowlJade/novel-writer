"use strict";
/* 写支柱：历史快照坏数据不崩写作台（2026-12-31）
   真实缺陷：sanitizeNovels 只清洗章节 id/标题/正文，不清洗 snapshots
   条目。同步包/JSON 备份/旧数据里混入 snapshots:[null]、字符串条目、
   或缺 content 的快照时，打开这本书 renderEditor 调 renderSnapshots，
   s.title / s.content.slice 直接抛错，写作台渲染中断——书打不开、
   没法写。恢复坏快照还会把 undefined 写进正文。
   修复：history-tools 新增纯函数 normalizeSnapshots（只留正文为字符串
   的对象快照，id 缺失/重复时补唯一 id，title/time/label 类型兜底），
   加载清洗、导入、同步合并、快照列表渲染与新增快照统一走它。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");
const history = require(path.join(DIR, "history-tools.js"));

test("normalizeSnapshots：坏条目丢弃、好快照逐字保留", () => {
  assert.equal(typeof history.normalizeSnapshots, "function", "应导出 normalizeSnapshots");
  const out = history.normalizeSnapshots([
    null, "坏条目", 42, ["数组"],
    { id: "s1", time: 1000, title: "第一章", content: "正文一" },
    { id: "s2", title: "缺正文" },
    { id: "s3", title: "正文非字符串", content: 123 },
    { id: "s4", time: "昨天", title: 9, content: "", label: "场景调序前" }
  ]);
  assert.deepEqual(out, [
    { id: "s1", time: 1000, title: "第一章", content: "正文一" },
    { id: "s4", time: 0, title: "", content: "", label: "场景调序前" }
  ]);
});

test("normalizeSnapshots：缺 id / 重复 id 补唯一 id，恢复与删除不串", () => {
  const out = history.normalizeSnapshots([
    { content: "甲" },
    { id: "dup", content: "乙" },
    { id: "dup", content: "丙" },
    { id: "", content: "丁" }
  ]);
  const ids = out.map(s => s.id);
  assert.equal(new Set(ids).size, ids.length, "id 必须唯一: " + ids.join(","));
  assert.ok(ids.every(id => typeof id === "string" && id), "id 必须是非空字符串");
  assert.deepEqual(out.map(s => s.content), ["甲", "乙", "丙", "丁"], "顺序与正文不变");
});

test("normalizeSnapshots：非数组按空、label 非字符串不带入", () => {
  assert.deepEqual(history.normalizeSnapshots(undefined), []);
  assert.deepEqual(history.normalizeSnapshots(null), []);
  assert.deepEqual(history.normalizeSnapshots("snap"), []);
  assert.deepEqual(history.normalizeSnapshots({ content: "x" }), []);
  const out = history.normalizeSnapshots([{ id: "a", content: "x", label: 5, apiKey: "不应带入" }]);
  assert.deepEqual(out, [{ id: "a", time: 0, title: "", content: "x" }]);
});

test("app：加载清洗/导入/同步/渲染/新增快照统一走 normalizeSnapshots", () => {
  assert.match(app, /normalizeSnapshots/, "app 应引用 normalizeSnapshots");
  const sanitize = app.slice(app.indexOf("function sanitizeNovels"), app.indexOf("function loadState"));
  assert.match(sanitize, /snapshots:\s*snapshotsOf\(c\)|snapshotsOf\(/, "sanitizeNovels 应清洗快照");
  const render = app.slice(app.indexOf("function renderSnapshots"), app.indexOf("function openSnapshotDiff"));
  assert.match(render, /snapshotsOf\(chapter\)/, "renderSnapshots 应走清洗后的快照列表");
  assert.doesNotMatch(render, /s\.content\.slice/, "渲染不应裸用 s.content.slice（坏数据抛错）");
  const add = app.slice(app.indexOf("function addSnapshot"), app.indexOf("function evaluateAndPersistAchievements"));
  assert.match(add, /snapshotsOf\(chapter\)/, "addSnapshot 应先清洗已有快照再追加");
  assert.match(app, /snapshots:\s*snapshotsOf\(c\)/, "导入/同步路径应清洗快照");
});

test("离线缓存版本升至 v62", () => {
  assert.match(sw, /const CACHE = "mojian-novel-writer-v62";/);
});
