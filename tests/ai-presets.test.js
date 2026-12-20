"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  AI_PROVIDER_PRESETS, classifyAiError, buildAiTestRequest,
} = require("../ai-tools.js");

/* ---------- AI_PROVIDER_PRESETS ---------- */

test("预置含五家免费接口，id 唯一且字段齐全", () => {
  assert.equal(AI_PROVIDER_PRESETS.length, 5);
  assert.deepEqual(
    AI_PROVIDER_PRESETS.map(p => p.id),
    ["zhipu-glm", "nvidia-nim", "google-gemini", "groq", "openrouter-free"]);
  for (const p of AI_PROVIDER_PRESETS) {
    assert.ok(p.name && p.baseUrl && p.model && p.keyUrl && p.note, p.id);
    assert.ok(Array.isArray(p.models) && p.models.length > 0, p.id);
    assert.equal(p.model, p.models[0], p.id + " 默认模型应为 models[0]");
    assert.equal(new Set(p.models).size, p.models.length, p.id + " 模型不重复");
    for (const m of p.models) assert.ok(typeof m === "string" && m.trim(), p.id);
  }
  assert.ok(Object.isFrozen(AI_PROVIDER_PRESETS));
  for (const p of AI_PROVIDER_PRESETS) {
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.models), p.id);
  }
});

test("预置地址与模型与约定一致（https、申请链接、免费说明）", () => {
  const byId = Object.fromEntries(AI_PROVIDER_PRESETS.map(p => [p.id, p]));
  assert.equal(byId["zhipu-glm"].baseUrl, "https://open.bigmodel.cn/api/paas/v4");
  assert.deepEqual(byId["zhipu-glm"].models, ["GLM-4.7-Flash", "GLM-4-Flash"]);
  assert.equal(byId["zhipu-glm"].keyUrl, "https://open.bigmodel.cn/usercenter/apikeys");

  assert.equal(byId["nvidia-nim"].baseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(byId["nvidia-nim"].model, "meta/llama-3.3-70b-instruct");
  assert.equal(byId["nvidia-nim"].keyUrl, "https://build.nvidia.com/");

  assert.equal(byId["google-gemini"].baseUrl,
    "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(byId["google-gemini"].model, "gemini-2.5-flash");
  assert.equal(byId["google-gemini"].keyUrl, "https://aistudio.google.com/apikey");

  assert.equal(byId["groq"].baseUrl, "https://api.groq.com/openai/v1");
  assert.equal(byId["groq"].model, "llama-3.3-70b-versatile");
  assert.equal(byId["groq"].keyUrl, "https://console.groq.com/keys");

  assert.equal(byId["openrouter-free"].baseUrl, "https://openrouter.ai/api/v1");
  assert.ok(byId["openrouter-free"].models.includes("deepseek/deepseek-chat-v3-0324:free"));
  assert.ok(byId["openrouter-free"].models.includes("openrouter/free"));
  assert.equal(byId["openrouter-free"].keyUrl, "https://openrouter.ai/keys");

  for (const p of AI_PROVIDER_PRESETS) {
    assert.ok(p.baseUrl.startsWith("https://"), p.id);
    assert.ok(p.keyUrl.startsWith("https://"), p.id);
    assert.ok(!p.baseUrl.endsWith("/"), p.id + " baseUrl 不带尾斜杠");
    assert.ok(p.note.includes("免费"), p.id + " note 说明免费情况");
    assert.ok(p.note.includes("以官网为准"), p.id + " note 措辞保守");
  }
});

test("预置不含任何疑似真实 API Key", () => {
  const serialized = JSON.stringify(AI_PROVIDER_PRESETS);
  const suspicious = [
    /sk-[A-Za-z0-9_-]{16,}/, // OpenAI / OpenRouter 式
    /nvapi-[A-Za-z0-9_-]{8,}/, // NVIDIA
    /AIza[A-Za-z0-9_-]{8,}/, // Google
    /gsk_[A-Za-z0-9_-]{8,}/, // Groq
    /Bearer\s+\S+/i,
    /api[_-]?key\s*[:=]\s*\S+/i,
  ];
  for (const re of suspicious) assert.ok(!re.test(serialized), String(re));
  for (const p of AI_PROVIDER_PRESETS) {
    assert.ok(!("apiKey" in p) && !("key" in p) && !("token" in p), p.id);
  }
});

/* ---------- classifyAiError ---------- */

test("classifyAiError 按状态码分类并给中文建议", () => {
  const cases = [
    [{ status: 401, message: "Unauthorized" }, "auth", "Key"],
    [{ status: 403, message: "Forbidden" }, "auth", "Key"],
    [{ status: 429, message: "Too Many Requests" }, "rate_limit", "限流"],
    [{ status: 404, message: "Not Found" }, "not_found", "模型"],
    [{ status: 500, message: "Internal Server Error" }, "server", "服务商"],
    [{ status: 503, message: "Service Unavailable" }, "server", "服务商"],
    [{ status: 400, message: "Bad Request" }, "bad_request", "请求"],
    [{ status: 418, message: "teapot" }, "unknown", "失败"],
  ];
  for (const [input, code, keyword] of cases) {
    const r = classifyAiError(input);
    assert.equal(r.code, code, JSON.stringify(input));
    assert.equal(r.status, input.status);
    assert.ok(r.title && r.message && r.suggestion, code);
    assert.ok((r.title + r.message).includes(keyword), code + " 应提到「" + keyword + "」");
    assert.ok(/[一-鿿]/.test(r.suggestion), code + " 建议应为中文");
  }
  assert.equal(classifyAiError({ status: 429 }).retryable, true);
  assert.equal(classifyAiError({ status: 500 }).retryable, true);
  assert.equal(classifyAiError({ status: 401 }).retryable, false);
});

test("classifyAiError 识别网络 / CORS 失败", () => {
  for (const input of [
    { message: "Failed to fetch" },
    new TypeError("Failed to fetch"),
    { name: "TypeError", message: "NetworkError when attempting to fetch resource" },
    "Load failed",
  ]) {
    const r = classifyAiError(input);
    assert.equal(r.code, "network", String(input && input.message || input));
    assert.equal(r.status, null);
    assert.ok(r.message.includes("CORS"));
    assert.equal(r.retryable, true);
  }
});

test("classifyAiError 无状态码时按原文兜底分类，空输入不崩", () => {
  assert.equal(classifyAiError({ message: "Invalid API key provided" }).code, "auth");
  assert.equal(classifyAiError({ message: "Rate limit reached" }).code, "rate_limit");
  assert.equal(classifyAiError({ message: "The model `x` does not exist" }).code, "not_found");
  assert.equal(classifyAiError({ message: "request timed out" }).code, "timeout");
  for (const input of [null, undefined, {}, { status: "abc", message: "" }]) {
    const r = classifyAiError(input);
    assert.equal(r.code, "unknown");
    assert.ok(r.message && r.suggestion);
  }
});

test("classifyAiError 的 detail 打码疑似 Key 并截断", () => {
  const fakeKey = "sk-" + "a".repeat(24);
  const r = classifyAiError({ status: 401, message: "bad key " + fakeKey + " Bearer " + fakeKey });
  assert.ok(!r.detail.includes(fakeKey));
  assert.ok(r.detail.includes("***"));
  const long = classifyAiError({ status: 500, message: "x".repeat(500) });
  assert.ok(long.detail.length <= 200);
});

/* ---------- buildAiTestRequest ---------- */

test("buildAiTestRequest 构造最小 chat/completions 请求", () => {
  const { url, options } = buildAiTestRequest({
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
    apiKey: "test-key",
  });
  assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["Content-Type"], "application/json");
  assert.equal(options.headers.Authorization, "Bearer test-key");
  const body = JSON.parse(options.body);
  assert.equal(body.model, "llama-3.3-70b-versatile");
  assert.deepEqual(body.messages, [{ role: "user", content: "ping" }]);
  assert.ok(body.max_tokens > 0 && body.max_tokens <= 16);
  assert.equal(body.stream, false);
});

test("buildAiTestRequest 处理尾斜杠、已含 completions、无 Key、空白", () => {
  assert.equal(
    buildAiTestRequest({ baseUrl: "https://x.example/v1///", model: " m " }).url,
    "https://x.example/v1/chat/completions");
  assert.equal(
    buildAiTestRequest({ baseUrl: "https://x.example/v1/chat/completions", model: "m" }).url,
    "https://x.example/v1/chat/completions");
  const noKey = buildAiTestRequest({ baseUrl: "https://x.example/v1", model: "m", apiKey: "  " });
  assert.ok(!("Authorization" in noKey.options.headers));
  assert.equal(JSON.parse(noKey.options.body).model, "m");
});

test("buildAiTestRequest 缺地址或模型名时抛中文错误", () => {
  assert.throws(() => buildAiTestRequest({ model: "m" }), /Base URL/);
  assert.throws(() => buildAiTestRequest({ baseUrl: "https://x.example/v1" }), /模型名/);
  assert.throws(() => buildAiTestRequest(null), /Base URL/);
});

test("每个预置都能直接构造测试请求", () => {
  for (const p of AI_PROVIDER_PRESETS) {
    const { url, options } = buildAiTestRequest({
      baseUrl: p.baseUrl, model: p.model, apiKey: "test-key",
    });
    assert.equal(url, p.baseUrl + "/chat/completions", p.id);
    assert.equal(JSON.parse(options.body).model, p.model, p.id);
  }
});
