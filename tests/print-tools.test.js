"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../print-tools.js");

const {
  buildPrintableHtml,
  buildShareCardData,
  renderShareCardSvg,
  wrapText,
  estimateReadingTime,
  escapeHtml,
  formatWordCount,
  formatDuration
} = tools;

function sampleNovel() {
  return {
    title: "雾桥",
    genre: "悬疑",
    intro: "林晚回到雾桥镇，追查十年前的失踪案。\n雾散之前，真相只有一个。",
    coverColor: "#315c5c",
    status: "连载中",
    chapters: [
      { title: "第一章 归乡", status: "done", content: "清晨，林晚站在雾桥上。\n她握紧袖口里的铜镜。" },
      { title: "第二章 夜访", status: "draft", content: "深夜，有人敲响了她的门。" },
      { title: "第三章 铜镜", status: "done", content: "铜镜再次发烫。" }
    ]
  };
}

/* ---------- 可打印 HTML ---------- */

test("buildPrintableHtml 生成完整文档：封面/简介/目录/章节分页与打印 CSS", () => {
  const html = buildPrintableHtml(sampleNovel());
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(html.includes('<html lang="zh-CN">'));
  assert.ok(html.includes("<title>雾桥</title>"));
  // 封面 / 简介 / 目录
  assert.ok(html.includes('class="cover"'));
  assert.ok(html.includes('<h1 class="book-title">雾桥</h1>'));
  assert.ok(html.includes("悬疑"));
  assert.ok(html.includes('class="intro-page"'));
  assert.ok(html.includes("追查十年前的失踪案"));
  assert.ok(html.includes('class="toc"'));
  assert.ok(html.includes('href="#chapter-1"'));
  assert.ok(html.includes('href="#chapter-3"'));
  // 章节与段落
  assert.ok(html.includes('id="chapter-1"'));
  assert.ok(html.includes('<h2 class="chapter-title">第一章 归乡</h2>'));
  assert.ok(html.includes("<p>清晨，林晚站在雾桥上。</p>"));
  assert.ok(html.includes("<p>她握紧袖口里的铜镜。</p>"));
  // 打印样式：@page 页边距+页码、@media print、分页、段首缩进、衬线、标题居中
  assert.ok(html.includes("@page"));
  assert.ok(html.includes("size: A4"));
  assert.ok(html.includes("margin: 2.2cm 2cm 2.4cm"));
  assert.ok(html.includes("counter(page)"));
  assert.ok(html.includes("counter(pages)"));
  assert.ok(html.includes("@media print"));
  assert.ok(html.includes(".no-print { display: none !important; }"));
  assert.ok(html.includes("page-break-before: always"));
  assert.ok(html.includes("text-indent: 2em"));
  assert.ok(html.includes("Noto Serif SC"));
  assert.ok(/\.chapter-title \{[^}]*text-align: center/.test(html));
  // 屏幕上的打印按钮（打印时隐藏）
  assert.ok(html.includes("window.print()"));
});

test("buildPrintableHtml 选项：关目录/简介、字号行高、纸张", () => {
  const html = buildPrintableHtml(sampleNovel(), {
    includeToc: false, includeIntro: false, fontSize: 14, lineHeight: 2, pageSize: "A5"
  });
  assert.ok(!html.includes('class="toc"'));
  assert.ok(!html.includes('class="intro-page"'));
  assert.ok(!html.includes("追查十年前的失踪案")); // 简介关掉后全文不应出现
  assert.ok(html.includes("font-size: 14pt"));
  assert.ok(html.includes("line-height: 2"));
  assert.ok(html.includes("size: A5"));
  // 字符串字号与非法值兜底 / 钳制
  assert.ok(buildPrintableHtml(sampleNovel(), { fontSize: "16px" }).includes("font-size: 16px"));
  assert.ok(buildPrintableHtml(sampleNovel(), { fontSize: "999pt" }).includes("font-size: 28pt"));
  assert.ok(buildPrintableHtml(sampleNovel(), { fontSize: "evil;}" }).includes("font-size: 12pt"));
  assert.ok(buildPrintableHtml(sampleNovel(), { pageSize: "A4; } x {" }).includes("size: A4"));
});

test("buildPrintableHtml onlyDone 只导出完成章", () => {
  const html = buildPrintableHtml(sampleNovel(), { onlyDone: true });
  assert.ok(html.includes("第一章 归乡"));
  assert.ok(html.includes("第三章 铜镜"));
  assert.ok(!html.includes("第二章 夜访")); // 草稿章正文与目录都不出现
  assert.ok(!html.includes("有人敲响了她的门"));
  assert.ok(html.includes("共 2 章"));
  // 中文状态值也算完成
  const cn = buildPrintableHtml(
    { title: "x", chapters: [{ title: "甲章", status: "已完成", content: "甲" },
                            { title: "乙章", status: "草稿", content: "乙" }] },
    { onlyDone: true });
  assert.ok(cn.includes("甲章") && !cn.includes("乙章"));
  // 没有完成章时给出提示而非空文档
  const none = buildPrintableHtml(
    { title: "x", chapters: [{ title: "草稿章", status: "draft", content: "……" }] },
    { onlyDone: true });
  assert.ok(none.includes("暂无已完成的章节"));
});

test("buildPrintableHtml 全面转义书名/简介/章名/正文，防注入", () => {
  const evil = {
    title: '<script>alert("x")</script>',
    genre: "a&b",
    intro: "简介 <b>加粗</b> & '引号'",
    chapters: [{ title: '第一章 <img src=x onerror=alert(1)>', status: "done",
                 content: '正文 </p><script>alert(2)</script> & "引号"' }]
  };
  const html = buildPrintableHtml(evil);
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("a&amp;b"));
  assert.ok(html.includes("&lt;b&gt;加粗&lt;/b&gt; &amp; &#39;引号&#39;"));
  assert.ok(html.includes("&lt;/p&gt;&lt;script&gt;alert(2)&lt;/script&gt; &amp; &quot;引号&quot;"));
  // 页眉 CSS 字符串里的书名引号也被转义，且 </style> 无法破出样式块
  assert.ok(html.includes('\\"x\\"'));
  const breakout = buildPrintableHtml({ title: "</style><script>alert(3)</script>", chapters: [] });
  assert.ok(!breakout.includes("</style><script>"));
  assert.equal((breakout.match(/<\/style>/g) || []).length, 1);
});

test("buildPrintableHtml 空数据容错且不修改入参", () => {
  for (const novel of [null, undefined, {}, { chapters: null }]) {
    const html = buildPrintableHtml(novel);
    assert.ok(html.includes("未命名"));
    assert.ok(html.includes("暂无章节内容"));
  }
  const novel = sampleNovel();
  const snapshot = JSON.stringify(novel);
  buildPrintableHtml(novel, { onlyDone: true });
  assert.equal(JSON.stringify(novel), snapshot);
  // 无标题章节按原序号命名；空正文有占位
  const html = buildPrintableHtml({ title: "x", chapters: [{ content: "" }, { title: "", content: "有字" }] });
  assert.ok(html.includes("第1章") && html.includes("第2章"));
  assert.ok(html.includes("（本章暂无内容）"));
});

/* ---------- wrapText ---------- */

test("wrapText 中文按字宽换行，标点不落行首", () => {
  assert.deepEqual(wrapText("你好世界啊", 2), ["你好", "世界", "啊"]);
  assert.deepEqual(wrapText("你好，世界。", 3), ["你好，", "世界。"]);
  assert.deepEqual(wrapText("短句", 10), ["短句"]);
  assert.deepEqual(wrapText("", 5), []);
  assert.deepEqual(wrapText("   ", 5), []);
  assert.deepEqual(wrapText(null, 5), []);
});

test("wrapText 中英混排：英文按半宽、单词不拆、超宽硬拆", () => {
  // hello 宽 2.5，world 宽 2.5，加空格共 5.5 > 5
  assert.deepEqual(wrapText("hello world", 5), ["hello", "world"]);
  assert.deepEqual(wrapText("hello world", 6), ["hello world"]);
  // 你好(2) + 空格(0.5) + hello(2.5) = 5 恰好一行
  assert.deepEqual(wrapText("你好 hello 世界", 5), ["你好 hello", "世界"]);
  assert.deepEqual(wrapText("ab你好cd", 3), ["ab你好", "cd"]);
  assert.deepEqual(wrapText("abcdefghij", 2), ["abcd", "efgh", "ij"]); // 每行 4 个半宽字符
  assert.deepEqual(wrapText("第1章 test开始", 4), ["第1章", "test开始"]); // test 宽 2 + 开始 2 = 4
});

test("wrapText 保留显式换行与段落空行，行首尾空格清理", () => {
  assert.deepEqual(wrapText("第一行\n第二行", 10), ["第一行", "第二行"]);
  assert.deepEqual(wrapText("甲\n\n乙", 10), ["甲", "", "乙"]);
  assert.deepEqual(wrapText("  hello   world  ", 20), ["hello world"]);
});

/* ---------- 分享卡片 ---------- */

test("buildShareCardData 汇总字数/章数/今日/连续天数并截断简介", () => {
  const novel = sampleNovel();
  novel.intro = "雾".repeat(200);
  const data = buildShareCardData(novel, { todayWords: 1500, streakDays: 7 });
  assert.equal(data.title, "雾桥");
  assert.equal(data.genre, "悬疑");
  // 字数口径：去空白。第1章 21 + 第2章 12 + 第3章 7
  assert.equal(data.totalWords, 40);
  assert.equal(data.chapterCount, 3);
  assert.equal(data.doneChapterCount, 2);
  assert.equal(data.todayWords, 1500);
  assert.equal(data.todayWordsText, "1,500 字");
  assert.equal(data.streakDays, 7);
  assert.equal(data.streakText, "连续写作 7 天");
  assert.equal(data.coverColor, "#315c5c");
  assert.equal(Array.from(data.intro).length, 90); // 默认截断 90 字含省略号
  assert.ok(data.intro.endsWith("…"));
});

test("buildShareCardData stats 覆盖与别名、非法颜色兜底、万字格式", () => {
  const data = buildShareCardData(sampleNovel(),
    { totalWords: 123456, today: 20000, streak: 30, coverColor: "red;evil" });
  assert.equal(data.totalWords, 123456);
  assert.equal(data.totalWordsText, "12.3 万字");
  assert.equal(data.todayWords, 20000);
  assert.equal(data.streakDays, 30);
  assert.equal(data.coverColor, "#7c4a2d");
  assert.equal(buildShareCardData({}, {}).title, "未命名");
  assert.equal(buildShareCardData({}, {}).genre, "未分类");
  assert.equal(buildShareCardData(sampleNovel(), { coverColor: "#ABC" }).coverColor, "#aabbcc");
  assert.equal(formatWordCount(10000), "1 万字");
  assert.equal(formatWordCount(9999), "9,999 字");
});

test("renderShareCardSvg 输出 1200x630、渐变按 coverColor、含关键数据", () => {
  const data = buildShareCardData(sampleNovel(), { todayWords: 1500, streakDays: 7 });
  const svg = renderShareCardSvg(data);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('width="1200"'));
  assert.ok(svg.includes('height="630"'));
  assert.ok(svg.includes('viewBox="0 0 1200 630"'));
  assert.ok(svg.includes("<linearGradient"));
  assert.ok(svg.includes('stop-color="#315c5c"')); // 渐变中段为封面色
  assert.ok(svg.endsWith("</svg>"));
  for (const text of ["雾桥", "悬疑", "连载中", "林晚回到雾桥镇", "40 字", "3 章", "1,500 字", "7 天", "连续写作"]) {
    assert.ok(svg.includes(text), text);
  }
  // options 覆盖颜色与品牌
  const custom = renderShareCardSvg(data, { coverColor: "#112233", brand: "我的书房" });
  assert.ok(custom.includes('stop-color="#112233"'));
  assert.ok(custom.includes("我的书房"));
});

test("renderShareCardSvg 转义且长书名/长简介自动换行截断不溢出", () => {
  const data = buildShareCardData({
    title: '<b>超长书名</b>' + "雾".repeat(60),
    genre: "玄幻 & 修仙",
    intro: "简介<script>alert(1)</script>" + "长".repeat(300),
    coverColor: "#5b5f97",
    chapters: [{ title: "一", status: "done", content: "字".repeat(100) }]
  }, { todayWords: 10, streakDays: 1 });
  const svg = renderShareCardSvg(data);
  assert.ok(!svg.includes("<script>alert"));
  assert.ok(!svg.includes("<b>超长书名</b>"));
  assert.ok(svg.includes("&lt;b&gt;超长书名&lt;/b&gt;"));
  assert.ok(svg.includes("玄幻 &amp; 修仙"));
  assert.ok(svg.includes("…")); // 截断标记
  // 所有 text 元素的 y 不越过底部数据区（boxY = 482，数据文字在其内）
  const ys = [...svg.matchAll(/<text[^>]* y="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.ok(ys.length > 0 && Math.max(...ys) <= 630);
  const introYs = ys.filter(y => y > 360 && y < 482); // 排除类型标签文字
  assert.ok(introYs.length <= 2); // 两行书名时简介最多两行，避免压住数据区
});

/* ---------- 阅读时长 ---------- */

test("estimateReadingTime 全书与每章分钟数、总时长文案", () => {
  const novel = {
    title: "x",
    chapters: [
      { title: "第一章", status: "done", content: "字".repeat(800) },   // 800/400 = 2 分
      { title: "第二章", status: "draft", content: "字 ".repeat(400) }, // 去空白 400 字 = 1 分
      { title: "第三章", status: "done", content: "" }
    ]
  };
  const r = estimateReadingTime(novel);
  assert.equal(r.charsPerMinute, 400);
  assert.equal(r.totalChars, 1200);
  assert.equal(r.totalMinutes, 3);
  assert.equal(r.durationText, "3 分钟");
  assert.equal(r.totalDurationText, "3 分钟");
  assert.deepEqual(r.chapters.map(c => c.minutes), [2, 1, 0]);
  assert.deepEqual(r.chapters.map(c => c.title), ["第一章", "第二章", "第三章"]);
  assert.equal(r.chapters[0].wordCount, 800);

  // 自定义速度 + 超过一小时的文案（25000 字 / 400 = 62.5 -> 63 分）
  const long = estimateReadingTime(
    { chapters: [{ title: "长章", content: "字".repeat(25000) }] }, 400);
  assert.equal(long.totalMinutes, 63);
  assert.equal(long.durationText, "1 小时 3 分");
  assert.equal(long.totalHours, 1.1);
  const fast = estimateReadingTime(novel, 800);
  assert.equal(fast.totalMinutes, 2); // 1200/800 = 1.5 -> 向上取整
  assert.equal(estimateReadingTime(novel, { charsPerMinute: 200, onlyDone: true }).totalChars, 800);
});

test("estimateReadingTime / formatDuration 边界：空书、整小时、非法速度", () => {
  const empty = estimateReadingTime(null);
  assert.equal(empty.totalChars, 0);
  assert.equal(empty.totalMinutes, 0);
  assert.equal(empty.durationText, "0 分钟");
  assert.deepEqual(empty.chapters, []);
  assert.equal(formatDuration(60), "1 小时");
  assert.equal(formatDuration(125), "2 小时 5 分");
  assert.equal(formatDuration(45), "45 分钟");
  // 非法速度回退 400；极慢速度不除零
  assert.equal(estimateReadingTime(sampleNovel(), "abc").charsPerMinute, 400);
  assert.equal(estimateReadingTime(sampleNovel(), 0).charsPerMinute, 1);
  // 不足 1 分钟的非空章节至少记 1 分钟
  const tiny = estimateReadingTime({ chapters: [{ title: "短", content: "十个字的小章节啊。" }] });
  assert.equal(tiny.chapters[0].minutes, 1);
  assert.equal(tiny.totalMinutes, 1);
});

test("escapeHtml 覆盖五种字符", () => {
  assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  assert.equal(escapeHtml(null), "");
});

/* ---------- 打印稿分卷分隔 ---------- */

test("buildPrintableHtml 带卷：目录卷行 + 正文卷分隔区块，未分卷在前、空卷省略、孤儿按未分卷、回收站不导出", () => {
  const html = buildPrintableHtml({
    title: "分卷之书",
    volumes: [
      { id: "v1", title: "第一卷 风起", intro: "卷一简介。" },
      { id: "v2", title: "第二卷 云涌" },
      { id: "v3", title: "空卷不应出现" }
    ],
    chapters: [
      { title: "第一章 入卷", content: "甲。", volumeId: "v1" },
      { title: "序章 未分", content: "乙。" },
      { title: "回收站章不应出现", content: "丁。", volumeId: "v1", trashed: true },
      { title: "孤儿章", content: "戊。", volumeId: "不存在的卷" },
      { title: "第二章 卷二", content: "己。", volumeId: "v2" }
    ]
  });
  // 正文顺序：未分卷章 -> 卷一分隔 -> 卷一章 -> 卷二分隔 -> 卷二章
  const order = ["序章 未分", "孤儿章", 'class="volume" id="volume-1"', "第一卷 风起", "卷一简介。",
    "第一章 入卷", 'class="volume" id="volume-2"', "第二卷 云涌", "第二章 卷二"]
    .map(t => html.lastIndexOf(t));
  assert.ok(order.every((pos, i) => pos >= 0 && (i === 0 || pos > order[i - 1])),
    "卷分隔与章节顺序应为未分卷在前、逐卷导出");
  // 目录：卷行链接卷区块，卷内章缩进类，锚点与正文 id 对应
  assert.ok(html.includes('<li class="toc-volume"><a href="#volume-1">'));
  assert.ok(html.includes('<li class="toc-in-volume"><a href="#chapter-3">'));
  assert.ok(html.includes('id="chapter-3"'));
  assert.ok(html.includes(".volume { page-break-before: always"));
  assert.ok(!html.includes("空卷不应出现"));
  assert.ok(!html.includes("回收站章不应出现"));
});

test("buildPrintableHtml 无卷/卷全为空时与旧版逐字一致", () => {
  const base = sampleNovel();
  const noVol = buildPrintableHtml(base);
  assert.equal(buildPrintableHtml({ ...base, volumes: [] }), noVol);
  assert.equal(
    buildPrintableHtml({ ...base, volumes: [{ id: "v1", title: "没人归入的卷" }, null] }),
    noVol);
  assert.ok(!noVol.includes('class="volume"'));
  assert.ok(!noVol.includes("toc-volume"));
});

test("buildPrintableHtml onlyDone 后变空的卷省略，卷名转义", () => {
  const html = buildPrintableHtml({
    title: "x",
    volumes: [
      { id: "v1", title: "只有草稿的卷" },
      { id: "v2", title: "卷 <二> & 三" }
    ],
    chapters: [
      { title: "草稿章", status: "draft", content: "甲。", volumeId: "v1" },
      { title: "完成章", status: "done", content: "乙。", volumeId: "v2" }
    ]
  }, { onlyDone: true });
  assert.ok(!html.includes("只有草稿的卷"));
  assert.ok(!html.includes("草稿章"));
  assert.ok(html.includes('<h2 class="volume-title">卷 &lt;二&gt; &amp; 三</h2>'));
  assert.ok(html.includes("完成章"));
});
