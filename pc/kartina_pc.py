"""Говорящая картина — программа для компьютера.

Следит за папкой inbox: для каждой новой фотографии
  1) оживляет её нейросетью LivePortrait (или простым «наездом камеры» для проверки),
  2) генерирует короткую музыку нейросетью MusicGen по описанию фото
     (описание — из файла «имя.txt» рядом с фото или автоматически нейросетью BLIP),
  3) шифрует фото, ролик и музыку (AES-256-GCM, ключ из пароля, PBKDF2-SHA-256, 600 000 итераций),
  4) загружает их в Yandex Object Storage и обновляет зашифрованный список (manifest.enc).
Планшет раз в несколько минут проверяет список и показывает новые фото.
Фото, удалённое из inbox, удаляется и из облака.

Запуск:  python kartina_pc.py            (работает постоянно, следит за папкой)
         python kartina_pc.py --once     (обработать то, что есть, и выйти)
Пароль:  переменная окружения KARTINA_PASSWORD или ввод при запуске.
"""
import argparse
import base64
import datetime as dt
import getpass
import hashlib
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
try:
    import tomllib
except ImportError:          # Python 3.10
    import tomli as tomllib
import wave
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

HERE = Path(__file__).resolve().parent
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".webp"}
MAGIC = b"KRT1"
ITERATIONS = 600_000


def log(*a):
    print(dt.datetime.now().strftime("%H:%M:%S"), *a, flush=True)


# ------------------------------------------------------------------ шифрование (формат как в crypto.js)
def derive_key(password: str, salt: bytes, iterations: int = ITERATIONS) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    return kdf.derive(password.encode())


def encrypt(key: bytes, name: str, data: bytes) -> bytes:
    iv = os.urandom(12)
    return MAGIC + iv + AESGCM(key).encrypt(iv, data, name.encode())


def decrypt(key: bytes, name: str, blob: bytes) -> bytes:
    if blob[:4] != MAGIC:
        raise ValueError("не зашифрованный файл картины")
    return AESGCM(key).decrypt(blob[4:16], blob[16:], name.encode())


# ------------------------------------------------------------------ оживление фото
def run(cmd, cwd=None):
    log("  >", " ".join(str(c) for c in cmd))
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise RuntimeError(f"команда завершилась с ошибкой {r.returncode}:\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    return r


def ffmpeg():
    exe = shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError("не найден ffmpeg: установите его и добавьте в PATH")
    return exe


def animate_kenburns(photo: Path, out: Path, cfg):
    """Проверочный режим без нейросети: плавный наезд камеры на фото."""
    sec, fps = cfg["seconds"], 25
    n = int(sec * fps)
    vf = (f"scale=1200:1920:force_original_aspect_ratio=increase,crop=1200:1920,"
          f"zoompan=z='1+0.08*sin(PI*on/{n})':x='iw/2-(iw/zoom/2)':y='ih/2.6-(ih/zoom/2.6)':d={n}:s=720x1152:fps={fps},"
          f"format=yuv420p")
    run([ffmpeg(), "-y", "-loop", "1", "-i", str(photo), "-vf", vf, "-t", str(sec),
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-movflags", "+faststart", str(out)])


def animate_liveportrait(photo: Path, out: Path, cfg):
    """LivePortrait: лицо на фото повторяет мимику из «ведущего» ролика."""
    lp = Path(cfg["liveportrait_dir"])
    if not (lp / "inference.py").exists():
        raise RuntimeError(f"в папке {lp} нет inference.py — укажите путь к LivePortrait в config.toml")
    driving = Path(cfg["driving_video"])
    if not driving.is_absolute():
        driving = lp / driving
    with tempfile.TemporaryDirectory() as tmp:
        run([cfg.get("python", sys.executable), "inference.py", "-s", str(photo), "-d", str(driving), "-o", tmp], cwd=lp)
        vids = [p for p in Path(tmp).glob("*.mp4") if not p.stem.endswith("_concat")]
        if not vids:
            raise RuntimeError("LivePortrait не создал ролик")
        # пережимаем для планшета: H.264, не больше 1080 по высоте, быстрый старт
        run([ffmpeg(), "-y", "-i", str(vids[0]), "-an", "-vf", "scale=-2:'min(1080,ih)',format=yuv420p",
             "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-movflags", "+faststart", str(out)])


_models = {}


def _wan_load(cfg):
    """Загрузка Wan 2.2 с экономией оперативной памяти: нейросеть видео сразу в видеокарту,
    текстовый кодировщик T5 (11 ГБ) — в оперативную память только для перевода описания в числа."""
    import torch
    from diffusers import AutoencoderKLWan, WanImageToVideoPipeline, WanTransformer3DModel
    from transformers import AutoTokenizer, UMT5EncoderModel
    mid = cfg.get("wan_model", "Wan-AI/Wan2.2-TI2V-5B-Diffusers")
    if cfg.get("wan_dir") and (Path(cfg["wan_dir"]) / "model_index.json").exists():
        mid = cfg["wan_dir"]
    bf16 = torch.bfloat16
    log("  загружаю нейросеть видео в видеокарту…")
    try:
        transformer = WanTransformer3DModel.from_pretrained(mid, subfolder="transformer", torch_dtype=bf16,
                                                            low_cpu_mem_usage=True, device_map="cuda")
    except (TypeError, ValueError, NotImplementedError):
        transformer = WanTransformer3DModel.from_pretrained(mid, subfolder="transformer", torch_dtype=bf16,
                                                            low_cpu_mem_usage=True).to("cuda")
    vae_dtype = torch.float32 if cfg.get("wan_vae_fp32") else bf16
    vae = AutoencoderKLWan.from_pretrained(mid, subfolder="vae", torch_dtype=vae_dtype).to("cuda")
    try:
        vae.enable_tiling()
    except Exception:
        pass
    pipe = WanImageToVideoPipeline.from_pretrained(mid, transformer=transformer, vae=vae,
                                                   text_encoder=None, tokenizer=None, torch_dtype=bf16)
    tok = AutoTokenizer.from_pretrained(mid, subfolder="tokenizer")
    return {"pipe": pipe, "tok": tok, "te": None, "mid": mid}


def _t5_load(m):
    import torch
    from transformers import UMT5EncoderModel
    log("  загружаю текстовый кодировщик (T5, ~11 ГБ оперативной памяти)…")
    m["te"] = UMT5EncoderModel.from_pretrained(m["mid"], subfolder="text_encoder", torch_dtype=torch.bfloat16,
                                               low_cpu_mem_usage=True).eval()


def _t5(m, texts, maxlen=512):
    import torch
    if m["te"] is None:
        _t5_load(m)
    inp = m["tok"](texts, padding="max_length", max_length=maxlen, truncation=True, add_special_tokens=True,
                   return_attention_mask=True, return_tensors="pt")
    seq = inp.attention_mask.gt(0).sum(dim=1).long()
    with torch.no_grad():
        emb = m["te"](inp.input_ids, inp.attention_mask).last_hidden_state
    emb = [u[:v] for u, v in zip(emb, seq)]
    emb = torch.stack([torch.cat([u, u.new_zeros(maxlen - u.size(0), u.size(1))]) for u in emb])
    return emb.to("cuda", torch.bfloat16)


def animate_wan(photo: Path, out: Path, cfg, progress=None):
    """Wan 2.2 TI2V-5B: настоящая генерация видео по фото и текстовому описанию движения."""
    import torch
    from diffusers.utils import export_to_video
    from PIL import Image
    if "wan" not in _models:
        _models["wan"] = _wan_load(cfg)
    m = _models["wan"]
    pipe = m["pipe"]
    img = Image.open(photo).convert("RGB")
    area, mod = cfg.get("wan_max_area", 1280 * 704), 32
    ar = img.height / img.width
    h = max(mod, round((area * ar) ** 0.5 / mod) * mod)
    w = max(mod, round((area / ar) ** 0.5 / mod) * mod)
    img = img.resize((w, h), Image.LANCZOS)
    prompt = cfg["wan_prompt"].format(description=describe(photo))
    frames = cfg.get("wan_frames", 121)
    frames = (frames - 1) // 4 * 4 + 1                 # модели нужно 4k+1 кадров
    steps = cfg.get("wan_steps", 30)
    log(f"  видео {w}×{h}, {frames} кадров, {steps} шагов; описание: {prompt}")
    pe = _t5(m, [prompt])
    ne = _t5(m, [cfg.get("wan_negative", "")])
    if not cfg.get("wan_keep_t5", False):      # при 16 ГБ ОЗУ кодировщик держать не стоит — освобождаем
        import gc
        m["te"] = None
        gc.collect()

    def on_step(p, i, t, kw):              # прогресс для страницы картины
        if progress:
            progress(i + 1, steps)
        return kw
    t0 = time.time()
    result = pipe(image=img, prompt_embeds=pe, negative_prompt_embeds=ne, height=h, width=w,
                  num_frames=frames, num_inference_steps=steps,
                  guidance_scale=cfg.get("wan_guidance", 5.0), callback_on_step_end=on_step).frames[0]
    log(f"  нейросеть видео: {time.time() - t0:.0f} с")
    raw = out.with_suffix(".raw.mp4")
    export_to_video(result, str(raw), fps=24)
    run([ffmpeg(), "-y", "-i", str(raw), "-an", "-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "medium",
         "-crf", "20", "-movflags", "+faststart", str(out)])
    raw.unlink(missing_ok=True)
    torch.cuda.empty_cache()


def animate_comfy(photo: Path, out: Path, cfg, progress=None):
    """Wan 2.2 I2V 14B через ComfyUI: заметно живее движения, чем у 5B (см. comfy_engine.py)."""
    import comfy_engine
    comfy_engine.animate_comfy(photo, out, cfg, progress, describe=describe, ffmpeg=ffmpeg, run=run, log=log)


ENGINES = {"liveportrait": animate_liveportrait, "wan": animate_wan, "comfy": animate_comfy}
PROGRESS_ENGINES = {"wan", "comfy"}


# ------------------------------------------------------------------ описание фото и музыка


def describe(photo: Path) -> str:
    """Описание фото: из файла «имя.txt» или автоматически нейросетью BLIP."""
    txt = photo.with_suffix(".txt")
    if txt.exists():
        return txt.read_text(encoding="utf-8").strip()
    if photo in _desc:
        return _desc[photo]
    from PIL import Image
    from transformers import BlipForConditionalGeneration, BlipProcessor
    if "blip" not in _models:
        log("  загружаю нейросеть описания фото (BLIP)…")
        name = "Salesforce/blip-image-captioning-base"
        _models["blip"] = (BlipProcessor.from_pretrained(name), BlipForConditionalGeneration.from_pretrained(name))
    proc, model = _models["blip"]
    with on_gpu(model):
        inputs = proc(Image.open(photo).convert("RGB"), return_tensors="pt").to(_device())
        _desc[photo] = proc.decode(model.generate(**inputs, max_new_tokens=30)[0], skip_special_tokens=True)
    return _desc[photo]


_desc = {}


class on_gpu:
    """Модель в видеокарте только на время работы: иначе нейросети видео не хватает видеопамяти
    и Windows начинает подкачивать её в обычную память — всё замедляется в десятки раз."""
    def __init__(self, model):
        self.model = model

    def __enter__(self):
        if _device() == "cuda":
            self.model.to("cuda")
        return self.model

    def __exit__(self, *a):
        if _device() == "cuda":
            import torch
            self.model.to("cpu")
            torch.cuda.empty_cache()


def _device():
    try:
        import torch
        return "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def write_wav(path: Path, samples, rate):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s)) * 32767)) for s in samples))


def music_test(prompt: str, out: Path, cfg):
    """Проверочный режим без нейросети: простой аккорд с затуханием."""
    rate, sec = 22050, cfg["seconds"]
    seed = int(hashlib.md5(prompt.encode()).hexdigest(), 16)
    base = 196 * 2 ** ((seed % 7) / 12)
    notes = [base, base * 5 / 4, base * 3 / 2, base * 2]
    s = []
    for i in range(int(rate * sec)):
        t = i / rate
        k = int(t * 2) % len(notes)
        env = min(1, t * 4) * min(1, (sec - t) * 2)
        s.append(0.25 * env * (math.sin(2 * math.pi * notes[k] * t) + 0.5 * math.sin(2 * math.pi * notes[0] / 2 * t)))
    write_wav(out, s, rate)


def music_musicgen(prompt: str, out: Path, cfg):
    import torch
    from transformers import AutoProcessor, MusicgenForConditionalGeneration
    if "musicgen" not in _models:
        log(f"  загружаю нейросеть музыки ({cfg['musicgen_model']})…")
        _models["musicgen"] = (AutoProcessor.from_pretrained(cfg["musicgen_model"]),
                               MusicgenForConditionalGeneration.from_pretrained(cfg["musicgen_model"]))
    proc, model = _models["musicgen"]
    text = cfg["prompt_template"].format(description=prompt)
    log("  музыка по описанию:", text)
    inputs = proc(text=[text], padding=True, return_tensors="pt").to(_device())
    tokens = int(min(30, cfg["seconds"]) * 50)          # 50 токенов ≈ 1 с звука
    with torch.no_grad(), on_gpu(model):
        audio = model.generate(**inputs, do_sample=True, guidance_scale=3, max_new_tokens=tokens)
    rate = model.config.audio_encoder.sampling_rate
    samples = audio[0, 0].float().cpu().numpy()
    peak = max(1e-6, float(abs(samples).max()))
    fade = int(rate * 1.5)
    out_s = []
    for i, v in enumerate(samples):
        g = min(1, i / (rate * 0.3), (len(samples) - i) / fade)
        out_s.append(v / peak * 0.9 * g)
    write_wav(out, out_s, rate)


# ------------------------------------------------------------------ облако
class FolderStore:
    """Загрузка в локальную папку (для проверки без облака)."""
    def __init__(self, cfg):
        self.root = Path(cfg["folder"]).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def put(self, name, data):
        (self.root / name).write_bytes(data)

    def delete(self, name):
        (self.root / name).unlink(missing_ok=True)


class S3Store:
    """Yandex Object Storage (совместим с Amazon S3)."""
    def __init__(self, cfg):
        import boto3
        self.bucket = cfg["bucket"]
        self.prefix = cfg.get("prefix", "gallery").strip("/")
        self.s3 = boto3.client("s3", endpoint_url=cfg.get("endpoint", "https://storage.yandexcloud.net"),
                               region_name=cfg.get("region", "ru-central1"),
                               aws_access_key_id=cfg["access_key"], aws_secret_access_key=cfg["secret_key"])

        origins = cfg.get("cors_origins", ["https://demog46.github.io"])
        if origins:                              # планшету разрешено читать файлы с этого сайта
            try:
                self.s3.put_bucket_cors(Bucket=self.bucket, CORSConfiguration={"CORSRules": [{
                    "AllowedOrigins": origins, "AllowedMethods": ["GET", "HEAD"],
                    "AllowedHeaders": ["*"], "MaxAgeSeconds": 3600}]})
            except Exception as e:
                log(f"Не удалось настроить CORS бакета {self.bucket}: {e}")

    def _k(self, name):
        return f"{self.prefix}/{name}" if self.prefix else name

    def put(self, name, data):
        ctype = "application/json" if name.endswith(".json") else "application/octet-stream"
        self.s3.put_object(Bucket=self.bucket, Key=self._k(name), Body=data, ContentType=ctype,
                           CacheControl="no-cache")

    def delete(self, name):
        self.s3.delete_object(Bucket=self.bucket, Key=self._k(name))


class BucketInbox:
    """Входящие фото из облака: всё, что загружено в закрытый бакет (папку inbox), скачивается
    в локальную папку inbox; удалённое из бакета — удаляется и локально. Дальше работает обычная обработка."""
    EXT = PHOTO_EXT | {".txt", ".mp4", ".mov", ".webm"}

    def __init__(self, cfg, up, local: Path, state):
        import boto3
        self.bucket = cfg["bucket"]
        self.prefix = cfg.get("prefix", "inbox").strip("/")
        self.local = local
        self.state = state                     # имена файлов, пришедших из облака
        self.s3 = boto3.client("s3", endpoint_url=up.get("endpoint", "https://storage.yandexcloud.net"),
                               region_name=up.get("region", "ru-central1"),
                               aws_access_key_id=up["access_key"], aws_secret_access_key=up["secret_key"])

    def sync(self):
        remote = {}
        token = None
        while True:
            kw = {"Bucket": self.bucket, "Prefix": self.prefix + "/" if self.prefix else ""}
            if token:
                kw["ContinuationToken"] = token
            r = self.s3.list_objects_v2(**kw)
            for o in r.get("Contents", []):
                name = o["Key"].rsplit("/", 1)[-1]
                if name and Path(name).suffix.lower() in self.EXT:
                    remote[name] = (o["Key"], o["ETag"])
            if not r.get("IsTruncated"):
                break
            token = r["NextContinuationToken"]
        known = self.state.setdefault("cloud_inbox", {})
        for name, (key, etag) in remote.items():
            if known.get(name) != etag or not (self.local / name).exists():
                log(f"Из облака пришёл файл {name}")
                tmp = self.local / (name + ".part")
                self.s3.download_file(self.bucket, key, str(tmp))
                os.replace(tmp, self.local / name)
                os.utime(self.local / name, (time.time() - 10, time.time() - 10))   # сразу «докопирован»
                known[name] = etag
        for name in [n for n in known if n not in remote]:
            log(f"Файл {name} удалён из облака — убираю его")
            (self.local / name).unlink(missing_ok=True)
            del known[name]


# ------------------------------------------------------------------ основной цикл
class Pipeline:
    def __init__(self, cfg, password):
        self.cfg = cfg
        self.inbox = (HERE / cfg["inbox"]).resolve()
        self.work = (HERE / cfg["work"]).resolve()
        self.inbox.mkdir(parents=True, exist_ok=True)
        self.work.mkdir(parents=True, exist_ok=True)
        self.state_file = self.work / "state.json"
        self.state = json.loads(self.state_file.read_text("utf-8")) if self.state_file.exists() else {}
        if "salt" not in self.state:
            self.state["salt"] = base64.b64encode(os.urandom(16)).decode()
            self.state["items"] = []
        self.key = derive_key(password, base64.b64decode(self.state["salt"]))
        if "check" in self.state:           # проверка, что пароль тот же, что и раньше
            try:
                decrypt(self.key, "check", base64.b64decode(self.state["check"]))
            except Exception:
                sys.exit("Пароль не совпадает с тем, которым шифровались фото раньше. "
                         "Введите прежний пароль или удалите папку work, чтобы начать заново.")
        else:
            self.state["check"] = base64.b64encode(encrypt(self.key, "check", b"ok")).decode()
        up = cfg["upload"]
        self.store = FolderStore(up) if up["mode"] == "folder" else S3Store(up)
        engine = cfg["animate"]["engine"]
        self.engine = engine
        self.animate = ENGINES.get(engine, animate_kenburns)
        self.music = music_musicgen if cfg["music"]["engine"] == "musicgen" else music_test
        self.failed = set()
        cin = cfg.get("cloud_inbox", {})
        self.cloud_inbox = BucketInbox(cin, up, self.inbox, self.state) if cin.get("bucket") else None

    def save_state(self):
        self.state_file.write_text(json.dumps(self.state, ensure_ascii=False, indent=1), "utf-8")

    def photos(self):
        return sorted(p for p in self.inbox.iterdir() if p.suffix.lower() in PHOTO_EXT)

    @staticmethod
    def ready_video(p: Path):
        """Готовый ролик рядом с фото (например, из «Алисы»): то же имя, .mp4/.mov/.webm."""
        for ext in (".mp4", ".mov", ".webm", ".MP4", ".MOV"):
            v = p.with_suffix(ext)
            if v.exists():
                return v
        return None

    @classmethod
    def photo_id(cls, p: Path):
        h = hashlib.sha1(p.read_bytes())
        v = cls.ready_video(p)
        if v:                                  # появился или сменился ролик — фото обработается заново
            h.update(v.read_bytes())
        return h.hexdigest()[:12]

    def process(self, photo: Path):
        pid = self.photo_id(photo)
        log(f"Новое фото: {photo.name} (id {pid})")
        d = self.work / pid
        d.mkdir(exist_ok=True)
        ready = self.ready_video(photo)
        video = d / ("video_ready.mp4" if ready else f"video_{self.engine}.mp4")
        music = d / "music.wav"
        t0 = time.time()
        if ready and not video.exists():
            log(f"  беру готовый ролик {ready.name}")
            run([ffmpeg(), "-y", "-i", str(ready), "-an", "-vf", "scale=-2:'min(1280,ih)',format=yuv420p",
                 "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", str(video)])
        elif not video.exists():
            log("  оживляю…")
            self.animate(photo, video, self.cfg["animate"])
        desc = describe(photo) if self.cfg["music"]["engine"] == "musicgen" else photo.stem
        if not music.exists():
            log("  сочиняю музыку…")
            self.music(desc, music, self.cfg["music"])
        title = photo.stem.replace("_", " ")
        files = {}
        for kind, path in (("photo", photo), ("video", video), ("music", music)):
            name = f"{pid}.{kind}.enc"
            self.store.put(name, encrypt(self.key, name, path.read_bytes()))
            files[kind] = {"file": name, "ext": path.suffix.lower().lstrip(".")}
        item = {"id": pid, "src": photo.name, "title": title, "description": desc, **files,
                "added": dt.datetime.now().isoformat(timespec="seconds")}
        self.state["items"] = [i for i in self.state["items"] if i["id"] != pid] + [item]
        log(f"  готово за {time.time() - t0:.0f} с")
        return True

    def publish(self):
        version = dt.datetime.now().isoformat(timespec="seconds")
        items = [{k: v for k, v in i.items() if k != "src"} for i in self.state["items"]]
        manifest = {"version": version, "items": items}
        keyinfo = {"format": "KRT1", "kdf": "PBKDF2-SHA-256", "iterations": ITERATIONS,
                   "salt": self.state["salt"], "cipher": "AES-256-GCM"}
        self.store.put("keyinfo.json", json.dumps(keyinfo, indent=1).encode())
        self.store.put("manifest.enc", encrypt(self.key, "manifest.enc", json.dumps(manifest, ensure_ascii=False).encode()))
        self.save_state()
        log(f"Список в облаке обновлён: {len(items)} фото, версия {version}")

    def step(self):
        if self.cloud_inbox:
            try:
                self.cloud_inbox.sync()
                self.save_state()
            except Exception as e:
                log(f"Не удалось проверить облачную папку входящих: {e}")
        changed = False
        present = {}
        for p in self.photos():
            try:
                if time.time() - p.stat().st_mtime < 2:      # файл ещё копируется
                    continue
                present[self.photo_id(p)] = p
            except OSError:
                continue
        known = {i["id"] for i in self.state["items"]}
        for pid, p in present.items():
            if pid in known or pid in self.failed:
                continue
            try:
                changed |= self.process(p)
            except Exception as e:
                self.failed.add(pid)
                log(f"  ОШИБКА с {p.name}: {e}")
        for item in [i for i in self.state["items"] if i["id"] not in present]:
            names = {p.name for p in present.values()}
            log(f"Фото {item['src']}: " + ("старая версия заменена новой" if item["src"] in names else "убрано из папки — удаляю из облака"))
            for kind in ("photo", "video", "music"):
                self.store.delete(item[kind]["file"])
            shutil.rmtree(self.work / item["id"], ignore_errors=True)
            self.state["items"].remove(item)
            changed = True
        if changed or not self.state_file.exists():
            self.publish()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=str(HERE / "config.toml"))
    ap.add_argument("--once", action="store_true", help="обработать папку один раз и выйти")
    ap.add_argument("--redo", action="store_true", help="заново обработать все фото (например, после смены нейросети)")
    args = ap.parse_args()
    cfg = tomllib.loads(Path(args.config).read_text("utf-8"))
    password = os.environ.get("KARTINA_PASSWORD") or getpass.getpass("Пароль картины (не короче 12 символов): ")
    if len(password) < 12:
        sys.exit("Пароль слишком короткий")
    pipe = Pipeline(cfg, password)
    if args.redo:
        pipe.state["items"] = []
        log("Режим --redo: все фото из папки будут обработаны заново.")
    log(f"Слежу за папкой {pipe.inbox}. Положите туда фото (jpg/png). Ctrl+C — выход.")
    while True:
        pipe.step()
        if args.once:
            break
        time.sleep(cfg.get("poll_seconds", 5))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        log("Остановлено.")
