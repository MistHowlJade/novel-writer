"use strict";
/*
 * 墨间 · 本地封面生成纯函数模块（cover-tools）
 * 浏览器中挂到 window.MojianCoverTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 不依赖 DOM、localStorage 或任何第三方库；不发任何网络请求。
 *
 * 提供：
 *   renderCoverSvg(novel, options)  生成竖版小说封面 SVG 字符串（可下载 / 转 data URL）
 *   coverPalettes()                 至少 12 套配色 { name, bg, accent, text }（供 UI 选封面色）
 *   pickPaletteByGenre(genre)       按作品类型推荐一套配色
 *   svgToDataUrl(svg)               SVG 字符串 -> data:image/svg+xml;utf8,...（可直接作 img src）
 *   wrapTitle(title, maxCharsPerLine) 书名换行（中文按字、英文按词）
 *
 * novel 字段（全部可选，缺失有兜底）：
 *   title      书名（缺失/空白 -> 「未命名」）
 *   genre      类型标签（如「玄幻」；缺失则不画标签）
 *   intro      简介小字（options.showIntro 为 false 时不画；默认画，最多 3 行截断）
 *   author     作者名（缺失则不画；也可由 options.author 覆盖）
 *   coverColor 封面底色（仅接受 #rgb / #rrggbb / #rrggbbaa，其余忽略并回退到配色，
 *              避免把任意字符串拼进 SVG 属性造成注入）
 *
 * options：
 *   width  = 600        封面宽（钳制到 100..2000，非法值回退 600）
 *   height = 800        封面高（钳制到 100..3000，非法值回退 800）
 *   style  = 'classic'  'classic' | 'minimal' | 'ink' | 'gradient'，非法值回退 'classic'
 *   seed                装饰随机种子（数字或字符串）；同一 seed 必得同一 SVG。
 *                       缺省时由书名+类型派生，同一本书每次生成结果一致。
 *   layout              'auto'（默认）| 'vertical'（竖排）| 'horizontal'（横排）。
 *                       auto：classic/ink 且书名不含长英文词时竖排，其余横排。
 *   showIntro = true    是否画简介小字
 *   author              覆盖 novel.author
 *   palette             配色对象 { bg, accent, text } 或配色名（见 coverPalettes）；
 *                       优先级高于 coverColor；颜色仍须是合法 hex。
 *
 * 四种 style 的区分：
 *   classic   双线边框 + 四角纹 + 红色印章方块，底色纵向渐变
 *   minimal   纯色底 + 一根强调色短线，左对齐排版，无边框/印章/渐变/滤镜
 *   ink       水墨晕染（SVG 高斯模糊滤镜 + 半透明墨团）+ 底部山水剪影 + 印章，竖排书名
 *   gradient  底色到强调色的对角渐变 + seed 决定的星点 + 光晕圆
 *
 * 书名排版：横排最多 3 行、竖排最多 3 列，超长截断加省略号；字号自动缩放
 * （从大到小试，取第一个能放下的），长书名不会溢出画布。
 * 所有拼进 SVG 的文本与属性都经过 XML 转义。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianCoverTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  function toStr(v) { return v == null ? "" : String(v); }

  /* ---------------- 转义与颜色校验 ---------------- */

  // 剥 XML 1.0 非法字符：书名/作者带 U+000B/U+000C 等控制字符时，
  // 封面 SVG 进 EPUB 会让整包 XML 不良构。合法字符逐字保留。
  function cleanXmlText(s) {
    if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\uD800-\uDFFF]/.test(s)) return s;
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) continue;
      if (c === 0xFFFE || c === 0xFFFF) continue;
      if (c >= 0xD800 && c <= 0xDBFF) {
        const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (next < 0xDC00 || next > 0xDFFF) continue;
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        const prev = i > 0 ? s.charCodeAt(i - 1) : 0;
        if (prev < 0xD800 || prev > 0xDBFF) continue;
      }
      out += s[i];
    }
    return out;
  }

  // XML 文本/属性通用转义（属性一律用双引号包裹，故只需转义这五个）。
  function escapeXml(v) {
    return cleanXmlText(toStr(v))
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  function isHexColor(v) { return typeof v === "string" && HEX_RE.test(v.trim()); }

  // 解析为 { r, g, b }（0..255），非法返回 null。8 位 hex 的 alpha 忽略（封面不透明）。
  function parseHex(v) {
    if (!isHexColor(v)) return null;
    let h = v.trim().slice(1);
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    if (h.length === 8) h = h.slice(0, 6);
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
    };
  }
  function toHex(rgb) {
    const p = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return "#" + p(rgb.r) + p(rgb.g) + p(rgb.b);
  }
  // amount > 0 向白混合（变亮），< 0 向黑混合（变暗），范围 -1..1。
  function shade(hex, amount) {
    const c = parseHex(hex) || { r: 40, g: 44, b: 52 };
    const t = amount >= 0 ? 255 : 0;
    const k = Math.abs(Math.max(-1, Math.min(1, amount)));
    return toHex({ r: c.r + (t - c.r) * k, g: c.g + (t - c.g) * k, b: c.b + (t - c.b) * k });
  }
  // 相对亮度 0..1（sRGB 近似），用于给任意底色挑可读的文字色。
  function luminance(hex) {
    const c = parseHex(hex);
    if (!c) return 0;
    const f = (n) => { const s = n / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function readableTextOn(bg) { return luminance(bg) > 0.35 ? "#26221c" : "#f7f2e7"; }

  /* ---------------- 配色 ---------------- */

  const PALETTES = [
    { name: "墨夜",   bg: "#23272f", accent: "#c9a86a", text: "#f2ead8" },
    { name: "朱砂",   bg: "#8c2f26", accent: "#e8b04b", text: "#fbf3e2" },
    { name: "黛蓝",   bg: "#1f3a5f", accent: "#7fb3d5", text: "#eef4fb" },
    { name: "青瓷",   bg: "#dce8dd", accent: "#4a7c59", text: "#24382a" },
    { name: "宣纸",   bg: "#f3ead8", accent: "#a33b2e", text: "#33302a" },
    { name: "紫宸",   bg: "#3d2c5a", accent: "#c39bd3", text: "#f4eefc" },
    { name: "松烟",   bg: "#2e4038", accent: "#a8c3a0", text: "#eef5ec" },
    { name: "琥珀",   bg: "#7a4a12", accent: "#f0c75e", text: "#fdf6e3" },
    { name: "胭脂",   bg: "#a63d5c", accent: "#f2c4ce", text: "#fff5f7" },
    { name: "深海",   bg: "#0e2a38", accent: "#3fb6b2", text: "#e6f4f4" },
    { name: "灰烬",   bg: "#4a4a4f", accent: "#d8d3c3", text: "#f5f3ec" },
    { name: "苍穹",   bg: "#2b5ea7", accent: "#bcd7f5", text: "#f2f8ff" },
    { name: "暮山",   bg: "#574b3f", accent: "#d9b98a", text: "#f7efe2" },
    { name: "桃夭",   bg: "#f6dcd6", accent: "#c05b6e", text: "#4a2b30" },
    { name: "玄铁",   bg: "#16181d", accent: "#8e9aaf", text: "#e8ebf0" },
    { name: "新芽",   bg: "#eef3e2", accent: "#7a9a3d", text: "#33401f" },
  ];

  // 每次返回副本，调用方改动不会污染内部表。
  function coverPalettes() {
    return PALETTES.map((p) => ({ name: p.name, bg: p.bg, accent: p.accent, text: p.text }));
  }

  const GENRE_PALETTE = [
    [/玄幻|奇幻|异界|魔法/, "紫宸"],
    [/仙侠|修真|修仙|武侠|江湖/, "松烟"],
    [/都市|现实|职场|商战/, "黛蓝"],
    [/言情|爱情|甜宠|婚恋|总裁/, "胭脂"],
    [/悬疑|推理|刑侦|犯罪/, "玄铁"],
    [/科幻|星际|机甲|未来|末世/, "深海"],
    [/历史|古代|宫廷|穿越|架空/, "朱砂"],
    [/军事|战争|谍战/, "灰烬"],
    [/游戏|竞技|电竞|体育/, "苍穹"],
    [/灵异|恐怖|惊悚|鬼/, "墨夜"],
    [/二次元|动漫|轻小说/, "桃夭"],
    [/田园|种田|乡村|治愈/, "新芽"],
    [/武侠|江湖/, "暮山"],
  ];

  function paletteByName(name) {
    const hit = PALETTES.find((p) => p.name === name);
    return hit ? { name: hit.name, bg: hit.bg, accent: hit.accent, text: hit.text } : null;
  }

  // 按类型推荐配色；未知/缺失类型回退到第一套「墨夜」。返回副本。
  function pickPaletteByGenre(genre) {
    const g = toStr(genre).trim();
    if (g) {
      for (const [re, name] of GENRE_PALETTE) {
        if (re.test(g)) return paletteByName(name);
      }
    }
    return paletteByName(PALETTES[0].name);
  }

  /* ---------------- 确定性随机（seed 可复现） ---------------- */

  // 字符串种子 -> 32 位整数（FNV-1a）。
  function hashSeed(seed) {
    const s = toStr(seed);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  // mulberry32：小而稳定的 PRNG，同一 seed 序列恒定。
  function makeRng(seed) {
    let a = hashSeed(seed) || 1;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------------- 书名换行 ---------------- */

  // CJK / 全角 / 假名 / 谚文：按字断行，宽度计 1。
  const CJK_RE = /[\u1100-\u11ff\u2e80-\u9fff\ua000-\ua4ff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
  // 不可出现在行首的收尾标点（附着到上一行，允许超宽 1）。
  const NO_LINE_START = new Set(Array.from("，。、；：！？）】》」』·…,.!?;:%)]}"));
  // 不可出现在行尾的开引标点（尽量与下一字同行）。
  const NO_LINE_END = new Set(Array.from("（【《「『([{"));

  // 切 token：CJK 单字 / 英文词（可含内部 ' . -）/ 其它单字符。空白只作分隔标记。
  function tokenize(text) {
    const tokens = [];
    const chars = Array.from(text);
    let i = 0;
    let spaceBefore = false;
    while (i < chars.length) {
      const ch = chars[i];
      if (/\s/.test(ch)) { spaceBefore = true; i++; continue; }
      if (/[A-Za-z0-9]/.test(ch)) {
        let word = ch;
        i++;
        while (i < chars.length) {
          const c = chars[i];
          if (/[A-Za-z0-9]/.test(c)) { word += c; i++; }
          else if ((c === "'" || c === "’" || c === "-" || c === ".") &&
                   i + 1 < chars.length && /[A-Za-z0-9]/.test(chars[i + 1])) { word += c; i++; }
          else break;
        }
        tokens.push({ text: word, width: Array.from(word).length, spaceBefore });
      } else {
        tokens.push({ text: ch, width: 1, spaceBefore });
        i++;
      }
      spaceBefore = false;
    }
    return tokens;
  }

  /*
   * wrapTitle(title, maxCharsPerLine) -> string[]
   * - 中文按字、英文按词换行；词与词之间保留一个空格（中文与英文相邻不加空格）。
   * - 超过 maxCharsPerLine 的英文长词硬切分。
   * - 收尾标点不落行首（附着上一行），开引标点不落行尾。
   * - 显式换行符分段处理；空白书名返回 []。
   * - maxCharsPerLine 非法（非有限数 / < 1）时按 1 处理。
   * 宽度口径：每个 CJK 字计 1，英文词按字母数计。
   */
  function wrapTitle(title, maxCharsPerLine) {
    const max = Number.isFinite(maxCharsPerLine) ? Math.max(1, Math.floor(maxCharsPerLine)) : 1;
    const raw = toStr(title);
    if (!raw.trim()) return [];
    const lines = [];
    for (const segment of raw.split(/\r\n|\r|\n/)) {
      const tokens = tokenize(segment);
      let cur = "";
      let curW = 0;
      const flush = () => { if (cur) { lines.push(cur); cur = ""; curW = 0; } };
      for (const tok of tokens) {
        const first = Array.from(tok.text)[0];
        // 收尾标点：永远附着当前行（哪怕超宽 1）；当前行为空且已有上一行时附着上一行。
        if (NO_LINE_START.has(first) && tok.width === 1) {
          if (cur) { cur += tok.text; curW += 1; }
          else if (lines.length) lines[lines.length - 1] += tok.text;
          else { cur = tok.text; curW = 1; }
          continue;
        }
        // 超长英文词：先收尾当前行，再硬切，最后一截留在当前行可与后续拼接。
        if (tok.width > max) {
          flush();
          const chars = Array.from(tok.text);
          for (let k = 0; k < chars.length; k += max) {
            const chunk = chars.slice(k, k + max).join("");
            if (k + max < chars.length) lines.push(chunk);
            else { cur = chunk; curW = Array.from(chunk).length; }
          }
          continue;
        }
        const needSpace = cur && tok.spaceBefore && !CJK_RE.test(first) &&
          !CJK_RE.test(Array.from(cur).pop());
        const addW = tok.width + (needSpace ? 1 : 0);
        // 开引标点若恰好填满本行，提前换行让它与下一字同行。
        const wouldStrandOpener = NO_LINE_END.has(first) && curW + addW >= max;
        if (cur && (curW + addW > max || wouldStrandOpener)) flush();
        if (cur && needSpace) { cur += " "; curW += 1; }
        cur += tok.text;
        curW += tok.width;
      }
      flush();
    }
    return lines;
  }

  // 截断到 maxLines 行，最后一行加省略号（必要时先去掉末字腾位置）。
  function capLines(lines, maxLines, maxCharsPerLine) {
    if (lines.length <= maxLines) return { lines, truncated: false };
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    if (Array.from(last).length >= maxCharsPerLine) {
      last = Array.from(last).slice(0, Math.max(0, maxCharsPerLine - 1)).join("");
    }
    kept[maxLines - 1] = last + "…";
    return { lines: kept, truncated: true };
  }

  /* ---------------- 排版估算 ---------------- */

  // 单字相对字号的估算宽度（em）：CJK 1，拉丁/数字约 0.55，空格 0.3，其余 0.5。
  function charEm(ch) {
    if (CJK_RE.test(ch)) return 1;
    if (/\s/.test(ch)) return 0.3;
    if (/[A-Za-z0-9]/.test(ch)) return 0.55;
    return 0.5;
  }
  function estWidthEm(text) {
    return Array.from(text).reduce((sum, ch) => sum + charEm(ch), 0);
  }

  const SERIF = "'Noto Serif SC','Songti SC','STSong',SimSun,serif";
  const SANS = "'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
  const STYLES = ["classic", "minimal", "ink", "gradient"];
  const MAX_TITLE_LINES = 3;

  function clampDim(v, fallback, lo, hi) {
    const n = typeof v === "number" ? v : NaN;
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  }
  const r1 = (n) => Math.round(n * 10) / 10; // 坐标保留 1 位小数，输出稳定简洁

  // 解析最终配色：options.palette（对象/名字）> novel.coverColor > 按类型推荐。
  function resolvePalette(novel, options) {
    let base = pickPaletteByGenre(novel.genre);
    if (isHexColor(novel.coverColor)) {
      const bg = novel.coverColor.trim();
      const named = PALETTES.find((p) => p.bg.toLowerCase() === bg.toLowerCase());
      base = named
        ? { name: named.name, bg: named.bg, accent: named.accent, text: named.text }
        : { name: "自定义", bg, accent: shade(bg, luminance(bg) > 0.35 ? -0.35 : 0.45), text: readableTextOn(bg) };
    }
    const p = options.palette;
    if (typeof p === "string") {
      const named = paletteByName(p.trim());
      if (named) base = named;
    } else if (p && typeof p === "object") {
      if (isHexColor(p.bg)) base.bg = p.bg.trim();
      if (isHexColor(p.accent)) base.accent = p.accent.trim();
      if (isHexColor(p.text)) base.text = p.text.trim();
      else if (isHexColor(p.bg)) base.text = readableTextOn(base.bg);
      if (typeof p.name === "string" && p.name) base.name = p.name;
    }
    return base;
  }

  /* ---------------- 封面渲染 ---------------- */

  function renderCoverSvg(novel, options) {
    const book = novel && typeof novel === "object" ? novel : {};
    const opts = options && typeof options === "object" ? options : {};
    const width = clampDim(opts.width, 600, 100, 2000);
    const height = clampDim(opts.height, 800, 100, 3000);
    const style = STYLES.includes(opts.style) ? opts.style : "classic";
    const title = toStr(book.title).trim() || "未命名";
    const genre = toStr(book.genre).trim();
    const author = toStr(opts.author != null ? opts.author : book.author).trim();
    const intro = opts.showIntro === false ? "" : toStr(book.intro).replace(/\s+/g, " ").trim();
    const pal = resolvePalette(book, opts);
    const seed = opts.seed != null ? opts.seed : title + "|" + genre;
    const rng = makeRng(seed);
    const uid = hashSeed(seed).toString(36); // 渐变/滤镜 id 后缀，避免多张内嵌 SVG 互相串扰

    // 书名方向：auto 时 classic/ink 且无长英文词 -> 竖排，其余横排。
    const hasLongLatin = /[A-Za-z]{5,}/.test(title);
    let layout = opts.layout === "vertical" || opts.layout === "horizontal" ? opts.layout : "auto";
    if (layout === "auto") {
      layout = (style === "classic" || style === "ink") && !hasLongLatin ? "vertical" : "horizontal";
    }

    const margin = width * 0.09;
    const parts = [];
    const push = (s) => parts.push(s);

    /* ---- 背景 ---- */
    if (style === "minimal") {
      push(`<rect class="cover-bg" width="${width}" height="${height}" fill="${pal.bg}"/>`);
    } else if (style === "gradient") {
      push(`<defs><linearGradient id="bg-${uid}" x1="0" y1="0" x2="1" y2="1">` +
        `<stop offset="0" stop-color="${shade(pal.bg, 0.18)}"/>` +
        `<stop offset="0.55" stop-color="${pal.bg}"/>` +
        `<stop offset="1" stop-color="${pal.accent}"/></linearGradient></defs>`);
      push(`<rect class="cover-bg" width="${width}" height="${height}" fill="url(#bg-${uid})"/>`);
      // 光晕圆（位置由 seed 决定）
      for (let i = 0; i < 3; i++) {
        push(`<circle class="cover-glow" cx="${r1(rng() * width)}" cy="${r1(rng() * height * 0.7)}" ` +
          `r="${r1(width * (0.18 + rng() * 0.22))}" fill="${pal.accent}" opacity="0.16"/>`);
      }
      // 星点
      for (let i = 0; i < 42; i++) {
        push(`<circle class="cover-star" cx="${r1(rng() * width)}" cy="${r1(rng() * height)}" ` +
          `r="${r1(0.8 + rng() * 1.9)}" fill="${pal.text}" opacity="${r1(0.25 + rng() * 0.65)}"/>`);
      }
    } else if (style === "ink") {
      push(`<defs><filter id="ink-${uid}" x="-20%" y="-20%" width="140%" height="140%">` +
        `<feGaussianBlur stdDeviation="${r1(width * 0.045)}"/></filter></defs>`);
      push(`<rect class="cover-bg" width="${width}" height="${height}" fill="${pal.bg}"/>`);
      // 水墨晕染：半透明墨团 + 高斯模糊
      const inkColor = luminance(pal.bg) > 0.35 ? "#2b2b28" : shade(pal.bg, 0.55);
      for (let i = 0; i < 6; i++) {
        push(`<ellipse class="cover-inkwash" cx="${r1(rng() * width)}" cy="${r1(rng() * height * 0.75)}" ` +
          `rx="${r1(width * (0.16 + rng() * 0.3))}" ry="${r1(height * (0.05 + rng() * 0.11))}" ` +
          `fill="${inkColor}" opacity="${r1(0.1 + rng() * 0.16)}" filter="url(#ink-${uid})"/>`);
      }
    } else { // classic：底色纵向渐变
      push(`<defs><linearGradient id="bg-${uid}" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0" stop-color="${shade(pal.bg, 0.14)}"/>` +
        `<stop offset="1" stop-color="${shade(pal.bg, -0.18)}"/></linearGradient></defs>`);
      push(`<rect class="cover-bg" width="${width}" height="${height}" fill="url(#bg-${uid})"/>`);
    }

    /* ---- 底部山水剪影（ink） ---- */
    if (style === "ink") {
      const ridge = (baseY, amp, opacity, cls) => {
        const steps = 7;
        let d = `M0 ${height} L0 ${r1(baseY)}`;
        for (let i = 1; i <= steps; i++) {
          const x = (width / steps) * i;
          const y = baseY - rng() * amp;
          d += ` L${r1(x)} ${r1(y)}`;
        }
        d += ` L${width} ${height} Z`;
        return `<path class="${cls}" d="${d}" fill="${pal.accent}" opacity="${opacity}"/>`;
      };
      push(ridge(height * 0.86, height * 0.1, 0.35, "cover-mountain cover-mountain-far"));
      push(ridge(height * 0.93, height * 0.08, 0.6, "cover-mountain cover-mountain-near"));
    }

    /* ---- 边框与角纹（classic） ---- */
    if (style === "classic") {
      const m1 = width * 0.045, m2 = width * 0.065;
      push(`<rect class="cover-frame" x="${r1(m1)}" y="${r1(m1)}" width="${r1(width - m1 * 2)}" ` +
        `height="${r1(height - m1 * 2)}" fill="none" stroke="${pal.accent}" stroke-width="2"/>`);
      push(`<rect class="cover-frame-inner" x="${r1(m2)}" y="${r1(m2)}" width="${r1(width - m2 * 2)}" ` +
        `height="${r1(height - m2 * 2)}" fill="none" stroke="${pal.accent}" stroke-width="1" opacity="0.7"/>`);
      const c = width * 0.055; // 四角 L 形纹
      const corners = [
        [m1, m1, 1, 1], [width - m1, m1, -1, 1], [m1, height - m1, 1, -1], [width - m1, height - m1, -1, -1],
      ];
      for (const [x, y, sx, sy] of corners) {
        push(`<path class="cover-corner" d="M${r1(x + sx * c)} ${r1(y)} L${r1(x)} ${r1(y)} L${r1(x)} ${r1(y + sy * c)}" ` +
          `fill="none" stroke="${pal.accent}" stroke-width="3"/>`);
      }
    }

    /* ---- 类型标签 ---- */
    if (genre) {
      const fs = Math.max(13, width * 0.032);
      const label = Array.from(genre).slice(0, 8).join("");
      const tw = estWidthEm(label) * fs + fs * 1.6;
      const leftAligned = style === "minimal" || style === "ink";
      const bx = leftAligned ? margin : (width - tw) / 2;
      const by = height * 0.055;
      push(`<g class="cover-genre">` +
        `<rect x="${r1(bx)}" y="${r1(by)}" width="${r1(tw)}" height="${r1(fs * 1.9)}" rx="${r1(fs * 0.95)}" ` +
        `fill="none" stroke="${pal.accent}" stroke-width="1.5"/>` +
        `<text x="${r1(bx + tw / 2)}" y="${r1(by + fs * 1.32)}" text-anchor="middle" ` +
        `font-family="${SANS}" font-size="${r1(fs)}" letter-spacing="2" fill="${pal.accent}">${escapeXml(label)}</text></g>`);
    }

    /* ---- 书名 ---- */
    let titleBottomY; // 书名块底部 y
    let titleMeta = { lines: 0, truncated: false };
    if (layout === "vertical") {
      const availH = height * 0.6;
      let font = width * 0.055, lines = [], truncated = false, perCol = 1;
      for (let f = width * 0.16; f >= width * 0.05; f -= width * 0.005) {
        perCol = Math.max(2, Math.floor(availH / (f * 1.18)));
        const wrapped = wrapTitle(title, perCol);
        font = f;
        if (wrapped.length <= MAX_TITLE_LINES) { lines = wrapped; truncated = false; break; }
        const capped = capLines(wrapped, MAX_TITLE_LINES, perCol);
        lines = capped.lines; truncated = capped.truncated;
      }
      const step = font * 1.45;
      const centerX = style === "ink" ? width * 0.68 : width / 2;
      const topY = height * 0.16;
      let maxColLen = 0;
      lines.forEach((line, col) => {
        // 第一列在最右，逐列向左（传统竖排阅读序）
        const x = centerX + ((lines.length - 1) / 2 - col) * step;
        const chars = Array.from(line);
        maxColLen = Math.max(maxColLen, chars.length);
        const tspans = chars.map((ch, i) =>
          `<tspan x="${r1(x)}" dy="${i === 0 ? 0 : r1(font * 1.18)}">${escapeXml(ch)}</tspan>`).join("");
        push(`<text class="cover-title" x="${r1(x)}" y="${r1(topY + font)}" text-anchor="middle" ` +
          `font-family="${SERIF}" font-size="${r1(font)}" font-weight="bold" fill="${pal.text}">${tspans}</text>`);
      });
      titleBottomY = topY + maxColLen * font * 1.18;
      titleMeta = { lines: lines.length, truncated };
    } else {
      const availW = width - margin * 2;
      const latinHeavy = estWidthEm(title) < Array.from(title).length * 0.75;
      let font = width * 0.05, lines = [], truncated = false, perLine = 2;
      for (let f = width * 0.155; f >= width * 0.045; f -= width * 0.005) {
        perLine = latinHeavy ? Math.max(4, Math.floor(availW / (f * 0.58))) : Math.max(2, Math.floor(availW / f));
        const wrapped = wrapTitle(title, perLine);
        const fitsWidth = wrapped.every((l) => estWidthEm(l) * f <= availW * 1.02);
        font = f;
        if (wrapped.length <= MAX_TITLE_LINES && fitsWidth) { lines = wrapped; truncated = false; break; }
        const capped = capLines(wrapped, MAX_TITLE_LINES, perLine);
        lines = capped.lines; truncated = capped.truncated;
      }
      const leftAligned = style === "minimal";
      const x = leftAligned ? margin : width / 2;
      const anchor = leftAligned ? "start" : "middle";
      const startY = style === "minimal" ? height * 0.3 : height * 0.34;
      if (style === "minimal") {
        push(`<rect class="cover-accent-bar" x="${r1(margin)}" y="${r1(startY - font * 0.9)}" ` +
          `width="${r1(width * 0.14)}" height="${r1(Math.max(3, width * 0.008))}" fill="${pal.accent}"/>`);
      }
      lines.forEach((line, i) => {
        push(`<text class="cover-title" x="${r1(x)}" y="${r1(startY + i * font * 1.3)}" text-anchor="${anchor}" ` +
          `font-family="${SERIF}" font-size="${r1(font)}" font-weight="bold" fill="${pal.text}">${escapeXml(line)}</text>`);
      });
      titleBottomY = startY + lines.length * font * 1.3;
      titleMeta = { lines: lines.length, truncated };
    }

    /* ---- 印章方块（classic / ink） ---- */
    if (style === "classic" || style === "ink") {
      const sealChar = Array.from(author || genre || "著")[0] || "著";
      const size = width * 0.085;
      const sx = style === "ink" ? width * 0.68 - size / 2 : width - margin - size;
      const sy = style === "ink"
        ? Math.min(titleBottomY + height * 0.03, height * 0.72)
        : height * 0.76;
      push(`<g class="cover-seal" transform="rotate(-3 ${r1(sx + size / 2)} ${r1(sy + size / 2)})">` +
        `<rect x="${r1(sx)}" y="${r1(sy)}" width="${r1(size)}" height="${r1(size)}" rx="${r1(size * 0.12)}" fill="#b03a2e"/>` +
        `<text x="${r1(sx + size / 2)}" y="${r1(sy + size * 0.72)}" text-anchor="middle" ` +
        `font-family="${SERIF}" font-size="${r1(size * 0.58)}" fill="#fdf6ec">${escapeXml(sealChar)}</text></g>`);
    }

    /* ---- 简介小字 ---- */
    if (intro) {
      const fs = Math.max(12, width * 0.027);
      const perLine = Math.max(6, Math.floor((width - margin * 2.4) / fs));
      const wrapped = wrapTitle(intro, perLine);
      const { lines, truncated } = capLines(wrapped, 3, perLine);
      const leftAligned = style === "minimal";
      const x = leftAligned ? margin : width / 2;
      const anchor = leftAligned ? "start" : "middle";
      const baseY = height * 0.8;
      lines.forEach((line, i) => {
        push(`<text class="cover-intro" x="${r1(x)}" y="${r1(baseY + i * fs * 1.55)}" text-anchor="${anchor}" ` +
          `font-family="${SANS}" font-size="${r1(fs)}" fill="${pal.text}" opacity="0.82" ` +
          `data-truncated="${truncated && i === lines.length - 1}">${escapeXml(line)}</text>`);
      });
    }

    /* ---- 作者名 ---- */
    if (author) {
      const fs = Math.max(14, width * 0.036);
      const label = Array.from(author).slice(0, 12).join("");
      const leftAligned = style === "minimal";
      const x = leftAligned ? margin : width / 2;
      const anchor = leftAligned ? "start" : "middle";
      if (style !== "minimal") {
        push(`<line class="cover-author-rule" x1="${r1(width / 2 - width * 0.09)}" y1="${r1(height * 0.905)}" ` +
          `x2="${r1(width / 2 + width * 0.09)}" y2="${r1(height * 0.905)}" stroke="${pal.accent}" stroke-width="1.5"/>`);
      }
      push(`<text class="cover-author" x="${r1(x)}" y="${r1(height * 0.945)}" text-anchor="${anchor}" ` +
        `font-family="${SERIF}" font-size="${r1(fs)}" letter-spacing="3" fill="${pal.text}">${escapeXml(label)} 著</text>`);
    }

    const aria = escapeXml(title + (genre ? "，" + genre : "") + (author ? "，" + author + "著" : ""));
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
      `viewBox="0 0 ${width} ${height}" role="img" aria-label="${aria}" ` +
      `data-style="${style}" data-layout="${layout}" data-title-lines="${titleMeta.lines}" ` +
      `data-title-truncated="${titleMeta.truncated}">` +
      `<title>${escapeXml(title)}</title>` + parts.join("") + `</svg>`;
  }

  /* ---------------- data URL ---------------- */

  // encodeURIComponent 处理 # < > 引号与中文等，可直接作 <img src> 或 CSS url()。
  function svgToDataUrl(svg) {
    return "data:image/svg+xml;utf8," + encodeURIComponent(toStr(svg));
  }

  return {
    renderCoverSvg,
    coverPalettes,
    pickPaletteByGenre,
    svgToDataUrl,
    wrapTitle,
    escapeXml,
    STYLES: Object.freeze(STYLES.slice()),
    DEFAULTS: Object.freeze({ width: 600, height: 800, style: "classic", maxTitleLines: MAX_TITLE_LINES }),
  };
});
