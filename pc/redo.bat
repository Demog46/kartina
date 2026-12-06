@echo off
chcp 65001 >nul
set PYTHONUTF8=1
set HF_HOME=D:\Kartina\models
cd /d %~dp0
call venv\Scripts\activate
echo Заново обрабатываю все фото из inbox (после смены нейросети)…
python kartina_pc.py --redo
pause
