"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  SETTING_TEMPLATES,
  renderTemplate,
  powerSystemLadder,
  checkPowerConsistency,
  characterSheetCheck,
  geographyGraph,
  inspirationCards,
  createRng,
  NOTE_TYPES,
  CHARACTER_SHEET_FIELDS,
  INSPIRATION_POOLS,
  INSPIRATION_CATEGORIES,
} = require("../world-tools.js");

/* ---------- 1. 设定卡模板库 ---------- */

test("模板库：10 个模板齐全，id 唯一，type 均为合法设定卡类型", () => {
  assert.equal(SETTING_TEMPLATES.length, 10);
  assert.deepEqual(
    SETTING_TEMPLATES.map((t) => t.name),
    ["人物小传", "势力宗门", "力量体系", "地理城池", "种族",
     "物品法宝", "功法技能", "历史大事件", "伏笔登记", "章节细纲"]
  );
  assert.equal(new Set(SETTING_TEMPLATES.map((t) => t.id)).size, 10);
  for (const tpl of SETTING_TEMPLATES) {
    assert.ok(NOTE_TYPES.includes(tpl.type), tpl.id + " type=" + tpl.type);
    assert.ok(tpl.fields.length >= 5, tpl.id + " fields 过少");
    assert.equal(typeof tpl.render, "function");
    const keys = new Set();
    for (const f of tpl.fields) {
      assert.ok(f.key && f.label && f.placeholder, tpl.id + " field 不完整");
      assert.ok(!keys.has(f.key), tpl.id + " field key 重复 " + f.key);
      keys.add(f.key);
    }
    // 首字段应为 name 或 title，供 renderTemplate 取卡标题
    assert.ok(["name", "title"].includes(tpl.fields[0].key), tpl.id);
  }
  const byId = Object.fromEntries(SETTING_TEMPLATES.map((t) => [t.id, t]));
  assert.equal(byId["character-bio"].type, "人物");
  assert.equal(byId["foreshadow"].type, "伏笔");
  assert.equal(byId["chapter-outline"].type, "大纲");
  for (const id of ["faction", "power-system", "geography", "race", "item", "skill", "history-event"]) {
    assert.equal(byId[id].type, "世界观", id);
  }
});

test("renderTemplate：生成可直接存卡的 {type,title,content}，title 取 name", () => {
  const card = renderTemplate("character-bio", {
    name: "林晚", age: "十七岁", personality: "外冷内热", goal: "查清灭门真相",
  });
  assert.equal(card.type, "人物");
  assert.equal(card.title, "林晚");
  assert.match(card.content, /姓名：林晚/);
  assert.match(card.content, /年龄：十七岁/);
  assert.match(card.content, /性格：外冷内热/);
  assert.match(card.content, /目标：查清灭门真相/);
  // 未填字段保留骨架
  assert.match(card.content, /口头禅：（待填写）/);
});

test("renderTemplate：title 字段模板取 values.title；都缺时用模板名", () => {
  const fb = renderTemplate("foreshadow", { title: "玉佩上的裂纹", truth: "玉佩封着残魂" });
  assert.equal(fb.type, "伏笔");
  assert.equal(fb.title, "玉佩上的裂纹");
  assert.match(fb.content, /真实含义：玉佩封着残魂/);

  const outline = renderTemplate("chapter-outline", {});
  assert.equal(outline.type, "大纲");
  assert.equal(outline.title, "章节细纲");
  assert.match(outline.content, /本章目标：（待填写）/);

  // name 优先于 title，空白 name 回退 title
  assert.equal(renderTemplate("faction", { name: "青云宗", title: "别的" }).title, "青云宗");
  assert.equal(renderTemplate("faction", { name: "  ", title: "听雨楼" }).title, "听雨楼");
});

test("renderTemplate：未知 id 返回 null；values 缺失/非对象不抛错", () => {
  assert.equal(renderTemplate("nope", { name: "x" }), null);
  assert.equal(renderTemplate(), null);
  assert.equal(renderTemplate(null, null), null);
  const card = renderTemplate("geography");
  assert.equal(card.title, "地理城池");
  assert.equal(renderTemplate("geography", "字符串").title, "地理城池");
  // 数字等非字符串值会被转成文本
  assert.match(renderTemplate("race", { name: "鲛人", lifespan: 300 }).content, /寿命与繁衍：300/);
});

test("模板 render 与 renderTemplate 内容一致；每个模板都能渲染", () => {
  for (const tpl of SETTING_TEMPLATES) {
    const values = { name: "测试名", title: "测试题" };
    assert.equal(tpl.render(values), renderTemplate(tpl.id, values).content);
    assert.equal(tpl.render().split("\n").length, tpl.fields.length);
    assert.equal(tpl.render(null).split("\n").length, tpl.fields.length);
  }
});

test("力量体系模板的等级划分字段可被 powerSystemLadder 直接解析", () => {
  const card = renderTemplate("power-system", {
    name: "修仙境界", levels: "练气、筑基、金丹、元婴、化神",
  });
  const line = card.content.split("\n").find((l) => l.startsWith("等级划分"));
  assert.deepEqual(
    powerSystemLadder(line).map((l) => l.name),
    ["练气", "筑基", "金丹", "元婴", "化神"]
  );
});

/* ---------- 2. 力量等级解析 ---------- */

test("powerSystemLadder：顿号/逗号/分号/换行/箭头分隔", () => {
  const names = (s) => powerSystemLadder(s).map((l) => l.name);
  assert.deepEqual(names("练气、筑基、金丹、元婴"), ["练气", "筑基", "金丹", "元婴"]);
  assert.deepEqual(names("练气，筑基,金丹；元婴;化神"), ["练气", "筑基", "金丹", "元婴", "化神"]);
  assert.deepEqual(names("练气\n筑基\n金丹"), ["练气", "筑基", "金丹"]);
  assert.deepEqual(names("练气→筑基→金丹"), ["练气", "筑基", "金丹"]);
  assert.deepEqual(names("练气 -> 筑基 => 金丹 > 元婴"), ["练气", "筑基", "金丹", "元婴"]);
  assert.deepEqual(names("等级划分：练气、筑基、金丹"), ["练气", "筑基", "金丹"]);
  assert.deepEqual(
    powerSystemLadder("练气、筑基、金丹").map((l) => l.order),
    [1, 2, 3]
  );
});

test("powerSystemLadder：带境界说明行（冒号/括号/横线/编号）", () => {
  const ladder = powerSystemLadder([
    "练气期：引气入体，寿元百岁",
    "筑基期（寿元二百，可御剑）",
    "1. 金丹 - 结丹成型",
    "二阶：元婴",
    "- 化神：元神出窍",
  ].join("\n"));
  assert.deepEqual(ladder.map((l) => l.name), ["练气期", "筑基期", "金丹", "元婴", "化神"]);
  assert.equal(ladder[0].note, "引气入体，寿元百岁"); // 说明里的逗号不误切
  assert.equal(ladder[1].note, "寿元二百，可御剑");
  assert.equal(ladder[2].note, "结丹成型");
  assert.equal(ladder[3].note, "");
  assert.equal(ladder[4].note, "元神出窍");
  assert.deepEqual(ladder.map((l) => l.order), [1, 2, 3, 4, 5]);
});

test("powerSystemLadder：去重、空输入、数组入参、长句跳过", () => {
  assert.deepEqual(
    powerSystemLadder("练气、筑基、练气、金丹").map((l) => l.name),
    ["练气", "筑基", "金丹"]
  );
  assert.deepEqual(powerSystemLadder(""), []);
  assert.deepEqual(powerSystemLadder(null), []);
  assert.deepEqual(powerSystemLadder(undefined), []);
  assert.deepEqual(powerSystemLadder("、，；\n"), []);
  assert.deepEqual(
    powerSystemLadder(["练气", "筑基：打基础"]).map((l) => [l.name, l.note]),
    [["练气", ""], ["筑基", "打基础"]]
  );
  // 整句说明不是等级名，不污染阶梯
  assert.deepEqual(
    powerSystemLadder("修炼一途漫长艰难需要极大的毅力与机缘\n练气\n筑基").map((l) => l.name),
    ["练气", "筑基"]
  );
});

/* ---------- 2b. 力量一致性检查 ---------- */

const LADDER_TEXT = "练气、筑基、金丹、元婴、化神";

test("checkPowerConsistency：疑似越级与倒退均被提示且标注需人工确认", () => {
  const novel = {
    notes: [{ id: 1, type: "人物", title: "林晚", content: "境界：练气" }],
    chapters: [
      { title: "第一章", content: "林晚刚入练气不久，根基尚浅。" },
      { title: "第二章", content: "林晚一夜之间踏入金丹，众人震惊。" },
      { title: "第三章", content: "林晚修为跌回筑基，脸色苍白。" },
    ],
  };
  const r = checkPowerConsistency(novel, LADDER_TEXT);
  assert.deepEqual(r.ladder.map((l) => l.name), ["练气", "筑基", "金丹", "元婴", "化神"]);
  assert.equal(r.mentions.length, 3);
  assert.ok(r.mentions.every((m) => m.character === "林晚"));
  const kinds = r.issues.map((i) => i.kind);
  assert.ok(kinds.includes("level-skip"), JSON.stringify(r.issues));
  assert.ok(kinds.includes("level-regression"));
  const skip = r.issues.find((i) => i.kind === "level-skip");
  assert.equal(skip.fromLevel, "练气");
  assert.equal(skip.toLevel, "金丹");
  assert.equal(skip.chapterTitle, "第二章");
  assert.ok(skip.evidence.includes("金丹"));
  for (const issue of r.issues) {
    assert.equal(issue.needsManualReview, true);
    assert.match(issue.message, /需人工确认/);
  }
  assert.match(r.disclaimer, /人工确认/);
});

test("checkPowerConsistency：逐级突破不误报；与人物卡境界不符提示 card-mismatch", () => {
  const steady = {
    notes: [{ type: "人物", title: "沈舟", content: "修为：练气" }],
    chapters: [
      { title: "一", content: "沈舟练气圆满。" },
      { title: "二", content: "沈舟成功筑基。" },
      { title: "三", content: "沈舟凝结金丹。" },
    ],
  };
  assert.deepEqual(checkPowerConsistency(steady, LADDER_TEXT).issues, []);

  const mismatch = {
    notes: [{ type: "人物", title: "主角：顾遥", content: "境界：练气\n性格：沉稳" }],
    chapters: [{ title: "一", content: "顾遥元婴威压全场，无人敢言。" }],
  };
  const r = checkPowerConsistency(mismatch, LADDER_TEXT);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].kind, "card-mismatch");
  assert.equal(r.issues[0].character, "顾遥"); // 标题「主角：顾遥」清洗出人名
  assert.equal(r.issues[0].fromLevel, "练气");
  assert.equal(r.issues[0].toLevel, "元婴");
});

test("checkPowerConsistency：等级词别名（练气期/练气）与多人就近关联", () => {
  const novel = {
    notes: [
      { type: "人物", title: "林晚小传", content: "境界：练气期" },
      { type: "人物", title: "赵衡（反派）", content: "境界：金丹期" },
    ],
    chapters: [
      { title: "一", content: "林晚尚在练气，赵衡已是金丹，两人对峙。" },
    ],
  };
  const r = checkPowerConsistency(novel, "练气期、筑基期、金丹期、元婴期");
  assert.equal(r.mentions.length, 2);
  assert.equal(r.mentions[0].character, "林晚");
  assert.equal(r.mentions[0].level, "练气期");
  assert.equal(r.mentions[1].character, "赵衡");
  assert.deepEqual(r.issues, []);
});

test("checkPowerConsistency：省略 ladder 时从世界观卡解析；无阶梯时给出警告", () => {
  const novel = {
    notes: [
      { type: "世界观", title: "力量体系", content: "等级划分：练气、筑基、金丹\n寿元与代价：略" },
      { type: "人物", title: "林晚", content: "境界：练气" },
    ],
    chapters: [{ title: "一", content: "林晚直入金丹。" }],
  };
  const r = checkPowerConsistency(novel);
  assert.deepEqual(r.ladder.map((l) => l.name), ["练气", "筑基", "金丹"]);
  assert.ok(r.warnings.some((w) => w.includes("自动解析")));
  assert.ok(r.issues.some((i) => i.kind === "card-mismatch"));

  const empty = checkPowerConsistency({ chapters: [], notes: [] });
  assert.deepEqual(empty.issues, []);
  assert.ok(empty.warnings.length >= 1);
  assert.deepEqual(checkPowerConsistency(null, null).issues, []);
  // ladder 传解析结果数组同样可用
  const again = checkPowerConsistency(novel, powerSystemLadder(LADDER_TEXT));
  assert.equal(again.ladder.length, 5);
});

test("checkPowerConsistency：不修改入参", () => {
  const novel = {
    notes: [{ type: "人物", title: "林晚", content: "境界：练气" }],
    chapters: [{ title: "一", content: "林晚金丹大成。" }],
  };
  const snapshot = JSON.stringify(novel);
  checkPowerConsistency(novel, LADDER_TEXT);
  assert.equal(JSON.stringify(novel), snapshot);
});

/* ---------- 3. 人物卡完整度 ---------- */

test("characterSheetCheck：完整人物卡得满分", () => {
  const full = [
    "姓名：林晚", "年龄：十七岁", "身份：青云宗外门弟子",
    "外貌：眉眼清冷，常穿青衣", "性格：外冷内热", "目标：查清灭门真相",
    "弱点：怕火，见火就僵住", "关系：师父沈舟，仇人赵衡",
    "口头禅：无妨", "能力：剑法与炼丹", "背景：幼年家破人亡",
    "秘密：体内封着一缕残魂",
  ].join("\n");
  const r = characterSheetCheck(full);
  assert.equal(r.score, 100);
  assert.deepEqual(r.missing, []);
  assert.equal(r.present.length, 12);
  assert.equal(r.total, 12);
});

test("characterSheetCheck：部分填写给出 score 与 missing/present", () => {
  const r = characterSheetCheck("姓名：林晚\n年龄：十七岁\n性格：外冷内热\n目标：查清真相");
  assert.equal(r.score, 33);
  assert.deepEqual(r.present, ["姓名", "年龄", "性格", "目标"]);
  for (const label of ["弱点", "关系", "口头禅"]) assert.ok(r.missing.includes(label));
  assert.equal(r.present.length + r.missing.length, r.total);
  assert.equal(r.details.length, CHARACTER_SHEET_FIELDS.length);
});

test("characterSheetCheck：同义词与自然写法也算提及", () => {
  const r = characterSheetCheck(
    "她名叫阿梨，今年十八岁，是个江湖郎中。脾气倔，梦想是开一家医馆。" +
    "软肋是弟弟，常说「先救人再说」。擅长针灸，身世成谜，藏着一个不为人知的秘密。" +
    "长相清秀，朋友遍布三教九流。"
  );
  for (const label of ["姓名", "年龄", "性格", "目标", "弱点", "口头禅", "能力", "背景", "秘密", "外貌", "关系"]) {
    assert.ok(r.present.includes(label), label + " 应算已提及，present=" + r.present);
  }
});

test("characterSheetCheck：空骨架（待填写/暂无）不算填写；卡对象入参；空输入", () => {
  const r = characterSheetCheck("姓名：林晚\n性格：（待填写）\n口头禅：暂无\n弱点：");
  assert.deepEqual(r.present, ["姓名"]);
  assert.ok(r.missing.includes("性格") && r.missing.includes("口头禅") && r.missing.includes("弱点"));

  // 模板渲染出的空骨架得分应很低（只有姓名填了）
  const card = renderTemplate("character-bio", { name: "林晚" });
  assert.ok(characterSheetCheck(card.content).score <= 17);

  // 卡对象：标题提供姓名信息
  const byCard = characterSheetCheck({ title: "林晚", content: "性格：沉稳\n年龄：二十岁" });
  assert.ok(byCard.present.includes("性格") && byCard.present.includes("年龄"));

  assert.equal(characterSheetCheck("").score, 0);
  assert.equal(characterSheetCheck(null).missing.length, 12);
  assert.equal(characterSheetCheck(undefined).score, 0);
});

/* ---------- 4. 地理关系图 ---------- */

test("geographyGraph：地名提及连边、计数、孤立节点保留", () => {
  const notes = [
    { id: 1, type: "世界观", title: "临渊城", content: "北望落霞山，南通青云宗。落霞山云雾缭绕，临渊城夜市繁华。" },
    { id: 2, type: "世界观", title: "落霞山", content: "山下即临渊城，山上有古寺。" },
    { id: 3, type: "世界观", title: "青云宗", content: "孤悬云海，不问世事。" },
    { id: 4, type: "人物", title: "林晚", content: "来自临渊城，师承青云宗。" },
  ];
  const g = geographyGraph(notes);
  assert.deepEqual(g.nodes.map((n) => n.name), ["临渊城", "落霞山", "青云宗"]); // 人物卡不入图
  assert.equal(g.nodes[0].noteId, 1);
  const edge = (a, b) => g.edges.find((e) => e.source === a && e.target === b);
  assert.equal(edge("临渊城", "落霞山").count, 2);
  assert.equal(edge("临渊城", "落霞山").weight, 2);
  assert.equal(edge("临渊城", "落霞山").from, "临渊城");
  assert.equal(edge("临渊城", "落霞山").to, "落霞山");
  assert.equal(edge("临渊城", "青云宗").count, 1);
  assert.equal(edge("落霞山", "临渊城").count, 1);
  assert.equal(edge("青云宗", "临渊城"), undefined); // 有向：没提及就不连
  assert.ok(!g.edges.some((e) => e.source === e.target)); // 无自环
  assert.equal(g.nodes.find((n) => n.name === "落霞山").mentionCount, 2);
  assert.equal(g.nodes.find((n) => n.name === "青云宗").mentionCount, 1);
});

test("geographyGraph：接受 novel 对象、同名卡合并、空输入", () => {
  const g = geographyGraph({
    notes: [
      { type: "世界观", title: "地点：望海镇", content: "与临渊城隔海相望。" },
      { type: "世界观", title: "望海镇设定", content: "镇外有落霞山余脉。" },
      { type: "世界观", title: "临渊城", content: "港口通望海镇。" },
      { type: "世界观", title: "落霞山", content: "" },
      { type: "大纲", title: "第一卷", content: "望海镇出发。" },
    ],
  });
  assert.deepEqual(g.nodes.map((n) => n.name), ["望海镇", "临渊城", "落霞山"]);
  const fromTown = g.edges.filter((e) => e.source === "望海镇").map((e) => e.target).sort();
  assert.deepEqual(fromTown, ["临渊城", "落霞山"]); // 两张同名卡内容合并
  assert.deepEqual(geographyGraph([]), { nodes: [], edges: [] });
  assert.deepEqual(geographyGraph(null), { nodes: [], edges: [] });
  assert.deepEqual(geographyGraph({}), { nodes: [], edges: [] });
});

/* ---------- 5. 灵感抽卡 ---------- */

test("inspirationCards：六类齐全，每类卡池至少 20 条且不重复", () => {
  assert.deepEqual(INSPIRATION_CATEGORIES, ["钩子", "冲突", "反转", "秘密", "金手指", "开局困境"]);
  for (const cat of INSPIRATION_CATEGORIES) {
    const pool = INSPIRATION_POOLS[cat];
    assert.ok(pool.length >= 20, cat + " 卡池只有 " + pool.length + " 条");
    assert.equal(new Set(pool).size, pool.length, cat + " 卡池有重复");
    for (const text of pool) assert.ok(typeof text === "string" && text.length >= 6);
  }
});

test("inspirationCards：默认每类抽 1 张，文本均来自对应卡池", () => {
  const cards = inspirationCards(42);
  assert.equal(cards.length, 6);
  assert.deepEqual(cards.map((c) => c.category), INSPIRATION_CATEGORIES);
  for (const card of cards) {
    assert.ok(INSPIRATION_POOLS[card.category].includes(card.text));
  }
});

test("inspirationCards：同 seed 可复现（含字符串 seed），不同 seed 结果不同", () => {
  for (const seed of [42, "墨间", 0, -7, "灵感-2026"]) {
    assert.deepEqual(inspirationCards(seed), inspirationCards(seed));
    assert.deepEqual(
      inspirationCards({ seed, count: 18 }),
      inspirationCards({ seed, count: 18 })
    );
  }
  assert.notDeepEqual(inspirationCards(1), inspirationCards(2));
  // 省略 seed 用固定默认种子，仍可复现
  assert.deepEqual(inspirationCards(), inspirationCards());
  assert.deepEqual(inspirationCards(), inspirationCards(1));
});

test("inspirationCards：count 轮转类别且同类不重复；category 指定单类", () => {
  const cards = inspirationCards({ seed: 7, count: 12 });
  assert.equal(cards.length, 12);
  for (const cat of INSPIRATION_CATEGORIES) {
    const texts = cards.filter((c) => c.category === cat).map((c) => c.text);
    assert.equal(texts.length, 2, cat);
    assert.equal(new Set(texts).size, 2, cat + " 同类重复");
  }
  const hooks = inspirationCards({ seed: 7, count: 5, category: "钩子" });
  assert.equal(hooks.length, 5);
  assert.ok(hooks.every((c) => c.category === "钩子"));
  assert.equal(new Set(hooks.map((c) => c.text)).size, 5);
  // 英文 category 别名
  assert.ok(inspirationCards({ seed: 7, count: 3, category: "twist" })
    .every((c) => c.category === "反转"));
  assert.deepEqual(inspirationCards({ seed: 7, count: 0 }), []);
  assert.equal(inspirationCards({ seed: 7, count: 9999 }).length, 120);
});

/* ---------- 通用 ---------- */

test("createRng：同 seed 同序列，取值在 [0,1)", () => {
  const a = createRng("seed-a");
  const b = createRng("seed-a");
  const seqA = Array.from({ length: 100 }, () => a());
  const seqB = Array.from({ length: 100 }, () => b());
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
});

test("源码不调用 Math.random（只用自实现 PRNG）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "world-tools.js"), "utf8");
  assert.ok(!/Math\.random\s*\(/.test(src));
});
