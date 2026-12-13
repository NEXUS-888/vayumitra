@echo off
REM VayuMitra one-click stop (Windows). Stops every container; your data is kept.
setlocal
cd /d "%~dp0"
title VayuMitra stop
echo.
echo   Stopping VayuMitra...
docker compose stop
echo.
echo   Stopped. Double-click start.bat to run it again.
echo.
pause
