// Распознавание жестов по 21 ключевой точке руки MediaPipe Hand Landmarker.
// Координаты x уже отражены (1 - x), чтобы «вправо» было вправо для посетителя.
//
// Семь жестов:
//   вверх / вниз / влево / вправо — быстрое движение открытой ладонью в эту сторону;
//   увеличить — развести большой и указательный пальцы (остальные согнуты);
//   уменьшить — свести большой и указательный пальцы;
//   повернуть — повернуть открытую ладонь на месте, как ручку громкости.

export const Pose = { PALM: "PALM", PINCH: "PINCH", FIST: "FIST", OTHER: "OTHER" };
export const Gesture = {
  UP: "вверх",
  DOWN: "вниз",
  LEFT: "влево",
  RIGHT: "вправо",
  ZOOM_IN: "увеличить",
  ZOOM_OUT: "уменьшить",
  ROTATE: "повернуть",
};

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

export class GestureRecognizer {
  static WINDOW_S = 1.5;   // длина буфера траектории

  constructor(cfg) {
    this.cfg = cfg;
    this.track = [];
    this.blockedUntil = 0;
  }

  reset() { this.track = []; }

  // lm — массив из 21 точки {x, y} или null, если руки нет. now — секунды.
  process(lm, now) {
    if (!lm) { this.track = []; return null; }
    const [pose, nExt] = classifyPose(lm);
    const prev = this.track[this.track.length - 1];
    let angle = handAngle(lm);
    if (prev) angle = prev.angle + ((angle - prev.angle + 540) % 360) - 180;   // без скачка через ±180°
    this.track.push({ t: now, x: lm[0].x, y: lm[0].y, pose, nExt, pinch: pinchRatio(lm), angle });
    while (now - this.track[0].t > GestureRecognizer.WINDOW_S) this.track.shift();
    if (now < this.blockedUntil) return null;
    const g = this._swipe(now) || this._rotate(now) || this._pinch(now);
    if (g) {
      this.blockedUntil = now + this.cfg.cooldown_s;
      this.track = [];
    }
    return g;
  }

  _recent(maxAge, now) { return this.track.filter(p => now - p.t <= maxAge); }

  // Вверх, вниз, влево, вправо: запястье открытой ладони быстро смещается в одну сторону.
  _swipe(now) {
    const last = this.track[this.track.length - 1];
    const recent = this._recent(this.cfg.swipe_max_time_s, now);
    // На ходу ладонь смазывается и не всегда распознаётся как открытая — хватит половины кадров.
    if (recent.filter(p => p.pose === Pose.PALM).length * 2 < recent.length) return null;
    const opposite = { [Gesture.LEFT]: Gesture.RIGHT, [Gesture.RIGHT]: Gesture.LEFT, [Gesture.UP]: Gesture.DOWN, [Gesture.DOWN]: Gesture.UP };
    for (const p of recent) {
      const dx = last.x - p.x, dy = last.y - p.y;
      let g = null;
      if (Math.abs(dx) > this.cfg.swipe_min_dx && Math.abs(dy) < Math.abs(dx) * 0.7) g = dx > 0 ? Gesture.RIGHT : Gesture.LEFT;
      else if (Math.abs(dy) > this.cfg.swipe_min_dy && Math.abs(dx) < Math.abs(dy) * 0.7) g = dy < 0 ? Gesture.UP : Gesture.DOWN;   // в кадре y растёт вниз
      if (!g) continue;
      // Рука возвращается после взмаха — это не новый жест.
      if (this.lastSwipe && this.lastSwipe.g === opposite[g] && now - this.lastSwipe.t < (this.cfg.swipe_back_s ?? 1.5)) return null;
      this.lastSwipe = { g, t: now };
      return g;
    }
    return null;
  }

  // Повернуть: ладонь поворачивается на угол больше порога, а запястье почти не двигается.
  _rotate(now) {
    const pts = this._recent(this.cfg.rotate_max_time_s, now).filter(p => p.nExt >= 3);
    if (pts.length < 5) return null;
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    if (Math.max(...xs) - Math.min(...xs) > this.cfg.still_max || Math.max(...ys) - Math.min(...ys) > this.cfg.still_max) return null;
    const turn = pts[pts.length - 1].angle - pts[0].angle;
    return Math.abs(turn) >= this.cfg.rotate_min_deg ? Gesture.ROTATE : null;
  }

  // Увеличить / уменьшить: раствор «щипка» меняется от сведённого к разведённому или обратно.
  _pinch(now) {
    const pts = this._recent(this.cfg.pinch_max_time_s, now).filter(p => p.pose === Pose.PINCH);
    if (pts.length < 4) return null;
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    if (Math.max(...xs) - Math.min(...xs) > this.cfg.still_max || Math.max(...ys) - Math.min(...ys) > this.cfg.still_max) return null;
    const first = pts[0].pinch, last = pts[pts.length - 1].pinch;
    const { pinch_closed: closed, pinch_open: open } = this.cfg;
    if (first < closed && last > open) return Gesture.ZOOM_IN;
    if (first > open && last < closed) return Gesture.ZOOM_OUT;
    return null;
  }
}
