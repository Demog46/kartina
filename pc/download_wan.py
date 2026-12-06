"""Скачивание модели Wan 2.2 TI2V-5B в отдельную папку с докачкой.
Пробует по очереди: ModelScope (Китай), зеркало hf-mirror.com, Hugging Face.
Запуск: download_wan.bat. Можно прерывать и запускать снова — скачанное сохранится."""
import os
import sys
from pathlib import Path

REPO = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"
DEST = Path(sys.argv[1] if len(sys.argv) > 1 else "D:/Kartina/models/wan2.2-ti2v-5b")
DEST.mkdir(parents=True, exist_ok=True)


def done():
    return (DEST / "model_index.json").exists() and all(
        any((DEST / d).glob("*.safetensors")) for d in ("transformer", "vae", "text_encoder"))


def try_modelscope():
    print("\n=== Источник 1: ModelScope ===", flush=True)
    from modelscope import snapshot_download
    snapshot_download(REPO, local_dir=str(DEST))


def try_hf(endpoint):
    print(f"\n=== Источник: {endpoint} ===", flush=True)
    os.environ["HF_ENDPOINT"] = endpoint
    os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "60")
    import importlib
    import huggingface_hub
    importlib.reload(huggingface_hub.constants)
    from huggingface_hub import snapshot_download
    snapshot_download(REPO, local_dir=str(DEST), endpoint=endpoint, max_workers=4)


for name, fn in (("ModelScope", try_modelscope),
                 ("hf-mirror.com", lambda: try_hf("https://hf-mirror.com")),
                 ("huggingface.co", lambda: try_hf("https://huggingface.co"))):
    if done():
        break
    try:
        fn()
    except KeyboardInterrupt:
        sys.exit("\nОстановлено. Запустите снова — загрузка продолжится.")
    except Exception as e:
        print(f"{name}: не получилось ({type(e).__name__}: {str(e)[:200]})", flush=True)

if done():
    print(f"\nГотово: модель в {DEST}")
else:
    sys.exit("\nМодель скачана не полностью. Запустите download_wan.bat ещё раз.")
