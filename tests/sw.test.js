"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

/* sw.js 是 Service Worker 脚本（无导出），用 vm 在 mock 环境里加载：
   mock self（addEventListener/location/skipWaiting/clients）、caches、fetch、Response。
   浏览器行为不变，测试只观察事件处理结果。 */

const ORIGIN = "https://example.com";
const SW_SOURCE = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

// 缓存 key 归一：相对资源 "./app.js" 与绝对请求 URL 都归到 pathname，模拟浏览器 Cache 的 URL 解析
function cacheKeyOf(requestOrUrl) {
  const url = typeof requestOrUrl === "string" ? requestOrUrl : requestOrUrl.url;
  return new URL(url, ORIGIN + "/").pathname;
}

function mockResponse(body, { ok = true, status = ok ? 200 : 404 } = {}) {
  return {
    body, ok, status, type: "basic",
    clone() { return mockResponse(body, { ok, status }); }
  };
}

function createHarness(fetchImpl) {
  const handlers = {};
  const stores = new Map(); // cacheName -> Map(pathname -> response)
  const calls = { fetch: [], addAll: [], put: [], skipWaiting: 0, claim: 0 };

  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async addAll(assets) {
          calls.addAll.push([...assets]);
          for (const asset of assets) store.set(cacheKeyOf(asset), mockResponse("cached:" + asset));
        },
        async put(request, response) {
          calls.put.push(cacheKeyOf(request));
          store.set(cacheKeyOf(request), response);
        },
        async match(request) { return store.get(cacheKeyOf(request)); }
      };
    },
    async match(request) {
      for (const store of stores.values()) {
        const hit = store.get(cacheKeyOf(request));
        if (hit) return hit;
      }
      return undefined;
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); }
  };

  const self = {
    location: { origin: ORIGIN },
    addEventListener(type, handler) { handlers[type] = handler; },
    skipWaiting() { calls.skipWaiting++; return Promise.resolve(); },
    clients: { claim() { calls.claim++; return Promise.resolve(); } }
  };

  const fetchMock = async request => {
    calls.fetch.push(typeof request === "string" ? request : request.url);
    if (!fetchImpl) throw new Error("network down");
    return fetchImpl(request);
  };

  class MockResponse {
    static error() { return { body: null, ok: false, status: 0, type: "error" }; }
  }

  const sandbox = { self, caches, fetch: fetchMock, Response: MockResponse, URL, console };
  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox, { filename: "sw.js" });

  // 触发 install/activate，返回 waitUntil 的 promise
  function lifecycle(type) {
    let waited = null;
    handlers[type]({ waitUntil(p) { waited = p; } });
    return waited;
  }
  // 触发 fetch，返回 { responded, response }（responded=false 表示 passthrough 不拦截）
  function fetchEvent(request) {
    let responded = false;
    let responsePromise = null;
    handlers.fetch({
      request,
      respondWith(p) { responded = true; responsePromise = Promise.resolve(p); }
    });
    return { responded, response: responsePromise };
  }
  const req = (urlPath, opts = {}) => ({
    method: opts.method || "GET",
    mode: opts.mode || "cors",
    url: urlPath.startsWith("http") ? urlPath : ORIGIN + urlPath
  });
  // 等 sw 里 fire-and-forget 的 caches.open().then(put) 落地
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

  return { handlers, stores, calls, caches, lifecycle, fetchEvent, req, flush };
}

test("sw 注册 install/activate/fetch 三个事件", () => {
  const h = createHarness();
  assert.equal(typeof h.handlers.install, "function");
  assert.equal(typeof h.handlers.activate, "function");
  assert.equal(typeof h.handlers.fetch, "function");
});

test("install 缓存全部 ASSETS 并 skipWaiting", async () => {
  const h = createHarness();
  await h.lifecycle("install");
  assert.equal(h.calls.skipWaiting, 1);
  assert.equal(h.calls.addAll.length, 1);
  const assets = h.calls.addAll[0];
  for (const must of ["./", "./index.html", "./styles.css", "./core.js", "./app.js", "./manifest.webmanifest", "./icon.svg"]) {
    assert.ok(assets.includes(must), "ASSETS 应包含 " + must);
  }
  assert.equal(h.stores.size, 1);
  const [cacheName] = [...h.stores.keys()];
  assert.match(cacheName, /^mojian-novel-writer-v\d+$/);
  const store = h.stores.get(cacheName);
  assert.equal(store.size, assets.length, "每个 ASSET 都应进缓存");
  assert.equal(store.get("/index.html").body, "cached:./index.html");
});

test("activate 清除旧缓存、保留当前缓存并 clients.claim", async () => {
  const h = createHarness();
  await h.lifecycle("install");
  const [current] = [...h.stores.keys()];
  // 预置两个旧版本缓存
  await h.caches.open("mojian-novel-writer-v1");
  await h.caches.open("someone-elses-cache");
  await h.lifecycle("activate");
  assert.deepEqual(await h.caches.keys(), [current]);
  assert.equal(h.calls.claim, 1);
});

test("同源 GET cache-first：命中缓存不走网络", async () => {
  const h = createHarness(() => mockResponse("network"));
  await h.lifecycle("install");
  const { responded, response } = h.fetchEvent(h.req("/app.js"));
  assert.equal(responded, true);
  const res = await response;
  assert.equal(res.body, "cached:./app.js");
  assert.deepEqual(h.calls.fetch, [], "缓存命中时不应 fetch");
});

test("同源 GET 未命中：走网络并缓存成功响应，二次请求命中缓存", async () => {
  const h = createHarness(() => mockResponse("fresh-data"));
  await h.lifecycle("install");
  const first = h.fetchEvent(h.req("/extra.json"));
  assert.equal(first.responded, true);
  assert.equal((await first.response).body, "fresh-data");
  await h.flush();
  assert.deepEqual(h.calls.put, ["/extra.json"]);

  const second = h.fetchEvent(h.req("/extra.json"));
  assert.equal((await second.response).body, "fresh-data");
  assert.equal(h.calls.fetch.length, 1, "第二次应命中缓存、不再 fetch");
});

test("只缓存成功响应：404 响应原样返回但不进缓存", async () => {
  const h = createHarness(() => mockResponse("not found", { ok: false, status: 404 }));
  await h.lifecycle("install");
  const { response } = h.fetchEvent(h.req("/missing.json"));
  const res = await response;
  assert.equal(res.status, 404);
  assert.equal(res.body, "not found");
  await h.flush();
  assert.deepEqual(h.calls.put, [], "失败响应不应写入缓存");
  assert.equal(await h.caches.match(h.req("/missing.json")), undefined);
});

test("跨域 GET 不拦截：直走网络、不缓存（WebDAV 同步包不被旧缓存顶替）", async () => {
  const h = createHarness(() => mockResponse("dav"));
  await h.lifecycle("install");
  const { responded } = h.fetchEvent(h.req("https://dav.example.net/sync.json"));
  assert.equal(responded, false, "跨域 GET 应 passthrough（不 respondWith）");
  assert.deepEqual(h.calls.fetch, [], "SW 不应代发跨域请求");
  await h.flush();
  assert.deepEqual(h.calls.put, []);
});

test("POST 不拦截：passthrough", async () => {
  const h = createHarness(() => mockResponse("posted"));
  await h.lifecycle("install");
  for (const method of ["POST", "PUT", "DELETE"]) {
    const { responded } = h.fetchEvent(h.req("/api", { method }));
    assert.equal(responded, false, method + " 应 passthrough");
  }
  assert.deepEqual(h.calls.fetch, []);
});

test("离线导航兜底 index.html", async () => {
  const h = createHarness(null); // fetch 全部抛错 = 离线
  await h.lifecycle("install");
  const { responded, response } = h.fetchEvent(h.req("/some/deep/route", { mode: "navigate" }));
  assert.equal(responded, true);
  const res = await response;
  assert.equal(res.body, "cached:./index.html", "离线导航应回退到缓存的 index.html");
});

test("离线非导航请求返回 Response.error，不拿 index.html 冒充", async () => {
  const h = createHarness(null);
  await h.lifecycle("install");
  const { response } = h.fetchEvent(h.req("/extra.json", { mode: "cors" }));
  const res = await response;
  assert.equal(res.type, "error");
  assert.equal(res.ok, false);
});
