"use strict";
const CACHE = "mojian-novel-writer-v43";
const ASSETS = ["./", "./index.html", "./styles.css", "./core.js", "./docx.js", "./text-tools.js", "./story-tools.js", "./history-tools.js", "./planner-tools.js", "./print-tools.js", "./import-tools.js", "./outline-tools.js", "./ai-tools.js", "./proofread-tools.js", "./name-tools.js", "./publish-tools.js", "./cover-tools.js", "./reader-tools.js", "./chat-tools.js", "./world-tools.js", "./diff-tools.js", "./goal-tools.js", "./format-tools.js", "./sync-tools.js", "./health-tools.js", "./chapter-tools.js", "./data-tools.js", "./batch-tools.js", "./schedule-tools.js", "./volume-tools.js", "./report-tools.js", "./worduse-tools.js", "./todo-tools.js", "./narrative-tools.js", "./plan-tools.js", "./annotation-tools.js", "./rhythm-tools.js", "./search-tools.js", "./storycheck-tools.js", "./cast-tools.js", "./scene-tools.js", "./sentence-tools.js", "./workbench-tools.js", "./glossary-tools.js", "./board-tools.js", "./ledger-tools.js", "./stylecheck-tools.js", "./golden-tools.js", "./onboarding-tools.js", "./app.js", "./manifest.webmanifest", "./icon.svg", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./apple-touch-icon.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  // 只拦截同源请求：跨域 GET（如 WebDAV 下载同步包）必须每次走网络，
  // 否则 cache-first 会把第一次下载的旧同步包缓存住，后续下载永远拿到旧包。
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy));
      }
      return response;
    }).catch(() => event.request.mode === "navigate" ? caches.match("./index.html") : Response.error()))
  );
});
