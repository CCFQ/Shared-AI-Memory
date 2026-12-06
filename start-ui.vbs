Option Explicit
Dim fso, sh, base, exe, main
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
exe = base & "\node_modules\electron\dist\electron.exe"
main = base & "\desktop\main.cjs"
If Not fso.FileExists(exe) Then
  MsgBox "Electron is not installed." & vbCrLf & "Run npm install in: " & base, 48, "Shared AI Memory"
  WScript.Quit 1
End If
sh.CurrentDirectory = base
sh.Run """" & exe & """ """ & main & """ --panel", 1, False
