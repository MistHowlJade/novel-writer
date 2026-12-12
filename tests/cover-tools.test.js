"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  renderCoverSvg, coverPalettes, pickPaletteByGenre, svgToDataUrl, wrapTitle, STYLES, DEFAULTS,
} = require("../cover-tools.js");

const BOOK = {
  title: "雾隐长安夜未央",
  genre: "悬疑",
  intro: "长安城里接连发生怪事，捕快沈砚奉命查案，却发现线索指向十年前的一桩旧案。",
  author: "沈砚",
  coverColor: "#23272f",
};
const titleTexts = (svg) =>
  [...svg.matchAll(/class="cover-title"[^>]*>([\s\S]*?)<\/text>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, ""));
const count = (svg, needle) => svg.split(needle).length - 1;

/* ---------- renderCoverSvg：结构与尺寸 ---------- */

test("默认尺寸 600x800，含 xmlns/viewBox/title 与书名/类型/作者/简介", () => {
  const svg = renderCoverSvg(BOOK);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="600" height="800" viewBox="0 0 600 800"/);
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes("<title>雾隐长安夜未央</title>"));
  assert.ok(svg.includes('class="cover-genre"') && svg.includes("悬疑"));
  assert.ok(svg.includes('class="cover-author"') && svg.includes("沈砚 著"));
  assert.ok(svg.includes('class="cover-intro"'));
  assert.equal(DEFAULTS.width, 600);
  assert.equal(DEFAULTS.height, 800);
});

test("自定义尺寸生效，非法/越界尺寸回退或钳制", () => {
  assert.match(renderCoverSvg(BOOK, { width: 300, height: 450 }), /width="300" height="450" viewBox="0 0 300 450"/);
  assert.match(renderCoverSvg(BOOK, { width: "x", height: NaN }), /width="600" height="800"/);
  assert.match(renderCoverSvg(BOOK, { width: 10, height: 99999 }), /width="100" height="3000"/);
});

test("缺失字段有兜底：无书名显示未命名，无类型/作者/简介不画对应元素", () => {
  for (const novel of [null, undefined, {}, { title: "  " }]) {
    const svg = renderCoverSvg(novel);
    assert.ok(svg.includes("未命名"));
    assert.ok(!svg.includes('class="cover-genre"'));
    assert.ok(!svg.includes('class="cover-author"'));
    assert.ok(!svg.includes('class="cover-intro"'));
  }
});

test("showIntro:false 不画简介；options.author 覆盖 novel.author", () => {
  assert.ok(!renderCoverSvg(BOOK, { showIntro: false }).includes('class="cover-intro"'));
  const svg = renderCoverSvg(BOOK, { author: "顾长安" });
  assert.ok(svg.includes("顾长安 著") && !svg.includes("沈砚 著"));
});

test("非法 style 回退 classic；STYLES 恰为四种", () => {
  assert.deepEqual([...STYLES], ["classic", "minimal", "ink", "gradient"]);
  assert.ok(renderCoverSvg(BOOK, { style: "neon" }).includes('data-style="classic"'));
});

/* ---------- 转义与颜色校验（防注入） ---------- */

test("书名/类型/作者/简介全转义，不产生原始标签", () => {
  const svg = renderCoverSvg({
    title: '<script>alert("x")</script>',
    genre: '"><img src=x>',
    author: "A&B'著",
    intro: "<b>简介</b> & 更多",
  }, { style: "minimal" });
  assert.ok(!svg.includes("<script>") && !svg.includes("<img") && !svg.includes("<b>"));
  assert.ok(svg.includes("&lt;script&gt;"));
  assert.ok(svg.includes("&quot;&gt;&lt;img"));
  assert.ok(svg.includes("A&amp;B&apos;著"));
  assert.ok(svg.includes("&lt;b&gt;简介&lt;/b&gt; &amp;更多"));
});

test("coverColor 只接受 hex：非法值不拼进 SVG，合法值作底色", () => {
  const bad = renderCoverSvg({ title: "书", genre: "玄幻", coverColor: 'red"/><script>' });
  assert.ok(!bad.includes("<script>") && !bad.includes("red\""));
  const good = renderCoverSvg({ title: "书", coverColor: "#8c2f26" }, { style: "minimal" });
  assert.ok(good.includes('fill="#8c2f26"'));
  // 自定义浅色底自动配深色文字（可读性）
  const light = renderCoverSvg({ title: "书", coverColor: "#f5f0e0" }, { style: "minimal" });
  assert.ok(light.includes('fill="#26221c"'));
});

test("options.palette 可按名字或对象指定，非法颜色忽略", () => {
  const byName = renderCoverSvg({ title: "书" }, { style: "minimal", palette: "朱砂" });
  assert.ok(byName.includes('fill="#8c2f26"'));
  const byObj = renderCoverSvg({ title: "书" },
    { style: "minimal", palette: { bg: "#102030", accent: "evil", text: "#ffffff" } });
  assert.ok(byObj.includes('fill="#102030"') && !byObj.includes("evil"));
});

/* ---------- 四种 style 差异 ---------- */

test("classic：双线边框 + 角纹 + 印章 + 纵向渐变，默认竖排", () => {
  const svg = renderCoverSvg(BOOK, { style: "classic" });
  assert.ok(svg.includes('data-layout="vertical"'));
  assert.ok(svg.includes('class="cover-frame"') && svg.includes('class="cover-frame-inner"'));
  assert.equal(count(svg, 'class="cover-corner"'), 4);
  assert.ok(svg.includes('class="cover-seal"') && svg.includes('fill="#b03a2e"'));
  assert.ok(svg.includes("<linearGradient"));
  assert.ok(!svg.includes('class="cover-star"') && !svg.includes("cover-mountain"));
});

test("minimal：纯色底 + 强调短线，无渐变/边框/印章/滤镜，横排左对齐", () => {
  const svg = renderCoverSvg(BOOK, { style: "minimal" });
  assert.ok(svg.includes('data-layout="horizontal"'));
  assert.ok(svg.includes('class="cover-accent-bar"'));
  assert.ok(svg.includes('text-anchor="start"'));
  for (const absent of ["<linearGradient", 'class="cover-frame"', 'class="cover-seal"', "<filter", 'class="cover-star"']) {
    assert.ok(!svg.includes(absent), absent);
  }
});

test("ink：模糊滤镜水墨晕染 + 山水剪影 + 印章，默认竖排", () => {
  const svg = renderCoverSvg(BOOK, { style: "ink" });
  assert.ok(svg.includes('data-layout="vertical"'));
  assert.ok(svg.includes("<filter") && svg.includes("feGaussianBlur"));
  assert.ok(count(svg, 'class="cover-inkwash"') >= 3);
  assert.ok(svg.includes("cover-mountain-far") && svg.includes("cover-mountain-near"));
  assert.ok(svg.includes('class="cover-seal"'));
  assert.ok(!svg.includes("<linearGradient"));
});

test("gradient：对角渐变 + 星点 + 光晕，横排", () => {
  const svg = renderCoverSvg(BOOK, { style: "gradient" });
  assert.ok(svg.includes('data-layout="horizontal"'));
  assert.ok(svg.includes("<linearGradient") && svg.includes('x2="1" y2="1"'));
  assert.ok(count(svg, 'class="cover-star"') >= 20);
  assert.ok(count(svg, 'class="cover-glow"') >= 1);
  assert.ok(!svg.includes('class="cover-seal"') && !svg.includes("cover-mountain"));
});

test("四种 style 输出互不相同", () => {
  const outs = STYLES.map((style) => renderCoverSvg(BOOK, { style, seed: 7 }));
  assert.equal(new Set(outs).size, 4);
});

test("layout 可强制横/竖排；长英文书名 auto 时横排", () => {
  assert.ok(renderCoverSvg(BOOK, { style: "minimal", layout: "vertical" }).includes('data-layout="vertical"'));
  assert.ok(renderCoverSvg(BOOK, { style: "classic", layout: "horizontal" }).includes('data-layout="horizontal"'));
  const en = renderCoverSvg({ title: "The Legend of the Sword King" }, { style: "classic" });
  assert.ok(en.includes('data-layout="horizontal"'));
});

/* ---------- 长书名不溢出 ---------- */

test("长书名横排最多 3 行且每行估算宽度不超画布可用宽", () => {
  const svg = renderCoverSvg(
    { title: "这是一个非常非常长的书名用来测试自动缩放与换行不会溢出画布边界的问题啊" },
    { style: "gradient" });
  const lines = titleTexts(svg);
  assert.ok(lines.length >= 1 && lines.length <= 3);
  assert.ok(svg.includes(`data-title-lines="${lines.length}"`));
  const font = Number(svg.match(/class="cover-title"[^>]*font-size="([\d.]+)"/)[1]);
  for (const line of lines) {
    // 中文每字约 1em；可用宽 = 600 - 2*54 = 492，留 2% 容差
    assert.ok(Array.from(line).length * font <= 492 * 1.02, `${line} @${font}`);
  }
});

test("超长书名竖排最多 3 列并截断加省略号", () => {
  const svg = renderCoverSvg({ title: "长".repeat(80) }, { style: "ink" });
  assert.ok(svg.includes('data-title-lines="3"'));
  assert.ok(svg.includes('data-title-truncated="true"'));
  assert.equal(titleTexts(svg).length, 3);
  assert.ok(titleTexts(svg).join("").includes("…"));
});

test("超长英文书名横排最多 3 行截断", () => {
  const svg = renderCoverSvg(
    { title: "The Incredibly Long and Winding Tale of the Sword King and His Many Companions Across the Realm" },
    { style: "minimal" });
  assert.ok(titleTexts(svg).length <= 3);
  assert.ok(svg.includes('data-title-truncated="true"'));
});

test("短书名字号大于长书名字号（自动缩放）", () => {
  const fontOf = (t) => Number(renderCoverSvg({ title: t }, { style: "minimal" })
    .match(/class="cover-title"[^>]*font-size="([\d.]+)"/)[1]);
  assert.ok(fontOf("星河") > fontOf("星河滚烫你是人间理想这是一个很长的书名"));
});

/* ---------- seed 复现 ---------- */

test("同 seed 结果完全一致，不同 seed 装饰不同（gradient/ink）", () => {
  for (const style of ["gradient", "ink"]) {
    const a = renderCoverSvg(BOOK, { style, seed: 42 });
    const b = renderCoverSvg(BOOK, { style, seed: 42 });
    const c = renderCoverSvg(BOOK, { style, seed: 43 });
    assert.equal(a, b);
    assert.notEqual(a, c);
  }
  // 字符串种子同样可复现
  assert.equal(
    renderCoverSvg(BOOK, { style: "gradient", seed: "abc" }),
    renderCoverSvg(BOOK, { style: "gradient", seed: "abc" }));
});

test("缺省 seed 由书名派生：同书稳定、不同书装饰不同", () => {
  assert.equal(renderCoverSvg(BOOK, { style: "gradient" }), renderCoverSvg(BOOK, { style: "gradient" }));
  assert.notEqual(
    renderCoverSvg(BOOK, { style: "gradient" }),
    renderCoverSvg({ ...BOOK, title: "另一本书" }, { style: "gradient" }));
});

/* ---------- 配色 ---------- */

test("coverPalettes 至少 12 套，字段齐全且为合法 hex，返回副本", () => {
  const pals = coverPalettes();
  assert.ok(pals.length >= 12);
  const names = new Set();
  for (const p of pals) {
    assert.ok(p.name && !names.has(p.name)); names.add(p.name);
    for (const k of ["bg", "accent", "text"]) assert.match(p[k], /^#[0-9a-f]{6}$/i);
  }
  pals[0].bg = "#000000";
  assert.notEqual(coverPalettes()[0].bg, "#000000"); // 改副本不污染内部表
});

test("pickPaletteByGenre 按类型推荐，未知类型回退默认套", () => {
  const names = new Set(coverPalettes().map((p) => p.name));
  for (const genre of ["玄幻", "仙侠", "都市", "言情", "悬疑", "科幻", "历史", "军事", "游戏", "灵异", "二次元"]) {
    assert.ok(names.has(pickPaletteByGenre(genre).name), genre);
  }
  assert.notEqual(pickPaletteByGenre("仙侠").name, pickPaletteByGenre("科幻").name);
  assert.equal(pickPaletteByGenre("不存在的类型xyz").name, coverPalettes()[0].name);
  assert.equal(pickPaletteByGenre("").name, coverPalettes()[0].name);
  assert.equal(pickPaletteByGenre(null).name, coverPalettes()[0].name);
  const p = pickPaletteByGenre("玄幻");
  p.bg = "#000000";
  assert.notEqual(pickPaletteByGenre("玄幻").bg, "#000000");
});

/* ---------- svgToDataUrl ---------- */

test("svgToDataUrl 编码 # 与中文，解码可还原原文", () => {
  const svg = renderCoverSvg(BOOK, { style: "gradient", seed: 1 });
  const url = svgToDataUrl(svg);
  assert.ok(url.startsWith("data:image/svg+xml;utf8,"));
  assert.ok(!url.slice("data:image/svg+xml;utf8,".length).includes("#"));
  assert.equal(decodeURIComponent(url.slice("data:image/svg+xml;utf8,".length)), svg);
  assert.equal(svgToDataUrl("<svg>#中文</svg>"),
    "data:image/svg+xml;utf8,%3Csvg%3E%23%E4%B8%AD%E6%96%87%3C%2Fsvg%3E");
  assert.equal(svgToDataUrl(null), "data:image/svg+xml;utf8,");
});

/* ---------- wrapTitle ---------- */

test("wrapTitle 中文按字换行", () => {
  assert.deepEqual(wrapTitle("雾隐长安夜未央", 4), ["雾隐长安", "夜未央"]);
  assert.deepEqual(wrapTitle("短", 4), ["短"]);
  assert.deepEqual(wrapTitle("", 4), []);
  assert.deepEqual(wrapTitle("   ", 4), []);
  assert.deepEqual(wrapTitle(null, 4), []);
});

test("wrapTitle 英文按词换行，保留词间空格，超长词硬切", () => {
  assert.deepEqual(wrapTitle("The Legend of Sword", 10), ["The Legend", "of Sword"]);
  assert.deepEqual(wrapTitle("hello   world", 20), ["hello world"]);
  assert.deepEqual(wrapTitle("supercalifragilistic", 5), ["super", "calif", "ragil", "istic"]);
  // 词内撇号不拆词
  assert.deepEqual(wrapTitle("don't stop", 5), ["don't", "stop"]);
});

test("wrapTitle 中英混排：相邻不加空格", () => {
  assert.deepEqual(wrapTitle("修仙者Legend归来", 6), ["修仙者", "Legend", "归来"]);
  // 空格在 CJK 前不占宽，按字填满一行
  assert.deepEqual(wrapTitle("第3章 开始", 4), ["第3章开", "始"]);
});

test("wrapTitle 标点不落行首、显式换行分段、非法 max 按 1", () => {
  assert.deepEqual(wrapTitle("你好，世界", 2), ["你好，", "世界"]);
  assert.deepEqual(wrapTitle("上卷\n下卷", 10), ["上卷", "下卷"]);
  assert.deepEqual(wrapTitle("你好", 0), ["你", "好"]);
  assert.deepEqual(wrapTitle("你好", NaN), ["你", "好"]);
  for (const line of wrapTitle("这是一个，带有标点的。长长标题啊", 4)) {
    assert.ok(!"，。、；：！？".includes(Array.from(line)[0]), line);
  }
});
