// Голосовые команды через Vosk (распознавание речи в браузере, без интернета).
// Распознаётся не произвольная речь, а короткий список команд (грамматика), —
// это надёжнее в шумном зале и работает на маленькой русской модели.
import { Gesture } from "./gestures.js";

// Команда → то же событие, что и у жеста, поэтому сценарий не различает способ управления.
export const COMMANDS = {
  [Gesture.UP]: ["играй", "музыка", "включи", "продолжай", "давай", "расскажи"],
  [Gesture.DOWN]: ["стоп", "пауза", "хватит", "подожди"],
  [Gesture.RIGHT]: ["дальше", "следующая", "следующий", "вперёд", "листай"],
  [Gesture.LEFT]: ["назад", "предыдущая", "предыдущий"],
  [Gesture.ZOOM_IN]: ["ближе", "увеличь"],
  [Gesture.ZOOM_OUT]: ["отдали", "уменьши"],
  [Gesture.ROTATE]: ["поверни", "переверни", "вращай"],
  [Gesture.VOL_UP]: ["громче", "погромче"],
  [Gesture.VOL_DOWN]: ["тише", "потише"],
};
export const HELLO = "привет";
const HELLO_WORDS = ["привет", "здравствуй", "здравствуйте"];

const norm = s => s.toLowerCase().replace(/ё/g, "е").trim();

// Разбор распознанной фразы. speaking — картина сейчас говорит:
// тогда нужна фраза «картина …», чтобы картина не реагировала на собственный голос.
export function parseCommand(text, { wake = "картина", speaking = false } = {}) {
  let words = norm(text).split(/\s+/).filter(w => w && w !== "[unk]");
  if (!words.length) return null;
  const hasWake = words[0] === norm(wake);
  if (hasWake) words = words.slice(1);
  if (speaking && !hasWake) return null;
  const phrase = words.join(" ");
  if (HELLO_WORDS.map(norm).includes(phrase)) return HELLO;
  for (const [event, list] of Object.entries(COMMANDS)) {
    if (list.map(norm).includes(phrase)) return event;
  }
  return null;
}

export function grammar(wake) {
  const all = [...HELLO_WORDS, ...Object.values(COMMANDS).flat()];
  return JSON.stringify([...all, ...all.map(w => `${wake} ${w}`), "[unk]"]);
}

export class Voice {
  constructor(cfg, onCommand) {
    this.cfg = cfg;
    this.onCommand = onCommand;
    this.speaking = () => false;
    this.ready = false;
  }

  // Модель загружается через кэш программы (Service Worker): после первого запуска — из памяти планшета.
  async init() {
    if (!window.Vosk) await new Promise((ok, fail) => {   // сборка vosk.js создаёт глобальный объект Vosk
      const sc = document.createElement("script");
      sc.src = this.cfg.lib;
      sc.onload = ok;
      sc.onerror = () => fail(new Error("не загрузилась библиотека Vosk"));
      document.head.append(sc);
    });
    const resp = await fetch(this.cfg.model);
    if (!resp.ok) throw new Error("нет файла модели речи " + this.cfg.model);
    const url = URL.createObjectURL(await resp.blob());
    this.model = await window.Vosk.createModel(url);
  }

  // Вызывать после касания экрана (нужно разрешение на микрофон).
  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const ctx = new AudioContext();
    const rec = new this.model.KaldiRecognizer(ctx.sampleRate, grammar(this.cfg.wake_word));
    rec.on("result", msg => this._result(msg.result));
    // Человек начал говорить — сразу приглушаем музыку, чтобы она не мешала расслышать команду.
    rec.on("partialresult", msg => {
      const p = (msg.result?.partial || "").replace(/\[unk\]/g, "").trim();
      if (!p) return;
      this.onHearing?.(p);
      // Быстрый отклик: команда выполняется, как только слово распознано целиком,
      // не дожидаясь паузы после фразы (Vosk ждёт тишину ~0,5–1 с). Итоговый результат той же фразы пропускаем.
      const cmd = parseCommand(p, { wake: this.cfg.wake_word, speaking: this.cfg.wake_required && this.speaking() });
      if (cmd && p !== this.firedPartial) {
        this.firedPartial = p;
        this.onHeard?.(p + " (сразу)", 1, cmd);
        this.onCommand(cmd, p);
      }
    });
    const src = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(2048, 1, 1);
    node.onaudioprocess = e => { try { rec.acceptWaveform(e.inputBuffer); } catch (err) { console.warn(err); } };
    src.connect(node);
    node.connect(ctx.destination);
    this.ctx = ctx;
    this.ready = true;
  }

  _result(r) {
    if (!r || !r.text) return;
    // Отбрасываем неуверенно распознанные слова.
    const conf = r.result && r.result.length ? Math.min(...r.result.map(w => w.conf ?? 1)) : 1;
    const text = r.text.replace(/\[unk\]/g, "").trim();
    const already = this.firedPartial;
    this.firedPartial = null;
    if (!text || text === already) return;     // эту команду уже выполнили по промежуточному результату
    // Музыка у картины без слов, поэтому слово «картина» не обязательно (настройка wake_required).
    const cmd = conf < this.cfg.min_confidence ? null
      : parseCommand(text, { wake: this.cfg.wake_word, speaking: this.cfg.wake_required && this.speaking() });
    this.onHeard?.(text, conf, cmd);
    if (cmd) this.onCommand(cmd, text);
  }
}
