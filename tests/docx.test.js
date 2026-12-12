'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const { buildDocx, parseDocx } = require('../docx.js');

/* ---------- 测试用独立 ZIP 工具（不复用被测实现） ---------- */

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

// entries: [{ name, data: Buffer, method: 0=store | 8=deflate }]
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const stored = entry.method === 8 ? zlib.deflateRawSync(entry.data) : entry.data;
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, stored);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(stored.length, 20);
    header.writeUInt32LE(entry.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += 30 + name.length + stored.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

// 顺序解析 local file headers（仅适用于 store），返回 Map<name, Buffer>
function readStoreZip(bytes) {
  const buf = Buffer.from(bytes);
  const files = new Map();
  let pos = 0;
  while (pos + 4 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const method = buf.readUInt16LE(pos + 8);
    const crc = buf.readUInt32LE(pos + 14);
    const compressedSize = buf.readUInt32LE(pos + 18);
    const uncompressedSize = buf.readUInt32LE(pos + 22);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.toString('utf8', pos + 30, pos + 30 + nameLen);
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = buf.subarray(dataStart, dataStart + compressedSize);
    assert.equal(method, 0, `${name} 应为 store`);
    assert.equal(compressedSize, uncompressedSize, `${name} store 时两尺寸应相等`);
    assert.equal(crc32(data), crc, `${name} CRC32 应匹配`);
    files.set(name, Buffer.from(data));
    pos = dataStart + compressedSize;
  }
  // local headers 之后应是中央目录，文件尾是 EOCD
  assert.equal(buf.readUInt32LE(pos), 0x02014b50, '应有中央目录');
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50, '应有 EOCD');
  assert.equal(buf.readUInt16LE(buf.length - 22 + 10), files.size, 'EOCD 条目数应匹配');
  return files;
}

function manualDocx(documentXml, { deflate = false, stylesXml = null } = {}) {
  const method = deflate ? 8 : 0;
  const entries = [
    {
      name: '[Content_Types].xml',
      method,
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>', 'utf8')
    },
    {
      name: '_rels/.rels',
      method,
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>', 'utf8')
    },
    { name: 'word/document.xml', method, data: Buffer.from(documentXml, 'utf8') }
  ];
  if (stylesXml) {
    entries.push({ name: 'word/styles.xml', method, data: Buffer.from(stylesXml, 'utf8') });
  }
  return buildZip(entries);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (text, style) =>
  '<w:p>' +
  (style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '') +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const sampleNovel = {
  title: '雾海孤灯',
  intro: '这是一个关于守灯人的故事。\n\n雾起之时，灯塔不灭。',
  chapters: [
    {
      title: '第一章 雾起',
      content: '海雾漫过堤岸，老陈提着灯走上塔楼。\n风里有盐的味道。\n\n他数了数台阶，一共九十九级。'
    },
    {
      title: '第二章 归船',
      content: '远处传来汽笛，归船在雾中显出轮廓。\n\n老陈把灯芯拨亮了一些。'
    }
  ]
};

/* ---------- 测试 ---------- */

test('buildDocx 生成合法 ZIP 结构，document.xml 含书名与章节', () => {
  const bytes = buildDocx(sampleNovel);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(bytes[0], 0x50); // 'P'
  assert.equal(bytes[1], 0x4b); // 'K'

  const files = readStoreZip(bytes);
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/document.xml',
    'word/styles.xml'
  ]) {
    assert.ok(files.has(name), `缺少 ${name}`);
  }

  const documentXml = files.get('word/document.xml').toString('utf8');
  assert.match(documentXml, /<w:pStyle w:val="Title"\/>/);
  assert.match(documentXml, /<w:pStyle w:val="Heading2"\/>/);
  assert.ok(documentXml.includes('雾海孤灯'), 'document.xml 应含书名');
  assert.ok(documentXml.includes('第一章 雾起'), 'document.xml 应含第一章标题');
  assert.ok(documentXml.includes('第二章 归船'), 'document.xml 应含第二章标题');
  assert.ok(documentXml.includes('这是一个关于守灯人的故事。'), 'document.xml 应含简介');
  assert.ok(documentXml.includes('海雾漫过堤岸'), 'document.xml 应含正文');

  const stylesXml = files.get('word/styles.xml').toString('utf8');
  assert.ok(stylesXml.includes('宋体'), 'styles.xml 应指定宋体');
  assert.match(stylesXml, /firstLine/, 'styles.xml 应有首行缩进');
  assert.match(stylesXml, /w:line="360"/, 'styles.xml 应有行距');
  assert.match(stylesXml, /w:styleId="Heading2"/);
  assert.match(stylesXml, /w:styleId="Title"/);

  const contentTypes = files.get('[Content_Types].xml').toString('utf8');
  assert.ok(contentTypes.includes('/word/document.xml'));
  assert.ok(contentTypes.includes('/word/styles.xml'));
});

test('parseDocx(buildDocx(novel)) 往返还原书名、章数、标题与正文', async () => {
  const bytes = buildDocx(sampleNovel);
  // 传 ArrayBuffer（浏览器 File.arrayBuffer() 的形态）
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const parsed = await parseDocx(arrayBuffer);

  assert.equal(parsed.title, '雾海孤灯');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '第一章 雾起');
  assert.equal(parsed.chapters[1].title, '第二章 归船');
  assert.ok(parsed.chapters[0].content.includes('海雾漫过堤岸，老陈提着灯走上塔楼。'));
  assert.ok(parsed.chapters[0].content.includes('他数了数台阶，一共九十九级。'));
  assert.ok(parsed.chapters[1].content.includes('老陈把灯芯拨亮了一些。'));
  // 空行分段在往返后仍是空行，段内单换行保留
  assert.equal(parsed.chapters[0].content, sampleNovel.chapters[0].content);
  assert.equal(parsed.chapters[1].content, sampleNovel.chapters[1].content);
});

test('parseDocx 能解 deflate 压缩的 docx', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document ${W}><w:body>` +
    para('压缩之书', 'Title') +
    para('第一章 压缩', 'Heading2') +
    // 重复文本确保 deflate 后明显变小，证明确实走了压缩路径
    para('这段文字会被 deflate 压缩。'.repeat(50)) +
    para('第二章 解压', 'Heading2') +
    para('解压成功，内容完整。') +
    '</w:body></w:document>';

  const bytes = manualDocx(documentXml, { deflate: true });
  const parsed = await parseDocx(bytes); // Buffer（Uint8Array 子类）也可

  assert.equal(parsed.title, '压缩之书');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '第一章 压缩');
  assert.ok(parsed.chapters[0].content.includes('这段文字会被 deflate 压缩。'));
  assert.equal(parsed.chapters[1].title, '第二章 解压');
  assert.equal(parsed.chapters[1].content, '解压成功，内容完整。');
});

test('XML 特殊字符 <>&" 往返不丢', async () => {
  const novel = {
    title: 'A<B> & "C"',
    intro: '简介含 <标签> & 符号 "引号"',
    chapters: [
      {
        title: '第一章 <>&"',
        content: '正文：1 < 2 且 3 > 2，A & B，她说"你好"，\'单引号\'。\n\n第二段 &lt;不是标签&gt;。'
      }
    ]
  };

  const bytes = buildDocx(novel);
  const documentXml = readStoreZip(bytes).get('word/document.xml').toString('utf8');
  // 原始 XML 中必须已转义，不能出现裸 <B>
  assert.ok(documentXml.includes('A&lt;B&gt; &amp; &quot;C&quot;'));
  assert.ok(!documentXml.includes('A<B>'));

  const parsed = await parseDocx(bytes);
  assert.equal(parsed.title, 'A<B> & "C"');
  assert.equal(parsed.chapters.length, 1);
  assert.equal(parsed.chapters[0].title, '第一章 <>&"');
  assert.equal(parsed.chapters[0].content, novel.chapters[0].content);
});

test('无标题样式时按「第X章」文本切章，第一段作书名', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('纯文本之书') +
    para('这是简介段落。') +
    para('第一章 开端') +
    para('开端正文。') +
    para('第二章风起') +
    para('风起正文，含制表与换行。') +
    '<w:p><w:r><w:t>甲</w:t></w:r><w:r><w:tab/></w:r>' +
    '<w:r><w:t>乙</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>丙</w:t></w:r></w:p>' +
    '</w:body></w:document>';

  const parsed = await parseDocx(manualDocx(documentXml));
  assert.equal(parsed.title, '纯文本之书');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '第一章 开端');
  assert.equal(parsed.chapters[0].content, '开端正文。');
  assert.equal(parsed.chapters[1].title, '第二章风起');
  assert.ok(parsed.chapters[1].content.includes('风起正文，含制表与换行。'));
  assert.ok(parsed.chapters[1].content.includes('甲\t乙\n丙'), 'w:tab/w:br 应还原');
});

test('本地化 styleId 经 styles.xml 样式名识别标题', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('本地化之书', 'a1') +
    para('第一章 本地化', 'a2') +
    para('正文内容。') +
    '</w:body></w:document>';
  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:styles ${W}>` +
    '<w:style w:type="paragraph" w:styleId="a1"><w:name w:val="标题"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="a2"><w:name w:val="标题 2"/></w:style>' +
    '</w:styles>';

  const parsed = await parseDocx(manualDocx(documentXml, { stylesXml }));
  assert.equal(parsed.title, '本地化之书');
  assert.equal(parsed.chapters.length, 1);
  assert.equal(parsed.chapters[0].title, '第一章 本地化');
  assert.equal(parsed.chapters[0].content, '正文内容。');
});

test('无章节的文档合成一章；非法输入报错', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('只有书名', 'Title') +
    para('唯一的正文段落。') +
    '</w:body></w:document>';
  const parsed = await parseDocx(manualDocx(documentXml));
  assert.equal(parsed.title, '只有书名');
  assert.equal(parsed.chapters.length, 1);
  assert.equal(parsed.chapters[0].content, '唯一的正文段落。');

  await assert.rejects(() => parseDocx(new Uint8Array([1, 2, 3])), /ZIP|DOCX/);
  await assert.rejects(() => parseDocx('不是二进制'), TypeError);
});

/* ---------- buildDocx 分卷导出 ---------- */

// 按出现顺序提取 (样式, 文本) 段落序列（只取带 pStyle 的标题段与全部文本段）
function headingSequence(documentXml) {
  const seq = [];
  const re = /<w:p><w:pPr><w:pStyle w:val="(Title|Heading1|Heading2)"\/><\/w:pPr><w:r><w:t[^>]*>([^<]*)<\/w:t>/g;
  let m;
  while ((m = re.exec(documentXml)) !== null) seq.push([m[1], m[2]]);
  return seq;
}

test('buildDocx 带卷：卷名 Heading1、章名 Heading2，未分卷在前、空卷省略、孤儿按未分卷、回收站不导出', () => {
  const novel = {
    title: '分卷之书',
    intro: '全书简介。',
    volumes: [
      { id: 'v1', title: '第一卷 风起', intro: '卷一简介。' },
      { id: 'v2', title: '第二卷 云涌' },
      { id: 'v3', title: '空卷不应出现' }
    ],
    chapters: [
      { title: '第一章 入卷', content: '甲。', volumeId: 'v1' },
      { title: '序章 未分', content: '乙。' },
      { title: '第二章 续', content: '丙。', volumeId: 'v1' },
      { title: '回收站章不应出现', content: '丁。', volumeId: 'v1', trashed: true },
      { title: '孤儿章', content: '戊。', volumeId: '不存在的卷' },
      { title: '第三章 卷二', content: '己。', volumeId: 'v2' }
    ]
  };
  const documentXml = readStoreZip(buildDocx(novel)).get('word/document.xml').toString('utf8');
  assert.deepEqual(headingSequence(documentXml), [
    ['Title', '分卷之书'],
    ['Heading2', '序章 未分'],
    ['Heading2', '孤儿章'],
    ['Heading1', '第一卷 风起'],
    ['Heading2', '第一章 入卷'],
    ['Heading2', '第二章 续'],
    ['Heading1', '第二卷 云涌'],
    ['Heading2', '第三章 卷二']
  ]);
  assert.ok(documentXml.includes('卷一简介。'), '卷简介应以正文段落导出');
  assert.ok(!documentXml.includes('空卷不应出现'));
  assert.ok(!documentXml.includes('回收站章不应出现'));
  // 卷简介紧跟卷标题、位于卷内第一章之前
  assert.ok(documentXml.indexOf('第一卷 风起') < documentXml.indexOf('卷一简介。'));
  assert.ok(documentXml.indexOf('卷一简介。') < documentXml.indexOf('第一章 入卷'));
});

test('buildDocx 无卷/卷全为空/只有孤儿引用时与旧版字节一致', () => {
  const base = {
    title: '无卷之书',
    intro: '简介。',
    chapters: [
      { title: '第一章 甲', content: '甲。' },
      { title: '第二章 乙', content: '乙。', volumeId: '孤儿引用' }
    ]
  };
  const noVol = buildDocx(base);
  assert.deepEqual(buildDocx({ ...base, volumes: [] }), noVol);
  assert.deepEqual(
    buildDocx({ ...base, volumes: [{ id: 'v1', title: '没人归入的卷' }, { id: '', title: '非法卷' }, null] }),
    noVol);
  const documentXml = readStoreZip(noVol).get('word/document.xml').toString('utf8');
  assert.ok(!documentXml.includes('Heading1'), '无卷时不应出现 Heading1');
});

test('buildDocx 卷名 XML 转义，空白卷名补默认名，数字 id 与字符串 volumeId 等值', () => {
  const documentXml = readStoreZip(buildDocx({
    title: '转义之书',
    volumes: [{ id: 7, title: '  ' }, { id: 'v2', title: '卷 <二> & "三"' }],
    chapters: [
      { title: '第一章', content: '甲。', volumeId: '7' },
      { title: '第二章', content: '乙。', volumeId: 'v2' }
    ]
  })).get('word/document.xml').toString('utf8');
  assert.deepEqual(headingSequence(documentXml), [
    ['Title', '转义之书'],
    ['Heading1', '第1卷'],
    ['Heading2', '第一章'],
    ['Heading1', '卷 &lt;二&gt; &amp; &quot;三&quot;'],
    ['Heading2', '第二章']
  ]);
});

/* ---------- parseDocx 导入分卷还原 ---------- */

test('parseDocx 带卷往返：导出→导入卷结构一致（卷名/卷简介/归属/未分卷）', async () => {
  const novel = {
    title: '分卷之书',
    intro: '全书简介。',
    volumes: [
      { id: 'v1', title: '第一卷 风起', intro: '卷一简介。\n\n卷一简介第二段。' },
      { id: 'v2', title: '云涌篇' }, // 卷名不以「第X卷」开头，靠 Title+Heading1/2 层级识别
      { id: 'v3', title: '空卷导出时省略' }
    ],
    chapters: [
      { title: '序章', content: '未分卷正文。' },
      { title: '第一章 入卷', content: '甲。', volumeId: 'v1' },
      { title: '第二章 续', content: '丙。', volumeId: 'v1' },
      { title: '回收站章不导出', content: '丁。', volumeId: 'v1', trashed: true },
      { title: '第三章 卷二', content: '己。', volumeId: 'v2' }
    ]
  };
  const parsed = await parseDocx(buildDocx(novel));
  assert.equal(parsed.title, '分卷之书'); // Title 样式是书名，不误判为卷
  assert.deepEqual(parsed.volumes, [
    { id: 'volume-1', title: '第一卷 风起', intro: '卷一简介。\n\n卷一简介第二段。' },
    { id: 'volume-2', title: '云涌篇', intro: '' }
  ]);
  assert.deepEqual(parsed.chapters, [
    { title: '序章', content: '未分卷正文。' }, // 未分卷章不带 volumeId
    { title: '第一章 入卷', content: '甲。', volumeId: 'volume-1' },
    { title: '第二章 续', content: '丙。', volumeId: 'volume-1' },
    { title: '第三章 卷二', content: '己。', volumeId: 'volume-2' }
  ]);
});

test('parseDocx 无卷 DOCX 不变：volumes=[]、章不带 volumeId', async () => {
  const parsed = await parseDocx(buildDocx(sampleNovel));
  assert.equal(parsed.title, '雾海孤灯');
  assert.deepEqual(parsed.volumes, []);
  assert.deepEqual(parsed.chapters, sampleNovel.chapters);
});

test('parseDocx 旧文档兼容：Heading1 当章用（无 Heading2）不切卷', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('旧文档之书', 'Title') +
    para('第一章 雨夜', 'Heading1') +
    para('雨下了一夜。') +
    para('第二章 潮汐', 'Heading1') +
    para('潮水退了。') +
    '</w:body></w:document>';
  const parsed = await parseDocx(manualDocx(documentXml));
  assert.equal(parsed.title, '旧文档之书');
  assert.deepEqual(parsed.volumes, []);
  assert.deepEqual(parsed.chapters, [
    { title: '第一章 雨夜', content: '雨下了一夜。' },
    { title: '第二章 潮汐', content: '潮水退了。' }
  ]);
});

test('parseDocx 旧文档兼容：单个 Heading1 书名 + Heading2 章节不切卷', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('雾港来信', 'Heading1') +
    para('第一章 雨夜', 'Heading2') +
    para('雨下了一夜。') +
    para('第二章 潮汐', 'Heading2') +
    para('潮水退了。') +
    '</w:body></w:document>';
  const parsed = await parseDocx(manualDocx(documentXml));
  assert.equal(parsed.title, '雾港来信');
  assert.deepEqual(parsed.volumes, []);
  assert.deepEqual(parsed.chapters.map((c) => c.title), ['第一章 雨夜', '第二章 潮汐']);
});

test('parseDocx 无 Title 时「第X卷」Heading1 为卷、卷简介归 intro', async () => {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<w:document ${W}><w:body>` +
    para('第一卷 风起', 'Heading1') +
    para('卷一简介。') +
    para('第一章 入卷', 'Heading2') +
    para('甲。') +
    para('第二卷 云涌', 'Heading1') +
    para('第二章 卷二', 'Heading2') +
    para('乙。') +
    '</w:body></w:document>';
  const parsed = await parseDocx(manualDocx(documentXml));
  assert.equal(parsed.title, ''); // 无书名，调用方用文件名兜底
  assert.deepEqual(parsed.volumes, [
    { id: 'volume-1', title: '第一卷 风起', intro: '卷一简介。' },
    { id: 'volume-2', title: '第二卷 云涌', intro: '' }
  ]);
  assert.deepEqual(parsed.chapters, [
    { title: '第一章 入卷', content: '甲。', volumeId: 'volume-1' },
    { title: '第二章 卷二', content: '乙。', volumeId: 'volume-2' }
  ]);
});
