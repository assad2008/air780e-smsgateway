@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0watch-air780e-port.ps1" %*
echo.
pause
