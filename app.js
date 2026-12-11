"use strict";
const STORAGE_KEY = "mojian-novel-writer-v1";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const todayKey = () => new Date().toLocaleDateString("sv-SE");
const esc = (v = "") => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const wordCount = (text = "") => String(text).replace(/\s/g, "").length;
const fmtDate = ts => ts ? new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

let state = loadState();
let saveTimer = null;
let lastEditorWordCount = 0;

function defaultState() {
  return {
    novels: [],
    activeNovelId: null,
    activeChapterId: null,
    daily: {},
    settings: { theme: "paper", fontSize: 19, lineHeight: 1.9, indent: false },
    ai: { baseUrl: "https://api.openai.com/v1", model: "", apiKey: "" }
  };
}
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    return {
      ...base, ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      ai: { ...base.ai, ...(parsed.ai || {}) },
      novels: Array.isArray(parsed.novels) ? parsed.novels : [],
      daily: parsed.daily || {}
    };
  } catch { return defaultState(); }
}
function saveState(immediate = false) {
  $("#saveState") && ($("#saveState").textContent = "保存中…");
  clearTimeout(saveTimer);
  const write = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    const el = $("#saveState"); if (el) el.textContent = "已自动保存 " + new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  };
  if (immediate) write(); else saveTimer = setTimeout(write, 350);
}
function toast(msg) {
  const el = $("#toast"); el.textContent = msg; el.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => el.hidden = true, 2600);
}
function activeNovel() { return state.novels.find(n => n.id === state.activeNovelId) || null; }
function activeChapter() { const n = activeNovel(); return n ? n.chapters.find(c => c.id === state.activeChapterId) || n.chapters[0] || null : null; }
function novelWords(n) { return n.chapters.reduce((s, c) => s + wordCount(c.content), 0); }
function applySettings() {
  document.body.dataset.theme = state.settings.theme;
  document.body.classList.toggle("indent", !!state.settings.indent);
  document.documentElement.style.setProperty("--font-size", state.settings.fontSize + "px");
  document.documentElement.style.setProperty("--line-height", state.settings.lineHeight);
  document.querySelector('meta[name="theme-color"]').content = state.settings.theme === "night" ? "#171512" : state.settings.theme === "eye" ? "#3f6b3a" : "#7c4a2d";
}

function render() {
  applySettings();
  const novel = activeNovel();
  document.body.classList.toggle("in-editor", !!novel);
  $("#shelfView").hidden = !!novel;
  $("#editorView").hidden = !novel;
  $("#brandSub").textContent = novel ? novel.title : "全平台写小说";
  if (novel) renderEditor(); else renderShelf();
}

function renderShelf() {
  const totalWords = state.novels.reduce((s, n) => s + novelWords(n), 0);
  const today = state.daily[todayKey()] || 0;
  $("#heroStats").innerHTML = `
    <div class="stat-chip"><b>${state.novels.length}</b><span>部作品</span></div>
    <div class="stat-chip"><b>${totalWords.toLocaleString()}</b><span>总字数</span></div>
    <div class="stat-chip"><b>${today.toLocaleString()}</b><span>今日已写</span></div>`;
  const q = $("#shelfSearch").value.trim().toLowerCase();
  const list = state.novels.filter(n => !q || [n.title, n.genre, n.intro,
    ...n.chapters.flatMap(c => [c.title, c.content]),
    ...n.notes.flatMap(x => [x.title, x.content])].join("\n").toLowerCase().includes(q));
  $("#emptyShelf").hidden = state.novels.length !== 0;
  $("#novelGrid").innerHTML = list.map(n => `
    <article class="novel-card card">
      <div class="cover" style="--cover:${esc(n.coverColor || "#7c4a2d")}">
        <span class="genre">${esc(n.genre || "未分类")}</span>
        <h2>${esc(n.title)}</h2>
        <span>${esc(n.status || "连载中")}</span>
      </div>
      <div class="novel-body">
        <p>${esc(n.intro || "暂无简介，点开后可在作品设置里补充。")}</p>
        <div class="meta-line">${n.chapters.length} 章 · ${novelWords(n).toLocaleString()} 字 · 更新于 ${fmtDate(n.updatedAt)}</div>
        <div class="row wrap">
          <button class="btn primary" data-open-novel="${n.id}">继续写作</button>
          <button class="btn ghost" data-edit-novel="${n.id}">设置</button>
          <button class="btn ghost danger" data-delete-novel="${n.id}">删除</button>
        </div>
      </div>
    </article>`).join("") || (state.novels.length ? `<p class="hint">没有找到匹配的作品。</p>` : "");
  $$("[data-open-novel]").forEach(b => b.onclick = () => openNovel(b.dataset.openNovel));
  $$("[data-edit-novel]").forEach(b => b.onclick = () => novelForm(state.novels.find(n => n.id === b.dataset.editNovel)));
  $$("[data-delete-novel]").forEach(b => b.onclick = () => confirmModal("删除作品", "这部作品的全部章节、设定卡和快照都会从本浏览器删除，无法恢复。建议先导出 JSON 备份。", () => {
    state.novels = state.novels.filter(n => n.id !== b.dataset.deleteNovel);
    if (state.activeNovelId === b.dataset.deleteNovel) state.activeNovelId = null;
    saveState(true); render(); toast("作品已删除");
  }));
}

function openNovel(id, chapterId) {
  const n = state.novels.find(x => x.id === id); if (!n) return;
  if (!n.chapters.length) n.chapters.push(newChapter(1));
  state.activeNovelId = id;
  state.activeChapterId = chapterId && n.chapters.some(c => c.id === chapterId) ? chapterId : (n.lastChapterId && n.chapters.some(c => c.id === n.lastChapterId) ? n.lastChapterId : n.chapters[0].id);
  saveState(true); render();
  document.body.classList.remove("show-chapters", "show-tools");
}
function newChapter(num, title, content = "") {
  return { id: uid(), title: title || `第${num}章`, content, status: "draft", updatedAt: Date.now(), snapshots: [] };
}

function renderEditor() {
  const novel = activeNovel(); if (!novel) return;
  if (!novel.chapters.length) novel.chapters.push(newChapter(1));
  let chapter = activeChapter();
  state.activeChapterId = chapter.id; novel.lastChapterId = chapter.id;
  $("#novelTitleSide").textContent = novel.title;
  $("#novelMetaSide").textContent = `${novel.genre || "未分类"} · ${novel.chapters.length} 章 · ${novelWords(novel).toLocaleString()} 字`;
  const today = state.daily[todayKey()] || 0, goal = novel.dailyGoal || 2000;
  $("#dailyProgressText").textContent = `${today.toLocaleString()} / ${goal.toLocaleString()} 字`;
  $("#dailyProgressBar").style.width = Math.min(100, goal ? today / goal * 100 : 0) + "%";

  $("#chapterList").innerHTML = novel.chapters.map((c, i) => `
    <div class="chapter-item ${c.id === chapter.id ? "active" : ""}">
      <button class="grow" data-chapter="${c.id}" style="border:0;background:none;text-align:left;padding:0">
        <b>${esc(c.title || "未命名章节")}</b>
        <small>${wordCount(c.content).toLocaleString()} 字</small>
        <span class="badge ${c.status === "done" ? "done" : ""}">${c.status === "done" ? "完成" : "草稿"}</span>
      </button>
      <button class="mini-btn" data-move="${c.id}|-1" title="上移" ${i === 0 ? "disabled" : ""}>↑</button>
      <button class="mini-btn" data-move="${c.id}|1" title="下移" ${i === novel.chapters.length - 1 ? "disabled" : ""}>↓</button>
      <button class="mini-btn" data-del-chapter="${c.id}" title="删除章节">×</button>
    </div>`).join("");
  $$("[data-chapter]").forEach(b => b.onclick = () => { state.activeChapterId = b.dataset.chapter; saveState(true); render(); document.body.classList.remove("show-chapters"); });
  $$("[data-move]").forEach(b => b.onclick = () => {
    const [id, dir] = b.dataset.move.split("|"); const i = novel.chapters.findIndex(c => c.id === id); const j = i + Number(dir);
    if (j < 0 || j >= novel.chapters.length) return;
    [novel.chapters[i], novel.chapters[j]] = [novel.chapters[j], novel.chapters[i]];
    novel.updatedAt = Date.now(); saveState(true); render();
  });
  $$("[data-del-chapter]").forEach(b => b.onclick = () => confirmModal("删除章节", "这一章正文和它的历史快照都会删除，无法恢复。", () => {
    novel.chapters = novel.chapters.filter(c => c.id !== b.dataset.delChapter);
    if (!novel.chapters.length) novel.chapters.push(newChapter(1));
    state.activeChapterId = novel.chapters[0].id; novel.updatedAt = Date.now(); saveState(true); render();
  }));

  if (document.activeElement !== $("#chapterTitle")) $("#chapterTitle").value = chapter.title;
  if (document.activeElement !== $("#editor")) $("#editor").value = chapter.content;
  $("#chapterStatus").value = chapter.status || "draft";
  lastEditorWordCount = wordCount($("#editor").value);
  updateWordCount();
  renderNotes(); renderSnapshots(); renderStats(); updateAiHint();
}
function updateWordCount() {
  const novel = activeNovel();
  $("#wordCount").textContent = `本章 ${wordCount($("#editor").value).toLocaleString()} 字` + (novel ? ` · 全书 ${novelWords(novel).toLocaleString()} 字` : "");
}
function touchChapter() {
  const novel = activeNovel(), chapter = activeChapter(); if (!novel || !chapter) return;
  const nowWords = wordCount($("#editor").value);
  const delta = nowWords - lastEditorWordCount;
  if (delta > 0) state.daily[todayKey()] = (state.daily[todayKey()] || 0) + delta;
  lastEditorWordCount = nowWords;
  chapter.title = $("#chapterTitle").value;
  chapter.content = $("#editor").value;
  chapter.status = $("#chapterStatus").value;
  chapter.updatedAt = Date.now(); novel.updatedAt = Date.now(); novel.lastChapterId = chapter.id;
  updateWordCount(); saveState();
}

function renderNotes() {
  const novel = activeNovel(); if (!novel) return;
  const filter = $("#noteFilter").value;
  const notes = novel.notes.filter(n => filter === "all" || n.type === filter);
  $("#noteList").innerHTML = notes.map(n => `
    <article class="note-card">
      <span class="badge">${esc(n.type)}</span>
      <h4>${esc(n.title)}</h4><p>${esc(n.content)}</p>
      <div class="row"><button class="btn small ghost" data-edit-note="${n.id}">编辑</button>
      <button class="btn small ghost danger" data-del-note="${n.id}">删除</button></div>
    </article>`).join("") || `<p class="hint">还没有${filter === "all" ? "" : filter}设定卡。人物、世界观、大纲和灵感都可以记在这里，AI 生成时也会参考。</p>`;
  $$("[data-edit-note]").forEach(b => b.onclick = () => noteForm(novel.notes.find(n => n.id === b.dataset.editNote)));
  $$("[data-del-note]").forEach(b => b.onclick = () => confirmModal("删除设定卡", "确定删除这张设定卡吗？", () => {
    novel.notes = novel.notes.filter(n => n.id !== b.dataset.delNote); saveState(true); renderNotes();
  }));
}
function renderSnapshots() {
  const chapter = activeChapter(); if (!chapter) return;
  const snaps = [...(chapter.snapshots || [])].reverse();
  $("#snapshotList").innerHTML = snaps.map(s => `
    <article class="snapshot-card">
      <h4>${esc(s.title || chapter.title)}</h4>
      <small>${fmtDate(s.time)} · ${wordCount(s.content).toLocaleString()} 字</small>
      <p class="hint">${esc(s.content.slice(0, 90))}${s.content.length > 90 ? "…" : ""}</p>
      <div class="row"><button class="btn small ghost" data-restore-snap="${s.id}">恢复这一版</button>
      <button class="btn small ghost danger" data-del-snap="${s.id}">删除</button></div>
    </article>`).join("") || `<p class="hint">本章还没有历史快照。重要改稿前点上方按钮存一份。</p>`;
  $$("[data-restore-snap]").forEach(b => b.onclick = () => {
    const snap = chapter.snapshots.find(s => s.id === b.dataset.restoreSnap); if (!snap) return;
    confirmModal("恢复历史版本", "当前正文会先自动存为一份新快照，然后恢复所选版本。", () => {
      addSnapshot(chapter, true);
      chapter.title = snap.title; chapter.content = snap.content; chapter.updatedAt = Date.now();
      saveState(true); render(); toast("已恢复历史版本");
    });
  });
  $$("[data-del-snap]").forEach(b => b.onclick = () => {
    chapter.snapshots = chapter.snapshots.filter(s => s.id !== b.dataset.delSnap); saveState(true); renderSnapshots();
  });
}
function addSnapshot(chapter, silent = false) {
  chapter.snapshots = chapter.snapshots || [];
  chapter.snapshots.push({ id: uid(), time: Date.now(), title: $("#chapterTitle").value || chapter.title, content: $("#editor").value });
  if (chapter.snapshots.length > 30) chapter.snapshots = chapter.snapshots.slice(-30);
  saveState(true); renderSnapshots();
  if (!silent) toast("历史快照已保存");
}
function renderStats() {
  const novel = activeNovel(); if (!novel) return;
  const days = [...Array(14)].map((_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (13 - i));
    const key = d.toLocaleDateString("sv-SE");
    return { label: `${d.getMonth() + 1}/${d.getDate()}`, words: state.daily[key] || 0 };
  });
  const max = Math.max(1, ...days.map(d => d.words));
  let streak = 0;
  for (let i = 0; ; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    if ((state.daily[d.toLocaleDateString("sv-SE")] || 0) > 0) streak++; else if (i === 0) continue; else break;
    if (i > 365) break;
  }
  $("#statsBox").innerHTML = `
    <div class="stats-grid">
      <div class="stat-chip"><b>${novelWords(novel).toLocaleString()}</b><span>全书字数</span></div>
      <div class="stat-chip"><b>${novel.chapters.filter(c => c.status === "done").length}/${novel.chapters.length}</b><span>完成章节</span></div>
      <div class="stat-chip"><b>${(state.daily[todayKey()] || 0).toLocaleString()}</b><span>今日已写</span></div>
      <div class="stat-chip"><b>${streak} 天</b><span>连续写作</span></div>
    </div>
    <h3>近 14 天</h3>
    ${days.map(d => `<div class="bar-row"><span>${d.label}</span><span class="bar"><i style="width:${d.words / max * 100}%"></i></span><span>${d.words} 字</span></div>`).join("")}`;
}

/* ---------- 弹窗 ---------- */
function openModal(title, bodyHtml, buttons = []) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHtml;
  $("#modalFoot").innerHTML = "";
  buttons.forEach(btn => {
    const b = document.createElement("button");
    b.className = "btn " + (btn.primary ? "primary" : "ghost") + (btn.danger ? " danger" : "");
    b.textContent = btn.label; b.onclick = () => btn.onClick && btn.onClick();
    $("#modalFoot").appendChild(b);
  });
  $("#modalBackdrop").hidden = false;
}
function closeModal() { $("#modalBackdrop").hidden = true; }
function confirmModal(title, text, onOk) {
  openModal(title, `<p style="line-height:1.7">${esc(text)}</p>`, [
    { label: "取消", onClick: closeModal },
    { label: "确定", primary: true, danger: true, onClick: () => { closeModal(); onOk(); } }
  ]);
}
function novelForm(existing = null) {
  const n = existing || { title: "", genre: "", intro: "", status: "连载中", coverColor: "#7c4a2d", dailyGoal: 2000 };
  openModal(existing ? "作品设置" : "新建作品", `
    <label>书名<input id="fTitle" value="${esc(n.title)}" placeholder="例如：长安夜行"></label>
    <label>类型<input id="fGenre" value="${esc(n.genre)}" placeholder="玄幻 / 都市 / 科幻 / 言情…"></label>
    <label>简介<textarea id="fIntro" rows="4" placeholder="一句话钩子 + 主角处境 + 核心冲突">${esc(n.intro)}</textarea></label>
    <div class="row">
      <label style="flex:1">状态<select id="fStatus">${["构思中", "连载中", "已完结", "暂停"].map(s => `<option ${s === n.status ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label style="flex:1">每日目标（字）<input id="fGoal" type="number" min="0" step="100" value="${n.dailyGoal || 2000}"></label>
      <label>封面色<input id="fColor" type="color" value="${esc(n.coverColor || "#7c4a2d")}" style="height:42px;padding:4px"></label>
    </div>`, [
    { label: "取消", onClick: closeModal },
    { label: existing ? "保存" : "创建并开始写", primary: true, onClick: () => {
      const title = $("#fTitle").value.trim(); if (!title) return toast("请先填写书名");
      const data = { title, genre: $("#fGenre").value.trim(), intro: $("#fIntro").value.trim(), status: $("#fStatus").value, dailyGoal: Math.max(0, Number($("#fGoal").value) || 0), coverColor: $("#fColor").value, updatedAt: Date.now() };
      if (existing) { Object.assign(existing, data); saveState(true); closeModal(); render(); }
      else {
        const novel = { id: uid(), ...data, createdAt: Date.now(), chapters: [newChapter(1)], notes: [], lastChapterId: null };
        novel.lastChapterId = novel.chapters[0].id;
        state.novels.unshift(novel); saveState(true); closeModal(); openNovel(novel.id);
      }
    } }
  ]);
  setTimeout(() => $("#fTitle").focus(), 50);
}
function noteForm(existing = null) {
  const novel = activeNovel(); if (!novel) return;
  const n = existing || { type: $("#noteFilter").value === "all" ? "人物" : $("#noteFilter").value, title: "", content: "" };
  openModal(existing ? "编辑设定卡" : "新建设定卡", `
    <label>类型<select id="nType">${["人物", "世界观", "大纲", "灵感"].map(t => `<option ${t === n.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <label>标题<input id="nTitle" value="${esc(n.title)}" placeholder="例如：主角 · 林晚"></label>
    <label>内容<textarea id="nContent" rows="8" placeholder="性格、关系、能力、禁忌、伏笔……">${esc(n.content)}</textarea></label>`, [
    { label: "取消", onClick: closeModal },
    { label: "保存", primary: true, onClick: () => {
      const title = $("#nTitle").value.trim(); if (!title) return toast("请填写标题");
      const data = { type: $("#nType").value, title, content: $("#nContent").value.trim(), updatedAt: Date.now() };
      if (existing) Object.assign(existing, data); else novel.notes.unshift({ id: uid(), ...data });
      novel.updatedAt = Date.now(); saveState(true); closeModal(); renderNotes();
    } }
  ]);
}
function settingsForm() {
  const s = state.settings, ai = state.ai;
  openModal("设置", `
    <h3>阅读与编辑</h3>
    <label>主题<select id="sTheme">
      <option value="paper" ${s.theme === "paper" ? "selected" : ""}>纸面</option>
      <option value="eye" ${s.theme === "eye" ? "selected" : ""}>护眼</option>
      <option value="night" ${s.theme === "night" ? "selected" : ""}>夜间</option></select></label>
    <label>字号 <span id="sFontVal">${s.fontSize}px</span><input id="sFont" type="range" min="15" max="26" step="1" value="${s.fontSize}"></label>
    <label>行距 <span id="sLineVal">${s.lineHeight}</span><input id="sLine" type="range" min="1.5" max="2.4" step="0.1" value="${s.lineHeight}"></label>
    <label class="row" style="font-weight:400"><input id="sIndent" type="checkbox" ${s.indent ? "checked" : ""} style="width:auto"> 段首缩进显示</label>
    <h3 style="margin-top:24px">AI 接口（OpenAI 兼容）</h3>
    <p class="hint">API Key 只保存在你当前浏览器的 localStorage，不会写进代码或仓库。换设备需重新填写。留空则使用“复制提示词”兜底。</p>
    <label>Base URL<input id="aiBase" value="${esc(ai.baseUrl)}" placeholder="https://api.openai.com/v1"></label>
    <label>模型名<input id="aiModel" value="${esc(ai.model)}" placeholder="例如：gpt-4o-mini（以你的服务商为准）"></label>
    <label>API Key<input id="aiKey" type="password" value="${esc(ai.apiKey)}" placeholder="sk-…" autocomplete="off"></label>`, [
    { label: "取消", onClick: closeModal },
    { label: "保存设置", primary: true, onClick: () => {
      state.settings = { theme: $("#sTheme").value, fontSize: Number($("#sFont").value), lineHeight: Number($("#sLine").value), indent: $("#sIndent").checked };
      state.ai = { baseUrl: $("#aiBase").value.trim().replace(/\/+$/, ""), model: $("#aiModel").value.trim(), apiKey: $("#aiKey").value.trim() };
      saveState(true); closeModal(); render(); toast("设置已保存");
    } }
  ]);
  $("#sFont").oninput = e => $("#sFontVal").textContent = e.target.value + "px";
  $("#sLine").oninput = e => $("#sLineVal").textContent = e.target.value;
}

/* ---------- 导入 / 导出 ---------- */
function download(filename, text, type = "text/plain;charset=utf-8") {
const a = document.createElement("a");
a.href = URL.createObjectURL(new Blob([text], { type}));
a.download = filename; a.click();
setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function novelToText(novel, markdown = false) {
const head = markdown? `# ${novel.title}\n\n${novel.intro || ""}\n`: `${novel.title}\n\n${novel.intro || ""}\n`;
return head + novel.chapters.map(c => `\n${markdown? "## ": ""}${c.title}\n\n${c.content}\n`).join("\n");
}
function exportNovel(kind) {
const novel = activeNovel(); if (!novel) return;
if (kind === "json") download(`${novel.title}-备份.json`, JSON.stringify({ app: "mojian-novel-writer", version: 1, exportedAt: new Date().toISOString(), novels: [novel]}, null, 2), "application/json");
else if (kind === "md") download(`${novel.title}.md`, novelToText(novel, true), "text/markdown;charset=utf-8");
else download(`${novel.title}.txt`, novelToText(novel));
toast("已导出");
}
function splitChapters(text) {
const lines = text.replace(/\r\n?/g, "\n").split("\n");
const titleRe = /^\s*(第[0-9一二三四五六七八九十百千零两]+[章节回卷集部篇].{0,40}|Chapter\s+\d+.{0,40}|序章|楔子|尾声|后记)\s*$/i;
const chapters = []; let current = null;
for (const line of lines) {
if (titleRe.test(line) && line.trim().length <= 60) {
current = { title: line.trim(), lines: []}; chapters.push(current);
} else {
if (!current) { current = { title: "第一章", lines: []}; chapters.push(current);}
current.lines.push(line);
}
}
return chapters.map((c, i) => newChapter(i + 1, c.title, c.lines.join("\n").trim()))
.filter((c, i, arr) => c.content || arr.length === 1);
}
async function importTxtFile(file) {
const text = await file.text();
const title = file.name.replace(/\.txt$/i, "") || "导入的作品";
const novel = { id: uid(), title, genre: "", intro: "", status: "连载中", coverColor: "#5b5f97", dailyGoal: 2000, createdAt: Date.now(), updatedAt: Date.now(), chapters: splitChapters(text), notes: [], lastChapterId: null};
novel.lastChapterId = novel.chapters[0]?.id;
state.novels.unshift(novel); saveState(true); openNovel(novel.id);
toast(`已导入《${title}》，共 ${novel.chapters.length} 章`);
}
async function importJsonFile(file) {
try {
const data = JSON.parse(await file.text());
const novels = Array.isArray(data.novels)? data.novels: (Array.isArray(data)? data: null);
if (!novels) throw new Error("格式不对");
confirmModal("恢复 JSON 备份", `备份里有 ${novels.length} 部作品。恢复会把它们加入书架（同名作品不会覆盖现有稿件）。`, () => {
novels.forEach(n => {
n.id = uid(); n.chapters = (n.chapters || []).map(c => ({ snapshots: [], status: "draft",...c, id: uid()}));
n.notes = (n.notes || []).map(x => ({...x, id: uid()}));
if (!n.chapters.length) n.chapters = [newChapter(1)];
n.lastChapterId = n.chapters[0].id; n.updatedAt = Date.now();
state.novels.unshift(n);
});
state.activeNovelId = null; saveState(true); render(); toast("备份已恢复到书架");
});
} catch { toast("这个 JSON 文件无法识别，请确认是本软件导出的备份");}
}

/* ---------- 全文搜索 ---------- */
function searchModal() {
openModal("全文搜索", `<input id="globalSearch" type="search" placeholder="搜书名、章节正文、设定卡…"><div id="searchResults"></div>`,
[{ label: "关闭", onClick: closeModal}]);
const input = $("#globalSearch"); input.focus();
input.oninput = () => {
const q = input.value.trim().toLowerCase(); const box = $("#searchResults");
if (!q) { box.innerHTML = ""; return;}
const results = [];
state.novels.forEach(n => {
n.chapters.forEach(c => {
const hay = (c.title + "\n" + c.content).toLowerCase();
if (hay.includes(q)) {
const i = Math.max(0, hay.indexOf(q) - 30);
results.push({ novel: n, chapter: c, label: `《${n.title}》· ${c.title}`, snippet: (c.title + " " + c.content).slice(i, i + 110)});
}
});
n.notes.forEach(x => {
if ((x.title + x.content).toLowerCase().includes(q))
results.push({ novel: n, chapter: n.chapters[0], label: `《${n.title}》· 设定：${x.title}`, snippet: x.content.slice(0, 110)});
});
});
box.innerHTML = results.slice(0, 50).map((r, i) => `
<button class="search-result" data-result="${i}"><b>${esc(r.label)}</b><p>${esc(r.snippet)}…</p></button>`).join("")
|| `<p class="hint">没有找到相关内容。</p>`;
$$("[data-result]", box).forEach(b => b.onclick = () => {
const r = results[Number(b.dataset.result)]; closeModal(); openNovel(r.novel.id, r.chapter?.id);
});
};
}

/* ---------- AI ---------- */
function aiConfigured() { return!!(state.ai.baseUrl && state.ai.model && state.ai.apiKey);}
function updateAiHint() {
const el = $("#aiConfigHint"); if (!el) return;
el.textContent = aiConfigured()
? `已配置模型 ${state.ai.model}。生成会参考本书简介与设定卡，结果由你决定是否采用。`
: "尚未配置 AI 接口：点「配置 AI」填入 OpenAI 兼容服务的 Base URL、模型名和 API Key；也可以先点「复制提示词」，粘贴到任意 AI 工具使用。";
}
function buildAiPrompt() {
const novel = activeNovel(), chapter = activeChapter();
const mode = $("#aiMode").value, instruction = $("#aiInstruction").value.trim();
const editor = $("#editor"), selected = editor.value.slice(editor.selectionStart, editor.selectionEnd).trim();
const excerpt = (selected || editor.value.slice(-3000)).trim();
const notes = novel.notes.slice(0, 20).map(n => `${n.title}：${n.content}`).join("\n").slice(0, 4000);
const tasks = {
continue: "请紧接下文自然续写约 600-1000 字，保持人称、时态、人物性格与文风一致，不要复述已有内容，结尾留一个小钩子。",
expand: "请把下面这段扩写得更丰满：补动作、感官细节和心理活动，但不要改变事件走向与人物关系。",
polish: "请润色下面这段：删冗余、顺语序、增强画面感，保留原意与关键信息，只输出润色后的正文。",
outline: "请根据现有内容，为本章/下一章列一个可执行的场景大纲（目标、冲突、转折、结尾钩子），用编号列出。",
naming: "请根据作品与设定，给出 10 个贴合风格的名字（人物/地点/招式均可，如补充要求里指定了类别以它为准），每个名字附一句寓意。",
inspiration: "请给出 5 个可以立刻写进这本书的剧情灵感点子，每个说明冲突与爽点/泪点，避免老套路。"
};
return [
"你是一位中文小说写作助手，只输出可直接采用的内容，不要解释你的思考过程。",
`作品：《${novel.title}》 类型：${novel.genre || "未分类"}`,
novel.intro? `简介：${novel.intro}`: "",
notes? `设定卡：\n${notes}`: "",
`当前章节：${chapter.title}`,
`任务：${tasks[mode]}`,
instruction? `补充要求：${instruction}`: "",
excerpt? `正文${selected? "（选中部分）": "（末尾节选）"}：\n${excerpt}`: "（本章暂无正文，请根据简介与设定发挥。）"
].filter(Boolean).join("\n\n");
}
async function runAi() {
const prompt = buildAiPrompt();
if (!aiConfigured()) {
$("#aiResult").value = "尚未配置 AI 接口。\n\n你可以点「复制提示词」，粘贴到任意 AI 对话工具生成，再把结果粘回这里插入正文；或点「配置 AI」填入接口后直接生成。";
toast("尚未配置 AI，已为你准备好提示词");
return;
}
const btn = $("#btnAiRun"); btn.disabled = true; btn.textContent = "生成中…";
try {
const url = state.ai.baseUrl.replace(/\/+$/, "") + "/chat/completions";
const res = await fetch(url, {
method: "POST",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + state.ai.apiKey},
body: JSON.stringify({ model: state.ai.model, messages: [{ role: "user", content: prompt}], temperature: 0.8})
});
if (!res.ok) throw new Error(`接口返回 ${res.status}：${(await res.text()).slice(0, 200)}`);
const data = await res.json();
const text = data.choices?.[0]?.message?.content?.trim();
if (!text) throw new Error("接口没有返回文本");
$("#aiResult").value = text; toast("AI 生成完成");
} catch (e) {
$("#aiResult").value = "生成失败：" + e.message + "\n\n常见原因：Base URL/模型名不对、Key 无效、服务商不支持浏览器跨域（CORS）。你仍可点「复制提示词」到 AI 工具里生成。";
} finally { btn.disabled = false; btn.textContent = "生成";}
}
function insertAiResult(where) {
const text = $("#aiResult").value.trim(); if (!text) return toast("先生成或粘贴一段 AI 结果");
const editor = $("#editor");
if (where === "append") editor.value = editor.value.replace(/\s*$/, "") + "\n\n" + text + "\n";
else if (where === "replace" && editor.selectionEnd > editor.selectionStart)
editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
else editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
editor.focus(); touchChapter(); toast("已插入正文");
}
async function copyText(text, msg) {
try { await navigator.clipboard.writeText(text); toast(msg);}
catch { toast("复制失败，请手动选中复制");}
}

/* ---------- 示例 ---------- */
function createSample() {
const novel = {
id: uid(), title: "示例 · 长安夜行", genre: "古风悬疑",
intro: "这是一部示例作品，用来熟悉章节、设定卡与 AI 助手。可以随时删除，换成你自己的故事。",
status: "构思中", coverColor: "#315c5c", dailyGoal: 1500,
createdAt: Date.now(), updatedAt: Date.now(),
chapters: [
{...newChapter(1, "第一章 雨夜来客", "雨下到三更，长安城的更鼓声被泡得发闷。\n\n沈照推开驿馆的门时，掌柜正趴在柜台上打盹。门轴一响，他猛地抬头，看清来人斗笠下那张脸，睡意顿时散了大半。\n\n“沈捕头，这么晚还查案？”\n\n沈照把一枚湿透的铜钱放在柜台上。铜钱背面，刻着一个不该出现在这里的字。")},
{...newChapter(2, "第二章 铜钱", "（在这里继续写，或打开右侧 AI 助手点「续写」。）")}
],
notes: [
{ id: uid(), type: "人物", title: "沈照", content: "长安捕头，寡言，记性极好。弱点：见不得无辜者替人顶罪。", updatedAt: Date.now()},
{ id: uid(), type: "大纲", title: "主线", content: "铜钱牵出十年前的旧案；每三章揭开一层，终局在上元灯会。", updatedAt: Date.now()}
],
lastChapterId: null
};
novel.lastChapterId = novel.chapters[0].id;
state.novels.unshift(novel); saveState(true); openNovel(novel.id); toast("示例作品已创建");
}

/* ---------- 事件 ---------- */
function bindEvents() {
$("#btnNewNovel").onclick = () => novelForm();
$("#btnEmptyNew").onclick = () => novelForm();
$("#btnSample").onclick = createSample;
$("#btnEmptySample").onclick = createSample;
$("#btnSettings").onclick = settingsForm;
$("#btnSearch").onclick = searchModal;
$("#shelfSearch").oninput = renderShelf;
$("#btnBackShelf").onclick = () => { state.activeNovelId = null; document.body.classList.remove("focus"); saveState(true); render();};
$("#btnFocus").onclick = () => { document.body.classList.toggle("focus"); toast(document.body.classList.contains("focus")? "专注模式：再点右上角或按 Esc 退出": "已退出专注模式");};
document.addEventListener("keydown", e => {
if (e.key === "Escape") { document.body.classList.remove("focus", "show-chapters", "show-tools"); closeModal();}
if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); touchChapter(); saveState(true); toast("已保存");}
});
$("#importTxt").onchange = e => e.target.files[0] && importTxtFile(e.target.files[0]);
$("#importJson").onchange = e => e.target.files[0] && importJsonFile(e.target.files[0]);
$("#btnExportAll").onclick = () => {
download("墨间-全部作品备份.json", JSON.stringify({ app: "mojian-novel-writer", version: 1, exportedAt: new Date().toISOString(), novels: state.novels}, null, 2), "application/json");
toast("全部备份已导出（不含 API Key）");
};
$("#btnEditNovel").onclick = () => novelForm(activeNovel());
$("#btnNewChapter").onclick = () => addChapter();
$("#btnWriteNext").onclick = () => addChapter();
$("#btnPrevChapter").onclick = () => stepChapter(-1);
$("#btnNextChapter").onclick = () => stepChapter(1);
$("#chapterTitle").oninput = touchChapter;
$("#editor").oninput = touchChapter;
$("#chapterStatus").onchange = () => { touchChapter(); renderEditor();};
$("#btnFormat").onclick = () => {
const editor = $("#editor");
editor.value = editor.value.split(/\n+/).map(p => p.trim()).filter(Boolean).join("\n\n");
touchChapter(); toast("段落已整理");
};
const snap = () => { touchChapter(); addSnapshot(activeChapter());};
$("#btnSnapshot").onclick = snap; $("#btnSnapshot2").onclick = snap;
$$("[data-export]").forEach(b => b.onclick = () => exportNovel(b.dataset.export));
$$(".tab").forEach(t => t.onclick = () => {
$$(".tab").forEach(x => x.classList.toggle("active", x === t));
$$(".tab-page").forEach(p => p.classList.toggle("active", p.id === "tab-" + t.dataset.tab));
});
$("#btnToggleChapters").onclick = () => document.body.classList.toggle("show-chapters");
$("#btnTogglePanel").onclick = () => document.body.classList.toggle("show-tools");
$("#noteFilter").onchange = renderNotes;
$("#btnNewNote").onclick = () => noteForm();
$("#btnAiRun").onclick = runAi;
$("#btnAiSettings").onclick = settingsForm;
$("#btnAiCopyPrompt").onclick = () => copyText(buildAiPrompt(), "提示词已复制，粘贴到任意 AI 工具即可");
$("#btnAiCopyResult").onclick = () => copyText($("#aiResult").value, "AI 结果已复制");
$("#btnAiInsertCursor").onclick = () => insertAiResult("cursor");
$("#btnAiAppend").onclick = () => insertAiResult("append");
$("#btnAiReplace").onclick = () => insertAiResult("replace");
$("#modalClose").onclick = closeModal;
$("#modalBackdrop").addEventListener("click", e => { if (e.target.id === "modalBackdrop") closeModal();});
}
function addChapter() {
const novel = activeNovel(); if (!novel) return;
touchChapter();
const chapter = newChapter(novel.chapters.length + 1);
novel.chapters.push(chapter); state.activeChapterId = chapter.id; novel.updatedAt = Date.now();
saveState(true); render(); $("#chapterTitle").focus(); $("#chapterTitle").select();
}
function stepChapter(dir) {
const novel = activeNovel(); if (!novel) return;
const i = novel.chapters.findIndex(c => c.id === state.activeChapterId);
const next = novel.chapters[i + dir];
if (!next) return toast(dir > 0? "已经是最后一章": "已经是第一章");
state.activeChapterId = next.id; saveState(true); render();
}

bindEvents();
render();
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
navigator.serviceWorker.register("sw.js").catch(() => {});
}
