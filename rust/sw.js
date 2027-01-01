"use strict";
/*
 * 墨间 Rust 版 Service Worker：离线打开 + 安装到桌面。
 * 策略（与 src/pwa.rs 的判定对应）：
 * - 只拦截同源 GET；跨域请求（WebDAV 下载、AI 接口）一律走网络，
 *   否则 cache-first 会把第一次的旧同步包一直喂回来。
 * - 页面导航 network-first：联网拿到最新版并更新缓存，断网回退缓存首页。
 * - 带哈希的 JS/CSS/WASM 文件名不可变，cache-first + 运行时补缓存。
 * - 其余同源资源 stale-while-revalidate。
 * 安装时从 index.html 发现本版 JS/CSS，再从 JS 里发现 WASM 文件名一并
 * 预缓存——否则首屏资源在 SW 接管前已加载完，断网刷新会只剩空壳。
 * 更新不自动接管：新 SW 等待，页面提示作者点「立即更新」后才 skipWaiting，
 * 避免写作中途被换版本。
 */
const CACHE = "mojian-rust-cache-v1";
const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
];

async function discoverBuildAssets(cache) {
  try {
    const html = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const urls = new Set();
    for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)) urls.add(m[1]);
    for (const url of [...urls]) {
      if (url.endsWith(".js")) {
        const js = await (await fetch(url)).text();
        for (const m of js.matchAll(/[\w.-]+_bg\.wasm/g)) urls.add(m[0]);
      }
    }
    await cache.addAll([...urls].map((u) => new URL(u, self.registration.scope).href));
  } catch (e) {
    // 发现失败不阻断安装：运行时缓存会在下次联网打开时补齐
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await cache.addAll(PRECACHE);
      await discoverBuildAssets(cache);
    })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("mojian-rust-cache-") && k !== CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html", { ignoreSearch: true }))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return response;
        })
        .catch(() => cached || Response.error());
      // 哈希资源缓存命中直接用；其余先给缓存、后台更新
      return cached || network;
    })
  );
});
