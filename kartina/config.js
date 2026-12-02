// Настройки говорящей картины. После правки обновите страницу на планшете.
export const CONFIG = {
  presence: {
    arrive_hold_s: 0.7,     // сколько секунд лицо должно быть в кадре, чтобы картина проснулась
    lost_after_s: 3,        // сколько секунд без лица и руки считать, что посетитель отошёл
    leave_timeout_s: 30,    // через сколько секунд без посетителя прощаться
  },
  gestures: {
    min_confidence: 0.6,
    swipe_min_dx: 0.25,     // смахивание: смещение руки, доля ширины кадра
    swipe_max_time_s: 0.6,  // смахивание должно уложиться в это время
    wave_min_changes: 3,    // взмах: сколько раз рука меняет направление
    wave_min_amp: 0.03,     // взмах: минимальный размах, доля кадра
    hold_time_s: 0.4,       // «стоп» и «нравится»: сколько держать позу
    cooldown_s: 1.0,        // пауза после распознанного жеста
  },
  portrait_dir: "assets/portrait",   // временный портрет, если облако не настроено
  // Зашифрованные фотографии портрета в Yandex Object Storage.
  // Впишите адрес папки в бакете, например "https://storage.yandexcloud.net/kartina-portrait/portrait".
  // Пустая строка — картина берёт портрет из portrait_dir.
  cloud_url: "",
  phrases: {
    greeting: "assets/audio/greeting",
    hint: "assets/audio/hint",
    farewell: "assets/audio/farewell",
  },
  stories: [
    { id: "biography", title: "Детство и юность", audio: "assets/audio/biography" },
    { id: "work", title: "Главный труд", audio: "assets/audio/work" },
    { id: "legacy", title: "Память в Курском крае", audio: "assets/audio/legacy" },
  ],
  // Библиотека MediaPipe и модели. При первом запуске нужен интернет,
  // дальше всё берётся из памяти планшета.
  mediapipe: {
    lib: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
    wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
    hand_model: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    face_model: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
  },
};
