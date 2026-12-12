"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../sync-tools.js");
const {
  SYNC_VERSION, buildSyncPayload, parseSyncPayload, compareSync,
  mergeStates, webdavRequestPlan, fnv1a, computeChecksum,
} = tools;

const SECRET = "sk-test-SECRET-do-not-leak-12345";

function sampleState() {
  return {
    novels: [
      {
        id: "n1", title: "雾港来信", genre: "悬疑", updatedAt: 1000,
        chapters: [
          { id: "c1", title: "第一章", content: "雾 起 时", updatedAt: 900 },
          { id: "c2", title: "废稿", content: "不应计入字数", trashed: true, updatedAt: 950 },
        ],
        notes: [{ id: "k1", type: "人物", title: "阿雾", content: "守灯人", updatedAt: 800 }],
      },
      {
        id: "n2", title: "山外山", updatedAt: 2000,
        chapters: [{ id: "c3", title: "第一章", content: "山外有山", updatedAt: 2000 }],
      },
    ],
    activeNovelId: "n1",
    activeChapterId: "c1",
    daily: { "2026-12-11": 1500, "2026-12-12": 800, "not-a-date": 999, "2026-12-10": -5 },
    settings: {
      theme: "paper", fontSize: 19, sensitiveWords: "违禁词",
      lastBackupAt: 123, lastRemindedKey: "2026-12-12",
    },
    ai: { baseUrl: "https://api.example.com/v1", model: "some-model", apiKey: SECRET },
    conversations: { n1: "本地对话，不上云" },
  };
}

const NOW = Date.UTC(2026, 11, 12, 0, 0, 0);

/* ---------- buildSyncPayload ---------- */

test("buildSyncPayload：meta 完整，totalWords 粗算不含回收站章节", () => {
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  assert.equal(payload.meta.version, SYNC_VERSION);
  assert.equal(payload.meta.deviceName, "手机");
  assert.equal(payload.meta.exportedAtMs, NOW);
  assert.equal(payload.meta.exportedAt, new Date(NOW).toISOString());
  assert.equal(payload.meta.novelCount, 2);
  // "雾起时" 3 字（去空白）+ "山外有山" 4 字，回收站章节不计
  assert.equal(payload.meta.totalWords, 7);
  assert.deepEqual(payload.meta.novelUpdatedAt, { n1: 1000, n2: 2000 });
  assert.match(payload.meta.checksum, /^fnv1a-[0-9a-f]{8}$/);
  assert.equal(payload.meta.checksum, computeChecksum(payload.data));
});

test("buildSyncPayload：剔除 ai.apiKey 与敏感字段，序列化后不含密钥值", () => {
  const state = sampleState();
  state.settings.webdavPassword = "dav-pass-xyz";
  state.novels[0].openaiApiKey = SECRET;
  state.novels[0].chapters[0].token = "chapter-token-xyz";
  const payload = buildSyncPayload(state, "电脑", NOW);
  const text = JSON.stringify(payload);
  assert.ok(!text.includes(SECRET), "同步包不得包含 apiKey 值");
  assert.ok(!text.includes("dav-pass-xyz"));
  assert.ok(!text.includes("chapter-token-xyz"));
  assert.ok(!text.includes("apiKey"));
  // ai 非敏感部分保留，本机 settings 字段不上云，conversations 不上云
  assert.deepEqual(payload.data.ai, { baseUrl: "https://api.example.com/v1", model: "some-model" });
  assert.equal(payload.data.settings.theme, "paper");
  assert.equal(payload.data.settings.lastBackupAt, undefined);
  assert.equal(payload.data.settings.lastRemindedKey, undefined);
  assert.equal(payload.data.conversations, undefined);
  // daily 只保留合法日期与非负数字
  assert.deepEqual(payload.data.daily, { "2026-12-11": 1500, "2026-12-12": 800 });
});

test("buildSyncPayload：空 state / 缺省参数不抛错，now 可注入 Date 与字符串", () => {
  const empty = buildSyncPayload(null);
  assert.equal(empty.meta.novelCount, 0);
  assert.equal(empty.meta.totalWords, 0);
  assert.equal(empty.meta.deviceName, "未命名设备");
  assert.deepEqual(empty.data.novels, []);
  assert.equal(buildSyncPayload({}, "平板", new Date(NOW)).meta.exportedAtMs, NOW);
  assert.equal(buildSyncPayload({}, "平板", new Date(NOW).toISOString()).meta.exportedAtMs, NOW);
});

test("buildSyncPayload：不修改入参，产出为深拷贝", () => {
  const state = sampleState();
  const snapshot = JSON.stringify(state);
  const payload = buildSyncPayload(state, "手机", NOW);
  payload.data.novels[0].title = "改掉";
  payload.data.novels[0].chapters[0].content = "改掉";
  assert.equal(JSON.stringify(state), snapshot);
});

test("fnv1a：确定性、中文敏感、空串为 offset basis", () => {
  assert.equal(fnv1a("墨间"), fnv1a("墨间"));
  assert.notEqual(fnv1a("墨间"), fnv1a("墨問"));
  assert.equal(fnv1a(""), "fnv1a-811c9dc5");
});

/* ---------- parseSyncPayload ---------- */

test("parseSyncPayload：合法包往返成功", () => {
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  const parsed = parseSyncPayload(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.payload.data, payload.data);
  assert.equal(parsed.payload.meta.checksum, payload.meta.checksum);
  // 也容忍直接传对象
  assert.equal(parseSyncPayload(payload).ok, true);
});

test("parseSyncPayload：篡改正文被 checksum 检出", () => {
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.data.novels[0].chapters[0].content = "被篡改的正文";
  const parsed = parseSyncPayload(JSON.stringify(tampered));
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /校验和/);
});

test("parseSyncPayload：只改 meta 摘要也被检出", () => {
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  for (const mutate of [
    p => { p.meta.novelCount = 99; },
    p => { p.meta.totalWords = 99999; },
    p => { p.meta.novelUpdatedAt = { n1: 999999, n2: 2000 }; },
  ]) {
    const tampered = JSON.parse(JSON.stringify(payload));
    mutate(tampered);
    assert.equal(parseSyncPayload(JSON.stringify(tampered)).ok, false);
  }
});

test("parseSyncPayload：非法 JSON / 结构 / 版本返回 ok:false", () => {
  assert.equal(parseSyncPayload("").ok, false);
  assert.equal(parseSyncPayload("{不是json").ok, false);
  assert.equal(parseSyncPayload("123").ok, false);
  assert.equal(parseSyncPayload(JSON.stringify({ meta: {}, data: {} })).ok, false);
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  const future = JSON.parse(JSON.stringify(payload));
  future.meta.version = SYNC_VERSION + 1;
  const parsed = parseSyncPayload(JSON.stringify(future));
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /版本过新/);
  const noChecksum = JSON.parse(JSON.stringify(payload));
  delete noChecksum.meta.checksum;
  assert.equal(parseSyncPayload(JSON.stringify(noChecksum)).ok, false);
});

test("parseSyncPayload：远端包混入 apiKey 时剔除并重算 checksum", () => {
  const payload = buildSyncPayload(sampleState(), "手机", NOW);
  const dirty = JSON.parse(JSON.stringify(payload));
  dirty.data.ai.apiKey = SECRET;
  dirty.meta.checksum = computeChecksum(dirty.data); // 模拟对方（错误地）带密钥打包
  const parsed = parseSyncPayload(JSON.stringify(dirty));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.payload.sanitizedSensitiveFields, true);
  assert.ok(!JSON.stringify(parsed.payload).includes(SECRET));
  // 剔除后重新序列化仍可通过校验
  assert.equal(parseSyncPayload(JSON.stringify(parsed.payload)).ok, true);
});

/* ---------- compareSync ---------- */

function payloadWith(novels, deviceName, now) {
  return buildSyncPayload({ novels, daily: {}, settings: {} }, deviceName, now);
}
const novel = (id, updatedAt, content) => ({
  id, title: "书" + id, updatedAt,
  chapters: [{ id: id + "-c1", title: "第一章", content: content || "正文", updatedAt }],
});

test("compareSync：checksum 相同判定 same", () => {
  const a = payloadWith([novel("n1", 1000)], "手机", NOW);
  const b = payloadWith([novel("n1", 1000)], "电脑", NOW + 60000);
  const r = compareSync(a.meta, b);
  assert.equal(r.status, "same");
  assert.equal(r.action, "none");
  assert.equal(r.details.checksumSame, true);
  assert.ok(r.suggestion.length > 0);
});

test("compareSync：remote-newer / local-newer 判定与建议动作", () => {
  const local = payloadWith([novel("n1", 1000)], "手机", NOW);
  const remote = payloadWith([novel("n1", 2000, "新正文")], "电脑", NOW + 1000);
  const pull = compareSync(local.meta, remote);
  assert.equal(pull.status, "remote-newer");
  assert.equal(pull.action, "pull");
  assert.deepEqual(pull.details.remoteAhead, ["n1"]);
  assert.match(pull.suggestion, /电脑/);

  const push = compareSync(remote.meta, local);
  assert.equal(push.status, "local-newer");
  assert.equal(push.action, "push");
  assert.deepEqual(push.details.localAhead, ["n1"]);
});

test("compareSync：两边各有领先作品判定 conflict", () => {
  const local = payloadWith([novel("n1", 3000, "本地新"), novel("n2", 1000)], "手机", NOW);
  const remote = payloadWith([novel("n1", 1000), novel("n2", 3000, "远端新")], "电脑", NOW);
  const r = compareSync(local.meta, remote);
  assert.equal(r.status, "conflict");
  assert.equal(r.action, "manual-merge");
  assert.deepEqual(r.details.localAhead, ["n1"]);
  assert.deepEqual(r.details.remoteAhead, ["n2"]);
  assert.match(r.suggestion, /保留两份/);
});

test("compareSync：独有作品计入领先；本地 state 也可直接比较", () => {
  const localState = { novels: [novel("n1", 1000), novel("n9", 500)], daily: {}, settings: {} };
  const remote = payloadWith([novel("n1", 1000)], "电脑", NOW);
  const r = compareSync(localState, remote);
  assert.equal(r.status, "local-newer");
  assert.deepEqual(r.details.onlyLocal, ["n9"]);

  const r2 = compareSync(payloadWith([novel("n1", 1000)], "手机", NOW).meta,
    payloadWith([novel("n1", 1000), novel("n8", 500)], "电脑", NOW));
  assert.equal(r2.status, "remote-newer");
  assert.deepEqual(r2.details.onlyRemote, ["n8"]);
});

test("compareSync：作品时间相同但 daily 不同，按导出时间判定", () => {
  const local = buildSyncPayload(
    { novels: [novel("n1", 1000)], daily: { "2026-12-12": 100 }, settings: {} }, "手机", NOW);
  const remote = buildSyncPayload(
    { novels: [novel("n1", 1000)], daily: { "2026-12-12": 900 }, settings: {} }, "电脑", NOW + 3600000);
  assert.equal(compareSync(local.meta, remote).status, "remote-newer");
  assert.equal(compareSync(remote.meta, local).status, "local-newer");
});

/* ---------- mergeStates ---------- */

function mergeFixture() {
  const local = {
    novels: [
      novel("n1", 1000, "本地旧正文"),   // 远端更新 -> updated
      novel("n2", 3000, "本地新正文"),   // 本地更新 -> kept
      novel("n3", 1000, "两边一样"),     // 相同 -> kept
      novel("n4", 1000, "本地独有"),     // 本地独有 -> kept
    ],
    activeNovelId: "n1",
    daily: { "2026-12-11": 1500, "2026-12-12": 800 },
    settings: { theme: "dark", fontSize: 19 },
    ai: { baseUrl: "", model: "", apiKey: SECRET },
    conversations: { n1: "保留" },
  };
  const remotePayload = buildSyncPayload({
    novels: [
      novel("n1", 2000, "远端新正文"),
      novel("n2", 2000, "远端旧正文"),
      novel("n3", 1000, "两边一样"),
      novel("n5", 2000, "远端独有"),
    ],
    daily: { "2026-12-11": 1200, "2026-12-12": 2000, "2026-12-13": 300 },
    settings: { theme: "paper", fontSize: 22, lineHeight: 2 },
    ai: { baseUrl: "https://api.example.com/v1", model: "m1", apiKey: "sk-remote-should-not-win" },
  }, "电脑", NOW);
  return { local, remotePayload };
}

test("mergeStates newer-wins：同 id 取新者、独有保留、报告计数正确", () => {
  const { local, remotePayload } = mergeFixture();
  const { state, report } = mergeStates(local, remotePayload, "newer-wins");
  const byId = Object.fromEntries(state.novels.map(n => [n.id, n]));
  assert.equal(state.novels.length, 5);
  assert.equal(byId.n1.chapters[0].content, "远端新正文");
  assert.equal(byId.n2.chapters[0].content, "本地新正文");
  assert.equal(byId.n4.chapters[0].content, "本地独有");
  assert.equal(byId.n5.chapters[0].content, "远端独有");
  assert.deepEqual(
    { added: report.added, updated: report.updated, kept: report.kept, conflicts: report.conflicts },
    { added: 1, updated: 1, kept: 3, conflicts: 0 });
  assert.deepEqual(report.addedIds, ["n5"]);
  assert.deepEqual(report.updatedIds, ["n1"]);
  // daily 按日期取 max
  assert.deepEqual(state.daily, { "2026-12-11": 1500, "2026-12-12": 2000, "2026-12-13": 300 });
  // settings 本地优先，本地缺的取远端
  assert.equal(state.settings.theme, "dark");
  assert.equal(state.settings.fontSize, 19);
  assert.equal(state.settings.lineHeight, 2);
  // 本地 ai.apiKey 保留，空的 baseUrl/model 用远端非敏感值补
  assert.equal(state.ai.apiKey, SECRET);
  assert.equal(state.ai.baseUrl, "https://api.example.com/v1");
  assert.equal(state.ai.model, "m1");
  // 本地其它字段保留
  assert.equal(state.activeNovelId, "n1");
  assert.equal(state.conversations.n1, "保留");
});

test("mergeStates newer-wins：updatedAt 相同但内容不同报冲突且保留本地", () => {
  const local = { novels: [novel("n1", 1000, "本地版")], daily: {}, settings: {} };
  const remote = payloadWith([novel("n1", 1000, "远端版")], "电脑", NOW);
  const { state, report } = mergeStates(local, remote); // 默认策略
  assert.equal(state.novels[0].chapters[0].content, "本地版");
  assert.equal(report.conflicts, 1);
  assert.deepEqual(report.conflictIds, ["n1"]);
  assert.equal(report.strategy, "newer-wins");
});

test("mergeStates keep-both：冲突作品复制为同步副本，idFactory 可注入", () => {
  const { local, remotePayload } = mergeFixture();
  let seq = 0;
  const { state, report } = mergeStates(local, remotePayload, "keep-both", {
    idFactory: () => "copy-" + (++seq),
  });
  // n1、n2 内容不同 -> 各生成一份副本；n3 相同不复制；n5 独有直接加入
  assert.equal(state.novels.length, 7);
  const copies = state.novels.filter(n => n.id.startsWith("copy-"));
  assert.equal(copies.length, 2);
  assert.ok(copies.every(n => n.title.endsWith("（同步副本）")));
  assert.deepEqual(copies.map(n => n.chapters[0].content).sort(), ["远端新正文", "远端旧正文"]);
  // 本地原作不被覆盖
  const byId = Object.fromEntries(state.novels.map(n => [n.id, n]));
  assert.equal(byId.n1.chapters[0].content, "本地旧正文");
  assert.equal(byId.n2.chapters[0].content, "本地新正文");
  assert.deepEqual(
    { added: report.added, updated: report.updated, kept: report.kept, conflicts: report.conflicts },
    { added: 3, updated: 0, kept: 4, conflicts: 2 });
});

test("mergeStates keep-both：重复合并同一远端包不产生重复副本（幂等）", () => {
  const { local, remotePayload } = mergeFixture();
  const first = mergeStates(local, remotePayload, "keep-both");
  const second = mergeStates(first.state, remotePayload, "keep-both");
  assert.equal(second.state.novels.length, first.state.novels.length);
  assert.equal(second.report.added, 0);
  // 默认 idFactory 为确定性 id
  assert.ok(first.state.novels.some(n => n.id === "n1-sync-copy"));
});

test("mergeStates：不修改入参（local 与 remotePayload 均不变）", () => {
  const { local, remotePayload } = mergeFixture();
  const localSnapshot = JSON.stringify(local);
  const remoteSnapshot = JSON.stringify(remotePayload);
  const { state } = mergeStates(local, remotePayload, "keep-both");
  state.novels[0].chapters[0].content = "改掉合并结果";
  state.daily["2026-12-12"] = 0;
  assert.equal(JSON.stringify(local), localSnapshot);
  assert.equal(JSON.stringify(remotePayload), remoteSnapshot);
});

test("mergeStates：接受 parse 结果、空本地、未知策略抛错", () => {
  const { remotePayload } = mergeFixture();
  const parsed = parseSyncPayload(JSON.stringify(remotePayload));
  const { state, report } = mergeStates(null, parsed, "newer-wins");
  assert.equal(state.novels.length, 4);
  assert.equal(report.added, 4);
  assert.throws(() => mergeStates({}, remotePayload, "乱合并"), RangeError);
});

/* ---------- webdavRequestPlan ---------- */

test("webdavRequestPlan：路径拼接规范化（尾斜杠/重复斜杠/默认文件名）", () => {
  const plan = webdavRequestPlan(
    { url: "https://dav.example.com//remote.php/dav/files/alice/", username: "alice" },
    buildSyncPayload(sampleState(), "手机", NOW));
  assert.equal(plan.url, "https://dav.example.com/remote.php/dav/files/alice/mojian-sync.json");
  assert.equal(plan.put.method, "PUT");
  assert.equal(plan.get.method, "GET");
  assert.equal(plan.put.url, plan.url);
  assert.match(plan.put.headers["Content-Type"], /application\/json/);
  assert.equal(plan.get.headers.Accept, "application/json");
  // body 是可解析的同步包
  assert.equal(parseSyncPayload(plan.put.body).ok, true);
});

test("webdavRequestPlan：URL 已指向 .json 文件时不再追加文件名；自定义 path/filename", () => {
  assert.equal(
    webdavRequestPlan({ url: "https://dav.example.com/backup/my-sync.json", username: "a" }).url,
    "https://dav.example.com/backup/my-sync.json");
  assert.equal(
    webdavRequestPlan({ url: "https://dav.example.com", username: "a", filename: "墨间 同步.json" }).url,
    "https://dav.example.com/%E5%A2%A8%E9%97%B4%20%E5%90%8C%E6%AD%A5.json");
  assert.equal(
    webdavRequestPlan({ url: "https://dav.example.com/dav", username: "a", path: "/dav//novels/" }).url,
    "https://dav.example.com/dav/novels/mojian-sync.json");
});

test("webdavRequestPlan：不含密码，Authorization 只给占位说明", () => {
  const plan = webdavRequestPlan(
    { url: "https://dav.example.com/dav", username: "alice", password: "should-be-ignored" },
    sampleState()); // 误传原始 state 时 body 也要剔除 apiKey
  const text = JSON.stringify(plan);
  assert.ok(!text.includes("should-be-ignored"), "计划中不得出现密码");
  assert.ok(!text.includes(SECRET), "body 中不得出现 apiKey");
  assert.equal(plan.put.headers.Authorization, undefined);
  assert.equal(plan.get.headers.Authorization, undefined);
  assert.equal(plan.auth.type, "basic");
  assert.equal(plan.auth.username, "alice");
  assert.match(plan.auth.placeholder, /Basic/);
  assert.ok(plan.notes.some(n => n.includes("不要把密码明文")));
});

test("webdavRequestPlan：method 指定时返回单个请求描述；http 给明文警告", () => {
  const get = webdavRequestPlan({ url: "http://dav.example.com/dav", username: "a", method: "GET" });
  assert.equal(get.method, "GET");
  assert.ok(get.notes.some(n => n.includes("明文")));
  const put = webdavRequestPlan({ url: "https://dav.example.com/dav", username: "a", method: "put" },
    buildSyncPayload(sampleState(), "手机", NOW));
  assert.equal(put.method, "PUT");
  assert.ok(typeof put.body === "string" && put.body.length > 0);
});

test("webdavRequestPlan：非法 URL / 协议 / method 抛错", () => {
  assert.throws(() => webdavRequestPlan({ url: "" }), TypeError);
  assert.throws(() => webdavRequestPlan({ url: "不是url" }), TypeError);
  assert.throws(() => webdavRequestPlan({ url: "ftp://dav.example.com/x" }), TypeError);
  assert.throws(() => webdavRequestPlan({ url: "https://dav.example.com", method: "DELETE" }), RangeError);
});
