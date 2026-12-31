"use strict";
/* 写支柱：多窗口/多标签页防互相覆盖（2026-12-28）
   真实缺陷：墨间整包 state 存 localStorage 一个 key，没有 storage 事件监听，
   保存前也不核对盘上是否已被别的窗口改过。PWA 与浏览器、或两个标签页同开时，
   后保存的旧窗口会把先保存窗口的新章/新书整包覆盖掉，静默丢稿。
   修复口径：本窗口无未落盘修改时直接采纳另一窗口的新状态（含删除）；
   本窗口有未落盘修改时保存前先合并（作品/章节/设定卡按 id 并集、同章取
   updatedAt 新者、正在编辑的章以本窗口为准、今日字数取大），绝不整包覆盖。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const { mergeExternalState } = require(path.join(DIR, "history-tools.js"));

const ch = (id, content, updatedAt) => ({ id, title: id, content, updatedAt });
const novel = (id, chapters, extra = {}) => ({ id, title: id, chapters, notes: [], updatedAt: 100, ...extra });
const base = (novels, extra = {}) => ({
  novels, activeNovelId: null, activeChapterId: null,
  daily: {}, inbox: [], settings: { theme: "paper" }, ai: { apiKey: "local-key" }, ...extra,
});

test("另一窗口新建的书/章在合并后保留，不被本窗口旧状态覆盖", () => {
  const local = base([novel("a", [ch("c1", "本窗口在写", 200)])]);
  const external = base([
    novel("a", [ch("c1", "旧稿", 100), ch("c2", "另一窗口新章", 300)]),
    novel("b", [ch("c9", "另一窗口新书", 300)]),
  ]);
  const merged = mergeExternalState(local, external, { activeChapterId: "c1" });
  assert.deepEqual(merged.novels.map(n => n.id).sort(), ["a", "b"]);
  const a = merged.novels.find(n => n.id === "a");
  assert.deepEqual(a.chapters.map(c => c.id).sort(), ["c1", "c2"]);
  assert.equal(a.chapters.find(c => c.id === "c2").content, "另一窗口新章");
});

test("正在编辑的章以本窗口未落盘内容为准，哪怕另一窗口时间戳更新", () => {
  const local = base([novel("a", [ch("c1", "本窗口刚打的字", 200)])]);
  const external = base([novel("a", [ch("c1", "另一窗口版本", 999)])]);
  const merged = mergeExternalState(local, external, { activeChapterId: "c1" });
  assert.equal(merged.novels[0].chapters[0].content, "本窗口刚打的字");
});

test("非当前章同 id 取 updatedAt 新者（两边都改过不丢新稿）", () => {
  const local = base([novel("a", [ch("c1", "当前章", 200), ch("c2", "本窗口旧版", 100)])]);
  const external = base([novel("a", [ch("c1", "当前章", 200), ch("c2", "另一窗口新版", 500)])]);
  const merged = mergeExternalState(local, external, { activeChapterId: "c1" });
  assert.equal(merged.novels[0].chapters.find(c => c.id === "c2").content, "另一窗口新版");
  // 反过来本窗口更新时保留本窗口
  const merged2 = mergeExternalState(external, local, { activeChapterId: "c1" });
  assert.equal(merged2.novels[0].chapters.find(c => c.id === "c2").content, "另一窗口新版");
});

test("设定卡与灵感收件箱按 id 并集，今日字数取大不回退", () => {
  const local = base([novel("a", [], { notes: [{ id: "n1", title: "主角" }] })],
    { daily: { "2026-12-28": 800 }, inbox: [{ id: "i1", text: "本窗口灵感" }] });
  const external = base([novel("a", [], { notes: [{ id: "n2", title: "世界观" }] })],
    { daily: { "2026-12-28": 1200, "2026-12-27": 300 }, inbox: [{ id: "i2", text: "另一窗口灵感" }] });
  const merged = mergeExternalState(local, external, {});
  assert.deepEqual(merged.novels[0].notes.map(n => n.id).sort(), ["n1", "n2"]);
  assert.deepEqual(merged.inbox.map(i => i.id).sort(), ["i1", "i2"]);
  assert.equal(merged.daily["2026-12-28"], 1200);
  assert.equal(merged.daily["2026-12-27"], 300);
});

test("本窗口的视图与设置不被另一窗口带走（active/settings/ai 以本窗口为准）", () => {
  const local = base([novel("a", [ch("c1", "x", 1)])],
    { activeNovelId: "a", activeChapterId: "c1", settings: { theme: "night" } });
  const external = base([novel("a", [ch("c1", "x", 1)])],
    { activeNovelId: null, activeChapterId: null, settings: { theme: "paper" }, ai: { apiKey: "other" } });
  const merged = mergeExternalState(local, external, { activeChapterId: "c1" });
  assert.equal(merged.activeNovelId, "a");
  assert.equal(merged.activeChapterId, "c1");
  assert.equal(merged.settings.theme, "night");
  assert.equal(merged.ai.apiKey, "local-key");
});

test("畸形外部数据不崩溃、不清空本窗口稿件", () => {
  const local = base([novel("a", [ch("c1", "稿件", 1)])]);
  for (const bad of [null, undefined, 42, "x", {}, { novels: "no" }, { novels: [null, 7] }]) {
    const merged = mergeExternalState(local, bad, { activeChapterId: "c1" });
    assert.equal(merged.novels.length, 1);
    assert.equal(merged.novels[0].chapters[0].content, "稿件");
  }
});

test("app 接线：监听 storage 事件且保存前核对盘上版本", () => {
  assert.match(app, /addEventListener\("storage"/, "应监听 storage 事件感知另一窗口保存");
  assert.match(app, /mergeExternalState/, "app 应调用合并函数");
  assert.match(app, /lastKnownStorageRaw/, "应记录本窗口已知的盘上版本用于比对");
});

test("离线缓存版本升至 v60", () => {
  const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "mojian-novel-writer-v63";/);
});
