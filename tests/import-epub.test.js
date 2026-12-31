"use strict";
/*
 * 传支柱回归：EPUB 导入（sw v60）。
 * 缺陷：墨间能导出 EPUB，却不能导入 EPUB——自己导出的书导不回来，
 * 从阅读器/投稿平台拿到的 EPUB 也进不了书架，只能先转 TXT 丢结构。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const root = path.join(__dirname, "..");
const core = require(path.join(root, "core.js"));
const docx = require(path.join(root, "docx.js"));
const importTools = require(path.join(root, "import-tools.js"));
const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");
const indexSrc = fs.readFileSync(path.join(root, "index.html"), "utf8");
const swSrc = fs.readFileSync(path.join(root, "sw.js"), "utf8");

// 最小 ZIP 写入（可 deflate），用来造外部阅读器风格的 EPUB
function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.data, "utf8");
    const method = f.deflate ? 8 : 0;
    const stored = f.deflate ? zlib.deflateRawSync(data) : data;
    const crc = docx.crc32(new Uint8Array(data));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, stored);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(stored.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + stored.length;
  }
  const cenSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cenSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, ...central, eocd]));
}

test("墨间导出的 EPUB 能导回来：书名/作者/简介/分卷/章节齐全，封面与目录页不算章", async () => {
  assert.equal(typeof importTools.parseEpub, "function");
  const bytes = core.buildEpub({
    title: "星渊 & 试炼",
    author: "测试作者",
    genre: "玄幻",
    tags: ["热血"],
    intro: "这是一个简介。",
    volumes: [
      { id: "v1", title: "第一卷 风起", intro: "卷一简介。" },
      { id: "v2", title: "第二卷 云涌" }
    ],
    chapters: [
      { title: "序章", content: "未分卷的序。", volumeId: null },
      { title: "第一章 出发", content: "第一段。\n\n第二段 & <符号>。", volumeId: "v1" },
      { title: "第二章 抵达", content: "卷二正文。", volumeId: "v2" },
      { title: "废稿", content: "不该出现。", volumeId: "v2", trashed: true }
    ]
  }, { coverSvg: '<svg xmlns="http://www.w3.org/2000/svg"><text>封面</text></svg>' });
  const parsed = await importTools.parseEpub(bytes);
  assert.equal(parsed.title, "星渊 & 试炼");
  assert.equal(parsed.author, "测试作者");
  assert.equal(parsed.intro, "这是一个简介。");
  assert.deepEqual(parsed.volumes.map(v => v.title), ["第一卷 风起", "第二卷 云涌"]);
  assert.equal(parsed.volumes[0].intro, "卷一简介。");
  assert.deepEqual(parsed.chapters.map(c => c.title), ["序章", "第一章 出发", "第二章 抵达"]);
  assert.equal(parsed.chapters[0].volumeId, undefined);
  assert.equal(parsed.chapters[1].volumeId, parsed.volumes[0].id);
  assert.equal(parsed.chapters[2].volumeId, parsed.volumes[1].id);
  assert.match(parsed.chapters[1].content, /第一段。\n\n第二段 & <符号>。/);
  assert.ok(!parsed.chapters.some(c => /不该出现/.test(c.content)));
});

test("外部 EPUB：deflate 压缩、OPF 在子目录、href 百分号编码、spine 顺序为准、实体解码", async () => {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>外部的书</dc:title><dc:creator>外人</dc:creator>
<dc:subject>都市</dc:subject><dc:description>外部简介</dc:description>
</metadata>
<manifest>
<item id="c2" href="Text/%E7%AC%AC%E4%BA%8C%E7%AB%A0.xhtml" media-type="application/xhtml+xml"/>
<item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
</manifest>
<spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`;
  const bytes = makeZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/pkg.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', deflate: true },
    { name: "OPS/pkg.opf", data: opf, deflate: true },
    { name: "OPS/Text/ch1.xhtml", data: '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title><style>p{color:red}</style></head><body><h1>第一章 开始</h1><p>他说&ldquo;走&rdquo;。</p><p>第二段<br/>换行。</p><script>alert(1)</script></body></html>', deflate: true },
    { name: "OPS/Text/第二章.xhtml", data: '<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>第二章 继续</h2><div><p>正文二。</p></div></body></html>', deflate: true }
  ]);
  const parsed = await importTools.parseEpub(bytes);
  assert.equal(parsed.title, "外部的书");
  assert.equal(parsed.author, "外人");
  assert.deepEqual(parsed.chapters.map(c => c.title), ["第一章 开始", "第二章 继续"]);
  assert.match(parsed.chapters[0].content, /他说“走”。/);
  assert.match(parsed.chapters[0].content, /第二段\n换行。/);
  assert.ok(!/alert|color/.test(parsed.chapters[0].content), "script/style 不进正文");
  assert.ok(!parsed.chapters[0].content.includes("第一章 开始"), "章标题不重复进正文");
});

test("坏文件人话报错：非 ZIP、无 OPF、带 DRM 加密", async () => {
  await assert.rejects(() => importTools.parseEpub(new Uint8Array([1, 2, 3])), /EPUB/);
  const noOpf = makeZip([{ name: "a.txt", data: "hi" }]);
  await assert.rejects(() => importTools.parseEpub(noOpf), /EPUB|OPF|container/);
  const drm = makeZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>' },
    { name: "META-INF/encryption.xml", data: '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><CipherData><CipherReference URI="OEBPS/ch1.xhtml"/></CipherData></EncryptedData></encryption>' },
    { name: "content.opf", data: '<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>x</dc:title></metadata><manifest/><spine/></package>' }
  ]);
  await assert.rejects(() => importTools.parseEpub(drm), /加密|DRM/);
});

test("导入菜单接线 EPUB", () => {
  assert.match(indexSrc, /id="importEpub"[^>]*accept="\.epub/);
  assert.match(appSrc, /bindImport\("#importEpub", importEpubFile\)/);
  assert.match(appSrc, /parseEpub/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v62";/);
});
