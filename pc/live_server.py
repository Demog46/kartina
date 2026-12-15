"""Говорящая картина — компьютер как сервер, «прямой эфир».

Кладёте фото в папку (по умолчанию D:/Kartina/live) — через 3 секунды оно появляется на картине,
нейросеть Wan 2.2 оживляет его прямо у вас на глазах (на экране — проценты), затем нейросеть
MusicGen сочиняет музыку, и картина показывает живое фото с музыкой.

Картина открывается по ссылке, которую программа печатает при запуске:
  • https://….trycloudflare.com — из любого места (нужен cloudflared, ставит install_live.bat);
  • http://<IP компьютера>:8080 — в той же Wi-Fi сети (камера планшета по такой ссылке не включится,
    поэтому для жестов используйте https-ссылку).
Запуск: live.bat
"""
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import kartina_pc as K

try:
    import tomllib
except ImportError:
    import tomli as tomllib

HERE = Path(__file__).resolve().parent
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")
log = K.log


class Live:
    def __init__(self, cfg):
        lc = cfg.get("live", {})
        self.cfg = cfg
        self.inbox = Path(lc.get("folder", "D:/Kartina/live")).resolve()
        self.out = Path(lc.get("out", "D:/Kartina/live_out")).resolve()
        self.inbox.mkdir(parents=True, exist_ok=True)
        self.out.mkdir(parents=True, exist_ok=True)
        self.anim_cfg = {**cfg["animate"], **lc.get("animate", {})}
        self.music_cfg = {**cfg["music"], **lc.get("music", {})}
        self.engine = self.anim_cfg.get("engine", "wan")
        self.animate = K.ENGINES.get(self.engine, K.animate_kenburns)
        self.music = K.music_musicgen if self.music_cfg.get("engine") == "musicgen" else K.music_test
        self.lock = threading.Lock()
        self.mirror = None                          # CloudMirror: копия в облаке для картины вне дома
        f = self.out / "items.json"
        self.items = json.loads(f.read_text("utf-8")).get("items", []) if f.exists() else []
        for it in self.items:                       # недоделанные после перезапуска — переделать
            if it.get("status") != "ready":
                it.update(status="queued", progress=0, stage="в очереди", error="")

    # ---------------------------------------------------------------- список для картины
    def save(self):
        with self.lock:
            data = {"version": f"{time.time():.3f}", "items": self.items}
            tmp = self.out / "items.json.tmp"
            tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
            os.replace(tmp, self.out / "items.json")
            if self.mirror:
                self.mirror.push(self.items)

    def set(self, it, **kw):
        it.update(kw)
        self.save()

    # ---------------------------------------------------------------- папка
    def scan(self):
        present = {}
        for p in sorted(self.inbox.iterdir()):
            if p.suffix.lower() in K.PHOTO_EXT:
                try:
                    if time.time() - p.stat().st_mtime < 2:
                        continue
                    present[K.Pipeline.photo_id(p)] = p
                except OSError:
                    pass
        known = {it["id"] for it in self.items}
        changed = False
        for pid, p in present.items():
            if pid in known:
                continue
            ext = p.suffix.lower().lstrip(".")
            shutil.copyfile(p, self.out / f"{pid}.photo.{ext}")
            self.items.append({"id": pid, "src": p.name, "title": p.stem.replace("_", " "),
                               "photo": {"file": f"{pid}.photo.{ext}", "ext": ext}, "video": None, "music": None,
                               "status": "queued", "progress": 0, "stage": "в очереди"})
            log(f"Новое фото: {p.name} — показываю на картине и ставлю в очередь")
            changed = True
        for it in [i for i in self.items if i["id"] not in present]:
            log(f"Фото {it['src']} убрано из папки — убираю с картины")
            self.items.remove(it)
            for f in self.out.glob(it["id"] + ".*"):
                f.unlink(missing_ok=True)
            changed = True
        if changed:
            self.save()

    def process(self, it):
        photo = self.inbox / it["src"]
        pid = it["id"]
        t0 = time.time()
        try:
            self.set(it, status="processing", progress=1, stage="подготовка")
            ready = K.Pipeline.ready_video(photo)
            video = self.out / f"{pid}.video.mp4"
            if ready:
                K.run([K.ffmpeg(), "-y", "-i", str(ready), "-an", "-vf", "scale=-2:'min(1280,ih)',format=yuv420p",
                       "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", str(video)])
            else:
                self.set(it, progress=3, stage="загружаю нейросеть" if self.engine == "wan" and "wan" not in K._models else "оживляю")

                def prog(i, n):
                    stage = f"оживляю: шаг {i} из {n}" if self.engine == "wan" else "нейросеть оживляет"
                    self.set(it, progress=5 + 80 * i / n, stage=stage)
                if self.engine in K.PROGRESS_ENGINES:
                    self.animate(photo, video, self.anim_cfg, progress=prog)
                else:
                    self.animate(photo, video, self.anim_cfg)
            self.set(it, progress=86, stage="собираю ролик")
            # ролик готов — сразу показываем его, музыку дописываем следом
            self.set(it, video={"file": video.name, "ext": "mp4", "v": int(time.time())})
            self.set(it, progress=88, stage="сочиняю музыку")
            desc = K.describe(photo) if self.music_cfg.get("engine") == "musicgen" else photo.stem
            music = self.out / f"{pid}.music.wav"
            self.music(desc, music, self.music_cfg)
            self.set(it, music={"file": music.name, "ext": "wav", "v": int(time.time())},
                     status="ready", progress=100, stage="", description=desc)
            log(f"  «{it['title']}» ожило за {time.time() - t0:.0f} с")
        except Exception as e:
            traceback.print_exc()
            self.set(it, status="error", stage="", error=str(e)[:200])
            log(f"  ОШИБКА с {photo.name}: {e}")

    def worker(self):
        while True:
            try:
                self.scan()
                job = next((it for it in self.items if it.get("status") == "queued"), None)
                if job:
                    self.process(job)
                else:
                    time.sleep(2)
            except Exception as e:
                log(f"Ошибка: {e}")
                time.sleep(5)


# ---------------------------------------------------------------- веб-сервер
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, web=None, out=None, **kw):
        self.web, self.out = web, out
        super().__init__(*a, directory=str(web), **kw)

    def translate_path(self, path):
        p = path.split("?", 1)[0].split("#", 1)[0]
        if p.startswith("/gallery/"):
            name = os.path.basename(p)
            return str(self.out / name)
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *a):
        pass

    def do_POST(self):
        # Журнал планшета: картина присылает сюда свои события, чтобы их было видно на компьютере.
        if self.path.split("?")[0] != "/log":
            self.send_error(404); return
        n = min(int(self.headers.get("Content-Length") or 0), 20000)
        text = self.rfile.read(n).decode("utf-8", "replace").strip()
        who = self.client_address[0]
        with open(HERE / "tablet_log.txt", "a", encoding="utf-8") as f:
            for line in text.splitlines():
                f.write(f"{time.strftime('%H:%M:%S')} [{who}] {line}\n")
                if "ошибка" in line.lower() or "недоступ" in line.lower() or "выкл" in line.lower():
                    print(f"[планшет {who}] {line}")
        self.send_response(204); self.end_headers()


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def tunnel(port, out):
    exe = shutil.which("cloudflared") or (str(HERE / "cloudflared.exe") if (HERE / "cloudflared.exe").exists() else None)
    if not exe:
        log("cloudflared не найден — ссылки из интернета не будет (запустите install_live.bat)")
        return
    p = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--url", f"http://localhost:{port}"],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    for line in p.stdout:
        m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
        if m:
            url = m.group(0)
            (out / "ССЫЛКА_НА_КАРТИНУ.txt").write_text(url + "/?debug\n", "utf-8")
            print("\n" + "=" * 70)
            print(f"  ССЫЛКА НА КАРТИНУ (открыть на планшете):  {url}/?debug")
            print("=" * 70 + "\n", flush=True)
            break
    for _ in p.stdout:                               # не даём буферу переполниться
        pass


def main():
    cfg = tomllib.loads((HERE / "config.toml").read_text("utf-8"))
    lc = cfg.get("live", {})
    web = Path(lc.get("web", HERE.parent / "web")).resolve()
    if not (web / "index.html").exists():
        sys.exit(f"Не найдена программа картины: {web}\\index.html")
    live = Live(cfg)
    port = int(lc.get("port", 8080))
    srv = ThreadingHTTPServer(("0.0.0.0", port), partial(Handler, web=web, out=live.out))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    ips = []
    try:
        ips = [a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    ips = list(dict.fromkeys([lan_ip()] + ips))
    home = [i for i in ips if i.startswith("192.168.") or i.startswith("10.")] or ips
    for ip in home:
        log(f"Картина в этой сети: http://{ip}:{port}/?debug")
    others = [i for i in ips if i not in home and not i.startswith("127.")]
    if others:
        log("  (другие адреса компьютера, обычно виртуальные/VPN: " + ", ".join(others) + ")")
    log(f"Кладите фото в папку {live.inbox}")
    if lc.get("cloud", False):
        import getpass
        from cloud_mirror import CloudMirror
        password = os.environ.get("KARTINA_PASSWORD") or getpass.getpass("Пароль картины (тот же, что на планшете): ")
        live.mirror = CloudMirror(cfg, live.out, password)
        url = cfg.get("live", {}).get("cloud_page", "https://demog46.github.io/kartina/")
        log(f"Картина из любого места: {url}")
    if cfg.get("telegram", {}).get("token", "").strip():
        from telegram_bot import TelegramBot
        TelegramBot(cfg, live)
    if lc.get("tunnel", True):
        threading.Thread(target=tunnel, args=(port, live.out.parent), daemon=True).start()
    live.save()
    live.worker()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        log("Остановлено.")
