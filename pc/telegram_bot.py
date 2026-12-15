"""Телеграм-бот картины: отправляете фото с телефона — компьютер оживляет его и показывает на картине.

• Фото (или изображение файлом) с подписью: подпись — какое действие должно быть на фото
  («жених кружит невесту, она смеётся»). Если в подписи несколько строк — первая станет названием.
• /list — что сейчас на картине; /remove N — убрать фото номер N (оно переносится в папку archive).
• Когда фото оживёт, бот пришлёт готовый ролик.

Бот отвечает только владельцам из config.toml ([telegram] allowed = [ваш id]). Если написать боту,
пока список пуст, он сообщит ваш id и ничего больше делать не будет.
"""
import re
import shutil
import threading
import time
from pathlib import Path

import requests

import kartina_pc as K

log = K.log
API = "https://api.telegram.org"


class TelegramBot:
    def __init__(self, cfg, live):
        tc = cfg.get("telegram", {})
        self.token = tc["token"].strip()
        self.allowed = {int(x) for x in tc.get("allowed", [])}
        self.live = live
        self.archive = live.inbox.parent / "archive"
        self.watch = {}              # имя файла в папке live → id чата, кому сообщить о готовности
        self.s = requests.Session()
        proxy = tc.get("proxy")
        if proxy:
            self.s.proxies = {"https": proxy, "http": proxy}
        threading.Thread(target=self._poll, daemon=True).start()
        threading.Thread(target=self._notify, daemon=True).start()

    # ---------------------------------------------------------------- Bot API
    def call(self, method, http_timeout=40, files=None, **params):
        r = self.s.post(f"{API}/bot{self.token}/{method}", data=params if files else None,
                        json=None if files else params, files=files, timeout=http_timeout)
        j = r.json()
        if not j.get("ok"):
            raise RuntimeError(j.get("description", r.text[:200]))
        return j["result"]

    def say(self, chat, text):
        try:
            self.call("sendMessage", chat_id=chat, text=text)
        except Exception as e:
            log(f"Телеграм: не удалось ответить ({e})")

    # ---------------------------------------------------------------- приём сообщений
    def _poll(self):
        offset, warned = 0, False
        try:
            me = self.call("getMe", http_timeout=15)
            log(f"Телеграм-бот @{me['username']} запущен: отправляйте ему фото")
        except Exception as e:
            log(f"Телеграм-бот не запустился: {e}")
        while True:
            try:
                ups = self.call("getUpdates", http_timeout=45, offset=offset, timeout=30)   # долгий опрос
                warned = False
                for u in ups:
                    offset = u["update_id"] + 1
                    m = u.get("message") or u.get("edited_message")
                    if m:
                        try:
                            self._handle(m)
                        except Exception as e:
                            log(f"Телеграм: ошибка обработки сообщения: {e}")
                            self.say(m["chat"]["id"], f"Не получилось: {e}")
            except Exception as e:
                if not warned:
                    log(f"Телеграм недоступен ({e}) — повторяю")
                    warned = True
                time.sleep(10)

    def _handle(self, m):
        chat, user = m["chat"]["id"], m.get("from", {}).get("id")
        if user not in self.allowed:
            self.say(chat, f"Это бот говорящей картины. Ваш id: {user}\n"
                           f"Чтобы управлять картиной, впишите его в config.toml:\n[telegram]\nallowed = [{user}]\n"
                           f"и перезапустите live.bat.")
            log(f"Телеграм: сообщение от постороннего id {user} — проигнорировано")
            return
        text = (m.get("text") or "").strip()
        if text.startswith("/start") or text.startswith("/help"):
            self.say(chat, "Пришлите фото с подписью — что должно происходить (например: «жених кружит невесту, "
                           "она смеётся»). Первая строка подписи, если строк несколько, — название.\n"
                           "/list — что на картине\n/remove N — убрать фото номер N")
            return
        if text.startswith("/list"):
            items = self.live.items
            if not items:
                self.say(chat, "На картине пока нет фото.")
                return
            icon = {"ready": "✅", "processing": "⏳", "queued": "🕓", "error": "⚠️"}
            lines = [f"{i}. {icon.get(it.get('status'), '•')} {it['title']}"
                     + (f" — {round(it.get('progress') or 0)} %" if it.get("status") == "processing" else "")
                     for i, it in enumerate(items, 1)]
            self.say(chat, "\n".join(lines))
            return
        if text.startswith("/remove"):
            mm = re.search(r"\d+", text)
            items = self.live.items
            if not mm or not (1 <= int(mm.group()) <= len(items)):
                self.say(chat, "Укажите номер из /list, например: /remove 2")
                return
            it = items[int(mm.group()) - 1]
            self.archive.mkdir(exist_ok=True)
            src = self.live.inbox / it["src"]
            for p in [src, src.with_suffix(".txt")]:
                if p.exists():
                    shutil.move(str(p), self.archive / p.name)
            self.say(chat, f"Убрал «{it['title']}» с картины (файл перенесён в {self.archive}).")
            return
        file_id = None
        if m.get("photo"):
            file_id = m["photo"][-1]["file_id"]               # самый большой размер
        elif m.get("document", {}).get("mime_type", "").startswith("image/"):
            file_id = m["document"]["file_id"]
        if not file_id:
            self.say(chat, "Пришлите фото (можно с подписью — какое действие нужно). /help — подсказка.")
            return
        caption = (m.get("caption") or "").strip()
        lines = [l.strip() for l in caption.splitlines() if l.strip()]
        title = lines[0] if len(lines) > 1 else time.strftime("Фото %d.%m %H-%M")
        action = " ".join(lines[1:]) if len(lines) > 1 else caption
        name = re.sub(r'[\\/:*?"<>|]+', "", title).strip().replace(" ", "_")[:60] or "Фото"
        dest = self.live.inbox / f"{name}.jpg"
        n = 2
        while dest.exists():
            dest = self.live.inbox / f"{name}_{n}.jpg"
            n += 1
        info = self.call("getFile", http_timeout=20, file_id=file_id)
        data = self.s.get(f"{API}/file/bot{self.token}/{info['file_path']}", timeout=120).content
        if action:
            dest.with_suffix(".txt").write_text(action, "utf-8")
        tmp = dest.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(dest)
        self.watch[dest.name] = chat
        log(f"Телеграм: получено фото «{dest.stem}»" + (f", действие: {action}" if action else ""))
        self.say(chat, f"Принял «{dest.stem.replace('_', ' ')}». Фото уже на картине, нейросеть оживит его "
                       f"примерно за 4–5 минут — пришлю ролик.")

    # ---------------------------------------------------------------- сообщения о готовности
    def _notify(self):
        while True:
            time.sleep(5)
            for name, chat in list(self.watch.items()):
                it = next((i for i in self.live.items if i.get("src") == name), None)
                if not it:
                    continue
                if it.get("status") == "ready" and it.get("video"):
                    del self.watch[name]
                    video = self.live.out / it["video"]["file"]
                    try:
                        with open(video, "rb") as f:
                            self.call("sendVideo", http_timeout=120, files={"video": (video.name, f, "video/mp4")},
                                      chat_id=chat, caption=f"✅ «{it['title']}» ожило и уже на картине")
                    except Exception as e:
                        log(f"Телеграм: не удалось отправить ролик ({e})")
                        self.say(chat, f"✅ «{it['title']}» ожило и уже на картине")
                elif it.get("status") == "error":
                    del self.watch[name]
                    self.say(chat, f"⚠️ Не получилось оживить «{it['title']}»: {it.get('error', '')}")
