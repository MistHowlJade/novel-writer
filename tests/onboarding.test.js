"use strict";
/* 新手引导回归（2026-12-20）：shouldShowOnboarding 边界、三步文案完整性、
   空书架新按钮与脚本引用、引导样式类存在且手机端可点。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..");
const { shouldShowOnboarding, ONBOARDING_STEPS, ONBOARDING_SEEN_KEY } = require("../onboarding-tools.js");
const html = fs.readFileSync(path.join(DIR, "index.html"), "utf8");
const css = fs.readFileSync(path.join(DIR, "styles.css"), "utf8");

test("空书架且没看过才弹引导", () => {
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: null }), true);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: undefined }), true);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: "" }), true);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: false }), true);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: "0" }), true);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: "false" }), true);
});

test("有书不弹，看过不弹", () => {
  assert.equal(shouldShowOnboarding({ novelCount: 1, seenFlag: null }), false);
  assert.equal(shouldShowOnboarding({ novelCount: 12, seenFlag: "" }), false);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: true }), false);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: "1" }), false);
  assert.equal(shouldShowOnboarding({ novelCount: 0, seenFlag: "2026-12-20T00:00:00.000Z" }), false);
});

test("入参异常不弹（宁可不打扰）", () => {
  assert.equal(shouldShowOnboarding(), false);
  assert.equal(shouldShowOnboarding(null), false);
  assert.equal(shouldShowOnboarding({}), false);
  assert.equal(shouldShowOnboarding({ novelCount: "abc", seenFlag: null }), false);
  assert.equal(shouldShowOnboarding({ novelCount: NaN, seenFlag: null }), false);
  assert.equal(shouldShowOnboarding({ novelCount: -1, seenFlag: null }), false);
});

test("三步文案完整：建书→写章自动保存→AI 助手与设定卡", () => {
  assert.equal(ONBOARDING_STEPS.length, 3);
  const ids = ONBOARDING_STEPS.map((s) => s.id);
  assert.deepEqual(ids, ["create", "write", "assist"]);
  for (const step of ONBOARDING_STEPS) {
    assert.ok(step.title && step.title.trim().length >= 4, "title 非空");
    assert.ok(step.body && step.body.trim().length >= 20, "body 有实质说明");
    assert.ok(step.actionLabel && step.actionLabel.trim().length >= 2, "actionLabel 非空");
  }
  assert.match(ONBOARDING_STEPS[0].title + ONBOARDING_STEPS[0].body, /建一本书|新建/);
  assert.match(ONBOARDING_STEPS[1].title + ONBOARDING_STEPS[1].body, /自动保存/);
  assert.match(ONBOARDING_STEPS[2].title + ONBOARDING_STEPS[2].body, /AI 助手/);
  assert.match(ONBOARDING_STEPS[2].title + ONBOARDING_STEPS[2].body, /设定卡/);
  assert.ok(Object.isFrozen(ONBOARDING_STEPS), "文案冻结只读");
});

test("ONBOARDING_SEEN_KEY 是稳定的 localStorage 键名", () => {
  assert.equal(typeof ONBOARDING_SEEN_KEY, "string");
  assert.match(ONBOARDING_SEEN_KEY, /^mojian-/);
});

test("index.html 空书架含新按钮且保留原按钮", () => {
  const empty = html.slice(html.indexOf('id="emptyShelf"'), html.indexOf("</main>", html.indexOf('id="emptyShelf"')));
  assert.match(empty, /id="btnEmptyNew"/);
  assert.match(empty, /id="btnEmptySample"/);
  assert.match(empty, /<button[^>]*id="btnEmptyAi"[^>]*>AI 构思一本书<\/button>/);
  assert.match(empty, /<button[^>]*id="btnEmptyImport"[^>]*>导入已有小说<\/button>/);
});

test("index.html 在 app.js 之前引用 onboarding-tools.js", () => {
  const toolsAt = html.indexOf('<script src="onboarding-tools.js"></script>');
  const appAt = html.indexOf('<script src="app.js"></script>');
  assert.ok(toolsAt > -1, "有脚本引用");
  assert.ok(appAt > -1 && toolsAt < appAt, "在 app.js 之前加载");
});

test("styles.css 含引导类：卡片式、按钮>=44px、尊重 [hidden]", () => {
  const block = css.slice(css.indexOf("新手引导"));
  assert.ok(block.length > 0, "有引导样式块");
  for (const cls of [".onboarding-card", ".onboarding-steps", ".onboarding-step",
    ".onboarding-step-num", ".onboarding-step-title", ".onboarding-step-text",
    ".onboarding-actions", ".onboarding-btn", ".onboarding-progress", ".onboarding-dot",
    ".onboarding-close", ".onboarding-title", ".onboarding-head"]) {
    assert.ok(block.includes(cls), "含 " + cls);
  }
  assert.match(block, /\.onboarding-btn\{[^}]*min-height:44px/);
  assert.match(block, /\.onboarding-card\[hidden\]\{display:none!important\}/);
  assert.doesNotMatch(block, /\.onboarding-card\{[^}]*position:fixed/, "非全屏模态");
  assert.match(block, /@media\(max-width:720px\)\{[\s\S]*\.onboarding-btn\{[^}]*min-height:48px/);
});
