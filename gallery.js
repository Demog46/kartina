// Галерея оживлённых фото: показ ролика, музыка к каждому фото, листание, вращение, приближение.
// Команды приходят одинаковыми событиями и от жестов, и от голоса (см. voice.js).
import { Gesture } from "./gestures.js";

export const State = { IDLE: "ожидание", SHOW: "показ" };
export const Event = { ARRIVED: "посетитель подошёл", LEFT: "посетитель отошёл" };
const ZOOMS = [1, 1.5, 2];

function loadImage(src) {
  return new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("фото не загрузилось")); i.src = src; });
}
function loadVideo(src) {
  // На планшетах Chrome часто не грузит ролик заранее, и событие canplay не приходит.
  // Поэтому ждём совсем недолго: до готовности ролика рисуется фото, затем плавно начинается видео.
  return new Promise(ok => {
    const v = document.createElement("video");
    v.muted = true; v.loop = true; v.playsInline = true; v.preload = "auto";
    v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
    let done = false;
    const fin = x => { if (!done) { done = true; ok(x); } };
    v.oncanplay = v.onloadeddata = () => fin(v);
    v.onerror = () => fin(null);           // ролик не загрузился — покажем фото
    setTimeout(() => fin(v), 700);     // не задерживаем листание: фото покажем сразу, ролик подхватится сам
    v.src = src;
    v.load();
  });
}

// ---------------------------------------------------------------- отрисовка
export class GalleryView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.cur = null;            // {img, video}
    this.prev = null;           // для плавной смены
    this.fadeStart = 0;
    this.zoomNow = 1;
    this.rotNow = 0;
    this.lastT = 0;
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(innerWidth * dpr);
    this.canvas.height = Math.round(innerHeight * dpr);
  }

  show(slide, now) {
    if (this.prev?.video && this.prev !== this.cur) this.prev.video.pause();
    this.prev = this.cur;
    this.cur = slide;
    this.fadeStart = now;
    // В странице держим только ролики текущего и предыдущего фото (см. #clips в index.html).
    const box = document.getElementById("clips");
    if (box) {
      for (const v of [...box.children]) if (v !== slide.video && v !== this.prev?.video) { v.pause(); v.remove(); }
      if (slide.video && slide.video.parentNode !== box) box.appendChild(slide.video);
    }
    if (slide.video) { slide.video.currentTime = 0; slide.video.play().catch(() => {}); }
  }

  // Видео могло встать на паузу (экономия энергии, вкладка была скрыта) — запускаем снова.
  keepPlaying() {
    const v = this.cur?.video;
    if (v && v.paused && v.readyState >= 1) v.play().catch(() => {});
  }

  _drawSlide(s, alpha, zoom, rot) {
    const src = s.video && s.video.readyState >= 2 ? s.video : s.img;
    if (!src) return;
    const iw = src.videoWidth || src.width, ih = src.videoHeight || src.height;
    const { width: W, height: H } = this.canvas;
    const ctx = this.ctx;
    const r = rot * Math.PI / 180;
    // При повороте на 90° меняются местами ширина и высота, вписываем «по меньшей стороне» с полями.
    const c = Math.abs(Math.cos(r)), sn = Math.abs(Math.sin(r));
    const bw = iw * c + ih * sn, bh = iw * sn + ih * c;
    const k = Math.min(W / bw, H / bh) * zoom;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(W / 2, H / 2);
    ctx.rotate(r);
    ctx.drawImage(src, -iw * k / 2, -ih * k / 2, iw * k, ih * k);
    ctx.restore();
  }

  draw(now, zoom, rot, caption) {
    if (!this._kp || now - this._kp > 1) { this._kp = now; this.keepPlaying(); }
    const dt = Math.min(0.1, now - (this.lastT || now));
    this.lastT = now;
    const a = Math.min(1, dt * 8);
    this.zoomNow += (zoom - this.zoomNow) * a;
    this.rotNow += (rot - this.rotNow) * a;
    const ctx = this.ctx;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const f = Math.min(1, (now - this.fadeStart) / 0.6);
    if (this.prev && f < 1) this._drawSlide(this.prev, 1 - f, this.zoomNow, this.rotNow);
    if (this.cur) this._drawSlide(this.cur, f, this.zoomNow, this.rotNow);
    if (caption) this._caption(caption);
  }

  _caption(text) {
    const ctx = this.ctx, { width: W, height: H } = this.canvas;
    const size = Math.round(H * 0.022), pad = Math.round(H * 0.012);
    ctx.font = `${size}px sans-serif`;
    const lines = [];
    let line = "";
    for (const w of text.split(" ")) {
      const t = line ? line + " " + w : w;
      if (ctx.measureText(t).width > W * 0.9 && line) { lines.push(line); line = w; } else line = t;
    }
    lines.push(line);
    const h = lines.length * size * 1.35 + pad * 2;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, H - h, W, h);
    ctx.fillStyle = "#f0e6d2";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((l, i) => ctx.fillText(l, W / 2, H - h + pad + i * size * 1.35));
  }
}

// ---------------------------------------------------------------- сценарий
export class Gallery {
  constructor(cfg, source, view, journal) {
    this.cfg = cfg;
    this.source = source;          // CloudGallery или LocalGallery
    this.view = view;
    this.journal = journal;
    this.items = [];
    this.version = null;
    this.index = 0;
    this.state = State.IDLE;
    this.present = false;
    this.lastSeen = 0;
    this.lastAction = 0;
    this.zoom = 1;
    this.rot = 0;
    this.captionUntil = 0;
    this.flash = null;             // короткая крупная надпись о выполненной команде
    this.volume = 1;               // громкость, которую выбрал посетитель (0…1), умножается на music_volume
    try { const v = parseFloat(localStorage.getItem("volume")); if (v >= 0 && v <= 1) this.volume = v; } catch (e) {}
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.loading = null;
  }

  // Возвращает действие для картины: null — ничего, "new" — появилось новое фото (показать его),
  // "ready" — текущее фото только что ожило (перезагрузить и включить музыку), "list" — изменился список.
  async refresh() {
    const m = await this.source.refresh();
    if (m.version === this.version) return null;
    const old = new Map(this.items.map(it => [it.id, it]));
    const cur = this.items[this.index];
    this.items = m.items || [];
    this.version = m.version;
    const fresh = this.items.filter(it => !old.has(it.id));
    if (fresh.length) {                      // новое фото — сразу на экран
      this.index = this.items.indexOf(fresh[fresh.length - 1]);
      this.journal.log("новое фото", fresh.map(f => f.title).join(", "));
      return "new";
    }
    const i = this.items.findIndex(it => it.id === cur?.id);
    this.index = i >= 0 ? i : Math.max(0, Math.min(this.index, this.items.length - 1));
    const now = this.items[this.index];
    if (now && cur && now.id === cur.id && (cur.status || "ready") !== "ready" && (now.status || "ready") === "ready") {
      this.journal.log("фото ожило", now.title);
      return "ready";
    }
    return i >= 0 ? null : "list";
  }

  current() { return this.items[this.index]; }

  async _slide(it) {
    const u = await this.source.item(it);
    const [img, video] = await Promise.all([loadImage(u.photo), u.video ? loadVideo(u.video) : null]);
    return { id: it.id, img, video, music: u.music };
  }

  // Переход к фото с номером i; music — сразу включить музыку.
  async go(i, now, music) {
    const n = this.items.length;
    if (!n) return;
    this.index = ((i % n) + n) % n;
    const it = this.items[this.index];
    const job = this._slide(it);
    this.loading = job;
    let slide;
    try { slide = await job; } catch (e) { this.journal.log("ошибка загрузки фото", e.message); return; }
    if (this.loading !== job) return;      // пока грузили, пользователь пролистал дальше
    this.view.show(slide, performance.now() / 1000);
    this.zoom = 1; this.rot = 0;
    this.audio.pause();
    if (!slide.music) { this.audio.removeAttribute("src"); music = false; }
    else this.audio.src = slide.music;
    this.audio.volume = this.vol();
    if (music) this.audio.play().catch(e => console.warn("музыка", e));
    this.captionUntil = performance.now() / 1000 + 6;
    this.lastAction = performance.now() / 1000;
    this.journal.log("фото", it.title);
    // заранее готовим соседние фото, остальные выгружаем из памяти
    const near = [-1, 0, 1].map(d => this.items[(this.index + d + n) % n]);
    this.source.trim(near);
    near.forEach(x => x !== it && this.source.item(x).catch(() => {}));
  }

  vol() { return this.cfg.music_volume * this.volume; }

  _setVolume(v, now) {
    this.volume = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
    this.audio.volume = this.vol();
    try { localStorage.setItem("volume", String(this.volume)); } catch (e) {}
    this.flash = { text: `${this.volume ? "🔊" : "🔇"} громкость ${Math.round(this.volume * 100)} %`, until: now + 1.5 };
  }

  playing() { return !this.audio.paused && !this.audio.ended; }

  _fadeOut() {
    const a = this.audio, v0 = a.volume;
    let k = 1;
    const t = setInterval(() => { k -= 0.1; a.volume = Math.max(0, v0 * k); if (k <= 0) { clearInterval(t); a.pause(); a.volume = v0; } }, 100);
  }

  onEvent(ev, now, source = "жест") {
    if (ev === Event.ARRIVED) {
      this.present = true;
      this.lastSeen = now;
      if (this.state === State.IDLE) {
        this.state = State.SHOW;
        this.journal.log("посетитель подошёл");
        this.audio.currentTime = 0;
        this.audio.volume = this.vol();
        this.audio.play().catch(() => {});
        this.captionUntil = now + 6;
        this.lastAction = now;
      }
      return;
    }
    if (ev === Event.LEFT) { this.present = false; return; }
    if (!Object.values(Gesture).includes(ev)) return;
    this.journal.log(source, ev);
    this.lastSeen = now;
    this.lastAction = now;
    if (this.state === State.IDLE) this.state = State.SHOW;
    if (ev === Gesture.PLAY_PAUSE) ev = this.playing() ? Gesture.DOWN : Gesture.UP;
    if (ev !== Gesture.DOWN && ev !== Gesture.VOL_UP && ev !== Gesture.VOL_DOWN) this.userPaused = false;
    const FLASH = { [Gesture.RIGHT]: "▶ дальше", [Gesture.LEFT]: "◀ назад", [Gesture.UP]: "♪ музыка", [Gesture.DOWN]: "⏸ пауза",
      [Gesture.ZOOM_IN]: "🔍 ближе", [Gesture.ZOOM_OUT]: "🔍 дальше", [Gesture.ROTATE]: "↻ поворот" };
    if (FLASH[ev]) this.flash = { text: FLASH[ev], until: now + 1.2 };
    const step = this.cfg.volume_step ?? 0.15;
    switch (ev) {
      case Gesture.VOL_UP:
        this._setVolume(this.volume + step, now);
        if (this.audio.paused && !this.userPaused) this.audio.play().catch(() => {});
        return;
      case Gesture.VOL_DOWN: this._setVolume(this.volume - step, now); return;
      case Gesture.RIGHT: return this.go(this.index + 1, now, true);
      case Gesture.LEFT: return this.go(this.index - 1, now, true);
      case Gesture.UP:
        if (this.audio.ended) this.audio.currentTime = 0;
        this.audio.play().catch(() => {});
        this.captionUntil = now + 4;
        return;
      case Gesture.DOWN: this.audio.pause(); this.userPaused = true; this.captionUntil = now + 4; return;
      case Gesture.ZOOM_IN: {             // по кругу: на максимуме — обратно к целому фото
        const i = ZOOMS.indexOf(this.zoom) + 1;
        this.zoom = ZOOMS[i >= ZOOMS.length ? 0 : i];
        this.flash = { text: this.zoom === 1 ? "🔍 целиком" : `🔍 ×${this.zoom}`, until: now + 1.2 };
        return;
      }
      case Gesture.ZOOM_OUT: this.zoom = ZOOMS[Math.max(0, ZOOMS.indexOf(this.zoom) - 1)]; return;
      case Gesture.ROTATE: this.rot += 90; return;
    }
  }

  update(now) {
    if (this.present) this.lastSeen = now;
    const cur = this.items[this.index];
    if (cur && (cur.status || "ready") !== "ready") { this.lastAction = now; }   // пока фото оживает — не листаем
    if (this.state === State.SHOW && now - this.lastSeen > this.cfg.leave_timeout_s) {
      this.journal.log("посетитель ушёл");
      this.state = State.IDLE;
      this._fadeOut();
      this.zoom = 1;
      this.rot = Math.round(this.rot / 360) * 360;
      this.lastAction = now;
    }
    // Посетитель у картины, музыка закончилась и он ничего не делает — следующее фото.
    if (this.state === State.SHOW && !this.playing() && !this.userPaused && this.cfg.auto_next_s &&
        now - this.lastAction > this.cfg.auto_next_s && this.items.length > 1) {
      this.go(this.index + 1, now, true);
      this.lastAction = now;
    }
    // Никого нет — тихое слайд-шоу.
    if (this.state === State.IDLE && this.cfg.idle_slide_s && now - this.lastAction > this.cfg.idle_slide_s && this.items.length > 1) {
      this.go(this.index + 1, now, false);
      this.lastAction = now;
    }
  }

  caption(now) {
    if (!this.items.length) return "Фото пока нет: положите фотографии в папку на компьютере";
    const it = this.items[this.index];
    if (it && (it.status || "ready") !== "ready") {
      const p = Math.round(it.progress || 0);
      return it.status === "error" ? `«${it.title}»: не удалось оживить — ${it.error || "ошибка"}`
        : `«${it.title}»: нейросеть оживляет фото… ${p} %${it.stage ? " · " + it.stage : ""}`;
    }
    if (now > this.captionUntil) return null;
    const music = this.playing() ? "♪" : "пауза";
    return `${it.title} · ${this.index + 1} из ${this.items.length} · ${music} · ` +
      "✋ замри и махни — листать · 👍/👎 — громче/тише · ✊ — пауза · ☝️ — ближе · ✌️ — повернуть";
  }
}
