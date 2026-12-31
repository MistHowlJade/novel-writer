"use strict";
/* 手机端体验 + 稳定性打磨回归（2026-12-19）：
   触摸目标/iOS 缩放/安全区/PWA 图标/SW 更新提示/切后台落盘/配额预警/长篇输入性能。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const css = fs.readFileSync(path.join(DIR, "styles.css"), "utf8");
const html = fs.readFileSync(path.join(DIR, "index.html"), "utf8");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.webmanifest"), "utf8"));

test("手机端输入框 >=16px 防 iOS 聚焦缩放", () => {
  const block = css.slice(css.indexOf("手机端与稳定性打磨"));
  assert.match(block, /select,textarea\{font-size:16px\}/);
  assert.match(block, /#editor\{font-size:max\(var\(--font-size\),16px\)\}/);
  assert.match(block, /\.chapter-volume-select\{font-size:16px/);
});

test("手机端触摸目标 >=40px", () => {
  const block = css.slice(css.indexOf("手机端与稳定性打磨"));
  for (const rule of [/\.btn\{min-height:44px\}/, /\.btn\.small\{min-height:40px/,
    /\.icon-btn\{width:44px;height:44px/, /\.mini-btn\{min-width:40px;min-height:40px\}/,
    /\.link-btn\{min-height:40px/, /\.tab\{min-height:44px\}/, /\.chapter-item\{min-height:48px\}/]) {
    assert.match(block, rule);
  }
});

test("手机端防横向溢出 + 安全区 + dvh", () => {
  const block = css.slice(css.indexOf("手机端与稳定性打磨"));
  assert.match(css, /body\{overflow-x:hidden\}/);
  assert.match(block, /env\(safe-area-inset-top\)/);
  assert.match(block, /env\(safe-area-inset-bottom\)/);
  assert.match(block, /100dvh/);
  assert.match(block, /\.novel-grid\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(block, /\.top-actions\{[^}]*overflow-x:auto/);
  assert.match(block, /\.analysis-table,\.insight-table,\.serial-table\{display:block;overflow-x:auto/);
});

test("PWA manifest 含 PNG 192/512/maskable 图标且文件存在、进离线缓存", () => {
  const byPurpose = manifest.icons.map(i => i.sizes + ":" + i.purpose + ":" + i.type);
  assert.ok(byPurpose.includes("192x192:any:image/png"));
  assert.ok(byPurpose.includes("512x512:any:image/png"));
  assert.ok(byPurpose.includes("512x512:maskable:image/png"));
  assert.equal(manifest.display, "standalone");
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(DIR, icon.src)), icon.src + " 应存在");
    assert.ok(sw.includes('"./' + icon.src + '"'), icon.src + " 应进 sw ASSETS");
  }
  // PNG 文件头校验（真 PNG，不是改名文件）
  for (const f of ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"]) {
    const head = fs.readFileSync(path.join(DIR, f)).subarray(0, 8);
    assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], f + " 应为 PNG");
  }
  assert.match(html, /rel="apple-touch-icon" href="apple-touch-icon\.png"/);
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
});

test("SW 新版有更新提示、回前台查更新、刷新前先落盘", () => {
  assert.match(app, /updatefound/);
  assert.match(app, /swUpdateBanner/);
  assert.match(app, /reg\.update\(\)/);
  const prompt = app.slice(app.indexOf("const promptUpdate"), app.indexOf("if (reg.waiting"));
  assert.match(prompt, /saveState\(true\); location\.reload\(\)/);
  assert.match(sw, /const CACHE = "mojian-novel-writer-v62";/);
});

test("切后台/关页 flush 防抖中的未保存修改", () => {
  assert.match(app, /let savePending = false;/);
  assert.match(app, /savePending = true;/);
  assert.match(app, /visibilitychange", \(\) => \{ if \(document\.visibilityState === "hidden"\) flushPendingSave\(\)/);
  assert.match(app, /window\.addEventListener\("pagehide", flushPendingSave\)/);
  assert.match(app, /window\.addEventListener\("beforeunload", flushPendingSave\)/);
  const flushAt = app.indexOf("const flushPendingSave");
  const flush = app.slice(flushAt, app.indexOf('$("#modalClose")', flushAt));
  // 内容、光标位置、输入法组合文本都无待落盘时才跳过；任一有脏数据都立即落盘
  assert.match(flush, /if \(!savePending && !positionDirty && !editorComposing && !fieldComposing\) return;/);
  assert.match(flush, /captureEditorPosition\(\)/);
  assert.match(flush, /saveState\(true\)/);
});

test("配额接近上限主动预警（保存成功时按序列化长度分档、每档一次）", () => {
  assert.match(app, /QUOTA_WARN_CHARS = 3000000/);
  assert.match(app, /QUOTA_CRITICAL_CHARS = 4000000/);
  assert.match(app, /level > quotaWarnedLevel/);
  assert.match(app, /quotaWarnBanner/);
});

test("长篇输入性能：章字数 WeakMap 缓存 + 统计页防抖重渲染", () => {
  assert.match(app, /const chapterWordsCache = new WeakMap\(\)/);
  assert.match(app, /function novelWords\(n\) \{ return liveChapters\(n\)\.reduce\(\(s, c\) => s \+ chapterWords\(c\), 0\); \}/);
  // 真实执行 chapterWords：未改命中缓存、改了重算、口径与 wordCount 一致
  const start = app.indexOf("const chapterWordsCache");
  const end = app.indexOf("function applySettings()");
  const wordCount = s => String(s || "").replace(/\s/g, "").length;
  const liveChapters = n => n.chapters.filter(c => !c.trashed);
  const { chapterWords, novelWords } = new Function("wordCount", "liveChapters",
    app.slice(start, end) + "\nreturn { chapterWords, novelWords };")(wordCount, liveChapters);
  const ch = { content: "他 推开门\n走了进去" };
  assert.equal(chapterWords(ch), 8);
  assert.equal(chapterWords(ch), 8);
  ch.content = "夜色渐深，雨声大作";
  assert.equal(chapterWords(ch), 9);
  assert.equal(novelWords({ chapters: [ch, { content: "abc def" }, { content: "回收站章", trashed: true }] }), 15);
  // touchChapter 不再逐字全量 renderStats
  const touch = app.slice(app.indexOf("function touchChapter() {"), app.indexOf("let statsRenderTimer"));
  assert.match(touch, /scheduleStatsRender\(\)/);
  assert.doesNotMatch(touch, /renderStats\(\)/);
});
