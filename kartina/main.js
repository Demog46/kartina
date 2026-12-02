// Говорящая картина с управлением жестами — версия для Android-планшета.
// Работает в Chrome: камера → MediaPipe (лицо + рука) → жесты → сценарий → портрет и звук.
import { CONFIG } from "./config.js";
import { GestureRecognizer } from "./gestures.js";
import { Scenario, State, Event } from "./scenario.js";
import { Speech } from "./speech.js";
import { Portrait } from "./portrait.js";

import { openCloudPortrait, forgetKey } from "./cloud.js";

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
  const portrait = new Portrait(canvas, CONFIG.portrait_dir);
  const speech = new Speech();
  const scenario = new Scenario(CONFIG, speech, journal);
  const recognizer = new GestureRecognizer(CONFIG.gestures);
  const presence = new Presence(CONFIG.presence);

  portrait.resize();
  window.addEventListener("resize", () => portrait.resize());

  status.textContent = "Загружаю портрет и звуки…";
  const allAudio = [...Object.values(CONFIG.phrases), ...CONFIG.stories.map(s => s.audio)];
  const loadPortrait = async () => {
    if (!CONFIG.cloud_url) return portrait.load();
    if (new URLSearchParams(location.search).has("forgetkey")) await forgetKey();
    status.textContent = "Загружаю зашифрованный портрет из облака…";
    try {
      const cloud = await openCloudPortrait(CONFIG.cloud_url, askPassword);
      await portrait.load(cloud.src);
      journal.log("портрет из облака", cloud.version);
    } catch (e) {
      status.textContent = "Не удалось получить портрет из облака: " + e.message;
      throw e;
    }
  };
  await Promise.all([loadPortrait(), speech.preload(allAudio)]);
  portrait.draw(0);

  status.textContent = "Загружаю распознавание жестов…";
  let vision;
  try { vision = await loadVision(); }
  catch (e) {
    status.textContent = "Нет интернета для первого запуска или ошибка MediaPipe: " + e.message;
    throw e;
  }
  status.textContent = "Нажмите на экран, чтобы оживить картину";
  overlay.classList.add("ready");

  // Первое касание: полноэкранный режим, разрешение камеры, разблокировка звука.
  await new Promise(resolve => overlay.addEventListener("click", resolve, { once: true }));
  overlay.textContent = "Включаю камеру…";
  try { await document.documentElement.requestFullscreen?.({ navigationUI: "hide" }); } catch (e) {}
  try { await screen.orientation?.lock?.("portrait"); } catch (e) {}
  await speech.unlock(CONFIG.phrases.hint);
  await keepScreenOn();
  try { await startCamera(video); }
  catch (e) { overlay.textContent = "Нет доступа к камере: разрешите его в настройках Chrome и обновите страницу"; throw e; }
  overlay.remove();
  journal.log("картина запущена");

  const dbg = DEBUG ? $("debug") : null;
  if (dbg) {
    dbg.hidden = false;
    dbg.append(document.createTextNode(""));
    const b = document.createElement("button");
    b.textContent = "Скачать журнал";
    b.onclick = () => window.downloadJournal();
    dbg.append(b);
    video.classList.add("visible");
  }

  let frame = 0, lastVideoTime = -1, fps = 0, fpsT = performance.now(), fpsN = 0, lastGesture = "";
  let faceSeen = false;
  const loop = () => {
    const nowMs = performance.now();
    const now = nowMs / 1000;
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      frame++;
      const awake = scenario.state !== State.IDLE;
      let handLm = null;
      // Руку ищем, только когда картина проснулась; лицо — каждые 3 кадра.
      if (awake) {
        const r = vision.hands.detectForVideo(video, nowMs);
        if (r.landmarks && r.landmarks.length) handLm = r.landmarks[0].map(p => ({ x: 1 - p.x, y: p.y }));
      }
      if (!awake || frame % 3 === 0) {
        const r = vision.faces.detectForVideo(video, nowMs);
        faceSeen = !!(r.detections && r.detections.length);
      }
      const ev = presence.update(faceSeen || !!handLm, now);
      if (ev) scenario.onEvent(ev, now);
      const g = recognizer.process(handLm, now);
      if (g) { scenario.onEvent(g, now); lastGesture = g; }
      fpsN++;
    }
    scenario.update(now);
    portrait.draw(now, speech.mouth(), scenario.hint());
    if (dbg && nowMs - fpsT > 1000) {
      fps = fpsN; fpsN = 0; fpsT = nowMs;
      dbg.firstChild.textContent = `кадров/с: ${fps} · состояние: ${scenario.state} · посетитель: ${presence.present ? "да" : "нет"} · последний жест: ${lastGesture || "—"}`;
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
