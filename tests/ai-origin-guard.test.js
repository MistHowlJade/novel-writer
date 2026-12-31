"use strict";
/* 创支柱回归：AI 生成是异步的（最长 3 分钟），此前结果不绑书/章——
   在甲书点生成、等待时切到乙书，结果落进乙书的结果框，点插入就把
   甲书的续写插进乙书正文；AI 搭档生成中切书，回复写进已切走的对话
   对象却不落盘，刷新即丢（清空对话后回复还会把已清对话复活）。
   现结果按书暂存、切回恢复，跨书插入拦截、同书跨章插入先确认；
   搭档回复按发起书落盘，清空/删书后丢弃。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tools = require("../ai-tools.js");

const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

test("aiOriginCheck：同书同章 same、同书异章 other-chapter、异书 other-book", () => {
  const origin = { novelId: "n1", chapterId: "c1" };
  assert.equal(tools.aiOriginCheck(origin, { novelId: "n1", chapterId: "c1" }), "same");
  assert.equal(tools.aiOriginCheck(origin, { novelId: "n1", chapterId: "c2" }), "other-chapter");
  assert.equal(tools.aiOriginCheck(origin, { novelId: "n2", chapterId: "c1" }), "other-book");
  assert.equal(tools.aiOriginCheck(origin, null), "other-book");
});

test("aiOriginCheck：无来源（用户粘贴/手改）unbound，畸形输入不崩", () => {
  assert.equal(tools.aiOriginCheck(null, { novelId: "n1", chapterId: "c1" }), "unbound");
  assert.equal(tools.aiOriginCheck({}, { novelId: "n1", chapterId: "c1" }), "unbound");
  assert.equal(tools.aiOriginCheck({ novelId: "" }, { novelId: "n1" }), "unbound");
  assert.equal(tools.aiOriginCheck(undefined, undefined), "unbound");
  // 来源只有书没有章（全书检查类）：同书即 same，不误报跨章
  assert.equal(tools.aiOriginCheck({ novelId: "n1" }, { novelId: "n1", chapterId: "c9" }), "same");
});

test("app 接线：runAi 捕获来源、结果按书暂存、切书恢复本书记忆", () => {
  assert.match(appSrc, /aiOriginCheck/);
  assert.match(appSrc, /const aiResultStash = \{\}/);
  assert.match(appSrc, /function syncAiResultForNovel\(/);
  // runAi 发起时捕获来源，成功/失败都带来源写入
  assert.match(appSrc, /const origin = currentAiOrigin\(\)/);
  assert.match(appSrc, /setAiResult\(out\.text, "ok", origin\)/);
  // 插入前查来源：异书拦截、同书异章确认
  assert.match(appSrc, /function aiOriginGuard\(/);
});

test("app 接线：AI 搭档回复按发起书落盘，清空后丢弃", () => {
  assert.match(appSrc, /persistConversation\(novel, conv\)/);
  assert.match(appSrc, /chatState\.generation/);
});

test("离线缓存版本升至 v60", () => {
  assert.match(swSrc, /const CACHE = "mojian-novel-writer-v63";/);
});
