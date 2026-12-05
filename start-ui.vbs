Option Explicit
Dim fso, sh, base, exe, main
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
exe = base & "\node_modules\electron\dist\electron.exe"
main = base & "\desktop\main.cjs"
If Not fso.FileExists(exe) Then
  MsgBox "Electron 未安装。" & vbCrLf & "请先在 " & base & " 运行 npm install", 48, "共享记忆库"
  WScript.Quit 1
End If
sh.CurrentDirectory = base
sh.Run """" & exe & """ """ & main & """", 0, False
