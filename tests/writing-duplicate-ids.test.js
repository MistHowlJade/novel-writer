"use strict";
/*
 * 写支柱回归：重复 id 不再让删一章/删一书误删两份（sw v68）。
 * 缺陷：sanitizeNovels 只补缺失 id、不查重复——同步包/旧数据混入重复
 * 作品 id 或章节 id 时，点第二章打开的永远是第一章（按 id 查找只命中
 * 首个），回收站彻底删除按 id 过滤会把两章一起删掉，删书同理两本一起
 * 没。设定卡/分卷重复 id 同样删一张没两张。
 * 口径：加载清洗与同步合并后统一去重——首个出现保留原 id（lastChapterId/
 * 书签/待办等引用本就指向首个，行为不变），后续重复/缺失 id 重新生成；
 * 章节 id 全书架唯一（chapterById 跨书查找），设定卡/分卷在书内唯一。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const chapterTools = require(path.join(root, "chapter-tools.js"));
const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(root, "sw.js"), "utf8");

const dedupe = chapterTools.dedupeNovelIds;
let seq = 0;
const factory = () => `fresh-${++seq}`;

test("重复作品 id：首个保留、后续重生成，删一本不再删两本", () => {
  assert.equal(typeof dedupe, "function");
  const out = dedupe([
    { id: "n1", title: "甲书", chapters: [], notes: [] },
    { id: "n1", title: "乙书", chapters: [], notes: [] },
  ], factory);
  assert.equal(out[0].id, "n1");
  assert.notEqual(out[1].id, "n1");
  assert.equal(out.filter(n => n.id === "n1").length, 1);
  assert.equal(out[1].title, "乙书");
});

test("重复章节 id（含跨书）：首个保留，后续重生成，正文逐字不动", () => {
  const out = dedupe([
    { id: "n1", chapters: [
      { id: "c1", title: "第一章", content: "甲" },
      { id: "c1", title: "第二章", content: "乙" },
    ], notes: [] },
    { id: "n2", chapters: [
      { id: "c1", title: "另一本第一章", content: "丙" },
    ], notes: [] },
  ], factory);
  const ids = out.flatMap(n => n.chapters.map(c => c.id));
  assert.equal(new Set(ids).size, 3);
  assert.equal(out[0].chapters[0].id, "c1");
  assert.deepEqual(out.flatMap(n => n.chapters.map(c => c.content)), ["甲", "乙", "丙"]);
});

test("设定卡与分卷重复/缺失 id 在书内去重，首个保留", () => {
  const out = dedupe([
    { id: "n1", chapters: [], notes: [
      { id: "k1", title: "主角" }, { id: "k1", title: "反派" }, { title: "无 id 卡" },
    ], volumes: [
      { id: "v1", title: "卷一" }, { id: "v1", title: "卷二" },
    ] },
  ], factory);
  assert.equal(out[0].notes[0].id, "k1");
  assert.equal(new Set(out[0].notes.map(n => n.id)).size, 3);
  assert.ok(out[0].notes.every(n => typeof n.id === "string" && n.id));
  assert.equal(out[0].volumes[0].id, "v1");
  assert.notEqual(out[0].volumes[1].id, "v1");
});

test("无重复时原样保留全部 id；不改入参；畸形入参不崩", () => {
  const input = [
    { id: "n1", chapters: [{ id: "c1", content: "甲" }], notes: [{ id: "k1" }] },
    { id: "n1", chapters: [{ id: "c1", content: "乙" }], notes: [] },
  ];
  const snapshot = JSON.stringify(input);
  const out = dedupe(input, factory);
  assert.equal(JSON.stringify(input), snapshot);
  assert.notEqual(out[1].id, "n1");
  assert.deepEqual(dedupe(null, factory), []);
  assert.deepEqual(dedupe(undefined, factory), []);
  // 数字 id 与字符串 id 在 DOM dataset 里同形，按字符串等值判重
  const mixed = dedupe([
    { id: 1, chapters: [{ id: 2, content: "" }], notes: [] },
    { id: "1", chapters: [{ id: "2", content: "" }], notes: [] },
  ], factory);
  assert.notEqual(String(mixed[1].id), "1");
  assert.notEqual(String(mixed[1].chapters[0].id), "2");
});

test("id 工厂返回已占用 id 时仍保证唯一（不死循环）", () => {
  const out = dedupe([
    { id: "n1", chapters: [], notes: [] },
    { id: "n1", chapters: [], notes: [] },
    { id: "n1", chapters: [], notes: [] },
  ], () => "n1");
  assert.equal(new Set(out.map(n => String(n.id))).size, 3);
});

test("app 加载清洗与同步合并都接线去重", () => {
  assert.match(appSrc, /dedupeNovelIds/);
  // sanitizeNovels 出口去重
  assert.match(appSrc, /function sanitizeNovels[\s\S]*?dedupeNovelIds/);
  // 同步合并写回 state.novels 后同样去重（同步路径不走 sanitizeNovels）
  assert.match(appSrc, /state\.novels = dedupeNovelIds\(state\.novels, uid\)/);
});

test("离线缓存版本升至 v68（本轮 v68 含 v64–v68 一并发布）", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
