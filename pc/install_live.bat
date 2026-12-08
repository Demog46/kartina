@echo off
chcp 65001 >nul
cd /d %~dp0
echo Ставлю cloudflared — он даёт картине https-ссылку из интернета (нужна для камеры планшета)...
where cloudflared >nul 2>&1 && (echo cloudflared уже установлен) || winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
echo.
echo Готово. Закройте это окно и запускайте live.bat
pause
