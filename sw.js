// Offline support: keeps the app files on the phone.
// IMPORTANT: change VERSION every time any app file changes, so phones pick up the update.
const VERSION = "2026-12-16.5";
const CACHE = "t20-" + VERSION;
const FILES = [
  "./", "index.html", "manifest.json", "css/app.css",
  "js/theme.js", "js/core.js", "js/bonus-core.js", "js/hours-core.js", "js/data.js", "js/ui.js",
  "js/plan.js", "js/visit-edit.js", "js/visit.js", "js/hours.js", "js/log.js",
  "js/docs-core.js", "js/docs.js", "js/pdf-viewer.js", "js/main.js",
  "vendor/xlsx.full.min.js", "vendor/pdf.min.js", "vendor/pdf.worker.min.js", "icons/icon-512.png", "icons/apple-touch-icon.png", "img/landscape.webp"
];
const urls = new Set(FILES.map(file => new URL(file, self.registration.scope).href));

self.addEventListener("install", event => {
  // cache: "reload" skips the browser's HTTP cache, so a new version never saves an older copy of a file.
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(FILES.map(file => new Request(file, {cache: "reload"}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith("t20-") && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  if (request.mode === "navigate") {
    // The page itself: try the network briefly so updates arrive, otherwise use the saved copy.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match("./") || await cache.match("index.html");
      try {
        const response = await fetch(request, {signal: AbortSignal.timeout(3000)});
        return response.ok ? response : cached || response;
      } catch {
        return cached || Response.error();
      }
    })());
    return;
  }
  if (!urls.has(url.href)) return;
  event.respondWith(caches.open(CACHE).then(async cache =>
    await cache.match(url.href) || fetch(request)));
});
