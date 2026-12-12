"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../core.js");
const { wordCount, splitChapters, novelToText, analyzeText, countMatches, findReplace, crc32, createZip, buildEpub } = core;

/* ---------- ZIP 解析小工具（只解析 store 格式的 local header） ---------- */
function parseZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = [];
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compSize = view.getUint32(offset + 18, true);
    const size = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.slice(nameStart, nameStart + nameLen));
    const data = bytes.slice(dataStart, dataStart + compSize);
    entries.push({ name, flags, method, crc, size, data, text: decoder.decode(data) });
    offset = dataStart + compSize;
  }
  // 中央目录 + 结束记录
  assert.equal(view.getUint32(offset, true), 0x02014b50, "local headers 之后应是中央目录");
  const eocd = bytes.length - 22;
  assert.equal(view.getUint32(eocd, true), 0x06054b50, "末尾应是 EOCD");
  assert.equal(view.getUint16(eocd + 10, true), entries.length, "EOCD 条目数应与 local header 数一致");
  assert.equal(view.getUint32(eocd + 16, true), offset, "EOCD 中央目录偏移应正确");
  return entries;
}

test("wordCount 去掉空白后计数", () => {
  assert.equal(wordCount(""), 0);
  assert.equal(wordCount("你好 世界"), 4);
  assert.equal(wordCount("第一章\n\n正文。\t "), 6);
  assert.equal(wordCount(null), 0);
  assert.equal(wordCount(undefined), 0);
});

test("splitChapters 中文数字章名", () => {
  const text = "第一章 雨夜\n雨下了一夜。\n\n第二章 铜钱\n铜钱在桌上。\n\n第十章 终局\n灯会散场。";
  const chapters = splitChapters(text);
  assert.deepEqual(chapters.map(c => c.title), ["第一章 雨夜", "第二章 铜钱", "第十章 终局"]);
  assert.equal(chapters[0].content, "雨下了一夜。");
  assert.equal(chapters[2].content, "灯会散场。");
});

test("splitChapters 阿拉伯数字与 Chapter", () => {
  const chapters = splitChapters("第1章 开始\n甲。\nChapter 2 Next\n乙。");
  assert.deepEqual(chapters.map(c => c.title), ["第1章 开始", "Chapter 2 Next"]);
});

test("splitChapters 无章名整篇为第一章", () => {
  const chapters = splitChapters("只是正文。\n\n没有标题。");
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].title, "第一章");
  assert.match(chapters[0].content, /只是正文/);
});

test("splitChapters 序章与章名前言", () => {
  const withPrologue = splitChapters("序章\n十年前的雨。\n\n第一章 现在\n雨又来了。");
  assert.deepEqual(withPrologue.map(c => c.title), ["序章", "第一章 现在"]);
  assert.equal(withPrologue[0].content, "十年前的雨。");

  const preface = splitChapters("写在前面的话。\n\n第一章 开始\n正文。");
  assert.deepEqual(preface.map(c => c.title), ["序章", "第一章 开始"]);
  assert.equal(preface[0].content, "写在前面的话。");
});

test("splitChapters 空文本与 CRLF", () => {
  assert.deepEqual(splitChapters(""), [{ title: "第一章", content: "" }]);
  const chapters = splitChapters("第一章 甲\r\n正文一。\r\n第二章 乙\r\n正文二。");
  assert.equal(chapters.length, 2);
  assert.equal(chapters[1].content, "正文二。");
});

test("novelToText 纯文本与 Markdown", () => {
  const novel = { title: "长安夜行", intro: "简介。", chapters: [
    { title: "第一章 雨夜", content: "雨。" },
    { title: "第二章 铜钱", content: "钱。" }
  ]};
  const txt = novelToText(novel);
  assert.match(txt, /^长安夜行\n\n简介。/);
  assert.match(txt, /第一章 雨夜\n\n雨。/);
  assert.match(txt, /第二章 铜钱\n\n钱。/);
  const md = novelToText(novel, true);
  assert.match(md, /^# 长安夜行/);
  assert.match(md, /## 第一章 雨夜/);
});

test("analyzeText 段落/句子/对话/最长段落", () => {
  const text = "他推开门。“你来了。”她说。\n\n雨还在下，街上没有人！真的吗？";
  const a = analyzeText(text);
  assert.equal(a.paragraphCount, 2);
  assert.equal(a.sentenceCount, 5); // 他推开门 / 你来了 / 她说 / 雨还在下，街上没有人 / 真的吗
  assert.equal(a.dialogueWords, 4); // “你来了。”含句号，与全文字数口径一致
  assert.ok(a.dialogueRatio > 0 && a.dialogueRatio < 1);
  assert.equal(a.longestParagraph, wordCount("雨还在下，街上没有人！真的吗？"));
  assert.ok(a.avgSentenceLength > 0);
  const empty = analyzeText("");
  assert.deepEqual(
    [empty.wordCount, empty.paragraphCount, empty.sentenceCount, empty.avgSentenceLength, empty.dialogueRatio, empty.longestParagraph],
    [0, 0, 0, 0, 0, 0]
  );
});

test("findReplace 字符串范围", () => {
  assert.deepEqual(findReplace("林晚来了，林晚走了。", "林晚", "沈照"), { text: "沈照来了，沈照走了。", count: 2 });
  assert.deepEqual(findReplace("abc", "", "x"), { text: "abc", count: 0 });
  assert.deepEqual(findReplace("abc", "z", "x"), { text: "abc", count: 0 });
  // 字面量匹配：正则特殊字符不生效
  assert.deepEqual(findReplace("a.b a.b axb", "a.b", "Q"), { text: "Q Q axb", count: 2 });
});

test("findReplace 本章与全书范围（不修改原数据）", () => {
  const chapters = [
    { id: "c1", title: "第一章", content: "林晚来了。" },
    { id: "c2", title: "第二章", content: "林晚走了，林晚又回来。" },
    { id: "c3", title: "第三章", content: "没有她。" }
  ];
  const one = findReplace(chapters, "林晚", "沈照", { scope: "chapter", chapterId: "c2" });
  assert.equal(one.count, 2);
  assert.equal(one.chapters[0].content, "林晚来了。");
  assert.equal(one.chapters[1].content, "沈照走了，沈照又回来。");
  assert.deepEqual(one.affectedIndexes, [1]);

  const all = findReplace(chapters, "林晚", "沈照", { scope: "book" });
  assert.equal(all.count, 3);
  assert.deepEqual(all.chapterCounts, [1, 2, 0]);
  assert.deepEqual(all.affectedIndexes, [0, 1]);

  // 原数组未被修改
  assert.equal(chapters[0].content, "林晚来了。");
  assert.equal(chapters[1].content, "林晚走了，林晚又回来。");

  assert.equal(countMatches(chapters, "林晚", { scope: "book" }), 3);
  assert.equal(countMatches(chapters, "林晚", { scope: "chapter", chapterIndex: 0 }), 1);
  assert.equal(countMatches("林晚林晚", "林晚"), 2);
  assert.equal(countMatches(chapters, "", { scope: "book" }), 0);
});

test("crc32 已知值", () => {
  assert.equal(crc32("123456789"), 0xCBF43926);
  assert.equal(crc32(""), 0);
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xCBF43926);
});

test("createZip 结构可解析（store 无压缩）", () => {
  const zip = createZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "目录/章节一.txt", data: "中文内容。" }
  ]);
  assert.ok(zip instanceof Uint8Array);
  const entries = parseZip(zip);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "mimetype");
  assert.equal(entries[0].method, 0);
  assert.equal(entries[0].text, "application/epub+zip");
  assert.equal(entries[0].crc, crc32("application/epub+zip"));
  assert.equal(entries[1].name, "目录/章节一.txt");
  assert.equal(entries[1].text, "中文内容。");
  assert.equal(entries[1].size, entries[1].data.length);
});

test("buildEpub 生成合法 EPUB 3 结构", () => {
  const epub = buildEpub({
    title: "长安夜行 & 铜钱",
    intro: "雨夜 <悬疑>。",
    chapters: [
      { title: "第一章 雨夜", content: "雨下了一夜。\n\n“你来了。”" },
      { title: "第二章 铜钱", content: "铜钱在桌上。" }
    ]
  });
  assert.ok(epub instanceof Uint8Array);
  const entries = parseZip(epub);
  const names = entries.map(e => e.name);
  // mimetype 必须是第一个且不压缩、内容精确
  assert.equal(names[0], "mimetype");
  assert.equal(entries[0].method, 0);
  assert.equal(entries[0].text, "application/epub+zip");
  for (const required of ["META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/style.css",
    "OEBPS/chapter-0001.xhtml", "OEBPS/chapter-0002.xhtml"]) {
    assert.ok(names.includes(required), `缺少 ${required}`);
  }
  const byName = Object.fromEntries(entries.map(e => [e.name, e.text]));
  assert.match(byName["META-INF/container.xml"], /OEBPS\/content\.opf/);
  const opf = byName["OEBPS/content.opf"];
  assert.match(opf, /长安夜行 &amp; 铜钱/); // 书名已 XML 转义
  assert.match(opf, /chapter-0001\.xhtml/);
  assert.match(opf, /chapter-0002\.xhtml/);
  assert.match(opf, /properties="nav"/);
  assert.match(opf, /<dc:language>zh-CN<\/dc:language>/);
  assert.match(byName["OEBPS/nav.xhtml"], /第一章 雨夜/);
  assert.match(byName["OEBPS/nav.xhtml"], /第二章 铜钱/);
  assert.match(byName["OEBPS/chapter-0001.xhtml"], /雨下了一夜。/);
  assert.match(byName["OEBPS/chapter-0001.xhtml"], /你来了/);
});

test("buildEpub 无章节时也能导出", () => {
  const entries = parseZip(buildEpub({ title: "空书", chapters: [] }));
  assert.equal(entries[0].text, "application/epub+zip");
  assert.ok(entries.some(e => e.name === "OEBPS/chapter-0001.xhtml"));
});

/* ---------- buildEpub 分卷导出 ---------- */

function volumeNovel() {
  return {
    title: "分卷之书",
    volumes: [
      { id: "v1", title: "第一卷 风起", intro: "卷一简介。" },
      { id: "v2", title: "第二卷 云涌" },
      { id: "v3", title: "空卷不应出现" }
    ],
    chapters: [
      { title: "第一章 入卷", content: "甲。", volumeId: "v1" },
      { title: "序章 未分", content: "乙。" },
      { title: "第二章 续", content: "丙。", volumeId: "v1" },
      { title: "回收站章不应出现", content: "丁。", volumeId: "v1", trashed: true },
      { title: "孤儿章", content: "戊。", volumeId: "不存在的卷" },
      { title: "第三章 卷二", content: "己。", volumeId: "v2" }
    ]
  };
}

test("buildEpub 带卷：卷标题页入 spine/manifest，nav 嵌套，未分卷在前、空卷省略、回收站不导出", () => {
  const entries = parseZip(buildEpub(volumeNovel()));
  const names = entries.map(e => e.name);
  assert.equal(names[0], "mimetype");
  assert.equal(entries[0].method, 0);
  // 未分卷章（序章、孤儿章）在前，其后逐卷：卷标题页 + 卷内章（组内书序）
  assert.deepEqual(names.slice(6), [
    "OEBPS/chapter-0001.xhtml", "OEBPS/chapter-0002.xhtml",
    "OEBPS/volume-0001.xhtml", "OEBPS/chapter-0003.xhtml", "OEBPS/chapter-0004.xhtml",
    "OEBPS/volume-0002.xhtml", "OEBPS/chapter-0005.xhtml"
  ]);
  const byName = Object.fromEntries(entries.map(e => [e.name, e.text]));
  assert.match(byName["OEBPS/chapter-0001.xhtml"], /序章 未分/);
  assert.match(byName["OEBPS/chapter-0002.xhtml"], /孤儿章/);
  assert.match(byName["OEBPS/volume-0001.xhtml"], /<h1>第一卷 风起<\/h1>/);
  assert.match(byName["OEBPS/volume-0001.xhtml"], /卷一简介。/);
  assert.match(byName["OEBPS/volume-0001.xhtml"], /epub:type="part"/);
  assert.match(byName["OEBPS/volume-0002.xhtml"], /<h1>第二卷 云涌<\/h1>/);
  // OPF manifest/spine 含卷标题页且顺序与文件一致
  const opf = byName["OEBPS/content.opf"];
  assert.match(opf, /<item id="vol-1" href="volume-0001\.xhtml"/);
  assert.match(opf, /<item id="vol-2" href="volume-0002\.xhtml"/);
  const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(spine, ["titlepage", "chap-1", "chap-2", "vol-1", "chap-3", "chap-4", "vol-2", "chap-5"]);
  // nav：卷为一级并链接卷标题页，章嵌套其下；未分卷章平铺在前
  const nav = byName["OEBPS/nav.xhtml"];
  assert.match(nav, /<li><a href="chapter-0001\.xhtml">序章 未分<\/a><\/li>/);
  assert.match(nav, /<li><a href="volume-0001\.xhtml">第一卷 风起<\/a>\n<ol>\n<li><a href="chapter-0003\.xhtml">第一章 入卷<\/a><\/li>/);
  assert.match(nav, /<li><a href="volume-0002\.xhtml">第二卷 云涌<\/a>/);
  // 空卷与回收站章全文不出现
  const allText = entries.map(e => e.text).join("\n");
  assert.ok(!allText.includes("空卷不应出现"));
  assert.ok(!allText.includes("回收站章不应出现"));
});

test("buildEpub 无卷/卷全为空时结构与旧版一致（条目名与内容逐项相同）", () => {
  const opts = { identifier: "urn:uuid:test", modified: new Date("2026-01-01T00:00:00Z") };
  const base = { title: "无卷之书", intro: "简介。", chapters: [
    { title: "第一章 甲", content: "甲。" },
    { title: "第二章 乙", content: "乙。", volumeId: "孤儿引用" }
  ]};
  const noVol = parseZip(buildEpub(base, opts));
  const emptyVol = parseZip(buildEpub(
    { ...base, volumes: [{ id: "v1", title: "没人归入的卷" }, { id: "", title: "非法卷" }, null] }, opts));
  assert.deepEqual(emptyVol.map(e => e.name), noVol.map(e => e.name));
  assert.deepEqual(emptyVol.map(e => e.text), noVol.map(e => e.text));
  assert.ok(!noVol.some(e => e.name.includes("volume-")));
  const byName = Object.fromEntries(noVol.map(e => [e.name, e.text]));
  assert.ok(!byName["OEBPS/style.css"].includes("volumepage"));
  assert.equal((byName["OEBPS/nav.xhtml"].match(/<ol>/g) || []).length, 1); // 平铺、无嵌套
});

test("buildEpub 卷名/卷简介 XML 转义，空白卷名补默认名，数字 id 与字符串 volumeId 等值", () => {
  const entries = parseZip(buildEpub({
    title: "转义之书",
    volumes: [{ id: 7, title: "  ", intro: "简介 <b> & \"引号\"" }, { id: "v2", title: "卷 <二> & 三" }],
    chapters: [
      { title: "第一章", content: "甲。", volumeId: "7" },
      { title: "第二章", content: "乙。", volumeId: "v2" }
    ]
  }));
  const byName = Object.fromEntries(entries.map(e => [e.name, e.text]));
  assert.match(byName["OEBPS/volume-0001.xhtml"], /<h1>第1卷<\/h1>/);
  assert.match(byName["OEBPS/volume-0001.xhtml"], /简介 &lt;b&gt; &amp; &quot;引号&quot;/);
  assert.match(byName["OEBPS/volume-0002.xhtml"], /<h1>卷 &lt;二&gt; &amp; 三<\/h1>/);
  assert.ok(!byName["OEBPS/nav.xhtml"].includes("卷 <二>"));
});

test("buildEpub 全部章节在回收站时导出占位第一章，不带回收站内容", () => {
  const entries = parseZip(buildEpub({
    title: "空书",
    volumes: [{ id: "v1", title: "第一卷" }],
    chapters: [{ title: "已删章不应出现", content: "秘密。", volumeId: "v1", trashed: true }]
  }));
  const names = entries.map(e => e.name);
  assert.ok(names.includes("OEBPS/chapter-0001.xhtml"));
  assert.ok(!names.some(n => n.includes("volume-")));
  assert.ok(!entries.map(e => e.text).join("\n").includes("已删章不应出现"));
});

/* ---------- TXT 导入切卷 ---------- */

test("splitChaptersWithVolumes 卷行切卷：卷简介、归属、未分卷序章", () => {
  const text = [
    "写在前面的话。",
    "",
    "第一卷 风起",
    "",
    "卷一简介。",
    "",
    "第一章 雨夜",
    "雨下了一夜。",
    "",
    "第二章 铜钱",
    "铜钱在桌上。",
    "",
    "第2卷 云涌",
    "",
    "第三章 潮汐",
    "潮水退了。",
  ].join("\n");
  const { chapters, volumes } = core.splitChaptersWithVolumes(text);
  assert.deepEqual(volumes, [
    { id: "volume-1", title: "第一卷 风起", intro: "卷一简介。" },
    { id: "volume-2", title: "第2卷 云涌", intro: "" },
  ]);
  assert.deepEqual(chapters, [
    { title: "序章", content: "写在前面的话。" },
    { title: "第一章 雨夜", content: "雨下了一夜。", volumeId: "volume-1" },
    { title: "第二章 铜钱", content: "铜钱在桌上。", volumeId: "volume-1" },
    { title: "第三章 潮汐", content: "潮水退了。", volumeId: "volume-2" },
  ]);
  // splitChapters 兼容旧调用：只回章节，卷行不再切成章
  assert.deepEqual(splitChapters(text), chapters);
});

test("splitChaptersWithVolumes 正文提及「第一卷」不误切", () => {
  const text = [
    "第一章 雨夜",
    "他翻到第一卷，想起十年前的往事。",
    "第一卷里记载的故事，他早已忘得一干二净。",
    "第一卷的故事很长，他讲了整整一夜也没有讲完。",
    "第一卷 风起，他回来了。",
    "",
    "第二章 潮汐",
    "潮水退了。",
    "第一卷完",
  ].join("\n");
  const { chapters, volumes } = core.splitChaptersWithVolumes(text);
  assert.deepEqual(volumes, []);
  assert.deepEqual(chapters.map(c => c.title), ["第一章 雨夜", "第二章 潮汐"]);
  assert.ok(chapters[0].content.includes("第一卷里记载的故事"));
  assert.ok(chapters[0].content.includes("第一卷 风起，他回来了。"));
  assert.ok(chapters[1].content.includes("第一卷完")); // 卷末标记不当新卷
});

test("splitChaptersWithVolumes 无卷文本与旧 splitChapters 一致", () => {
  const text = "第一章 雨夜\n雨下了一夜。\n\n第二章 铜钱\n铜钱在桌上。";
  const { chapters, volumes } = core.splitChaptersWithVolumes(text);
  assert.deepEqual(volumes, []);
  assert.deepEqual(chapters, [
    { title: "第一章 雨夜", content: "雨下了一夜。" },
    { title: "第二章 铜钱", content: "铜钱在桌上。" },
  ]);
  assert.deepEqual(core.splitChaptersWithVolumes(""), {
    chapters: [{ title: "第一章", content: "" }],
    volumes: [],
  });
});

test("splitChaptersWithVolumes 只有卷行与正文时正文合成一章归卷", () => {
  const { chapters, volumes } = core.splitChaptersWithVolumes("第一卷 风起\n\n雨下了一夜，他推开门。");
  assert.deepEqual(volumes, [{ id: "volume-1", title: "第一卷 风起", intro: "" }]);
  assert.deepEqual(chapters, [
    { title: "第一章", content: "雨下了一夜，他推开门。", volumeId: "volume-1" },
  ]);
});
