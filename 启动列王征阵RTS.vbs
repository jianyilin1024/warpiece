' King's Battle RTS - windowless launcher
' Double-click this file to start the RTS version directly.
' No command window appears (server runs hidden, logs in server.log).
Option Explicit

Dim fso, ws, dir, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
ws.CurrentDirectory = dir
If Not fso.FolderExists(dir & "\node_modules\express") Then
    MsgBox "First run: dependencies will be installed (npm install)." & vbCrLf & _
           "This may take a few minutes - please wait.", _
           vbInformation, "King's Battle RTS"
End If
ws.Environment("PROCESS")("VBS_RUN") = "1"
code = ws.Run("cmd /c ""start_server.bat rts""", 0, True)
If code <> 0 Then
    MsgBox "RTS launch failed (error code " & code & ")." & vbCrLf & _
           "Check server.log / server_install.log for details.", _
           vbExclamation, "King's Battle RTS"
End If
