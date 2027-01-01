"use strict";
/*
 * 写支柱回归：新建/拆分/AI 新章/计划建章继承分卷（sw v59）。
 * 缺陷：四条建章路径都不带 volumeId，有分卷的书新章全掉进「未分卷」组，
 * 而未分卷组排在所有卷之前——目录里新章跑到书最前面，带分卷导出顺序也错。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const volumeTools = require(path.join(root, "volume-tools.js"));
const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(root, "sw.js"), "utf8");

const volumes = [
  { id: "vol1", title: "第一卷" },
  { id: "vol2", title: "第二卷" }
];
const chapters = [
  { id: "c1", title: "第1章", content: "甲", volumeId: "vol1" },
  { id: "c2", title: "第2章", content: "乙", volumeId: "vol2" },
  { id: "c3", title: "废稿", content: "丙", volumeId: "vol1", trashed: true }
];

test("追加建章继承最后一章未删章所在卷（回收站章不算）", () => {
  assert.equal(typeof volumeTools.inheritedVolumeId, "function");
  assert.equal(volumeTools.inheritedVolumeId(chapters, volumes), "vol2");
});

test("拆章继承被拆章所在卷；被拆章未分卷则不继承", () => {
  assert.equal(volumeTools.inheritedVolumeId(chapters, volumes, chapters[0]), "vol1");
  assert.equal(
    volumeTools.inheritedVolumeId(chapters, volumes, { id: "cx", title: "序", content: "" }),
    null
  );
});

test("孤儿 volumeId / 无卷 / 畸形入参一律不继承（不造孤儿引用）", () => {
  assert.equal(
    volumeTools.inheritedVolumeId([{ id: "c9", content: "", volumeId: "gone" }], volumes),
    null
  );
  assert.equal(volumeTools.inheritedVolumeId(chapters, []), null);
  assert.equal(volumeTools.inheritedVolumeId(null, null), null);
  assert.equal(volumeTools.inheritedVolumeId([], volumes), null);
  // 数字卷 id 与字符串引用等值，返回卷表里的原值
  assert.equal(
    volumeTools.inheritedVolumeId([{ id: "c8", content: "", volumeId: "2" }], [{ id: 2, title: "卷" }]),
    2
  );
});

test("app 四条建章路径都接线继承分卷", () => {
  assert.match(appSrc, /inheritedVolumeId/);
  // 拆章：以被拆章为来源
  assert.match(appSrc, /applyInheritedVolume\(novel, created, chapter\)/);
  // 新建章 / AI 解析为新章 / 计划批量建章：追加继承
  const appendSites = appSrc.match(/applyInheritedVolume\(novel, chapter\)/g) || [];
  assert.ok(appendSites.length >= 2, "新建章与 AI 新章都应追加继承");
  assert.match(appSrc, /applyInheritedVolume\(novel, c\)/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
