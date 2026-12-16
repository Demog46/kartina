"""Оживление фото нейросетью Wan 2.2 I2V 14B через ComfyUI (сервер на этом же компьютере).

Почему так: 14B-модель в сжатом виде (GGUF Q4) + ускоряющие LoRA lightx2v (4 шага вместо 40)
помещается в 16 ГБ видеопамяти, а ComfyUI сам грамотно раскладывает её между видеокартой и памятью.
Наша программа только передаёт ComfyUI фото и описание движения и забирает готовые кадры.

ComfyUI ставится install_comfy.bat в D:\\Kartina\\ComfyUI_windows_portable и запускается отсюда сам.
"""
import json
import random
import shutil
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

_proc = None
_expected = {}


class ComfyCrashed(RuntimeError):
    pass          # сколько секунд обычно занимает генерация (для полосы прогресса)


def _url(cfg, path):
    return f"http://127.0.0.1:{cfg.get('comfy_port', 8188)}{path}"


def _get(cfg, path, timeout=10):
    with urllib.request.urlopen(_url(cfg, path), timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _post(cfg, path, data, timeout=30):
    req = urllib.request.Request(_url(cfg, path), data=json.dumps(data).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read().decode("utf-8")
            return json.loads(body) if body.strip() else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"ComfyUI отклонил задание: {e.read().decode('utf-8', 'replace')[:1500]}")


def _alive(cfg):
    try:
        _get(cfg, "/system_stats", timeout=3)
        return True
    except Exception:
        return False


def ensure_server(cfg, log):
    """Запускает ComfyUI, если он ещё не работает, и ждёт готовности."""
    global _proc
    if _alive(cfg):
        return
    root = Path(cfg.get("comfy_dir", "D:/Kartina/ComfyUI_windows_portable"))
    py, main = root / "python_embeded" / "python.exe", root / "ComfyUI" / "main.py"
    if not py.exists() or not main.exists():
        raise RuntimeError(f"не найден ComfyUI в {root}: запустите install_comfy.bat")
    logf = open(root / "kartina_comfy.log", "a", encoding="utf-8", errors="replace")
    log("  запускаю ComfyUI (нейросеть Wan 2.2 14B)…")
    _proc = subprocess.Popen(
        [str(py), "-s", str(main), "--windows-standalone-build", "--disable-auto-launch",
         "--listen", "127.0.0.1", "--port", str(cfg.get("comfy_port", 8188)), *cfg.get("comfy_args", [])],
        cwd=str(root), stdout=logf, stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    t0 = time.time()
    while time.time() - t0 < 300:
        if _proc.poll() is not None:
            raise RuntimeError(f"ComfyUI не запустился, подробности в {root / 'kartina_comfy.log'}")
        if _alive(cfg):
            log(f"  ComfyUI готов за {time.time() - t0:.0f} с")
            return
        time.sleep(2)
    raise RuntimeError("ComfyUI не ответил за 5 минут")


def _size(img, area, mod=16):
    ar = img.height / img.width
    h = max(mod, round((area * ar) ** 0.5 / mod) * mod)
    w = max(mod, round((area / ar) ** 0.5 / mod) * mod)
    return w, h


def workflow(cfg, image_name, prompt, w, h, frames, prefix):
    steps = int(cfg.get("comfy_steps", 4))
    split = int(cfg.get("comfy_high_steps", steps // 2))
    seed = random.randint(0, 2**48)
    shift = float(cfg.get("comfy_shift", 5.0))
    cfgscale = float(cfg.get("comfy_cfg", 1.0))
    return {
        "1": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": cfg["comfy_unet_high"]}},
        "2": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": cfg["comfy_unet_low"]}},
        "3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": cfg["comfy_lora_high"],
                                                              "strength_model": float(cfg.get("comfy_lora_strength", 1.0))}},
        "4": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["2", 0], "lora_name": cfg["comfy_lora_low"],
                                                              "strength_model": float(cfg.get("comfy_lora_strength", 1.0))}},
        "5": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["3", 0], "shift": shift}},
        "6": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["4", 0], "shift": shift}},
        "7": {"class_type": "CLIPLoader", "inputs": {"clip_name": cfg["comfy_text_encoder"], "type": "wan"}},
        "8": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["7", 0]}},
        "9": {"class_type": "CLIPTextEncode", "inputs": {"text": cfg.get("comfy_negative", ""), "clip": ["7", 0]}},
        "10": {"class_type": "VAELoader", "inputs": {"vae_name": cfg["comfy_vae"]}},
        "11": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "12": {"class_type": "WanImageToVideo", "inputs": {
            "positive": ["8", 0], "negative": ["9", 0], "vae": ["10", 0], "start_image": ["11", 0],
            "width": w, "height": h, "length": frames, "batch_size": 1}},
        "13": {"class_type": "KSamplerAdvanced", "inputs": {
            "model": ["5", 0], "add_noise": "enable", "noise_seed": seed, "steps": steps, "cfg": cfgscale,
            "sampler_name": "euler", "scheduler": "simple", "positive": ["12", 0], "negative": ["12", 1],
            "latent_image": ["12", 2], "start_at_step": 0, "end_at_step": split, "return_with_leftover_noise": "enable"}},
        "14": {"class_type": "KSamplerAdvanced", "inputs": {
            "model": ["6", 0], "add_noise": "disable", "noise_seed": seed, "steps": steps, "cfg": cfgscale,
            "sampler_name": "euler", "scheduler": "simple", "positive": ["12", 0], "negative": ["12", 1],
            "latent_image": ["13", 0], "start_at_step": split, "end_at_step": 10000, "return_with_leftover_noise": "disable"}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 0], "vae": ["10", 0]}},
        "16": {"class_type": "SaveImage", "inputs": {"images": ["15", 0], "filename_prefix": prefix}},
    }


def _run(cfg, wf, prefix, key, progress, log):
    """Отправляет задание и ждёт результат. Возвращает запись истории ComfyUI."""
    r = _post(cfg, "/prompt", {"prompt": wf, "client_id": prefix})
    if r.get("node_errors"):
        raise RuntimeError(f"ошибка в задании ComfyUI: {json.dumps(r['node_errors'], ensure_ascii=False)[:1500]}")
    pid = r["prompt_id"]
    t0 = time.time()
    expect = _expected.get(key, cfg.get("comfy_expected_s", 240))
    misses = 0
    while True:
        time.sleep(2)
        try:
            hist = _get(cfg, f"/history/{pid}", timeout=30).get(pid)
            misses = 0
        except Exception:
            hist = None
            # во время загрузки модели ComfyUI может не отвечать по сети несколько секунд — это не сбой
            if _proc is not None and _proc.poll() is not None:
                raise ComfyCrashed("ComfyUI аварийно завершился (не хватило памяти?)")
            misses += 1
            if misses > 30 and not _alive(cfg):
                raise ComfyCrashed("ComfyUI перестал отвечать")
        if hist and (hist.get("outputs") or hist.get("status", {}).get("completed") is not None
                     or hist.get("status", {}).get("status_str") == "error"):
            break
        if progress:
            progress(min(95, int(100 * (time.time() - t0) / expect)), 100)
    st = hist.get("status", {})
    if st.get("status_str") == "error":
        msgs = [m for m in st.get("messages", []) if m and m[0] == "execution_error"]
        detail = msgs[0][1].get("exception_message", "") if msgs else ""
        raise RuntimeError(f"ComfyUI: ошибка генерации {detail[:800]}")
    _expected[key] = time.time() - t0
    log(f"  нейросеть видео: {_expected[key]:.0f} с")
    return hist


def _stop():
    """Закрывает ComfyUI, запущенный нами: следующее фото начнётся в «чистом» процессе."""
    global _proc
    if _proc is not None and _proc.poll() is None:
        _proc.terminate()
        try:
            _proc.wait(30)
        except Exception:
            _proc.kill()
    _proc = None


def animate_comfy(photo: Path, out: Path, cfg, progress=None, *, describe, ffmpeg, run, log):
    from PIL import Image
    ensure_server(cfg, log)
    root = Path(cfg.get("comfy_dir", "D:/Kartina/ComfyUI_windows_portable")) / "ComfyUI"
    job = uuid.uuid4().hex[:10]
    img = Image.open(photo).convert("RGB")
    w, h = _size(img, cfg.get("comfy_max_area", 832 * 480))
    name = f"kartina_{job}.png"
    img.resize((w, h), Image.LANCZOS).save(root / "input" / name)
    frames = (int(cfg.get("comfy_frames", 81)) - 1) // 4 * 4 + 1
    prompt = cfg["comfy_prompt"].format(description=describe(photo))
    log(f"  Wan 2.2 14B: {w}×{h}, {frames} кадров, {cfg.get('comfy_steps', 4)} шага; описание: {prompt}")
    prefix = f"kartina/{job}"
    key = (w * h, frames)
    wf = workflow(cfg, name, prompt, w, h, frames, prefix)
    for attempt in (1, 2):
        try:
            hist = _run(cfg, wf, prefix, key, progress, log)
            break
        except ComfyCrashed as e:
            # 16 ГБ ОЗУ впритык: изредка ComfyUI падает при загрузке модели. Перезапускаем и пробуем ещё раз.
            _stop()
            if attempt == 2:
                raise RuntimeError(f"{e} — подробности в kartina_comfy.log")
            log(f"  {e}; перезапускаю ComfyUI и пробую ещё раз")
            time.sleep(5)
            ensure_server(cfg, log)
    if progress:
        progress(100, 100)
    imgs = hist.get("outputs", {}).get("16", {}).get("images", [])
    if not imgs:
        raise RuntimeError("ComfyUI не вернул кадров")
    # кадры → ролик (Wan 14B делает 16 кадров/с; при желании досчитываем промежуточные до 32 к/с)
    tmp = out.parent / f"frames_{job}"
    tmp.mkdir(exist_ok=True)
    for i, im in enumerate(imgs):
        src = root / "output" / im.get("subfolder", "") / im["filename"]
        shutil.move(str(src), tmp / f"{i:05d}.png")
    fps = int(cfg.get("comfy_fps", 16))
    vf = "format=yuv420p"
    if cfg.get("comfy_smooth", True):
        vf = f"minterpolate=fps={fps * 2}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir,format=yuv420p"
    run([ffmpeg(), "-y", "-framerate", str(fps), "-i", str(tmp / "%05d.png"), "-an", "-vf", vf,
         "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-movflags", "+faststart", str(out)])
    shutil.rmtree(tmp, ignore_errors=True)
    (root / "input" / name).unlink(missing_ok=True)
    # освобождаем видеокарту для музыки (MusicGen) — модели ComfyUI загрузит заново для следующего фото
    if cfg.get("comfy_restart_each", True):
        _stop()          # память освобождается полностью; ComfyUI запустится заново для следующего фото
    elif cfg.get("comfy_free_after", True):
        try:
            _post(cfg, "/free", {"unload_models": True, "free_memory": True})
        except Exception:
            pass
