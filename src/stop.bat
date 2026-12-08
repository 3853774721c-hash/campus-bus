@echo off
rem Stop the Campus Bus C++ engine server
setlocal EnableExtensions
taskkill /IM campus_bus.exe /F >nul 2>nul
if errorlevel 1 (
  echo [stop] no running campus_bus.exe
) else (
  echo [stop] campus_bus.exe stopped
)
exit /b 0
