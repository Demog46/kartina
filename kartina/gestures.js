// Распознавание жестов по 21 ключевой точке руки MediaPipe Hand Landmarker.
// Координаты x уже отражены (1 - x), чтобы «вправо» было вправо для посетителя.

export const Pose = { PALM: "PALM", THUMB_UP: "THUMB_UP", FIST: "FIST", OTHER: "OTHER" };
export const Gesture = {
  WAVE: "взмах",
  SWIPE_RIGHT: "смахивание вправо",
  SWIPE_LEFT: "смахивание влево",
  STOP: "стоп",
  LIKE: "нравится",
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
  if (n === 5) return [Pose.PALM, 5];
  if (f[0] && n === 1 && lm[4].y < lm[3].y && lm[3].y < lm[2].y) return [Pose.THUMB_UP, 1];
  if (n === 0) return [Pose.FIST, 0];
  return [Pose.OTHER, n];
}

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
    this.track.push({ t: now, x: lm[0].x, y: lm[0].y, pose, nExt });
    while (now - this.track[0].t > GestureRecognizer.WINDOW_S) this.track.shift();
    if (now < this.blockedUntil) return null;
    const g = this._swipe(now) || this._wave()
      || this._hold(now, Pose.PALM, Gesture.STOP, true)
      || this._hold(now, Pose.THUMB_UP, Gesture.LIKE, false);
    if (g) {
      this.blockedUntil = now + this.cfg.cooldown_s;
      this.track = [];
    }
    return g;
  }

  _swipe(now) {
    const last = this.track[this.track.length - 1];
    if (last.nExt < 4) return null;
    for (const p of this.track) {
      if (now - p.t > this.cfg.swipe_max_time_s) continue;
      const dx = last.x - p.x, dy = last.y - p.y;
      if (Math.abs(dx) > this.cfg.swipe_min_dx && Math.abs(dy) < Math.abs(dx) / 2) {
        return dx > 0 ? Gesture.SWIPE_RIGHT : Gesture.SWIPE_LEFT;
      }
    }
    return null;
  }

  _wave() {
    const pts = this.track.filter(p => p.pose === Pose.PALM);
    if (pts.length < 6 || Math.abs(pts[pts.length - 1].x - pts[0].x) >= this.cfg.swipe_min_dx) return null;
    const amp = this.cfg.wave_min_amp;
    let changes = 0, dir = 0, extreme = pts[0].x;
    for (const p of pts.slice(1)) {
      if (dir === 0) {
        if (Math.abs(p.x - extreme) > amp) { dir = p.x > extreme ? 1 : -1; extreme = p.x; }
      } else if (dir === 1) {
        if (p.x > extreme) extreme = p.x;
        else if (extreme - p.x > amp) { dir = -1; extreme = p.x; changes++; }
      } else {
        if (p.x < extreme) extreme = p.x;
        else if (p.x - extreme > amp) { dir = 1; extreme = p.x; changes++; }
      }
    }
    return changes >= this.cfg.wave_min_changes ? Gesture.WAVE : null;
  }

  _hold(now, pose, gesture, still) {
    const hold = this.cfg.hold_time_s;
    if (now - this.track[0].t < hold) return null;
    const pts = this.track.filter(p => now - p.t <= hold);
    if (pts.length < 4) return null;
    if (pts.filter(p => p.pose === pose).length / pts.length < 0.8) return null;
    if (still) {
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      if (Math.max(...xs) - Math.min(...xs) > 0.03 || Math.max(...ys) - Math.min(...ys) > 0.03) return null;
    }
    return gesture;
  }
}
