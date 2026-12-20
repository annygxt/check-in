const PREFIX = "checkin-static-" + self.registration.scope + "-";
const CACHE = PREFIX + "v2";
const ASSETS = new Set([
  "index.html", "css/style.css", "js/identity.js", "js/db.js", "js/geo.js", "js/checkin.js",
  "manifest.json", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png"
].map(path => new URL(path,self.registration.scope).href));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...ASSETS])));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = event.request.url;
  // No service-worker caching for admin pages, config, Supabase or personalized responses.
  if (!ASSETS.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request);
      if (response.ok && response.type === "basic" && response.url === url) {
        try { await cache.put(event.request,response.clone()); } catch (_) {}
      }
      return response;
    } catch (_) {
      return (await cache.match(event.request)) || Response.error();
    }
  })());
});
