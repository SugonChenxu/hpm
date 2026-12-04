' ===================================================================
'  Forge Health Watchdog - resident loop (no admin rights required)
'  Started at logon via HKCU\Run -> wscript.exe watchdog-loop.vbs
'  Checks the server every 2 minutes by invoking health-watchdog.bat
'  in a hidden window. Exits immediately if another instance runs.
' ===================================================================
Option Explicit

Dim wmi, procs, p, count
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT * FROM Win32_Process WHERE Name='wscript.exe'")
count = 0
For Each p In procs
  If InStr(LCase("" & p.CommandLine), "watchdog-loop.vbs") > 0 Then count = count + 1
Next

' more than one means a previous instance is already alive -> quit
If count > 1 Then WScript.Quit

Dim shell, fso
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

Do
  If fso.FileExists("D:\HPM\scripts\health-watchdog.bat") Then
    ' 0 = hidden window, True = wait for completion
    shell.Run """D:\HPM\scripts\health-watchdog.bat""", 0, True
  End If
  WScript.Sleep 120000   ' 2 minutes
Loop
