// Работа картины без интернета. Всё нужное хранится в памяти планшета (Cache Storage):
// файлы программы, звуки, модели MediaPipe и Vosk, зашифрованный портрет и ролики из облака.
// Сеть нужна только для первого запуска и обновлений.
const CACHE = "kartina-v21";
const NET_TIMEOUT_MS = 4000;

// Файлы, которые сохраняются сразу при установке (без них картина не запустится).
const PRECACHE = [
  "./", "index.html", "main.js", "config.js", "gestures.js", "scenario.js", "speech.js",
  "portrait.js", "cloud.js", "crypto.js", "voice.js", "app.js", "gallery.js", "manifest.webmanifest", "icon-192.png",
];
// Крупные и неизменяемые файлы: библиотеки и модели — только из памяти, сеть лишь при первой загрузке.
const STATIC_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];
const STATIC_EXT = /\.(tar\.gz|task|tflite|wasm)$/;

self.addEventListener("install", e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await Promise.all(PRECACHE.map(u => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));   // мимо HTTP-кэша браузера
  self.skipWaiting();
})()));

self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

// Запрос в сеть с ограничением времени: при плохом Wi-Fi не ждём, а берём из памяти.
function fetchWithTimeout(req) {
  return new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error("таймаут сети")), NET_TIMEOUT_MS);
    fetch(req).then(r => { clearTimeout(t); ok(r); }, e => { clearTimeout(t); fail(e); });
  });
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  if (url.protocol === "blob:" || url.protocol === "data:") return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = req.url.split("?")[0];
    // 1. Неизменяемое — сначала из памяти.
    if (STATIC_HOSTS.includes(url.hostname) || STATIC_EXT.test(url.pathname)) {
      const hit = await cache.match(key);
      if (hit) return hit;
      const resp = await fetch(req);
      if (resp.ok || resp.type === "opaque") cache.put(key, resp.clone());
      return resp;
    }
    // 2. Программа и зашифрованный контент — сначала сеть (чтобы приходили обновления),
    //    без сети или при медленной сети — из памяти.
    // Крупные зашифрованные ролики из облака по мобильному интернету могут идти дольше 4 с —
    // для облака ждём сеть без ограничения времени.
    const slow = url.hostname.endsWith("yandexcloud.net") || url.pathname.endsWith(".enc");
    try {
      // no-cache: браузер обязан сверить файл с сервером, а не брать устаревшую копию (GitHub Pages кэширует до 10 мин)
      const fresh = slow ? await fetch(req) : await fetchWithTimeout(req.mode === "navigate" ? new Request(req.url, { cache: "no-cache" }) : new Request(req.url, { cache: "no-cache", mode: req.mode === "no-cors" ? "no-cors" : "cors", credentials: "same-origin" }));
      if (fresh.ok) cache.put(key, fresh.clone());
      return fresh;
    } catch (e) {
      const hit = await cache.match(key);
      return hit || Response.error();
    }
  })());
});
