@echo off
REM ===================================================================
REM  Forge / HPM - PM2 手动恢复脚本（备用）
REM
REM  【2026-11-23 起不再是开机自启】原 HKCU\Run 自启项已删除：
REM  重启后本脚本与 Forge-Health-Watchdog 计划任务同时 resurrect，
REM  产生双 Daemon 抢管道，把恢复卡死一小时。现在重启后的恢复
REM  完全由看门狗（每 2 分钟）负责，本脚本仅保留作手动兜底。
REM ===================================================================
setlocal

call "D:\HPM\scripts\find-node.bat"
if "%NODE%"=="" exit /b 1
if "%PM2%"=="" exit /b 1

cd /d D:\HPM
"%NODE%" "%PM2%" resurrect >> "D:\HPM\scripts\pm2-boot.log" 2>&1
