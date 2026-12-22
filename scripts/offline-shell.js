/* global self, caches, Request, fetch, URL */
const cachePrefix = "hanja-shell-";
const cacheName = cachePrefix + "__VERSION__";
const shellAssets = new Set(["__ASSETS__"]);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(
    [...shellAssets].map((path) => new Request(path, { cache: "reload" })),
  )));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then(async (keys) => {
    await Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName).map((key) => caches.delete(key)));
    await self.clients.claim();
  }));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Profile data and queued writes always use the network.
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.open(cacheName)).match("/")));
  } else if (/^\/assets\/.+\.woff2$/u.test(url.pathname)) {
    // Fonts are many large unicode-range subsets: cache only the ones actually used.
    event.respondWith(caches.open(cacheName).then(async (cache) => {
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
  } else if (shellAssets.has(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => await cache.match(request) ?? fetch(request)));
  }
});
