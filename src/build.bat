@echo off
rem =====================================================================
rem  Campus Bus (C++ engine) build script
rem  Requires MinGW-w64 g++ (C++17). Output: bin\campus_bus.exe
rem  Builds in an ASCII temp dir because MinGW tools may fail to write
rem  objects into non-ASCII project paths; the exe is copied back after.
rem =====================================================================
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"

set "GXX="
where g++ >nul 2>nul && set "GXX=g++"
if not defined GXX if exist "C:\mingw64\bin\g++.exe" set "GXX=C:\mingw64\bin\g++.exe"
if not defined GXX (
  echo [build] ERROR: g++ not found. Install MinGW-w64 and add it to PATH,
  echo [build]        or place it at C:\mingw64\bin\g++.exe
  exit /b 1
)
echo [build] compiler: %GXX%
"%GXX%" --version | findstr /r /c:"[0-9]\.[0-9]" >nul

set "OUT=%TEMP%\campus-bus-build"
if exist "%OUT%" rd /s /q "%OUT%" >nul 2>nul
mkdir "%OUT%" >nul 2>nul

echo [build] compiling engine + road network + server ...
"%GXX%" -std=c++17 -O2 -Wall -Wextra -I cpp -o "%OUT%\campus_bus.exe" cpp\server.cpp cpp\engine.cpp cpp\roadnet.cpp -static -lws2_32 -lshell32
if errorlevel 1 goto :fail

echo [build] compiling engine verification tool ...
"%GXX%" -std=c++17 -O2 -Wall -Wextra -I cpp -o "%OUT%\verify_cpp.exe" cpp\verify_cpp.cpp cpp\engine.cpp cpp\roadnet.cpp -static -lws2_32 -lshell32
if errorlevel 1 goto :fail

if not exist "bin" mkdir "bin" >nul 2>nul
copy /y "%OUT%\campus_bus.exe" "bin\campus_bus.exe" >nul
if errorlevel 1 goto :fail
copy /y "%OUT%\verify_cpp.exe" "bin\verify_cpp.exe" >nul
if errorlevel 1 goto :fail

echo.
echo [build] OK: bin\campus_bus.exe and bin\verify_cpp.exe
echo [build] run:   run.bat
exit /b 0

:fail
echo.
echo [build] FAILED
exit /b 1
