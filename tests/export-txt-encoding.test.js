"use strict";
/* 传支柱：TXT 导出编码兼容。
   此前所有 .txt 导出都是无 BOM 的 UTF-8 + LF 换行：在 Windows 老记事本、
   部分投稿后台、微信/网盘预览里会被按 ANSI(GBK) 解码成乱码，LF 还会
   挤成一行。导出层统一补 UTF-8 BOM 并把换行转 CRLF；JSON/Markdown/
   EPUB 等不碰（BOM 会让部分 JSON 解析器报错）。导出的 TXT 再导回墨间
   必须能正常切章（导入层已去 BOM/归一换行，往返不丢章）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

test("prepareTxtDownload 补 UTF-8 BOM 并转 CRLF", () => {
  assert.equal(typeof core.prepareTxtDownload, "function");
  const out = core.prepareTxtDownload("第一章 雨夜\n\n雨下了一夜。\n第二段。");
  assert.equal(out, "\uFEFF第一章 雨夜\r\n\r\n雨下了一夜。\r\n第二段。");
});

test("已有 BOM/CRLF 不重复添加，孤立 CR 也归一", () => {
  assert.equal(core.prepareTxtDownload("\uFEFF甲\r\n乙"), "\uFEFF甲\r\n乙");
  assert.equal(core.prepareTxtDownload("甲\r乙\n丙\r\n丁"), "\uFEFF甲\r\n乙\r\n丙\r\n丁");
  assert.equal(core.prepareTxtDownload(""), "\uFEFF");
  assert.equal(core.prepareTxtDownload(null), "\uFEFF");
});

test("导出的 TXT 导回墨间仍能切章（往返不丢）", () => {
  const book = {
    title: "长安夜行", intro: "简介。",
    chapters: [
      { title: "第一章 雨夜", content: "雨。" },
      { title: "第二章 铜钱", content: "钱。" }
    ]
  };
  const exported = core.prepareTxtDownload(core.novelToText(book));
  const chapters = core.splitChapters(exported);
  const titles = chapters.map(c => c.title);
  assert.ok(titles.includes("第一章 雨夜"), titles.join("/"));
  assert.ok(titles.includes("第二章 铜钱"), titles.join("/"));
  assert.ok(chapters.some(c => c.content.includes("钱。")));
  assert.ok(!exported.slice(1).includes("\uFEFF"), "正文中间不应再有 BOM");
});

test("app download() 只对 .txt 字符串应用编码处理", () => {
  const m = appSrc.match(/function download\(filename, data, type\) \{[\s\S]*?\n\}/);
  assert.ok(m, "download 函数应存在");
  assert.match(m[0], /prepareTxtDownload/);
  assert.match(m[0], /\.txt/);
  assert.match(m[0], /typeof data === "string"/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v62";/);
});
