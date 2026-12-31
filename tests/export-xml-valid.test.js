"use strict";
/* 传支柱：导出的 EPUB/DOCX 必须是合法 XML，阅读器/Word 才打得开。
   此前 escXml/escapeXml 只转义 &<>"'，不清洗 XML 1.0 非法字符：
   从 Word/PDF/网页粘贴进正文的垂直制表符(U+000B)、换页符(U+000C)、
   其他控制字符(U+0000–U+0008/U+000E–U+001F)与 U+FFFE/U+FFFF 会原样
   进 EPUB 的 OPF/XHTML 与 DOCX 的 document.xml/core.xml，整包 XML
   不良构，阅读器拒开、Word 报损坏要求修复——传出去的成品打不开。
   现三处 XML 转义（core/docx/cover-tools）统一剥非法字符，
   合法字符（制表符、emoji 代理对等）逐字保留，本地数据不动。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../core.js");
const docx = require("../docx.js");
const coverTools = require("../cover-tools.js");

const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

function parseZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let pos = 0;
  while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    entries.push({ name, text: new TextDecoder().decode(bytes.subarray(dataStart, dataStart + size)) });
    pos = dataStart + size;
  }
  return entries;
}

// XML 1.0 非法字符（制表/换行/回车合法，不在此列）
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const DIRTY = "\u0000\u0008\u000B\u000C\u001F\uFFFE\uFFFF";

const dirtyBook = {
  title: `长${DIRTY}安夜行`, author: `沈${DIRTY}青`, genre: `古${DIRTY}风`,
  tags: [`悬${DIRTY}疑`], intro: `雨${DIRTY}夜铜钱。`,
  volumes: [{ id: "v1", title: `第一${DIRTY}卷`, intro: `卷${DIRTY}介` }],
  chapters: [{ title: `第一章${DIRTY}雨夜`, volumeId: "v1", content: `雨下${DIRTY}了一夜。\n\n他说：好。` }]
};

test("EPUB 全部 XML/XHTML 无非法字符，正文与元数据保留", () => {
  const svg = coverTools.renderCoverSvg(dirtyBook, { style: "classic", seed: "t1" });
  const entries = parseZip(core.buildEpub(dirtyBook, { coverSvg: svg }));
  assert.ok(entries.length > 3);
  for (const e of entries) {
    assert.doesNotMatch(e.text, ILLEGAL, `${e.name} 含 XML 非法字符`);
  }
  const all = entries.map(e => e.text).join("\n");
  assert.match(all, /长安夜行/);
  assert.match(all, /沈青/);
  assert.match(all, /雨下了一夜/);
  assert.match(all, /第一卷/);
});

test("DOCX 全部 XML 无非法字符，导入往返正文保留", async () => {
  const bytes = docx.buildDocx(dirtyBook);
  const entries = parseZip(bytes);
  assert.ok(entries.length > 3);
  for (const e of entries) {
    assert.doesNotMatch(e.text, ILLEGAL, `${e.name} 含 XML 非法字符`);
  }
  const all = entries.map(e => e.text).join("\n");
  assert.match(all, /长安夜行/);
  assert.match(all, /雨下了一夜/);
  const parsed = await docx.parseDocx(bytes);
  assert.equal(parsed.chapters.length, 1);
  assert.match(parsed.chapters[0].content, /雨下了一夜/);
  assert.doesNotMatch(parsed.chapters[0].content, ILLEGAL);
});

test("封面 SVG 转义剥非法字符与孤立代理，合法字符逐字保留", () => {
  assert.equal(coverTools.escapeXml(`a${DIRTY}b`), "ab");
  assert.equal(coverTools.escapeXml("孤\uD800立\uDC00"), "孤立");
  assert.equal(coverTools.escapeXml("好😀\t&<>\"'"), "好😀\t&amp;&lt;&gt;&quot;&apos;");
  const svg = coverTools.renderCoverSvg(dirtyBook, { style: "classic", seed: "t1" });
  assert.doesNotMatch(svg, ILLEGAL);
  assert.match(svg, /长安夜行|长/);
});

test("正常文本导出与旧版一致（emoji/标点不被误剥）", () => {
  const book = {
    title: "夜行😀", author: "沈青", intro: "简介。",
    chapters: [{ title: "第一章", content: "他说：“好。”😀\n\n第二段。" }]
  };
  const epubAll = parseZip(core.buildEpub(book)).map(e => e.text).join("\n");
  assert.match(epubAll, /夜行😀/);
  assert.match(epubAll, /他说：“好。”😀/);
  const docxAll = parseZip(docx.buildDocx(book)).map(e => e.text).join("\n");
  assert.match(docxAll, /夜行😀/);
  assert.match(docxAll, /他说：“好。”😀/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v62";/);
});
