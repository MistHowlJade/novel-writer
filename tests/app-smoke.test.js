"use strict";
/* app.js 集成冒烟：Node DOM stub 加载 index.html 引用的全部脚本，
   验证启动、建书、写作保存、刷新恢复、畸形数据与配额溢出不崩。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const DIR = path.join(__dirname, "..");

class El {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase(); this.children = []; this._html = ""; this._text = "";
    this.value = ""; this.checked = false; this.hidden = false; this.disabled = false;
    this.id = ""; this.className = ""; this.dataset = {}; this.attrs = {}; this.listeners = {};
    this.parentNode = null; this.selectionStart = 0; this.selectionEnd = 0;
    this.scrollTop = 0; this.scrollHeight = 1000; this.clientHeight = 600;
    const set = new Set();
    this.classList = {
      add: (...c) => c.forEach(x => set.add(x)),
      remove: (...c) => c.forEach(x => set.delete(x)),
      toggle: (c, f) => { f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (f ? set.add(c) : set.delete(c)); },
      contains: c => set.has(c)
    };
    this.style = new Proxy({}, {
      get: (t, k) => k === "setProperty" ? (() => {}) : (t[k] || ""),
      set: (t, k, v) => { t[k] = v; return true; }
    });
  }
  set innerHTML(v) { this._html = String(v); this.children = []; }
  get innerHTML() { return this._html; }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text || this._html.replace(/<[^>]+>/g, ""); }
  querySelector(s) { return stubFor(s); }
  querySelectorAll() { return []; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  removeEventListener() {}
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c) { c.parentNode = this; this.children.unshift(c); return c; }
  remove() {}
  focus() {} select() {}
  click() { if (this.onclick) this.onclick({ target: this, preventDefault() {} }); }
  closest() { return null; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === "id") this.id = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  insertAdjacentHTML(pos, html) { this._html += html; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 300, bottom: 600, width: 300, height: 600 }; }
  scrollIntoView() {}
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  get firstChild() { return this.children[0] || null; }
}
let cache = new Map();
function stubFor(sel) { if (!cache.has(sel)) cache.set(sel, new El("div")); return cache.get(sel); }

function boot(store) {
  cache = new Map();
  const document = {
    querySelector: s => stubFor(s), querySelectorAll: () => [],
    getElementById: id => stubFor("#" + id),
    createElement: t => new El(t), createTextNode: t => ({ textContent: t }),
    body: new El("body"), head: new El("head"), documentElement: new El("html"),
    addEventListener() {}, removeEventListener() {}, activeElement: null, hidden: false, title: ""
  };
  const localStorage = {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    document, localStorage,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: "node-stub", clipboard: { writeText: async () => {} } },
    location: { protocol: "http:", hostname: "localhost", href: "http://localhost/" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: f => f(),
    getComputedStyle: () => ({ lineHeight: "30px", fontSize: "19px", paddingTop: "0px", paddingBottom: "0px" }),
    alert() {}, confirm: () => true, prompt: () => "测试",
    URL: { createObjectURL: () => "blob:stub", revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.parts = parts; } },
    FileReader: class {},
    fetch: async () => { throw new Error("offline stub"); },
    speechSynthesis: { speak() {}, cancel() {}, getVoices: () => [] },
    SpeechSynthesisUtterance: class {},
    innerWidth: 390, innerHeight: 800, devicePixelRatio: 2, scrollTo() {},
    addEventListener() {}, removeEventListener() {},
    Image: class {}, DOMParser: class {}, TextEncoder, TextDecoder, atob, btoa,
    crypto: { randomUUID: () => "uuid-" + Math.random() }
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  const html = fs.readFileSync(path.join(DIR, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length > 40, "index.html 应引用全部模块脚本");
  for (const s of scripts) {
    let code = fs.readFileSync(path.join(DIR, s), "utf8");
    if (s === "app.js") code += "\n;globalThis.__api={get state(){return state},saveState,render,createSample,addChapter,activeNovel,activeChapter,esc};";
    vm.runInContext(code, ctx, { filename: s });
  }
  return ctx;
}

test("app 冒烟：空书架启动→建示例→写作保存→刷新恢复", () => {
  const store = new Map();
  let ctx = boot(store);
  assert.equal(ctx.__api.state.novels.length, 0);
  ctx.__api.createSample();
  assert.equal(ctx.__api.state.novels.length, 1);
  const ch = ctx.__api.activeChapter();
  ch.content = "他推开门。\n\n“你来了。”林晚说。";
  assert.equal(ctx.__api.saveState(true), true);
  ctx = boot(store);
  assert.equal(ctx.__api.state.novels.length, 1);
  assert.match(ctx.__api.activeChapter().content, /林晚/);
});

test("app 冒烟：畸形 novels 条目不白屏、能保留的书保留", () => {
  const seed = {
    novels: [null, { id: "x" }, 42, { id: "y", title: "坏书", chapters: "nope", notes: null },
      { id: "z", title: "好书", chapters: [{ id: "c1", title: "第一章", content: "正文" }, null], notes: [null] }],
    activeNovelId: "z", activeChapterId: "c1", daily: {}, settings: {}, ai: {}
  };
  const store = new Map([["mojian-novel-writer-v1", JSON.stringify(seed)]]);
  const ctx = boot(store);
  ctx.__api.render();
  assert.equal(ctx.__api.state.novels.length, 3);
  assert.equal(ctx.__api.activeNovel().title, "好书");
  assert.equal(ctx.__api.activeChapter().content, "正文");
});

test("app 冒烟：localStorage 配额溢出时 saveState 不抛错且明示失败", () => {
  const store = new Map();
  const ctx = boot(store);
  ctx.__api.createSample();
  const orig = ctx.localStorage.setItem;
  ctx.localStorage.setItem = () => { const e = new Error("quota"); e.name = "QuotaExceededError"; throw e; };
  assert.equal(ctx.__api.saveState(true), false);
  ctx.localStorage.setItem = orig;
  assert.equal(ctx.__api.saveState(true), true);
});

test("app 冒烟：损坏 JSON 启动时备份原始文本并以空书架启动", () => {
  const store = new Map([["mojian-novel-writer-v1", "{broken json!!!"]]);
  const ctx = boot(store);
  assert.equal(ctx.__api.state.novels.length, 0);
  assert.match(store.get("mojian-novel-writer-corrupt-backup") || "", /broken/);
});

test("app 冒烟：书名 XSS 转义", () => {
  const store = new Map();
  const ctx = boot(store);
  ctx.__api.createSample();
  ctx.__api.activeNovel().title = "<script>alert(1)</script>";
  ctx.__api.render();
  const html = [...cache.values()].map(e => e.innerHTML).join("\n");
  assert.ok(!html.includes("<script>alert(1)"), "书名未转义进入 innerHTML");
});
