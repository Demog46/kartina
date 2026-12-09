@echo off
chcp 65001 >nul
rem Разрешает планшету подключаться к картине на этом компьютере (порт 8080). Нужны права администратора.
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'" & exit /b)
netsh advfirewall firewall delete rule name="Kartina 8080" >nul 2>&1
netsh advfirewall firewall add rule name="Kartina 8080" dir=in action=allow protocol=TCP localport=8080 profile=any
echo.
echo Готово: порт 8080 открыт для планшета.
pause
