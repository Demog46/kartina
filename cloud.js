// Загрузка зашифрованных фотографий и роликов портрета из Yandex Object Storage.
// Файлы в облаке лежат только в зашифрованном виде (AES-256-GCM), расшифровка — в памяти планшета.
// Ключ получается из пароля один раз и хранится в IndexedDB как неизвлекаемый CryptoKey:
// сам пароль нигде не сохраняется, а ключ нельзя прочитать даже из консоли браузера.
import { deriveKey, decryptBytes, decryptJSON, fromB64 } from "./crypto.js";

const DB = "kartina-keys", STORE = "keys", KEY_ID = "portrait";

function idb(mode, fn) {
  return new Promise((ok, fail) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { open.result.close(); ok(req.result); };
      tx.onerror = () => fail(tx.error);
    };
  });
}
const loadKey = () => idb("readonly", s => s.get(KEY_ID)).catch(() => null);
const saveKey = rec => idb("readwrite", s => s.put(rec, KEY_ID));
export const forgetKey = () => idb("readwrite", s => s.delete(KEY_ID));

async function getBytes(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`облако ответило ${r.status} на ${url.split("/").pop()}`);
  return r.arrayBuffer();
}

// askPassword(message) — показывает поле ввода и возвращает введённый пароль.
// Возвращает функцию name → адрес картинки (blob:), которую понимает Portrait.load(),
// и адреса роликов, оживлённых нейросетью (clip_idle, clip_greeting, clip_farewell).
export async function openCloudPortrait(baseUrl, askPassword) {
  const base = baseUrl.replace(/\/$/, "");
  const keyinfo = JSON.parse(new TextDecoder().decode(await getBytes(`${base}/keyinfo.json`)));
  const manifestBlob = await getBytes(`${base}/manifest.enc`);

  // Ключ из памяти подходит, только если соль не менялась и манифест расшифровывается.
  let manifest = null, key = null;
  const saved = await loadKey();
  if (saved && saved.salt === keyinfo.salt) {
    try { manifest = await decryptJSON(saved.key, "manifest.enc", manifestBlob); key = saved.key; } catch (e) { /* ключ устарел */ }
  }
  let message = "Введите пароль картины (один раз)";
  while (!key) {
    const password = await askPassword(message);
    const k = await deriveKey(password, fromB64(keyinfo.salt), keyinfo.iterations);
    try {
      manifest = await decryptJSON(k, "manifest.enc", manifestBlob);
      key = k;
      await saveKey({ key: k, salt: keyinfo.salt });
    } catch (e) { message = "Пароль не подошёл. Попробуйте ещё раз"; }
  }

  const TYPES = { png: "image/png", mp4: "video/mp4", webm: "video/webm" };
  const urls = {};
  for (const f of manifest.files) {
    const data = await decryptBytes(key, f.file, await getBytes(`${base}/${f.file}`));
    const type = TYPES[f.name.split(".").pop()] || "application/octet-stream";
    urls[f.name] = URL.createObjectURL(new Blob([data], { type }));
  }
  const clip = n => Object.keys(urls).find(k => k.startsWith(`clip_${n}.`));
  const clips = Object.fromEntries(["idle", "greeting", "farewell"].map(n => [n, clip(n) ? urls[clip(n)] : ""]));
  return { version: manifest.version, src: name => urls[name], clips };
}
