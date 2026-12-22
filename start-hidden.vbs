Option Explicit

Dim fso, shell, baseDir, serverJs, nodeExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverJs = fso.BuildPath(baseDir, "server.js")

If fso.FileExists("C:\Program Files\nodejs\node.exe") Then
  nodeExe = "C:\Program Files\nodejs\node.exe"
Else
  nodeExe = "node.exe"
End If

shell.CurrentDirectory = baseDir
shell.Run """" & nodeExe & """ """ & serverJs & """", 0, False
