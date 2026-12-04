' ===================================================================
'  Forge - detached starter
'  Starts the PM2 daemon + forge app OUTSIDE of any console session,
'  so the processes survive after the launching shell exits.
'
'  Why this file exists:
'    In this environment every process spawned by a tool-invoked shell
'    is killed when that shell's command finishes. PM2's daemon and the
'    forge server were therefore dying a few seconds after each `pm2`
'    call. Launching via WScript.Shell with window mode 0 detaches the
'    child from the launching session.
'
'  Robustness:
'    - node.exe is discovered by scanning the versions dir (no hardcoded
'      version suffix such as 22.22.2-6, which can change).
'    - pm2 is loaded from the project's local node_modules.
' ===================================================================
Option Explicit

Dim fso, shell, nodeExe, pm2Bin, base, versions, f, d
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

' --- locate node.exe (prefer the highest 22.x, tolerate suffix changes) ---
nodeExe = ""
base = "C:\Users\chenxu\.workbuddy\binaries\node\versions"
If fso.FolderExists(base) Then
  Set versions = fso.GetFolder(base).SubFolders
  Dim bestName, bestPath
  bestName = ""
  bestPath = ""
  For Each d In versions
    If Left(d.Name, 3) = "22." Then
      If fso.FileExists(d.Path & "\node.exe") Then
        If d.Name > bestName Then
          bestName = d.Name
          bestPath = d.Path & "\node.exe"
        End If
      End If
    End If
  Next
  nodeExe = bestPath
End If

If nodeExe = "" Then
  ' fallback: whatever node is on PATH
  nodeExe = "node.exe"
End If

' --- locate pm2 CLI in the project ---
pm2Bin = "D:\HPM\server\node_modules\pm2\bin\pm2"
If Not fso.FileExists(pm2Bin) Then
  pm2Bin = "D:\HPM\node_modules\pm2\bin\pm2"
End If

Dim logDir, cmd, rc, i
logDir = "D:\HPM\scripts"

' Run a command and wait; window mode 0 = hidden
Function RunWait(c)
  RunWait = shell.Run(c, 0, True)
End Function

' 1) resurrect from dump if possible
rc = RunWait("cmd /c """"" & nodeExe & """ """ & pm2Bin & """ resurrect >> """ & logDir & "\pm2-boot.log"" 2>&1""")

' give the daemon a moment to bind its RPC pipe
WScript.Sleep 4000

' 2) ensure the app is up (idempotent: warns if already running)
rc = RunWait("cmd /c ""cd /d D:\HPM && """ & nodeExe & """ """ & pm2Bin & """ start ecosystem.config.js >> """ & logDir & "\pm2-boot.log"" 2>&1""")

WScript.Sleep 3000

' 3) persist the process list so the next boot can resurrect
rc = RunWait("cmd /c """"" & nodeExe & """ """ & pm2Bin & """ save >> """ & logDir & "\pm2-boot.log"" 2>&1""")
