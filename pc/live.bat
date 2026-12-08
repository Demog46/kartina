@echo off
chcp 65001 >nul
set PYTHONUTF8=1
set HF_HOME=D:\Kartina\models
set HF_ENDPOINT=https://hf-mirror.com
set HF_HUB_DOWNLOAD_TIMEOUT=60
cd /d %~dp0
call venv\Scripts\activate
echo Говорящая картина: компьютер-сервер. Кладите фото в D:\Kartina\live
echo Ссылка на картину появится ниже и в файле D:\Kartina\ССЫЛКА_НА_КАРТИНУ.txt
python live_server.py
pause
