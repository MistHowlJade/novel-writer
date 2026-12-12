"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tools = require("../data-tools.js");
const {
  validateState, estimateStorageSize, pruneSnapshots, migrateState, integrityReport,
  QUOTA_BYTES, CURRENT_VERSION, formatBytes,
} = tools;

const NOW = Date.UTC(2026, 11, 12, 0, 0, 0);

function seqIdFactory() {
  let n = 0;
  return (kind) => "gen-" + kind + "-" + (++n);
}

function healthyState() {
  return {
    novels: [{
      id: "n1", title: "雾港来信", genre: "悬疑", intro: "简介", status: "连载中",
      coverColor: "#7c4a2d", coverStyle: "classic", dailyGoal: 2000, targetWords: 100000,
      createdAt: 1000, updatedAt: 2000, lastChapterId: "c2",
      chapters: [
        { id: "c1", title: "第一章", content: "雾起时。", status: "draft", outline: "", summary: "", updatedAt: 1500,
          snapshots: [{ id: "s1", time: 1400, title: "第一章", content: "雾起。" }] },
        { id: "c2", title: "第二章", content: "灯亮了。", status: "draft", outline: "", summary: "", updatedAt: 2000, snapshots: [] },
      ],
      notes: [{ id: "k1", type: "人物", title: "阿雾", content: "守灯人", updatedAt: 1200 }],
    }],
    activeNovelId: "n1", activeChapterId: "c2",
    daily: { "2026-12-11": 1500, "2026-12-12": 800 },
    sprintSessions: [],
    conversations: { n1: "[]" },
    unlockedAchievements: ["first-chapter"],
    challenge: { days: 30, totalWords: 100000, startKey: "2026-12-01" },
    settings: {
      theme: "paper", fontSize: 19, lineHeight: 1.9, indent: false, sensitiveWords: "",
      lastBackupAt: null, reminderEnabled: false, reminderTime: "21:00",
      lastRemindedKey: "", swipeChapter: true, deviceName: "", webdavUrl: "", webdavUsername: "",
    },
    ai: { baseUrl: "https://api.openai.com/v1", model: "m", apiKey: "sk-test" },
  };
}

/* ---------- validateState ---------- */

test("validateState：健康数据 ok、无 issue、修复结果与原数据深相等且不改入参", () => {
  const state = healthyState();
  const snapshot = JSON.stringify(state);
  const { ok, issues, repairedState } = validateState(state, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(ok, true);
  assert.deepEqual(issues, []);
  assert.deepEqual(repairedState, state);
  assert.equal(JSON.stringify(state), snapshot);
});

test("validateState：缺字段补齐（顶层/作品/章节/设定卡/settings/ai）", () => {
  const state = { novels: [{ id: "n1", chapters: [{ id: "c1", content: "正文" }], notes: [{ id: "k1" }] }] };
  const { ok, issues, repairedState } = validateState(state, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(ok, true); // 只有 warn
  assert.ok(issues.length > 0 && issues.every(i => i.level === "warn"));
  const novel = repairedState.novels[0];
  assert.equal(novel.title, "未命名作品");
  assert.equal(novel.status, "连载中");
  assert.equal(novel.dailyGoal, 2000);
  assert.equal(novel.lastChapterId, "c1");
  const chapter = novel.chapters[0];
  assert.equal(chapter.title, "第一章");
  assert.equal(chapter.content, "正文");
  assert.equal(chapter.status, "draft");
  assert.equal(chapter.outline, "");
  assert.equal(chapter.summary, "");
  assert.deepEqual(chapter.snapshots, []);
  assert.equal(novel.notes[0].type, "灵感");
  assert.equal(novel.notes[0].title, "未命名设定");
  assert.deepEqual(repairedState.daily, {});
  assert.deepEqual(repairedState.conversations, {});
  assert.deepEqual(repairedState.unlockedAchievements, []);
  assert.equal(repairedState.challenge, null);
  assert.equal(repairedState.settings.theme, "paper");
  assert.equal(repairedState.ai.baseUrl, "https://api.openai.com/v1");
  assert.equal(repairedState.activeNovelId, null);
});

test("validateState：类型错误修复且不丢正文（数字正文/别名字段/作品级正文）", () => {
  const state = {
    novels: [
      { id: "n1", title: 123, chapters: [{ id: "c1", title: "一", content: 456 }, { id: "c2", text: "别名字段正文" }], notes: "一张卡" },
      { id: "n2", title: "只有正文", content: "作品级正文不能丢" },
    ],
    daily: "坏了", settings: "坏了", ai: 42,
  };
  const { ok, repairedState } = validateState(state, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(ok, false);
  assert.equal(repairedState.novels[0].title, "123");
  assert.equal(repairedState.novels[0].chapters[0].content, "456");
  assert.equal(repairedState.novels[0].chapters[1].content, "别名字段正文");
  assert.equal(repairedState.novels[0].notes[0].content, "一张卡");
  assert.equal(repairedState.novels[1].chapters[0].content, "作品级正文不能丢");
  assert.deepEqual(repairedState.daily, {});
  assert.equal(repairedState.settings.fontSize, 19);
  assert.equal(repairedState.ai.apiKey, "");
});

test("validateState：重复 id 用注入的 idFactory 重生成，引用保留指向第一个", () => {
  const state = healthyState();
  state.novels.push(JSON.parse(JSON.stringify(state.novels[0]))); // 整本复制：作品/章节/设定卡/快照 id 全重复
  state.novels[1].title = "副本";
  const { ok, issues, repairedState } = validateState(state, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(ok, false);
  const dupIssues = issues.filter(i => i.level === "error" && /重复/.test(i.message));
  assert.ok(dupIssues.length >= 4, "应报告多处重复 id，实际 " + dupIssues.length);
  const [a, b] = repairedState.novels;
  assert.equal(a.id, "n1");
  assert.notEqual(b.id, "n1");
  assert.match(b.id, /^gen-/);
  assert.equal(a.chapters[0].id, "c1");
  assert.notEqual(b.chapters[0].id, "c1");
  assert.notEqual(b.chapters[1].id, "c2");
  assert.notEqual(b.notes[0].id, "k1");
  assert.notEqual(b.chapters[0].snapshots[0].id, "s1");
  // 副本的 lastChapterId 原指向 c2（已不属于副本），应改指副本自己的首章
  assert.equal(b.lastChapterId, b.chapters[0].id);
  // 正文一份不少
  assert.equal(b.chapters[0].content, "雾起时。");
  assert.equal(b.chapters[1].content, "灯亮了。");
  // 全局 id 唯一
  const allIds = [];
  for (const n of repairedState.novels) {
    allIds.push(n.id, ...n.chapters.map(c => c.id), ...n.notes.map(k => k.id),
      ...n.chapters.flatMap(c => c.snapshots.map(s => s.id)));
  }
  assert.equal(new Set(allIds).size, allIds.length);
});

test("validateState：缺失 id 重生成；factory 返回重复值时兜底加后缀保证唯一", () => {
  const state = { novels: [{ chapters: [{ content: "甲" }, { content: "乙" }], notes: [{}] }] };
  const { repairedState } = validateState(state, { idFactory: () => "same", now: NOW });
  const ids = [repairedState.novels[0].id,
    ...repairedState.novels[0].chapters.map(c => c.id),
    repairedState.novels[0].notes[0].id];
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0], "same");
});

test("validateState：daily 非法键/负数/非数字清理，数字字符串转数字，合法记录保留", () => {
  const state = healthyState();
  state.daily = {
    "2026-12-11": 1500, "not-a-date": 999, "2026-02-30": 100,
    "2026-12-10": -5, "2026-12-09": "700", "2026-12-08": "abc", "2026/12/07": 10,
  };
  const { repairedState, issues } = validateState(state, { now: NOW });
  assert.deepEqual(repairedState.daily, { "2026-12-11": 1500, "2026-12-09": 700 });
  assert.ok(issues.some(i => i.path === "daily.not-a-date"));
});

test("validateState：无法识别的作品保留并标注，正文不丢", () => {
  const state = {
    novels: ["一段散落的正文", 42, null, { weird: "未知字段", draft: "藏在未知字段里的稿子" }],
  };
  const { ok, repairedState } = validateState(state, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(ok, false);
  assert.equal(repairedState.novels.length, 4);
  assert.equal(repairedState.novels[0]._unrecognized, true);
  assert.equal(repairedState.novels[0].chapters[0].content, "一段散落的正文");
  assert.equal(repairedState.novels[1].chapters[0].content, "42");
  assert.equal(repairedState.novels[2]._unrecognized, true);
  const weird = repairedState.novels[3];
  assert.equal(weird._unrecognized, true);
  assert.equal(weird.weird, "未知字段"); // 原字段保留
  assert.match(weird.chapters[0].content, /藏在未知字段里的稿子/); // 原内容复制到正文可找回
});

test("validateState：state 本身异常（null/字符串/数组）也不丢内容", () => {
  assert.deepEqual(validateState(null).repairedState.novels, []);
  const fromString = validateState("整篇稿子");
  assert.equal(fromString.ok, false);
  assert.equal(fromString.repairedState.novels[0].chapters[0].content, "整篇稿子");
  const fromArray = validateState([{ id: "n1", title: "书", chapters: [{ id: "c1", content: "文" }] }], { now: NOW });
  assert.equal(fromArray.repairedState.novels[0].chapters[0].content, "文");
});

test("validateState：孤儿引用修复（active/lastChapterId），未知字段原样保留", () => {
  const state = healthyState();
  state.activeNovelId = "ghost";
  state.activeChapterId = "ghost-chapter";
  state.novels[0].lastChapterId = "deleted-chapter";
  state.novels[0].customField = { keep: true };
  state.futureField = [1, 2, 3];
  const { ok, repairedState } = validateState(state, { now: NOW });
  assert.equal(ok, false);
  assert.equal(repairedState.activeNovelId, null);
  assert.equal(repairedState.activeChapterId, null);
  assert.equal(repairedState.novels[0].lastChapterId, "c1");
  assert.deepEqual(repairedState.novels[0].customField, { keep: true });
  assert.deepEqual(repairedState.futureField, [1, 2, 3]);
});

test("validateState：修复结果再校验应 ok 且深相等（修复幂等）", () => {
  const messy = { novels: [{ chapters: [{ content: "正文" }], notes: ["卡"] }], daily: { bad: 1 } };
  const first = validateState(messy, { idFactory: seqIdFactory(), now: NOW });
  const second = validateState(first.repairedState, { idFactory: seqIdFactory(), now: NOW });
  assert.equal(second.ok, true);
  assert.deepEqual(second.repairedState, first.repairedState);
});

/* ---------- estimateStorageSize ---------- */

test("estimateStorageSize：字节数与 UTF-8 口径一致，配额占比正确", () => {
  const state = healthyState();
  const est = estimateStorageSize(state);
  const expected = new TextEncoder().encode(JSON.stringify(state)).length;
  assert.equal(est.bytes, expected);
  assert.equal(est.quotaBytes, QUOTA_BYTES);
  assert.ok(Math.abs(est.quotaRatio - expected / QUOTA_BYTES) < 1e-9);
  assert.equal(est.level, "ok");
  assert.equal(est.warning, null);
  assert.match(est.message, /空间充足/);
  assert.equal(est.snapshotCount, 1);
  assert.ok(est.snapshotBytes > 0);
  assert.ok(est.breakdown.novels > 0 && est.breakdown.daily > 0);
});

test("estimateStorageSize：作品占用排行降序，含快照占用", () => {
  const state = healthyState();
  state.novels.push({
    id: "n2", title: "大部头", chapters: [{
      id: "c9", title: "长章", content: "字".repeat(5000),
      snapshots: [{ id: "s9", time: 1, title: "长章", content: "字".repeat(4000) }],
    }], notes: [],
  });
  const est = estimateStorageSize(state);
  assert.equal(est.novels.length, 2);
  assert.equal(est.novels[0].id, "n2");
  assert.ok(est.novels[0].bytes > est.novels[1].bytes);
  assert.equal(est.novels[0].snapshotCount, 1);
  assert.ok(est.novels[0].snapshotBytes > 10000); // 4000 中文字 UTF-8 约 12000 字节
  assert.ok(est.novels[0].percentOfTotal > 50);
  assert.equal(est.snapshotCount, 2);
});

test("estimateStorageSize：接近/超出配额时给出警告文案（自定义小配额模拟）", () => {
  const state = healthyState();
  const bytes = estimateStorageSize(state).bytes;
  const warn = estimateStorageSize(state, { quotaBytes: Math.floor(bytes / 0.8) });
  assert.equal(warn.level, "warn");
  assert.match(warn.warning, /建议导出 JSON 备份/);
  const critical = estimateStorageSize(state, { quotaBytes: Math.floor(bytes / 0.95) });
  assert.equal(critical.level, "critical");
  assert.match(critical.warning, /非常接近上限/);
  const over = estimateStorageSize(state, { quotaBytes: Math.floor(bytes / 2) });
  assert.equal(over.level, "over");
  assert.match(over.warning, /保存可能失败/);
  assert.equal(over.remainingBytes, 0);
  assert.equal(formatBytes(512), "512 B");
  assert.match(formatBytes(QUOTA_BYTES), /MB/);
});

/* ---------- pruneSnapshots ---------- */

function stateWithSnapshots(count, startTime) {
  return {
    novels: [{
      id: "n1", title: "书",
      chapters: [{
        id: "c1", title: "第一章", content: "当前正文",
        snapshots: Array.from({ length: count }, (_, i) => ({
          id: "s" + i, time: startTime + i * 1000, title: "第一章", content: "第" + i + "版正文内容",
        })),
      }],
      notes: [],
    }],
    daily: {},
  };
}

test("pruneSnapshots：每章最多保留 maxPerChapter 份最新快照，不改入参", () => {
  const state = stateWithSnapshots(40, NOW - 40000);
  const before = JSON.stringify(state);
  const result = pruneSnapshots(state, { maxPerChapter: 30, now: NOW });
  assert.equal(JSON.stringify(state), before);
  const snaps = result.state.novels[0].chapters[0].snapshots;
  assert.equal(snaps.length, 30);
  assert.equal(snaps[0].id, "s10"); // 最旧的 10 份被删，顺序仍按时间升序
  assert.equal(snaps[29].id, "s39");
  assert.equal(result.removedCount, 10);
  assert.equal(result.keptCount, 30);
  assert.ok(result.freedBytes > 0);
  assert.equal(result.freedBytes, result.beforeBytes - result.afterBytes);
  assert.equal(result.details.length, 1);
  assert.equal(result.details[0].removed, 10);
});

test("pruneSnapshots：maxAgeDays 删除超龄快照，但每章至少保留最新 1 份", () => {
  const old = NOW - 100 * 24 * 3600 * 1000;
  const state = stateWithSnapshots(5, old);
  const result = pruneSnapshots(state, { maxPerChapter: 30, maxAgeDays: 30, now: NOW });
  const snaps = result.state.novels[0].chapters[0].snapshots;
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].id, "s4");
  assert.equal(result.removedCount, 4);

  const cleared = pruneSnapshots(state, { maxPerChapter: 0, keepLatest: false, now: NOW });
  assert.equal(cleared.state.novels[0].chapters[0].snapshots.length, 0);
  assert.equal(cleared.removedCount, 5);
});

test("pruneSnapshots：无需瘦身时 removedCount=0、freedBytes=0；dedupeIdentical 去重", () => {
  const state = stateWithSnapshots(3, NOW - 3000);
  const noop = pruneSnapshots(state, { now: NOW });
  assert.equal(noop.removedCount, 0);
  assert.equal(noop.freedBytes, 0);
  assert.deepEqual(noop.state, state);

  state.novels[0].chapters[0].snapshots[1].content = state.novels[0].chapters[0].snapshots[2].content;
  const deduped = pruneSnapshots(state, { now: NOW, dedupeIdentical: true });
  assert.equal(deduped.removedCount, 1);
  assert.deepEqual(
    deduped.state.novels[0].chapters[0].snapshots.map(s => s.id), ["s0", "s2"]);
});

/* ---------- migrateState ---------- */

test("migrateState：v1->v2 补默认值与章节 outline/summary，已有值保留", () => {
  const v1 = {
    novels: [{ id: "n1", title: "旧书", chapters: [{ id: "c1", title: "一", content: "正文", outline: "已有大纲" }] }],
    daily: { "2026-12-01": 100 },
    settings: { theme: "night" },
  };
  const { state, fromVersion, toVersion, applied } = migrateState(v1, 1);
  assert.equal(fromVersion, 1);
  assert.equal(toVersion, CURRENT_VERSION);
  assert.deepEqual(applied, ["v1->v2"]);
  assert.equal(state.version, 2);
  assert.deepEqual(state.conversations, {});
  assert.deepEqual(state.unlockedAchievements, []);
  assert.equal(state.challenge, null);
  assert.deepEqual(state.sprintSessions, []);
  assert.equal(state.settings.theme, "night");       // 已有值保留
  assert.equal(state.settings.fontSize, 19);          // 缺失补默认
  assert.equal(state.ai.baseUrl, "https://api.openai.com/v1");
  const chapter = state.novels[0].chapters[0];
  assert.equal(chapter.outline, "已有大纲");
  assert.equal(chapter.summary, "");
  assert.equal(chapter.status, "draft");
  assert.deepEqual(chapter.snapshots, []);
  assert.deepEqual(state.novels[0].notes, []);
  assert.equal(state.novels[0].lastChapterId, null);
  // 入参不被修改
  assert.equal(v1.version, undefined);
  assert.equal(v1.conversations, undefined);
});

test("migrateState：幂等——迁移结果再迁移深相等且 applied 为空", () => {
  const v1 = { novels: [{ id: "n1", chapters: [{ id: "c1", content: "文" }] }] };
  const once = migrateState(v1, 1);
  const twice = migrateState(once.state, once.toVersion);
  assert.deepEqual(twice.state, once.state);
  assert.deepEqual(twice.applied, []);
  // 不传 fromVersion 时按 state.version 识别，同样幂等
  const thrice = migrateState(once.state);
  assert.deepEqual(thrice.state, once.state);
  assert.deepEqual(thrice.applied, []);
  // 健康 v2 数据迁移后内容不丢失
  const healthy = migrateState(healthyState(), 2);
  assert.equal(healthy.state.novels[0].chapters[0].content, "雾起时。");
  assert.equal(healthy.state.challenge.days, 30);
});

test("migrateState：高于当前版本不降级；异常入参保留内容", () => {
  const future = { version: 99, novels: [], futureThing: true };
  const result = migrateState(future);
  assert.equal(result.toVersion, 99);
  assert.deepEqual(result.applied, []);
  assert.equal(result.state.futureThing, true);
  assert.ok(result.warnings.length > 0);

  const fromString = migrateState("散落稿件", 1);
  assert.equal(fromString.state.novels[0].chapters[0].content, "散落稿件");
  assert.equal(fromString.state.version, 2);
});

/* ---------- integrityReport ---------- */

test("integrityReport：健康数据计数正确、ok=true", () => {
  const report = integrityReport(healthyState());
  assert.equal(report.ok, true);
  assert.deepEqual(report.orphanReferences, []);
  assert.deepEqual(report.duplicateIds, []);
  assert.deepEqual(report.emptyChapters, []);
  assert.equal(report.counts.novels, 1);
  assert.equal(report.counts.chapters, 2);
  assert.equal(report.counts.liveChapters, 2);
  assert.equal(report.counts.notes, 1);
  assert.equal(report.counts.snapshots, 1);
  assert.equal(report.counts.totalWords, 8); // 雾起时。(4) + 灯亮了。(4)，标点计入、空白不计
  assert.equal(report.counts.dailyDays, 2);
  assert.equal(report.novels[0].words, 8);
});

test("integrityReport：空章、孤儿引用、重复 id 全部检出", () => {
  const state = healthyState();
  state.novels[0].chapters.push({ id: "c2", title: "空章", content: "  \n ", snapshots: [] }); // 重复 id + 空章
  state.novels[0].chapters.push({ id: "c3", title: "回收站章", content: "", trashed: true, snapshots: [] });
  state.novels[0].lastChapterId = "不存在的章";
  state.activeNovelId = "n1";
  state.activeChapterId = "也不存在";
  state.conversations = { n1: "[]", ghostNovel: "[]" };
  state.daily = { "2026-12-11": 100, bad: 1 };
  const report = integrityReport(state);
  assert.equal(report.ok, false);
  assert.equal(report.counts.emptyChapters, 1); // 回收站空章不计
  assert.equal(report.emptyChapters[0].title, "空章");
  assert.equal(report.counts.trashedChapters, 1);
  const orphanTypes = report.orphanReferences.map(o => o.type).sort();
  assert.deepEqual(orphanTypes, ["activeChapterId", "conversation", "lastChapterId"]);
  assert.equal(report.duplicateIds.length, 1);
  assert.equal(report.duplicateIds[0].kind, "chapter");
  assert.equal(report.duplicateIds[0].id, "c2");
  assert.ok(report.issues.some(i => i.path === "daily.bad"));
});

test("integrityReport：activeChapterId 属于别的作品时报孤儿引用；异常入参不崩", () => {
  const state = healthyState();
  state.novels.push({ id: "n2", title: "另一本", chapters: [{ id: "cx", title: "一", content: "文", snapshots: [] }], notes: [], lastChapterId: "cx" });
  state.activeChapterId = "cx"; // 属于 n2，但 activeNovelId 是 n1
  const report = integrityReport(state);
  assert.ok(report.orphanReferences.some(o => o.type === "activeChapterId"));

  assert.equal(integrityReport(null).ok, false);
  assert.equal(integrityReport("x").counts.novels, 0);
});
