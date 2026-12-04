@echo off
REM ===================================================================
REM  Resolve the Node.js executable and the PM2 CLI path.
REM
REM  Sets (in the CALLER's environment, because this file is `call`ed):
REM    NODE  - absolute path to node.exe
REM    PM2   - absolute path to the pm2 CLI entry (node script)
REM
REM  Why dynamic resolution instead of hardcoded paths:
REM    2026-10-09 the managed Node directory was renamed
REM    "...\node\versions\22.22.2" -> "...\node\versions\22.22.2-6".
REM    Every script with a hardcoded path then failed with
REM    "系统找不到指定的路径" and the watchdog could no longer
REM    recover the server. Resolving at runtime makes that impossible.
REM ===================================================================

set "NODE="
set "PM2="

set "VERBASE=C:\Users\chenxu\.workbuddy\binaries\node\versions"
set "PM2BASE=D:\HPM\server\node_modules\pm2\bin\pm2"

REM --- pick the newest 22.* directory that actually contains node.exe ---
if exist "%VERBASE%" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%VERBASE%" 2^>nul') do (
    if not defined NODE (
      if exist "%VERBASE%\%%D\node.exe" (
        set "NODE=%VERBASE%\%%D\node.exe"
      )
    )
  )
)

REM --- fall back to any node on PATH ---
if not defined NODE (
  for %%P in (node.exe) do set "NODE=%%~$PATH:P"
)

REM --- locate the pm2 CLI entry point ---
if not exist "%PM2BASE%" (
  set "PM2BASE=D:\HPM\node_modules\pm2\bin\pm2"
)
if exist "%PM2BASE%" set "PM2=%PM2BASE%"

exit /b 0
