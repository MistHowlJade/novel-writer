"use strict";
/* 创支柱回归：AI 续写/润色等提示词的设定卡上下文此前取 novel.notes 前 20 张
   （新卡 unshift 在最前，早期核心设定越写越被挤出）、置顶卡不优先、
   4000 字硬截断把卡截一半且不说明。现按 置顶 > 与本章/补充要求相关 >
   类型优先级 选取，单卡封顶带省略号，预算内装不下的明示张数。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");
const chat = require("../chat-tools.js");

const note = (title, content, extra) => ({ type: "人物", title, content, ...(extra || {}) });

test("selectAiNotesContext：置顶卡即使排在 20 张之后也优先入选", () => {
  const notes = [];
  for (let i = 0; i < 25; i++) notes.push(note("路人" + i, "无关设定".repeat(20)));
  notes.push(note("主角沈青", "核心设定：怕水", { pinned: true }));
  const out = tools.selectAiNotesContext(notes, { budgetChars: 4000, focusText: "" });
  assert.match(out, /主角沈青/);
  assert.match(out, /怕水/);
});

test("selectAiNotesContext：与正文/补充要求相关的卡优先于无关新卡", () => {
  const notes = [];
  for (let i = 0; i < 25; i++) notes.push(note("路人" + i, "无关设定".repeat(20)));
  notes.push(note("沈青/阿青", "左手有旧伤，不能提重物"));
  const out = tools.selectAiNotesContext(notes, {
    budgetChars: 4000, focusText: "阿青推开门，望着江面。补充要求：写阿青的旧伤",
  });
  assert.match(out, /左手有旧伤/);
});

test("selectAiNotesContext：预算封顶、单卡截断带省略号、装不下明示张数", () => {
  const notes = [];
  for (let i = 0; i < 30; i++) notes.push(note("设定" + i, "长".repeat(2000)));
  const out = tools.selectAiNotesContext(notes, { budgetChars: 4000, focusText: "" });
  assert.ok(out.length <= 4000, "总长不超预算，实际 " + out.length);
  assert.match(out, /…/);
  assert.match(out, /另有 \d+ 张设定卡/);
  // 不出现被硬截一半且无标记的卡：每张入选卡要么完整要么以 … 收尾
  for (const line of out.split("\n")) {
    if (line.includes("长长")) assert.ok(line.endsWith("…") || line.length < 700, line.slice(0, 40));
  }
});

test("selectAiNotesContext：畸形/空卡过滤，无卡返回空串", () => {
  assert.equal(tools.selectAiNotesContext([], {}), "");
  assert.equal(tools.selectAiNotesContext(null, {}), "");
  const out = tools.selectAiNotesContext(
    [null, 42, {}, { title: "", content: "" }, note("沈青", "怕水")], {});
  assert.match(out, /沈青/);
  assert.doesNotMatch(out, /undefined|null/);
});

test("AI 搭档系统提示词：置顶卡不被前 60 张挤出", () => {
  const notes = [];
  for (let i = 0; i < 65; i++) notes.push(note("路人" + i, "无关"));
  notes.push(note("主角沈青", "核心设定怕水", { pinned: true }));
  const prompt = chat.buildChatSystemPrompt({ title: "测试书", notes, chapters: [] }, {});
  assert.match(prompt, /主角沈青/);
});

test("app 接线：buildAiPrompt 走 selectAiNotesContext，不再 slice 前 20 张", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  assert.match(app, /selectAiNotesContext\(/);
  assert.doesNotMatch(app, /novel\.notes\.slice\(0, 20\)/);
});

test("insertAiResult：替换选中但无选区时不静默改成插入，空章追加不留空行", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const fn = app.slice(app.indexOf("function insertAiResult"), app.indexOf("async function copyText"));
  assert.match(fn, /先在正文里选中/);
  assert.match(fn, /editor\.value\.trim\(\)/);
});

test("离线缓存版本升至 v60", () => {
  const sw = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "mojian-novel-writer-v63";/);
});
