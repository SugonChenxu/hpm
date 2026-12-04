' ===================================================================
'  Forge Health Watchdog - hidden one-shot runner
'  Action of the Windows Scheduled Task "Forge-Health-Watchdog"
'  (repeats every 2 minutes), and also called by watchdog-loop.vbs.
'
'  Runs health-watchdog.bat in a fully hidden window and waits for it,
'  so the scheduled task never flashes a console window.
' ===================================================================
Option Explicit

Dim shell
Set shell = CreateObject("WScript.Shell")

If CreateObject("Scripting.FileSystemObject").FileExists("D:\HPM\scripts\health-watchdog.bat") Then
  ' 0 = hidden window, True = wait for the batch to finish
  shell.Run """D:\HPM\scripts\health-watchdog.bat""", 0, True
End If
