// Воспроизведение фраз и выдача формы рта по разметке Rhubarb Lip Sync.
// Для каждой фразы нужны два файла: имя.mp3 и имя.json.

export class Speech {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.cues = [];
    this.playing = false;
    this.paused = false;
    this.cache = new Map();
    this.urls = new Map();     // звук в памяти (blob:), чтобы он играл и без интернета
  }

  async preload(paths) {
    await Promise.all(paths.map(p => Promise.all([this._cues(p), this._sound(p)])));
  }

  async _cues(base) {
    if (!this.cache.has(base)) {
      const r = await fetch(base + ".json");
      this.cache.set(base, (await r.json()).mouthCues);
    }
    return this.cache.get(base);
  }

  // Звук скачивается целиком (через кэш программы) и хранится как blob:,
  // поэтому плеер не делает собственных запросов в сеть.
  async _sound(base) {
    if (!this.urls.has(base)) {
      const r = await fetch(base + ".mp3");
      if (!r.ok) throw new Error("нет звука " + base);
      this.urls.set(base, URL.createObjectURL(await r.blob()));
    }
    return this.urls.get(base);
  }

  _src(base) { return this.urls.get(base) || base + ".mp3"; }

  // Разблокировка звука: браузер разрешает его только после касания экрана.
  async unlock(base) {
    this.audio.src = this._src(base);
    this.audio.muted = true;
    try { await this.audio.play(); } catch (e) { console.warn(e); }
    this.audio.pause();
    this.audio.muted = false;
  }

  play(base) {
    this.stop();
    this.cues = this.cache.get(base) || [];
    if (!this.cache.has(base)) this._cues(base).then(c => { this.cues = c; });
    this.audio.src = this._src(base);
    this.audio.currentTime = 0;
    this.playing = true;
    this.paused = false;
    this.audio.play().catch(err => console.warn("звук не запустился", err));
  }

  pause() { if (this.playing && !this.paused) { this.audio.pause(); this.paused = true; } }
  resume() { if (this.playing && this.paused) { this.audio.play(); this.paused = false; } }

  stop() {
    this.audio.pause();
    this.playing = false;
    this.paused = false;
    this.cues = [];
  }

  // Картина сейчас говорит (нужно, чтобы не принимать свой голос за команду).
  speaking() { return this.playing && !this.paused && !this.audio.ended; }

  finished() { return this.playing && !this.paused && this.audio.ended; }

  // Текущая форма рта A–H или X (рот в покое).
  mouth() {
    if (!this.playing || this.paused) return "X";
    const t = this.audio.currentTime;
    for (const c of this.cues) if (c.start <= t && t < c.end) return c.value;
    return "X";
  }
}
