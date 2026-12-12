"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../import-tools.js");
const {
  parseMarkdownNovel, parseHtmlNovel,
  detectEncodingHint, decodeTextBytes, mergeImportedChapters,
} = tools;

/* ---------- parseMarkdownNovel：基本结构 ---------- */

test("parseMarkdownNovel # 书名 + 简介 + ## 章节", () => {
  const md = [
    "# 雾港来信",
    "",
    "一封没有署名的信，寄到了雾港。",
    "",
    "## 第一章 雨夜",
    "",
    "雨下了一夜。",
    "",
    "他推开门。",
    "",
    "## 第二章 潮汐",
    "",
    "潮水退了。",
  ].join("\n");
  const r = parseMarkdownNovel(md, "备用名");
  assert.equal(r.title, "雾港来信");
  assert.equal(r.intro, "一封没有署名的信，寄到了雾港。");
  assert.equal(r.genre, "");
  assert.deepEqual(r.tags, []);
  assert.deepEqual(r.chapters, [
    { title: "第一章 雨夜", content: "雨下了一夜。\n\n他推开门。" },
    { title: "第二章 潮汐", content: "潮水退了。" },
  ]);
});

test("parseMarkdownNovel 无书名时 # 也可以是章节", () => {
  const md = "# 第一章 雨夜\n\n雨下了一夜。\n\n# 第二章 潮汐\n\n潮水退了。\n";
  const r = parseMarkdownNovel(md, "雾港来信");
  assert.equal(r.title, "雾港来信");
  assert.deepEqual(r.chapters.map((c) => c.title), ["第一章 雨夜", "第二章 潮汐"]);
  assert.equal(r.chapters[0].content, "雨下了一夜。");
});

test("parseMarkdownNovel 多个 # 且首个非章名：首个书名、其余章节", () => {
  const md = "# 雾港来信\n\n# 雨夜\n\n雨下了一夜。\n\n# 潮汐\n\n潮水退了。\n";
  const r = parseMarkdownNovel(md);
  assert.equal(r.title, "雾港来信");
  assert.deepEqual(r.chapters.map((c) => c.title), ["雨夜", "潮汐"]);
});

test("parseMarkdownNovel 无标题时按「第X章」切分，前言作简介", () => {
  const md = "雾港的故事。\n\n第一章 雨夜\n雨下了一夜。\n\n第二章 潮汐\n潮水退了。\n";
  const r = parseMarkdownNovel(md, "雾港来信");
  assert.equal(r.title, "雾港来信");
  assert.equal(r.intro, "雾港的故事。");
  assert.deepEqual(r.chapters, [
    { title: "第一章 雨夜", content: "雨下了一夜。" },
    { title: "第二章 潮汐", content: "潮水退了。" },
  ]);
});

test("parseMarkdownNovel 只有书名 + 正文、或完全无标题：整篇一章", () => {
  const withTitle = parseMarkdownNovel("# 雾港来信\n\n雨下了一夜。\n他推开门。\n");
  assert.equal(withTitle.title, "雾港来信");
  assert.deepEqual(withTitle.chapters, [{ title: "第一章", content: "雨下了一夜。\n他推开门。" }]);
  assert.equal(withTitle.intro, "");

  const plain = parseMarkdownNovel("雨下了一夜。", "雾港来信");
  assert.equal(plain.title, "雾港来信");
  assert.deepEqual(plain.chapters, [{ title: "第一章", content: "雨下了一夜。" }]);

  const empty = parseMarkdownNovel("", "");
  assert.equal(empty.title, "未命名小说");
  assert.deepEqual(empty.chapters, [{ title: "第一章", content: "" }]);
  assert.deepEqual(parseMarkdownNovel(null).chapters, [{ title: "第一章", content: "" }]);
});

test("parseMarkdownNovel 书名下正文含纯文本第X章行时也能切章", () => {
  const md = "# 雾港来信\n\n简介一句。\n\n第一章 雨夜\n雨下了一夜。\n\n第二章 潮汐\n潮水退了。\n";
  const r = parseMarkdownNovel(md);
  assert.equal(r.intro, "简介一句。");
  assert.deepEqual(r.chapters.map((c) => c.title), ["第一章 雨夜", "第二章 潮汐"]);
});

/* ---------- parseMarkdownNovel：front matter ---------- */

test("parseMarkdownNovel front matter 提取 title/author/genre/tags/intro", () => {
  const md = [
    "---",
    "title: 雾港来信",
    "author: \"林雾\"",
    "genre: 悬疑",
    "tags: [雾港, 来信, 慢热]",
    "description: 一封没有署名的信。",
    "date: 2026-12-11",
    "---",
    "",
    "## 第一章 雨夜",
    "",
    "雨下了一夜。",
  ].join("\n");
  const r = parseMarkdownNovel(md, "备用名");
  assert.equal(r.title, "雾港来信");
  assert.equal(r.author, "林雾");
  assert.equal(r.genre, "悬疑");
  assert.deepEqual(r.tags, ["雾港", "来信", "慢热"]);
  assert.equal(r.intro, "一封没有署名的信。");
  assert.deepEqual(r.chapters, [{ title: "第一章 雨夜", content: "雨下了一夜。" }]);
});

test("parseMarkdownNovel front matter tags 列表写法与中文键名", () => {
  const md = [
    "---",
    "书名: 雾港来信",
    "作者: 林雾",
    "类型: 悬疑",
    "标签:",
    "  - 雾港",
    "  - 来信",
    "简介: |",
    "  第一行简介。",
    "  第二行简介。",
    "---",
    "# 第一章 雨夜",
    "",
    "雨下了一夜。",
  ].join("\n");
  const r = parseMarkdownNovel(md);
  assert.equal(r.title, "雾港来信");
  assert.equal(r.author, "林雾");
  assert.equal(r.genre, "悬疑");
  assert.deepEqual(r.tags, ["雾港", "来信"]);
  assert.equal(r.intro, "第一行简介。\n第二行简介。");
  // front matter 已有书名，# 第一章 是章节而非书名
  assert.deepEqual(r.chapters.map((c) => c.title), ["第一章 雨夜"]);
});

test("parseMarkdownNovel 未闭合的 --- 不是 front matter，不吞正文", () => {
  const md = "---\n雨下了一夜。\n他推开门。\n";
  const r = parseMarkdownNovel(md, "雾港来信");
  assert.equal(r.chapters[0].content, "雨下了一夜。\n他推开门。");
});

/* ---------- parseMarkdownNovel：标记清洗 ---------- */

test("parseMarkdownNovel 清洗引用/图片/链接/强调/代码/列表/分隔线", () => {
  const md = [
    "# 雾港来信",
    "",
    "## 第一章 雨夜",
    "",
    "> 雨下了一夜，**他**推开*门*。",
    "> > 信封上写着 `雾港` 两个字。",
    "",
    "![封面](cover.png)",
    "他打开[那封信](https://example.com/letter)，~~犹豫~~了很久。",
    "",
    "- 第一件事",
    "- 第二件事",
    "",
    "---",
    "",
    "```",
    "纸条：今晚涨潮。",
    "```",
    "",
    "### 小节标题",
    "",
    "尾声 &amp; 告别<br>第二行",
  ].join("\n");
  const r = parseMarkdownNovel(md);
  assert.equal(r.chapters.length, 1);
  const content = r.chapters[0].content;
  assert.ok(content.includes("雨下了一夜，他推开门。"), content);
  assert.ok(content.includes("信封上写着 雾港 两个字。"), content);
  assert.ok(!content.includes("cover.png"), content);
  assert.ok(content.includes("他打开那封信，犹豫了很久。"), content);
  assert.ok(content.includes("第一件事\n第二件事"), content);
  assert.ok(content.includes("纸条：今晚涨潮。"), content);
  assert.ok(content.includes("小节标题"), content);
  assert.ok(content.includes("尾声 & 告别\n第二行"), content);
  assert.ok(!/[*`>#~]/.test(content.replace("小节标题", "")), content);
});

/* ---------- parseHtmlNovel ---------- */

test("parseHtmlNovel title/h1 书名、h2/h3 章节、p 段落、br 换行、实体反转义", () => {
  const html = [
    "<!DOCTYPE html><html><head>",
    "<title>雾港来信 - 某站</title>",
    "<meta name=\"author\" content=\"林雾\">",
    "<meta name=\"description\" content=\"一封没有署名的信。\">",
    "<style>p{color:red}</style>",
    "</head><body>",
    "<h1 class=\"book\">雾港来信</h1>",
    "<p>简介段落 &amp; 前言。</p>",
    "<h2 id=\"c1\">第一章 <span>雨夜</span></h2>",
    "<p>雨下了一夜，&ldquo;他&rdquo;推开门。</p>",
    "<p>信封上写着&nbsp;雾港<br>第二行 &#8212; 完。</p>",
    "<script>alert(1)</script>",
    "<!-- 注释里的第二章 -->",
    "<h3>第二章 潮汐</h3>",
    "<p>潮水退了 &lt;真的&gt;。</p>",
    "</body></html>",
  ].join("\n");
  const r = parseHtmlNovel(html, "备用名");
  assert.equal(r.title, "雾港来信"); // h1 赢过带站点后缀的 <title>
  assert.equal(r.author, "林雾");
  assert.ok(r.intro.includes("一封没有署名的信。"), r.intro);
  assert.ok(r.intro.includes("简介段落 & 前言。"), r.intro);
  assert.deepEqual(r.chapters.map((c) => c.title), ["第一章 雨夜", "第二章 潮汐"]);
  assert.equal(
    r.chapters[0].content,
    "雨下了一夜，“他”推开门。\n\n信封上写着 雾港\n第二行 — 完。"
  );
  assert.equal(r.chapters[1].content, "潮水退了 <真的>。");
  assert.ok(!JSON.stringify(r).includes("alert"));
  assert.ok(!JSON.stringify(r).includes("注释里"));
});

test("parseHtmlNovel Word 导出杂质：MsoNormal、o:p、条件注释、嵌套 span", () => {
  const html = [
    "<html xmlns:o=\"urn:schemas-microsoft-com:office:office\"><head>",
    "<title>雾港来信</title>",
    "<!--[if gte mso 9]><xml><o:DocumentProperties></o:DocumentProperties></xml><![endif]-->",
    "<style><!-- p.MsoNormal{margin:0} --></style>",
    "</head><body lang=ZH-CN>",
    "<p class=MsoNormal><b><span style='font-size:16pt'>第一章 雨夜<o:p></o:p></span></b></p>",
    "<p class=MsoNormal><span>雨下了一夜。</span><o:p></o:p></p>",
    "<p class=MsoNormal>他推开<font face=\"宋体\">门</font>。</p>",
    "</body></html>",
  ].join("\n");
  const r = parseHtmlNovel(html);
  assert.equal(r.title, "雾港来信");
  // 无 h2/h3 时按纯文本「第一章」行切分
  assert.deepEqual(r.chapters, [
    { title: "第一章 雨夜", content: "雨下了一夜。\n\n他推开门。" },
  ]);
});

test("parseHtmlNovel 无章节标题时整篇一章；空输入有兜底", () => {
  const r = parseHtmlNovel("<html><body><p>雨下了一夜。</p><p>他推开门。</p></body></html>", "雾港来信");
  assert.equal(r.title, "雾港来信");
  assert.deepEqual(r.chapters, [{ title: "第一章", content: "雨下了一夜。\n\n他推开门。" }]);

  const empty = parseHtmlNovel("", "");
  assert.equal(empty.title, "未命名小说");
  assert.deepEqual(empty.chapters, [{ title: "第一章", content: "" }]);
});

/* ---------- 编码提示与解码 ---------- */

test("detectEncodingHint BOM 判定 utf-8 / utf-16le / utf-16be", () => {
  const utf8 = new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from("中文", "utf8")]);
  assert.deepEqual(
    (({ encoding, confidence }) => ({ encoding, confidence }))(detectEncodingHint(utf8)),
    { encoding: "utf-8", confidence: 0.99 }
  );

  const leBody = Buffer.from("第一章 雨夜\n雨下了一夜。", "utf16le");
  const utf16le = new Uint8Array([0xFF, 0xFE, ...leBody]);
  const hintLe = detectEncodingHint(utf16le);
  assert.equal(hintLe.encoding, "utf-16le");
  assert.equal(hintLe.confidence, 0.99);
  assert.ok(hintLe.reason.includes("BOM"));

  // 手工构造 UTF-16BE BOM 字节：「中文」= U+4E2D U+6587
  const utf16be = new Uint8Array([0xFE, 0xFF, 0x4E, 0x2D, 0x65, 0x87]);
  assert.equal(detectEncodingHint(utf16be).encoding, "utf-16be");
  assert.equal(decodeTextBytes(utf16be, "utf-16be"), "中文");
});

test("detectEncodingHint 无 BOM 的 UTF-8 中文与纯 ASCII", () => {
  const utf8 = new Uint8Array(Buffer.from("第一章 雨夜，雨下了一夜。", "utf8"));
  const hint = detectEncodingHint(utf8);
  assert.equal(hint.encoding, "utf-8");
  assert.ok(hint.confidence >= 0.9);

  const ascii = new Uint8Array(Buffer.from("Chapter 1\nIt rained.", "ascii"));
  const hintAscii = detectEncodingHint(ascii);
  assert.equal(hintAscii.encoding, "utf-8");
  assert.ok(hintAscii.confidence < 0.9); // ASCII 与 GBK 兼容，不给高置信

  assert.equal(detectEncodingHint(new Uint8Array(0)).encoding, "utf-8");
});

test("detectEncodingHint GBK 字节样本提示 gbk（启发式）", () => {
  // 「第一章 雨夜\n雨下了一夜，他推开门。」的 GBK 字节
  const gbk = new Uint8Array([
    0xB5, 0xDA, 0xD2, 0xBB, 0xD5, 0xC2, 0x20, 0xD3, 0xEA, 0xD2, 0xB9, 0x0A,
    0xD3, 0xEA, 0xCF, 0xC2, 0xC1, 0xCB, 0xD2, 0xBB, 0xD2, 0xB9, 0xA3, 0xAC,
    0xCB, 0xFB, 0xCD, 0xC6, 0xBF, 0xAA, 0xC3, 0xC5, 0xA1, 0xA3,
  ]);
  const hint = detectEncodingHint(gbk);
  assert.equal(hint.encoding, "gbk");
  assert.ok(hint.confidence >= 0.5 && hint.confidence < 0.99, String(hint.confidence));
  assert.ok(hint.reason.includes("GBK"));
  // 提示的标签可以直接拿去解码
  assert.equal(decodeTextBytes(gbk, hint.encoding), "第一章 雨夜\n雨下了一夜，他推开门。");
  // 省略标签时自动按提示解码
  assert.equal(decodeTextBytes(gbk), "第一章 雨夜\n雨下了一夜，他推开门。");
});

test("decodeTextBytes 去 BOM、标签别名与未知标签回退", () => {
  const leBody = Buffer.from("第一章", "utf16le");
  const utf16le = new Uint8Array([0xFF, 0xFE, ...leBody]);
  assert.equal(decodeTextBytes(utf16le, "utf-16le"), "第一章");
  assert.equal(decodeTextBytes(utf16le, "utf-16"), "第一章");

  const utf8Bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from("中文", "utf8")]);
  assert.equal(decodeTextBytes(utf8Bom, "utf8"), "中文");

  // gb2312 别名走 gbk 解码；「中文」的 GBK 字节 D6D0 CEC4
  assert.equal(decodeTextBytes(new Uint8Array([0xD6, 0xD0, 0xCE, 0xC4]), "gb2312"), "中文");

  // 未知标签回退到编码提示，不抛错
  assert.equal(decodeTextBytes(utf8Bom, "x-unknown-encoding"), "中文");

  // ArrayBuffer 与普通数组也可
  assert.equal(decodeTextBytes(utf8Bom.buffer.slice(0), "utf-8"), "中文");
  assert.equal(decodeTextBytes([0x41, 0x42], "utf-8"), "AB");
  assert.throws(() => decodeTextBytes("中文", "utf-8"), TypeError);
});

/* ---------- mergeImportedChapters ---------- */

test("mergeImportedChapters append 全部追加（含同名）且不改入参", () => {
  const existing = Object.freeze([Object.freeze({ id: "a", title: "第一章", content: "旧正文" })]);
  const imported = Object.freeze([Object.freeze({ title: "第一章", content: "新正文" })]);
  const r = mergeImportedChapters(existing, imported, "append");
  assert.equal(r.chapters.length, 2);
  assert.equal(r.chapters[0].id, "a");
  assert.equal(r.chapters[1].content, "新正文");
  assert.deepEqual(r.stats, {
    strategy: "append", existingCount: 1, importedCount: 1,
    added: 1, filled: 0, skipped: 0, total: 2,
  });
  assert.equal(existing.length, 1);
  // 省略策略默认 append
  assert.equal(mergeImportedChapters(existing, imported).stats.strategy, "append");
});

test("mergeImportedChapters skip-duplicate-title 跳过同名章（含本批重复）", () => {
  const existing = [
    { title: "第一章 雨夜", content: "旧一" },
    { title: "第二章 潮汐", content: "旧二" },
  ];
  const imported = [
    { title: " 第一章 雨夜 ", content: "新一" },
    { title: "第三章 涨潮", content: "新三" },
    { title: "第三章 涨潮", content: "新三副本" },
  ];
  const r = mergeImportedChapters(existing, imported, "skip-duplicate-title");
  assert.deepEqual(r.chapters.map((c) => c.title), ["第一章 雨夜", "第二章 潮汐", "第三章 涨潮"]);
  assert.equal(r.chapters[0].content, "旧一");
  assert.equal(r.stats.added, 1);
  assert.equal(r.stats.skipped, 2);
  assert.equal(r.stats.total, 3);
  assert.equal(existing.length, 2);
});

test("mergeImportedChapters replace-empty 同名空章填入、同名非空跳过", () => {
  const existing = [
    { id: "a", title: "第一章 雨夜", content: "已写好的正文" },
    { id: "b", title: "第二章 潮汐", content: "  " },
  ];
  const imported = [
    { title: "第一章 雨夜", content: "导入版第一章" },
    { title: "第二章 潮汐", content: "导入版第二章" },
  ];
  const r = mergeImportedChapters(existing, imported, "replace-empty");
  assert.equal(r.chapters.length, 2);
  assert.equal(r.chapters[0].content, "已写好的正文"); // 不覆盖已有正文
  assert.equal(r.chapters[1].content, "导入版第二章"); // 空章被填
  assert.equal(r.chapters[1].id, "b");                 // 保留现有章字段
  assert.equal(r.stats.filled, 1);
  assert.equal(r.stats.skipped, 1);
  assert.equal(r.stats.added, 0);
  assert.equal(existing[1].content, "  ");             // 入参未被修改
});

test("mergeImportedChapters replace-empty 新名先填空章、无空章再追加", () => {
  // 新书只有一个空的第一章，导入整本：第一章填入空位，其余追加
  const existing = [{ id: "only", title: "第一章", content: "" }];
  const imported = [
    { title: "第一章 雨夜", content: "雨下了一夜。" },
    { title: "第二章 潮汐", content: "潮水退了。" },
  ];
  const r = mergeImportedChapters(existing, imported, "replace-empty");
  assert.deepEqual(r.chapters, [
    { id: "only", title: "第一章 雨夜", content: "雨下了一夜。" },
    { title: "第二章 潮汐", content: "潮水退了。" },
  ]);
  assert.equal(r.stats.filled, 1);
  assert.equal(r.stats.added, 1);
  assert.equal(existing[0].title, "第一章");
});

test("mergeImportedChapters 空入参与未知策略", () => {
  const r = mergeImportedChapters(null, null, "append");
  assert.deepEqual(r.chapters, []);
  assert.equal(r.stats.total, 0);
  assert.throws(() => mergeImportedChapters([], [], "overwrite"), /未知的导入合并策略/);
});

/* ---------- 导入分卷还原（Markdown / HTML） ---------- */

test("parseMarkdownNovel ## 第X卷 切卷、### 章归卷、卷简介归 intro", () => {
  const md = [
    "# 分卷之书",
    "",
    "全书简介。",
    "",
    "### 序章",
    "",
    "未分卷正文。",
    "",
    "## 第一卷 风起",
    "",
    "卷一简介。",
    "",
    "### 第一章 入卷",
    "",
    "甲。",
    "",
    "## 第二卷 云涌",
    "",
    "### 第二章 卷二",
    "",
    "乙。",
  ].join("\n");
  const r = parseMarkdownNovel(md, "备用名");
  assert.equal(r.title, "分卷之书");
  assert.equal(r.intro, "全书简介。");
  assert.deepEqual(r.volumes, [
    { id: "volume-1", title: "第一卷 风起", intro: "卷一简介。" },
    { id: "volume-2", title: "第二卷 云涌", intro: "" },
  ]);
  assert.deepEqual(r.chapters, [
    { title: "序章", content: "未分卷正文。" },
    { title: "第一章 入卷", content: "甲。", volumeId: "volume-1" },
    { title: "第二章 卷二", content: "乙。", volumeId: "volume-2" },
  ]);
});

test("parseMarkdownNovel 纯文本卷行切卷，正文提及不误切", () => {
  const md = [
    "# 雾港来信",
    "",
    "第一卷 风起",
    "",
    "第一章 雨夜",
    "雨下了一夜。",
    "他翻到第一卷，想起十年前的往事。",
    "第一卷里记载的故事，他早已忘得一干二净。",
    "",
    "第二卷 云涌",
    "",
    "第二章 潮汐",
    "潮水退了。",
  ].join("\n");
  const r = parseMarkdownNovel(md);
  assert.equal(r.title, "雾港来信");
  assert.deepEqual(r.volumes.map((v) => v.title), ["第一卷 风起", "第二卷 云涌"]);
  assert.deepEqual(r.chapters, [
    {
      title: "第一章 雨夜",
      content: "雨下了一夜。\n他翻到第一卷，想起十年前的往事。\n第一卷里记载的故事，他早已忘得一干二净。",
      volumeId: "volume-1",
    },
    { title: "第二章 潮汐", content: "潮水退了。", volumeId: "volume-2" },
  ]);
});

test("parseMarkdownNovel 无卷时 volumes=[]、### 仍是小节段落（旧行为）", () => {
  const r = parseMarkdownNovel("# 雾港\n\n## 第一章 雨\n\n雨。\n\n### 小节标题\n\n尾。\n");
  assert.deepEqual(r.volumes, []);
  assert.deepEqual(r.chapters, [
    { title: "第一章 雨", content: "雨。\n\n小节标题\n\n尾。" },
  ]);
});

test("带分卷 TXT/Markdown 导出→导入往返卷结构一致", () => {
  const { exportWithVolumes } = require("../volume-tools.js");
  const { splitChaptersWithVolumes } = require("../core.js");
  const novel = {
    title: "分卷之书",
    intro: "全书简介。",
    volumes: [
      { id: "v1", title: "第一卷 风起", intro: "卷一简介。" },
      { id: "v2", title: "第二卷 云涌" },
    ],
    chapters: [
      { title: "第一章 入卷", content: "甲。", volumeId: "v1" },
      { title: "第二章 卷二", content: "乙。", volumeId: "v2" },
    ],
  };
  const md = exportWithVolumes(novel, { format: "md" }).text;
  const fromMd = parseMarkdownNovel(md, "备用名");
  assert.equal(fromMd.title, "分卷之书");
  assert.deepEqual(fromMd.volumes, [
    { id: "volume-1", title: "第一卷 风起", intro: "卷一简介。" },
    { id: "volume-2", title: "第二卷 云涌", intro: "" },
  ]);
  assert.deepEqual(fromMd.chapters, [
    { title: "第一章 入卷", content: "甲。", volumeId: "volume-1" },
    { title: "第二章 卷二", content: "乙。", volumeId: "volume-2" },
  ]);

  const txt = exportWithVolumes(novel, { format: "txt" }).text;
  const fromTxt = splitChaptersWithVolumes(txt);
  assert.deepEqual(fromTxt.volumes, fromMd.volumes);
  // TXT 首部书名+简介按旧行为成未分卷「序章」，卷内章归属一致
  assert.deepEqual(fromTxt.chapters.slice(1), fromMd.chapters);
});

test("parseHtmlNovel h2 卷标题切卷、h2 章归卷", () => {
  const html = [
    "<html><head><title>分卷之书</title></head><body>",
    "<h1>分卷之书</h1>",
    "<h2>第一卷 风起</h2>",
    "<p>卷一简介。</p>",
    "<h2>第一章 入卷</h2>",
    "<p>甲。</p>",
    "<h2>第二卷 云涌</h2>",
    "<h2>第二章 卷二</h2>",
    "<p>乙。</p>",
    "</body></html>",
  ].join("\n");
  const r = parseHtmlNovel(html, "备用名");
  assert.equal(r.title, "分卷之书");
  assert.deepEqual(r.volumes, [
    { id: "volume-1", title: "第一卷 风起", intro: "卷一简介。" },
    { id: "volume-2", title: "第二卷 云涌", intro: "" },
  ]);
  assert.deepEqual(r.chapters, [
    { title: "第一章 入卷", content: "甲。", volumeId: "volume-1" },
    { title: "第二章 卷二", content: "乙。", volumeId: "volume-2" },
  ]);
});
