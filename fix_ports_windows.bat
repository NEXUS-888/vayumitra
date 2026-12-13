@echo off
REM ==================================================================
REM  Windows-only, run ONCE if start.bat says:
REM    "ports are not available ... forbidden by its access permissions"
REM
REM  Why: Windows (WinNAT, used by Hyper-V/WSL/Docker) reserves random
REM  blocks of ports at boot. If 1880 or 1883 lands in a reserved block,
REM  Docker cannot publish it. This script reserves VayuMitra's ports for
REM  you permanently, so Windows never takes them again.
REM
REM  It asks for admin rights. To undo later (as admin):
REM    netsh int ipv4 delete excludedportrange protocol=tcp startport=1880 numberofports=1
REM    (repeat for 1883, 3000, 8086, 9001)
REM ==================================================================
setlocal

REM Ask for admin rights if we don't have them
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator rights...
  powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'"
  exit /b
)

cd /d "%~dp0"
echo Stopping VayuMitra's containers (a port in use cannot be reserved)...
docker compose stop >nul 2>&1

echo Stopping the Windows NAT service for a moment (frees its reserved ports)...
net stop winnat

for %%p in (1880 1883 3000 8086 9001) do (
  netsh int ipv4 add excludedportrange protocol=tcp startport=%%p numberofports=1 store=persistent >nul 2>&1
  if errorlevel 1 (echo   port %%p: already reserved or in use, skipped) else (echo   port %%p: reserved for VayuMitra)
)

echo Starting the Windows NAT service again...
net start winnat

echo.
echo Done. Now double-click start.bat (it restarts the containers with their ports).
echo.
pause
