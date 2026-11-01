Option Explicit

Function QuotePath(value)
  If InStr(value, Chr(34)) > 0 Or InStr(value, "%") > 0 Or InStr(value, vbCr) > 0 Or InStr(value, vbLf) > 0 Or Right(value, 1) = "\" Then
    WScript.Quit 2
  End If
  QuotePath = Chr(34) & value & Chr(34)
End Function

Dim args, command, shell, status, sha, pattern
Set args = WScript.Arguments
If args.Count <> 3 Then WScript.Quit 2
sha = CStr(args(2))
Set pattern = New RegExp
pattern.Pattern = "^[0-9a-f]{40}$"
If Not pattern.Test(sha) Then WScript.Quit 2
command = QuotePath(CStr(args(0))) & " " & QuotePath(CStr(args(1))) & " --foreground --expected-sha " & sha
Set shell = CreateObject("WScript.Shell")
' Keep the scheduler attached to the checked bootstrap without opening a console.
status = shell.Run(command, 0, True)
WScript.Quit status
