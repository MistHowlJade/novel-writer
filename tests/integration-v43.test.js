"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

test("AI 预置 UI 接线：预置选择/申请链接/测试连接/错误人话化", () => {
  const app = read("app.js");
  for (const token of ["aiPreset", "aiKeyLink", "btnAiTest", "aiTestStatus", "AI_PROVIDER_PRESETS", "buildAiTestRequest", "classifyAiError", "去申请免费 Key"])
    assert.ok(app.includes(token), token);
  assert.ok(!/sk-[A-Za-z0-9]{20,}/.test(app), "app.js 不得含真实 Key");
});

test("同步中心人话说明：坚果云填法/覆盖与冲突/凭据不进同步包", () => {
  const app = read("app.js");
  for (const token of ["坚果云", "dav.jianguoyun.com", "应用密码", "保留两份", "绝不含 API Key"])
    assert.ok(app.includes(token), token);
});

test("新手引导接线：渲染/跳过/Esc/设置重看/空书架按钮", () => {
  const app = read("app.js"), html = read("index.html"), sw = read("sw.js");
  for (const token of ["renderOnboarding", "dismissOnboarding", "btnReviewOnboarding", "btnEmptyAi", "btnEmptyImport", "shouldShowOnboarding"])
    assert.ok(app.includes(token), token);
  assert.ok(html.includes("onboarding-tools.js"));
  assert.ok(sw.includes("onboarding-tools.js") && sw.includes("v63"));
});
