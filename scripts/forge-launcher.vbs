' =============================================
' Forge 静默启动器（无命令行窗口）
' 功能：启动 PM2 服务 → 等待就绪 → 打开浏览器
' 用法：双击此文件，或创建桌面快捷方式指向它
'
' 2026-10-09 修复：原先硬编码 node 版本目录
'   "...\node\versions\22.22.2"，该目录被改名为 "22.22.2-6" 后本脚本失效。
'   现改为运行时扫描 versions 目录，取最新的 22.* 且真实存在 node.exe 的那个。
' =============================================
Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")

' 切换到项目根目录
scriptDir = FSO.GetParentFolderName(WScript.ScriptFullName)
projectDir = FSO.GetParentFolderName(scriptDir)
WshShell.CurrentDirectory = projectDir

' --- 运行时解析 node.exe（容忍版本目录改名）---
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

nodePath = ResolveNode()
If nodePath = "" Then
  MsgBox "未能定位 node.exe，请检查 WorkBuddy 运行时目录。", 48, "Forge 启动失败"
  WScript.Quit 1
End If

' --- pm2 CLI（项目本地安装优先）---
pm2Path = projectDir & "\server\node_modules\pm2\bin\pm2"
If Not FSO.FileExists(pm2Path) Then pm2Path = projectDir & "\node_modules\pm2\bin\pm2"

' 1. 检查 PM2 进程是否已在运行，不在则启动
WshShell.Run """" & nodePath & """ """ & pm2Path & """ resurrect", 0, False
WScript.Sleep 2000

' 2. 再次检查——如果 resurrect 没恢复（第一次用），则 start
WshShell.Run """" & nodePath & """ """ & pm2Path & """ start " & projectDir & "\ecosystem.config.js", 0, False
WScript.Sleep 3000

' 3. 保存进程列表（确保开机自启）
WshShell.Run """" & nodePath & """ """ & pm2Path & """ save", 0, False
WScript.Sleep 500

' 4. 打开浏览器
WshShell.Run "http://localhost:3000"
