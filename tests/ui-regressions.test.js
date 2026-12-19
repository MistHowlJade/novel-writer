"use strict";
/* 线上实测回归（2026-12-19）：hidden 被 display 规则顶掉的 P0 及同批轻微问题。
   静态断言 styles.css/index.html/app.js 的关键规则，并真实执行从 app.js 抽出的
   syncChapterSidebar 验证侧栏即时刷新逻辑。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const css = fs.readFileSync(path.join(DIR, "styles.css"), "utf8");
const html = fs.readFileSync(path.join(DIR, "index.html"), "utf8");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");

test("P0：全局 [hidden] 规则存在且位于各 display 规则之前", () => {
  const rule = "[hidden]{display:none!important}";
  const at = css.indexOf(rule);
  assert.ok(at >= 0, "styles.css 必须含全局 [hidden]{display:none!important}");
  // 曾顶掉 hidden 的 display 规则都必须排在全局规则之后（靠 !important 压过）
  for (const sel of [".modal-backdrop{", ".editor-view{", ".backup-banner{", ".marker-badge{", ".reader-view{", ".import-menu-list{"]) {
    const selAt = css.indexOf(sel);
    assert.ok(selAt > at, sel + " 应在全局 [hidden] 规则之后");
  }
  // 不允许任何 [hidden] 规则把元素重新显示出来
  for (const m of css.matchAll(/\[hidden\]\{display:([^}]+)\}/g)) {
    assert.match(m[1], /^none(!important)?$/, "[hidden] 只能 display:none，实际: " + m[0]);
  }
});

test("P0 审计：index.html 所有靠 hidden 切换的元素都被全局规则覆盖", () => {
  const hiddenIds = [...html.matchAll(/id="([^"]+)"[^>]*\bhidden\b/g)].map(m => m[1]);
  for (const id of ["backupBanner", "importMenuList", "inboxBadge", "emptyShelf", "editorView",
    "batchBar", "chapterGoalProgress", "markerBadge", "todoBadge", "annotationBadge",
    "workbenchBadge", "editorMirror", "readerView", "readerBookmarkBanner",
    "readerSearchResults", "readerToc", "modalBackdrop", "toast"]) {
    assert.ok(hiddenIds.includes(id), "#" + id + " 应在 index.html 以 hidden 初始隐藏");
  }
  // JS 动态切换 hidden 的元素（初始无 hidden 属性）同样靠全局规则隐藏
  for (const id of ["shelfView", "namePersonOpts", "namePlaceOpts", "nameItemOpts", "nameBookOpts"]) {
    assert.ok(html.includes('id="' + id + '"'), "#" + id + " 应存在于 index.html");
  }
  // 显示路径仍是 el.hidden=false（移除属性后类 display 规则生效），未被全局规则误伤
  assert.match(app, /\$\("#modalBackdrop"\)\.hidden = false/);
  assert.match(app, /\$\("#editorView"\)\.hidden = !novel/);
  assert.match(app, /\$\("#shelfView"\)\.hidden = !!novel/);
  assert.match(app, /function closeModal\(\) \{ \$\("#modalBackdrop"\)\.hidden = true; \}/);
});

test("右侧标签栏换行排布，全部页签可达（不再横向溢出切掉统计/洞察）", () => {
  const tabsRule = css.match(/\.tabs\{display:flex;[^}]*\}/);
  assert.ok(tabsRule, "应有 .tabs flex 规则");
  assert.match(tabsRule[0], /flex-wrap:wrap/);
  assert.doesNotMatch(tabsRule[0], /overflow-x:auto/);
  assert.match(css, /\.tab\{flex:1 1 auto;[^}]*white-space:nowrap\}/);
  // 7 个页签都在 DOM 里
  for (const label of ["AI 助手", "AI 对话", "设定卡", "历史", "冲刺", "统计", "洞察"]) {
    assert.ok(html.includes(">" + label + "</button>"), "页签「" + label + "」应存在");
  }
});

test("设定卡「＋新建」按钮不竖排换行，筛选下拉可收缩", () => {
  assert.match(css, /#btnNewNote\{white-space:nowrap;flex:none\}/);
  assert.match(css, /#noteFilter\{flex:1;min-width:0\}/);
});

test("输入保存即时同步侧栏：touchChapter 调用 syncChapterSidebar", () => {
  const touch = app.slice(app.indexOf("function touchChapter() {"), app.indexOf("/* ---------- 撤销 / 重做"));
  assert.match(touch, /syncChapterSidebar\(novel, chapter\)/);
});

test("syncChapterSidebar 真实执行：章节行标题/字数/状态、总字数、今日目标即时更新", () => {
  const start = app.indexOf("function syncChapterSidebar(novel, chapter) {");
  const end = app.indexOf("\nfunction touchChapter() {");
  assert.ok(start >= 0 && end > start, "app.js 应含 syncChapterSidebar 定义");
  const src = app.slice(start, end);

  const mkEl = () => ({
    textContent: "", style: {}, dataset: {},
    classList: { _set: new Set(), toggle(c, f) { f ? this._set.add(c) : this._set.delete(c); }, contains(c) { return this._set.has(c); } },
    querySelector() { return null; }, closest() { return null; }
  });
  const els = { "#novelMetaSide": mkEl(), "#dailyProgressText": mkEl(), "#dailyProgressBar": mkEl() };
  const titleEl = mkEl(), wordsEl = mkEl(), badgeEl = mkEl(), headSmall = mkEl();
  const group = { querySelector: s => (s === ".volume-head small" ? headSmall : null) };
  const rowBtn = mkEl();
  rowBtn.dataset.chapter = "c1";
  rowBtn.querySelector = s => ({ b: titleEl, small: wordsEl, ".badge": badgeEl })[s] || null;
  rowBtn.closest = s => (s === ".volume-group" ? group : null);
  const otherBtn = mkEl(); otherBtn.dataset.chapter = "c2";

  const wordCount = s => String(s || "").replace(/\s/g, "").length;
  const liveChapters = n => n.chapters.filter(c => !c.trashed);
  const novelWords = n => liveChapters(n).reduce((sum, c) => sum + wordCount(c.content), 0);
  const $ = s => els[s] || null;
  const $$ = (s, root) => (root === group ? [rowBtn, otherBtn] : [rowBtn, otherBtn]);
  const state = { daily: { "2026-12-19": 1500 } };
  const todayKey = () => "2026-12-19";

  const sync = new Function("$", "$$", "liveChapters", "novelWords", "wordCount", "state", "todayKey",
    src + "\nreturn syncChapterSidebar;")($, $$, liveChapters, novelWords, wordCount, state, todayKey);

  const chapter = { id: "c1", title: "第一章 新标题", content: "他推开门走了进去", status: "done" };
  const novel = { genre: "玄幻", dailyGoal: 2000, chapters: [chapter, { id: "c2", title: "第二章", content: "夜色渐深", status: "draft" }] };
  sync(novel, chapter);

  assert.equal(titleEl.textContent, "第一章 新标题", "侧栏章节标题应即时刷新");
  assert.equal(wordsEl.textContent, "8 字", "侧栏章节字数应即时刷新");
  assert.equal(badgeEl.textContent, "完成");
  assert.ok(badgeEl.classList.contains("done"));
  assert.equal(els["#novelMetaSide"].textContent, "玄幻 · 2 章 · 12 字", "作品总字数应即时刷新");
  assert.equal(els["#dailyProgressText"].textContent, "1,500 / 2,000 字", "今日目标应即时刷新");
  assert.equal(els["#dailyProgressBar"].style.width, "75%");
  assert.equal(headSmall.textContent, "2 章 · 12 字", "所在卷标题行字数应即时刷新");

  // 当前章行不在目录（卷折叠）时不报错，元信息与今日目标仍更新
  const $$none = () => [];
  const sync2 = new Function("$", "$$", "liveChapters", "novelWords", "wordCount", "state", "todayKey",
    src + "\nreturn syncChapterSidebar;")($, $$none, liveChapters, novelWords, wordCount, state, todayKey);
  chapter.content = "他推开门走了进去，雨声渐大";
  sync2(novel, chapter);
  assert.equal(els["#novelMetaSide"].textContent, "玄幻 · 2 章 · 17 字");
});

test("设定卡增删改后刷新「本章提及」区（renderNotes 末尾调用 renderChapterCharacters）", () => {
  const start = app.indexOf("function renderNotes() {");
  const end = app.indexOf("function renderSnapshots() {");
  assert.ok(start >= 0 && end > start);
  assert.match(app.slice(start, end), /renderChapterCharacters\(\);/);
  // noteForm 保存路径走 renderNotes，因此新建/编辑保存后提及区随之刷新
  const form = app.slice(app.indexOf("function noteForm(existing = null) {"), app.indexOf("function settingsForm() {"));
  assert.match(form, /closeModal\(\); renderNotes\(\);/);
});

test("离线缓存版本升至 v41", () => {
  const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "mojian-novel-writer-v41";/);
});
