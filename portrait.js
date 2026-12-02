// Отрисовка портрета: ролики, оживлённые нейросетью, или слои PNG (губы по речи, моргание),
// приближение и подписи.
const MOUTHS = "ABCDEFGHX".split("");

function loadImage(src) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("не загрузился " + src));
    img.src = src;
  });
}

function loadVideo(src, loop) {
  return new Promise((ok, fail) => {
    const v = document.createElement("video");
    v.muted = true;                 // голос идёт отдельной дорожкой с разметкой губ
    v.playsInline = true;
    v.loop = loop;
    v.preload = "auto";
    v.oncanplay = () => ok(v);
    v.onerror = () => fail(new Error("не загрузился ролик " + src));
    v.src = src;
    v.load();
  });
}

export class Portrait {
  static FOCUS = [0.5, 0.38];   // где на портрете лицо (доли кадра)

  constructor(canvas, folder) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.folder = folder;
    this.nextBlink = 2;
    this.blinkUntil = 0;
    this.clips = {};
    this.current = null;
  }

  // src(name) → адрес файла слоя. По умолчанию — из папки приложения,
  // для облака — blob: с уже расшифрованной картинкой (см. cloud.js).
  async load(src = name => `${this.folder}/${name}`) {
    this.base = await loadImage(src("base.png"));
    this.eyes = await loadImage(src("eyes_closed.png"));
    this.mouths = {};
    for (const m of MOUTHS) this.mouths[m] = await loadImage(src(`mouth_${m}.png`));
  }

  // urls: {idle, greeting, farewell} → адреса роликов (пустые пропускаются).
  async loadClips(urls) {
    this.clips = {};
    for (const [name, url] of Object.entries(urls || {})) {
      if (!url) continue;
      try { this.clips[name] = await loadVideo(url, name === "idle"); }
      catch (e) { console.warn(e); }
    }
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
  }

  // Изображение заполняет экран целиком (лишнее по краям обрезается).
  // При приближении лицо смещается к центру экрана, края изображения не открываются.
  _cover(img, iw = img.width, ih = img.height) {
    const { width: W, height: H } = this.canvas;
    const z = this.zoomNow || 1;
    const k = Math.max(W / iw, H / ih) * z;
    const w = iw * k, h = ih * k;
    const [fx, fy] = Portrait.FOCUS;
    const shift = 1 - 1 / z;
    const cx = Math.min(0, Math.max(W - w, (W - w) / 2 + (0.5 - fx) * w * shift));
    const cy = Math.min(0, Math.max(H - h, (H - h) / 2 + (0.5 - fy) * h * shift));
    this.ctx.drawImage(img, cx, cy, w, h);
  }

  // Выбор ролика: приветствие и прощание играют один раз, затем — ролик ожидания.
  _clip(name) {
    let v = name && this.clips[name];
    if (v && name !== "idle" && v.ended && this.current === v) v = this.clips.idle;
    if (!v) v = name ? this.clips.idle : null;
    if (v !== this.current) {
      if (this.current) this.current.pause();
      this.current = v || null;
      if (v) { v.currentTime = 0; v.play().catch(() => {}); }
    }
    return v && v.readyState >= 2 ? v : null;
  }

  draw(now, mouth = "X", caption = null, zoom = 1, clipName = null) {
    const ctx = this.ctx;
    const dt = Math.min(0.1, now - (this.lastT ?? now));      // плавное приближение за ~0,3 с
    this.lastT = now;
    this.zoomNow = this.zoomNow ?? 1;
    this.zoomNow += (zoom - this.zoomNow) * Math.min(1, dt * 10);
    if (Math.abs(this.zoomNow - zoom) < 0.002) this.zoomNow = zoom;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const video = this._clip(clipName);
    if (video) {
      this._cover(video, video.videoWidth, video.videoHeight);
    } else {
      this._cover(this.base);
      this._cover(this.mouths[mouth] || this.mouths.X);
      if (now >= this.nextBlink) {
        this.blinkUntil = now + 0.15;
        this.nextBlink = now + 3 + Math.random() * 3;
      }
      if (now < this.blinkUntil) this._cover(this.eyes);
    }
    if (caption) this._caption(caption);
  }

  _caption(text) {
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    const pad = Math.round(H * 0.012);
    const size = Math.round(H * 0.022);
    ctx.font = `${size}px sans-serif`;
    const lines = [];
    let line = "";
    for (const w of text.split(" ")) {
      const test = line ? line + " " + w : w;
      if (ctx.measureText(test).width > W * 0.9 && line) { lines.push(line); line = w; }
      else line = test;
    }
    lines.push(line);
    const stripH = lines.length * size * 1.35 + pad * 2;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, H - stripH, W, stripH);
    ctx.fillStyle = "#f0e6d2";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((l, i) => ctx.fillText(l, W / 2, H - stripH + pad + i * size * 1.35));
  }
}
