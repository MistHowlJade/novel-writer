"use strict";
/*
 * WebDAV 真实协议往返测试（本地服务，非第三方服务器）。
 *
 * 用 Node http 起一个最小但语义真实的 WebDAV 服务：
 * PUT / GET / HEAD / PROPFIND / MKCOL / OPTIONS + Basic Auth + CORS 头，
 * 父目录不存在 PUT 返回 409、已存在 MKCOL 返回 405、未授权 401 带
 * WWW-Authenticate、OPTIONS 预检不要求凭据（与浏览器跨域行为一致）。
 * 客户端严格按 app.js 同步中心的方式发请求：webdavRequestPlan 生成
 * method/url/headers/body，调用方在内存中注入 Authorization（Basic base64），
 * 然后用真实 fetch 往返。凭据为测试专用假账号，不含任何真实账号密码。
 *
 * 自包含：随机端口（listen 0）、每测试独立服务与存储、t.after 关闭服务
 * 并断开 keep-alive 连接，npm test 全量跑不会挂起。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const {
  buildSyncPayload, parseSyncPayload, compareSync, mergeStates, webdavRequestPlan,
  computeChecksum,
} = require("../sync-tools.js");

const USER = "mojian-test-user";
const PASS = "test-only-password-not-real";
const API_KEY = "sk-test-SECRET-do-not-leak-99999";
const NOW = Date.UTC(2026, 11, 19, 0, 0, 0);
const sha256 = buf => crypto.createHash("sha256").update(buf).digest("hex");

/* ================================================================
 * 本地 WebDAV 服务
 * ================================================================ */

function xmlEscape(s) {
  return String(s).replace(/[<>&'"]/g, c =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
}

async function startWebdav(t) {
  const files = new Map();       // path -> Buffer
  const dirs = new Set(["/"]);   // 已存在目录（无尾斜杠，根为 "/"）
  const requests = [];           // 请求日志，供断言协议细节
  const expectedAuth = "Basic " + Buffer.from(`${USER}:${PASS}`, "utf8").toString("base64");

  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
    requests.push({
      method: req.method, path,
      hasAuth: !!req.headers.authorization,
      contentType: req.headers["content-type"] || null,
      syncVersion: req.headers["x-mojian-sync-version"] || null,
    });
    // CORS：与真实跨域 WebDAV 一致，预检 OPTIONS 不带凭据也必须放行
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, HEAD, PROPFIND, MKCOL, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Mojian-Sync-Version, Depth");
    res.setHeader("DAV", "1");

    if (req.method === "OPTIONS") {
      res.writeHead(204, { Allow: "GET, PUT, HEAD, PROPFIND, MKCOL, OPTIONS" });
      return res.end();
    }
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="mojian-test"' });
      return res.end("unauthorized");
    }

    const parentOf = p => p.slice(0, p.lastIndexOf("/")) || "/";
    const etagOf = buf => `"${sha256(buf)}"`;

    if (req.method === "MKCOL") {
      if (dirs.has(path) || files.has(path)) { res.writeHead(405); return res.end(); }
      if (!dirs.has(parentOf(path))) { res.writeHead(409); return res.end(); }
      dirs.add(path);
      res.writeHead(201);
      return res.end();
    }
    if (req.method === "PUT") {
      if (!dirs.has(parentOf(path))) { res.writeHead(409); return res.end("parent missing"); }
      const chunks = [];
      req.on("data", c => chunks.push(c));
      req.on("end", () => {
        const existed = files.has(path);
        const body = Buffer.concat(chunks);
        files.set(path, body);
        res.writeHead(existed ? 204 : 201, { ETag: etagOf(body) });
        res.end();
      });
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const body = files.get(path);
      if (!body) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": body.length,
        ETag: etagOf(body),
      });
      return res.end(req.method === "HEAD" ? undefined : body);
    }
    if (req.method === "PROPFIND") {
      const depth = req.headers.depth || "1";
      const isDir = dirs.has(path);
      const body = files.get(path);
      if (!isDir && !body) { res.writeHead(404); return res.end(); }
      const entries = [{ href: isDir && path !== "/" ? path + "/" : path, dir: isDir, size: body ? body.length : null }];
      if (isDir && depth !== "0") {
        for (const d of dirs) if (d !== path && parentOf(d) === path) entries.push({ href: d + "/", dir: true, size: null });
        for (const [f, buf] of files) if (parentOf(f) === path) entries.push({ href: f, dir: false, size: buf.length });
      }
      const xml = `<?xml version="1.0" encoding="utf-8"?>` +
        `<d:multistatus xmlns:d="DAV:">` + entries.map(e =>
          `<d:response><d:href>${xmlEscape(encodeURI(e.href))}</d:href><d:propstat><d:prop>` +
          `<d:resourcetype>${e.dir ? "<d:collection/>" : ""}</d:resourcetype>` +
          (e.size != null ? `<d:getcontentlength>${e.size}</d:getcontentlength>` : "") +
          `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join("") +
        `</d:multistatus>`;
      res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8" });
      return res.end(xml);
    }
    res.writeHead(405, { Allow: "GET, PUT, HEAD, PROPFIND, MKCOL, OPTIONS" });
    res.end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  t.after(close);
  return { base, files, dirs, requests, close };
}

/* ================================================================
 * 客户端：与 app.js webdavFetch 完全同构
 * （plan 生成请求描述，密码只在内存中拼 Authorization 头）
 * ================================================================ */

function authHeader(username, password) {
  return "Basic " + Buffer.from(`${username}:${password}`, "utf8").toString("base64");
}

async function davFetch(url, { username = USER, password = PASS, method, payload = null } = {}) {
  const plan = webdavRequestPlan({ url, username, method }, payload);
  const headers = { ...plan.headers };
  if (username || password) headers.Authorization = authHeader(username, password);
  const res = await fetch(plan.url, {
    method: plan.method,
    headers,
    body: plan.body || undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { plan, res };
}

async function rawFetch(url, { method, password = PASS, headers = {}, body } = {}) {
  return fetch(url, {
    method,
    headers: { Authorization: authHeader(USER, password), ...headers },
    body,
    signal: AbortSignal.timeout(15000),
  });
}

function novel(id, updatedAt, content, title) {
  return {
    id, title: title || ("书" + id), author: "测试作者", updatedAt,
    chapters: [{ id: id + "-c1", title: "第一章", content, updatedAt }],
  };
}

function deviceState(overrides = {}) {
  return {
    novels: [
      novel("n1", 1000, "雾起时，守灯人推开门。📚"),
      novel("n2", 1000, "山外有山。"),
    ],
    daily: { "2026-12-19": 2000 },
    settings: { theme: "paper", fontSize: 19, webdavUrl: "", webdavUsername: USER },
    ai: { baseUrl: "https://api.example.com/v1", model: "m1", apiKey: API_KEY },
    inbox: [{ id: "in1", text: "灵感：雾港的钟", createdAt: 500 }],
    ...overrides,
  };
}

/* ================================================================
 * 1. 首次上传 → 另一设备下载恢复（含凭据不进包/不进服务器文件）
 * ================================================================ */

test("WebDAV 往返：首次上传 201，另一设备下载 parse+merge 完整恢复", async t => {
  const dav = await startWebdav(t);
  const dirUrl = `${dav.base}/dav/`;
  await rawFetch(`${dav.base}/dav`, { method: "MKCOL" }).then(r => assert.equal(r.status, 201));

  // 远端尚无文件：GET 404（app.js 对此给「请先在另一台设备上传」提示）
  const missing = await davFetch(dirUrl, { method: "GET" });
  assert.equal(missing.res.status, 404);
  await missing.res.text();

  // 设备 A：state 里故意混入各类凭据，同步包与服务器文件都不得出现
  const stateA = deviceState();
  stateA.settings.webdavPassword = PASS;
  stateA.settings.webdavUrl = `http://${USER}:${PASS}@127.0.0.1/dav/?token=${PASS}`;
  stateA.ai.baseUrl = `https://user:${PASS}@api.example.com/v1?api_key=${API_KEY}`;
  stateA.novels[0].authToken = "leak-auth-token";
  stateA.novels[0].chapters[0].secretKey = "leak-secret-key";
  const payloadA = buildSyncPayload(stateA, "设备A", NOW);
  const payloadText = JSON.stringify(payloadA);
  for (const secret of [API_KEY, PASS, "leak-auth-token", "leak-secret-key", "apiKey", "webdavPassword"]) {
    assert.ok(!payloadText.includes(secret), `同步包不得包含 ${secret}`);
  }
  // 正常业务字段不误伤：author / tokenCount 不是凭据
  assert.equal(payloadA.data.novels[0].author, "测试作者");

  const up = await davFetch(dirUrl, { method: "PUT", payload: payloadA });
  assert.equal(up.res.status, 201);
  assert.ok(up.res.headers.get("etag"));
  await up.res.text();
  assert.equal(up.plan.url, `${dav.base}/dav/mojian-sync.json`);
  // 服务器实际收到的请求：带 Authorization、JSON 类型、同步版本头
  const putReq = dav.requests.find(r => r.method === "PUT");
  assert.equal(putReq.hasAuth, true);
  assert.match(putReq.contentType, /application\/json/);
  assert.equal(putReq.syncVersion, "1");
  // 服务器落盘字节同样不含任何凭据，且 plan 对象本身不含密码
  const stored = dav.files.get("/dav/mojian-sync.json").toString("utf8");
  for (const secret of [API_KEY, PASS, "leak-auth-token", "leak-secret-key"]) {
    assert.ok(!stored.includes(secret), `服务器文件不得包含 ${secret}`);
  }
  assert.ok(!JSON.stringify(up.plan).includes(PASS), "请求计划不得包含密码");

  // 设备 B：独立空 state + 自己的 apiKey，下载后判定应为 remote-newer
  const stateB = deviceState({
    novels: [], daily: {}, settings: {}, inbox: [],
    ai: { baseUrl: "", model: "", apiKey: "sk-device-b-own-key" },
  });
  const down = await davFetch(dirUrl, { method: "GET" });
  assert.equal(down.res.status, 200);
  assert.match(down.res.headers.get("content-type"), /application\/json/);
  const parsed = parseSyncPayload(await down.res.text());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.payload.meta.deviceName, "设备A");

  const verdict = compareSync(stateB, parsed);
  assert.equal(verdict.status, "remote-newer");
  assert.equal(verdict.action, "pull");
  assert.deepEqual(verdict.details.onlyRemote.sort(), ["n1", "n2"]);

  const { state: merged, report } = mergeStates(stateB, parsed, "newer-wins");
  assert.equal(report.added, 2);
  assert.deepEqual(merged.novels, payloadA.data.novels);
  assert.deepEqual(merged.inbox, payloadA.data.inbox);
  assert.equal(merged.daily["2026-12-19"], 2000);
  assert.equal(merged.settings.theme, "paper");
  // B 自己的 apiKey 原样保留；A 的 baseUrl 已剔除内嵌凭据后才补进来
  assert.equal(merged.ai.apiKey, "sk-device-b-own-key");
  assert.ok(!merged.ai.baseUrl.includes(PASS) && !merged.ai.baseUrl.includes(API_KEY));
  assert.ok(!JSON.stringify(merged.settings).includes(PASS));

  // 覆盖上传：再次 PUT 同路径返回 204，ETag 变化，GET 拿到新版
  const etag1 = down.res.headers.get("etag");
  stateA.novels[0] = novel("n1", 2000, "第二版正文");
  const up2 = await davFetch(dirUrl, {
    method: "PUT", payload: buildSyncPayload(stateA, "设备A", NOW + 1000),
  });
  assert.equal(up2.res.status, 204);
  assert.notEqual(up2.res.headers.get("etag"), etag1);
  await up2.res.text();
  const down2 = await davFetch(dirUrl, { method: "GET" });
  const parsed2 = parseSyncPayload(await down2.res.text());
  assert.equal(parsed2.payload.data.novels[0].chapters[0].content, "第二版正文");
});

/* ================================================================
 * 2. 双端改同一章的冲突合并（compareSync / mergeStates 语义）
 * ================================================================ */

test("WebDAV 冲突：双端同时改同一章 → conflict，keep-both 两份都保留", async t => {
  const dav = await startWebdav(t);
  const dirUrl = `${dav.base}/`;
  const base = deviceState();
  await davFetch(dirUrl, { method: "PUT", payload: buildSyncPayload(base, "设备A", NOW) })
    .then(({ res }) => res.text());

  // 设备 B 先下载底稿
  const downB = await davFetch(dirUrl, { method: "GET" });
  const stateB = mergeStates(deviceState({ novels: [], inbox: [] }),
    parseSyncPayload(await downB.res.text()), "newer-wins").state;

  // A、B 同时改同一章（updatedAt 相同，模拟两边时钟接近的并发编辑）
  const stateA = deviceState();
  stateA.novels[0] = novel("n1", 2000, "甲端改写的正文");
  stateB.novels[0] = novel("n1", 2000, "乙端改写的正文");
  const up = await davFetch(dirUrl, {
    method: "PUT", payload: buildSyncPayload(stateA, "设备A", NOW + 5000),
  });
  assert.equal(up.res.status, 204);
  await up.res.text();

  const down = await davFetch(dirUrl, { method: "GET" });
  const parsed = parseSyncPayload(await down.res.text());
  assert.equal(parsed.ok, true);
  // 作品时间集合相同但内容不同 → 无法自动判定新旧，必须人工合并
  const verdict = compareSync(stateB, parsed);
  assert.equal(verdict.status, "conflict");
  assert.equal(verdict.action, "manual-merge");

  // keep-both：本地原稿不动，远端版另存同步副本，两份正文都在
  const kept = mergeStates(stateB, parsed, "keep-both");
  assert.equal(kept.report.conflicts, 1);
  assert.deepEqual(kept.report.conflictIds, ["n1"]);
  const contents = kept.state.novels.map(n => n.chapters[0].content);
  assert.ok(contents.includes("甲端改写的正文") && contents.includes("乙端改写的正文"));
  const copy = kept.state.novels.find(n => n.id === "n1-sync-copy");
  assert.ok(copy && copy.title.endsWith("（同步副本）"));

  // newer-wins：同刻冲突保留本地并报告冲突，绝不静默覆盖
  const newer = mergeStates(stateB, parsed, "newer-wins");
  assert.equal(newer.report.conflicts, 1);
  assert.equal(newer.state.novels.find(n => n.id === "n1").chapters[0].content, "乙端改写的正文");
});

test("WebDAV 冲突：两边各改一部 → conflict；单边更新 → remote-newer 直接拉取", async t => {
  const dav = await startWebdav(t);
  const dirUrl = `${dav.base}/`;
  // A 改 n1（新），B 改 n2（新）：各有领先
  const stateA = deviceState();
  stateA.novels[0] = novel("n1", 3000, "甲改第一部");
  const stateB = deviceState();
  stateB.novels[1] = novel("n2", 3000, "乙改第二部");
  await davFetch(dirUrl, { method: "PUT", payload: buildSyncPayload(stateA, "设备A", NOW) })
    .then(({ res }) => res.text());

  const down = await davFetch(dirUrl, { method: "GET" });
  const parsed = parseSyncPayload(await down.res.text());
  const verdict = compareSync(stateB, parsed);
  assert.equal(verdict.status, "conflict");
  assert.deepEqual(verdict.details.localAhead, ["n2"]);
  assert.deepEqual(verdict.details.remoteAhead, ["n1"]);

  // 单边更新：B 停在底稿，A 更新后上传，B 应判定 remote-newer 并顺利拉取
  const stateBold = deviceState();
  const verdict2 = compareSync(stateBold, parsed);
  assert.equal(verdict2.status, "remote-newer");
  const { state: merged, report } = mergeStates(stateBold, parsed, "newer-wins");
  assert.deepEqual(report.updatedIds, ["n1"]);
  assert.equal(merged.novels.find(n => n.id === "n1").chapters[0].content, "甲改第一部");
  assert.equal(report.conflicts, 0);
});

/* ================================================================
 * 3. 密码错误 401 / 服务器不可达 / 损坏 payload
 * ================================================================ */

test("WebDAV 鉴权：密码错误与无凭据均 401，文件不被改动，正确密码仍可用", async t => {
  const dav = await startWebdav(t);
  const dirUrl = `${dav.base}/`;
  const payload = buildSyncPayload(deviceState(), "设备A", NOW);
  await davFetch(dirUrl, { method: "PUT", payload }).then(({ res }) => res.text());
  const before = dav.files.get("/mojian-sync.json");

  const badPut = await davFetch(dirUrl, {
    method: "PUT", password: "wrong-password",
    payload: buildSyncPayload(deviceState({ novels: [] }), "冒充者", NOW + 1),
  });
  assert.equal(badPut.res.status, 401);
  assert.match(badPut.res.headers.get("www-authenticate") || "", /Basic/);
  await badPut.res.text();
  assert.equal(dav.files.get("/mojian-sync.json"), before, "401 时服务器文件不得被覆盖");

  const badGet = await davFetch(dirUrl, { method: "GET", password: "wrong-password" });
  assert.equal(badGet.res.status, 401);
  await badGet.res.text();

  const noAuth = await fetch(`${dav.base}/mojian-sync.json`, { signal: AbortSignal.timeout(15000) });
  assert.equal(noAuth.status, 401);
  await noAuth.text();

  const ok = await davFetch(dirUrl, { method: "GET" });
  assert.equal(ok.res.status, 200);
  assert.equal(parseSyncPayload(await ok.res.text()).ok, true);
});

test("WebDAV 不可达：连已关闭端口的 fetch 拒绝可捕获（不挂起）", async t => {
  const dav = await startWebdav(t);
  const url = `${dav.base}/`;
  await dav.close(); // 端口随即关闭，模拟服务器下线/地址错误
  await assert.rejects(
    davFetch(url, { method: "GET" }),
    err => err instanceof TypeError || /fetch failed|ECONNREFUSED/i.test(String(err && err.message) + String(err && err.cause && err.cause.code)),
  );
  await assert.rejects(
    davFetch(url, { method: "PUT", payload: buildSyncPayload(deviceState(), "设备A", NOW) }),
  );
});

test("WebDAV 损坏数据：服务器上是垃圾/被篡改内容时 parse 明确拒绝", async t => {
  const dav = await startWebdav(t);
  const dirUrl = `${dav.base}/`;
  // 直接往服务器写垃圾（模拟其他工具误写/传输损坏）
  await rawFetch(`${dav.base}/mojian-sync.json`, { method: "PUT", body: "{不是JSON" })
    .then(r => r.text());
  let down = await davFetch(dirUrl, { method: "GET" });
  assert.equal(down.res.status, 200);
  let parsed = parseSyncPayload(await down.res.text());
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /JSON|损坏/);

  // 合法 JSON 但正文被改：checksum 检出
  const payload = buildSyncPayload(deviceState(), "设备A", NOW);
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.data.novels[0].chapters[0].content = "被篡改";
  await rawFetch(`${dav.base}/mojian-sync.json`, { method: "PUT", body: JSON.stringify(tampered) })
    .then(r => r.text());
  down = await davFetch(dirUrl, { method: "GET" });
  parsed = parseSyncPayload(await down.res.text());
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /校验和/);
});

/* ================================================================
 * 4. 协议面：MKCOL / 409 / HEAD / PROPFIND / OPTIONS(CORS 预检)
 * ================================================================ */

test("WebDAV 协议面：MKCOL 建目录、父目录缺失 409、HEAD、PROPFIND、CORS 预检", async t => {
  const dav = await startWebdav(t);

  // 父目录不存在时 PUT → 409（app.js 据此提示先建目录；plan 本身不发 MKCOL）
  const orphan = await davFetch(`${dav.base}/no-such-dir/`, {
    method: "PUT", payload: buildSyncPayload(deviceState(), "设备A", NOW),
  });
  assert.equal(orphan.res.status, 409);
  await orphan.res.text();

  // MKCOL：新建 201、重复 405、父目录缺失 409
  assert.equal(await rawFetch(`${dav.base}/books`, { method: "MKCOL" }).then(r => r.text().then(() => r.status)), 201);
  assert.equal(await rawFetch(`${dav.base}/books`, { method: "MKCOL" }).then(r => r.text().then(() => r.status)), 405);
  assert.equal(await rawFetch(`${dav.base}/a/b`, { method: "MKCOL" }).then(r => r.text().then(() => r.status)), 409);

  const up = await davFetch(`${dav.base}/books/`, {
    method: "PUT", payload: buildSyncPayload(deviceState(), "设备A", NOW),
  });
  assert.equal(up.res.status, 201);
  await up.res.text();
  const storedSize = dav.files.get("/books/mojian-sync.json").length;

  // HEAD：只有头、无 body，长度与 ETag 与实际文件一致
  const head = await rawFetch(`${dav.base}/books/mojian-sync.json`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get("content-length")), storedSize);
  assert.ok(head.headers.get("etag"));
  assert.equal(await head.text(), "");

  // PROPFIND Depth:1 列目录：207 multistatus 含同步文件与长度；Depth:0 只含自身
  const prop = await rawFetch(`${dav.base}/books`, {
    method: "PROPFIND", headers: { Depth: "1", "Content-Type": "application/xml" },
  });
  assert.equal(prop.status, 207);
  const propXml = await prop.text();
  assert.match(propXml, /mojian-sync\.json/);
  assert.ok(propXml.includes(`<d:getcontentlength>${storedSize}</d:getcontentlength>`));
  const prop0 = await rawFetch(`${dav.base}/books`, { method: "PROPFIND", headers: { Depth: "0" } });
  assert.equal(prop0.status, 207);
  assert.ok(!(await prop0.text()).includes("mojian-sync.json"));
  const prop404 = await rawFetch(`${dav.base}/nope`, { method: "PROPFIND" });
  assert.equal(prop404.status, 404);
  await prop404.text();

  // CORS 预检：无凭据 OPTIONS 放行，且声明允许 Authorization 头与 PUT/GET
  const preflight = await fetch(`${dav.base}/books/mojian-sync.json`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://example.invalid",
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization,content-type",
    },
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /PUT/);
  assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);
  await preflight.text();
});

/* ================================================================
 * 5. 超大书架：200 章 / 百万字往返完整性
 * ================================================================ */

test("WebDAV 超大书架：200 章百万字上传下载字节与内容哈希完整", async t => {
  const dav = await startWebdav(t);
  // 确定性伪随机正文（LCG），每章 5000 字含换行，共约 100 万字
  const pool = "星渊雾港守灯人推开门潮汐钟声回响远山近水灯火人间岁月长河故人来信未拆封的梦与醒之间";
  let seed = 123456789;
  const randChar = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return pool[seed % pool.length];
  };
  const chapters = [];
  for (let i = 0; i < 200; i++) {
    let content = `第${i + 1}章\n`;
    for (let j = 0; j < 5000; j++) {
      content += randChar();
      if (j % 100 === 99) content += "\n";
    }
    chapters.push({ id: `c${i + 1}`, title: `第${i + 1}章`, content, updatedAt: 1000 + i });
  }
  const bigState = deviceState({
    novels: [{ id: "big", title: "百万字长篇", author: "测试作者", updatedAt: 9999, chapters }],
  });
  const expectedWords = chapters.reduce(
    (sum, c) => sum + c.content.replace(/\s/g, "").length, 0);
  assert.ok(expectedWords >= 1000000, `构造字数应达百万级，实际 ${expectedWords}`);
  const contentHash = list => {
    const h = crypto.createHash("sha256");
    for (const c of list) { h.update(String(c.content.length)); h.update(c.content); }
    return h.digest("hex");
  };
  const expectedHash = contentHash(chapters);

  const payload = buildSyncPayload(bigState, "设备A", NOW);
  assert.equal(payload.meta.totalWords, expectedWords);
  const up = await davFetch(`${dav.base}/`, { method: "PUT", payload });
  assert.equal(up.res.status, 201);
  await up.res.text();
  const uploadedBytes = Buffer.byteLength(up.plan.body, "utf8");
  assert.ok(uploadedBytes > 2500000, `上传体应为 MB 级，实际 ${uploadedBytes}`);
  assert.equal(dav.files.get("/mojian-sync.json").length, uploadedBytes);
  assert.equal(sha256(dav.files.get("/mojian-sync.json")), sha256(Buffer.from(up.plan.body, "utf8")));

  const down = await davFetch(`${dav.base}/`, { method: "GET" });
  assert.equal(down.res.status, 200);
  const downloaded = Buffer.from(await down.res.arrayBuffer());
  assert.equal(downloaded.length, uploadedBytes);
  assert.equal(sha256(downloaded), sha256(Buffer.from(up.plan.body, "utf8")));

  const parsed = parseSyncPayload(downloaded.toString("utf8"));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.payload.meta.totalWords, expectedWords);
  const { state: merged } = mergeStates(
    deviceState({ novels: [], inbox: [] }), parsed, "newer-wins");
  assert.equal(merged.novels[0].chapters.length, 200);
  assert.equal(contentHash(merged.novels[0].chapters), expectedHash);
});

/* ================================================================
 * 6. 审计修复回归（sync-tools.js）
 * ================================================================ */

test("回归：plan URL 剔除内嵌凭据、filename 不能 ../ 逃逸、config.password 被忽略", () => {
  const plan = webdavRequestPlan({
    url: `https://${USER}:${PASS}@dav.example.com/dav/?token=${PASS}&keep=1`,
    username: USER, password: PASS, filename: "../evil.json",
  }, buildSyncPayload(deviceState(), "设备A", NOW));
  assert.ok(!plan.url.includes(PASS));
  assert.ok(!plan.url.includes("@"));
  assert.ok(plan.url.includes("keep=1"), "无关查询参数保留");
  assert.equal(new URL(plan.url).pathname, "/dav/evil.json");
  assert.ok(plan.notes.some(n => n.includes("内嵌")));
  assert.ok(!JSON.stringify(plan).includes(PASS));
});

test("回归：字符串/脏对象 payload 的 body 清洗后可解析（checksum 重算）", () => {
  const dirty = buildSyncPayload(deviceState(), "设备A", NOW);
  dirty.data.ai.apiKey = API_KEY;
  dirty.meta.checksum = computeChecksum(dirty.data);
  for (const input of [dirty, JSON.stringify(dirty)]) {
    const plan = webdavRequestPlan(
      { url: "https://dav.example.com/dav", username: USER, method: "PUT" }, input);
    assert.ok(!plan.body.includes(API_KEY));
    assert.equal(parseSyncPayload(plan.body).ok, true, "上传体下载端必须能解析");
  }
  // 坏包拒绝上传，避免覆盖远端好文件
  const corrupt = buildSyncPayload(deviceState(), "设备A", NOW);
  corrupt.data.novels[0].chapters[0].content = "篡改后 checksum 不符";
  assert.throws(
    () => webdavRequestPlan({ url: "https://dav.example.com/dav", username: USER }, corrupt),
    TypeError);
  assert.throws(
    () => webdavRequestPlan({ url: "https://dav.example.com/dav", username: USER }, "{不是JSON"),
    TypeError);
});

test("回归：清洗后 meta 摘要重算、__proto__ id 可比较、无 id 作品合并幂等", () => {
  // 远端包混入非对象 novel：清洗后 novelCount 须与实际一致且可再解析
  const base = buildSyncPayload(deviceState(), "设备A", NOW);
  const weird = JSON.parse(JSON.stringify(base));
  weird.data.novels.push(null);
  weird.meta.novelCount = 3;
  weird.meta.checksum = computeChecksum(weird.data);
  const parsed = parseSyncPayload(JSON.stringify(weird));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.payload.meta.novelCount, parsed.payload.data.novels.length);
  assert.equal(parseSyncPayload(JSON.stringify(parsed.payload)).ok, true);

  // __proto__ 作为作品 id 不丢失，compareSync 能看见它的领先
  const protoPayload = buildSyncPayload({
    novels: [novel("__proto__", 5000, "正文")], daily: {}, settings: {},
  }, "设备A", NOW);
  assert.equal(protoPayload.meta.novelUpdatedAt["__proto__"], 5000);
  assert.equal(parseSyncPayload(JSON.stringify(protoPayload)).ok, true);
  const verdict = compareSync(
    { novels: [novel("__proto__", 1000, "旧正文")], daily: {}, settings: {} }, protoPayload);
  assert.equal(verdict.status, "remote-newer");
  assert.deepEqual(verdict.details.remoteAhead, ["__proto__"]);

  // 无 id 作品重复合并同一远端包不复制
  const noId = buildSyncPayload({
    novels: [{ title: "无id作品", updatedAt: 1, chapters: [{ id: "c", content: "hi" }] }],
    daily: {}, settings: {},
  }, "设备A", NOW);
  const once = mergeStates({ novels: [], daily: {}, settings: {} }, noId);
  const twice = mergeStates(once.state, noId);
  assert.equal(once.state.novels.length, 1);
  assert.equal(twice.state.novels.length, 1);

  // exportedAtMs:null 表示未知，不能读成纪元 0 误判新旧
  const nullTs = compareSync(
    { checksum: "fnv1a-00000000", exportedAtMs: null, novelUpdatedAt: {} }, base);
  assert.equal(nullTs.details.localExportedAtMs, null);
});
