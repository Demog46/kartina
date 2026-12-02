// Сохраняет всё, что картина загрузила (свои файлы, библиотеку и модели MediaPipe),
// чтобы после первого запуска она работала без интернета.
const CACHE = "kartina-v2";
// Библиотека и модели MediaPipe не меняются — их берём из кэша.
// Всё остальное (свои файлы и зашифрованный портрет из облака) — сначала из сети.
const STATIC_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Свои файлы и облако — сначала из сети (чтобы правки подхватывались), без сети — из кэша.
    // В кэше облачные файлы лежат так же, как в бакете: зашифрованными.
    const staticHost = STATIC_HOSTS.includes(new URL(req.url).hostname);
    if (!staticHost) {
      try {
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (e) {
        return (await cache.match(req, { ignoreSearch: true })) || Response.error();
      }
    }
    // Библиотека и модели не меняются — сразу из кэша.
    const hit = await cache.match(req);
    if (hit) return hit;
    const resp = await fetch(req);
    if (resp.ok || resp.type === "opaque") cache.put(req, resp.clone());
    return resp;
  })());
});
