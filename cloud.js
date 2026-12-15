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

// ---------------------------------------------------------------- галерея (фото, оживлённые на компьютере)
// В облаке: keyinfo.json, manifest.enc ({version, items: [{id, title, photo, video, music}]})
// и по три зашифрованных файла на фото. Расшифровываются только нужные сейчас фото.
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
                mp4: "video/mp4", webm: "video/webm", wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4" };

export class CloudGallery {
  constructor(baseUrl, askPassword) {
    this.base = baseUrl.replace(/\/$/, "");
    this.askPassword = askPassword;
    this.key = null;
    this.cache = new Map();          // имя файла → адрес blob:
  }

  // Загружает список фото. Пароль спрашивается только при первом запуске на планшете.
  async refresh() {
    const blob = await getBytes(`${this.base}/manifest.enc`);
    if (this.key) {                    // обычный опрос: ключ уже есть, keyinfo не перекачиваем
      try { return await decryptJSON(this.key, "manifest.enc", blob); } catch (e) { this.key = null; }
    }
    const keyinfo = JSON.parse(new TextDecoder().decode(await getBytes(`${this.base}/keyinfo.json`)));
    let manifest = null;
    const saved = await loadKey();
    if (saved && saved.salt === keyinfo.salt) {
      try { manifest = await decryptJSON(saved.key, "manifest.enc", blob); this.key = saved.key; } catch (e) { /* ключ устарел */ }
    }
    let message = "Введите пароль картины (один раз)";
    while (!manifest) {
      const k = await deriveKey(await this.askPassword(message), fromB64(keyinfo.salt), keyinfo.iterations);
      try {
        manifest = await decryptJSON(k, "manifest.enc", blob);
        this.key = k;
        await saveKey({ key: k, salt: keyinfo.salt });
      } catch (e) { message = "Пароль не подошёл. Попробуйте ещё раз"; }
    }
    return manifest;
  }

  async _file(f) {
    if (!f || !f.file) return null;          // ролик или музыка ещё не готовы (нейросеть работает)
    if (!this.cache.has(f.file)) {
      const data = await decryptBytes(this.key, f.file, await getBytes(`${this.base}/${f.file}`));
      this.cache.set(f.file, URL.createObjectURL(new Blob([data], { type: TYPES[f.ext] || "application/octet-stream" })));
    }
    return this.cache.get(f.file);
  }

  // Адреса фото, ролика и музыки одного элемента галереи.
  async item(it) {
    const [photo, video, music] = await Promise.all([this._file(it.photo), this._file(it.video), this._file(it.music)]);
    return { photo, video, music };
  }

  // Освобождает память от файлов, которые не входят в keep (список элементов).
  trim(keep) {
    const names = new Set(keep.flatMap(it => [it.photo?.file, it.video?.file, it.music?.file]));
    for (const [name, url] of this.cache) if (!names.has(name)) { URL.revokeObjectURL(url); this.cache.delete(name); }
  }
}

// Галерея без облака (демонстрация): assets/demo/items.json с открытыми файлами.
export class LocalGallery {
  constructor(url) { this.url = url; this.dir = url.replace(/[^/]*$/, ""); }
  async refresh() { const r = await fetch(this.url, { cache: "no-cache" }); return r.json(); }
  async item(it) {
    const u = f => (f && f.file ? this.dir + f.file + (f.v ? "?v=" + f.v : "") : null);
    return { photo: u(it.photo), video: u(it.video), music: u(it.music) };
  }
  trim() {}
}
