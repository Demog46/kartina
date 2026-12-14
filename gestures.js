// Распознавание жестов по 21 ключевой точке руки MediaPipe Hand Landmarker.
// Координаты x уже отражены (1 - x), чтобы «вправо» было вправо для посетителя.
//
// Жесты подобраны так, чтобы их нельзя было сделать случайно:
//   листать        — показать открытую ладонь, задержать на миг и резко махнуть вправо/влево;
//   громче / тише  — большой палец вверх / вниз (держать: громкость меняется ступенями);
//   пауза/музыка   — кулак, подержать 1 секунду;
//   приблизить     — один указательный палец, подержать (по кругу: ×1 → ×1,5 → ×2 → ×1);
//   повернуть      — «викторию» (два пальца), подержать.
// Пока жест держится, на экране заполняется кружок — видно, что картина его поняла.

export const Pose = { PALM: "PALM", PINCH: "PINCH", FIST: "FIST", OTHER: "OTHER" };
export const Gesture = {
  UP: "вверх",
  DOWN: "вниз",
  LEFT: "влево",
  RIGHT: "вправо",
  ZOOM_IN: "увеличить",
  ZOOM_OUT: "уменьшить",
  ROTATE: "повернуть",
  VOL_UP: "громче",
  VOL_DOWN: "тише",
  PLAY_PAUSE: "музыка/пауза",
};

// Статичные позы руки, которые нужно подержать.
export const Hold = { THUMB_UP: "👍", THUMB_DOWN: "👎", FIST: "✊", POINT: "☝️", VICTORY: "✌️", PALM: "✋" };
const HOLD_ACTION = {
  [Hold.THUMB_UP]: Gesture.VOL_UP, [Hold.THUMB_DOWN]: Gesture.VOL_DOWN, [Hold.FIST]: Gesture.PLAY_PAUSE,
  [Hold.POINT]: Gesture.ZOOM_IN, [Hold.VICTORY]: Gesture.ROTATE,
};
const REPEATING = new Set([Hold.THUMB_UP, Hold.THUMB_DOWN]);

const TIPS = [8, 12, 16, 20];   // кончики указательного, среднего, безымянного, мизинца
const PIPS = [6, 10, 14, 18];   // их межфаланговые суставы

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function fingersExtended(lm) {
  const wrist = lm[0];
  const thumb = dist(lm[4], lm[17]) > dist(lm[2], lm[17]);
  const others = TIPS.map((t, i) => dist(lm[t], wrist) > 1.1 * dist(lm[PIPS[i]], wrist));
  return [thumb, ...others];
}

export function classifyPose(lm) {
  const f = fingersExtended(lm);
  const n = f.filter(Boolean).length;
  if (n >= 4) return [Pose.PALM, n];
  if (!f[2] && !f[3] && !f[4]) return n === 0 ? [Pose.FIST, 0] : [Pose.PINCH, n];
  return [Pose.OTHER, n];
}

// Раствор «щипка»: расстояние между кончиками большого и указательного пальцев,
// делённое на длину ладони (запястье — основание среднего пальца). Не зависит от расстояния до камеры.
export const pinchRatio = lm => dist(lm[4], lm[8]) / Math.max(dist(lm[0], lm[9]), 1e-6);
// Наклон ладони: угол направления «запястье → основание среднего пальца», в градусах.
export const handAngle = lm => Math.atan2(lm[9].x - lm[0].x, -(lm[9].y - lm[0].y)) * 180 / Math.PI;

// Какая статичная поза у руки (или null). Размеры — в длинах ладони, поэтому не зависят от расстояния до камеры.
export function holdPose(lm) {
  const palm = Math.max(dist(lm[0], lm[9]), 1e-6);
  const wrist = lm[0];
  const ext = TIPS.map((t, i) => dist(lm[t], wrist) > 1.15 * dist(lm[PIPS[i]], wrist));       // палец выпрямлен
  const curled = TIPS.map((t, i) => dist(lm[t], wrist) < 1.05 * dist(lm[PIPS[i]], wrist));  // палец согнут
  const nExt = ext.filter(Boolean).length, nCurled = curled.filter(Boolean).length;
  // 👍/👎: кончик большого пальца — самая верхняя (нижняя) точка руки с заметным запасом,
  // а остальные четыре пальца не выпрямлены. В кулаке большой палец лежит на пальцах и никогда не торчит.
  const others = lm.filter((_, i) => i !== 4 && i !== 3);
  const top = Math.min(...others.map(q => q.y)), bottom = Math.max(...others.map(q => q.y));
  const up = (top - lm[4].y) / palm, down = (lm[4].y - bottom) / palm;
  holdPose.last = { up: +up.toFixed(2), down: +down.toFixed(2), ext: nExt, curled: nCurled };
  // Пороги подобраны по журналу планшета: у 👍 кончик выше остальной руки на 0,07–0,2 ладони, у 👎 ниже на 0,2–0,45.
  if (nExt === 0 && up > 0.04) return Hold.THUMB_UP;
  if (nExt === 0 && down > 0.1) return Hold.THUMB_DOWN;
  const thumbOut = up > -0.1 || down > -0.1 || dist(lm[4], lm[5]) > 0.8 * palm;
  if (nCurled === 4 && !thumbOut) return Hold.FIST;
  if (ext[0] && curled[1] && curled[2] && curled[3]) return Hold.POINT;
  if (ext[0] && ext[1] && curled[2] && curled[3]) return Hold.VICTORY;
  if (nExt === 4) return Hold.PALM;
  return null;
}

export class GestureRecognizer {
  constructor(cfg) {
    this.cfg = cfg;
    this.track = [];          // последние положения открытой ладони — для взмаха
    this.pose = null;         // поза, которую сейчас держат
    this.poseStart = 0;
    this.poseSeen = 0;        // когда поза последний раз была видна (короткие сбои распознавания прощаем)
    this.fired = 0;           // когда сработала (для повторов громкости)
    this.armedAt = 0;         // ладонь замерла — можно махать
    this.blockedUntil = 0;
    this.hint = null;         // { pose, progress } — для подсказки на экране
  }

  reset() { this.track = []; this.pose = null; this.hint = null; this.armedAt = 0; }

  // lm — массив из 21 точки {x, y} или null, если руки нет. now — секунды.
  process(lm, now) {
    const c = this.cfg;
    if (!lm) {
      if (now - this.poseSeen > c.hold_gap_s) { this.pose = null; this.hint = null; }
      // Быстрый взмах смазывает руку, и камера её теряет. Если рука после взвода успела
      // заметно сдвинуться в сторону и пропала — это взмах в ту сторону.
      if (this.armedAt && this.track.length && now >= this.blockedUntil) {
        const last = this.track[this.track.length - 1];
        const dx = last.x - this.armX, dy = last.y - this.armY;
        if (Math.abs(dx) > c.swipe_exit_dx && Math.abs(dy) < Math.abs(dx) * 0.8) return this._fireSwipe(dx > 0 ? Gesture.RIGHT : Gesture.LEFT, now);
      }
      const lastT = this.track.length ? this.track[this.track.length - 1].t : 0;
      if (lastT && now - lastT > c.swipe_max_time_s) { this.track = []; this.armedAt = 0; }
      return null;
    }
    const p = holdPose(lm);

    // 1) Взмах открытой ладонью: сначала ладонь замирает (≥ swipe_arm_s), потом резкое движение в сторону.
    const g = this._swipe(lm, p, now);
    if (g) return g;

    // 2) Статичные позы: надо подержать hold_s, затем срабатывает (громкость — повторяется).
    if (p === this.pose || (p === null && now - this.poseSeen < c.hold_gap_s)) {
      if (p) this.poseSeen = now;
    } else {
      this.pose = p; this.poseStart = now; this.poseSeen = now; this.fired = 0;
    }
    if (this.pose === Hold.THUMB_UP || this.pose === Hold.THUMB_DOWN) this.thumbSeen = now;
    let act = HOLD_ACTION[this.pose];
    // Пока поднимают/опускают большой палец, рука проходит через «кулак» — рядом с 👍/👎 кулак не считаем.
    if (this.pose === Hold.FIST && now - (this.thumbSeen || 0) < 1.5) { act = null; this.poseStart = now; }
    if (!act || now < this.blockedUntil) {
      // Ладонь: кружок заполняется, пока она замирает; полный — можно махать.
      this.hint = this.pose === Hold.PALM || this.armedAt
        ? { pose: Hold.PALM, progress: this.armedAt ? 1 : Math.min(0.9, (now - this.poseStart) / c.swipe_arm_s) } : null;
      return null;
    }
    const held = now - this.poseStart;
    // Кулак легко сделать нечаянно — его держать дольше; громкость — быстрее.
    const need = c.hold_s * (this.pose === Hold.FIST ? 1.5 : REPEATING.has(this.pose) ? 0.6 : 1);
    this.hint = { pose: this.pose, progress: Math.min(1, held / need) };
    if (held < need) return null;
    if (!this.fired || (REPEATING.has(this.pose) && now - this.fired >= c.repeat_s)) {
      if (!this.fired && !REPEATING.has(this.pose)) this.blockedUntil = now + c.cooldown_s;
      this.fired = now;
      return act;
    }
    return null;
  }

  _fireSwipe(g, now) {
    this.armedAt = 0; this.track = []; this.blockedUntil = now + this.cfg.cooldown_s;
    this.pose = null; this.hint = null;
    return g;
  }

  _swipe(lm, p, now) {
    const c = this.cfg;
    const x = lm[0].x, y = lm[0].y, palm = dist(lm[0], lm[9]);
    // Во время взмаха ладонь смазывается — точки берём, даже если поза не распознана как ладонь.
    if (p !== Hold.PALM && p !== null && !this.armedAt) { this.track = []; return null; }
    this.track.push({ t: now, x, y, palm: p === Hold.PALM });
    while (this.track.length && now - this.track[0].t > 1.2) this.track.shift();
    if (now < this.blockedUntil) return null;

    if (!this.armedAt) {
      // Взвод: ладонь видна и почти неподвижна swipe_arm_s секунд.
      const still = this.track.filter(q => now - q.t <= c.swipe_arm_s);
      if (still.length >= 3 && still.every(q => q.palm) && now - still[0].t >= c.swipe_arm_s * 0.8) {
        const xs = still.map(q => q.x), ys = still.map(q => q.y);
        if (Math.max(...xs) - Math.min(...xs) < c.still_max && Math.max(...ys) - Math.min(...ys) < c.still_max) {
          this.armedAt = now; this.armX = x; this.armY = y; this.armPalm = palm;
        }
      }
      return null;
    }
    // Взведено: ждём движения в сторону не дольше swipe_max_time_s после того, как рука сдвинулась.
    const dx = x - this.armX, dy = y - this.armY;
    if (Math.abs(dx) > c.swipe_min_dx && Math.abs(dy) < Math.abs(dx) * 0.8) return this._fireSwipe(dx > 0 ? Gesture.RIGHT : Gesture.LEFT, now);
    const moved = Math.hypot(dx, dy) > c.still_max;
    if (!moved) { this.armedAt = now; this.armX = x; this.armY = y; }          // всё ещё держит — взвод продлевается
    else if (now - this.armedAt > c.swipe_max_time_s) this.armedAt = 0;        // медленно повёл руку — это не взмах
    return null;
  }
}
