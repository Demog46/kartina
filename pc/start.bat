@echo off
cd /d %~dp0
call venv\Scripts\activate
python kartina_pc.py
pause
