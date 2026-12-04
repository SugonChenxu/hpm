' PM2 开机自启脚本
' 通过 Windows 任务计划程序在用户登录时运行
' 隐藏窗口执行 pm2 resurrect，恢复保存的进程列表
'
' 2026-10-09 修复：原先硬编码 node 版本目录
'   "...\node\versions\22.22.2"，该目录被改名为 "22.22.2-6" 后本脚本失效。
'   现改为运行时扫描 versions 目录解析路径。
'
' 注意：本项目开机自启的正式通道是 HKCU\Run -> pm2-resurrect.bat，
'       本脚本保留作备用（例如手动注册为计划任务时使用）。

Set FSO = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")

' --- 运行时解析 node.exe ---
Function ResolveNode()
  Dim base, best, d
  ResolveNode = ""
  base = "C:\Users\chenxu\.workbuddy\binaries\node\versions"
  If Not FSO.FolderExists(base) Then Exit Function
  best = ""
  For Each d In FSO.GetFolder(base).SubFolders
    If Left(d.Name, 3) = "22." Then
      If FSO.FileExists(d.Path & "\node.exe") Then
        If d.Name > best Then best = d.Name
      End If
    End If
  Next
  If best <> "" Then ResolveNode = base & "\" & best & "\node.exe"
End Function

NODE_EXE = ResolveNode()
PM2_BIN  = "D:\HPM\server\node_modules\pm2\bin\pm2"
If Not FSO.FileExists(PM2_BIN) Then PM2_BIN = "D:\HPM\node_modules\pm2\bin\pm2"

If NODE_EXE = "" Then WScript.Quit 1

' 等待 15 秒让网络/系统就绪
WScript.Sleep 15000

' 隐藏窗口运行 pm2 resurrect（恢复 pm2 save 保存的进程列表）
' 参数 0 = 隐藏窗口, False = 不等待完成
WshShell.Run """" & NODE_EXE & """ """ & PM2_BIN & """ resurrect", 0, False

Set WshShell = Nothing
Set FSO = Nothing
