"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../sentence-tools.js");
const {
  splitSentences, splitParagraphs, sentenceStats, chapterSeams,
  sentenceReportText, seamReportText,
} = tools;

const ch = (content, title, extra) => Object.assign({ title: title || "第一章", content }, extra || {});
const ofType = (issues, type) => issues.filter((i) => i.type === type);
const seamIssues = (result, type) =>
  result.seams.flatMap((s) => s.issues).filter((i) => !type || i.type === type);

/* ---------- splitSentences：偏移与基本拆句 ---------- */

test("拆句偏移与原文切片一致，words 为去空白字符数", () => {
  const content = "  他推开门。\n\n  风 吹 进来！她笑了";
  const sentences = splitSentences(content);
  assert.equal(sentences.length, 3);
  sentences.forEach((s) => {
    assert.equal(content.slice(s.startOffset, s.endOffset), s.text);
  });
  assert.equal(sentences[0].text, "他推开门。");
  assert.equal(sentences[0].startOffset, 2);
  assert.equal(sentences[0].words, 5);
  assert.equal(sentences[1].text, "风 吹 进来！");
  assert.equal(sentences[1].words, 5); // 空白不计
  assert.equal(sentences[2].text, "她笑了"); // 无句末标点的尾句
});

test("中文句读与英文句末标点均断句，分号也断句", () => {
  const sentences = splitSentences("他来了；她走了？真的！好。Yes! Really? Done.");
  assert.deepEqual(sentences.map((s) => s.text),
    ["他来了；", "她走了？", "真的！", "好。", "Yes!", "Really?", "Done."]);
});

test("小数点不断句", () => {
  const sentences = splitSentences("这块玉重3.14两，标价1,000.5元。他付了钱。");
  assert.equal(sentences.length, 2);
  assert.equal(sentences[0].text, "这块玉重3.14两，标价1,000.5元。");
  assert.equal(sentences[1].text, "他付了钱。");
});

test("省略号整段为一个句末标记：…… / ...... / ...", () => {
  const a = splitSentences("他欲言又止……最终什么也没说。");
  assert.deepEqual(a.map((s) => s.text), ["他欲言又止……", "最终什么也没说。"]);
  const b = splitSentences("Wait......then he left. 她愣住了...转身就走。");
  assert.deepEqual(b.map((s) => s.text),
    ["Wait......", "then he left.", "她愣住了...", "转身就走。"]);
  const c = splitSentences("话还没说完…门就开了。");
  assert.deepEqual(c.map((s) => s.text), ["话还没说完…", "门就开了。"]);
});

test("引号等闭合符号跟随句末标点并入本句", () => {
  const sentences = splitSentences("“走。”他转身。“真的吗？”她问。（旁白。）正文继续。");
  assert.deepEqual(sentences.map((s) => s.text),
    ["“走。”", "他转身。", "“真的吗？”", "她问。", "（旁白。）", "正文继续。"]);
  const combo = splitSentences("什么？！他惊呆了。");
  assert.deepEqual(combo.map((s) => s.text), ["什么？！", "他惊呆了。"]);
});

test("换行段落边界断句，无标点行尾也成句", () => {
  const sentences = splitSentences("第一行没有标点\n第二行也没有\n\n第三行有标点。\n尾行");
  assert.deepEqual(sentences.map((s) => s.text),
    ["第一行没有标点", "第二行也没有", "第三行有标点。", "尾行"]);
});

test("splitSentences 空与非法入参不抛错", () => {
  assert.deepEqual(splitSentences(""), []);
  assert.deepEqual(splitSentences("  \n\n "), []);
  assert.deepEqual(splitSentences(null), []);
  assert.deepEqual(splitSentences(undefined), []);
  assert.deepEqual(splitSentences({}), []);
  assert.deepEqual(splitSentences([]), []);
});

test("splitParagraphs 按非空行分段且偏移一致", () => {
  const content = "  第一段。\n\n第二段，\n第三段";
  const paras = splitParagraphs(content);
  assert.equal(paras.length, 3);
  paras.forEach((p) => assert.equal(content.slice(p.startOffset, p.endOffset), p.text));
  assert.deepEqual(paras.map((p) => p.words), [4, 4, 3]);
  assert.deepEqual(splitParagraphs(null), []);
});

/* ---------- sentenceStats：分布与中位数 ---------- */

test("句长/段长分布分桶计数占比，平均与中位数正确", () => {
  // 四句字数（含句号）：4 / 6 / 8 / 10，各自成段
  const content = ["甲乙丙。", "甲乙丙丁戊。", "甲乙丙丁戊己庚。", "甲乙丙丁戊己庚辛壬。"].join("\n");
  const result = sentenceStats([ch(content)]);
  assert.equal(result.summary.sentenceCount, 4);
  assert.equal(result.summary.paragraphCount, 4);
  assert.equal(result.summary.averageSentenceWords, 7);
  assert.equal(result.summary.medianSentenceWords, 7); // (6+8)/2
  assert.equal(result.summary.minSentenceWords, 4);
  assert.equal(result.summary.maxSentenceWords, 10);
  const firstBucket = result.sentenceDistribution[0];
  assert.equal(firstBucket.label, "≤10字");
  assert.equal(firstBucket.count, 4);
  assert.equal(firstBucket.ratio, 1);
  assert.equal(firstBucket.percent, 100);
  assert.equal(result.paragraphDistribution[0].count, 4);
  assert.ok(result.hints.length > 0);
  assert.equal(result.truncated, false);
});

test("奇数个句子中位数取中间值，分布占比求和为 1", () => {
  const content = "甲。乙丙丁戊己庚辛壬癸子丑。甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥。";
  const result = sentenceStats([ch(content)]);
  assert.equal(result.summary.sentenceCount, 3);
  assert.equal(result.summary.medianSentenceWords, 12);
  const ratioSum = result.sentenceDistribution.reduce((a, b) => a + b.ratio, 0);
  assert.ok(Math.abs(ratioSum - 1) < 0.001);
});

/* ---------- sentenceStats：五类 issue 与边界 ---------- */

test("超长句：80 字不报、81 字 medium、121 字 high", () => {
  const mk = (n) => ch("甲".repeat(n - 1) + "。");
  const result = sentenceStats([mk(80), mk(81), mk(121)]);
  const issues = ofType(result.issues, "long-sentence");
  assert.equal(issues.length, 2);
  assert.equal(issues[0].chapterIndex, 1);
  assert.equal(issues[0].severity, "medium");
  assert.equal(issues[0].words, 81);
  assert.equal(issues[1].chapterIndex, 2);
  assert.equal(issues[1].severity, "high");
  assert.ok(issues[0].excerpt.length > 0);
  assert.equal(issues[0].offset, 0);
  // 自定义阈值
  const custom = sentenceStats([mk(50)], { longSentence: 40 });
  assert.equal(ofType(custom.issues, "long-sentence").length, 1);
});

test("逗号连排：5 个不报、6 个报、10 个 high（句末句号不算句内分隔）", () => {
  const withCommas = (n) => ch(Array(n + 1).fill("甲乙").join("，") + "。");
  const result = sentenceStats([withCommas(5), withCommas(6), withCommas(10)]);
  const issues = ofType(result.issues, "comma-run");
  assert.equal(issues.length, 2);
  assert.equal(issues[0].chapterIndex, 1);
  assert.equal(issues[0].commaCount, 6);
  assert.equal(issues[0].severity, "medium");
  assert.equal(issues[1].commaCount, 10);
  assert.equal(issues[1].severity, "high");
  const custom = sentenceStats([withCommas(3)], { commaRun: 3 });
  assert.equal(ofType(custom.issues, "comma-run").length, 1);
});

test("超长段：500 字不报、501 字报、1001 字 high", () => {
  const mk = (n) => ch("甲".repeat(n));
  const result = sentenceStats([mk(500), mk(501), mk(1001)]);
  const issues = ofType(result.issues, "long-paragraph");
  assert.equal(issues.length, 2);
  assert.equal(issues[0].words, 501);
  assert.equal(issues[0].severity, "medium");
  assert.equal(issues[1].severity, "high");
});

test("连续短句：4 句不报、5 句报一条，11 字句打断计数", () => {
  const short = "甲乙丙。"; // 4 字
  const four = sentenceStats([ch(short.repeat(4))]);
  assert.equal(ofType(four.issues, "short-sentence-run").length, 0);
  const five = sentenceStats([ch(short.repeat(5))]);
  const issues = ofType(five.issues, "short-sentence-run");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].count, 5);
  assert.equal(issues[0].severity, "low");
  assert.equal(issues[0].offset, 0);
  // 中间插入一句 11 字，连续段被打断
  const broken = sentenceStats([ch(short.repeat(4) + "甲乙丙丁戊己庚辛壬癸。" + short.repeat(4))]);
  assert.equal(ofType(broken.issues, "short-sentence-run").length, 0);
  // 恰好 10 字的句子仍算短句
  const tenWords = "甲乙丙丁戊己庚辛壬。"; // 10 字
  const ten = sentenceStats([ch(tenWords.repeat(5))]);
  assert.equal(ofType(ten.issues, "short-sentence-run").length, 1);
});

test("连续短段：4 段不报、5 段报一条，31 字段打断计数", () => {
  const para = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未。"; // 19 字短段，但句子不短
  const four = sentenceStats([ch(Array(4).fill(para).join("\n"))]);
  assert.equal(ofType(four.issues, "short-paragraph-run").length, 0);
  const five = sentenceStats([ch(Array(5).fill(para).join("\n"))]);
  const issues = ofType(five.issues, "short-paragraph-run");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].count, 5);
  const longPara = "甲".repeat(31);
  const broken = sentenceStats([ch(
    Array(4).fill(para).concat([longPara], Array(4).fill(para)).join("\n"))]);
  assert.equal(ofType(broken.issues, "short-paragraph-run").length, 0);
});

test("issues 上限截断并标注 truncated / totalIssues", () => {
  const longChapter = ch(("甲".repeat(90) + "。").repeat(5));
  const result = sentenceStats([longChapter], { maxIssues: 2 });
  assert.equal(result.issues.length, 2);
  assert.equal(result.truncated, true);
  assert.equal(result.summary.truncated, true);
  assert.ok(result.totalIssues >= 5);
  assert.equal(result.summary.issueCount, result.totalIssues);
  assert.equal(result.summary.returnedIssueCount, 2);
});

test("回收站章节跳过，chapterIndex 为原下标", () => {
  const chapters = [
    ch("正常的一章，写得不长。", "第一章"),
    ch("甲".repeat(200) + "。", "已删章", { trashed: true }),
    ch("甲".repeat(90) + "。", "第三章"),
  ];
  const result = sentenceStats(chapters);
  assert.equal(result.summary.trashedChapterCount, 1);
  assert.equal(result.summary.chapterCount, 2);
  const issues = ofType(result.issues, "long-sentence");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].chapterIndex, 2);
  assert.equal(issues[0].chapterTitle, "第三章");
});

test("sentenceStats 空与非法入参不抛错", () => {
  [null, undefined, {}, [], "x", 42].forEach((input) => {
    const result = sentenceStats(input);
    assert.equal(result.summary.sentenceCount, 0);
    assert.deepEqual(result.issues, []);
    assert.ok(result.hints.length > 0);
  });
  const messy = sentenceStats([null, 42, {}, { title: "空章", content: "" }, ch("有内容。")], "非法 options");
  assert.equal(messy.summary.sentenceCount, 1);
  assert.equal(messy.summary.emptyChapterCount, 2); // {} 与空章（非对象条目不计）
});

/* ---------- chapterSeams ---------- */

test("重复衔接：下章开头与上章结尾大段重复检出", () => {
  const repeated = "夜色漫过青石板路，他站在巷口，听见远处传来更夫的梆子声，一下，又一下。";
  const result = chapterSeams([
    ch("前文写了很多事情。\n" + repeated, "第一章"),
    ch(repeated + "\n他这才转身往回走。", "第二章"),
  ]);
  const issues = seamIssues(result, "duplicate-seam");
  assert.equal(issues.length, 1);
  assert.ok(issues[0].duplicateChars >= 20);
  assert.equal(result.seams[0].fromIndex, 0);
  assert.equal(result.seams[0].toIndex, 1);
  assert.ok(result.seams[0].tailPreview.includes("夜色"));
  assert.ok(result.seams[0].headPreview.includes("夜色"));
  // 正常衔接不报
  const clean = chapterSeams([
    ch("他推开门，走了进去。", "第一章"),
    ch("屋里坐着一位老人，正在煮茶。", "第二章"),
  ]);
  assert.equal(seamIssues(clean, "duplicate-seam").length, 0);
});

test("上章未收句：逗号/顿号/无标点结尾报，省略号与破折号悬念不报", () => {
  const mkPair = (tail) => chapterSeams([
    ch("正文正文。" + tail, "第一章"),
    ch("新的一章开始了，阳光很好。", "第二章"),
  ]);
  assert.equal(seamIssues(mkPair("他刚要开口，"), "unfinished-sentence").length, 1);
  assert.equal(seamIssues(mkPair("他买了笔、墨、"), "unfinished-sentence").length, 1);
  assert.equal(seamIssues(mkPair("他望着远方"), "unfinished-sentence").length, 1);
  assert.equal(seamIssues(mkPair("他欲言又止……"), "unfinished-sentence").length, 0);
  assert.equal(seamIssues(mkPair("话音未落——"), "unfinished-sentence").length, 0);
  assert.equal(seamIssues(mkPair("他望着远方。"), "unfinished-sentence").length, 0);
  assert.equal(seamIssues(mkPair("“你到底是谁？”"), "unfinished-sentence").length, 0);
});

test("悬念后跳时间：悬念标记 + 时间跳跃词同时出现才报", () => {
  const hit = chapterSeams([
    ch("就在这时，门外传来急促的脚步声，到底是谁？", "第一章"),
    ch("三天后，城里恢复了平静，没人再提那晚的事。", "第二章"),
  ]);
  const issues = seamIssues(hit, "suspense-time-jump");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].timeJump, "三天后");
  // 只有悬念、没有跳时间
  const noJump = chapterSeams([
    ch("突然，灯灭了！", "第一章"),
    ch("黑暗中有人低声说道：别出声。", "第二章"),
  ]);
  assert.equal(seamIssues(noJump, "suspense-time-jump").length, 0);
  // 只有跳时间、没有悬念
  const noSuspense = chapterSeams([
    ch("他回到家中，洗漱完毕，早早睡下了。", "第一章"),
    ch("翌日清晨，他照常去铺子里开门。", "第二章"),
  ]);
  assert.equal(seamIssues(noSuspense, "suspense-time-jump").length, 0);
  // 一个月后 / 转眼 等词表
  const month = chapterSeams([
    ch("她盯着那封信，心里只有一个念头：他还活着吗？", "第一章"),
    ch("一个月后，驿站送来了一个包裹。", "第二章"),
  ]);
  assert.equal(seamIssues(month, "suspense-time-jump").length, 1);
});

test("人物断档：章尾人物下章缺席且场景未收才报，别名出现不算断档", () => {
  const notes = [
    { type: "人物", title: "林晚/晚晚", content: "别名：小晚\n女主，剑客。" },
    { type: "地点", title: "青石巷", content: "老街。" },
  ];
  const hit = chapterSeams([
    ch("夜里，林晚推开窗，正在听雨，忽然听见楼下有人喊她的名字。", "第一章"),
    ch("沈青在城外扎营，望着远处的烽火，一夜无眠。", "第二章"),
  ], notes);
  const issues = seamIssues(hit, "character-dropout");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].character, "林晚");
  // 下章以别名出现，不算断档
  const aliasPresent = chapterSeams([
    ch("夜里，林晚推开窗，正在听雨，忽然听见楼下有人喊她的名字。", "第一章"),
    ch("小晚第二天一早就出了城，沈青在城外等她。", "第二章"),
  ], notes);
  assert.equal(seamIssues(aliasPresent, "character-dropout").length, 0);
  // 章尾场景正常收束，下章换视角不报
  const closed = chapterSeams([
    ch("林晚回到房中，吹灭油灯，沉沉睡去。", "第一章"),
    ch("沈青在城外扎营，望着远处的烽火，一夜无眠。", "第二章"),
  ], notes);
  assert.equal(seamIssues(closed, "character-dropout").length, 0);
  // sceneUnclosedOnly=false 时收束场景也报
  const relaxed = chapterSeams([
    ch("林晚回到房中，吹灭油灯，沉沉睡去。", "第一章"),
    ch("沈青在城外扎营，望着远处的烽火，一夜无眠。", "第二章"),
  ], notes, { sceneUnclosedOnly: false });
  assert.equal(seamIssues(relaxed, "character-dropout").length, 1);
  // 无人物卡时不报
  const noNotes = chapterSeams([
    ch("夜里，林晚正在听雨，忽然听见有人喊她。", "第一章"),
    ch("沈青在城外扎营。", "第二章"),
  ]);
  assert.equal(seamIssues(noNotes, "character-dropout").length, 0);
});

test("连接词开头检出且可关闭", () => {
  const chapters = [
    ch("他把信折好，放进口袋。", "第一章"),
    ch("然而，事情远没有结束。", "第二章"),
    ch("于是众人散去，各回各家。", "第三章"),
  ];
  const result = chapterSeams(chapters);
  const issues = seamIssues(result, "connective-opening");
  assert.equal(issues.length, 2);
  assert.equal(issues[0].connective, "然而");
  assert.equal(issues[1].connective, "于是");
  const off = chapterSeams(chapters, null, { checkConnectiveOpening: false });
  assert.equal(seamIssues(off, "connective-opening").length, 0);
  const offAlias = chapterSeams(chapters, { connectiveOpening: false });
  assert.equal(seamIssues(offAlias, "connective-opening").length, 0);
});

test("空章跳过并在 summary 标注，衔接跨空章配对", () => {
  const result = chapterSeams([
    ch("第一章的内容，写完了。", "第一章"),
    ch("", "第二章"),
    ch("   \n  ", "第三章"),
    ch("第四章直接开始了。", "第四章"),
  ]);
  assert.equal(result.seams.length, 1);
  assert.equal(result.seams[0].fromIndex, 0);
  assert.equal(result.seams[0].toIndex, 3);
  assert.equal(result.summary.emptyChapterCount, 2);
  assert.deepEqual(result.summary.emptyChapters.map((c) => c.chapterIndex), [1, 2]);
  assert.ok(result.hints.some((h) => h.includes("空章")));
});

test("回收站章节跳过，衔接下标为原下标", () => {
  const result = chapterSeams([
    ch("第一章写完了。", "第一章"),
    ch("删掉的章，然而开头。", "已删章", { trashed: true }),
    ch("然而第二章这样开头。", "第二章"),
  ]);
  assert.equal(result.seams.length, 1);
  assert.equal(result.seams[0].fromIndex, 0);
  assert.equal(result.seams[0].toIndex, 2);
  assert.equal(result.summary.trashedChapterCount, 1);
  assert.equal(seamIssues(result, "connective-opening").length, 1);
});

test("chapterSeams 空与非法入参不抛错，整本书对象可传", () => {
  [null, undefined, {}, [], "x"].forEach((input) => {
    const result = chapterSeams(input, "非法 notes", "非法 options");
    assert.deepEqual(result.seams, []);
    assert.ok(result.hints.length > 0);
  });
  const single = chapterSeams([ch("只有一章。")]);
  assert.deepEqual(single.seams, []);
  const novel = {
    chapters: [ch("林晚正在练剑，忽然剑断了。", "第一章"), ch("沈青去了集市。", "第二章")],
    notes: [{ type: "人物", title: "林晚", content: "" }],
  };
  const fromNovel = chapterSeams(novel);
  assert.equal(seamIssues(fromNovel, "character-dropout").length, 1);
});

/* ---------- 报告文本 ---------- */

test("sentenceReportText 输出分布、问题与提示", () => {
  const stats = sentenceStats([ch("甲".repeat(90) + "。短句。")]);
  const text = sentenceReportText(stats, "《测试书》句段体检");
  assert.ok(text.includes("《测试书》句段体检"));
  assert.ok(text.includes("句长分布"));
  assert.ok(text.includes("段长分布"));
  assert.ok(text.includes("超长句"));
  assert.ok(text.includes("提示"));
  assert.ok(sentenceReportText(null).includes("暂无"));
  assert.ok(sentenceReportText(stats).includes("句段体检报告"));
});

test("seamReportText 输出每对衔接与问题，干净衔接标注正常", () => {
  const result = chapterSeams([
    ch("他刚要开口，", "第一章"),
    ch("然而没人听他说话。", "第二章"),
    ch("众人散去，夜色渐深。", "第三章"),
  ]);
  const text = seamReportText(result, "衔接报告");
  assert.ok(text.includes("《第一章》→《第二章》"));
  assert.ok(text.includes("上章未收句"));
  assert.ok(text.includes("连接词开头"));
  assert.ok(text.includes("衔接正常"));
  assert.ok(seamReportText(null).includes("暂无"));
  assert.ok(seamReportText(result.seams).includes("《第一章》"));
});

/* ---------- 入参不变 ---------- */

test("入参不变：冻结的 chapters/notes/options 不被修改", () => {
  const chapters = [
    ch("林晚正在听雨，忽然有人敲门。", "第一章"),
    ch("然而她没有开门，只是静静听着。", "第二章"),
  ];
  const notes = [{ type: "人物", title: "林晚/晚晚", content: "别名：小晚" }];
  const options = { longSentence: 10, maxIssues: 5 };
  const snapshot = JSON.stringify({ chapters, notes, options });
  chapters.forEach((c) => Object.freeze(c));
  Object.freeze(chapters);
  notes.forEach((n) => Object.freeze(n));
  Object.freeze(notes);
  Object.freeze(options);
  sentenceStats(chapters, options);
  chapterSeams(chapters, notes, options);
  splitSentences(chapters[0].content);
  assert.equal(JSON.stringify({ chapters, notes, options }), snapshot);
});

test("导出 API 齐全", () => {
  ["splitSentences", "splitParagraphs", "sentenceStats", "chapterSeams",
   "sentenceReportText", "seamReportText"].forEach((name) => {
    assert.equal(typeof tools[name], "function", name);
  });
  assert.equal(tools.DEFAULT_OPTIONS.longSentence, 80);
  assert.equal(tools.DEFAULT_OPTIONS.maxIssues, 200);
});
