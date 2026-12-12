"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../text-tools.js");
const {
  cleanPlatformText, checkSensitiveWords, parseWordList,
  repeatedPhrases, readabilityHints, readabilityStats, DEFAULT_WORDS,
} = tools;

/* ---------- cleanPlatformText ---------- */

test("cleanPlatformText 空文本与 null", () => {
  for (const input of ["", null, undefined]) {
    const r = cleanPlatformText(input);
    assert.equal(r.text, "");
    assert.deepEqual(r.removedLines, []);
    assert.equal(r.stats.cleanedLength, 0);
    assert.equal(r.stats.removedLineCount, 0);
  }
});

test("cleanPlatformText 去除广告/水印整行并报告 removedLines", () => {
  const input = [
    "第一章 雨夜",
    "　　雨下了一夜。",
    "本章未完，点击下一页继续阅读",
    "请记住本书首发域名：www.example.com",
    "手机用户请浏览阅读，更优质的阅读体验。",
    "最新网址：https://example.net",
    "天才一秒记住本站地址",
    "（请收藏本站，方便下次阅读）",
    "他推开门，看见桌上的铜钱。",
  ].join("\n");
  const r = cleanPlatformText(input);
  assert.equal(r.text, "第一章 雨夜\n雨下了一夜。\n他推开门，看见桌上的铜钱。");
  assert.equal(r.removedLines.length, 6);
  assert.equal(r.stats.removedLineCount, 6);
  assert.ok(r.removedLines.some(l => l.includes("本章未完")));
});

test("cleanPlatformText 保守匹配：正文长句里出现广告词不删", () => {
  const prose = "他把纸条翻过来，上面写着最新网址几个字，墨迹还没干透，显然是刚刚才写上去的，他盯着那行字看了很久，心里慢慢浮起一个不太好的预感来。";
  const r = cleanPlatformText(prose);
  assert.equal(r.text, prose);
  assert.deepEqual(r.removedLines, []);
});

test("cleanPlatformText removeAds=false 时保留广告行", () => {
  const r = cleanPlatformText("正文。\n本章未完，点击下一页", { removeAds: false });
  assert.ok(r.text.includes("本章未完"));
  assert.deepEqual(r.removedLines, []);
});

test("cleanPlatformText 去除 HTML 标签与实体", () => {
  const html = "<p>他说：&ldquo;走吧。&rdquo;</p><p>雨&nbsp;停了 &amp; 天晴了&#8230;</p><br>下一行&lt;注&gt;";
  const r = cleanPlatformText(html);
  assert.equal(r.text, "他说：“走吧。”\n\n雨 停了 & 天晴了…\n\n下一行<注>");
  assert.ok(r.stats.htmlTagsRemoved >= 5);
  assert.ok(r.stats.entitiesDecoded >= 5);
});

test("cleanPlatformText 未知实体原样保留", () => {
  const r = cleanPlatformText("价格 &unknown; 元");
  assert.equal(r.text, "价格 &unknown; 元");
  assert.equal(r.stats.entitiesDecoded, 0);
});

test("cleanPlatformText 全角空格、多余空行与行首行尾空白", () => {
  const input = "\n\n　　第一段。　 \n\n\n\n　　第二段。\n\n";
  const r = cleanPlatformText(input);
  assert.equal(r.text, "第一段。\n\n第二段。");
});

test("cleanPlatformText keepIndent 保留并统一段首缩进", () => {
  const input = "　　有缩进的段落。\n没有缩进的段落。\n    四个空格缩进。";
  const r = cleanPlatformText(input, { keepIndent: true });
  assert.equal(r.text, "　　有缩进的段落。\n没有缩进的段落。\n　　四个空格缩进。");
  // 默认去除
  assert.equal(cleanPlatformText(input).text, "有缩进的段落。\n没有缩进的段落。\n四个空格缩进。");
});

test("cleanPlatformText 去除 BOM 与零宽字符", () => {
  const r = cleanPlatformText("\uFEFF你\u200B好\u200D，\u2060世界。");
  assert.equal(r.text, "你好，世界。");
  assert.equal(r.stats.zeroWidthRemoved, 4);
});

test("cleanPlatformText 引号默认不改，可选统一", () => {
  const input = '他说："走吧。"她点头。';
  assert.equal(cleanPlatformText(input).text, input);
  assert.equal(cleanPlatformText(input, { normalizeQuotes: true }).text, "他说：“走吧。”她点头。");
  assert.equal(cleanPlatformText(input, { normalizeQuotes: "chinese" }).text, "他说：“走吧。”她点头。");
  assert.equal(
    cleanPlatformText("他说：“走吧。”", { normalizeQuotes: "straight" }).text,
    '他说："走吧。"');
});

test("cleanPlatformText CRLF 与 stats", () => {
  const r = cleanPlatformText("甲。\r\n乙。\r\n");
  assert.equal(r.text, "甲。\n乙。");
  assert.equal(r.stats.originalLines, 3);
  assert.equal(r.stats.cleanedLines, 2);
  assert.equal(r.stats.cleanedLength, r.text.length);
});

/* ---------- parseWordList / checkSensitiveWords ---------- */

test("parseWordList 换行/逗号/分号/顿号分隔，去重去空去注释", () => {
  const list = parseWordList("# 我的词表\n违禁词甲, 违禁词乙，违禁词甲\n\n违禁词丙；违禁词丁、违禁词戊|Word\nword");
  assert.deepEqual(list, ["违禁词甲", "违禁词乙", "违禁词丙", "违禁词丁", "违禁词戊", "Word"]);
  assert.deepEqual(parseWordList(""), []);
  assert.deepEqual(parseWordList(null), []);
  assert.deepEqual(parseWordList(["甲,乙", "丙"]), ["甲", "乙", "丙"]);
});

test("DEFAULT_WORDS 为空（词表由用户按平台规则维护）", () => {
  assert.deepEqual([...DEFAULT_WORDS], []);
  assert.deepEqual(checkSensitiveWords("任何文本"), []);
});

test("checkSensitiveWords 命中计数、位置与上下文", () => {
  const text = "他提到了违禁词甲，后来又说违禁词甲和违禁词乙。";
  const hits = checkSensitiveWords(text, ["违禁词甲", "违禁词乙", "不存在的词"]);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].word, "违禁词甲");
  assert.equal(hits[0].count, 2);
  assert.equal(hits[0].positions[0].index, text.indexOf("违禁词甲"));
  assert.ok(hits[0].positions[0].context.includes("违禁词甲"));
  assert.equal(hits[1].word, "违禁词乙");
  assert.equal(hits[1].count, 1);
});

test("checkSensitiveWords 无匹配与空输入", () => {
  assert.deepEqual(checkSensitiveWords("干净的正文。", ["违禁词"]), []);
  assert.deepEqual(checkSensitiveWords("", ["违禁词"]), []);
  assert.deepEqual(checkSensitiveWords("正文", []), []);
  assert.deepEqual(checkSensitiveWords(null, null), []);
});

test("checkSensitiveWords 大小写不敏感，可关闭", () => {
  assert.equal(checkSensitiveWords("This is BAD and bad.", ["Bad"])[0].count, 2);
  assert.deepEqual(checkSensitiveWords("This is BAD.", ["Bad"], { caseSensitive: true }), []);
  assert.equal(checkSensitiveWords("Bad luck.", ["Bad"], { caseSensitive: true })[0].count, 1);
});

test("checkSensitiveWords 重叠/嵌套匹配取最长，不重复计数", () => {
  const hits = checkSensitiveWords("敏感词出现了，敏感也出现了。", ["敏感", "敏感词"]);
  const byWord = Object.fromEntries(hits.map(h => [h.word, h.count]));
  assert.equal(byWord["敏感词"], 1);
  assert.equal(byWord["敏感"], 1); // 第二处单独的「敏感」，第一处已被长词占用
});

test("checkSensitiveWords 接受字符串词表", () => {
  const hits = checkSensitiveWords("甲和乙", "甲\n乙");
  assert.deepEqual(hits.map(h => h.word).sort(), ["乙", "甲"]);
});

/* ---------- repeatedPhrases ---------- */

test("repeatedPhrases 空文本与无重复", () => {
  assert.deepEqual(repeatedPhrases(""), []);
  assert.deepEqual(repeatedPhrases(null), []);
  assert.deepEqual(repeatedPhrases("山重水复疑无路，柳暗花明又一村。"), []);
});

test("repeatedPhrases 找出高频短语并按次数排序", () => {
  const text = [
    "他冷笑一声，转身离开。",
    "她冷笑一声，没有说话。",
    "老人冷笑一声，摇了摇头。",
    "少年冷笑一声，拔出长剑。",
    "他忽然停下脚步。她忽然抬起头。风忽然大了。",
  ].join("\n");
  const result = repeatedPhrases(text);
  assert.ok(result.length >= 2);
  assert.equal(result[0].phrase, "冷笑一声");
  assert.equal(result[0].count, 4);
  const sudden = result.find(r => r.phrase === "忽然");
  assert.ok(sudden && sudden.count === 3);
  // 次数降序
  for (let i = 1; i < result.length; i++) assert.ok(result[i - 1].count >= result[i].count);
  // 同频碎片被抑制：「冷笑」只作为「冷笑一声」的一部分出现，不应单独上榜
  assert.ok(!result.some(r => r.phrase === "冷笑"));
});

test("repeatedPhrases minCount 与 limit 生效", () => {
  const text = "忽然忽然忽然忽然，冷笑冷笑冷笑。";
  assert.deepEqual(repeatedPhrases(text, { minCount: 5 }), []);
  const top1 = repeatedPhrases(text, { limit: 1 });
  assert.equal(top1.length, 1);
  assert.equal(top1[0].count, 4);
});

test("repeatedPhrases 过滤纯虚词组合", () => {
  const text = "他的是她的，他的是她的，他的是她的。";
  const result = repeatedPhrases(text);
  assert.ok(!result.some(r => r.phrase === "的是" || r.phrase === "他的"));
});

/* ---------- readabilityHints / readabilityStats ---------- */

test("readabilityHints 空文本与短文本不提示", () => {
  assert.deepEqual(readabilityHints(""), []);
  assert.deepEqual(readabilityHints(null), []);
  assert.deepEqual(readabilityHints("他推开门。雨停了。她笑了。"), []);
});

test("readabilityHints 正常文本无提示", () => {
  const para = "雨下了一夜，清晨才停。街道上积着水，倒映着灰白的天光。他撑着伞走过长桥，鞋尖溅起细小的水花。远处传来卖早点的吆喝声，热气从蒸笼里冒出来，在冷空气中凝成一团白雾。";
  const text = Array(4).fill(para).join("\n\n");
  assert.deepEqual(readabilityHints(text), []);
});

test("readabilityHints 长句过多给出带数据的提示", () => {
  const longSentence = "他站在桥头望着远处连绵的山影和缓缓流淌的河水心里想起许多年前那个同样下着雨的黄昏以及那个人离开时说过的每一句话每一个字都像钉子一样钉在他的记忆深处无法拔除。";
  const text = Array(6).fill(longSentence).join("");
  const hints = readabilityHints(text);
  assert.ok(hints.some(h => h.includes("长句偏多") && h.includes("60")));
});

test("readabilityHints 段落过长给出提示", () => {
  const sentence = "他沿着长街慢慢走着，看两边的店铺一间间亮起灯来。";
  const text = sentence.repeat(30); // 单段约 750 字
  const hints = readabilityHints(text);
  assert.ok(hints.some(h => h.includes("最长段落")));
});

test("readabilityHints 感叹号与省略号密度过高给出提示", () => {
  const text = Array(20).fill("太好了！真的吗？！他愣住了……然后笑了……").join("");
  const hints = readabilityHints(text);
  assert.ok(hints.some(h => h.includes("感叹号")));
  assert.ok(hints.some(h => h.includes("省略号")));
});

test("readabilityStats 指标自洽", () => {
  const st = readabilityStats("他推开门。\n\n雨停了！她笑了……");
  assert.equal(st.paragraphCount, 2);
  assert.equal(st.exclamations, 1);
  assert.equal(st.ellipses, 1);
  assert.ok(st.chars > 0);
  assert.ok(st.sentenceCount >= 2);
  const empty = readabilityStats("");
  assert.equal(empty.chars, 0);
  assert.equal(empty.sentenceCount, 0);
  assert.equal(empty.exclamationsPer1000, 0);
});
