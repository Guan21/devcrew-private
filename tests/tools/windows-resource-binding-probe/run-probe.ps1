param([string]$RunName = ('run-' + [guid]::NewGuid().ToString('N')))
$ErrorActionPreference = 'Stop'
if ($RunName -notmatch '^run-[a-zA-Z0-9-]+$') { throw 'Invalid run name' }
$env:ORCA_BACKGROUND_LAUNCH = '1'
$taskRoot = 'E:\AgentData\Codex\task-work\phase2-native-20261126'
$runRoot = Join-Path $taskRoot $RunName
if (Test-Path -LiteralPath $runRoot) { throw 'Never overwrite retained experiment output' }
New-Item -ItemType Directory -Path $runRoot | Out-Null
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$installation) { throw 'MSVC toolchain unavailable; do not install or elevate' }
$msvc = Get-ChildItem (Join-Path $installation 'VC\Tools\MSVC') -Directory | Sort-Object Name -Descending | Select-Object -First 1
$sdk = 'C:\Program Files (x86)\Windows Kits\10'
$sdkVersion = Get-ChildItem "$sdk\Include" -Directory | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty Name
$compiler = Join-Path $msvc.FullName 'bin\Hostx64\x64\cl.exe'
$env:INCLUDE = "$($msvc.FullName)\include;$sdk\Include\$sdkVersion\ucrt;$sdk\Include\$sdkVersion\shared;$sdk\Include\$sdkVersion\um"
$env:LIB = "$($msvc.FullName)\lib\x64;$sdk\Lib\$sdkVersion\ucrt\x64;$sdk\Lib\$sdkVersion\um\x64"
$binary = Join-Path $taskRoot ($RunName + '.exe')
$source = Join-Path $PSScriptRoot 'native-resource-probe.cpp'
$nodeProbe = Join-Path $PSScriptRoot 'node-pty-cwd-probe.cjs'
$arguments = @('/nologo', '/std:c++17', '/EHsc', '/W4', '/WX', '/MT', "/Fe:$binary", "/Fo:$taskRoot\$RunName.obj", $source, '/link', 'kernel32.lib')
& $compiler @arguments *> (Join-Path $runRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw "Compilation failed: $LASTEXITCODE" }
$node = (Get-Command node.exe).Source
$ptyPackage = & $node -p "require.resolve('node-pty/package.json')" 2>&1
if ($LASTEXITCODE -ne 0) { throw 'Existing node-pty unavailable; no shared rebuild allowed' }
$ptyRoot = Split-Path $ptyPackage
$nativeFiles = Get-ChildItem (Join-Path $ptyRoot 'build\Release') -Recurse -File | Where-Object { $_.Extension -in '.node', '.dll', '.exe' }
$hashPaths = @($source, $nodeProbe, $binary, $compiler, $node, (Join-Path $repoRoot 'config\patches\node-pty@1.1.0.patch'), (Join-Path $ptyRoot 'src\win\conpty.cc')) + @($nativeFiles.FullName)
$windows = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$manifest = [ordered]@{
    sourceHead = (& git -C $repoRoot rev-parse HEAD)
    sourceTree = (& git -C $repoRoot rev-parse 'HEAD^{tree}')
    sourceStatus = @(& git -C $repoRoot status --short)
    sourceBlob = (& git -C $repoRoot hash-object $source)
    scriptBlob = (& git -C $repoRoot hash-object $nodeProbe)
    windows = "$($windows.CurrentBuild).$($windows.UBR)"
    fileSystem = (Get-Volume -DriveLetter E).FileSystem
    token = @(& whoami /groups | Select-String 'S-1-16') | ForEach-Object { $_.Line.Trim() }
    compiler = $compiler
    sdk = $sdkVersion
    compileArguments = $arguments
    node = (& $node -p "JSON.stringify({version:process.version,abi:process.versions.modules})")
    nodePtyPackage = $ptyPackage
    hashes = @(Get-FileHash -LiteralPath $hashPaths -Algorithm SHA256 | Select-Object Path, Hash)
    runRoot = $runRoot
}
$manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $runRoot 'manifest.json') -Encoding UTF8
New-Item -ItemType Directory -Path "$runRoot\alias-target\child" -Force | Out-Null
New-Item -ItemType Junction -Path "$runRoot\junction" -Target "$runRoot\alias-target" | Out-Null
& $binary $runRoot $node $nodeProbe *> (Join-Path $runRoot 'native.log')
$probeExit = $LASTEXITCODE
Write-Output "Observation process exit=$probeExit; not an acceptance verdict. Evidence: $runRoot"
Get-Content -LiteralPath (Join-Path $runRoot 'native.log')
Get-ChildItem -LiteralPath $runRoot -Filter '*.txt' | ForEach-Object { Get-Content -LiteralPath $_.FullName -Encoding Unicode }
Get-ChildItem -LiteralPath $runRoot -Filter '*.jsonl' | ForEach-Object { Get-Content -LiteralPath $_.FullName }
Get-ChildItem -LiteralPath $runRoot -Filter '*.status' | ForEach-Object { Write-Output $_.Name; Get-Content -LiteralPath $_.FullName }
Get-ChildItem -LiteralPath $runRoot -Recurse -Filter '*.relative' | ForEach-Object { Write-Output $_.FullName }
exit $probeExit
