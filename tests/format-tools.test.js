"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  formatText, detectLongParagraphs, DEFAULT_OPTIONS, CHANGE_LABELS,
} = require("../format-tools.js");

const IND = "　　"; // 两全角空格缩进
const LB = String.fromCharCode(0x3010); // 左方括号（全角）
const RB = String.fromCharCode(0x3011); // 右方括号（全角）
// 只看段内规则时关掉缩进与空行整理，避免计数互相干扰。
const fmt = (text, options) =>
  formatText(text, Object.assign({ indent: "keep", blankLines: false }, options));
const countOf = (result, type) => {
  const item = result.changes.find(c => c.type === type);
  return item ? item.count : 0;
};

/* ---------- 1. 英文标点转全角 ---------- */

test("punctuation：中文语境逗号句号问号叹号冒号分号括号转全角", () => {
  const r = fmt("他说:你好,世界!真的吗?好;走吧(注)。");
  assert.equal(r.text, "他说：你好，世界！真的吗？好；走吧（注）。");
  assert.equal(countOf(r, "punctuation"), 7);
  assert.equal(r.totalChanges, 7);
});

test("punctuation：方括号转全角，英文括号保留", () => {
  const r = fmt("他注[1]说(hello)了。");
  assert.equal(r.text, "他注" + LB + "1" + RB + "说（hello）了。");
  assert.equal(countOf(r, "punctuation"), 4);
  assert.equal(fmt("Hello (world) [note]").totalChanges, 0);
});

test("punctuation：小数/千分位/时间/比例不误伤", () => {
  const s = "价格3.14元，共1,000个，12:30开始，比例3:2。";
  const r = fmt(s);
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
});

test("punctuation：域名/文件名/缩略词/版本号/函数/数组不误伤", () => {
  for (const s of [
    "看example.com和report.pdf，还有U.S.A.与e.g.例子。",
    "他用foo(bar)和arr[1]，版本v1.2.3。",
  ]) {
    assert.equal(fmt(s).text, s, s);
    assert.equal(fmt(s).totalChanges, 0, s);
  }
});

test("punctuation：URL/邮箱/行内代码/Markdown 链接原样保护", () => {
  const s = "见https://example.com/a,b?x=1，好。邮箱a@b.com，代码`x,y;z`不动。[链接](https://example.com)好。";
  const r = fmt(s);
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
});

test("punctuation：英文整句不误伤", () => {
  const s = "Hello, world. How are you? I am fine: yes; ok! (Really)";
  const r = fmt(s);
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
});

test("punctuation：英文整句嵌在中文里也保留，单个英文词的中文句句末转全角", () => {
  assert.equal(fmt("他说 Hello world. 然后笑了。").totalChanges, 0);
  assert.equal(fmt("Are you ok? 他问。").totalChanges, 0);
  const r = fmt("他说 Hello. 然后笑了。");
  assert.equal(r.text, "他说 Hello。然后笑了。");
  assert.equal(countOf(r, "punctuation"), 1);
});

test("punctuation：中英混排贴着中文的标点转全角", () => {
  const r = fmt("Tom,今年20岁.他说:Hello.");
  assert.equal(r.text, "Tom，今年20岁。他说：Hello。");
  assert.equal(countOf(r, "punctuation"), 4);
  assert.equal(r.totalChanges, 4);
});

/* ---------- 2. 省略号 / 破折号 / 重复标点 ---------- */

test("ellipsis：... 与多句号与单个 … 规范为 ……", () => {
  const r = fmt("等等...他走了。。。。。。真的…好……");
  assert.equal(r.text, "等等……他走了……真的……好……");
  assert.equal(countOf(r, "ellipsis"), 3);
  assert.equal(r.totalChanges, 3);
});

test("dash：-- 与单 — 与 --- 规范为 ——，单个连字符保留", () => {
  const r = fmt("他--她—真的---好——走-停");
  assert.equal(r.text, "他——她——真的——好——走-停");
  assert.equal(countOf(r, "dash"), 3);
  assert.equal(fmt("well-known，2026-12-11，1-2").totalChanges, 0);
});

test("repeatPunctuation：重复合并，叹号问号上限保留 2，？！合法保留", () => {
  const r = fmt("好。。走，，停；；看！！！问？？？答？！行！？完");
  assert.equal(r.text, "好。走，停；看！！问？？答？！行！？完");
  assert.equal(countOf(r, "repeatPunctuation"), 5);
  assert.equal(r.totalChanges, 5);
});

test("repeatPunctuation：ASCII 重复串只计 1 处，不与标点转换重复计数", () => {
  const r = fmt("好,,走!!!");
  assert.equal(r.text, "好，走！！");
  assert.equal(countOf(r, "repeatPunctuation"), 2);
  assert.equal(countOf(r, "punctuation"), 0);
  assert.equal(fmt("好..走").text, "好。走");
  assert.equal(countOf(fmt("好..走"), "repeatPunctuation"), 1);
});

/* ---------- 3. 直引号转弯引号 ---------- */

test("quotes：双引号与单引号配对转换", () => {
  const r = fmt("他说\"你好\"又说'好'。");
  assert.equal(r.text, "他说“你好”又说‘好’。");
  assert.equal(countOf(r, "quotes"), 4);
});

test("quotes：嵌套引号", () => {
  const r = fmt("他说\"她讲'好'了\"。");
  assert.equal(r.text, "他说“她讲‘好’了”。");
  assert.equal(countOf(r, "quotes"), 4);
});

test("quotes：don't 等词内撇号不动", () => {
  const s = "don't stop, it's fine";
  const r = fmt(s);
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
});

test("quotes：所有格撇号转 ’，英寸英尺标记不动", () => {
  assert.equal(fmt("the dogs' toys").text, "the dogs’ toys");
  assert.equal(countOf(fmt("the dogs' toys"), "quotes"), 1);
  const s = "屏幕12\"大小，6'2\"高。";
  assert.equal(fmt(s).text, s);
  assert.equal(fmt(s).totalChanges, 0);
});

test("quotes：与已有弯引号混排时按深度配对；未闭合只转开引号", () => {
  assert.equal(fmt("“你好\"他说").text, "“你好”他说");
  assert.equal(countOf(fmt("“你好\"他说"), "quotes"), 1);
  const r = fmt("\"你好");
  assert.equal(r.text, "“你好");
  assert.equal(formatText(r.text).totalChanges, 1); // 只剩默认缩进
  assert.equal(fmt(r.text).totalChanges, 0);
});

/* ---------- 4. 空行 / 行首尾空格 / 段首缩进 ---------- */

test("默认：多空行压为段间一空行，去行首尾空格，加两全角空格缩进", () => {
  const r = formatText("\n\n  第一段  \n\n\n\n第二段,没有缩进.\n\n");
  assert.equal(r.text, IND + "第一段\n\n" + IND + "第二段，没有缩进。");
  assert.equal(countOf(r, "blankLines"), 3);   // 首部 + 段间多空行 + 尾部
  assert.equal(countOf(r, "trimLines"), 1);    // 第一段行尾空格（行首归 indent）
  assert.equal(countOf(r, "indent"), 2);
  assert.equal(countOf(r, "punctuation"), 2);
  assert.equal(r.totalChanges, 8);
});

test("blankLineBetweenParagraphs=false：段间无空行", () => {
  const r = formatText("甲\n\n\n乙", { indent: "none", blankLineBetweenParagraphs: false });
  assert.equal(r.text, "甲\n乙");
  assert.equal(countOf(r, "blankLines"), 1);
  assert.equal(
    formatText("甲\n乙", { indent: "none", blankLineBetweenParagraphs: false }).totalChanges, 0);
  const r2 = formatText("甲\n乙", { indent: "none" }); // 默认段间空一行
  assert.equal(r2.text, "甲\n\n乙");
  assert.equal(countOf(r2, "blankLines"), 1);
  assert.equal(formatText("甲\n\n乙", { indent: "none", blankLine: "none" }).text, "甲\n乙");
});

test("indent=none：去掉全角缩进；indent=keep：行首原样只去行尾", () => {
  const r = formatText(IND + "甲\n\n" + IND + "乙", { indent: "none" });
  assert.equal(r.text, "甲\n\n乙");
  assert.equal(countOf(r, "indent"), 2);
  assert.equal(r.totalChanges, 2);
  const keep = formatText("  甲  \n\n\t乙", { indent: "keep" });
  assert.equal(keep.text, "  甲\n\n\t乙");
  assert.equal(countOf(keep, "trimLines"), 1);
  assert.equal(keep.totalChanges, 1);
});

test("trimLines=false：行尾空格保留，缩进照加", () => {
  const r = formatText("甲  ", { trimLines: false });
  assert.equal(r.text, IND + "甲  ");
  assert.equal(countOf(r, "indent"), 1);
  assert.equal(countOf(r, "trimLines"), 0);
});

test("blankLines=false：空行结构与 CRLF 原样保留", () => {
  const s = "甲\r\n\r\n\r\n乙\r\n";
  const r = formatText(s, { blankLines: false, indent: "keep" });
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
  assert.equal(formatText("甲\n\n乙", { blankLine: "keep", indent: "keep" }).totalChanges, 0);
});

test("标题/列表/分隔线不加缩进，列表标记不被破坏", () => {
  const r = formatText("# 第一章,开始\n\n- 列表,一\n\n---\n\n正文,好。");
  assert.equal(r.text, "# 第一章，开始\n\n- 列表，一\n\n---\n\n" + IND + "正文，好。");
  assert.equal(countOf(r, "indent"), 1);
  assert.equal(countOf(r, "punctuation"), 3);
  assert.equal(formatText("1. 第一,好").text, "1. 第一，好");
});

test("punctuationSpaces：删除标点旁多余空格", () => {
  const r = fmt("你好 , 世界 。他说 \"好\" 了");
  assert.equal(r.text, "你好，世界。他说“好”了");
  assert.equal(countOf(r, "punctuationSpaces"), 5);
  assert.equal(countOf(r, "punctuation"), 1);
  assert.equal(countOf(r, "quotes"), 2);
  assert.equal(r.totalChanges, 8);
  // 英文词间空格保留
  assert.equal(fmt("Hello world, again").totalChanges, 0);
});

/* ---------- 5. 全角/半角数字字母 ---------- */

test("width：默认不改数字字母", () => {
  assert.equal(DEFAULT_OPTIONS.toFullWidthDigits, false);
  assert.equal(fmt("第3章共20人，A座").totalChanges, 0);
});

test("toFullWidthDigits：中文语境数字转全角，保守保留其余", () => {
  const r = fmt(
    "第3章共20人，价格3.14元，12:30开始，Room 101号，MP3播放，2026-12-11。",
    { toFullWidthDigits: true });
  assert.equal(r.text, "第３章共２０人，价格3.14元，12:30开始，Room 101号，MP3播放，2026-12-11。");
  assert.equal(countOf(r, "width"), 3);
});

test("toFullWidthLetters：单个字母转全角，英文单词不转", () => {
  const r = fmt("A座和X光，Tom来了", { toFullWidthLetters: true });
  assert.equal(r.text, "Ａ座和Ｘ光，Tom来了");
  assert.equal(countOf(r, "width"), 2);
});

test("toHalfWidthAlphanumerics 与 width 总开关；全角半角冲突时半角优先", () => {
  const r = fmt("１２３ＡＢＣ第３章", { toHalfWidthAlphanumerics: true });
  assert.equal(r.text, "123ABC第3章");
  assert.equal(countOf(r, "width"), 7);
  assert.equal(fmt("第3章A座", { width: "fullwidth" }).text, "第３章Ａ座");
  assert.equal(fmt("第３章", { width: "halfwidth" }).text, "第3章");
  const conflict = fmt("第3章", { toFullWidthDigits: true, toHalfWidthAlphanumerics: true });
  assert.equal(conflict.text, "第3章");
  assert.equal(countOf(conflict, "width"), 0);
});

/* ---------- 开关关闭生效 ---------- */

test("开关：逐项关闭后对应规则不生效，其余规则照常", () => {
  assert.equal(fmt("你好,世界.", { punctuation: false }).text, "你好,世界.");
  assert.equal(fmt("等等...", { punctuation: false }).text, "等等……"); // 省略号仍规范
  assert.equal(fmt("等等...走。。。", { ellipsis: false }).text, "等等...走。。。");
  assert.equal(fmt("等等...走。。。", { ellipsis: false }).totalChanges, 0);
  assert.equal(fmt("他--她—走", { dash: false }).text, "他--她—走");
  assert.equal(fmt("好。。走，，停！！！", { repeatPunctuation: false }).totalChanges, 0);
  const asciiRepeat = fmt("好,,走", { repeatPunctuation: false });
  assert.equal(asciiRepeat.text, "好，，走"); // 只转全角，不合并
  assert.equal(countOf(asciiRepeat, "punctuation"), 2);
  assert.equal(fmt("他说\"你好\"。", { quotes: false }).text, "他说\"你好\"。");
  assert.equal(fmt("你好 ， 世界", { punctuationSpaces: false }).text, "你好 ， 世界");
  assert.equal(fmt("你好,世界", { normalizePunctuation: false }).text, "你好,世界"); // 别名
});

test("开关：全部关闭时逐字保留原文（含 CRLF 与首尾空格）", () => {
  const s = "  甲,乙...  \r\n\r\n\"好\"--走  \r\n";
  const r = formatText(s, {
    punctuation: false, ellipsis: false, dash: false, repeatPunctuation: false,
    quotes: false, punctuationSpaces: false, blankLines: false, trimLines: false,
    indent: "keep",
  });
  assert.equal(r.text, s);
  assert.equal(r.totalChanges, 0);
  assert.deepEqual(r.changes, []);
});

/* ---------- changes 统计结构 ---------- */

test("changes：只列 count>0、顺序固定、label 齐全、totalChanges 为总和", () => {
  const r = formatText("他说:\"你好,世界!\"然后走了...");
  assert.deepEqual(r.changes.map(c => c.type),
    ["punctuation", "ellipsis", "quotes", "indent"]);
  for (const c of r.changes) {
    assert.equal(c.label, CHANGE_LABELS[c.type]);
    assert.ok(c.count > 0);
  }
  assert.equal(r.totalChanges, r.changes.reduce((s, c) => s + c.count, 0));
  assert.equal(r.totalChanges, 7);
});

test("已排版好的文本零改动；空文本与纯空白", () => {
  const done = IND + "他说：“你好，世界！”\n\n" + IND + "然后走了……";
  const r = formatText(done);
  assert.equal(r.text, done);
  assert.deepEqual(r.changes, []);
  assert.equal(r.totalChanges, 0);
  assert.deepEqual(formatText(""), { text: "", changes: [], totalChanges: 0 });
  assert.deepEqual(formatText(null), { text: "", changes: [], totalChanges: 0 });
  assert.deepEqual(formatText(undefined), { text: "", changes: [], totalChanges: 0 });
  const blank = formatText("  \n\n ");
  assert.equal(blank.text, "");
  assert.equal(countOf(blank, "blankLines"), 1);
});

/* ---------- 幂等性 ---------- */

test("幂等：各类 messy 文本 × 各组 options，第二次零改动", () => {
  const samples = [
    "他说:\"你好,世界!\"然后走了...",
    "Hello, world. How are you? don't stop, it's fine: yes; ok!",
    "价格3.14元,共1,000个,12:30开始,看example.com介绍,第3章A座.",
    "等等。。。。。。他--她—真的吗？！太好了！！！好。。走，，停",
    "\n\n  第一段  \r\n\r\n\r\n第二段,没有缩进.\n\n",
    "# 第一章,开始\n\n- 列表,一\n\n---\n\n正文,好。屏幕12\"大小。",
    "你好 , 世界 。他说 \"好\" 了，１２３ＡＢＣ。",
    "见https://example.com/a,b?x=1，好。代码`x,y;z`不动。",
    "",
    "  \n\n ",
  ];
  const optionSets = [
    undefined,
    { indent: "none", blankLineBetweenParagraphs: false },
    { indent: "keep", blankLines: false },
    { toFullWidthDigits: true, toFullWidthLetters: true },
    { toHalfWidthAlphanumerics: true },
    { punctuation: false, quotes: false },
    {
      punctuation: false, ellipsis: false, dash: false, repeatPunctuation: false,
      quotes: false, punctuationSpaces: false, blankLines: false, trimLines: false,
      indent: "keep",
    },
  ];
  for (const options of optionSets) {
    for (const s of samples) {
      const once = formatText(s, options);
      const twice = formatText(once.text, options);
      assert.equal(twice.text, once.text, JSON.stringify({ s, options }));
      assert.equal(twice.totalChanges, 0, JSON.stringify({ s, options, twice }));
      assert.deepEqual(twice.changes, []);
    }
  }
});

/* ---------- detectLongParagraphs ---------- */

test("detectLongParagraphs：短段落不报，恰好 maxChars 不报", () => {
  assert.deepEqual(detectLongParagraphs("短。\n\n也不长。"), []);
  assert.deepEqual(detectLongParagraphs("甲".repeat(9) + "。", 10), []);
  assert.deepEqual(detectLongParagraphs(""), []);
  assert.deepEqual(detectLongParagraphs(null), []);
});

test("detectLongParagraphs：位置、长度与句号拆分点", () => {
  const para = "甲".repeat(100) + "。" + "乙".repeat(100) + "。" + "丙".repeat(100) + "。";
  const text = "短。\n\n" + para;
  const found = detectLongParagraphs(text, 150);
  assert.equal(found.length, 1);
  const item = found[0];
  assert.equal(item.index, 1);        // 非空段落序号
  assert.equal(item.lineIndex, 2);
  assert.equal(item.lineNumber, 3);
  assert.equal(item.start, 4);
  assert.equal(item.end, 4 + para.length);
  assert.equal(text.slice(item.start, item.end), para);
  assert.equal(item.length, 303);
  assert.equal(item.maxChars, 150);
  assert.deepEqual(item.segmentLengths, [101, 101, 101]);
  assert.equal(item.splitPoints.length, 2);
  assert.equal(text.slice(item.splitPoints[0].offset).startsWith("乙"), true);
  assert.equal(text.slice(item.splitPoints[1].offset).startsWith("丙"), true);
  assert.equal(item.text.slice(item.splitPoints[0].paragraphOffset).startsWith("乙"), true);
  assert.equal(item.splitPoints[0].charsBefore, 101);
  assert.equal(item.splitPoints[0].charsAfter, 202);
  assert.ok(item.suggestion.includes("拆成 3 段"));
});

test("detectLongParagraphs：默认 500 字，非法 maxChars 回退 500，对象参数可用", () => {
  const found = detectLongParagraphs("甲".repeat(501));
  assert.equal(found.length, 1);
  assert.equal(found[0].maxChars, 500);
  assert.equal(detectLongParagraphs("甲".repeat(501), 0)[0].maxChars, 500);
  assert.equal(detectLongParagraphs("甲".repeat(501), "abc")[0].maxChars, 500);
  assert.equal(detectLongParagraphs("甲".repeat(101), { maxChars: 100 })[0].maxChars, 100);
});

test("detectLongParagraphs：无句末标点时不给拆分点，提示人工拆分", () => {
  const found = detectLongParagraphs("甲".repeat(600));
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].splitPoints, []);
  assert.deepEqual(found[0].segmentLengths, [600]);
  assert.ok(found[0].suggestion.includes("人工"));
});

test("detectLongParagraphs：闭引号跟随前一句，缩进不计入 start", () => {
  const para = "他说“" + "甲".repeat(20) + "。”" + "乙".repeat(20) + "。";
  const found = detectLongParagraphs(IND + para, 30);
  assert.equal(found.length, 1);
  assert.equal(found[0].start, 2);
  assert.equal(found[0].length, 46);
  assert.deepEqual(found[0].segmentLengths, [25, 21]);
  assert.equal(found[0].text.slice(found[0].splitPoints[0].paragraphOffset).startsWith("乙"), true);
});

test("detectLongParagraphs：多段超长逐段报告，不自动改原文", () => {
  const long = "甲".repeat(60) + "。" + "乙".repeat(60) + "。";
  const text = long + "\n\n短。\n\n" + long;
  const found = detectLongParagraphs(text, 100);
  assert.deepEqual(found.map(f => f.index), [0, 2]);
  assert.deepEqual(found.map(f => f.lineNumber), [1, 5]);
  for (const item of found) {
    assert.deepEqual(item.segmentLengths, [61, 61]);
    assert.equal(text.slice(item.start, item.end), long);
  }
});
