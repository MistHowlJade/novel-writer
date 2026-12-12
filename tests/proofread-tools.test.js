"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../proofread-tools.js");
const { proofreadChapter, proofreadNovel, summarizeIssues } = tools;

const ch = (content, title) => ({ title: title || "第一章", content });
const types = (issues) => issues.map((i) => i.type);
const ofType = (issues, type) => issues.filter((i) => i.type === type);

/* ---------- 基础 / 空输入 / 问题形状 ---------- */

test("空章节与非法输入返回空数组", () => {
  assert.deepEqual(proofreadChapter(ch("")), []);
  assert.deepEqual(proofreadChapter(null), []);
  assert.deepEqual(proofreadChapter({}), []);
  assert.deepEqual(proofreadNovel(null), []);
  assert.deepEqual(proofreadNovel({}), []);
  assert.deepEqual(proofreadNovel({ chapters: [] }), []);
});

test("问题对象包含约定字段，index 可定位原文", () => {
  const content = "他的的书放在桌上。";
  const issues = proofreadChapter(ch(content, "雨夜"), { chapterIndex: 2 });
  assert.equal(issues.length, 1);
  const issue = issues[0];
  assert.equal(issue.type, "repeated-character");
  assert.equal(issue.severity, "medium");
  assert.equal(issue.chapterIndex, 2);
  assert.equal(issue.chapterTitle, "雨夜");
  assert.equal(content.slice(issue.index, issue.index + issue.length), "的的");
  assert.ok(issue.excerpt.includes("的的"));
  assert.ok(issue.message.length > 0);
  assert.ok(issue.suggestion.length > 0);
});

test("proofreadChapter 接受纯字符串", () => {
  const issues = proofreadChapter("他他来了。");
  assert.equal(ofType(issues, "repeated-character").length, 1);
  assert.equal(issues[0].chapterTitle, "");
});

/* ---------- 1. 重复字 / 词 ---------- */

test("检出连续重复汉字：的的 / 他他", () => {
  const issues = proofreadChapter(ch("他的的书，他他拿走了，她她也看见了。"));
  const reps = ofType(issues, "repeated-character");
  assert.equal(reps.length, 3);
  assert.ok(reps.every((i) => i.severity === "medium"));
});

test("三连重复汉字检出，拟声/语气连写不误报", () => {
  const issues = proofreadChapter(ch("妈妈妈来了，他看看看窗外。"));
  assert.equal(ofType(issues, "repeated-character").length, 2);
  assert.deepEqual(proofreadChapter(ch("哈哈哈，她笑得直不起腰。啊啊啊！他喊道。咚咚咚，敲门声响起。")), []);
});

test("未知叠字只报 low", () => {
  const issues = proofreadChapter(ch("剑剑相击，火花四溅。"));
  const reps = ofType(issues, "repeated-character");
  assert.equal(reps.length, 1);
  assert.equal(reps[0].severity, "low");
});

test("合法叠词白名单零误报", () => {
  const content = "妈妈、爸爸、看看、想想、渐渐、慢慢、匆匆、刚刚、明明、偏偏、恰恰、往往、常常、" +
    "时时、处处、个个、人人、天天、年年、日日、夜夜、星星、月月、轻轻、静静、默默、悄悄。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

test("AABB 式与特殊叠词零误报", () => {
  const content = "山山水水之间，风风雨雨过后，家家户户亮起了灯。她与他卿卿我我，村里是是非非不断。" +
    "谢谢谢谢，他连声道谢。星星一闪一闪，他一步一步走回家，一阵阵凉风吹过，他一一道来。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

test("检出重复词组：我们我们（medium）/ 房间房间（low）", () => {
  const issues = proofreadChapter(ch("我们我们一起走进房间房间。"));
  const reps = ofType(issues, "repeated-word");
  assert.equal(reps.length, 2);
  const byIndex = [...reps].sort((a, b) => a.index - b.index);
  assert.equal(byIndex[0].severity, "medium"); // 我们我们
  assert.equal(byIndex[1].severity, "low");    // 房间房间（可能为强调）
});

test("合法 ABAB 重叠/应答零误报", () => {
  const content = "这件事非常非常简单，真的真的。知道知道，他连连点头。走了走了，车要开了。" +
    "对的对的，就是这样。老师老师，孩子们喊着。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

/* ---------- 2. 标点 ---------- */

test("检出标点连用：。。/，，/，。", () => {
  const issues = proofreadChapter(ch("他来了。。她走了，，真的吗，。"));
  assert.equal(ofType(issues, "punctuation-duplicate").length, 3);
});

test("过量感叹号报 low，？！与！！合法不误报", () => {
  const issues = proofreadChapter(ch("真的吗！！！太好了？？？"));
  const excess = ofType(issues, "punctuation-excessive");
  assert.equal(excess.length, 2);
  assert.ok(excess.every((i) => i.severity === "low"));
  assert.deepEqual(proofreadChapter(ch("真的吗？！太好了！！走吧！？")), []);
});

test("检出中英文标点混用，小数/时间/纯英文不误报", () => {
  const issues = proofreadChapter(ch("他说,你好.她问:去吗?他答;好!"));
  assert.equal(ofType(issues, "punctuation-mixed").length, 6);
  const clean = "他付了3.14元，约好12:30见面，一共走了1,000步。Hello, world. She said don't worry.";
  assert.deepEqual(proofreadChapter(ch(clean)), []);
});

test("检出标点前空格，段首缩进不误报", () => {
  const issues = proofreadChapter(ch("他来了 。她走了 ，真的。"));
  assert.equal(ofType(issues, "punctuation-space").length, 2);
  assert.deepEqual(proofreadChapter(ch("　　他来了。她走了。")), []);
});

test("省略号不规范：... / 。。。。。。 / ．．．，…… 合法", () => {
  for (const bad of ["他沉默了...", "他沉默了。。。。。。", "他沉默了．．．", "他沉默了………"]) {
    const issues = proofreadChapter(ch(bad + "然后开口。"));
    assert.equal(ofType(issues, "ellipsis").length, 1, bad);
    // 不应同时按标点连用重复报告
    assert.equal(ofType(issues, "punctuation-duplicate").length, 0, bad);
  }
  assert.deepEqual(proofreadChapter(ch("他沉默了……然后开口。")), []);
});

test("破折号误用 --，—— 与整行分隔线不误报", () => {
  const issues = proofreadChapter(ch("他停下--回头看她。"));
  assert.equal(ofType(issues, "dash").length, 1);
  assert.deepEqual(proofreadChapter(ch("他停下——回头看她。\n------\n她继续说。")), []);
});

/* ---------- 3. 引号配对 ---------- */

test("检出未闭合的中文引号与书名号，并定位开引号", () => {
  const content = "他说：“走吧。她翻开《山海经，低声说‘好。";
  const issues = ofType(proofreadChapter(ch(content)), "unclosed-quote");
  assert.equal(issues.length, 3);
  assert.ok(issues.every((i) => i.severity === "high"));
  assert.deepEqual(issues.map((i) => content[i.index]).sort(), ["《", "‘", "“"].sort());
});

test("引号正确配对（含嵌套）零误报", () => {
  const content = "他说：“她问我‘去吗？’我点头了。”她翻开《山海经》，读起「夸父逐日」来。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

test("多余闭合引号报 unmatched-quote", () => {
  const issues = proofreadChapter(ch("他说：走吧。”"));
  assert.equal(ofType(issues, "unmatched-quote").length, 1);
});

test("外层闭合时内层未闭合单独报告", () => {
  const issues = proofreadChapter(ch("他说：“她问‘去吗？”"));
  const unclosed = ofType(issues, "unclosed-quote");
  assert.equal(unclosed.length, 1);
  assert.equal("他说：“她问‘去吗？”"[unclosed[0].index], "‘");
});

test("多段引文段首续引不误报", () => {
  const content = "“雨停了，我们出发吧。\n“路上小心些。”她说。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

/* ---------- 4. 重复段落 ---------- */

const DUP_PARA = "雨下了一整夜，屋檐的水滴落在青石板上，发出清脆而单调的声响。";

test("检出完全相同的重复段落，标注两处位置", () => {
  const content = DUP_PARA + "\n他推开门走了出去，呼吸着潮湿的空气。\n" + DUP_PARA;
  const issues = ofType(proofreadChapter(ch(content)), "duplicate-paragraph");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].index, content.lastIndexOf(DUP_PARA));
  assert.equal(issues[0].relatedIndex, 0);
  assert.equal(issues[0].relatedChapterIndex, 0);
});

test("归一化后相同（标点/空白不同）的段落也检出", () => {
  const variant = "雨下了一整夜 屋檐的水滴落在青石板上 发出清脆而单调的声响";
  const content = DUP_PARA + "\n他推开门走了出去。\n" + variant;
  assert.equal(ofType(proofreadChapter(ch(content)), "duplicate-paragraph").length, 1);
});

test("短段落复现不误报", () => {
  const content = "他点了点头。\n她笑了笑。\n他点了点头。";
  assert.deepEqual(proofreadChapter(ch(content)), []);
});

test("跨章重复段落由 proofreadNovel 检出", () => {
  const novel = { chapters: [
    { title: "第一章", content: DUP_PARA },
    { title: "第二章", content: "他推开门走了出去。\n" + DUP_PARA },
  ] };
  const issues = ofType(proofreadNovel(novel), "duplicate-paragraph");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].chapterIndex, 1);
  assert.equal(issues[0].relatedChapterIndex, 0);
});

/* ---------- 5. 残留标记 ---------- */

test("检出各类残留标记", () => {
  const content = "TODO 这里待补充，【待定】，主角叫XXX，lorem ipsum，{{name}} 出场。";
  const issues = ofType(proofreadChapter(ch(content)), "placeholder");
  assert.equal(issues.length, 6);
  assert.ok(issues.some((i) => i.severity === "high"));
});

/* ---------- 6. 超长段落 / 超长句 ---------- */

test("超长段落（>800 字）报 low，阈值可调", () => {
  const para = "他沿着河岸慢慢走着，看着远处灯火一点点亮起来。".repeat(40); // 960 字
  const issues = ofType(proofreadChapter(ch(para)), "long-paragraph");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "low");
  assert.equal(issues[0].index, 0);
  // 提高阈值后不报
  assert.equal(ofType(proofreadChapter(ch(para), { longParagraphChars: 2000 }), "long-paragraph").length, 0);
  // 800 字以内不报
  assert.equal(ofType(proofreadChapter(ch(para.slice(0, 700))), "long-paragraph").length, 0);
});

test("超长句（>120 字无标点停顿）报 low，有停顿不误报", () => {
  const runOn = "他" + "沿着河岸一直走".repeat(20) + "。"; // 141 字无停顿
  const issues = ofType(proofreadChapter(ch(runOn)), "long-sentence");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "low");
  const paused = "他沿着河岸慢慢走着，".repeat(20) + "终于到了家。"; // 总长 >120 但有逗号停顿
  assert.equal(ofType(proofreadChapter(ch(paused)), "long-sentence").length, 0);
});

/* ---------- 7. 数字混用 ---------- */

test("中文数字与阿拉伯数字混用报 low，可关闭", () => {
  const content = "三天后，他花了100元买下那本书。";
  const issues = ofType(proofreadChapter(ch(content)), "number-mixing");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "low");
  assert.equal(content.slice(issues[0].index, issues[0].index + issues[0].length), "100");
  assert.equal(ofType(proofreadChapter(ch(content), { checkNumberMixing: false }), "number-mixing").length, 0);
  assert.equal(ofType(proofreadChapter(ch(content), { numberMixing: false }), "number-mixing").length, 0);
});

test("只用一种数字、或仅有「一下/万一」不误报", () => {
  assert.deepEqual(proofreadChapter(ch("三天后，他花了五十元买下那本书。")), []);
  assert.deepEqual(proofreadChapter(ch("他花了100元买下那本书。")), []);
  assert.deepEqual(proofreadChapter(ch("万一他花了100元，一下就没了。")), []);
});

/* ---------- 干净章节零误报 ---------- */

test("构造的干净章节零误报", () => {
  const content = [
    "清晨的雾气渐渐散开，妈妈站在院门口，笑着看看远处的山峦。",
    "她轻声说：“路上慢慢走，匆匆赶路容易摔跤——听见了吗？”",
    "他点点头，背起行囊，翻开那本《山海经》，又合上了。",
    "星星还挂在天边，一闪一闪的，风一阵阵吹过，带来淡淡的花香。",
    "“真的吗？！”妹妹睁大眼睛，“哥哥明天就回来……”",
    "他笑了笑，心里明明舍不得，嘴上却偏偏说没事。",
    "山山水水之间，村庄静静卧着，家家户户都亮起了灯。",
    "三天之后，他沿着河岸走回家中，远远看见妈妈站在桥头。",
    "她问他饿不饿，他说想吃她煮的面，热热的，香香的。",
    "哈哈哈，妹妹笑得直不起腰，连声说好。",
  ].join("\n");
  assert.deepEqual(proofreadChapter(ch(content)), []);
  assert.deepEqual(proofreadNovel({ chapters: [ch(content)] }), []);
});

/* ---------- proofreadNovel：trashed 跳过 / 下标 / 排序 ---------- */

test("proofreadNovel 跳过 trashed 章节且保留原始下标", () => {
  const novel = { chapters: [
    { title: "第一章", content: "他的的书。" },
    { title: "已删章", content: "TODO 的的他他", trashed: true },
    { title: "第三章", content: "他他来了。" },
  ] };
  const issues = proofreadNovel(novel);
  assert.deepEqual(issues.map((i) => i.chapterIndex), [0, 2]);
  assert.deepEqual(issues.map((i) => i.chapterTitle), ["第一章", "第三章"]);
  // includeTrashed 时回收站章节也校对
  const all = proofreadNovel(novel, { includeTrashed: true });
  assert.ok(all.some((i) => i.chapterIndex === 1));
});

test("按 severity 与位置排序", () => {
  // 位置顺序：low（！！！）→ high（TODO）→ medium（的的）；结果应 high→medium→low
  const issues = proofreadChapter(ch("他来了！！！TODO 他的的书。"));
  assert.deepEqual(issues.map((i) => i.severity), ["high", "medium", "low"]);
  assert.deepEqual(types(issues), ["placeholder", "repeated-character", "punctuation-excessive"]);
  // 同 severity 内按位置
  const same = proofreadChapter(ch("他他来了，他的的书。"));
  assert.deepEqual(same.map((i) => i.index), [...same.map((i) => i.index)].sort((a, b) => a - b));
});

test("disabledTypes 可关闭某类检查", () => {
  const issues = proofreadChapter(ch("他的的书！！！"), { disabledTypes: ["punctuation-excessive"] });
  assert.deepEqual(types(issues), ["repeated-character"]);
});

/* ---------- summarizeIssues ---------- */

test("summarizeIssues 按 type 与 severity 计数", () => {
  const issues = proofreadChapter(ch("TODO 他的的书，他他来了！！！"));
  const summary = summarizeIssues(issues);
  assert.equal(summary.total, issues.length);
  assert.equal(summary.byType.placeholder, 1);
  assert.equal(summary.byType["repeated-character"], 2);
  assert.equal(summary.byType["punctuation-excessive"], 1);
  assert.deepEqual(summary.bySeverity, { high: 1, medium: 2, low: 1 });
  assert.deepEqual(summarizeIssues([]), { total: 0, byType: {}, bySeverity: { high: 0, medium: 0, low: 0 } });
  assert.deepEqual(summarizeIssues(null), { total: 0, byType: {}, bySeverity: { high: 0, medium: 0, low: 0 } });
});
