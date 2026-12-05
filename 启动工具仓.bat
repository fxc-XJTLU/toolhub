@echo off
setlocal
cd /d "%~dp0"

if exist "ToolHub\ToolHub.exe" (
  start "" "ToolHub\ToolHub.exe"
  exit /b
)
if exist "ToolHub.exe" (
  start "" "ToolHub.exe"
  exit /b
)

start "" python launcher.py
