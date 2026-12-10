@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "NODE="

rem 1) system PATH
where node >nul 2>nul
if not errorlevel 1 set "NODE=node"

rem 2) common install locations
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE if exist "%APPDATA%\npm\node.exe" set "NODE=%APPDATA%\npm\node.exe"

rem 3) node bundled with WorkBuddy (this bat lives in that environment)
if not defined NODE (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%D\node.exe" set "NODE=%%D\node.exe"
  )
)

rem 4) portable copies on other drives
if not defined NODE (
  for /d %%D in ("E:\Apps\nodejs\*") do (
    if exist "%%D\node.exe" set "NODE=%%D\node.exe"
  )
)

if not defined NODE (
  echo.
  echo [INFO] Node.js not found - opening the offline page instead.
  echo        Drag save.json into the page to load your save.
  echo        For auto-load from the browser profile, install Node.js ^(nodejs.org^).
  echo.
  start "" "%~dp0site\index.html"
  exit /b 0
)

echo [PCG-Sim] node: %NODE%
"%NODE%" tools\serve.js %*
