"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  diffParagraphs, diffLines, diffWords,
  similarity, similarityDetail, mergeTexts,
  splitParagraphs, splitLines, tokenizeWords, DEFAULTS,
} = require("../diff-tools.js");

const types = (r) => r.parts.map((p) => p.type);
const texts = (r) => r.parts.map((p) => p.text);

/* ---------- 切分口径 ---------- */

test("splitParagraphs：按换行切、trim、去空段", () => {
  assert.deepEqual(splitParagraphs("甲\n\n乙\n丙\n\n"), ["甲", "乙", "丙"]);
  assert.deepEqual(splitParagraphs("  甲  \n\n\t乙"), ["甲", "乙"]);
  assert.deepEqual(splitParagraphs(""), []);
  assert.deepEqual(splitParagraphs(null), []);
  assert.deepEqual(splitParagraphs("  \n\n "), []);
});

test("splitLines：保留空行与空白，统一 CRLF，结尾换行不产生空行", () => {
  assert.deepEqual(splitLines("a\n\nb"), ["a", "", "b"]);
  assert.deepEqual(splitLines("a\r\nb\rc"), ["a", "b", "c"]);
  assert.deepEqual(splitLines("a\n"), ["a"]);
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("  a  "), ["  a  "]);
});

test("tokenizeWords：中文按字、英文按词、空白成 token，可逐字还原", () => {
  const s = "他说 hello world，今天 don't 停。";
  const tokens = tokenizeWords(s);
  assert.equal(tokens.join(""), s);
  assert.ok(tokens.includes("hello"));
  assert.ok(tokens.includes("don't"));
  assert.ok(tokens.includes("他"));
  assert.ok(tokens.includes("。"));
  assert.deepEqual(tokenizeWords(""), []);
  assert.deepEqual(tokenizeWords(null), []);
});

/* ---------- diffParagraphs ---------- */

test("diffParagraphs：完全相同", () => {
  const r = diffParagraphs("甲\n\n乙\n\n丙", "甲\n\n乙\n\n丙");
  assert.deepEqual(types(r), ["same", "same", "same"]);
  assert.deepEqual(r.stats, { added: 0, removed: 0, same: 3, addedChars: 0, removedChars: 0 });
  assert.equal(r.approximate, false);
});

test("diffParagraphs：仅空行/首尾空白不同视为无变化（规范化口径）", () => {
  const r = diffParagraphs("甲\n乙", "  甲  \n\n\n乙\n\n");
  assert.deepEqual(r.stats, { added: 0, removed: 0, same: 2, addedChars: 0, removedChars: 0 });
});

test("diffParagraphs：新增段落（中间插入）", () => {
  const r = diffParagraphs("甲\n\n丙", "甲\n\n乙\n\n丙");
  assert.deepEqual(types(r), ["same", "added", "same"]);
  assert.deepEqual(texts(r), ["甲", "乙", "丙"]);
  assert.equal(r.stats.added, 1);
  assert.equal(r.stats.addedChars, 1);
});

test("diffParagraphs：删除段落", () => {
  const r = diffParagraphs("甲\n\n乙\n\n丙", "甲\n\n丙");
  assert.deepEqual(types(r), ["same", "removed", "same"]);
  assert.equal(r.stats.removed, 1);
  assert.equal(r.stats.removedChars, 1);
});

test("diffParagraphs：修改一段呈现先删后增，字数按码点计", () => {
  const r = diffParagraphs("他推开门。\n\n屋里很暗。", "他推开门。\n\n屋里亮着灯😀。");
  assert.deepEqual(types(r), ["same", "removed", "added"]);
  assert.equal(r.stats.removedChars, Array.from("屋里很暗。").length);
  assert.equal(r.stats.addedChars, Array.from("屋里亮着灯😀。").length); // emoji 计 1
});

test("diffParagraphs：完全不同", () => {
  const r = diffParagraphs("甲\n\n乙", "丙\n\n丁\n\n戊");
  assert.deepEqual(types(r), ["removed", "removed", "added", "added", "added"]);
  assert.deepEqual(r.stats, { added: 3, removed: 2, same: 0, addedChars: 3, removedChars: 2 });
});

test("diffParagraphs：空与非空互转、双空", () => {
  assert.deepEqual(types(diffParagraphs("", "甲\n\n乙")), ["added", "added"]);
  assert.deepEqual(types(diffParagraphs("甲\n\n乙", "")), ["removed", "removed"]);
  const r = diffParagraphs("", "");
  assert.deepEqual(r.parts, []);
  assert.deepEqual(r.stats, { added: 0, removed: 0, same: 0, addedChars: 0, removedChars: 0 });
  assert.deepEqual(types(diffParagraphs(null, undefined)), []);
});

test("diffParagraphs：重复段落按出现次数对齐（删掉一份重复）", () => {
  const r = diffParagraphs("雨。\n\n雨。\n\n雨。", "雨。\n\n雨。");
  assert.equal(r.stats.same, 2);
  assert.equal(r.stats.removed, 1);
  assert.equal(r.stats.added, 0);
  const r2 = diffParagraphs("甲\n\n乙\n\n甲", "甲\n\n甲\n\n乙");
  // LCS 长度为 2（甲、乙 或 甲、甲），增删各 1
  assert.equal(r2.stats.same, 2);
  assert.equal(r2.stats.added, 1);
  assert.equal(r2.stats.removed, 1);
});

test("diffParagraphs：搬移段落 = 一删一增，其余 same", () => {
  const r = diffParagraphs("甲\n\n乙\n\n丙", "乙\n\n丙\n\n甲");
  assert.equal(r.stats.same, 2);
  assert.equal(r.stats.added, 1);
  assert.equal(r.stats.removed, 1);
});

test("diffParagraphs：重构性质——same+removed / same+added 还原规范化段落", () => {
  const before = "一\n\n二\n\n三\n\n四";
  const after = "一\n\n二改\n\n三\n\n五\n\n六";
  const r = diffParagraphs(before, after);
  assert.deepEqual(r.parts.filter((p) => p.type !== "added").map((p) => p.text), splitParagraphs(before));
  assert.deepEqual(r.parts.filter((p) => p.type !== "removed").map((p) => p.text), splitParagraphs(after));
  assert.equal(r.parts.length, r.stats.added + r.stats.removed + r.stats.same);
});

/* ---------- diffLines / diffWords ---------- */

test("diffLines：行级增删改，空行也参与对比", () => {
  const r = diffLines("a\n\nb\nc", "a\n\nB\nc\nd");
  assert.deepEqual(types(r), ["same", "same", "removed", "added", "same", "added"]);
  assert.deepEqual(texts(r), ["a", "", "b", "B", "c", "d"]);
  assert.equal(r.stats.addedChars, 2);
  assert.equal(r.stats.removedChars, 1);
});

test("diffLines：重构性质", () => {
  const before = "一\n二\n\n四";
  const after = "一\n二改\n\n四\n五";
  const r = diffLines(before, after);
  assert.equal(r.parts.filter((p) => p.type !== "added").map((p) => p.text).join("\n"), before);
  assert.equal(r.parts.filter((p) => p.type !== "removed").map((p) => p.text).join("\n"), after);
});

test("diffWords：中文按字定位改动", () => {
  const r = diffWords("他推开门走了进去", "他推开窗走了进去");
  assert.deepEqual(types(r), ["same", "same", "same", "removed", "added", "same", "same", "same", "same"]);
  assert.equal(r.parts[3].text, "门");
  assert.equal(r.parts[4].text, "窗");
});

test("diffWords：英文按词，标点与空白独立成 token", () => {
  const r = diffWords("the quick fox", "the slow fox");
  assert.deepEqual(texts(r), ["the", " ", "quick", "slow", " ", "fox"]);
  assert.deepEqual(types(r), ["same", "same", "removed", "added", "same", "same"]);
});

test("diffWords：完全相同 / 完全不同 / 重构性质", () => {
  assert.equal(diffWords("你好 world", "你好 world").stats.added, 0);
  const r = diffWords("甲乙", "丙丁戊");
  assert.deepEqual(r.stats, { added: 3, removed: 2, same: 0, addedChars: 3, removedChars: 2 });
  const before = "他说 hello，今天很好。";
  const after = "他说 hi，今天非常好！";
  const r2 = diffWords(before, after);
  assert.equal(r2.parts.filter((p) => p.type !== "added").map((p) => p.text).join(""), before);
  assert.equal(r2.parts.filter((p) => p.type !== "removed").map((p) => p.text).join(""), after);
});

/* ---------- 大文本降级 ---------- */

test("大文本降级：maxCells 超限时 approximate，计数仍精确", () => {
  const before = Array.from({ length: 50 }, (_, i) => "段" + i).join("\n\n");
  const afterParas = Array.from({ length: 50 }, (_, i) => "段" + i);
  afterParas[10] = "改过的段";
  afterParas.push("新段");
  const r = diffParagraphs(before, afterParas.join("\n\n"), { maxCells: 100 });
  assert.equal(r.approximate, true);
  assert.equal(r.stats.same, 49);
  assert.equal(r.stats.removed, 1);
  assert.equal(r.stats.added, 2);
});

test("大文本降级：重复段落按多重集抵扣", () => {
  const before = ["雨", "雨", "雨", "风", "风"].join("\n\n");
  const after = ["雨", "风", "风", "风", "雪"].join("\n\n");
  // 公共前缀「雨」被剥掉，中段 4x4=16 > 4 触发降级
  const r = diffParagraphs(before, after, { maxCells: 4 });
  assert.equal(r.approximate, true);
  assert.equal(r.stats.same, 3); // 雨x1 + 风x2
  assert.equal(r.stats.removed, 2); // 雨x2
  assert.equal(r.stats.added, 2); // 风x1 + 雪
});

test("大文本但只改尾部：剥公共前后缀后中段小，仍精确对齐", () => {
  const paras = Array.from({ length: 2000 }, (_, i) => "第" + i + "段内容");
  const after = paras.slice();
  after[1999] = "改过的尾段";
  const r = diffParagraphs(paras.join("\n\n"), after.join("\n\n"));
  assert.equal(r.approximate, false);
  assert.equal(r.stats.same, 1999);
  assert.equal(r.stats.added, 1);
  assert.equal(r.stats.removed, 1);
});

test("diffWords 超限同样降级并标注", () => {
  const r = diffWords("甲".repeat(100) + "乙", "甲".repeat(100) + "丙丁", { maxCells: 10 });
  // 公共前缀 100 个「甲」剥掉后中段 1x2=2，未超限 -> 精确
  assert.equal(r.approximate, false);
  const r2 = diffWords("甲乙丙丁戊己庚辛", "子丑寅卯辰巳午未", { maxCells: 10 });
  assert.equal(r2.approximate, true);
  assert.equal(r2.stats.removed, 8);
  assert.equal(r2.stats.added, 8);
});

test("maxCells 非法值回退默认", () => {
  assert.equal(diffParagraphs("甲", "乙", { maxCells: -1 }).approximate, false);
  assert.equal(diffParagraphs("甲", "乙", { maxCells: "x" }).approximate, false);
  assert.ok(DEFAULTS.maxParagraphCells > 0);
});

/* ---------- similarity ---------- */

test("similarity：边界——双空为 1、一空为 0、相同为 1", () => {
  assert.equal(similarity("", ""), 1);
  assert.equal(similarity("  \n\n ", ""), 1);
  assert.equal(similarity("甲", ""), 0);
  assert.equal(similarity("", "甲乙丙"), 0);
  assert.equal(similarity("他推开门。\n\n屋里很暗。", "他推开门。\n\n屋里很暗。"), 1);
  assert.equal(similarity(null, undefined), 1);
});

test("similarity：完全不同接近 0，结果恒在 [0,1] 且对称", () => {
  const s = similarity("甲乙丙丁", "子丑寅卯");
  assert.equal(s, 0);
  const a = "他推开门，屋里很暗。\n\n她站在窗边。";
  const b = "他推开门，屋里很亮。\n\n她站在窗边，望着远方。";
  const s1 = similarity(a, b), s2 = similarity(b, a);
  assert.ok(s1 > 0 && s1 < 1);
  assert.ok(Math.abs(s1 - s2) < 1e-12);
});

test("similarity：小改动高相似，大改动低相似（单调性 sanity）", () => {
  const paras = [
    "他推开门走了进去，屋里很暗，只有窗边透进一点光。",
    "她站在窗边，没有回头。",
    "桌上放着一封没有拆开的信。",
    "他站了很久，终于开口叫了她的名字。",
    "窗外的雨越下越大，敲得玻璃噼啪作响。",
    "她转过身，眼眶是红的。",
  ];
  const base = paras.join("\n\n");
  const small = paras.slice(0, 5).concat("她转过身，眼眶微微发红。").join("\n\n");
  const big = "清晨的集市热闹非凡，卖菜的吆喝声此起彼伏。\n\n他挤过人群，买了两斤橘子。";
  assert.ok(similarity(base, small) > 0.8);
  assert.ok(similarity(base, small) > similarity(base, big));
});

test("similarityDetail：分项口径——段落 Jaccard 与字符 Dice", () => {
  const d = similarityDetail("甲\n\n乙\n\n丙", "甲\n\n乙\n\n丁");
  assert.ok(Math.abs(d.paragraphJaccard - 2 / 4) < 1e-12);
  assert.ok(d.charDice > 0 && d.charDice < 1);
  assert.ok(Math.abs(d.score - (d.paragraphJaccard + d.charDice) / 2) < 1e-12);
  // 权重可调：纯段落口径
  const d2 = similarityDetail("甲\n\n乙\n\n丙", "甲\n\n乙\n\n丁", { paragraphWeight: 1 });
  assert.equal(d2.score, d2.paragraphJaccard);
  // 单字文本走单码点 Dice 退化路径
  assert.equal(similarityDetail("甲", "甲").charDice, 1);
  assert.equal(similarityDetail("甲", "乙").charDice, 0);
  assert.ok(similarity("甲", "甲乙") > 0);
});

/* ---------- mergeTexts：无冲突 ---------- */

test("mergeTexts：两边都没改 / 一边改", () => {
  const base = "甲\n\n乙\n\n丙";
  let r = mergeTexts(base, base, base);
  assert.equal(r.merged, base);
  assert.deepEqual(r.conflicts, []);
  r = mergeTexts(base, "甲\n\n乙改\n\n丙", base);
  assert.equal(r.merged, "甲\n\n乙改\n\n丙");
  assert.equal(r.stats.conflictCount, 0);
  r = mergeTexts(base, base, "甲\n\n乙\n\n丙\n\n丁");
  assert.equal(r.merged, "甲\n\n乙\n\n丙\n\n丁");
});

test("mergeTexts：改不同段落自动合并", () => {
  const r = mergeTexts(
    "甲\n\n乙\n\n丙",
    "甲改\n\n乙\n\n丙",
    "甲\n\n乙\n\n丙改"
  );
  assert.equal(r.merged, "甲改\n\n乙\n\n丙改");
  assert.deepEqual(r.conflicts, []);
  assert.equal(r.approximate, false);
});

test("mergeTexts：不同位置插入自动合并", () => {
  const r = mergeTexts(
    "甲\n\n乙",
    "新开头\n\n甲\n\n乙",
    "甲\n\n乙\n\n新结尾"
  );
  assert.equal(r.merged, "新开头\n\n甲\n\n乙\n\n新结尾");
  assert.deepEqual(r.conflicts, []);
});

test("mergeTexts：两边做相同修改 / 相同插入不冲突", () => {
  let r = mergeTexts("甲\n\n乙", "甲\n\n乙改", "甲\n\n乙改");
  assert.equal(r.merged, "甲\n\n乙改");
  assert.deepEqual(r.conflicts, []);
  r = mergeTexts("甲\n\n乙", "甲\n\n插入\n\n乙", "甲\n\n插入\n\n乙");
  assert.equal(r.merged, "甲\n\n插入\n\n乙");
  assert.deepEqual(r.conflicts, []);
});

test("mergeTexts：删 vs 未动自动删除；两边都删同一段不冲突", () => {
  let r = mergeTexts("甲\n\n乙\n\n丙", "甲\n\n丙", "甲\n\n乙\n\n丙");
  assert.equal(r.merged, "甲\n\n丙");
  assert.deepEqual(r.conflicts, []);
  r = mergeTexts("甲\n\n乙\n\n丙", "甲\n\n丙", "甲\n\n丙");
  assert.equal(r.merged, "甲\n\n丙");
  assert.deepEqual(r.conflicts, []);
});

test("mergeTexts：base 为空时一方写入取该方，双方写不同则冲突", () => {
  let r = mergeTexts("", "甲", "");
  assert.equal(r.merged, "甲");
  assert.deepEqual(r.conflicts, []);
  r = mergeTexts("", "甲", "乙");
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].base, "");
  assert.equal(r.conflicts[0].mine, "甲");
  assert.equal(r.conflicts[0].theirs, "乙");
});

/* ---------- mergeTexts：有冲突 ---------- */

test("mergeTexts：改同一段落且结果不同 -> 冲突，merged 带标记，parts 可渲染", () => {
  const r = mergeTexts(
    "甲\n\n乙\n\n丙",
    "甲\n\n乙-我的\n\n丙",
    "甲\n\n乙-对方的\n\n丙"
  );
  assert.equal(r.conflicts.length, 1);
  const c = r.conflicts[0];
  assert.equal(c.conflict, true);
  assert.equal(c.base, "乙");
  assert.equal(c.mine, "乙-我的");
  assert.equal(c.theirs, "乙-对方的");
  assert.equal(r.parts[c.index], c);
  assert.deepEqual(r.parts.filter((p) => !p.conflict).map((p) => p.text), ["甲", "丙"]);
  assert.ok(r.merged.includes("<<<<<<< 我的版本\n乙-我的\n=======\n乙-对方的\n>>>>>>> 对方版本"));
  assert.ok(r.merged.startsWith("甲\n\n"));
  assert.ok(r.merged.endsWith("\n\n丙"));
  assert.equal(r.stats.conflictCount, 1);
});

test("mergeTexts：同位置插入不同内容 -> 冲突", () => {
  const r = mergeTexts("甲\n\n乙", "甲\n\n我插的\n\n乙", "甲\n\n他插的\n\n乙");
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].base, "");
  assert.equal(r.conflicts[0].mine, "我插的");
  assert.equal(r.conflicts[0].theirs, "他插的");
});

test("mergeTexts：删 vs 改 -> 冲突，删除方为空字符串", () => {
  const r = mergeTexts("甲\n\n乙\n\n丙", "甲\n\n丙", "甲\n\n乙改\n\n丙");
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].base, "乙");
  assert.equal(r.conflicts[0].mine, "");
  assert.equal(r.conflicts[0].theirs, "乙改");
  assert.ok(r.merged.includes("<<<<<<< 我的版本\n=======\n乙改\n>>>>>>> 对方版本"));
});

test("mergeTexts：多处冲突逐个报告，无冲突部分照常合并", () => {
  // 冲突点之间有稳定段（二、四、六）间隔，才会分成两个冲突块；
  // 相邻改动无锚点间隔时按 diff3 惯例合成一个块。
  const r = mergeTexts(
    "一\n\n二\n\n三\n\n四\n\n五\n\n六",
    "一我\n\n二\n\n三\n\n四\n\n五我\n\n六",
    "一他\n\n二\n\n三他\n\n四\n\n五他\n\n六"
  );
  assert.equal(r.conflicts.length, 2);
  assert.deepEqual(r.conflicts.map((c) => c.base), ["一", "五"]);
  assert.ok(r.merged.includes("三他")); // 只有 theirs 改了三，自动合并
  assert.ok(r.parts.some((p) => !p.conflict && p.text === "三他"));
});

test("mergeTexts：自定义冲突标签", () => {
  const r = mergeTexts("甲", "乙", "丙", { mineLabel: "本地", theirsLabel: "云端" });
  assert.ok(r.merged.includes("<<<<<<< 本地"));
  assert.ok(r.merged.includes(">>>>>>> 云端"));
});

test("mergeTexts：重复段落场景不误报冲突", () => {
  const base = "雨。\n\n雨。\n\n天晴了。";
  const r = mergeTexts(base, "雨。\n\n雨。\n\n天晴了！", base);
  assert.equal(r.merged, "雨。\n\n雨。\n\n天晴了！");
  assert.deepEqual(r.conflicts, []);
});

test("mergeTexts：超限降级为整篇判定并标注 approximate，不悄悄合错", () => {
  const baseParas = Array.from({ length: 30 }, (_, i) => "段" + i);
  const base = baseParas.join("\n\n");
  // 两边全篇散改：剥掉公共前后缀后中段仍远超 maxCells
  const mine = baseParas.map((p) => p + "-我改").join("\n\n");
  const theirs = baseParas.map((p) => p + "-他改").join("\n\n");
  // 整篇一个块，双方都改 -> 整篇冲突（保守，不做近似合并）
  const r = mergeTexts(base, mine, theirs, { maxCells: 10 });
  assert.equal(r.approximate, true);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].mine, mine);
  assert.equal(r.conflicts[0].theirs, theirs);
  // 一方未改时整篇判定仍可自动取另一方（approximate 如实标注降级发生过）
  const r2 = mergeTexts(base, mine, base, { maxCells: 10 });
  assert.equal(r2.approximate, true);
  assert.equal(r2.merged, mine);
  assert.deepEqual(r2.conflicts, []);
});

test("mergeTexts：null/undefined 输入按空文本处理", () => {
  const r = mergeTexts(null, "甲", undefined);
  assert.equal(r.merged, "甲");
  assert.deepEqual(r.conflicts, []);
  const r2 = mergeTexts(null, null, null);
  assert.equal(r2.merged, "");
  assert.deepEqual(r2.parts, []);
});
