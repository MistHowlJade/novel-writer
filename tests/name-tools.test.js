"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  generatePersonNames,
  generatePlaceNames,
  generateItemNames,
  generateBookTitles,
  nameScore,
  createRng,
  SURNAMES,
  COMPOUND_SURNAMES,
  GIVEN_NAME_POOLS,
  PERSON_STYLES,
} = require("../name-tools.js");

const uniq = (arr) => new Set(arr).size;

/* ---------- 可复现性：同 seed 同结果、不同 seed 不同 ---------- */

test("同 seed 可复现：四个生成函数结果完全一致（含字符串 seed）", () => {
  for (const seed of [42, "墨间", 0, -7]) {
    assert.deepEqual(generatePersonNames({ count: 20, seed }), generatePersonNames({ count: 20, seed }));
    assert.deepEqual(generatePlaceNames({ count: 20, seed }), generatePlaceNames({ count: 20, seed }));
    assert.deepEqual(generateItemNames({ count: 20, seed }), generateItemNames({ count: 20, seed }));
    assert.deepEqual(
      generateBookTitles({ count: 20, seed, keywords: ["剑"] }),
      generateBookTitles({ count: 20, seed, keywords: ["剑"] })
    );
  }
});

test("不同 seed 结果不同", () => {
  assert.notDeepEqual(generatePersonNames({ count: 20, seed: 1 }), generatePersonNames({ count: 20, seed: 2 }));
  assert.notDeepEqual(generatePlaceNames({ count: 20, seed: 1 }), generatePlaceNames({ count: 20, seed: 2 }));
  assert.notDeepEqual(generateItemNames({ count: 20, seed: 1 }), generateItemNames({ count: 20, seed: 2 }));
  assert.notDeepEqual(generateBookTitles({ count: 20, seed: 1 }), generateBookTitles({ count: 20, seed: 2 }));
});

test("省略 seed 使用固定默认种子，仍可复现（UI 换批需传变化的 seed）", () => {
  assert.deepEqual(generatePersonNames({ count: 10 }), generatePersonNames({ count: 10 }));
  assert.deepEqual(generatePersonNames(), generatePersonNames({ seed: 1 }));
});

test("createRng：同 seed 同序列，取值在 [0,1)", () => {
  const a = createRng("seed-a");
  const b = createRng("seed-a");
  const seqA = Array.from({ length: 100 }, () => a());
  const seqB = Array.from({ length: 100 }, () => b());
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
  assert.ok(uniq(seqA) > 90);
});

test("源码不调用 Math.random（只用自实现 PRNG）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "name-tools.js"), "utf8");
  assert.ok(!/Math\.random\s*\(/.test(src));
});

/* ---------- count 与去重 ---------- */

test("count：默认 20、0 返回空、超上限钳制到 200、非法值回退默认", () => {
  assert.equal(generatePersonNames({ seed: 1 }).length, 20);
  assert.equal(generatePersonNames({ count: 0, seed: 1 }).length, 0);
  assert.equal(generatePersonNames({ count: -5, seed: 1 }).length, 0);
  assert.equal(generatePersonNames({ count: 999, seed: 1 }).length, 200);
  assert.equal(generatePersonNames({ count: "abc", seed: 1 }).length, 20);
  assert.equal(generatePersonNames(null).length, 20);
  assert.equal(generatePersonNames(undefined).length, 20);
  assert.equal(generatePlaceNames({ count: 7, seed: 1 }).length, 7);
  assert.equal(generateItemNames({ count: 7, seed: 1 }).length, 7);
  assert.equal(generateBookTitles({ count: 7, seed: 1 }).length, 7);
});

test("去重：大批量生成无重复", () => {
  const people = generatePersonNames({ count: 200, seed: 3 });
  assert.equal(uniq(people.map((p) => p.name)), people.length);
  const places = generatePlaceNames({ count: 200, seed: 3 });
  assert.equal(uniq(places.map((p) => p.name)), places.length);
  const items = generateItemNames({ count: 200, seed: 3 });
  assert.equal(uniq(items.map((i) => i.name)), items.length);
  const titles = generateBookTitles({ count: 100, seed: 3, keywords: ["剑", "长安"] });
  assert.equal(uniq(titles.map((t) => t.title)), titles.length);
});

/* ---------- 人名：字库、形状、性别/风格过滤、复姓 ---------- */

test("字库规模：每组至少 40 字且不重复、带字义；姓氏库足够大", () => {
  for (const style of PERSON_STYLES) {
    for (const gender of ["male", "female"]) {
      const pool = GIVEN_NAME_POOLS[style][gender];
      assert.ok(pool.length >= 40, `${style}/${gender} 只有 ${pool.length} 字`);
      assert.equal(uniq(pool.map((e) => e.char)), pool.length);
      assert.ok(pool.every((e) => Array.from(e.char).length === 1 && e.meaning.length >= 1));
    }
  }
  assert.ok(SURNAMES.length >= 100);
  assert.ok(COMPOUND_SURNAMES.length >= 30);
  for (const s of ["欧阳", "司马", "诸葛", "上官", "慕容"]) assert.ok(COMPOUND_SURNAMES.includes(s));
  assert.ok(Object.isFrozen(GIVEN_NAME_POOLS.modern.male));
});

test("人名形状：name=surname+givenName，meaningHint 含每个名字字及字义", () => {
  const people = generatePersonNames({ count: 50, seed: 11 });
  for (const p of people) {
    assert.equal(p.name, p.surname + p.givenName);
    assert.ok([1, 2].includes(Array.from(p.givenName).length));
    for (const ch of Array.from(p.givenName)) {
      assert.ok(p.meaningHint.includes(ch + "："), `${p.name} 的 meaningHint 缺 ${ch}`);
      assert.ok(!p.surname.includes(ch), `${p.name} 名字字与姓氏重复`);
    }
    const given = Array.from(p.givenName);
    if (given.length === 2) assert.notEqual(given[0], given[1]);
    assert.ok(SURNAMES.includes(p.surname) || COMPOUND_SURNAMES.includes(p.surname));
  }
  // 单字名与双字名混合
  const big = generatePersonNames({ count: 200, seed: 3 });
  assert.ok(big.some((p) => Array.from(p.givenName).length === 1));
  assert.ok(big.some((p) => Array.from(p.givenName).length === 2));
});

test("性别过滤：male/female 只用对应字库，any 两者都有", () => {
  for (const gender of ["male", "female"]) {
    const people = generatePersonNames({ count: 60, seed: 5, gender, style: "modern" });
    const poolChars = new Set(GIVEN_NAME_POOLS.modern[gender].map((e) => e.char));
    for (const p of people) {
      assert.equal(p.gender, gender);
      for (const ch of Array.from(p.givenName)) assert.ok(poolChars.has(ch), `${ch} 不在 modern/${gender} 字库`);
    }
  }
  const any = generatePersonNames({ count: 100, seed: 5, gender: "any" });
  assert.ok(any.some((p) => p.gender === "male") && any.some((p) => p.gender === "female"));
});

test("风格过滤：四种风格只用对应字库，非法风格回退 modern", () => {
  for (const style of PERSON_STYLES) {
    const people = generatePersonNames({ count: 40, seed: 6, style, gender: "female" });
    const poolChars = new Set(GIVEN_NAME_POOLS[style].female.map((e) => e.char));
    for (const p of people) {
      assert.equal(p.style, style);
      for (const ch of Array.from(p.givenName)) assert.ok(poolChars.has(ch), `${ch} 不在 ${style}/female 字库`);
    }
  }
  assert.ok(generatePersonNames({ count: 10, seed: 6, style: "bogus" }).every((p) => p.style === "modern"));
  assert.ok(generatePersonNames({ count: 10, seed: 6, gender: "bogus" })
    .every((p) => p.gender === "male" || p.gender === "female"));
});

test("指定姓氏与复姓：固定单姓、固定复姓、随机生成也会出现复姓", () => {
  const wang = generatePersonNames({ count: 30, seed: 8, surname: "王" });
  assert.ok(wang.every((p) => p.surname === "王" && p.name.startsWith("王")));
  const ouyang = generatePersonNames({ count: 30, seed: 8, surname: "欧阳", style: "ancient" });
  assert.ok(ouyang.every((p) => p.surname === "欧阳" && p.name.startsWith("欧阳")));
  assert.ok(ouyang.every((p) => Array.from(p.name).length >= 3 && Array.from(p.name).length <= 4));
  const big = generatePersonNames({ count: 200, seed: 3 });
  const compound = big.filter((p) => Array.from(p.surname).length > 1);
  assert.ok(compound.length > 0, "随机生成应出现复姓");
  assert.ok(compound.every((p) => COMPOUND_SURNAMES.includes(p.surname)));
  // 空/非字符串 surname 视为未指定
  assert.equal(generatePersonNames({ count: 5, seed: 8, surname: "  " }).length, 5);
  assert.equal(generatePersonNames({ count: 5, seed: 8, surname: 123 }).length, 5);
});

/* ---------- 地名 ---------- */

test("地名：风格过滤、后缀与 kind 一致、修仙含宗门、现代含街道感后缀", () => {
  for (const style of PERSON_STYLES) {
    const places = generatePlaceNames({ count: 60, seed: 9, style });
    for (const p of places) {
      assert.equal(p.style, style);
      assert.ok(p.name.endsWith(p.suffix) && p.name.length > p.suffix.length);
      assert.ok(p.kind.length >= 2);
    }
  }
  const xianxia = generatePlaceNames({ count: 100, seed: 9, style: "xianxia" });
  assert.ok(xianxia.some((p) => p.kind === "宗门" && /[宗门派]$/.test(p.name)));
  const modern = generatePlaceNames({ count: 100, seed: 9, style: "modern" });
  assert.ok(modern.some((p) => ["路", "街道", "巷", "大道"].includes(p.suffix)));
  assert.ok(modern.some((p) => ["市", "区", "县"].includes(p.suffix)));
  const any = generatePlaceNames({ count: 100, seed: 9, style: "bogus" });
  assert.ok(any.every((p) => PERSON_STYLES.includes(p.style)));
});

/* ---------- 物品名 ---------- */

test("物品名：kind 过滤、品阶格式、displayName 带品阶后缀", () => {
  const gradePatterns = {
    weapon: /^(凡器|灵器|法器|宝器|仙器|神器)$/,
    skill: /^(黄阶|玄阶|地阶|天阶|仙阶|神阶)(下品|中品|上品|极品)$/,
    pill: /^[一二三四五六七八九]品$/,
    treasure: /(法宝|仙器|神器|灵宝)$/,
  };
  for (const kind of Object.keys(gradePatterns)) {
    const items = generateItemNames({ count: 60, seed: 10, kind });
    for (const it of items) {
      assert.equal(it.kind, kind);
      assert.match(it.grade, gradePatterns[kind]);
      assert.equal(it.displayName, it.name + "·" + it.grade);
      assert.ok(Array.from(it.name).length >= 3);
    }
  }
  const pills = generateItemNames({ count: 60, seed: 10, kind: "pill" });
  assert.ok(pills.every((i) => /[丹丸散膏液锭]$/.test(i.name)));
  const weapons = generateItemNames({ count: 60, seed: 10, kind: "weapon" });
  assert.ok(weapons.every((i) => /[剑刀枪戟斧锤弓鞭扇琴笛箫杖钩刺轮伞]$/.test(i.name)));
  const any = generateItemNames({ count: 100, seed: 10, kind: "bogus" });
  assert.ok(any.every((i) => Object.keys(gradePatterns).includes(i.kind)));
  assert.ok(new Set(any.map((i) => i.kind)).size >= 3);
});

/* ---------- 书名 ---------- */

test("书名含关键词：多关键词、单字符串关键词、每个书名至少含一个", () => {
  const titles = generateBookTitles({ count: 60, seed: 12, keywords: ["剑", "长安"] });
  assert.ok(titles.every((t) => t.title.includes("剑") || t.title.includes("长安")));
  const single = generateBookTitles({ count: 40, seed: 12, keywords: "系统" });
  assert.ok(single.every((t) => t.title.includes("系统")));
  // 空关键词/非法关键词视为无关键词，仍能生成
  assert.equal(generateBookTitles({ count: 10, seed: 12, keywords: ["", "  ", 123] }).length, 10);
  assert.equal(generateBookTitles({ count: 10, seed: 12 }).length, 10);
});

test("书名：genre 过滤与中文别名、网文风与文艺风混合", () => {
  const xianxia = generateBookTitles({ count: 40, seed: 13, genre: "xianxia" });
  assert.ok(xianxia.every((t) => t.genre === "xianxia" && t.genreLabel === "仙侠"));
  const alias = generateBookTitles({ count: 40, seed: 13, genre: "仙侠" });
  assert.deepEqual(alias, xianxia);
  const big = generateBookTitles({ count: 100, seed: 13 });
  assert.ok(big.some((t) => t.form === "web") && big.some((t) => t.form === "literary"));
  assert.ok(big.every((t) => t.title.length >= 2 && ["网文风", "文艺风"].includes(t.formLabel)));
  const bogus = generateBookTitles({ count: 20, seed: 13, genre: "bogus" });
  assert.ok(bogus.every((t) => t.genre && t.genreLabel));
});

/* ---------- nameScore ---------- */

test("nameScore：常见好名字高分无警告", () => {
  const r = nameScore("王小明");
  assert.ok(r.score >= 90);
  assert.deepEqual(r.rareChars, []);
  assert.equal(r.length, 3);
  assert.deepEqual(r.tones, [2, 3, 2]);
  assert.ok(nameScore("张伟").score >= 90);
  assert.ok(nameScore("欧阳娜娜").score >= 80);
});

test("nameScore 警告：空、过短、过长", () => {
  assert.equal(nameScore("").score, 0);
  assert.ok(nameScore("").warnings.length > 0);
  assert.equal(nameScore(null).score, 0);
  assert.ok(nameScore("王").warnings.some((w) => w.includes("过短")));
  assert.ok(nameScore("王").score < 100);
  assert.ok(nameScore("王小明李华张").warnings.some((w) => w.includes("过长")));
});

test("nameScore 警告：叠字与非相邻重复字", () => {
  assert.ok(nameScore("王娜娜").warnings.some((w) => w.includes("叠字")));
  assert.ok(nameScore("王明王").warnings.some((w) => w.includes("重复字")));
  assert.ok(nameScore("王明王").score < nameScore("王小明").score);
});

test("nameScore 警告：生僻字与非汉字", () => {
  const rare = nameScore("王龘明");
  assert.ok(rare.warnings.some((w) => w.includes("生僻字")));
  assert.deepEqual(rare.rareChars, ["龘"]);
  assert.ok(rare.score <= 85);
  assert.ok(nameScore("王A明").warnings.some((w) => w.includes("非汉字")));
});

test("nameScore 警告：全名同声调；分数始终钳制在 0–100", () => {
  const same = nameScore("李伟"); // 李3 伟3
  assert.deepEqual(same.tones, [3, 3]);
  assert.ok(same.warnings.some((w) => w.includes("声调相同")));
  const garbage = nameScore("龘龘龘龘龘龘A1");
  assert.ok(garbage.score >= 0 && garbage.score <= 100);
  assert.ok(garbage.warnings.length >= 3);
});

test("生成的人名评分普遍较高（字库用字都在常用字表内）", () => {
  for (const style of PERSON_STYLES) {
    const people = generatePersonNames({ count: 50, seed: 21, style });
    for (const p of people) {
      const r = nameScore(p.name);
      assert.deepEqual(r.rareChars, [], `${p.name} 不应被标生僻字`);
      assert.ok(r.score >= 85, `${p.name} 评分 ${r.score} 过低`);
    }
  }
});
