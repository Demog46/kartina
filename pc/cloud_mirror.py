"""Облачная доставка «прямого эфира»: компьютер → Yandex Object Storage → картина из любого места.

Всё, что видит картина в локальной сети (список фото с ходом оживления, фото, ролики, музыка),
дублируется в бакет в зашифрованном виде (AES-256-GCM, тот же пароль и формат KRT1, что у облачной
галереи). Картина, открытая по https-ссылке GitHub Pages, раз в несколько секунд скачивает
маленький зашифрованный список manifest.enc и подгружает новые файлы.

Порядок такой, чтобы картина никогда не увидела ссылку на ещё не загруженный файл:
сначала файлы, потом список. Выгрузка идёт в отдельном потоке и не тормозит нейросеть.
"""
import base64
import json
import os
import threading
import time
from pathlib import Path

import kartina_pc as K

log = K.log


class CloudMirror:
    def __init__(self, cfg, out: Path, password: str):
        self.out = out
        self.store = K.S3Store(cfg["upload"])
        work = Path(cfg.get("work", "D:/Kartina/work"))
        work.mkdir(parents=True, exist_ok=True)
        # соль и проверочная запись общие с облачной галереей: ключ, сохранённый на планшете, подходит
        sf = work / "state.json"
        state = json.loads(sf.read_text("utf-8")) if sf.exists() else {}
        if "salt" not in state:
            state["salt"] = base64.b64encode(os.urandom(16)).decode()
            state.setdefault("items", [])
        self.key = K.derive_key(password, base64.b64decode(state["salt"]))
        if "check" in state:
            try:
                K.decrypt(self.key, "check", base64.b64decode(state["check"]))
            except Exception:
                raise SystemExit("Пароль не совпадает с паролем картины. Введите прежний пароль "
                                 "(или удалите D:/Kartina/work/state.json, чтобы задать новый — тогда на планшете "
                                 "пароль спросят заново).")
        else:
            state["check"] = base64.b64encode(K.encrypt(self.key, "check", b"ok")).decode()
        sf.write_text(json.dumps(state, ensure_ascii=False, indent=1), "utf-8")
        self.salt = state["salt"]
        self.done_file = out / "cloud_uploaded.json"
        try:
            self.uploaded = set(json.loads(self.done_file.read_text("utf-8")))
        except Exception:
            self.uploaded = set()
        self.items = None
        self.cond = threading.Condition()
        self.min_gap = float(cfg.get("live", {}).get("cloud_min_gap_s", 2.0))
        self.failed_once = False
        self.store.put("keyinfo.json", json.dumps({
            "format": "KRT1", "kdf": "PBKDF2-SHA-256", "iterations": K.ITERATIONS,
            "salt": self.salt, "cipher": "AES-256-GCM"}, indent=1).encode())
        threading.Thread(target=self._loop, daemon=True).start()
        log(f"Облачная доставка включена: бакет {self.store.bucket}/{self.store.prefix}")

    # Вызывается при каждом изменении списка (из Live.save). Сам ничего не грузит — только будит поток.
    def push(self, items):
        with self.cond:
            self.items = json.loads(json.dumps(items))      # снимок
            self.cond.notify()

    @staticmethod
    def _cloud_name(it, kind):
        f = it.get(kind)
        if not f or not f.get("file"):
            return None
        v = f.get("v")
        return f"{it['id']}.{kind}{'.' + str(v) if v else ''}.enc"

    def _sync(self, items):
        manifest_items, want = [], set()
        for it in items:
            m = {k: it.get(k) for k in ("id", "title", "status", "progress", "stage", "error", "description")}
            for kind in ("photo", "video", "music"):
                name = self._cloud_name(it, kind)
                m[kind] = None
                if not name:
                    continue
                if name not in self.uploaded:
                    src = self.out / it[kind]["file"]
                    if not src.exists():
                        continue
                    self.store.put(name, K.encrypt(self.key, name, src.read_bytes()))
                    self.uploaded.add(name)
                    self.done_file.write_text(json.dumps(sorted(self.uploaded)), "utf-8")
                want.add(name)
                m[kind] = {"file": name, "ext": it[kind].get("ext", "")}
            manifest_items.append(m)
        manifest = {"version": f"{time.time():.3f}", "live": True, "items": manifest_items}
        self.store.put("manifest.enc", K.encrypt(self.key, "manifest.enc",
                                                 json.dumps(manifest, ensure_ascii=False).encode()))
        for name in sorted(self.uploaded - want):          # фото убрали из папки — убираем и из облака
            try:
                self.store.delete(name)
            except Exception:
                pass
            self.uploaded.discard(name)
        self.done_file.write_text(json.dumps(sorted(self.uploaded)), "utf-8")

    def _loop(self):
        last = 0.0
        while True:
            with self.cond:
                while self.items is None:
                    self.cond.wait()
                wait = self.min_gap - (time.time() - last)
            if wait > 0:                       # проценты обновляются часто — шлём не чаще раза в min_gap
                time.sleep(wait)
            with self.cond:
                items, self.items = self.items, None
            try:
                self._sync(items)
                if self.failed_once:
                    log("Облако снова доступно")
                self.failed_once = False
            except Exception as e:
                if not self.failed_once:
                    log(f"Облако недоступно ({e}) — повторю, как только появится связь")
                self.failed_once = True
                with self.cond:
                    if self.items is None:
                        self.items = items
                time.sleep(10)
            last = time.time()
