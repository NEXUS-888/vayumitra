@echo off
REM ==================================================================
REM  VayuMitra one-click start (Windows). Just double-click this file.
REM
REM  1. Makes sure Docker Desktop is running (starts it if needed)
REM  2. First run only: creates .env from .env.example (replay mode, no key needed)
REM  3. Starts everything: Mosquitto, Node-RED, InfluxDB, Telegraf, Grafana
REM     and three edge room simulators (Classroom, Kitchen, Office)
REM  4. Waits for the Copilot UI, then opens it and Grafana in your browser
REM
REM  With the real ESP32 board: double-click start_esp32.bat instead
REM  (it runs this file as "start.bat esp32").
REM
REM  To stop everything: double-click stop.bat
REM ==================================================================
setlocal
cd /d "%~dp0"
title VayuMitra launcher

REM Which setup: 3 simulated rooms (default), or the real ESP32 board as the Classroom
set "FILES=-f docker-compose.yml"
set "BOARD="
if /i "%~1"=="esp32" (
  set "FILES=-f docker-compose.yml -f docker-compose.esp32.yml"
  set "BOARD=1"
)

echo.
echo   VayuMitra - indoor climate and safety copilot
echo   ---------------------------------------------
if defined BOARD echo   Setup: real ESP32 board (Classroom) + simulated Kitchen and Office
echo.

REM ---- 1. Docker --------------------------------------------------
where docker >nul 2>&1
if errorlevel 1 (
  echo   [X] Docker is not installed.
  echo       Install Docker Desktop: https://www.docker.com/products/docker-desktop/
  goto :fail
)

docker info >nul 2>&1
if not errorlevel 1 goto :docker_ready

echo   [1/4] Starting Docker Desktop, this can take a minute...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
set /a tries=0
:wait_docker
REM wait 3 s: ping works in any window (timeout /t needs an interactive console)
ping -n 4 127.0.0.1 >nul
docker info >nul 2>&1
if not errorlevel 1 goto :docker_ready
set /a tries+=1
if %tries% lss 60 goto :wait_docker
echo   [X] Docker did not start within 3 minutes.
echo       Open Docker Desktop yourself, wait for it to say "running", then run this again.
goto :fail

:docker_ready
echo   [1/4] Docker is running.

REM ---- 2. Settings file -------------------------------------------
if exist ".env" goto :env_ready
copy ".env.example" ".env" >nul
echo   [2/4] Created .env from .env.example. Replay mode: no Gemini key needed.
goto :env_done
:env_ready
echo   [2/4] Using your existing .env file.
:env_done

REM Show the AI mode (never the key)
set "AIMODE=replay"
for /f "tokens=2 delims==" %%a in ('findstr /b /c:"AI_MODE=" .env') do set "AIMODE=%%a"
echo         AI mode: %AIMODE%
if /i not "%AIMODE%"=="replay" echo         Note: %AIMODE% mode calls Gemini and uses your free-tier quota.

REM ---- 3. Start the stack -----------------------------------------
echo   [3/4] Starting the stack. The first run downloads images and can take several minutes...
docker compose %FILES% up -d --build
if not errorlevel 1 goto :stack_up
echo         That did not work. Trying again with what is already on this computer (no internet needed)...
docker compose %FILES% up -d --no-build
if errorlevel 1 (
  echo   [X] docker compose failed. Read the messages above.
  echo       If it says "ports are not available ... forbidden by its access permissions",
  echo       Windows has reserved that port. Double-click fix_ports_windows.bat once,
  echo       then run start.bat again.
  goto :fail
)
:stack_up

REM ---- 4. Wait for the Copilot UI, then open the browser ----------
echo   [4/4] Waiting for the Copilot UI...
set /a tries=0
:wait_ui
curl.exe -s -f -o nul http://localhost:1880/copilot/ >nul 2>&1
if not errorlevel 1 goto :ui_ready
set /a tries+=1
if %tries% geq 60 (
  echo   [X] The Copilot UI did not answer within 2 minutes.
  echo       Check with:  docker compose ps   and   docker compose logs node-red
  goto :fail
)
ping -n 3 127.0.0.1 >nul
goto :wait_ui

:ui_ready
REM The page gets live data from Mosquitto on port 9001 (MQTT over WebSockets).
REM If Windows networking was reset, a running container can lose its port: recreate it.
call :port_open 9001
if errorlevel 1 (
  echo         Live-data port 9001 not reachable: restarting the MQTT broker...
  docker compose %FILES% up -d --force-recreate mosquitto >nul 2>&1
  ping -n 4 127.0.0.1 >nul
  call :port_open 9001
  if errorlevel 1 (
    echo   [X] Port 9001 is still blocked. Run fix_ports_windows.bat once, then start.bat again.
    goto :fail
  )
)

if defined BOARD call :check_board

echo         Opening the Copilot website in your browser...
start "" "http://localhost:1880/copilot/"
if defined BOARD start "" "http://localhost:1880/copilot/lab.html"
if defined BOARD start "" "http://localhost:3000"

echo.
echo   VayuMitra is running.
echo     Building   : http://localhost:1880/copilot/   (click a room for its copilot)
echo     Grafana    : http://localhost:3000
echo     Node-RED   : http://localhost:1880
if defined BOARD echo     Test Lab   : http://localhost:1880/copilot/lab.html
echo.
if not defined BOARD echo   Three rooms (Classroom, Kitchen, Office) play a 5-act story in a loop, about 10 minutes.
echo   You can close this window; VayuMitra keeps running.
echo   To stop it, double-click stop.bat
echo.
pause
exit /b 0

REM ---- helper: exit code 0 if something accepts TCP connections on 127.0.0.1:<port>
:port_open
powershell -NoProfile -Command "try { (New-Object Net.Sockets.TcpClient('127.0.0.1', %1)).Close(); exit 0 } catch { exit 1 }"
exit /b %errorlevel%

REM ---- helper: is the real board sending? It sends its gas reading every second.
:check_board
echo         Listening for the ESP32 board (up to 20 seconds)...
docker compose %FILES% exec -T mosquitto mosquitto_sub -t vayumitra/room1/gas -C 1 -W 20 <nul >nul 2>&1
if not errorlevel 1 (
  echo         ESP32 board: connected, live readings are arriving.
  exit /b 0
)
set "LAPTOP_IP=unknown, run ipconfig"
for /f %%i in ('powershell -NoProfile -Command "(Find-NetRoute -RemoteIPAddress 8.8.8.8)[0].IPAddress"') do set "LAPTOP_IP=%%i"
echo   [!] ESP32 board: nothing heard yet. Everything else is running. Check:
echo         1. The board has power, and the board and this laptop use the same phone hotspot.
echo         2. This laptop's address is %LAPTOP_IP%. If it changed, open the Arduino
echo            Serial Monitor at 115200 and type:  mqtt %LAPTOP_IP%
exit /b 0

:fail
echo.
pause
exit /b 1
