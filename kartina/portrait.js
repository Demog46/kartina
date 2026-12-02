// Отрисовка портрета из слоёв PNG: губы, моргание, подписи.
const MOUTHS = "ABCDEFGHX".split("");

function loadImage(src) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("не загрузился " + src));
    img.src = src;
  });
}

export class Portrait {
  constructor(canvas, folder) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.folder = folder;
    this.nextBlink = 2;
    this.blinkUntil = 0;
  }

  // src(name) → адрес файла слоя. По умолчанию — из папки приложения,
  // для облака — blob: с уже расшифрованной картинкой (см. cloud.js).
  async load(src = name => `${this.folder}/${name}`) {
    this.base = await loadImage(src("base.png"));
    this.eyes = await loadImage(src("eyes_closed.png"));
    this.mouths = {};
    for (const m of MOUTHS) this.mouths[m] = await loadImage(src(`mouth_${m}.png`));
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
  }

  // Изображение заполняет экран целиком (лишнее по краям обрезается).
  _cover(img) {
    const { width: W, height: H } = this.canvas;
    const k = Math.max(W / img.width, H / img.height);
    const w = img.width * k, h = img.height * k;
    this.ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  }

  draw(now, mouth = "X", caption = null) {
    const ctx = this.ctx;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this._cover(this.base);
    this._cover(this.mouths[mouth] || this.mouths.X);
    if (now >= this.nextBlink) {
      this.blinkUntil = now + 0.15;
      this.nextBlink = now + 3 + Math.random() * 3;
    }
    if (now < this.blinkUntil) this._cover(this.eyes);
    if (caption) this._caption(caption);
  }

  _caption(text) {
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    const pad = Math.round(H * 0.012);
    let size = Math.round(H * 0.022);
    ctx.font = `${size}px sans-serif`;
    const words = text.split(" ");
    const lines = [];
    let line = "";
    for (const w of words) {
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
