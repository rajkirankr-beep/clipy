@echo off
cd /d "%~dp0server"
if not exist ".venv\Scripts\activate.bat" (
    echo Creating Python virtual environment...
    py -m venv .venv
    call .venv\Scripts\activate.bat
    pip install -r requirements.txt
) else (
    call .venv\Scripts\activate.bat
)
python main.py
pause