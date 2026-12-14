@echo off
cd /d "%~dp0server"

if not exist ".venv\Scripts\python.exe" (
    echo Creating Python virtual environment...
    py -m venv .venv
)

".venv\Scripts\python.exe" -c "import pystray, PIL, fastapi, zeroconf, qrcode, pyperclip" 2>nul
if errorlevel 1 (
    echo Installing missing clipy dependencies...
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)

start "" ".venv\Scripts\pythonw.exe" tray.py