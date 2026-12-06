# Установка программы «Говорящая картина» для компьютера (Windows 10/11, видеокарта NVIDIA).
# Видеокарты RTX 50xx требуют PyTorch с CUDA 12.8 (cu128).
# Ставит Python 3.10, ffmpeg, Git, нейросеть LivePortrait с весами, PyTorch с CUDA и всё для MusicGen,
# затем создаёт config.toml. Запуск: двойной щелчок по install.bat. Займёт 20–40 минут, скачает ~8 ГБ.
# Ошибки внешних программ проверяются по коду возврата (функция Run), а не по выводу в stderr.
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$PC = $PSScriptRoot
$AI = "C:\AI"
$LP = "$AI\LivePortrait"
Set-Location $PC

function Step($t) { Write-Host ""; Write-Host "=== $t ===" -ForegroundColor Cyan }
function Refresh-Path {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
function Need-Winget($id, $exe) {
    if (Get-Command $exe -ErrorAction SilentlyContinue) { Write-Host "$exe уже установлен"; return }
    winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent
    Refresh-Path
}
function Run($exe, [string[]]$a) {
    & $exe @a
    if ($LASTEXITCODE -ne 0) { throw "Команда завершилась с ошибкой: $exe $($a -join ' ')" }
}

Step "1/7 Проверка видеокарты"
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
} else {
    Write-Host "Не найдена видеокарта NVIDIA (nvidia-smi). Нейросети будут работать очень медленно." -ForegroundColor Yellow
    if ((Read-Host "Продолжить? (y/n)") -ne "y") { exit 1 }
}

Step "2/7 Python 3.10, ffmpeg, Git"
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "Нет winget. Установите «Установщик приложений» из Microsoft Store." }
& py -3.10 --version 2>$null
if ($LASTEXITCODE -ne 0) {
    winget install --id Python.Python.3.10 -e --accept-source-agreements --accept-package-agreements --silent
    Refresh-Path
}
Need-Winget "Gyan.FFmpeg" "ffmpeg"
Need-Winget "Git.Git" "git"
Refresh-Path
$py = "py"
Run $py @("-3.10", "--version")

Step "3/7 Скачиваю LivePortrait"
New-Item -ItemType Directory -Force $AI | Out-Null
if (-not (Test-Path "$LP\inference.py")) { Run git @("clone", "--depth", "1", "https://github.com/KwaiVGI/LivePortrait", $LP) }

Step "4/7 Окружение LivePortrait и PyTorch с CUDA (долго)"
if (-not (Test-Path "$LP\venv\Scripts\python.exe")) { Run $py @("-3.10", "-m", "venv", "$LP\venv") }
$lpy = "$LP\venv\Scripts\python.exe"
Run $lpy @("-m", "pip", "install", "--upgrade", "pip")
Run $lpy @("-m", "pip", "install", "torch", "torchvision", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cu128")
Run $lpy @("-m", "pip", "install", "-r", "$LP\requirements.txt")
Run $lpy @("-m", "pip", "install", "huggingface_hub[cli]")

Step "5/7 Скачиваю веса LivePortrait (~1 ГБ)"
if (-not (Test-Path "$LP\pretrained_weights\liveportrait")) {
    Run $lpy @("-c", "from huggingface_hub import snapshot_download; snapshot_download('KwaiVGI/LivePortrait', local_dir=r'$LP\pretrained_weights', ignore_patterns=['*.git*','README.md','docs/*'])")
}

Step "6/7 Окружение программы картины (MusicGen, шифрование, облако)"
if (-not (Test-Path "$PC\venv\Scripts\python.exe")) { Run $py @("-3.10", "-m", "venv", "$PC\venv") }
$ppy = "$PC\venv\Scripts\python.exe"
Run $ppy @("-m", "pip", "install", "--upgrade", "pip")
Run $ppy @("-m", "pip", "install", "torch", "--index-url", "https://download.pytorch.org/whl/cu128")
Run $ppy @("-m", "pip", "install", "-r", "$PC\requirements.txt", "tomli")

Step "7/7 Настройки (config.toml)"
$cfg = Get-Content "$PC\config.example.toml" -Raw -Encoding UTF8
$cfg = $cfg.Replace('C:/AI/LivePortrait/venv/Scripts/python.exe', ($lpy -replace '\\', '/'))
$cfg = $cfg.Replace('"C:/AI/LivePortrait"', '"' + ($LP -replace '\\', '/') + '"')
Write-Host "Данные Yandex Object Storage (можно оставить пустыми и вписать потом в config.toml;"
Write-Host "тогда фото будут складываться в папку out для проверки)."
$bucket = Read-Host "Имя бакета"
if ($bucket) {
    $ak = Read-Host "Идентификатор статического ключа"
    $sk = Read-Host "Секретный ключ"
    $cfg = $cfg.Replace('bucket = "kartina-portrait"', "bucket = `"$bucket`"").Replace('ВСТАВЬТЕ_ИДЕНТИФИКАТОР_КЛЮЧА', $ak).Replace('ВСТАВЬТЕ_СЕКРЕТНЫЙ_КЛЮЧ', $sk)
} else {
    $cfg = $cfg.Replace('mode = "s3"', 'mode = "folder"')
}
if (-not (Test-Path "$PC\config.toml")) {
    [IO.File]::WriteAllText("$PC\config.toml", $cfg, (New-Object Text.UTF8Encoding $false))
    Write-Host "Создан config.toml"
} else { Write-Host "config.toml уже есть — не трогаю" }
New-Item -ItemType Directory -Force "$PC\inbox" | Out-Null

Write-Host ""
Write-Host "Готово! Запускайте start.bat и кладите фото в папку $PC\inbox" -ForegroundColor Green
