@echo off
rem =====================================================================
rem  Campus Bus C++ - run all six verification layers
rem    1) C++ engine built-in regression      (bin\verify_cpp.exe)
rem    2) C++ <-> legacy JS engine parity    (tests\compare.cjs)
rem    3) road-network independent check     (tests\verify-roadnet.cjs)
rem    4) end-to-end UI via headless Edge    (tests\verify-ui.cjs, demo data)
rem    5) data-mode smoke: --data real campus json (tests\verify-data-mode.cjs)
rem    6) offline single-file web page       (tests\verify-offline.cjs, file://)
rem  Requires: Node.js 22+ on PATH (built-in WebSocket/fetch).
rem =====================================================================
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0.."

if not exist "bin\campus_bus.exe" (
  echo [tests] bin\campus_bus.exe not found. Run build.bat first.
  exit /b 1
)
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if defined CAMPUS_NODE set "NODE=%CAMPUS_NODE%"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE (
  echo [tests] Node.js not found on PATH. Layer 2/3/5/6 need Node.js 22+.
  echo [tests] install Node.js, or set env var CAMPUS_NODE to node.exe path.
  exit /b 1
)
taskkill /IM campus_bus.exe /F >nul 2>nul

echo.
echo ================================================
echo   1/6  C++ engine regression
echo ================================================
bin\verify_cpp.exe
if errorlevel 1 (
  echo [tests] FAILED at layer 1
  exit /b 1
)

echo.
echo ================================================
echo   2/6  C++ ^<--^> legacy JS engine parity
echo ================================================
bin\verify_cpp.exe --json "tests\_cpp-engine.json" >nul
if errorlevel 1 (
  echo [tests] cannot write tests\_cpp-engine.json
  exit /b 1
)
"%NODE%" tests\compare.cjs
if errorlevel 1 (
  echo [tests] FAILED at layer 2
  exit /b 1
)

echo.
echo ================================================
echo   3/6  road-network independent check
echo ================================================
"%NODE%" tests\verify-roadnet.cjs "tests\_cpp-engine.json"
if errorlevel 1 (
  echo [tests] FAILED at layer 3
  exit /b 1
)

echo.
echo ================================================
echo   4/6  end-to-end UI (headless Edge, demo data)
echo ================================================
start "Campus Bus C++ Server" /MIN "bin\campus_bus.exe" --port 8799 --no-browser
powershell -NoProfile -Command "for($i=0;$i -lt 40;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8799/api/health' -TimeoutSec 1; if($r.StatusCode -eq 200){exit 0}}catch{}; Start-Sleep -Milliseconds 250}; exit 1"
if errorlevel 1 (
  echo [tests] server did not start on port 8799
  exit /b 1
)
"%NODE%" tests\verify-ui.cjs
set "RC=%ERRORLEVEL%"
taskkill /IM campus_bus.exe /F >nul 2>nul
if not "%RC%"=="0" (
  echo [tests] FAILED at layer 4
  goto :finish
)

echo.
echo ================================================
echo   5/6  data-mode smoke (--data real campus)
echo ================================================
taskkill /IM campus_bus.exe /F >nul 2>nul
"%NODE%" tests\verify-data-mode.cjs
set "RC=%ERRORLEVEL%"
taskkill /IM campus_bus.exe /F >nul 2>nul
if not "%RC%"=="0" (
  echo [tests] FAILED at layer 5
  goto :finish
)

echo.
echo ================================================
echo   6/6  offline single-file web page (file://)
echo ================================================
if not exist "web\campus-bus-offline.html" (
  echo [tests] web\campus-bus-offline.html not found. Run: node tools\build-offline.cjs
  set "RC=1"
  goto :finish
)
"%NODE%" tests\verify-offline.cjs
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [tests] FAILED at layer 6
  goto :finish
)

:finish
echo.
if "%RC%"=="0" (
  echo [tests] ALL LAYERS PASSED
) else (
  echo [tests] FAILED
)
exit /b %RC%
