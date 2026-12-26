"use strict";
/* 传支柱：导出不静默丢结构、不互相覆盖、不崩。
   - 平铺 TXT/Markdown（novelToText）是投稿平台需要的故意选项：保持书序平铺，
     但回收站章不进、畸形章节项不崩、无标题章补「第X章」防正文并入上一章；
     界面点击平铺导出且本书有分卷时必须明示「不带卷名」并指路带分卷按钮。
   - 带分卷导出文件名带「-带分卷」后缀，与平铺同名文件不再互相覆盖/混淆。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core.js");
const { novelToText, splitChaptersWithVolumes } = core;
const { exportWithVolumes } = require("../volume-tools.js");

const book = {
  title: "长安夜行",
  intro: "简介。",
  volumes: [
    { id: "v1", title: "第一卷 风起", intro: "风起卷简介。" },
    { id: "v2", title: "第二卷 云涌" }
  ],
  chapters: [
    { id: "c1", title: "第一章 雨夜", content: "雨。", volumeId: "v1" },
    { id: "c2", title: "第二章 铜钱", content: "钱。", volumeId: "v1" },
    { id: "c3", title: "第三章 渡口", content: "渡。", volumeId: "v2" },
    { id: "c4", title: "回收站章", content: "删。", volumeId: "v2", trashed: true }
  ]
};

test("平铺 TXT 保持书序、不带卷名行、回收站章不进", () => {
  const txt = novelToText(book);
  assert.ok(txt.indexOf("第一章 雨夜") < txt.indexOf("第二章 铜钱"));
  assert.ok(txt.indexOf("第二章 铜钱") < txt.indexOf("第三章 渡口"));
  assert.ok(!txt.includes("第一卷 风起"), "平铺导出不带卷名（带卷走专用按钮）");
  assert.ok(!txt.includes("回收站章"), "回收站章不应导出");
  const md = novelToText(book, true);
  assert.match(md, /^## 第一章 雨夜$/m);
  assert.ok(!md.includes("回收站章"));
});

test("无卷平铺导出与旧版逐字一致", () => {
  const novel = { title: "长安夜行", intro: "简介。", chapters: [
    { title: "第一章 雨夜", content: "雨。" },
    { title: "第二章 铜钱", content: "钱。" }
  ]};
  assert.equal(novelToText(novel),
    "长安夜行\n\n简介。\n\n第一章 雨夜\n\n雨。\n\n\n第二章 铜钱\n\n钱。\n");
  assert.equal(novelToText(novel, true),
    "# 长安夜行\n\n简介。\n\n## 第一章 雨夜\n\n雨。\n\n\n## 第二章 铜钱\n\n钱。\n");
});

test("无标题章平铺导出补「第X章」，正文不并入上一章；畸形项不崩", () => {
  const novel = { title: "书", intro: "", chapters: [
    { title: "第一章 有名", content: "甲。" },
    null, "坏项",
    { title: "", content: "乙。" },
    { content: "丙。" }
  ]};
  const txt = novelToText(novel);
  assert.match(txt, /^第4章$/m);
  assert.match(txt, /^第5章$/m);
  const parsed = splitChaptersWithVolumes(txt);
  const yi = parsed.chapters.find(c => c.content.includes("乙"));
  const bing = parsed.chapters.find(c => c.content.includes("丙"));
  assert.ok(yi && bing && yi !== bing, "乙、丙应分属两章");
});

test("带分卷导出文件名带后缀，不与平铺同名覆盖；无卷时不加后缀", () => {
  assert.equal(exportWithVolumes(book).fileName, "长安夜行-带分卷.txt");
  assert.equal(exportWithVolumes(book, { format: "md" }).fileName, "长安夜行-带分卷.md");
  const flat = { title: "无卷书", chapters: [{ title: "第一章", content: "文。" }] };
  assert.equal(exportWithVolumes(flat).fileName, "无卷书.txt");
  // 卷全为空时实际是平铺，也不加后缀冒充带分卷
  const emptyVol = { title: "空卷书", volumes: [{ id: "v1", title: "第一卷 空" }],
    chapters: [{ title: "第一章", content: "文。" }] };
  assert.equal(exportWithVolumes(emptyVol).fileName, "空卷书.txt");
});

test("app：平铺 TXT/MD 导出且本书有分卷时明示不带卷名并指路带分卷按钮", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const fn = app.slice(app.indexOf("function exportNovel(kind)"),
    app.indexOf("function printNovel()"));
  assert.match(fn, /volumesOf\(novel\)\.length/);
  assert.match(fn, /不带卷名/);
  assert.match(fn, /带分卷/);
});
