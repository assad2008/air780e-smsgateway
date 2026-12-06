@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0flash-air780e.ps1" %*
echo.
pause
