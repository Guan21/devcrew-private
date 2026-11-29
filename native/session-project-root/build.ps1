param(
  [Parameter(Mandatory=$true)][string]$OutputDirectory,
  [Parameter(Mandatory=$true)][string]$MsvcRoot,
  [Parameter(Mandatory=$true)][string]$SdkRoot,
  [Parameter(Mandatory=$true)][string]$SdkVersion,
  [Parameter(Mandatory=$true)][string]$ElectronHeaders,
  [Parameter(Mandatory=$true)][string]$ElectronImportLibrary,
  [Parameter(Mandatory=$true)][string]$DelayLoadHook
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Preserve previous build evidence: use a new output directory' }
New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
$env:INCLUDE = "$MsvcRoot/include;$SdkRoot/Include/$SdkVersion/ucrt;$SdkRoot/Include/$SdkVersion/shared;$SdkRoot/Include/$SdkVersion/um"
$env:LIB = "$MsvcRoot/lib/x64;$SdkRoot/Lib/$SdkVersion/ucrt/x64;$SdkRoot/Lib/$SdkVersion/um/x64"
$arguments = @('/nologo', '/std:c++17', '/EHsc', '/W4', '/WX', '/MD', '/O2', '/LD', '/DNAPI_VERSION=8', '/DNODE_GYP_MODULE_NAME=session_project_root', '/DHOST_BINARY="node.exe"', "/I$ElectronHeaders", "/Fo:$OutputDirectory/", "$PSScriptRoot/session-project-root.cc", $DelayLoadHook, '/link', "/OUT:$OutputDirectory/session-project-root.node", "/IMPLIB:$OutputDirectory/session-project-root.lib", '/DELAYLOAD:node.exe', $ElectronImportLibrary, 'delayimp.lib')
$arguments | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $OutputDirectory 'compile-arguments.json')
& "$MsvcRoot/bin/Hostx64/x64/cl.exe" @arguments
exit $LASTEXITCODE
