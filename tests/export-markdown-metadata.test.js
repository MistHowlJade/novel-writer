"use strict";
/* 传支柱：Markdown 导出带署名/类型/标签，导回不丢。
   此前平铺 Markdown（core.novelToText）只写书名+简介+章节，作者/类型/标签
   全丢；带分卷 Markdown（volume-tools.exportWithVolumes）只写一行「作者：X」，
   导回时这行混进简介、作者仍为空，类型/标签同样丢。EPUB/DOCX 已在 v51
   带元数据，唯独 Markdown 往返丢署名。导入层本来就支持 YAML front matter，
   现 Markdown 导出在有作者/类型/标签时写 front matter（JSON 引号转义，
   合法 YAML），导入层同步正确解析带引号/逗号的值；无元数据的书与 TXT
   导出输出与旧版逐字一致。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core.js");
const { exportWithVolumes } = require("../volume-tools.js");
const { parseMarkdownNovel } = require("../import-tools.js");

const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

const book = {
  title: "长安夜行", author: "林雾", genre: "悬疑", tags: ["古风", "探案"],
  intro: "雨夜长安，铜钱为引。",
  volumes: [{ id: "v1", title: "第一卷 雨夜" }],
  chapters: [
    { id: "c1", title: "第一章 雨夜", content: "雨落长安。", volumeId: "v1" },
    { id: "c2", title: "废稿", content: "不该导出。", volumeId: "v1", trashed: true },
  ],
};

test("平铺 Markdown 导出带 front matter，导回作者/类型/标签/简介不丢", () => {
  const md = core.novelToText(book, true);
  assert.match(md, /^---\n/);
  const back = parseMarkdownNovel(md, "文件名");
  assert.equal(back.title, "长安夜行");
  assert.equal(back.author, "林雾");
  assert.equal(back.genre, "悬疑");
  assert.deepEqual(back.tags, ["古风", "探案"]);
  assert.equal(back.intro, "雨夜长安，铜钱为引。");
  assert.equal(back.chapters.length, 1);
  assert.equal(back.chapters[0].content, "雨落长安。");
  assert.ok(!md.includes("不该导出"), "回收站章不进导出");
});

test("带分卷 Markdown 同样带元数据且还原分卷，作者行不混进简介", () => {
  const md = exportWithVolumes(book, { format: "md" }).text;
  const back = parseMarkdownNovel(md, "文件名");
  assert.equal(back.author, "林雾");
  assert.equal(back.genre, "悬疑");
  assert.deepEqual(back.tags, ["古风", "探案"]);
  assert.equal(back.intro, "雨夜长安，铜钱为引。");
  assert.equal(back.volumes.length, 1);
  assert.equal(back.chapters.length, 1);
  assert.equal(back.chapters[0].volumeId, back.volumes[0].id);
});

test("作者/标签含引号、冒号、逗号也能原样往返", () => {
  const tricky = {
    ...book,
    author: '林 "雾": 外传',
    tags: ["热血,燃", '带"引号"', "冒号:标签"],
  };
  const back = parseMarkdownNovel(core.novelToText(tricky, true), "x");
  assert.equal(back.author, '林 "雾": 外传');
  assert.deepEqual(back.tags, ["热血,燃", '带"引号"', "冒号:标签"]);
});

test("无作者/类型/标签时 Markdown 与旧版逐字一致，TXT 不受影响", () => {
  const plain = { title: "无名书", intro: "简介。", chapters: [{ title: "第一章", content: "正文。" }] };
  assert.equal(core.novelToText(plain, true), "# 无名书\n\n简介。\n\n## 第一章\n\n正文。\n");
  assert.ok(!exportWithVolumes(plain, { format: "md" }).text.startsWith("---"));
  // TXT 保持旧形态：平铺不带署名行，带分卷仍是「作者：X」一行
  assert.ok(!core.novelToText(book).includes("林雾"));
  assert.match(exportWithVolumes(book, { format: "txt" }).text, /作者：林雾/);
  assert.ok(!exportWithVolumes(book, { format: "txt" }).text.startsWith("---"));
});

test("离线缓存升至 v63", () => {
  assert.match(swSrc, /mojian-novel-writer-v63/);
});
