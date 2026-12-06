@echo off
chcp 65001 >nul
set PYTHONUTF8=1
cd /d %~dp0
echo Скачиваю нейросеть видео Wan 2.2 (~32 ГБ) в D:\Kartina\models\wan2.2-ti2v-5b
echo Можно прерывать (Ctrl+C) и запускать снова - загрузка продолжится.
venv\Scripts\python.exe -m pip install -q modelscope
venv\Scripts\python.exe download_wan.py D:/Kartina/models/wan2.2-ti2v-5b
pause
