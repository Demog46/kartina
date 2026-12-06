@echo off
chcp 65001 >nul
cd /d %~dp0
echo Устанавливаю библиотеки для нейросети видео Wan 2.2…
venv\Scripts\python.exe -m pip install -U -r requirements.txt
if errorlevel 1 (echo ОШИБКА установки & pause & exit /b 1)
venv\Scripts\python.exe -c "import torch, diffusers; from diffusers import WanImageToVideoPipeline; print('torch', torch.__version__, 'cuda', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '-'); print('diffusers', diffusers.__version__)"
echo.
echo Готово. Дальше: redo.bat (переделать уже добавленные фото) или start.bat.
pause
