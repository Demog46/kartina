// Настройки говорящей картины. После правки обновите страницу на планшете.
export const CONFIG = {
  presence: {
    arrive_hold_s: 0.7,     // сколько секунд лицо должно быть в кадре, чтобы картина проснулась
    lost_after_s: 3,        // сколько секунд без лица и руки считать, что посетитель отошёл
    leave_timeout_s: 30,    // через сколько секунд без посетителя прощаться
  },
  gestures: {
    min_confidence: 0.6,
    hold_s: 0.8,            // сколько держать позу (кулак, палец, «викторию», большой палец)
    repeat_s: 0.7,          // громче/тише: пока держите большой палец, громкость меняется так часто
    hold_gap_s: 0.3,        // короткий сбой распознавания (рука смазалась) не сбрасывает удержание
    swipe_arm_s: 0.3,       // перед взмахом ладонь должна замереть на столько секунд
    swipe_min_dx: 0.15,     // взмах: смещение ладони, доля ширины кадра
    swipe_exit_dx: 0.06,    // … или рука сдвинулась хотя бы на столько и пропала из кадра (смазалась на скорости)
    swipe_max_time_s: 0.6,  // и уложиться в это время
    still_max: 0.06,        // «замерла»: ладонь сдвинулась меньше этого
    cooldown_s: 1.0,        // пауза после распознанного жеста
  },


  // Галерея: фото, оживлённые на компьютере программой pc/kartina_pc.py, с музыкой к каждому фото.
  gallery: {
    // Адрес папки в бакете, куда программа на компьютере загружает фото,
    // например "https://storage.yandexcloud.net/kartina-portrait/gallery".
    // Пустая строка — демонстрационные фото из assets/demo.
    cloud_url: "https://storage.yandexcloud.net/kartinochkaaaaa123/gallery",
    demo: "assets/demo/items.json",
    cloud_poll_s: 4,          // как часто проверять облако (секунд): новые фото и ход оживления; 0 — редко (update_check_min)
    update_check_min: 2,      // если cloud_poll_s = 0: как часто проверять новые фото (минут), когда у картины никого нет
    music_volume: 0.8,        // максимальная громкость музыки
    volume_step: 0.15,        // шаг «громче/тише» (жестом 👍/👎 или голосом)
    leave_timeout_s: 30,      // через сколько секунд без посетителя музыка затихает
    auto_next_s: 15,          // посетитель стоит, музыка кончилась — через столько секунд следующее фото (0 — выкл.)
    idle_slide_s: 20,         // никого нет — фото тихо сменяются раз в столько секунд (0 — выкл.)
  },

  // --- ниже — настройки прежнего режима «говорящий портрет» (portrait.html) ---
  portrait_dir: "assets/portrait",   // временный портрет, если облако не настроено
  // Ролики, оживлённые нейросетью (Алиса AI, LivePortrait и др.), без звука.
  // Если облако не настроено, берутся отсюда; пустая строка — ролика нет, работает анимация слоями.
  clips: {
    idle: "",               // ожидание: портрет дышит и моргает (воспроизводится по кругу)
    greeting: "",           // приветствие: поворачивается к зрителю и улыбается
    farewell: "",           // прощание
  },
  // Зашифрованные фотографии и ролики портрета в Yandex Object Storage.
  // Впишите адрес папки в бакете, например "https://storage.yandexcloud.net/kartina-portrait/portrait".
  // Пустая строка — картина берёт портрет из portrait_dir и ролики из clips.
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
  // Голосовые команды: распознавание речи Vosk прямо на планшете, без интернета.
  // Модель (русская, ~45 МБ) лежит рядом с программой: assets/vosk/model-ru.tar.gz.
  voice: {
    enabled: true,
    lib: "https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js",
    model: "https://demog46.github.io/kartina/assets/vosk/model-ru.tar.gz",   // один файл для всех способов открыть картину
    wake_word: "картина",       // можно говорить «картина, дальше» или просто «дальше»
    wake_required: false,       // true — пока играет музыка, команды только после слова «картина»
    min_confidence: 0.45,
    duck_volume: 0.15,          // громкость музыки, пока человек говорит
    duck_s: 2.5,
  },
  // Работа без интернета: всё нужное хранится в памяти планшета, сеть — только для обновлений.
  offline: {
    network_timeout_s: 4,       // сколько ждать сеть, прежде чем взять файл из памяти
    update_check_min: 30,       // как часто проверять обновление портрета в облаке
  },
  // Библиотека MediaPipe и модели. При первом запуске нужен интернет,
  // дальше всё берётся из памяти планшета.
  mediapipe: {
    lib: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
    wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
    hand_model: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    face_model: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
  },
};
