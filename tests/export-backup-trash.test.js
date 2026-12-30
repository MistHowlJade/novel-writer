"use strict";
/* 传支柱：JSON 备份必须含回收站章。
   此前整库备份 exportAllBackup 与单本「JSON 备份」都走 liveNovelView，
   回收站章被静默剔除且无任何提示：用户以为备份完整，换设备/清浏览器后
   恢复才发现回收站里的废稿/旧版章节全没了。JSON 是备份不是投稿导出，
   必须整本带走（含 trashed 标记，恢复后仍在回收站）；TXT/MD/EPUB/DOCX
   等投稿/阅读导出仍只带未删章。恢复确认也要明示回收站章数。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

function fnBody(name) {
  const m = appSrc.match(new RegExp("function " + name + "\\([^)]*\\) \\{[\\s\\S]*?\\n\\}"));
  assert.ok(m, name + " 函数应存在");
  return m[0];
}

test("整库 JSON 备份不走 liveNovelView（回收站章不被剔除）", () => {
  const body = fnBody("exportAllBackup").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(body, /liveNovelView/, "整库备份不应过滤回收站章");
  assert.match(body, /novels:\s*state\.novels\b/, "整库备份应带全部作品原文");
  assert.match(body, /回收站/, "导出提示应明示含回收站章");
});

test("单本 JSON 备份带整本（含回收站），投稿导出仍只带未删章", () => {
  const body = fnBody("exportNovel");
  assert.match(body, /kind === "json"[\s\S]*?novels:\s*\[novel\]/,
    "单本 JSON 备份应带整本 novel 而非 live 视图");
  assert.doesNotMatch(body, /kind === "json"[\s\S]*?novels:\s*\[view\]/,
    "单本 JSON 备份不应只带未删章视图");
  // TXT/MD/EPUB/DOCX 仍走 view，回收站不进投稿稿
  assert.match(body, /novelToText\(view/);
  assert.match(body, /buildEpub\(view/);
  assert.match(body, /buildDocx\(view\)/);
});

test("恢复 JSON 备份时明示回收站章数，恢复保留 trashed 标记", () => {
  const start = appSrc.indexOf("async function importJsonFile");
  assert.ok(start >= 0, "importJsonFile 应存在");
  const m = [appSrc.slice(start, appSrc.indexOf("/* ---------- 查找替换", start))];
  assert.match(m[0], /trashed/, "恢复路径应统计/保留回收站章");
  assert.match(m[0], /回收站/, "恢复确认文案应明示回收站章");
  // 章节展开保留原字段（含 trashed），且全回收站时 ensureLiveChapter 补空章不丢回收站
  assert.match(m[0], /\.\.\.c, id: newId/);
  assert.match(m[0], /ensureLiveChapter\(n\)/);
});

test("离线缓存版本升至 v55", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v55";/);
});
