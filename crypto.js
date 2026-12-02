// Шифрование фотографий портрета: AES-256-GCM, ключ из пароля по PBKDF2-SHA-256.
// Используется и страницей шифрования (encrypt.html), и самой картиной.
//
// Формат зашифрованного файла (.enc):
//   "KRT1" (4 байта) | IV (12 байт, случайный) | шифртекст + тег GCM (16 байт)
// Имя файла передаётся как дополнительные аутентифицируемые данные (AAD),
// поэтому подменить один файл другим незаметно нельзя.

export const MAGIC = new TextEncoder().encode("KRT1");
export const PBKDF2_ITERATIONS = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
export const toB64 = bytes => btoa(String.fromCharCode(...bytes));
export const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// Ключ из пароля. extractable = false: ключ нельзя вынуть даже скриптом на странице.
export async function deriveKey(password, salt, iterations = PBKDF2_ITERATIONS) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptBytes(key, name, data) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(name) }, key, data));
  const out = new Uint8Array(4 + 12 + ct.length);
  out.set(MAGIC, 0);
  out.set(iv, 4);
  out.set(ct, 16);
  return out;
}

// Бросает исключение, если ключ неверный или файл повреждён/подменён.
export async function decryptBytes(key, name, blob) {
  const b = new Uint8Array(blob);
  if (b.length < 32 || MAGIC.some((v, i) => b[i] !== v)) throw new Error(`${name}: это не зашифрованный файл картины`);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b.subarray(4, 16), additionalData: enc.encode(name) }, key, b.subarray(16));
    return new Uint8Array(pt);
  } catch (e) {
    throw new Error(`${name}: не прошёл проверку подлинности (неверный ключ, файл повреждён или подменён)`);
  }
}

export const encryptJSON = (key, name, obj) => encryptBytes(key, name, enc.encode(JSON.stringify(obj)));
export const decryptJSON = async (key, name, blob) => JSON.parse(dec.decode(await decryptBytes(key, name, blob)));
