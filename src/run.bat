@echo off
rem =====================================================================
rem  Campus Bus (C++ engine) launcher
rem  Usage:  run.bat            -> http://127.0.0.1:8765/ (opens browser)
rem          run.bat 8800       -> custom port
rem          run.bat 8800 -nb   -> custom port, do not open browser
rem =====================================================================
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8765"
set "EXTRA="
if /i "%~2"=="-nb" set "EXTRA=--no-browser"

rem A 版：默认加载真实校区数据（南昌大学前湖校区）；没有该文件时退回内置演示数据
if exist "web\data\ncuh-campus.json" set "EXTRA=%EXTRA% --data web\data\ncuh-campus.json"

if not exist "bin\campus_bus.exe" (
  echo [run] bin\campus_bus.exe not found. Run build.bat first.
  exit /b 1
)

echo [run] starting C++ engine server on port %PORT% ...
start "Campus Bus C++ Server" "bin\campus_bus.exe" --port %PORT% %EXTRA%

powershell -NoProfile -Command "for($i=0;$i -lt 40;$i++){try{$r=Invoke-WebRequest -UseBasicParsing ('http://127.0.0.1:%PORT%/api/health') -TimeoutSec 1; if($r.StatusCode -eq 200){exit 0}}catch{}; Start-Sleep -Milliseconds 250}; exit 1"
if errorlevel 1 (
  echo [run] ERROR: server did not become healthy within 10s.
  echo [run]        check the "Campus Bus C++ Server" window for details
  exit /b 1
)
echo [run] ready: http://127.0.0.1:%PORT%/
echo [run] stop it with: stop.bat
exit /b 0
