@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
rem Докачка 4 недостающих частей нейросети Wan 2.2 через curl: с продолжением после обрыва
rem и автоматическим перезапуском, если скорость упала почти до нуля.
set BASE=https://hf-mirror.com/Wan-AI/Wan2.2-TI2V-5B-Diffusers/resolve/main/transformer
set HUB=D:\Kartina\models\hub\models--Wan-AI--Wan2.2-TI2V-5B-Diffusers
set PARTS=D:\Kartina\models\wan_parts
if not exist "%PARTS%" mkdir "%PARTS%"
for /d %%S in ("%HUB%\snapshots\*") do set SNAP=%%S
if not defined SNAP (echo Не найдена папка модели %HUB%\snapshots & pause & exit /b 1)
if not exist "%SNAP%\transformer" mkdir "%SNAP%\transformer"

echo Удаляю недокачанные обрывки прошлых попыток (освободится около 25 ГБ)...
del /q "%HUB%\blobs\*.incomplete" 2>nul

for %%N in (1 2 3 4) do (
  set F=diffusion_pytorch_model-0000%%N-of-00005.safetensors
  if exist "%SNAP%\transformer\!F!" (
    echo Часть %%N уже на месте.
  ) else (
    echo.
    echo === Часть %%N из 4: !F! ===
    call :get "!F!"
    call :check "!F!" || (echo Часть %%N не докачалась. Запустите fetch_wan.bat ещё раз. & pause & exit /b 1)
    move /y "%PARTS%\!F!" "%SNAP%\transformer\!F!" >nul
    echo Часть %%N готова.
  )
)
echo.
echo Все части на месте. Теперь запустите start.bat.
pause
exit /b 0

:get
rem -C - продолжить; если 60 с скорость ниже 50 КБ/с — прервать (и начать заново с места обрыва)
for /l %%R in (1,1,50) do (
  curl.exe -L -C - --retry 10 --retry-all-errors --retry-delay 5 --speed-limit 51200 --speed-time 60 -o "%PARTS%\%~1" "%BASE%/%~1"
  if not errorlevel 1 exit /b 0
  echo Соединение оборвалось или зависло — продолжаю с того же места ^(попытка %%R^)...
  timeout /t 3 >nul
)
exit /b 1

:check
rem часть весит несколько ГБ; маленький файл — это страница с ошибкой, а не модель
powershell -NoProfile -Command "if ((Test-Path '%PARTS%\%~1') -and ((Get-Item '%PARTS%\%~1').Length -gt 1GB)) { exit 0 } else { exit 1 }"
exit /b %errorlevel%
