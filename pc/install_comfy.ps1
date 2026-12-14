# Установка ComfyUI + нейросети Wan 2.2 I2V 14B (сжатая GGUF Q4 + ускоряющие LoRA на 4 шага).
# Всё ставится в D:\Kartina, скачивание продолжается с места обрыва — скрипт можно запускать повторно.
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$Root  = "D:\Kartina"
$Tools = "$Root\tools"
$Comfy = "$Root\ComfyUI_windows_portable"
$Dl    = "$Root\downloads"
New-Item -ItemType Directory -Force -Path $Tools, $Dl | Out-Null

function Get-File($url, $dest, $minMB) {
    if ((Test-Path $dest) -and ((Get-Item $dest).Length -ge $minMB * 1MB)) { Write-Host "  уже скачано: $(Split-Path $dest -Leaf)"; return $true }
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    $part = "$dest.part"
    Write-Host "  качаю $(Split-Path $dest -Leaf) ..."
    for ($i = 1; $i -le 60; $i++) {
        & curl.exe -L -f -C - --retry 10 --retry-all-errors --retry-delay 5 --speed-limit 51200 --speed-time 60 -o $part $url
        if ($LASTEXITCODE -eq 0 -and (Test-Path $part) -and ((Get-Item $part).Length -ge $minMB * 1MB)) {
            Move-Item -Force $part $dest; return $true
        }
        if ($LASTEXITCODE -eq 22) { Write-Host "  сервер ответил ошибкой (нет файла?) — $url"; return $false }
        Write-Host "  обрыв, продолжаю с того же места (попытка $i)..."
        Start-Sleep 3
    }
    return $false
}

function Get-HF($repo, $path, $dest, $minMB) {
    foreach ($base in @("https://hf-mirror.com", "https://huggingface.co")) {
        if (Get-File "$base/$repo/resolve/main/$path" $dest $minMB) { return $true }
        Write-Host "  пробую другой адрес..."
    }
    Write-Host "!!! Не удалось скачать $path. Запустите install_comfy.bat ещё раз." -ForegroundColor Red
    return $false
}

Write-Host "=== 1/4 ComfyUI (около 2 ГБ) ===" -ForegroundColor Cyan
if (-not (Test-Path "$Comfy\python_embeded\python.exe")) {
    if (-not (Get-File "https://www.7-zip.org/a/7zr.exe" "$Tools\7zr.exe" 0.3)) { Read-Host "Не скачался 7zr.exe. Enter — выход"; exit 1 }
    $ok = Get-File "https://github.com/comfyanonymous/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z" "$Dl\ComfyUI_windows_portable_nvidia.7z" 1000
    if (-not $ok) { Read-Host "Не скачался ComfyUI. Enter — выход"; exit 1 }
    Write-Host "  распаковываю..."
    & "$Tools\7zr.exe" x "$Dl\ComfyUI_windows_portable_nvidia.7z" "-o$Root" -y | Out-Null
    if (-not (Test-Path "$Comfy\python_embeded\python.exe")) { Read-Host "Распаковка не удалась. Enter — выход"; exit 1 }
    Remove-Item "$Dl\ComfyUI_windows_portable_nvidia.7z" -ErrorAction SilentlyContinue
} else { Write-Host "  уже установлен" }

Write-Host "=== 2/4 Модуль GGUF для сжатых моделей ===" -ForegroundColor Cyan
$Gguf = "$Comfy\ComfyUI\custom_nodes\ComfyUI-GGUF"
if (-not (Test-Path "$Gguf\__init__.py")) {
    if (Get-File "https://github.com/city96/ComfyUI-GGUF/archive/refs/heads/main.zip" "$Dl\ComfyUI-GGUF.zip" 0.01) {
        & tar.exe -xf "$Dl\ComfyUI-GGUF.zip" -C "$Comfy\ComfyUI\custom_nodes"
        if (Test-Path "$Comfy\ComfyUI\custom_nodes\ComfyUI-GGUF-main") { Rename-Item "$Comfy\ComfyUI\custom_nodes\ComfyUI-GGUF-main" "ComfyUI-GGUF" }
    }
}
& "$Comfy\python_embeded\python.exe" -s -m pip install --upgrade gguf
if (-not (Test-Path "$Gguf\__init__.py")) { Write-Host "!!! Модуль GGUF не установился" -ForegroundColor Red }

Write-Host "=== 3/4 Нейросеть Wan 2.2 I2V 14B (около 27 ГБ, можно прерывать и запускать снова) ===" -ForegroundColor Cyan
$M = "$Comfy\ComfyUI\models"
$all = $true
$all = (Get-HF "QuantStack/Wan2.2-I2V-A14B-GGUF" "HighNoise/Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf" "$M\unet\Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf" 9000) -and $all
$all = (Get-HF "QuantStack/Wan2.2-I2V-A14B-GGUF" "LowNoise/Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf" "$M\unet\Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf" 9000) -and $all
$all = (Get-HF "lightx2v/Wan2.2-Distill-Loras" "wan2.2_i2v_A14b_high_noise_lora_rank64_lightx2v_4step_1022.safetensors" "$M\loras\wan2.2_i2v_A14b_high_noise_lora_rank64_lightx2v_4step_1022.safetensors" 500) -and $all
$all = (Get-HF "lightx2v/Wan2.2-Distill-Loras" "wan2.2_i2v_A14b_low_noise_lora_rank64_lightx2v_4step_1022.safetensors" "$M\loras\wan2.2_i2v_A14b_low_noise_lora_rank64_lightx2v_4step_1022.safetensors" 500) -and $all
$all = (Get-HF "Comfy-Org/Wan_2.1_ComfyUI_repackaged" "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors" "$M\text_encoders\umt5_xxl_fp8_e4m3fn_scaled.safetensors" 6000) -and $all
$all = (Get-HF "Comfy-Org/Wan_2.1_ComfyUI_repackaged" "split_files/vae/wan_2.1_vae.safetensors" "$M\vae\wan_2.1_vae.safetensors" 200) -and $all
if (-not $all) { Read-Host "Что-то не докачалось — запустите install_comfy.bat ещё раз. Enter — выход"; exit 1 }

Write-Host "=== 4/4 Включаю новую нейросеть в настройках картины ===" -ForegroundColor Cyan
$cfgPath = Join-Path $PSScriptRoot "config.toml"
$cfg = [IO.File]::ReadAllText($cfgPath, [Text.Encoding]::UTF8)
if ($cfg -notmatch "comfy_dir") {
    $blk = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "comfy_block.toml"), [Text.Encoding]::UTF8)
    $cfg = $cfg -replace "(?m)^(seconds = 8[^\r\n]*\r?\n)", ("`$1" + $blk.Replace('$', '$$'))
}
$cfg = $cfg -replace '(?m)^engine = "wan"', 'engine = "comfy"'
[IO.File]::WriteAllText($cfgPath, $cfg, (New-Object Text.UTF8Encoding $false))
Write-Host ""
Write-Host "Готово! Закройте окно live.bat (если открыто) и запустите его снова." -ForegroundColor Green
Write-Host "Первое фото обработается дольше: ComfyUI запускается и загружает нейросеть."
Read-Host "Enter — закрыть"
