"use strict";
/*
 * 传支柱回归：DOCX 导入带回作者/简介/类型/标签（sw v68）。
 * 缺陷：v51 起 DOCX 导出把作者/简介/类型/标签写进 docProps/core.xml，
 * 但 parseDocx 只读 word/document.xml，正文开头的简介段落也被丢弃——
 * 自己导出的 DOCX 导回来，署名、简介、类型、标签全丢（EPUB/Markdown
 * 导入都已带元数据，唯独 DOCX 没有）。
 * 口径：core.xml 的 creator/description/subject/keywords 分别对应
 * 作者/简介/类型/标签（keywords 里与类型重复的一项剔除，导出时
 * keywords 本就含类型）；无 core 简介时正文标题后的前置段落作简介；
 * 只有 lastModifiedBy（最后修改人）不冒充作者；坏 core 不阻断导入。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { buildDocx, parseDocx } = require(path.join(root, "docx.js"));
const swSrc = fs.readFileSync(path.join(root, "sw.js"), "utf8");

/* 测试用独立 store ZIP 拼装（不复用被测实现） */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function buildStoreZip(entries) {
  const chunks = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function para(text, style) {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}
function manualDocx(bodyInner, coreXml) {
  const entries = [{
    name: "word/document.xml",
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${bodyInner}</w:body></w:document>`
  }];
  if (coreXml != null) entries.push({ name: "docProps/core.xml", data: coreXml });
  return buildStoreZip(entries);
}
function coreXml(inner) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/">' + inner + "</cp:coreProperties>";
}

test("自导出 DOCX 往返：作者/简介/类型/标签不丢，标签不重复类型", async () => {
  const novel = {
    title: "雾海孤灯", author: "沈砚", intro: "守塔人捡到一封来自海底的信。",
    genre: "悬疑", tags: ["海岛", "慢热"],
    chapters: [{ title: "第一章 雾起", content: "海雾漫过堤岸。" }]
  };
  const parsed = await parseDocx(buildDocx(novel));
  assert.equal(parsed.title, "雾海孤灯");
  assert.equal(parsed.author, "沈砚");
  assert.equal(parsed.intro, "守塔人捡到一封来自海底的信。");
  assert.equal(parsed.genre, "悬疑");
  assert.deepEqual(parsed.tags, ["海岛", "慢热"]);
  assert.equal(parsed.chapters.length, 1);
});

test("外部 DOCX：core 元数据实体解码、关键词多分隔符拆分去重、正文无书名时用 core 书名", async () => {
  const bytes = manualDocx(
    para("第一章 开场", "Heading2") + para("正文一句。"),
    coreXml(
      "<dc:title>外部之书</dc:title>" +
      "<dc:subject>科幻</dc:subject>" +
      "<dc:creator>阿&amp;贝</dc:creator>" +
      "<cp:keywords>机甲；星际, 科幻、机甲</cp:keywords>" +
      "<dc:description>简介第一行。\n简介第二行。</dc:description>"
    )
  );
  const parsed = await parseDocx(bytes);
  assert.equal(parsed.title, "外部之书");
  assert.equal(parsed.author, "阿&贝");
  assert.equal(parsed.genre, "科幻");
  assert.deepEqual(parsed.tags, ["机甲", "星际"]);
  assert.equal(parsed.intro, "简介第一行。\n简介第二行。");
});

test("无 core.xml：标题后的前置段落作简介，不再丢弃", async () => {
  const bytes = manualDocx(
    para("无属性之书", "Title") +
    para("这是简介第一段。") + para("简介第二段。") +
    para("第一章 起", "Heading2") + para("正文。"),
    null
  );
  const parsed = await parseDocx(bytes);
  assert.equal(parsed.title, "无属性之书");
  assert.equal(parsed.intro, "这是简介第一段。\n\n简介第二段。");
  assert.equal(parsed.chapters[0].content, "正文。");
});

test("无标题样式：第一段作书名、其余前置段落作简介", async () => {
  const bytes = manualDocx(
    para("纯文本书名") + para("紧随其后的简介。") +
    para("第一章 起") + para("正文。"),
    null
  );
  const parsed = await parseDocx(bytes);
  assert.equal(parsed.title, "纯文本书名");
  assert.equal(parsed.intro, "紧随其后的简介。");
  assert.equal(parsed.chapters.length, 1);
});

test("只有 lastModifiedBy 不冒充作者；坏 core.xml 不阻断导入", async () => {
  const onlyModifier = await parseDocx(manualDocx(
    para("某书", "Title") + para("第一章 起", "Heading2") + para("正文。"),
    coreXml("<cp:lastModifiedBy>编辑小王</cp:lastModifiedBy>")
  ));
  assert.ok(!onlyModifier.author, "最后修改人不应变成作者");

  const broken = await parseDocx(manualDocx(
    para("某书", "Title") + para("正文简介。") + para("第一章 起", "Heading2") + para("正文。"),
    "<<<不是 XML>>>"
  ));
  assert.equal(broken.title, "某书");
  assert.equal(broken.intro, "正文简介。");
  assert.equal(broken.chapters.length, 1);
});

test("离线缓存版本升至 v68", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v68";/);
});
