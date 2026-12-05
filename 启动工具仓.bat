@echo off
setlocal
cd /d "%~dp0"
set PORT=8765
start "ToolHub Server" /min cmd /c "python -m http.server %PORT% --bind 127.0.0.1"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:%PORT%/index.html"
exit /b
