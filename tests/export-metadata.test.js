"use strict";
/* 传支柱：导出成品像一本书——封面与元数据完整。
   此前 EPUB 导出没有封面（阅读器书架里是空白封面）、类型/标签不进
   dc:subject；DOCX 没有 docProps 文档属性（Word 里标题/作者/简介全空）；
   作品表单没有作者栏（封面提示写着「书名/类型/简介/作者」却无处填作者），
   作者只能靠导入带入，投稿/分享署名无处填。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core.js");
const docx = require("../docx.js");
const coverTools = require("../cover-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

// store-only ZIP 解析（EPUB/DOCX 均为 store）
function parseZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let pos = 0;
  while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = bytes.subarray(dataStart, dataStart + size);
    entries.push({ name, method, text: new TextDecoder().decode(data) });
    pos = dataStart + size;
  }
  return entries;
}
const byName = entries => Object.fromEntries(entries.map(e => [e.name, e.text]));

const book = {
  title: "长安夜行", author: "  沈青  ", genre: "古风悬疑",
  tags: ["悬疑", "古风悬疑", "  ", "探案"],
  intro: "雨夜铜钱。", coverColor: "#7c4a2d", coverStyle: "classic",
  createdAt: Date.UTC(2026, 0, 2, 3, 4, 5), updatedAt: Date.UTC(2026, 5, 6, 7, 8, 9),
  chapters: [{ title: "第一章 雨夜", content: "雨下了一夜。" }]
};

test("EPUB 带封面：cover.svg 入包、manifest 标 cover-image、封面页在 spine 最前", () => {
  const svg = coverTools.renderCoverSvg(book, { style: "classic", seed: "t1" });
  const entries = parseZip(core.buildEpub(book, { coverSvg: svg }));
  const files = byName(entries);
  assert.equal(entries[0].name, "mimetype");
  assert.ok(files["OEBPS/cover.svg"], "缺少封面图");
  assert.match(files["OEBPS/cover.svg"], /<svg/);
  assert.match(files["OEBPS/cover.svg"], /长安夜行/);
  const opf = files["OEBPS/content.opf"];
  assert.match(opf, /<item id="cover-image" href="cover\.svg" media-type="image\/svg\+xml" properties="cover-image"\/>/);
  assert.match(opf, /<meta name="cover" content="cover-image"\/>/);
  assert.ok(files["OEBPS/cover.xhtml"], "缺少封面页");
  assert.match(files["OEBPS/cover.xhtml"], /<img[^>]+src="cover\.svg"/);
  const spine = opf.slice(opf.indexOf("<spine>"));
  assert.ok(spine.indexOf('idref="cover"') > -1 && spine.indexOf('idref="cover"') < spine.indexOf('idref="titlepage"'),
    "封面页应在书名页之前");
});

test("EPUB 元数据：作者去空白、类型与标签进 dc:subject 且去重", () => {
  const files = byName(parseZip(core.buildEpub(book)));
  const opf = files["OEBPS/content.opf"];
  assert.match(opf, /<dc:creator>沈青<\/dc:creator>/);
  assert.match(opf, /<dc:subject>古风悬疑<\/dc:subject>/);
  assert.match(opf, /<dc:subject>悬疑<\/dc:subject>/);
  assert.match(opf, /<dc:subject>探案<\/dc:subject>/);
  assert.equal((opf.match(/<dc:subject>古风悬疑<\/dc:subject>/g) || []).length, 1, "类型与标签重复只留一条");
  assert.doesNotMatch(opf, /<dc:subject>\s*<\/dc:subject>/);
});

test("EPUB 无封面/坏封面时结构与旧版一致（不塞坏 SVG）", () => {
  const plain = byName(parseZip(core.buildEpub(book)));
  assert.ok(!plain["OEBPS/cover.svg"] && !plain["OEBPS/cover.xhtml"]);
  assert.doesNotMatch(plain["OEBPS/content.opf"], /cover-image/);
  for (const bad of ["", "不是svg", '<svg onload="alert(1)"></svg>',
    '<svg><script>alert(1)</script></svg>',
    '<svg><image href="https://evil.example/x.png"/></svg>',
    '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>', 123, null]) {
    const files = byName(parseZip(core.buildEpub(book, { coverSvg: bad })));
    assert.ok(!files["OEBPS/cover.svg"], `坏封面不应入包: ${String(bad).slice(0, 40)}`);
  }
});

test("DOCX 带文档属性：docProps/core.xml 含标题/作者/简介/类型/标签/时间", () => {
  const files = byName(parseZip(docx.buildDocx(book)));
  const coreXml = files["docProps/core.xml"];
  assert.ok(coreXml, "缺少 docProps/core.xml");
  assert.match(coreXml, /<dc:title>长安夜行<\/dc:title>/);
  assert.match(coreXml, /<dc:creator>沈青<\/dc:creator>/);
  assert.match(coreXml, /<dc:description>雨夜铜钱。<\/dc:description>/);
  assert.match(coreXml, /<dc:subject>古风悬疑<\/dc:subject>/);
  assert.match(coreXml, /<cp:keywords>悬疑; 古风悬疑; 探案<\/cp:keywords>|<cp:keywords>[^<]*探案[^<]*<\/cp:keywords>/);
  assert.match(coreXml, /<dcterms:created[^>]*>2026-01-02T03:04:05Z<\/dcterms:created>/);
  assert.match(coreXml, /<dcterms:modified[^>]*>2026-06-06T07:08:09Z<\/dcterms:modified>/);
  // content types 与包关系必须登记，否则 Word 忽略/报损坏
  assert.match(files["[Content_Types].xml"],
    /PartName="\/docProps\/core\.xml" ContentType="application\/vnd\.openxmlformats-package\.core-properties\+xml"/);
  assert.match(files["_rels/.rels"],
    /Type="http:\/\/schemas\.openxmlformats\.org\/package\/2006\/relationships\/metadata\/core-properties" Target="docProps\/core\.xml"/);
});

test("DOCX 元数据转义与缺字段兜底、导入往返不受影响", async () => {
  const evil = { ...book, title: 'A & <B> "C"', author: "x</dc:creator><script>1" };
  const files = byName(parseZip(docx.buildDocx(evil)));
  assert.match(files["docProps/core.xml"], /A &amp; &lt;B&gt;/);
  assert.doesNotMatch(files["docProps/core.xml"], /<script>/);
  const bare = byName(parseZip(docx.buildDocx({ title: "无名", chapters: [] })));
  assert.ok(bare["docProps/core.xml"]);
  assert.doesNotMatch(bare["docProps/core.xml"], /NaN|Invalid/);
  const parsed = await docx.parseDocx(docx.buildDocx(book));
  assert.equal(parsed.chapters.length, 1);
  assert.match(parsed.chapters[0].content, /雨下了一夜/);
});

test("作品表单可填作者、EPUB 导出传封面（app 接线）", () => {
  assert.match(appSrc, /id="fAuthor"/);
  assert.match(appSrc, /\$\("#fAuthor"\)\.value\.trim\(\)/);
  assert.match(appSrc, /buildEpub\(view, \{ coverSvg: coverSvgFor\(view\) \}\)/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v62";/);
});
