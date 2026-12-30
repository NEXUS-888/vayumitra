@echo off
REM ==================================================================
REM  VayuMitra one-click start WITH THE REAL ESP32 BOARD (finale setup).
REM  Before: phone hotspot on, laptop connected to it, board plugged in.
REM
REM  Starts everything, checks that the board is sending, then opens the
REM  building page, the Test Lab and Grafana.
REM  To stop: double-click stop.bat
REM ==================================================================
call "%~dp0start.bat" esp32
