// Говорящая картина — галерея оживлённых фото с музыкой (версия для Android-планшета).
// Фото оживляет компьютер (pc/kartina_pc.py) и кладёт в облако; планшет скачивает и показывает.
// Камера → MediaPipe (лицо + рука) → жесты; микрофон → Vosk → команды.
import { CONFIG } from "./config.js";
import { holdPose, GestureRecognizer } from "./gestures.js";
import { Gallery, GalleryView, State, Event } from "./gallery.js";
import { CloudGallery, LocalGallery, forgetKey } from "./cloud.js";
import { Voice, HELLO } from "./voice.js";

const $ = id => document.getElementById(id);

// Поле ввода пароля поверх экрана загрузки (нужно один раз на планшете).
function askPassword(message) {
  return new Promise(resolve => {
    const box = $("pass");
    box.hidden = false;
    $("pass-msg").textContent = message;
    const input = $("pass-input");
    input.value = "";
    input.focus();
    box.onsubmit = e => {
      e.preventDefault();
      if (!input.value) return;
      box.hidden = true;
      $("status").textContent = "Проверяю пароль…";
      resolve(input.value);
    };
  });
}
const DEBUG = new URLSearchParams(location.search).has("debug");

// ---------- журнал на компьютер-сервер (только в режиме live: там есть адрес /log) ----------
let lastStatT = 0, handFrames = 0, lastPoseK = "", lastPoseT = 0;

// Подсказка: кружок с позой руки заполняется, пока жест держат; крупная надпись — команда выполнена.
let hintKey = "", flashText = "";
function showFeedback(hint, flash, now) {
  const h = document.getElementById("hint"), f = document.getElementById("flash");
  if (!h || !f) return;
  const key = hint ? hint.pose + Math.round(hint.progress * 20) : "";
  if (key !== hintKey) {
    hintKey = key;
    h.style.display = hint ? "flex" : "none";
    if (hint) { h.firstChild.textContent = hint.pose; h.style.setProperty("--p", hint.progress); }
  }
  const t = flash && now < flash.until ? flash.text : "";
  if (t !== flashText) { flashText = t; if (t) f.textContent = t; f.classList.toggle("on", !!t); }
}
const SEND_LOG = !/github\.io$/.test(location.hostname);
function sendLog(line) {
  if (!SEND_LOG) return;
  try { fetch("log", { method: "POST", body: String(line).slice(0, 2000), keepalive: true }).catch(() => {}); } catch (e) {}
}
addEventListener("error", e => sendLog(`ошибка JS;${e.message} @ ${e.filename}:${e.lineno}`));
addEventListener("unhandledrejection", e => sendLog(`ошибка promise;${e.reason?.message || e.reason}`));
for (const k of ["warn", "error"]) {
  const orig = console[k].bind(console);
  console[k] = (...args) => { orig(...args); sendLog(`console.${k};${args.map(x => x?.message || String(x)).join(" ")}`); };
}
sendLog(`открыта;${navigator.userAgent}; secure=${window.isSecureContext}; mediaDevices=${!!navigator.mediaDevices}`);

// ---------- журнал событий (хранится в памяти браузера, смотреть в режиме ?debug) ----------
const journal = {
  log(event, detail = "") {
    const line = `${new Date().toLocaleString("ru-RU")};${event};${detail}`;
    try {
      const all = JSON.parse(localStorage.getItem("journal") || "[]");
      all.push(line);
      localStorage.setItem("journal", JSON.stringify(all.slice(-5000)));
    } catch (e) { /* память недоступна — не страшно */ }
    if (DEBUG) console.log(line);
    sendLog(`${event};${detail}`);
  },
  csv() {
    try { return "время;событие;подробности\n" + JSON.parse(localStorage.getItem("journal") || "[]").join("\n"); }
    catch (e) { return ""; }
  },
};

// ---------- присутствие посетителя: лицо или рука в кадре ----------
class Presence {
  constructor(cfg) { this.cfg = cfg; this.present = false; this.since = null; this.lastSeen = 0; }
  // Возвращает Event.ARRIVED / Event.LEFT при смене состояния, иначе null.
  update(seen, now) {
    if (seen) this.lastSeen = now;
    if (!this.present) {
      if (seen) {
        this.since ??= now;
        if (now - this.since >= this.cfg.arrive_hold_s) { this.present = true; this.since = null; return Event.ARRIVED; }
      } else this.since = null;
    } else if (now - this.lastSeen > this.cfg.lost_after_s) {
      this.present = false;
      return Event.LEFT;
    }
    return null;
  }
}

async function loadVision() {
  const mp = CONFIG.mediapipe;
  const vision = await import(mp.lib);
  const files = await vision.FilesetResolver.forVisionTasks(mp.wasm);
  const make = async (Task, model, extra) => {
    for (const delegate of ["GPU", "CPU"]) {
      try {
        return await Task.createFromOptions(files, {
          baseOptions: { modelAssetPath: model, delegate }, runningMode: "VIDEO", ...extra,
        });
      } catch (e) { console.warn(`${delegate} не подошёл`, e); }
    }
    throw new Error("не удалось запустить MediaPipe");
  };
  const hands = await make(vision.HandLandmarker, mp.hand_model, {
    numHands: 1,
    minHandDetectionConfidence: CONFIG.gestures.min_confidence,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  const faces = await make(vision.FaceDetector, mp.face_model, { minDetectionConfidence: 0.5 });
  return { hands, faces };
}

async function startCamera(video) {
  if (!window.isSecureContext || !navigator.mediaDevices)
    throw new Error("Chrome считает адрес небезопасным — флаг unsafely-treat-insecure-origin-as-secure не применён");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
  });
  video.srcObject = stream;
  await video.play();
}

let wakeLock = null;
async function keepScreenOn() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch (e) { console.warn("wake lock", e); }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") keepScreenOn();
});

async function main() {
  const canvas = $("screen"), video = $("camera"), overlay = $("start"), status = $("status");
  const G = CONFIG.gallery;
  const view = new GalleryView(canvas);
  if (G.cloud_url && new URLSearchParams(location.search).has("forgetkey")) await forgetKey();
  // Открыто с компьютера-сервера (live_server.py) — фото берутся с него и обновляются «вживую».
  const qs = new URLSearchParams(location.search);
  if (qs.get("cloud")) G.cloud_url = qs.get("cloud");          // для проверки: другая папка облака
  const LIVE = !qs.get("cloud") && (!/github\.io$/.test(location.hostname) || qs.has("live"));
  // Облачный «прямой эфир»: компьютер выкладывает в бакет ход оживления — опрашиваем часто.
  const FAST = LIVE || (!!G.cloud_url && G.cloud_poll_s > 0);
  const source = LIVE ? new LocalGallery("gallery/items.json")
    : G.cloud_url ? new CloudGallery(G.cloud_url, askPassword) : new LocalGallery(G.demo);
  const gallery = new Gallery(G, source, view, journal);
  const recognizer = new GestureRecognizer(CONFIG.gestures);
  const presence = new Presence(CONFIG.presence);
  view.resize();
  window.addEventListener("resize", () => view.resize());
  const net = () => (navigator.onLine ? "есть" : "нет");

  new MutationObserver(() => sendLog("экран;" + status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
  status.textContent = LIVE ? "Загружаю фото с компьютера…" : G.cloud_url ? "Загружаю фото из облака…" : "Загружаю демонстрационные фото…";
  try {
    await gallery.refresh();
    await gallery.go(gallery.index, 0, false);
  } catch (e) {
    status.textContent = "Не удалось получить фото: " + e.message + ". Проверьте интернет и адрес облака в config.js";
    throw e;
  }

  status.textContent = "Загружаю распознавание жестов и речи…";
  let voice = null, lastVoice = "";
  if (CONFIG.voice?.enabled) {
    voice = new Voice(CONFIG.voice, (cmd, text) => {
      const now = performance.now() / 1000;
      lastVoice = text;
      if (cmd === HELLO) { gallery.onEvent(Event.ARRIVED, now); journal.log("голос", "привет"); }
      else gallery.onEvent(cmd, now, "голос");
    });
    voice.speaking = () => gallery.playing();     // пока играет музыка, нужна фраза «картина, …» (если wake_required)
    let duckTimer = 0;
    voice.onHearing = () => {
      const au = gallery.audio;
      if (au.paused) return;
      au.volume = Math.min(au.volume, CONFIG.voice.duck_volume ?? 0.15);
      clearTimeout(duckTimer);
      duckTimer = setTimeout(() => { au.volume = gallery.vol(); }, (CONFIG.voice.duck_s ?? 2.5) * 1000);
    };
    voice.onHeard = (text, conf, cmd) => journal.log("услышал", `${text} (уверенность ${conf.toFixed(2)}) → ${cmd || "не команда"}`);
  }
  const voiceInit = voice ? voice.init().catch(e => { console.warn("голос", e); journal.log("голос недоступен", e.message); voice = null; }) : null;
  let vision;
  try { vision = await loadVision(); }
  catch (e) { status.textContent = "Ошибка загрузки MediaPipe: " + e.message; throw e; }
  await voiceInit;
  status.textContent = "Нажмите на экран, чтобы оживить картину";
  overlay.classList.add("ready");

  await new Promise(resolve => overlay.addEventListener("click", resolve, { once: true }));
  overlay.textContent = "Включаю камеру…";
  // Некоторые браузеры не отвечают на эти запросы вовсе — ждём не дольше 2 с.
  const upTo = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise(r => setTimeout(r, ms))]);
  await upTo(document.documentElement.requestFullscreen?.({ navigationUI: "hide" }), 2000);
  await upTo(screen.orientation?.lock?.("portrait"), 2000);
  // Разблокировка звука (браузер разрешает его только после касания). Без файла play() ждёт вечно — поэтому тишина.
  try {
    const au = gallery.audio, src = au.getAttribute("src");
    if (!src) au.src = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
    au.muted = true;
    await Promise.race([au.play(), new Promise(r => setTimeout(r, 1500))]);
    au.pause(); au.muted = false; au.currentTime = 0;
    if (!src) au.removeAttribute("src");
  } catch (e) {}
  try { const v = gallery.view.cur?.video; if (v) { v.muted = true; v.play().catch(() => {}); } } catch (e) {}
  await upTo(keepScreenOn(), 2000);
  // Камера нужна только для жестов: если её нет или доступ не дали за 15 с — картина работает без жестов.
  let camera = true, camWhy = "";
  try {
    await Promise.race([startCamera(video),
      new Promise((_, no) => setTimeout(() => no(new Error("нет ответа на запрос камеры")), 15000))]);
  } catch (e) {
    camera = false;
    camWhy = e.name === "NotAllowedError" ? "доступ запрещён — разрешите камеру для сайта в Chrome"
           : e.name === "NotFoundError" ? "камера не найдена"
           : e.name === "NotReadableError" ? "камера занята другим приложением"
           : e.message;
    journal.log("камера недоступна, работаю без жестов", e.message);
    gallery.onEvent(Event.ARRIVED, performance.now() / 1000);   // без камеры считаем, что зритель есть
  }
  if (voice) {
    try { await Promise.race([voice.start(), new Promise((_, no) => setTimeout(() => no(new Error("нет ответа на запрос микрофона")), 15000))]); }
    catch (e) { console.warn("микрофон", e); journal.log("микрофон недоступен", e.message); voice = null; }
  }
  overlay.remove();
  journal.log("картина запущена", `сеть: ${net()}; голос: ${voice ? "да" : "нет"}`);

  // Новые фото: с сервера-компьютера — каждые 3 секунды (видно, как фото оживает),
  // из облака — раз в несколько минут, когда у картины никого нет.
  let busy = false;
  setInterval(async () => {
    if (busy || (!FAST && gallery.state !== State.IDLE)) return;
    busy = true;
    try {
      const what = await gallery.refresh();
      const now = performance.now() / 1000;
      if (what === "new") await gallery.go(gallery.index, now, (gallery.current()?.status || "ready") === "ready");
      else if (what === "ready") await gallery.go(gallery.index, now, true);
      else if (what === "list") await gallery.go(gallery.index, now, false);
    } catch (e) { console.warn("обновление не удалось", e); }
    busy = false;
  }, LIVE ? 3000 : FAST ? G.cloud_poll_s * 1000 : G.update_check_min * 60 * 1000);

  const dbg = DEBUG ? $("debug") : null;
  if (dbg) {
    dbg.hidden = false;
    dbg.append(document.createTextNode(""));
    const b = document.createElement("button");
    b.textContent = "Скачать журнал";
    b.onclick = () => window.downloadJournal();
    dbg.append(b);
    video.classList.add("visible");
    window.kartina = { gallery, Event };          // для проверки из консоли
  }

  let frame = 0, lastVideoTime = -1, fpsT = performance.now(), fpsN = 0, lastGesture = "", faceSeen = false;
  const loop = () => {
    const nowMs = performance.now(), now = nowMs / 1000;
    if (camera && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      frame++;
      const awake = gallery.state !== State.IDLE;
      let handLm = null;
      if (awake) {
        const r = vision.hands.detectForVideo(video, nowMs);
        if (r.landmarks && r.landmarks.length) handLm = r.landmarks[0].map(p => ({ x: 1 - p.x, y: p.y }));
      }
      if (!awake || frame % 3 === 0) {
        const r = vision.faces.detectForVideo(video, nowMs);
        faceSeen = !!(r.detections && r.detections.length);
      }
      const ev = presence.update(faceSeen || !!handLm, now);
      if (ev) gallery.onEvent(ev, now);
      const g = recognizer.process(handLm, now);
      if (handLm) {
        handFrames++;
        // Для настройки: раз в 2 с (и при смене позы) пишем в журнал, что картина видит.
        const pk = recognizer.pose || "—";
        if (pk !== lastPoseK || now - lastPoseT > 2) {
          lastPoseK = pk; lastPoseT = now;
          sendLog(`рука;поза ${pk}; ${JSON.stringify(holdPose.last || {})}`);
        }
      }
      if (g) { gallery.onEvent(g, now); lastGesture = g; }
      fpsN++;
    }
    gallery.update(now);
    showFeedback(recognizer.hint, gallery.flash, now);
    view.draw(now, gallery.zoom, gallery.rot, gallery.caption(now));
    if (dbg && nowMs - fpsT > 1000) {
      const st = (camera ? "" : `КАМЕРА ВЫКЛ (${camWhy}) · `) + `кадров/с: ${fpsN} · ${gallery.state} · фото ${gallery.index + 1}/${gallery.items.length} · посетитель: ${presence.present ? "да" : "нет"} · рука в кадре: ${handFrames} · жест: ${lastGesture || "—"} · голос: ${voice ? (lastVoice || "слушаю") : "выкл"} · сеть: ${net()}` + (() => {
        const v = gallery.view.cur?.video;
        if (!v) return " · ролик: нет";
        return ` · ролик: rs${v.readyState} ${v.paused ? "пауза" : "идёт"} t=${v.currentTime.toFixed(1)} ${v.videoWidth}×${v.videoHeight}` +
          (v.error ? ` ошибка ${v.error.code} ${v.error.message || ""}` : "") + (v.parentNode ? "" : " (вне стр.)");
      })() + " · v20";
      dbg.firstChild.textContent = st;
      if (nowMs - lastStatT > 10000) { sendLog("состояние;" + st); lastStatT = nowMs; }
      fpsN = 0; fpsT = nowMs; handFrames = 0;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// Кэш для работы без интернета после первого запуска.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(e => console.warn(e));

window.downloadJournal = () => {
  const blob = new Blob(["﻿" + journal.csv()], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "journal.csv";
  a.click();
};

main().catch(e => console.error(e));
