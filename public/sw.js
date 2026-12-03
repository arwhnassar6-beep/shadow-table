const CACHE_NAME = "shadow-table-v6";
const ASSETS = ["/", "/index.html", "/manifest.json", "/icon-192.jpg", "/icon-512.jpg", "/online-client.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (e) => {
  if (e.request.url.includes("/socket.io/")) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
