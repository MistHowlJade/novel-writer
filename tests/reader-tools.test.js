"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildReadingBook, paginateChapter, readingProgress, splitForSpeech,
  bookmarkKey, serializeBookmark, parseBookmark, searchInBook, DEFAULTS,
} = require("../reader-tools.js");

/* ---------- buildReadingBook ---------- */

test("buildReadingBook 过滤回收站、清洗段落、保留段首、生成目录", () => {
  const book = buildReadingBook({
    title: "  雨夜集  ",
    chapters: [
      {
        id: "c1", title: " 第一章 雨 ",
        content: "　　雨落了。  \n\n\n他推开门。\r\n   \nHello world",
        status: "done",
      },
      { id: "c2", title: "删掉的章", content: "不该出现", trashed: true },
      { id: "c3", title: "", content: "", status: "draft" },
      null,
      "不是对象",
    ],
  });
  assert.equal(book.title, "雨夜集");
  assert.equal(book.chapters.length, 2);
  assert.deepEqual(book.chapters[0], {
    id: "c1",
    title: "第一章 雨",
    // 空行去掉、行尾空白去掉、段首全角缩进保留
    paragraphs: ["　　雨落了。", "他推开门。", "Hello world"],
    words: 19, // 雨落了。(4) + 他推开门。(5) + Helloworld(10)，空白不计
  });
  assert.deepEqual(book.chapters[1],
    { id: "c3", title: "未命名章节", paragraphs: [], words: 0 });
  assert.equal(book.totalWords, 19);
  assert.deepEqual(book.toc, [
    { index: 0, title: "第一章 雨", words: 19 },
    { index: 1, title: "未命名章节", words: 0 },
  ]);
});

test("buildReadingBook 空输入与缺失字段回退", () => {
  assert.deepEqual(buildReadingBook(null),
    { title: "未命名", chapters: [], totalWords: 0, toc: [] });
  assert.deepEqual(buildReadingBook({}),
    { title: "未命名", chapters: [], totalWords: 0, toc: [] });
  const book = buildReadingBook({ title: "x", chapters: [{ content: "正文" }] });
  assert.equal(book.chapters[0].id, null);
  assert.equal(book.chapters[0].title, "未命名章节");
  assert.equal(book.totalWords, 2);
  // 数字 id 原样保留
  assert.equal(buildReadingBook({ chapters: [{ id: 7, content: "" }] }).chapters[0].id, 7);
});

/* ---------- paginateChapter ---------- */

test("paginateChapter 贪心装箱，段落不拆", () => {
  const pages = paginateChapter(["一二三四", "五六七八", "九十甲乙"], 8);
  assert.deepEqual(pages, [
    { paragraphs: ["一二三四", "五六七八"], chars: 8 },
    { paragraphs: ["九十甲乙"], chars: 4 },
  ]);
  // 第一段 6 字、第二段 3 字，上限 8：第二段整段移到下一页，不拆段凑页
  assert.deepEqual(paginateChapter(["一二三四五六", "七八九"], 8), [
    { paragraphs: ["一二三四五六"], chars: 6 },
    { paragraphs: ["七八九"], chars: 3 },
  ]);
});

test("paginateChapter 超长段按句拆，片段参与装箱", () => {
  const pages = paginateChapter(["甲甲甲甲。乙乙乙乙。丙丙丙丙。"], 10);
  assert.deepEqual(pages, [
    { paragraphs: ["甲甲甲甲。", "乙乙乙乙。"], chars: 10 },
    { paragraphs: ["丙丙丙丙。"], chars: 5 },
  ]);
});

test("paginateChapter 单句仍超限时按分句标点拆，再不行硬切", () => {
  // 一句话三个分句，各 5 字，上限 10
  assert.deepEqual(paginateChapter(["甲甲甲甲，乙乙乙乙，丙丙丙丙。"], 10), [
    { paragraphs: ["甲甲甲甲，", "乙乙乙乙，"], chars: 10 },
    { paragraphs: ["丙丙丙丙。"], chars: 5 },
  ]);
  // 无任何标点：按字数硬切
  assert.deepEqual(paginateChapter(["一二三四五六七八九十"], 4), [
    { paragraphs: ["一二三四"], chars: 4 },
    { paragraphs: ["五六七八"], chars: 4 },
    { paragraphs: ["九十"], chars: 2 },
  ]);
});

test("paginateChapter 拆段时第一片保留段首缩进，页字数不超限", () => {
  const pages = paginateChapter(["　　甲甲甲甲。乙乙乙乙。"], 5);
  assert.deepEqual(pages, [
    { paragraphs: ["　　甲甲甲甲。"], chars: 5 },
    { paragraphs: ["乙乙乙乙。"], chars: 5 },
  ]);

  const longPara = "他走过长长的街道，看见河边的灯火。".repeat(30);
  const many = paginateChapter([longPara, "短段。", longPara], 100);
  assert.ok(many.length > 1);
  for (const page of many) assert.ok(page.chars <= 100, `chars=${page.chars}`);
  // 拼回所有页的段落即原文（句间无空白可丢）
  assert.equal(many.flatMap(p => p.paragraphs).join(""), longPara + "短段。" + longPara);
});

test("paginateChapter 空章、字符串输入、非法每页字数", () => {
  assert.deepEqual(paginateChapter([], 100), []);
  assert.deepEqual(paginateChapter(["", "   "], 100), []);
  assert.deepEqual(paginateChapter(null, 100), []);
  assert.deepEqual(paginateChapter(123, 100), []);
  assert.deepEqual(paginateChapter("第一段\n\n第二段", 100),
    [{ paragraphs: ["第一段", "第二段"], chars: 6 }]);
  // 非法上限回退默认 800
  assert.deepEqual(paginateChapter(["你好"], 0), [{ paragraphs: ["你好"], chars: 2 }]);
  assert.deepEqual(paginateChapter(["你好"], NaN), [{ paragraphs: ["你好"], chars: 2 }]);
  assert.equal(DEFAULTS.charsPerPage, 800);
});

/* ---------- readingProgress ---------- */

function bookOfWords(...wordsList) {
  return {
    title: "t",
    chapters: wordsList.map((words, i) => ({ id: "c" + i, title: "第" + i + "章", paragraphs: [], words })),
    totalWords: wordsList.reduce((a, b) => a + b, 0),
    toc: [],
  };
}

test("readingProgress 百分比、已读、剩余分钟（当前页计入已读）", () => {
  const book = bookOfWords(400, 400, 400); // 全书 1200 字
  let p = readingProgress(book, 0, 0, 2); // 第一章第 1/2 页
  assert.equal(p.readWords, 200);
  assert.equal(p.percent, 16.7);
  assert.equal(p.remainingWords, 1000);
  assert.equal(p.remainingMinutes, 3); // ceil(1000/400)
  assert.equal(p.wordsPerMinute, 400);

  p = readingProgress(book, 1, 1, 2); // 第二章末页
  assert.equal(p.readWords, 800);
  assert.equal(p.percent, 66.7);
  assert.equal(p.remainingMinutes, 1);

  p = readingProgress(book, 2, 3, 4); // 最后一章最后一页正好读完
  assert.equal(p.readWords, 1200);
  assert.equal(p.percent, 100);
  assert.equal(p.remainingWords, 0);
  assert.equal(p.remainingMinutes, 0);
});

test("readingProgress 阅读速度可调（options 对象或数字）", () => {
  const book = bookOfWords(400, 400, 400);
  assert.equal(readingProgress(book, 0, 0, 2, { wordsPerMinute: 200 }).remainingMinutes, 5);
  assert.equal(readingProgress(book, 0, 0, 2, 1000).remainingMinutes, 1);
  // 非法速度回退 400
  const p = readingProgress(book, 0, 0, 2, { wordsPerMinute: 0 });
  assert.equal(p.wordsPerMinute, 400);
  assert.equal(p.remainingMinutes, 3);
});

test("readingProgress 下标钳制与空书", () => {
  const book = bookOfWords(400, 400, 400);
  const p = readingProgress(book, 99, 99, 2);
  assert.equal(p.chapterIndex, 2);
  assert.equal(p.pageIndex, 1);
  assert.equal(p.percent, 100);
  const q = readingProgress(book, -5, -1, 0);
  assert.equal(q.chapterIndex, 0);
  assert.equal(q.pageIndex, 0);
  assert.equal(q.pagesInChapter, 1);

  assert.deepEqual(readingProgress(buildReadingBook(null), 0, 0, 1), {
    percent: 0, readWords: 0, totalWords: 0, remainingWords: 0,
    remainingMinutes: 0, wordsPerMinute: 400,
    chapterIndex: 0, pageIndex: 0, pagesInChapter: 0,
  });
  // 有章但全书 0 字：不除零
  assert.equal(readingProgress(bookOfWords(0, 0), 1, 0, 1).percent, 0);
});

/* ---------- splitForSpeech ---------- */

test("splitForSpeech 按句末标点切分，正常长度不合并", () => {
  assert.deepEqual(
    splitForSpeech("雨下了一整夜，街道上积满了水。他推开门，望着远处亮起的灯火。"),
    ["雨下了一整夜，街道上积满了水。", "他推开门，望着远处亮起的灯火。"]);
  // 连续句末标点归同一句
  assert.deepEqual(
    splitForSpeech("这件事真的就这样结束了吗？！他简直不敢相信自己的眼睛。"),
    ["这件事真的就这样结束了吗？！", "他简直不敢相信自己的眼睛。"]);
  // 换行断句（无标点也断）
  assert.deepEqual(
    splitForSpeech("这一行没有句末标点但足够长啊\n第二行同样没有标点也足够长"),
    ["这一行没有句末标点但足够长啊", "第二行同样没有标点也足够长"]);
});

test("splitForSpeech 对话闭合引号归本句，过短句合并", () => {
  assert.deepEqual(
    splitForSpeech("「你来了吗？」他站在门口问。 “走吧，我们该出发了。”她说完便转身离开了院子。"),
    ["「你来了吗？」他站在门口问。", "“走吧，我们该出发了。”", "她说完便转身离开了院子。"]);
  // 碎句先合并，合并后与下一长句超限则不再并
  assert.deepEqual(
    splitForSpeech("好。他点头。雨停了，天边露出了晚霞，街道上的人也渐渐多了起来。", 30),
    ["好。他点头。", "雨停了，天边露出了晚霞，街道上的人也渐渐多了起来。"]);
});

test("splitForSpeech 省略号断句，小数点不切", () => {
  assert.deepEqual(
    splitForSpeech("他站在雨里沉默了很久很久……然后慢慢抬起头来，望向窗外远山。"),
    ["他站在雨里沉默了很久很久……", "然后慢慢抬起头来，望向窗外远山。"]);
  assert.deepEqual(
    splitForSpeech("价格是3.14元，他点了点头...然后转身离开了那家小商店，走向车站。"),
    ["价格是3.14元，他点了点头...", "然后转身离开了那家小商店，走向车站。"]);
});

test("splitForSpeech 长句按逗号再切、无标点长句硬切、长度恒不超限", () => {
  assert.deepEqual(
    splitForSpeech("他走过长长的街道，看见了河边的灯火，又听见远处传来的钟声，心里忽然安静了下来。", 20),
    ["他走过长长的街道，看见了河边的灯火，", "又听见远处传来的钟声，", "心里忽然安静了下来。"]);
  assert.deepEqual(splitForSpeech("一".repeat(50), 20).map(s => s.length), [20, 20, 10]);

  const longText = ("这是一个很长的句子，里面有很多很多的描写，".repeat(20)) + "终于结束了。";
  for (const s of splitForSpeech(longText)) assert.ok(s.length <= 180, `len=${s.length}`);
  for (const s of splitForSpeech(longText, 40)) assert.ok(s.length <= 40, `len=${s.length}`);
});

test("splitForSpeech 空文本与非法 maxLen", () => {
  assert.deepEqual(splitForSpeech(""), []);
  assert.deepEqual(splitForSpeech(null), []);
  assert.deepEqual(splitForSpeech("  \n  "), []);
  assert.equal(DEFAULTS.speechMaxLen, 180);
  // 非法 maxLen 回退 180，短文本照常返回
  assert.deepEqual(splitForSpeech("你好世界。", 0), ["你好世界。"]);
  assert.deepEqual(splitForSpeech("你好世界。", NaN), ["你好世界。"]);
});

/* ---------- 书签 ---------- */

test("bookmarkKey 键名与非法 id", () => {
  assert.equal(bookmarkKey("novel-1"), "mojian-reader-bookmark-v1:novel-1");
  assert.equal(bookmarkKey(42), "mojian-reader-bookmark-v1:42");
  // id 里的特殊字符转义，不与其它书撞键
  assert.equal(bookmarkKey("a:b/c"), "mojian-reader-bookmark-v1:a%3Ab%2Fc");
  assert.equal(bookmarkKey(""), null);
  assert.equal(bookmarkKey("   "), null);
  assert.equal(bookmarkKey(null), null);
  assert.equal(bookmarkKey({}), null);
});

test("书签序列化/解析往返，多余字段丢弃", () => {
  const bm = { novelId: "n1", chapterId: "c9", page: 3, updatedAt: 1700000000000 };
  const raw = serializeBookmark({ ...bm, extra: "丢掉", nested: { x: 1 } });
  assert.equal(typeof raw, "string");
  assert.deepEqual(parseBookmark(raw), bm);
  // 对象直传也可解析；页码小数取整、id 去空白
  assert.deepEqual(
    parseBookmark({ novelId: " n1 ", chapterId: "c9", page: 3.9, updatedAt: 5 }),
    { novelId: "n1", chapterId: "c9", page: 3, updatedAt: 5 });
  // 数字 id 保留类型
  assert.deepEqual(
    parseBookmark(serializeBookmark({ novelId: 1, chapterId: 2, page: 0, updatedAt: 5 })),
    { novelId: 1, chapterId: 2, page: 0, updatedAt: 5 });
});

test("serializeBookmark 缺省 updatedAt 自动填当前时间", () => {
  const before = Date.now();
  const bm = parseBookmark(serializeBookmark({ novelId: "n1", chapterId: "c1", page: 0 }));
  const after = Date.now();
  assert.ok(bm.updatedAt >= before && bm.updatedAt <= after);
});

test("书签非法输入一律返回 null", () => {
  for (const bad of ["不是JSON", "", "   ", "[]", "null", "123", null, undefined, 42, []]) {
    assert.equal(parseBookmark(bad), null, JSON.stringify(bad));
  }
  // 缺字段 / 字段不合法
  assert.equal(parseBookmark(JSON.stringify({ chapterId: "c", page: 0, updatedAt: 1 })), null);
  assert.equal(parseBookmark(JSON.stringify({ novelId: "", chapterId: "c", page: 0, updatedAt: 1 })), null);
  assert.equal(parseBookmark(JSON.stringify({ novelId: "n", chapterId: "c", page: -1, updatedAt: 1 })), null);
  assert.equal(parseBookmark(JSON.stringify({ novelId: "n", chapterId: "c", page: "2", updatedAt: 1 })), null);
  assert.equal(parseBookmark(JSON.stringify({ novelId: "n", chapterId: "c", page: 0 })), null); // 解析时 updatedAt 必填
  assert.equal(parseBookmark(JSON.stringify({ novelId: "n", chapterId: "c", page: 0, updatedAt: "昨天" })), null);
  assert.equal(parseBookmark(JSON.stringify({ novelId: "n", chapterId: "c", page: 0, updatedAt: -5 })), null);

  assert.equal(serializeBookmark(null), null);
  assert.equal(serializeBookmark({ novelId: "n", page: 0 }), null); // 缺 chapterId
  assert.equal(serializeBookmark({ novelId: "n", chapterId: "c", page: -1 }), null);
  assert.equal(serializeBookmark({ novelId: "n", chapterId: "c", page: NaN }), null);
  assert.equal(serializeBookmark({ novelId: "n", chapterId: "c", page: 0, updatedAt: "x" }), null);
});

/* ---------- searchInBook ---------- */

function sampleBook() {
  return buildReadingBook({
    title: "雨夜集",
    chapters: [
      { id: "c1", title: "第一章 雨夜", content: "雨落在青石板上。\n他想起那个雨夜，心里一紧。" },
      { id: "c2", title: "第二章 晴天", content: "Hello world, hello Muse\n阳光很好。" },
      { id: "c3", title: "回收站章", content: "雨夜雨夜", trashed: true },
      { id: "c4", title: "第三章 归途", content: "没有目标词的一章。" },
    ],
  });
}

test("searchInBook 中文查找：计数、章节定位、回收站不计", () => {
  const hits = searchInBook(sampleBook(), "雨夜");
  assert.equal(hits.length, 1); // 回收站章不出现
  assert.equal(hits[0].chapterIndex, 0);
  assert.equal(hits[0].chapterTitle, "第一章 雨夜");
  assert.equal(hits[0].count, 2); // 标题 1 次 + 正文 1 次
  assert.equal(hits[0].snippets[0], "第一章 雨夜"); // 标题命中 snippet 即标题
  assert.ok(hits[0].snippets[1].includes("那个雨夜"));
});

test("searchInBook 大小写不敏感，snippet 上下文与省略标记", () => {
  const hits = searchInBook(sampleBook(), "HELLO", { contextChars: 5 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].chapterIndex, 1);
  assert.equal(hits[0].count, 2);
  assert.deepEqual(hits[0].snippets, ["Hello worl…", "…rld, hello Muse"]);
});

test("searchInBook snippet 条数上限、只要计数、重叠不重复计", () => {
  const book = buildReadingBook({
    chapters: [{ id: "c", title: "章", content: "猫".repeat(10) }],
  });
  const hits = searchInBook(book, "猫", { maxSnippets: 2, contextChars: 1 });
  assert.equal(hits[0].count, 10);
  assert.equal(hits[0].snippets.length, 2);
  assert.deepEqual(searchInBook(book, "猫", { maxSnippets: 0 })[0].snippets, []);

  const overlap = buildReadingBook({ chapters: [{ id: "c", title: "章", content: "aaa" }] });
  assert.equal(searchInBook(overlap, "aa")[0].count, 1); // 不重叠计数
});

test("searchInBook 空查询、无命中、原始 novel 输入", () => {
  assert.deepEqual(searchInBook(sampleBook(), ""), []);
  assert.deepEqual(searchInBook(sampleBook(), "   "), []);
  assert.deepEqual(searchInBook(sampleBook(), null), []);
  assert.deepEqual(searchInBook(sampleBook(), "不存在的词"), []);
  assert.deepEqual(searchInBook(null, "雨"), []);

  // 直接传原始 novel 也能查，且过滤回收站
  const hits = searchInBook({
    chapters: [
      { id: "a", title: "甲章", content: "目标在这里" },
      { id: "b", title: "乙章", content: "目标在回收站", trashed: true },
    ],
  }, "目标");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].chapterTitle, "甲章");
});
