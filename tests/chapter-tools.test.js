"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../chapter-tools.js");
const {
  toChineseNumber, parseChineseNumber,
  renumberChapters, applyRenumber, isSpecialChapterTitle,
  scanMarkers, duplicateNovelData, shelfFilterSort, deadlinePlan,
  wordCount, novelWordCount,
} = tools;

/* ---------- 1. 中文数字互转 ---------- */

test("toChineseNumber：个十百千、零的读法", () => {
  const cases = [
    [0, "零"], [1, "一"], [9, "九"], [10, "十"], [11, "十一"], [19, "十九"],
    [20, "二十"], [21, "二十一"], [99, "九十九"],
    [100, "一百"], [101, "一百零一"], [110, "一百一十"], [111, "一百一十一"],
    [200, "二百"], [1000, "一千"], [1001, "一千零一"], [1010, "一千零一十"],
    [1100, "一千一百"], [2020, "二千零二十"], [9999, "九千九百九十九"],
  ];
  for (const [n, text] of cases) assert.equal(toChineseNumber(n), text, String(n));
});

test("toChineseNumber：非法入参返回 null", () => {
  for (const bad of [-1, 10000, 1.5, NaN, Infinity, null, undefined, {}, "abc", ""]) {
    assert.equal(toChineseNumber(bad), null, String(bad));
  }
  assert.equal(toChineseNumber("42"), "四十二");
});

test("parseChineseNumber：含两、廿、阿拉伯与全角数字", () => {
  const cases = [
    ["零", 0], ["一", 1], ["十", 10], ["十二", 12], ["二十", 20], ["二十一", 21],
    ["两百", 200], ["两千零二十", 2020], ["一百零一", 101], ["一千零一十", 1010],
    ["九千九百九十九", 9999], ["廿三", 23], ["42", 42], ["４２", 42], [" 一百 ", 100],
  ];
  for (const [text, n] of cases) assert.equal(parseChineseNumber(text), n, text);
});

test("parseChineseNumber：非法写法返回 null", () => {
  for (const bad of ["", "一二", "十十", "一百百", "十百", "一万", "零一", "二十零",
                     "一千零零一", "一百零十", "一百零一十", "一千零一百", "abc", "第3章", null, undefined, {}]) {
    assert.equal(parseChineseNumber(bad), null, String(bad));
  }
});

test("中文数字互转：1–9999 全量往返一致", () => {
  for (let n = 1; n <= 9999; n++) {
    assert.equal(parseChineseNumber(toChineseNumber(n)), n, String(n));
  }
});

/* ---------- 2. 章节自动编号 ---------- */

test("renumberChapters：特殊章跳过不占号，保留副标题，不修改入参", () => {
  const chapters = [
    { id: "a", title: "序章", content: "" },
    { id: "b", title: "第3章 风起", content: "" },
    { id: "c", title: "楔子", content: "" },
    { id: "d", title: "第五章：云涌", content: "" },
    { id: "e", title: "番外·日常", content: "" },
    { id: "f", title: "决战", content: "" },
    { id: "g", title: "尾声", content: "" },
    { id: "h", title: "后记", content: "" },
  ];
  const snapshot = JSON.stringify(chapters);
  const preview = renumberChapters(chapters);
  assert.equal(JSON.stringify(chapters), snapshot, "入参不应被修改");
  assert.deepEqual(preview.map(p => p.newTitle), [
    "序章", "第1章 风起", "楔子", "第2章 云涌",
    "番外·日常", "第3章 决战", "尾声", "后记",
  ]);
  assert.deepEqual(preview.map(p => p.number), [null, 1, null, 2, null, 3, null, null]);
  assert.deepEqual(preview.map(p => p.skipped),
    [true, false, true, false, true, false, true, true]);
  assert.equal(preview[1].id, "b");
  assert.equal(preview[1].oldTitle, "第3章 风起");
  assert.equal(preview[1].changed, true);
  assert.equal(preview[0].changed, false);
});

test("renumberChapters：中文编号、起始号、skipSpecial=false、回收站不占号", () => {
  const chapters = [
    { id: "1", title: "第1章 开端" },
    { id: "2", title: "番外一" },
    { id: "3", title: "旧稿", trashed: true },
    { id: "4", title: "Chapter 9 Dawn" },
    { id: "5", title: "" },
  ];
  const zh = renumberChapters(chapters, { start: 10, style: "chinese" });
  assert.deepEqual(zh.map(p => p.newTitle),
    ["第十章 开端", "番外一", "旧稿", "第十一章 Dawn", "第十二章"]);

  const noSkip = renumberChapters(chapters, { skipSpecial: false });
  assert.equal(noSkip[1].newTitle, "第2章 番外一");
  assert.equal(noSkip[3].newTitle, "第3章 Dawn", "回收站章仍不占号");

  const withTrashed = renumberChapters(chapters, { includeTrashed: true });
  assert.equal(withTrashed[2].newTitle, "第2章 旧稿");
  assert.equal(withTrashed[3].newTitle, "第3章 Dawn");

  assert.deepEqual(renumberChapters(null), []);
  assert.equal(renumberChapters(chapters, { start: 0 })[0].number, 1, "非法 start 回退 1");
});

test("isSpecialChapterTitle：卷标题与带编号的番外也算特殊章", () => {
  assert.equal(isSpecialChapterTitle("第一卷 江湖"), true);
  assert.equal(isSpecialChapterTitle("第3章 番外·日常"), true);
  assert.equal(isSpecialChapterTitle("第3章 风起"), false);
  assert.equal(isSpecialChapterTitle(""), false);
});

test("applyRenumber：返回新数组且不修改入参，顺序打乱时按 id 匹配", () => {
  const chapters = [
    { id: "a", title: "第5章 风起", content: "正文" },
    { id: "b", title: "序章", content: "" },
    { id: "c", title: "第9章 云涌", content: "" },
  ];
  const preview = renumberChapters(chapters);
  const next = applyRenumber(chapters, preview);
  assert.deepEqual(next.map(c => c.title), ["第1章 风起", "序章", "第2章 云涌"]);
  assert.deepEqual(chapters.map(c => c.title), ["第5章 风起", "序章", "第9章 云涌"]);
  assert.notEqual(next, chapters);
  assert.notEqual(next[0], chapters[0]);
  assert.equal(next[0].content, "正文");

  // 章节顺序与预览不一致时按 id 对应
  const shuffled = applyRenumber([chapters[2], chapters[0]], preview);
  assert.deepEqual(shuffled.map(c => c.title), ["第2章 云涌", "第1章 风起"]);
});

/* ---------- 3. 待补清单扫描 ---------- */

test("scanMarkers：识别各类标记，带章节信息与摘录", () => {
  const novel = {
    title: "测试书",
    chapters: [
      { id: "c1", title: "第1章", content: "他推开门。【备注：这里补环境描写】风很大。" },
      { id: "c2", title: "第2章", content: "TODO: 补打斗\n她的名字待定，武器待补。" },
      { id: "c3", title: "第3章", content: "他愣住了??? 桌上放着XXX。（此处省略）" },
    ],
  };
  const hits = scanMarkers(novel);
  assert.deepEqual(hits.map(h => h.marker), [
    "【备注：这里补环境描写】", "TODO: 补打斗", "待定", "待补", "???", "XXX", "（此处省略）",
  ]);
  assert.deepEqual(hits.map(h => h.chapterIndex), [0, 1, 1, 1, 2, 2, 2]);
  assert.equal(hits[0].chapterId, "c1");
  assert.equal(hits[0].chapterTitle, "第1章");
  assert.equal(hits[0].index, novel.chapters[0].content.indexOf("【"));
  assert.ok(hits[0].excerpt.includes("【备注：这里补环境描写】"));
  assert.ok(hits.every(h => typeof h.kind === "string" && h.kind));
});

test("scanMarkers：重叠命中去重，正常【】与 XXXL 不误报，回收站章跳过", () => {
  const novel = {
    chapters: [
      { id: "c1", title: "第1章", content: "【TODO 待补】他穿着XXXL的外套，获得【火球术】，系统道【叮！任务完成】。" },
      { id: "c2", title: "废稿", content: "TODO 不该出现", trashed: true },
      { id: "c3", title: "第2章", content: "正常正文，没有标记。真的吗？？" },
    ],
  };
  const hits = scanMarkers(novel);
  assert.deepEqual(hits.map(h => h.marker), ["【TODO 待补】"],
    "括号内 TODO/待补不重复报，技能/系统括号与 XXXL 不误报");
  assert.equal(scanMarkers(novel, { includeTrashed: true }).length, 2);
  assert.deepEqual(scanMarkers(null), []);
  assert.deepEqual(scanMarkers({}), []);
});

test("scanMarkers：bracketMode=all 与系统/书名括号排除、excludePatterns", () => {
  const novel = {
    chapters: [{
      id: "c1", title: "第1章",
      content: "获得【火球术】。【叮！升级了】他翻开【《江湖夜雨》】。【备注：改名】",
    }],
  };
  assert.deepEqual(
    scanMarkers(novel, { bracketMode: "all" }).map(h => h.marker),
    ["【火球术】", "【叮！升级了】", "【《江湖夜雨》】", "【备注：改名】"]);
  assert.deepEqual(
    scanMarkers(novel, {
      bracketMode: "all", excludeSystemBrackets: true, excludeBookTitleBrackets: true,
    }).map(h => h.marker),
    ["【火球术】", "【备注：改名】"]);
  assert.deepEqual(scanMarkers(novel, { bracketMode: "none" }), []);
  assert.deepEqual(scanMarkers(novel, { excludePatterns: ["改名"] }), []);
});

/* ---------- 4. 整书复制 ---------- */

function sampleNovel() {
  return {
    id: "novel-1", title: "江湖夜雨", genre: "武侠", status: "连载中",
    createdAt: 1000, updatedAt: 2000, cloudId: "cloud-9",
    lastChapterId: "ch-2",
    chapters: [
      { id: "ch-1", title: "第1章", content: "正文一", status: "done", updatedAt: 1500,
        snapshots: [{ id: "snap-1", time: 1400, content: "旧稿" }] },
      { id: "ch-2", title: "第2章", content: "正文二", status: "draft", updatedAt: 1600 },
    ],
    notes: [
      { id: "note-1", type: "人物", title: "沈照", content: "捕头", updatedAt: 1700,
        relatedIds: ["ch-1", "note-2"] },
      { id: "note-2", type: "世界观", title: "长安", content: "都城", updatedAt: 1800 },
    ],
  };
}

test("duplicateNovelData：id 全变、引用跟随、标题加副本、时间戳注入、入参不变", () => {
  const novel = sampleNovel();
  const snapshot = JSON.stringify(novel);
  let seq = 0;
  const kinds = [];
  const copy = duplicateNovelData(novel, (kind) => { kinds.push(kind); return "new-" + (++seq); },
    { now: 999000 });

  assert.equal(JSON.stringify(novel), snapshot, "入参不应被修改");
  assert.equal(copy.title, "江湖夜雨（副本）");
  assert.equal(copy.createdAt, 999000);
  assert.equal(copy.updatedAt, 999000);
  assert.equal(copy.cloudId, undefined, "云同步标识不带到副本");

  const oldIds = ["novel-1", "ch-1", "ch-2", "snap-1", "note-1", "note-2"];
  const newIds = [copy.id, copy.chapters[0].id, copy.chapters[1].id,
    copy.chapters[0].snapshots[0].id, copy.notes[0].id, copy.notes[1].id];
  assert.equal(new Set(newIds).size, newIds.length, "新 id 互不重复");
  for (const id of newIds) assert.ok(!oldIds.includes(id), id + " 应为新 id");
  assert.ok(kinds.includes("novel") && kinds.includes("chapter") && kinds.includes("note"));

  assert.equal(copy.lastChapterId, copy.chapters[1].id, "lastChapterId 指向新章节");
  assert.deepEqual(copy.notes[0].relatedIds, [copy.chapters[0].id, copy.notes[1].id]);
  assert.equal(copy.chapters[0].updatedAt, 999000);
  assert.equal(copy.notes[0].updatedAt, 999000);
  assert.equal(copy.chapters[0].snapshots[0].time, 1400, "快照时间保留");

  // 深拷贝：改副本不影响原书
  copy.chapters[0].content = "改过";
  copy.notes[0].title = "改过";
  assert.equal(novel.chapters[0].content, "正文一");
  assert.equal(novel.notes[0].title, "沈照");
});

test("duplicateNovelData：副本再复制递增编号，idFactory 重复/缺省时仍唯一", () => {
  const novel = sampleNovel();
  novel.title = "江湖夜雨（副本）";
  const copy2 = duplicateNovelData(novel, () => "same-id", { now: 123 });
  assert.equal(copy2.title, "江湖夜雨（副本2）");
  const ids = [copy2.id, ...copy2.chapters.map(c => c.id), ...copy2.notes.map(n => n.id)];
  assert.equal(new Set(ids).size, ids.length, "工厂返回重复 id 时自动去重");

  const copy3 = duplicateNovelData(sampleNovel(), { now: () => 456000 });
  assert.equal(copy3.updatedAt, 456000);
  assert.ok(copy3.id && copy3.id !== "novel-1");
  assert.equal(duplicateNovelData(null), null);
  assert.equal(duplicateNovelData("x"), null);
});

/* ---------- 5. 书架筛选排序 ---------- */

function shelfNovels() {
  return [
    { id: "1", title: "乙书", genre: "武侠", status: "连载中", createdAt: 100, updatedAt: 300,
      chapters: [{ id: "a", title: "第1章", content: "字".repeat(100) },
                 { id: "b", title: "废稿", content: "字".repeat(9999), trashed: true }] },
    { id: "2", title: "甲书", genre: "仙侠", status: "已完结", createdAt: 200, updatedAt: 200,
      chapters: [{ id: "c", title: "第1章", content: "字".repeat(500) }] },
    { id: "3", title: "丙书", genre: "武侠", status: "连载中", createdAt: 300, updatedAt: 100,
      chapters: [{ id: "d", title: "第1章 沈照登场", content: "字".repeat(50) }],
      notes: [{ id: "n", type: "人物", title: "沈照", content: "捕头" }] },
    { id: "4", title: "已删书", status: "连载中", createdAt: 400, updatedAt: 400,
      trashed: true, chapters: [] },
  ];
}

test("shelfFilterSort：排序方式与字数（不含回收站章节）、回收站作品排除", () => {
  const novels = shelfNovels();
  const snapshot = JSON.stringify(novels);
  assert.deepEqual(shelfFilterSort(novels).map(n => n.id), ["1", "2", "3"], "默认最近更新");
  assert.deepEqual(shelfFilterSort(novels, { sortBy: "created" }).map(n => n.id), ["3", "2", "1"]);
  const byWords = shelfFilterSort(novels, { sortBy: "words" });
  assert.deepEqual(byWords.map(n => n.id), ["2", "1", "3"]);
  assert.equal(byWords[1].words, 100, "回收站章节不计字数");
  assert.equal(byWords[1].chapterCount, 1);
  assert.deepEqual(shelfFilterSort(novels, { sortBy: "title" }).map(n => n.title),
    ["丙书", "甲书", "乙书"]);
  assert.deepEqual(shelfFilterSort(novels, { includeTrashed: true }).map(n => n.id),
    ["4", "1", "2", "3"]);
  assert.equal(JSON.stringify(novels), snapshot, "入参不应被修改");
  assert.equal(novels[0].words, undefined, "不给原对象加字段");
});

test("shelfFilterSort：状态筛选与关键词搜索（多词 AND、含章节/设定卡）", () => {
  const novels = shelfNovels();
  assert.deepEqual(shelfFilterSort(novels, { status: "连载中" }).map(n => n.id), ["1", "3"]);
  assert.deepEqual(shelfFilterSort(novels, { status: ["已完结", "暂停"] }).map(n => n.id), ["2"]);
  assert.deepEqual(shelfFilterSort(novels, { status: "all" }).length, 3);
  assert.deepEqual(shelfFilterSort(novels, { query: "武侠" }).map(n => n.id), ["1", "3"]);
  assert.deepEqual(shelfFilterSort(novels, { query: "沈照" }).map(n => n.id), ["3"]);
  assert.deepEqual(shelfFilterSort(novels, { query: "武侠 沈照" }).map(n => n.id), ["3"]);
  assert.deepEqual(shelfFilterSort(novels, { query: "不存在的词" }), []);
  assert.deepEqual(shelfFilterSort(null), []);
});

/* ---------- 6. 截稿日计划 ---------- */

test("deadlinePlan：充足 / 吃紧 / 逾期 / 已达标", () => {
  const book = (words, extra) => Object.assign({
    title: "测试书", targetWords: 11000, dailyGoal: 3000,
    chapters: [{ id: "c", title: "第1章", content: "字".repeat(words) }],
  }, extra);

  // 距截稿 10 天（含今天与截稿日共 11 个可写日），还差 11000 字 -> 每天 1000 字
  const ample = deadlinePlan(book(0, { deadlineDate: "2026-12-22" }), "2026-12-12");
  assert.equal(ample.daysRemaining, 10);
  assert.equal(ample.writingDays, 11);
  assert.equal(ample.remainingWords, 11000);
  assert.equal(ample.wordsPerDay, 1000);
  assert.equal(ample.status, "ample");
  assert.equal(ample.statusText, "充足");
  assert.ok(ample.message.includes("每天至少写 1,000 字"));

  // 明天截稿，还差 10000 字 -> 每天 5000 字，高于每日目标 3000
  const tight = deadlinePlan(book(1000, { deadlineDate: "2026-12-13" }), "2026-12-12");
  assert.equal(tight.daysRemaining, 1);
  assert.equal(tight.wordsPerDay, 5000);
  assert.equal(tight.statusText, "吃紧");

  // 已逾期 2 天
  const overdue = deadlinePlan(book(1000, { deadlineDate: "2026-12-10" }), "2026-12-12");
  assert.equal(overdue.daysRemaining, -2);
  assert.equal(overdue.status, "overdue");
  assert.equal(overdue.statusText, "逾期");
  assert.equal(overdue.isOverdue, true);
  assert.ok(overdue.message.includes("已逾期 2 天"));

  // 已达标（即使过了截稿日也算达标）
  const done = deadlinePlan(book(12000, { deadlineDate: "2026-12-10" }), "2026-12-12");
  assert.equal(done.status, "done");
  assert.equal(done.statusText, "已达标");
  assert.equal(done.wordsPerDay, 0);
  assert.equal(done.progressPercent, 100);
});

test("deadlinePlan：截稿日当天、未设置、回收站章节不计字数", () => {
  const today = deadlinePlan({
    targetWords: 5000, deadlineDate: "2026-12-12",
    chapters: [
      { id: "a", title: "第1章", content: "字".repeat(2000) },
      { id: "b", title: "废稿", content: "字".repeat(9000), trashed: true },
    ],
  }, "2026-12-12");
  assert.equal(today.daysRemaining, 0);
  assert.equal(today.currentWords, 2000);
  assert.equal(today.wordsPerDay, 3000, "截稿日当天需写完全部剩余字数");
  assert.equal(today.statusText, "充足", "恰好等于每日目标（默认 3000）算充足");

  const none = deadlinePlan({ title: "新书", chapters: [] }, "2026-12-12");
  assert.equal(none.status, "none");
  assert.equal(none.statusText, "未设置");
  assert.equal(none.daysRemaining, null);
  assert.equal(none.wordsPerDay, null);

  const noTarget = deadlinePlan({ deadlineDate: "2026-12-20", chapters: [] }, "2026-12-12");
  assert.equal(noTarget.daysRemaining, 8);
  assert.equal(noTarget.statusText, "未设置");
  assert.ok(noTarget.message.includes("目标字数"));
});

/* ---------- 辅助 ---------- */

test("wordCount / novelWordCount：去空白计数", () => {
  assert.equal(wordCount("你 好\n世界 "), 4);
  assert.equal(wordCount(null), 0);
  assert.equal(novelWordCount({
    chapters: [
      { content: "一二三" },
      { content: "四五", trashed: true },
      { content: "" },
    ],
  }), 3);
});
