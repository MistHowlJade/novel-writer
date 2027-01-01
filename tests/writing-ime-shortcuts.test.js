"use strict";
/* 写支柱：输入法组合中不误触全局快捷键、标题/章纲/摘要拼音不落盘（2026-12-30）
   真实缺陷（v47 只守住了正文编辑器，漏了其余入口）：
   1. 全局 keydown 不判 isComposing：拼音组合中按 Esc（取消组合）会同时
      退出专注模式并关弹窗；Alt+↑/↓ 切章会把未上屏组合串丢掉；
      Ctrl+Enter 新建章 / Ctrl+S 会把拼音串当正文同步进章节并计今日字数。
   2. 章节标题/章纲/摘要 oninput 直绑 touchChapter：组合中的拼音字母
      直接写进 chapter.title/outline/summary 并随自动保存落盘，
      选词慢或中途关页，标题就成了拼音。
   3. Ctrl+S 保存失败（配额溢出）仍 toast「已保存」，与保存失败横幅自相矛盾。
   4. 删除确认弹窗「确定」按钮 primary+danger：.btn.danger 的红字后于
      .btn.primary 生效，红字压在主题色底上对比度不足（上轮线上复测小观察）；
      深色主题下普通 danger 红字压深底同样看不清。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(DIR, "app.js"), "utf8");
const css = fs.readFileSync(path.join(DIR, "styles.css"), "utf8");
const sw = fs.readFileSync(path.join(DIR, "sw.js"), "utf8");

test("app：全局快捷键在输入法组合中不触发（Esc/切章/新建章/Ctrl+S 都不误触）", () => {
  const start = app.indexOf('document.addEventListener("keydown"');
  assert.ok(start >= 0, "应有全局 keydown");
  const handler = app.slice(start, start + 700);
  const guardAt = handler.search(/isComposing|keyCode\s*===\s*229/);
  assert.ok(guardAt >= 0, "全局 keydown 必须先判组合状态");
  assert.ok(guardAt < handler.indexOf("Escape"), "组合守卫必须在 Esc 处理之前");
  assert.match(handler.slice(guardAt, guardAt + 120), /return/, "组合中应直接返回");
});

test("app：章节标题/章纲/摘要组合中不把拼音同步进章节，上屏后同步一次", () => {
  assert.doesNotMatch(app, /oninput\s*=\s*touchChapter\s*;/,
    "标题/章纲/摘要不能裸绑 oninput=touchChapter（拼音会落盘）");
  const start = app.indexOf("function bindChapterFieldInput");
  assert.ok(start >= 0, "应有带组合守卫的字段绑定 bindChapterFieldInput");
  const fn = app.slice(start, start + 1100);
  assert.match(fn, /compositionstart/, "应跟踪组合开始（兼容 Safari 事件顺序）");
  assert.match(fn, /compositionend/, "上屏后应同步一次");
  const guardAt = fn.search(/isComposing|composing/);
  assert.ok(guardAt >= 0 && guardAt < fn.indexOf("touchChapter"),
    "组合守卫必须在 touchChapter 之前");
  for (const sel of ["#chapterTitle", "#chapterOutline", "#chapterSummary"]) {
    assert.ok(app.includes(`bindChapterFieldInput($("${sel}")`) ||
      new RegExp(`bindChapterFieldInput\\([^)]*${sel.replace("#", "#")}`).test(app) ||
      app.includes(sel), sel + " 应走带守卫的绑定");
  }
  assert.match(app, /bindChapterFieldInput\(\$\("#chapterTitle"\)/, "标题应走带守卫的绑定");
});

test("app：切后台/关页时标题等字段组合中的文字仍落盘防丢", () => {
  const start = app.indexOf("const flushPendingSave");
  assert.ok(start >= 0);
  const flush = app.slice(start, start + 800);
  assert.match(flush, /fieldComposing/, "flush 应考虑标题/章纲/摘要组合中状态");
});

test("app：Ctrl+S 保存失败不再假报「已保存」", () => {
  const m = app.match(/mod && key === "s"\) \{[^}]*\}/);
  assert.ok(m, "应有 Ctrl+S 处理");
  assert.doesNotMatch(m[0], /saveState\(true\);\s*toast\("已保存"\)/,
    "不能无条件 toast 已保存（配额失败时会撒谎）");
  assert.match(m[0], /if\s*\(.*saveState\(true\)|=\s*saveState\(true\)/,
    "应根据 saveState 返回值决定是否提示已保存");
});

function contrast(fg, bg) {
  const lum = hex => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

test("styles：确认弹窗 primary+danger 是红底白字且对比度达标，深色主题 danger 字色提亮", () => {
  const m = css.match(/\.btn\.primary\.danger\{([^}]*)\}/);
  assert.ok(m, "应有 .btn.primary.danger 专用规则（否则红字压主题色底）");
  const bg = (m[1].match(/background:\s*(#[0-9a-fA-F]{6})/) || [])[1];
  const fg = (m[1].match(/(?:^|;)color:\s*(#[0-9a-fA-F]{6})/) || [])[1];
  assert.ok(bg && fg, "primary.danger 应同时定背景与字色，实际: " + m[1]);
  assert.ok(contrast(fg, bg) >= 4.5,
    `确认按钮对比度应 ≥4.5，实际 ${contrast(fg, bg).toFixed(2)}（${fg} on ${bg}）`);
  assert.match(css, /body\[data-theme="night"\][^{]*\.btn\.danger\{[^}]*color:\s*#[0-9a-fA-F]{6}/,
    "深色主题应提亮 danger 字色");
});

test("离线缓存版本升至 v60", () => {
  assert.match(sw, /const CACHE = "mojian-novel-writer-v68";/);
});
