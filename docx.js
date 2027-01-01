/*
 * docx.js — DOCX（Office Open XML）导出 / 导入，零依赖。
 *
 * 浏览器：挂到 window.MojianDocx；Node：module.exports。
 *   buildDocx(novel)            -> Uint8Array（同步，ZIP store 无压缩）
 *   parseDocx(arrayBuffer)      -> Promise<{ title, intro?, author?, genre?, tags?,
 *                                  volumes: [{ id, title, intro }],
 *                                  chapters: [{ title, content, volumeId? }] }>
 *                                  （volumes/volumeId 为兼容新增：无卷时 volumes=[]、
 *                                  章不带 volumeId，旧调用只读 title/chapters 不受影响；
 *                                  作者/简介/类型/标签读 docProps/core.xml，
 *                                  无 core 简介时标题后的前置段落作简介）
 *                                  支持 store / deflate 两种 ZIP 条目压缩方式。
 *
 * novel 结构：{ title, intro, author?, genre?, tags?, createdAt?, updatedAt?,
 *               volumes?: [{ id, title, intro? }],
 *               chapters: [{ title, content, volumeId?, trashed? }] }
 * 导出带 docProps/core.xml 文档属性（标题/作者/简介/类型/标签/时间），
 * Word 与投稿后台能读到署名与简介，不再是空白属性。
 * 导出只含未删章；有卷时卷名 Heading1、章名 Heading2（未分卷章在前、空卷省略、
 * 孤儿 volumeId 按未分卷），无卷时与旧版一致。
 * 正文 content 以空行分段，段内单个换行保留为 w:br。
 */
(function (root) {
  'use strict';

  /* ---------------- XML 转义 / 反转义 ---------------- */

  // 剥 XML 1.0 非法字符：粘贴稿常带 U+000B/U+000C 等控制字符，
  // 原样进 DOCX 会让整包 XML 不良构、Word 报损坏。合法字符
  // （制表/换行/回车/emoji 代理对）逐字保留；孤立代理一并剥。
  function cleanXmlText(s) {
    if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\uD800-\uDFFF]/.test(s)) return s;
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) continue;
      if (c === 0xFFFE || c === 0xFFFF) continue;
      if (c >= 0xD800 && c <= 0xDBFF) {
        var next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (next < 0xDC00 || next > 0xDFFF) continue;
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        var prev = i > 0 ? s.charCodeAt(i - 1) : 0;
        if (prev < 0xD800 || prev > 0xDBFF) continue;
      }
      out += s[i];
    }
    return out;
  }

  function escapeXml(value) {
    return cleanXmlText(String(value == null ? '' : value))
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  // 单趟替换，避免 &amp;lt; 被二次反转义成 <
  function unescapeXml(value) {
    return String(value == null ? '' : value).replace(
      /&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g,
      function (match, entity) {
        switch (entity) {
          case 'lt': return '<';
          case 'gt': return '>';
          case 'amp': return '&';
          case 'quot': return '"';
          case 'apos': return "'";
          default: {
            var code = entity.charAt(1) === 'x' || entity.charAt(1) === 'X'
              ? parseInt(entity.slice(2), 16)
              : parseInt(entity.slice(1), 10);
            return isFinite(code) ? String.fromCodePoint(code) : match;
          }
        }
      }
    );
  }

  /* ---------------- CRC32 ---------------- */

  var CRC_TABLE = null;
  function crcTable() {
    if (CRC_TABLE) return CRC_TABLE;
    var table = new Int32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c;
    }
    CRC_TABLE = table;
    return table;
  }

  function crc32(bytes) {
    var table = crcTable();
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /* ---------------- ZIP（store）写入 ---------------- */

  var textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function utf8Encode(str) {
    if (textEncoder) return textEncoder.encode(str);
    // 极老环境的兜底（现代浏览器 / Node 都有 TextEncoder）
    var utf8 = unescape(encodeURIComponent(str));
    var bytes = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i);
    return bytes;
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(binary));
  }

  // 固定 DOS 时间，保证同一输入产出字节一致（便于测试 / 缓存比对）
  var DOS_TIME = 0;                    // 00:00:00
  var DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1; // 2024-01-01

  // entries: [{ name: string, data: Uint8Array }]，全部 store（method 0）
  function buildZipStore(entries) {
    var chunks = [];
    var central = [];
    var offset = 0;

    entries.forEach(function (entry) {
      var nameBytes = utf8Encode(entry.name);
      var data = entry.data;
      var crc = crc32(data);

      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);   // local file header signature
      local.setUint16(4, 20, true);           // version needed
      local.setUint16(6, 0x0800, true);       // flags: UTF-8 文件名
      local.setUint16(8, 0, true);            // method: store
      local.setUint16(10, DOS_TIME, true);
      local.setUint16(12, DOS_DATE, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true); // compressed size
      local.setUint32(22, data.length, true); // uncompressed size
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);           // extra length
      chunks.push(new Uint8Array(local.buffer), nameBytes, data);

      var header = new DataView(new ArrayBuffer(46));
      header.setUint32(0, 0x02014b50, true);  // central directory signature
      header.setUint16(4, 20, true);          // version made by
      header.setUint16(6, 20, true);          // version needed
      header.setUint16(8, 0x0800, true);
      header.setUint16(10, 0, true);          // method: store
      header.setUint16(12, DOS_TIME, true);
      header.setUint16(14, DOS_DATE, true);
      header.setUint32(16, crc, true);
      header.setUint32(20, data.length, true);
      header.setUint32(24, data.length, true);
      header.setUint16(28, nameBytes.length, true);
      // extra / comment / disk / internal attrs 均为 0
      header.setUint32(38, 0, true);          // external attrs
      header.setUint32(42, offset, true);     // local header offset
      central.push(new Uint8Array(header.buffer), nameBytes);

      offset += 30 + nameBytes.length + data.length;
    });

    var centralSize = central.reduce(function (sum, c) { return sum + c.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);       // end of central directory
    end.setUint16(8, entries.length, true);   // 本磁盘条目数
    end.setUint16(10, entries.length, true);  // 总条目数
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);          // central directory offset
    end.setUint16(20, 0, true);               // comment length

    var all = chunks.concat(central, [new Uint8Array(end.buffer)]);
    var total = all.reduce(function (sum, c) { return sum + c.length; }, 0);
    var out = new Uint8Array(total);
    var pos = 0;
    all.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  /* ---------------- DOCX 生成 ---------------- */

  var XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  var W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  var CONTENT_TYPES_XML = XML_DECL +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>';

  var RELS_XML = XML_DECL +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '</Relationships>';

  // 文档属性（Word「文件 > 信息」与投稿后台读取）：标题/作者/简介/类型/标签/时间。
  // 缺字段就不写对应元素；时间只接受可解析的毫秒时间戳，非法值不写（不产出 Invalid Date）。
  function isoTime(v) {
    var t = typeof v === 'number' && isFinite(v) && v > 0 ? new Date(v) : null;
    return t && isFinite(t.getTime()) ? t.toISOString().replace(/\.\d{3}Z$/, 'Z') : '';
  }
  function cleanMetaList(values) {
    var out = [], seen = Object.create(null);
    (Array.isArray(values) ? values : []).forEach(function (v) {
      var s = typeof v === 'string' ? v.trim() : '';
      if (s && !seen[s] && out.length < 20) { seen[s] = true; out.push(s); }
    });
    return out;
  }
  function buildCorePropsXml(novel) {
    var book = novel || {};
    var title = String(book.title == null ? '' : book.title).trim() || '未命名';
    var author = typeof book.author === 'string' ? book.author.trim() : '';
    var intro = typeof book.intro === 'string' ? book.intro.trim() : '';
    var genre = typeof book.genre === 'string' ? book.genre.trim() : '';
    var keywords = cleanMetaList([].concat(
      Array.isArray(book.tags) ? book.tags : [], genre ? [genre] : []));
    var created = isoTime(book.createdAt);
    var modified = isoTime(book.updatedAt);
    return XML_DECL +
      '<cp:coreProperties' +
      ' xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
      ' xmlns:dc="http://purl.org/dc/elements/1.1/"' +
      ' xmlns:dcterms="http://purl.org/dc/terms/"' +
      ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + escapeXml(title) + '</dc:title>' +
      (genre ? '<dc:subject>' + escapeXml(genre) + '</dc:subject>' : '') +
      (author ? '<dc:creator>' + escapeXml(author) + '</dc:creator>' +
        '<cp:lastModifiedBy>' + escapeXml(author) + '</cp:lastModifiedBy>' : '') +
      (keywords.length ? '<cp:keywords>' + escapeXml(keywords.join('; ')) + '</cp:keywords>' : '') +
      (intro ? '<dc:description>' + escapeXml(intro) + '</dc:description>' : '') +
      (created ? '<dcterms:created xsi:type="dcterms:W3CDTF">' + created + '</dcterms:created>' : '') +
      (modified ? '<dcterms:modified xsi:type="dcterms:W3CDTF">' + modified + '</dcterms:modified>' : '') +
      '</cp:coreProperties>';
  }

  var DOCUMENT_RELS_XML = XML_DECL +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  // 正文：宋体 / serif、12pt、首行缩进 2 字、1.5 倍行距；标题加粗无缩进。
  var STYLES_XML = XML_DECL +
    '<w:styles xmlns:w="' + W_NS + '">' +
    '<w:docDefaults><w:rPrDefault><w:rPr>' +
      '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>' +
      '<w:sz w:val="24"/><w:szCs w:val="24"/>' +
      '<w:lang w:val="en-US" w:eastAsia="zh-CN"/>' +
    '</w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    '</w:docDefaults>' +

    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
      '<w:name w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/>' +
      '<w:ind w:firstLineChars="200" w:firstLine="480"/></w:pPr>' +
      '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
      '<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>' +
    '</w:style>' +

    '<w:style w:type="paragraph" w:styleId="Title">' +
      '<w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:before="480" w:after="360" w:line="360" w:lineRule="auto"/>' +
      '<w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/></w:pPr>' +
      '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
      '<w:b/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>' +
    '</w:style>' +

    '<w:style w:type="paragraph" w:styleId="Heading1">' +
      '<w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="240" w:line="360" w:lineRule="auto"/>' +
      '<w:ind w:firstLineChars="0" w:firstLine="0"/><w:outlineLvl w:val="0"/></w:pPr>' +
      '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
      '<w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr>' +
    '</w:style>' +

    '<w:style w:type="paragraph" w:styleId="Heading2">' +
      '<w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="240" w:line="360" w:lineRule="auto"/>' +
      '<w:ind w:firstLineChars="0" w:firstLine="0"/><w:outlineLvl w:val="1"/></w:pPr>' +
      '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
      '<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>' +
    '</w:style>' +
    '</w:styles>';

  function paragraphXml(text, styleId) {
    var lines = String(text == null ? '' : text).split(/\r\n|\r|\n/);
    var runs = lines.map(function (line) {
      return '<w:r><w:t xml:space="preserve">' + escapeXml(line) + '</w:t></w:r>';
    }).join('<w:r><w:br/></w:r>');
    return '<w:p><w:pPr><w:pStyle w:val="' + styleId + '"/></w:pPr>' + runs + '</w:p>';
  }

  // 按空行分段；段首尾空白（含全角空格）去掉，段内单换行保留
  function splitParagraphs(text) {
    return String(text == null ? '' : text)
      .split(/\r?\n[ \t　]*\r?\n/)
      .map(function (p) { return p.replace(/^[ \t　]+|[ \t　]+$/g, ''); })
      .filter(function (p) { return p.length > 0; });
  }

  /* ---------------- 分卷分组（导出用，与 volume-tools.js 同口径） ----------------
   * docx 不依赖 volume-tools，故在此复刻其清洗/分组口径：卷表非对象项、id 非法项
   * 丢弃，id 重复保留第一项（数字与数字字符串等值，字符串 id 去首尾空白），
   * 卷名空白补「第N卷」（N 为清洗后卷序），卷简介只保留非空字符串。
   * 分组：未分卷在前、逐卷按卷序、空卷省略、孤儿 volumeId 按未分卷、
   * 只收未删章（trashed 为真排除），组内保持书序，index 为原数组下标。
   */
  function isValidVolumeId(id) {
    return (typeof id === 'string' && id.trim() !== '') ||
      (typeof id === 'number' && Number.isFinite(id));
  }
  function volumeIdKey(id) { return typeof id === 'string' ? id.trim() : String(id); }

  function groupChaptersForExport(chapters, volumes) {
    var cleaned = [];
    var seen = Object.create(null);
    (Array.isArray(volumes) ? volumes : []).forEach(function (item) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || !isValidVolumeId(item.id)) return;
      var key = volumeIdKey(item.id);
      if (seen[key]) return;
      seen[key] = true;
      var title = typeof item.title === 'string' ? item.title.trim() : '';
      var intro = typeof item.intro === 'string' ? item.intro.trim() : '';
      cleaned.push({
        id: typeof item.id === 'string' ? item.id.trim() : item.id,
        title: title || ('第' + (cleaned.length + 1) + '卷'),
        intro: intro
      });
    });
    var byKey = Object.create(null);
    cleaned.forEach(function (volume) { byKey[volumeIdKey(volume.id)] = { volume: volume, items: [] }; });
    var unassigned = { volume: null, items: [] };
    (Array.isArray(chapters) ? chapters : []).forEach(function (chapter, index) {
      if (!chapter || typeof chapter !== 'object' || Array.isArray(chapter)) return;
      if (chapter.trashed) return;
      var group = (isValidVolumeId(chapter.volumeId) && byKey[volumeIdKey(chapter.volumeId)]) || unassigned;
      group.items.push({ chapter: chapter, index: index });
    });
    return [unassigned].concat(cleaned.map(function (v) { return byKey[volumeIdKey(v.id)]; }))
      .filter(function (g) { return g.items.length; });
  }

  function buildDocumentXml(novel) {
    var book = novel || {};
    var title = String(book.title == null ? '' : book.title).trim() || '未命名';
    var parts = [];

    parts.push(paragraphXml(title, 'Title'));

    splitParagraphs(book.intro).forEach(function (p) {
      parts.push(paragraphXml(p, 'Normal'));
    });

    // 无卷（或卷全为空）时与旧版一致：章名 Heading2 平铺；
    // 有卷时未分卷章在前不加标题，卷名 Heading1、卷简介 Normal、章名 Heading2。
    groupChaptersForExport(book.chapters, book.volumes).forEach(function (group) {
      if (group.volume) {
        parts.push(paragraphXml(group.volume.title, 'Heading1'));
        splitParagraphs(group.volume.intro).forEach(function (p) {
          parts.push(paragraphXml(p, 'Normal'));
        });
      }
      group.items.forEach(function (item) {
        var ch = item.chapter;
        var chTitle = String(ch.title == null ? '' : ch.title).trim() ||
          ('第' + (item.index + 1) + '章');
        parts.push(paragraphXml(chTitle, 'Heading2'));
        splitParagraphs(ch.content).forEach(function (p) {
          parts.push(paragraphXml(p, 'Normal'));
        });
      });
    });

    // A4 页面 + 常规页边距（twips）
    var sectPr = '<w:sectPr>' +
      '<w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" ' +
      'w:header="720" w:footer="720" w:gutter="0"/>' +
      '</w:sectPr>';

    return XML_DECL +
      '<w:document xmlns:w="' + W_NS + '"><w:body>' +
      parts.join('') + sectPr +
      '</w:body></w:document>';
  }
  function buildDocx(novel) {
    return buildZipStore([
      { name: '[Content_Types].xml', data: utf8Encode(CONTENT_TYPES_XML) },
      { name: '_rels/.rels', data: utf8Encode(RELS_XML) },
      { name: 'docProps/core.xml', data: utf8Encode(buildCorePropsXml(novel)) },
      { name: 'word/document.xml', data: utf8Encode(buildDocumentXml(novel)) },
      { name: 'word/styles.xml', data: utf8Encode(STYLES_XML) },
      { name: 'word/_rels/document.xml.rels', data: utf8Encode(DOCUMENT_RELS_XML) }
    ]);
  }

  /* ---------------- ZIP 读取 / 解压 ---------------- */

  function toUint8Array(input) {
    // ArrayBuffer.isView / toString 标签判定跨 realm（如 iframe 传入）也成立，
    // 不能只靠 instanceof。
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    var tag = Object.prototype.toString.call(input);
    if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') {
      return new Uint8Array(input);
    }
    throw new TypeError('parseDocx 需要 ArrayBuffer 或 Uint8Array');
  }

  // 返回 [{ name, method, compressed: Uint8Array }]
  function readZipEntries(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 从尾部找 End of Central Directory（注释最长 65535 字节）
    var eocd = -1;
    var minPos = Math.max(0, bytes.length - 22 - 65535);
    for (var i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 ZIP/DOCX 文件（找不到中央目录）');

    var count = view.getUint16(eocd + 10, true);
    var pos = view.getUint32(eocd + 16, true);
    var entries = [];

    for (var n = 0; n < count; n++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error('DOCX 中央目录损坏');
      }
      var method = view.getUint16(pos + 10, true);
      var compressedSize = view.getUint32(pos + 20, true);
      var nameLen = view.getUint16(pos + 28, true);
      var extraLen = view.getUint16(pos + 30, true);
      var commentLen = view.getUint16(pos + 32, true);
      var localOffset = view.getUint32(pos + 42, true);
      var name = utf8Decode(bytes.subarray(pos + 46, pos + 46 + nameLen));

      // 数据位置以 local header 为准（其 extra 长度可能与中央目录不同）
      if (localOffset + 30 > bytes.length ||
          view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('DOCX 条目头损坏：' + name);
      }
      var localNameLen = view.getUint16(localOffset + 26, true);
      var localExtraLen = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + localNameLen + localExtraLen;

      entries.push({
        name: name,
        method: method,
        compressed: bytes.subarray(dataStart, dataStart + compressedSize)
      });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function inflateRaw(bytes) {
    // Node：zlib。typeof 检测避免浏览器里引用未定义的 require 报错。
    if (typeof require === 'function') {
      try {
        var zlib = require('zlib');
        if (zlib && typeof zlib.inflateRawSync === 'function') {
          return Promise.resolve(new Uint8Array(zlib.inflateRawSync(bytes)));
        }
      } catch (e) { /* 落到浏览器路径 */ }
    }
    // 浏览器：DecompressionStream
    if (typeof DecompressionStream !== 'undefined' &&
        typeof Blob !== 'undefined' && typeof Response !== 'undefined') {
      var stream = new Blob([bytes]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).arrayBuffer().then(function (buf) {
        return new Uint8Array(buf);
      });
    }
    return Promise.reject(new Error(
      '当前环境不支持 deflate 解压（需要 DecompressionStream 或 Node zlib）'));
  }

  function extractEntry(entry) {
    if (entry.method === 0) return Promise.resolve(entry.compressed);
    if (entry.method === 8) return inflateRaw(entry.compressed);
    return Promise.reject(new Error('不支持的 ZIP 压缩方式：' + entry.method));
  }

  /* ---------------- document.xml 解析 ---------------- */

  // 提取段落：[{ style: 原始 pStyle 值或 '', text }]
  function parseParagraphs(xml) {
    var paragraphs = [];
    var pRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>|<w:p(?:\s[^>]*)?\/>/g;
    var match;
    while ((match = pRe.exec(xml)) !== null) {
      var inner = match[1] || '';

      var style = '';
      var styleMatch = /<w:pStyle[^>]*\bw:val\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(inner);
      if (styleMatch) style = styleMatch[1] != null ? styleMatch[1] : styleMatch[2];

      var text = '';
      var tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>|<w:tab\b[^>]*\/?>|<w:br\b[^>]*\/?>|<w:cr\b[^>]*\/?>/g;
      var token;
      while ((token = tokenRe.exec(inner)) !== null) {
        if (token[1] != null) {
          text += unescapeXml(token[1]);
        } else if (token[0].indexOf('<w:tab') === 0) {
          text += '\t';
        } else if (token[0].indexOf('<w:br') === 0 || token[0].indexOf('<w:cr') === 0) {
          text += '\n';
        }
        // 自闭合 <w:t/> 不产生文本
      }
      paragraphs.push({ style: style, text: text });
    }
    return paragraphs;
  }

  function normalizeStyle(style) {
    return String(style || '').toLowerCase().replace(/[\s_-]+/g, '');
  }

  // styles.xml：styleId -> 样式名。有些 Word 文档的 styleId 不是 Heading1
  // 而是本地化/任意 id，靠样式名（heading 1 / 标题 1 / Title / 标题）识别。
  function parseStyleMap(xml) {
    var map = {};
    if (!xml) return map;
    var styleRe = /<w:style\b[^>]*\bw:styleId\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/w:style>/g;
    var match;
    while ((match = styleRe.exec(xml)) !== null) {
      var styleId = match[1] != null ? match[1] : match[2];
      var nameMatch = /<w:name[^>]*\bw:val\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(match[3]);
      if (!nameMatch) continue;
      var name = normalizeStyle(nameMatch[1] != null ? nameMatch[1] : nameMatch[2]);
      if (name === '标题1') name = 'heading1';
      else if (name === '标题2') name = 'heading2';
      else if (name === '标题') name = 'title';
      map[styleId] = name;
    }
    return map;
  }

  var CHAPTER_TEXT_RE = new RegExp(
    '^(?:' +
      // 「第一章」「第一章：风起」「第一章风起」均可；排除「第一章里…」这类正文句式
      '第[0-9０-９零〇一二三四五六七八九十百千万两]+[章回节篇部](?![里中的])' +
      '|第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?![里中的完终])' +
      '|(?:chapter|chap\\.)\\s*\\d+' +
      '|(?:序章|序言|楔子|引子|尾声|后记|终章|番外)' +
    ')',
    'i'
  );

  function isChapterText(text) {
    var trimmed = text.trim();
    // 章节标题通常很短；长段落即使以「第X章」开头也按正文处理
    if (!(trimmed.length > 0 && trimmed.length <= 80 && CHAPTER_TEXT_RE.test(trimmed))) return false;
    // 「第一卷 风起，他回来了。」这类带句读的卷提及是正文，不切章
    if (/^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷/.test(trimmed) &&
        /[，。！？!?；;、…]/.test(trimmed)) return false;
    return true;
  }

  // 卷名文本启发式（与 core.js / import-tools.js 同口径）：「第X卷 卷名」、
  // 整行 ≤40 字、卷字后不接里/中/的、卷名不含句读、「第一卷完」等卷末标记除外。
  // DOCX 里 Heading1 本身已是结构标记，此判定只用来消歧（见 paragraphsToNovel）。
  function isVolumeTitleText(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t || t.length > 40) return false;
    var m = /^第[0-9０-９零〇一二三四五六七八九十百千万两]+卷(?![里中的])(.*)$/.exec(t);
    if (!m) return false;
    if (/[，。！？!?；;、…]/.test(m[1])) return false;
    if (/^[ \t　:：·・\-—_]*(?:完|终|结束)$/.test(m[1])) return false;
    return true;
  }

  /*
   * 段落 -> { title, volumes, chapters }。
   *
   * Heading1 是卷还是章，靠整篇结构消歧（保旧文档兼容）：
   * - 卷模式：有 Title 且有 Heading2（本软件导出正是 Title/卷 Heading1/章 Heading2，
   *   Title 样式永远是书名、不会误判为卷）；或多个 Heading1 且有 Heading2；
   *   或任一 Heading1 本身是「第X卷…」卷名；或有 Title、Heading1 不是章名文本
   *   且另有「第X章」纯文本段落切章。卷模式下 Heading1 为卷、Heading2/章名文本为章，
   *   卷标题后第一章前的普通段落归 volume.intro，其后章节带 volumeId，
   *   首卷之前的章节未分卷（不带 volumeId）。
   * - 非卷模式（无 Heading1，或 Heading1 是唯一标题层级当章用等旧文档）：
   *   与旧版完全一致——第一个 Title/Heading1 作书名，其余 Title/Heading1/Heading2/
   *   章名文本切章，volumes=[]。
   * 已知取舍：无 Title、只有一卷且卷名不以「第X卷」开头时，单个 Heading1 仍按旧
   * 行为作书名（无法与「H1 书名 + H2 章节」的旧文档区分）。
   */
  function paragraphsToNovel(paragraphs, styleMap) {
    styleMap = styleMap || {};
    // 先归一每段的样式（本地化 styleId 经 styles.xml 样式名映射）
    var items = [];
    paragraphs.forEach(function (para) {
      var text = para.text.replace(/^[ \t　]+|[ \t　]+$/g, '');
      if (!text.trim()) return;
      var style = normalizeStyle(para.style);
      if (style !== 'title' && style !== 'heading1' && style !== 'heading2' &&
          styleMap[para.style]) {
        style = styleMap[para.style];
      }
      items.push({ style: style, text: text });
    });

    var hasTitle = items.some(function (it) { return it.style === 'title'; });
    var h1Items = items.filter(function (it) { return it.style === 'heading1'; });
    var hasHeading2 = items.some(function (it) { return it.style === 'heading2'; });
    var volumeMode = h1Items.length > 0 && (
      (hasTitle && hasHeading2) ||
      (h1Items.length > 1 && hasHeading2) ||
      h1Items.some(function (it) { return isVolumeTitleText(it.text); }) ||
      (hasTitle &&
        h1Items.some(function (it) { return !isChapterText(it.text); }) &&
        items.some(function (it) {
          return it.style !== 'title' && it.style !== 'heading1' &&
            it.style !== 'heading2' && isChapterText(it.text);
        }))
    );

    var title = '';
    var seenTitle = false;
    var volumes = [];
    var chapters = [];
    var preamble = [];   // 第一章/第一卷之前的普通段落（简介等）
    var current = null;  // 当前章 { title, parts, volumeId }
    var currentVolume = null;
    var volumeIntroParts = null; // 卷标题后、卷内第一章前的段落

    function flushVolumeIntro() {
      if (currentVolume && volumeIntroParts) {
        currentVolume.intro = volumeIntroParts.join('\n\n');
      }
      volumeIntroParts = null;
    }
    function startChapter(text) {
      flushVolumeIntro();
      current = {
        title: text.trim(),
        parts: [],
        volumeId: currentVolume ? currentVolume.id : null
      };
      chapters.push(current);
    }

    items.forEach(function (item) {
      var text = item.text;
      var isTitle = item.style === 'title';
      var isHeading1 = item.style === 'heading1';
      var isHeading2 = item.style === 'heading2';

      if (volumeMode && isHeading1) {
        flushVolumeIntro();
        currentVolume = {
          id: 'volume-' + (volumes.length + 1),
          title: text.trim(),
          intro: ''
        };
        volumes.push(currentVolume);
        current = null;
        volumeIntroParts = [];
        return;
      }
      // 第一个 Title（非卷模式下或第一个 Heading1）作为书名；Title 永不当卷
      if (!seenTitle && !current && chapters.length === 0 && volumes.length === 0 &&
          (isTitle || (!volumeMode && isHeading1))) {
        title = text.trim();
        seenTitle = true;
        return;
      }
      if (isTitle || isHeading1 || isHeading2 || isChapterText(text)) {
        startChapter(text);
        return;
      }
      if (current) current.parts.push(text);
      else if (volumeIntroParts) volumeIntroParts.push(text);
      else preamble.push(text);
    });
    flushVolumeIntro();

    if (chapters.length === 0) {
      // 无任何章节标题：第一段（或已识别的书名）之外的内容合成一章；
      // 若已有卷且正文都在卷简介里，则该章归入最后一卷、正文不留在卷简介。
      var rest = preamble;
      if (!seenTitle && rest.length > 0) {
        title = rest[0].trim();
        rest = rest.slice(1);
      }
      if (rest.length > 0) {
        chapters = [{ title: '正文', parts: rest, volumeId: null }];
      } else if (volumes.length && volumes[volumes.length - 1].intro) {
        var last = volumes[volumes.length - 1];
        chapters = [{ title: '正文', parts: [last.intro], volumeId: last.id }];
        last.intro = '';
      }
    }
    // 第一章/第一卷之前的前置段落是简介（本软件导出正是书名后接简介段）：
    // 此前整段丢弃，导回的书简介为空。无书名样式时第一段作书名、其余作简介；
    // 无章节时前置段落已合成正文章，不再冒充简介。
    var intro = '';
    if (chapters.length > 0 && preamble.length > 0) {
      if (!seenTitle) {
        title = preamble[0].trim();
        intro = preamble.slice(1).join('\n\n').trim();
      } else {
        intro = preamble.join('\n\n').trim();
      }
    }

    var result = {
      title: title,
      volumes: volumes,
      chapters: chapters.map(function (ch) {
        var chapter = { title: ch.title, content: ch.parts.join('\n\n') };
        if (ch.volumeId) chapter.volumeId = ch.volumeId;
        return chapter;
      })
    };
    if (intro) result.intro = intro;
    return result;
  }

  /* ---------------- docProps/core.xml 元数据 ----------------
   * 导出把作者/简介/类型/标签写进 core.xml，导入必须读回来，否则
   * 自己导出的 DOCX 导回丢署名。口径：dc:creator=作者（只有
   * cp:lastModifiedBy 是最后修改人，不冒充作者）、dc:description=简介、
   * 第一个 dc:subject=类型、cp:keywords 按 ;；,，、 拆标签并剔除与
   * 类型重复的一项（导出时 keywords 本就含类型）、多余 subject 并入标签。
   * 坏 core / 缺字段一律按无元数据处理，绝不阻断正文导入。 */
  function coreTagTexts(xml, localName) {
    var texts = [];
    var re = new RegExp(
      '<(?:[A-Za-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?>([\\s\\S]*?)' +
      '</(?:[A-Za-z0-9_-]+:)?' + localName + '>', 'g');
    var match;
    while ((match = re.exec(xml)) !== null) {
      var raw = match[1];
      var cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw.trim());
      var text = cdata ? cdata[1] : unescapeXml(raw.replace(/<[^>]*>/g, ''));
      text = text.trim();
      if (text) texts.push(text);
    }
    return texts;
  }

  function parseCoreProps(xml) {
    var meta = {};
    if (!xml || typeof xml !== 'string') return meta;
    var titles = coreTagTexts(xml, 'title');
    if (titles.length) meta.title = titles[0];
    var creators = coreTagTexts(xml, 'creator');
    if (creators.length) meta.author = creators[0];
    var descriptions = coreTagTexts(xml, 'description');
    if (descriptions.length) meta.intro = descriptions[0];
    var subjects = coreTagTexts(xml, 'subject');
    if (subjects.length) meta.genre = subjects[0];
    var tags = [];
    var seen = Object.create(null);
    function addTag(tag) {
      var t = String(tag || '').trim();
      if (!t || t === meta.genre || seen[t] || tags.length >= 20) return;
      seen[t] = true;
      tags.push(t);
    }
    coreTagTexts(xml, 'keywords').forEach(function (keywords) {
      keywords.split(/[;；,，、\n]+/).forEach(addTag);
    });
    subjects.slice(1).forEach(addTag);
    if (tags.length) meta.tags = tags;
    return meta;
  }

  function parseDocx(input) {
    var bytes;
    try {
      bytes = toUint8Array(input);
    } catch (e) {
      return Promise.reject(e);
    }
    var entries;
    try {
      entries = readZipEntries(bytes);
    } catch (e) {
      return Promise.reject(e);
    }
    var docEntry = null;
    var stylesEntry = null;
    var coreEntry = null;
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i].name.replace(/^\.?\//, '');
      if (name === 'word/document.xml') docEntry = entries[i];
      else if (name === 'word/styles.xml') stylesEntry = entries[i];
      else if (name === 'docProps/core.xml') coreEntry = entries[i];
    }
    if (!docEntry) {
      return Promise.reject(new Error('DOCX 中缺少 word/document.xml'));
    }
    var stylesPromise = stylesEntry
      ? extractEntry(stylesEntry).then(utf8Decode, function () { return ''; })
      : Promise.resolve('');
    // core 元数据读不到/坏掉只按无元数据处理，不阻断正文导入
    var corePromise = coreEntry
      ? extractEntry(coreEntry).then(utf8Decode, function () { return ''; })
      : Promise.resolve('');
    return Promise.all([extractEntry(docEntry), stylesPromise, corePromise])
      .then(function (results) {
        var parsed = paragraphsToNovel(
          parseParagraphs(utf8Decode(results[0])),
          parseStyleMap(results[1])
        );
        var meta = parseCoreProps(results[2]);
        if (!parsed.title && meta.title) parsed.title = meta.title;
        if (meta.author) parsed.author = meta.author;
        // core 简介为准（导出时与正文前置段落同源）；无 core 简介时
        // 保留 paragraphsToNovel 从前置段落还原的简介。
        if (meta.intro) parsed.intro = meta.intro;
        if (meta.genre) parsed.genre = meta.genre;
        if (meta.tags && meta.tags.length) parsed.tags = meta.tags;
        return parsed;
      });
  }

  /* ---------------- 导出 ---------------- */

  var api = {
    buildDocx: buildDocx,
    parseDocx: parseDocx,
    // 供整合 / 测试复用的小工具
    crc32: crc32,
    escapeXml: escapeXml,
    unescapeXml: unescapeXml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MojianDocx = api;
  }
})(typeof self !== 'undefined' ? self : this);
