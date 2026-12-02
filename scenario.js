// Конечный автомат сценария взаимодействия с посетителем.
// Команды приходят одинаковыми событиями и от жестов, и от голоса (см. voice.js).
import { Gesture } from "./gestures.js";

export const State = {
  IDLE: "ожидание", GREETING: "приветствие", CHOOSING: "выбор",
  TELLING: "рассказ", PAUSED: "пауза", FAREWELL: "прощание",
};
export const Event = { ARRIVED: "посетитель подошёл", LEFT: "посетитель отошёл" };

export class Scenario {
  static HINT_REPEAT_S = 10;
  static ZOOMS = [1, 1.25, 1.5, 2];

  constructor(cfg, speech, journal) {
    this.speech = speech;
    this.journal = journal;
    this.stories = cfg.stories;
    this.phrases = cfg.phrases;
    this.leaveTimeout = cfg.presence.leave_timeout_s;
    this.state = State.IDLE;
    this.index = 0;
    this.present = false;
    this.lastSeen = 0;
    this.choosingSince = 0;
    this.zoom = 1;
  }

  _say(key) { this.speech.play(this.phrases[key]); }

  _tell(i) {
    const n = this.stories.length;
    this.index = ((i % n) + n) % n;
    const story = this.stories[this.index];
    this.speech.play(story.audio);
    this.journal.log("рассказ начат", story.id);
    this.state = State.TELLING;
  }

  _choose(now) {
    this.speech.stop();
    this.state = State.CHOOSING;
    this.choosingSince = now;
  }

  // Масштаб портрета меняется шагами.
  _zoom(step) {
    const z = Scenario.ZOOMS;
    this.zoom = z[Math.max(0, Math.min(z.length - 1, z.indexOf(this.zoom) + step))];
  }

  // source — «жест» или «голос».
  onEvent(ev, now, source = "жест") {
    const s = this.state;
    if (Object.values(Gesture).includes(ev)) { this.journal.log(source, ev); this.lastSeen = now; }

    if (ev === Event.ARRIVED) {
      this.present = true;
      this.lastSeen = now;
      if (s === State.IDLE || s === State.FAREWELL) {
        this.journal.log("посетитель подошёл");
        this.zoom = 1;
        this._say("greeting");
        this.state = State.GREETING;
      }
      return;
    }
    if (ev === Event.LEFT) { this.present = false; return; }
    if (s === State.IDLE || s === State.FAREWELL) return;

    // Приближение работает в любом состоянии, пока посетитель у картины.
    if (ev === Gesture.ZOOM_IN) return this._zoom(+1);
    if (ev === Gesture.ZOOM_OUT) return this._zoom(-1);

    if (s === State.GREETING) {
      if (ev === Gesture.UP || ev === Gesture.RIGHT) this._tell(this.index);
      else if (ev === Gesture.LEFT) this._tell(this.index - 1);
    } else if (s === State.CHOOSING) {
      const n = this.stories.length;
      if (ev === Gesture.RIGHT) { this.index = (this.index + 1) % n; this.choosingSince = now; }
      else if (ev === Gesture.LEFT) { this.index = (this.index - 1 + n) % n; this.choosingSince = now; }
      else if (ev === Gesture.UP) this._tell(this.index);
      else if (ev === Gesture.ROTATE) this.zoom = 1;
    } else if (s === State.TELLING) {
      if (ev === Gesture.DOWN) { this.speech.pause(); this.state = State.PAUSED; }
      else if (ev === Gesture.RIGHT) this._tell(this.index + 1);
      else if (ev === Gesture.LEFT) this._tell(this.index - 1);
      else if (ev === Gesture.ROTATE) { this.zoom = 1; this._tell(this.index); }
    } else if (s === State.PAUSED) {
      if (ev === Gesture.UP) { this.speech.resume(); this.state = State.TELLING; }
      else if (ev === Gesture.DOWN) { this.journal.log("рассказ остановлен", this.stories[this.index].id); this._choose(now); }
      else if (ev === Gesture.RIGHT) this._tell(this.index + 1);
      else if (ev === Gesture.LEFT) this._tell(this.index - 1);
      else if (ev === Gesture.ROTATE) { this.zoom = 1; this._tell(this.index); }
    }
  }

  update(now) {
    const s = this.state;
    if (this.present) this.lastSeen = now;
    const away = now - this.lastSeen > this.leaveTimeout;
    if ([State.CHOOSING, State.TELLING, State.PAUSED].includes(s) && away) {
      this.journal.log("посетитель ушёл");
      this._say("farewell");
      this.state = State.FAREWELL;
    } else if (s === State.GREETING && this.speech.finished()) {
      this._choose(now);
    } else if (s === State.TELLING && this.speech.finished()) {
      this.journal.log("рассказ дослушан", this.stories[this.index].id);
      this.index = (this.index + 1) % this.stories.length;
      this._choose(now);
    } else if (s === State.CHOOSING && now - this.choosingSince > Scenario.HINT_REPEAT_S) {
      this._say("hint");
      this.choosingSince = now;
    } else if (s === State.FAREWELL && this.speech.finished()) {
      this.speech.stop();
      this.zoom = 1;
      this.state = State.IDLE;
    }
  }

  // Какой ролик нейросети показывать в текущем состоянии (null — анимация слоями по речи).
  clip() {
    switch (this.state) {
      case State.GREETING: return "greeting";
      case State.FAREWELL: return "farewell";
      case State.TELLING: return null;
      default: return "idle";
    }
  }

  hint() {
    if (this.state === State.PAUSED) return "Пауза. Ладонь вверх или «продолжай» — дальше, ладонь вниз или «стоп» — к списку рассказов";
    if (this.state !== State.CHOOSING) return null;
    const title = this.stories[this.index].title;
    return `Рассказ ${this.index + 1} из ${this.stories.length}: «${title}». Ладонь вверх или «расскажи» — слушать, влево/вправо или «дальше»/«назад» — листать`;
  }
}
