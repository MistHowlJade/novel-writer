"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../ai-tools.js");
const {
  PROMPT_TEMPLATES, getPromptTemplate, renderTemplate,
  estimateTokens, fitsContext, trimContext,
  parseAiChapter, styleFingerprint, buildStylePrompt,
} = tools;

/* ---------- PROMPT_TEMPLATES / renderTemplate ---------- */

test("PROMPT_TEMPLATES 至少 12 个，含规定的 12 类，id 唯一", () => {
    assert.ok(PROMPT_TEMPLATES.length >= 12);
    const required = ["开篇钩子", "章末悬念", "打斗场面", "情感拉扯", "对话潜台词",
      "环境氛围", "人物小传", "世界观补全", "反转设计", "爽点节奏", "虐点铺垫", "取名大全"];
    const names = PROMPT_TEMPLATES.map(t => t.name);
    for (const name of required) assert.ok(names.includes(name), "缺少模板：" + name);
    const ids = PROMPT_TEMPLATES.map(t => t.id);
    assert.equal(new Set(ids).size, ids.length);
  });

test("每个模板字段齐全，variables 与模板占位符一一对应", () => {
    for (const t of PROMPT_TEMPLATES) {
      assert.ok(t.id && t.name && t.category && t.template, t.id);
      assert.ok(Array.isArray(t.variables) && t.variables.length > 0, t.id);
      const placeholders = [...t.template.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(m => m[1].trim());
      assert.deepEqual([...new Set(placeholders)].sort(), [...t.variables].sort(), t.id);
    }
    assert.ok(Object.isFrozen(PROMPT_TEMPLATES));
  });

test("renderTemplate 按 id 填充全部变量", () => {
    const t = getPromptTemplate("opening-hook");
    const vars = Object.fromEntries(t.variables.map(v => [v, v + "的值"]));
    const r = renderTemplate("opening-hook", vars);
    assert.deepEqual(r.missing, []);
    assert.ok(!r.text.includes("{{"));
    for (const v of t.variables) assert.ok(r.text.includes(v + "的值"));
  });

test("renderTemplate 未填变量保留占位并报告 missing（去重、按出现顺序）", () => {
    const r = renderTemplate("请写{{题材}}小说，主角是{{主角}}，题材再强调一次{{题材}}，字数{{字数}}。",
      { 主角: "沈照"});
    assert.equal(r.text, "请写{{题材}}小说，主角是沈照，题材再强调一次{{题材}}，字数{{字数}}。");
    assert.deepEqual(r.missing, ["题材", "字数"]);
  });

test("renderTemplate 支持模板对象、占位符内空格、0/false/空字符串视为已填", () => {
    const r = renderTemplate({ template: "字数{{ 字数}}，开关{{开关}}，备注{{备注}}，空缺{{空缺}}"},
      { 字数: 0, 开关: false, 备注: "", 空缺: null});
    assert.equal(r.text, "字数0，开关false，备注，空缺{{空缺}}");
    assert.deepEqual(r.missing, ["空缺"]);
  });

test("renderTemplate 无变量模板与未知 id（当原文处理）", () => {
    assert.deepEqual(renderTemplate("直接写一段。", {}), { text: "直接写一段。", missing: []});
    assert.deepEqual(renderTemplate("no-such-id", {}), { text: "no-such-id", missing: []});
    assert.equal(getPromptTemplate("no-such-id"), null);
    assert.deepEqual(renderTemplate(null, null), { text: "", missing: []});
  });

/* ---------- estimateTokens / fitsContext ---------- */

test("estimateTokens 空文本与 null", () => {
    for (const input of ["", null, undefined]) {
      const r = estimateTokens(input);
      assert.equal(r.tokens, 0);
      assert.equal(r.chars, 0);
    }
  });

test("estimateTokens 中文按约 0.85 token/字估算", () => {
    assert.equal(estimateTokens("字".repeat(100)).tokens, 85);
    assert.equal(estimateTokens("字".repeat(100)).breakdown.cjk.count, 100);
    const r = estimateTokens("你好 world 123。");
    assert.equal(r.breakdown.cjk.count, 2);
    assert.equal(r.breakdown.english.words, 1);
    assert.equal(r.breakdown.english.letters, 5);
    assert.equal(r.breakdown.numbers.count, 3);
    assert.equal(r.breakdown.punctuation.count, 1);
    assert.ok(r.note.includes("0.85"));
  });

test("estimateTokens 单调性：追加任何字符 token 不变小，变长则变大", () => {
    const pieces = ["他", "推开门", "，", "看见", " Hello", " world", " 123", "。", "\n", "她笑了！", "😀"];
    let text = "";
    let prev = 0;
    for (const piece of pieces) {
      text += piece;
      const now = estimateTokens(text).tokens;
      assert.ok(now >= prev, text + "：" + now + " < " + prev);
      prev = now;
    }
    assert.ok(estimateTokens("字".repeat(200)).tokens > estimateTokens("字".repeat(100)).tokens);
    assert.ok(estimateTokens("hello world this is a longer sentence").tokens >
      estimateTokens("hello").tokens);
  });

test("estimateTokens chars 按码点计（emoji 算 1）", () => {
    assert.equal(estimateTokens("a😀b").chars, 3);
  });

test("fitsContext 考虑预留输出，非法上限返回 false", () => {
    const text = "字".repeat(100); // 约 85 token
    assert.equal(fitsContext(text, 100), true);
    assert.equal(fitsContext(text, 100, 10), true);
    assert.equal(fitsContext(text, 100, 20), false);
    assert.equal(fitsContext(text, 100, { reserveForOutput: 20}), false);
    assert.equal(fitsContext(text, 50), false);
    assert.equal(fitsContext(text, 0), false);
    assert.equal(fitsContext(text, NaN), false);
    assert.equal(fitsContext("", 10, 10), true);
  });

/* ---------- trimContext ---------- */

test("trimContext 未超限时原样返回拷贝", () => {
    const messages = [
      { role: "system", content: "你是写作助手。"},
      { role: "user", content: "写一段雨景。"},
    ];
    const r = trimContext(messages, 1000);
    assert.equal(r.droppedCount, 0);
    assert.equal(r.truncatedCount, 0);
    assert.deepEqual(r.messages, messages);
    assert.notEqual(r.messages[0], messages[0]); // 拷贝而非同一引用
    assert.ok(r.estimatedTokens > 0 && r.estimatedTokens <= 1000);
  });

test("trimContext 超限丢最旧非 system，保留 system 与最近消息", () => {
    const messages = [
      { role: "system", content: "你是写作助手。"},
      { role: "user", content: "旧".repeat(500)},
      { role: "assistant", content: "答".repeat(500)},
      { role: "user", content: "最新问题"},
    ];
    const r = trimContext(messages, 100);
    assert.deepEqual(r.messages.map(m => m.role), ["system", "user"]);
    assert.equal(r.messages[1].content, "最新问题");
    assert.equal(r.droppedCount, 2);
    assert.ok(r.estimatedTokens <= 100);
  });

test("trimContext 保留连续后缀：不跳过装不下的大消息去捞更旧的小消息", () => {
    const messages = [
      { role: "system", content: "系统"},
      { role: "user", content: "旧问题"},
      { role: "assistant", content: "长".repeat(1000)},
      { role: "user", content: "新问题"},
    ];
    const r = trimContext(messages, 60);
    assert.deepEqual(r.messages.map(m => m.content), ["系统", "新问题"]);
    assert.equal(r.droppedCount, 2);
  });

test("trimContext 单条超长截断并标注，保留头尾且不超预算", () => {
    const content = "开头标记" + "中".repeat(2000) + "结尾标记";
    const r = trimContext([{ role: "user", content}], 100);
    assert.equal(r.messages.length, 1);
    assert.equal(r.droppedCount, 0);
    assert.equal(r.truncatedCount, 1);
    assert.ok(r.messages[0].content.includes("已截断"));
    assert.ok(r.messages[0].content.startsWith("开头标记"));
    assert.ok(r.messages[0].content.endsWith("结尾标记"));
    assert.ok(r.messages[0].content.length < content.length);
    assert.ok(r.estimatedTokens <= 100);
  });

test("trimContext system 本身超限时截断 system、丢弃其余", () => {
    const messages = [
      { role: "system", content: "设".repeat(2000)},
      { role: "user", content: "你好"},
    ];
    const r = trimContext(messages, 100);
    assert.equal(r.messages.length, 1);
    assert.equal(r.messages[0].role, "system");
    assert.ok(r.messages[0].content.includes("已截断"));
    assert.equal(r.droppedCount, 1);
    assert.ok(r.estimatedTokens <= 100);
  });

test("trimContext 多条 system 全保留", () => {
    const messages = [
      { role: "system", content: "规则一"},
      { role: "user", content: "旧".repeat(500)},
      { role: "system", content: "规则二"},
      { role: "user", content: "新问题"},
    ];
    const r = trimContext(messages, 80);
    assert.deepEqual(r.messages.map(m => m.content), ["规则一", "规则二", "新问题"]);
    assert.equal(r.droppedCount, 1);
  });

test("trimContext 不修改入参（含冻结入参）", () => {
    const messages = Object.freeze([
        Object.freeze({ role: "system", content: "系统"}),
        Object.freeze({ role: "user", content: "长".repeat(2000)}),
      ]);
    const snapshot = JSON.stringify(messages);
    const r = trimContext(messages, 50);
    assert.equal(JSON.stringify(messages), snapshot);
    assert.ok(r.messages[1].content.includes("已截断"));
  });

test("trimContext 支持数组型 content（多模态文本部分）", () => {
    const messages = [
      { role: "system", content: "系统"},
      { role: "user", content: [{ type: "text", text: "旧".repeat(500)}]},
      { role: "user", content: [{ type: "text", text: "新问题"}]},
    ];
    const r = trimContext(messages, 60);
    assert.equal(r.messages.length, 2);
    assert.deepEqual(r.messages[1].content, [{ type: "text", text: "新问题"}]);
    assert.equal(r.droppedCount, 1);
  });

test("trimContext 边界：空、Infinity、零/NaN 预算", () => {
    assert.deepEqual(trimContext([], 100).messages, []);
    assert.deepEqual(trimContext(null, 100).messages, []);
    const messages = [{ role: "user", content: "长".repeat(5000)}];
    const inf = trimContext(messages, Infinity);
    assert.equal(inf.messages.length, 1);
    assert.equal(inf.droppedCount, 0);
    assert.equal(inf.messages[0].content.length, 5000);
    assert.deepEqual(trimContext(messages, 0).messages, []);
    assert.equal(trimContext(messages, 0).droppedCount, 1);
    assert.deepEqual(trimContext(messages, NaN).messages, []);
  });

/* ---------- parseAiChapter ---------- */

test("parseAiChapter 去前言废话、识别 markdown 章名、去结尾说明块", () => {
    const input = [
      "好的，我来为你续写这一章。",
      "以下是续写的章节：",
      "",
      "# 第十二章 雨夜来客",
      "",
      "正文：",
      "雨下了一夜。",
      "",
      "他推开门，看见桌上的铜钱。",
      "",
      "---",
      "创作说明：本章埋下了铜钱的伏笔。",
      "希望对你有帮助！",
    ].join("\n");
    const r = parseAiChapter(input);
    assert.equal(r.title, "第十二章 雨夜来客");
    assert.equal(r.content, "雨下了一夜。\n\n他推开门，看见桌上的铜钱。");
  });

test("parseAiChapter 识别纯文本第X章、加粗章名、方括号章名", () => {
    assert.equal(parseAiChapter("第一章 雨夜\n\n雨下了一夜，他推开门。").title, "第一章 雨夜");
    assert.equal(parseAiChapter("**第二章 铜钱**\n\n铜钱在桌上发着冷光，他伸手去拿。").title, "第二章 铜钱");
    const bracket = parseAiChapter("\u3010第3章 风起\u3011\n风起了，他站在城头望着远方。");
    assert.equal(bracket.title, "第3章 风起");
    assert.ok(bracket.content.startsWith("风起了"));
    assert.equal(parseAiChapter("标题：雨夜来客\n\n雨下了一夜，他推开驿馆的门。").title, "雨夜来客");
  });

test("parseAiChapter 识别普通短标题行（后跟空行与较长正文）", () => {
    const r = parseAiChapter("雨夜来客\n\n雨下了一夜，长安城的更鼓声被泡得发闷，他推开驿馆的门。\n\n掌柜抬起头。");
    assert.equal(r.title, "雨夜来客");
    assert.ok(r.content.startsWith("雨下了一夜"));
    assert.ok(r.content.endsWith("掌柜抬起头。"));
  });

test("parseAiChapter 无章名时只去废话，title 为空", () => {
    const r = parseAiChapter("以下是续写的内容：\n雨下了一夜，他推开门。\n\n希望对你有帮助！");
    assert.equal(r.title, "");
    assert.equal(r.content, "雨下了一夜，他推开门。");
  });

test("parseAiChapter 不误删正文：以「好的，他…」开头、句中提第X章", () => {
    const a = parseAiChapter("好的，他点了点头，推开门走了出去。\n\n雨还在下。");
    assert.equal(a.title, "");
    assert.ok(a.content.startsWith("好的，他点了点头"));
    const b = parseAiChapter("第十二章里埋下的伏笔，在这一刻终于收束了。\n\n他笑了。");
    assert.equal(b.title, "");
    assert.ok(b.content.startsWith("第十二章里"));
  });

test("parseAiChapter 去结尾客套与（本章完），保留段落结构", () => {
    const input = "第三章 归途\n\n\n他走在归途上。\n\n\n\n风停了。\n\n（本章完）\n如果需要继续续写，告诉我即可。";
    const r = parseAiChapter(input);
    assert.equal(r.title, "第三章 归途");
    assert.equal(r.content, "他走在归途上。\n\n风停了。");
  });

test("parseAiChapter 元标题不算章名，继续往后找真章名", () => {
    const input = "# 创作说明\n本章要埋伏笔。\n\n# 第一章 雨夜\n\n雨下了一夜，他推开门走了出去。";
    const r = parseAiChapter(input);
    assert.equal(r.title, "第一章 雨夜");
    assert.equal(r.content, "雨下了一夜，他推开门走了出去。");
  });

test("parseAiChapter 空输入、只有章名、CRLF", () => {
    assert.deepEqual(parseAiChapter(""), { title: "", content: ""});
    assert.deepEqual(parseAiChapter(null), { title: "", content: ""});
    assert.deepEqual(parseAiChapter("第一章 雨夜"), { title: "第一章 雨夜", content: ""});
    const r = parseAiChapter("第一章 雨夜\r\n\r\n雨下了一夜。\r\n他推开门。");
    assert.equal(r.title, "第一章 雨夜");
    assert.equal(r.content, "雨下了一夜。\n他推开门。");
  });

/* ---------- styleFingerprint / buildStylePrompt ---------- */

test("styleFingerprint 空文本全零", () => {
    const fp = styleFingerprint("");
    assert.equal(fp.chars, 0);
    assert.equal(fp.sentenceCount, 0);
    assert.equal(fp.avgSentenceLength, 0);
    assert.equal(fp.dialogueRatio, 0);
    assert.equal(fp.firstPersonRatio, 0);
    assert.deepEqual(styleFingerprint(null).deDiDe, { "的": 0, "地": 0, "得": 0, total: 0});
  });

test("styleFingerprint 已知样本的指标", () => {
    const fp = styleFingerprint("我推开门。雨停了！她说：“你来了吗？”我点点头，慢慢地走过去。");
    assert.equal(fp.chars, 31);
    assert.equal(fp.sentenceCount, 4);
    assert.equal(fp.avgSentenceLength, 5.8);
    assert.equal(fp.shortSentenceRatio, 1);
    assert.equal(fp.dialogueCount, 1);
    assert.equal(fp.dialogueRatio, 0.161); // 引号内 5 字 / 31 字
    assert.equal(fp.deDiDe["地"], 1);
    assert.equal(fp.deDiDe.total, 1);
    assert.equal(fp.modifierDensityPer1000, 32.3);
    assert.equal(fp.exclamations, 1);
    assert.equal(fp.questions, 1);
    assert.equal(fp.firstPersonCount, 2);
    assert.equal(fp.firstPersonRatio, 0.5); // 4 句中 2 句含「我」
  });

test("styleFingerprint 长句与短句、对话多与少能区分", () => {
    const longText = "他站在桥头望着远处连绵的山影和缓缓流淌的河水，心里想起许多年前那个同样下着雨的黄昏，以及那个人离开时说过的每一句话。";
    const shortText = "他停下。雨停了。她笑了。门开了。风进来了。";
    assert.ok(styleFingerprint(longText).avgSentenceLength >
      styleFingerprint(shortText).avgSentenceLength);
    assert.equal(styleFingerprint(shortText).shortSentenceRatio, 1);
    const dialogueHeavy = "“走吧。”他说。“去哪？”她问。“回家。”他答。";
    const narrative = "他走在长街上，看两边的店铺一间间亮起灯来，心里想着明天的事。";
    assert.ok(styleFingerprint(dialogueHeavy).dialogueRatio >
      styleFingerprint(narrative).dialogueRatio);
    assert.equal(styleFingerprint(narrative).dialogueRatio, 0);
  });

test("buildStylePrompt 生成含指标的中文文风段，空文本返回空串", () => {
    assert.equal(buildStylePrompt(""), "");
    assert.equal(buildStylePrompt(null), "");
    const prompt = buildStylePrompt("我推开门。雨停了！她说：“你来了吗？”我点点头，慢慢地走过去。");
    assert.ok(prompt.includes("文风"));
    assert.ok(prompt.includes("平均句长约 5.8 字"));
    assert.ok(prompt.includes("对话占比约 16%"));
    assert.ok(prompt.includes("第一人称"));
    assert.ok(prompt.includes("样本较短")); // 样本 < 200 字时提醒
  });

test("buildStylePrompt 长样本无短样本提醒，且可直接吃指纹对象", () => {
    const para = "雨下了一夜，清晨才停。街道上积着水，倒映着灰白的天光。他撑着伞走过长桥，鞋尖溅起细小的水花。远处传来卖早点的吆喝声，热气从蒸笼里冒出来。";
    const text = Array(4).fill(para).join("\n\n");
    const prompt = buildStylePrompt(text);
    assert.ok(prompt.includes("文风"));
    assert.ok(!prompt.includes("样本较短"));
    assert.equal(buildStylePrompt(styleFingerprint(text)), prompt);
  });
