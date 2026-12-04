@echo off
REM ===================================================================
REM  Forge Health Watchdog
REM  Runs every 2 minutes via the Windows Scheduled Task
REM  "Forge-Health-Watchdog" -> wscript watchdog-hidden.vbs -> this file.
REM
REM  If http://127.0.0.1:3000/ is not responding:
REM    step 2 -> pm2 resurrect from the saved dump
REM    step 3 -> pm2 start ecosystem.config.js  (full fallback)
REM
REM  Log   : D:\HPM\scripts\watchdog.log   (appended ONLY on failure)
REM  Beat  : D:\HPM\scripts\watchdog.hb    (overwritten every run)
REM
REM  IMPORTANT (2026-10-09): do NOT hardcode the node version directory.
REM  It was renamed from "22.22.2" to "22.22.2-6", which silently broke
REM  every recovery path because the old absolute paths no longer existed.
REM  The paths below are now resolved at runtime by find-node.bat.
REM ===================================================================
setlocal enabledelayedexpansion

set "LOG=D:\HPM\scripts\watchdog.log"
set "HB=D:\HPM\scripts\watchdog.hb"
set "CURL=%SystemRoot%\System32\curl.exe"

REM --- resolve node.exe + pm2 CLI (tolerant of version-dir renames) ---
call "D:\HPM\scripts\find-node.bat"
if "%NODE%"=="" (
  echo [%date% %time%] FATAL cannot locate node.exe >> "%LOG%"
  echo %date% %time% probe_rc=99 >> "%HB%"
  exit /b 1
)

REM --- 1. health probe ---
"%CURL%" -s -f -o NUL --max-time 15 http://127.0.0.1:3000/
set "HC=%errorlevel%"
echo %date% %time% probe_rc=%HC% > "%HB%"
if "%HC%"=="0" exit /b 0

echo [%date% %time%] health check FAILED - attempting recovery >> "%LOG%"

REM --- 2. try pm2 resurrect from saved dump ---
"%NODE%" "%PM2%" resurrect >> "%LOG%" 2>&1
ping -n 9 127.0.0.1 >nul
"%CURL%" -s -f -o NUL --max-time 15 http://127.0.0.1:3000/
if %errorlevel%==0 (
  echo [%date% %time%] recovered via resurrect >> "%LOG%"
  exit /b 0
)

REM --- 3. fall back to full start from ecosystem config ---
echo [%date% %time%] resurrect insufficient - starting from ecosystem.config.js >> "%LOG%"
cd /d D:\HPM
"%NODE%" "%PM2%" start ecosystem.config.js >> "%LOG%" 2>&1
"%NODE%" "%PM2%" save >> "%LOG%" 2>&1
ping -n 9 127.0.0.1 >nul
"%CURL%" -s -f -o NUL --max-time 15 http://127.0.0.1:3000/
if %errorlevel%==0 (
  echo [%date% %time%] recovered via ecosystem start >> "%LOG%"
) else (
  echo [%date% %time%] RECOVERY FAILED - manual intervention needed >> "%LOG%"
)

exit /b 0
