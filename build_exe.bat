@echo off
REM Builds dist\MAKFAST\MAKFAST.exe. Copy the whole dist\MAKFAST folder to any
REM Windows PC; no Python needed there.
cd /d "%~dp0"
python -m pip install -r requirements.txt pyinstaller
python -m PyInstaller --noconfirm --clean --onedir --windowed ^
  --name MAKFAST ^
  --icon "%~dp0assets\icon.ico" ^
  --add-data "%~dp0assets;assets" ^
  --collect-all tkinterdnd2 ^
  --exclude-module numpy --exclude-module pandas --exclude-module scipy ^
  --exclude-module pyarrow --exclude-module matplotlib --exclude-module IPython ^
  --exclude-module pytest ^
  --workpath "%~dp0build" --specpath "%~dp0build" --distpath "%~dp0dist" ^
  main.py
if errorlevel 1 (
  echo.
  echo BUILD FAILED
  pause
  exit /b 1
)
echo.
echo Done: dist\MAKFAST\MAKFAST.exe
pause
