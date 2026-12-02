// Конечный автомат сценария взаимодействия.
import { Gesture } from "./gestures.js";

export const State = {
  IDLE: "ожидание", GREETING: "приветствие", CHOOSING: "выбор",
  TELLING: "рассказ", PAUSED: "пауза", FAREWELL: "прощание",
};
export const Event = { ARRIVED: "посетитель подошёл", LEFT: "посетитель отошёл" };

export class Scenario {
  static HINT_REPEAT_S = 10;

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

  onEvent(ev, now) {
    const s = this.state;
    const isGesture = Object.values(Gesture).includes(ev);
    if (isGesture) { this.journal.log("жест", ev); this.lastSeen = now; }

    if (ev === Event.ARRIVED) {
      this.present = true; this.lastSeen = now;
      if (s === State.IDLE || s === State.FAREWELL) {
        this.journal.log("посетитель подошёл");
        this._say("greeting");
        this.state = State.GREETING;
      }
    } else if (ev === Event.LEFT) {
      this.present = false;
    } else if (s === State.GREETING && [Gesture.WAVE, Gesture.SWIPE_RIGHT, Gesture.SWIPE_LEFT].includes(ev)) {
      this._tell(this.index);
    } else if (s === State.CHOOSING) {
      if (ev === Gesture.WAVE || ev === Gesture.SWIPE_RIGHT) this._tell(this.index);
      else if (ev === Gesture.SWIPE_LEFT) this._tell(this.index - 1);
    } else if (s === State.TELLING) {
      if (ev === Gesture.STOP) { this.speech.pause(); this.state = State.PAUSED; }
      else if (ev === Gesture.SWIPE_RIGHT) this._tell(this.index + 1);
      else if (ev === Gesture.SWIPE_LEFT) this._tell(this.index - 1);
      else if (ev === Gesture.LIKE) {
        this.journal.log("нравится", this.stories[this.index].id);
        this._tell(this.index + 1);
      }
    } else if (s === State.PAUSED && (ev === Gesture.STOP || ev === Gesture.WAVE)) {
      this.speech.resume();
      this.state = State.TELLING;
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
      this.state = State.IDLE;
    }
  }

  hint() {
    if (this.state === State.PAUSED) return "Пауза. Покажите ладонь, чтобы продолжить";
    if (this.state !== State.CHOOSING) return null;
    const title = this.stories[this.index].title;
    return `Рассказ ${this.index + 1} из ${this.stories.length}: «${title}». Помашите — слушать, смахните — листать`;
  }
}
