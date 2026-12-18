param([string]$RunName = ('run-' + [guid]::NewGuid().ToString('N')))
$ErrorActionPreference = 'Stop'
if ($RunName -notmatch '^run-[a-zA-Z0-9-]+$') { throw 'Invalid run name' }
$env:ORCA_BACKGROUND_LAUNCH = '1'
$taskRoot = 'E:\AgentData\Codex\task-work\phase2-fallback-diagnosis-20261126\barriers'
$runRoot = Join-Path $taskRoot $RunName
if (Test-Path -LiteralPath $runRoot) { throw 'Never overwrite retained evidence' }
New-Item -ItemType Directory -Path $runRoot | Out-Null
@'
Hypothesis: one host-local mutex covering epoch/eligibility check AND ResumeThread
serializes final resume against revoke. A callback for epoch 1 cannot mutate epoch 2.
Fixed matrix: current revoke and stale callback at each of after CreateProcess,
after Job assignment, immediately before final resume, and after confirmed child entry.
Current revoke before resume must yield no child entry marker and exact suspended
child cleanup. Revoke after resume removes eligibility but preserves running work;
only a later test-owned cooperative stop ends it. Stale callbacks leave epoch 2 eligible.
Each case uses a real suspended self child, real assigned kill-on-close Job, and
bounded event barriers. A separate self canary must remain live after each cleanup.
Stop at first assertion failure; no retries; exactly eight scenarios maximum.
All waits <= 15 seconds per child, canary safety timeout 30 seconds. Scope only own
retained process/job handles and fresh task-directory markers. Ordinary user, no
elevation, no product/daemon/live Source. Standalone host mechanism sample only:
does not prove real product binding, cwd identity, policy authority, Node/ConPTY
behavior, arbitrary scheduling, crash recovery, or revoke authority provenance.
'@ | Set-Content -LiteralPath (Join-Path $runRoot 'barrier-plan.md') -Encoding UTF8
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$installation) { throw 'MSVC unavailable; no install/elevation' }
$msvc = Join-Path $installation 'VC\Tools\MSVC\14.44.35207'
$sdk = 'C:\Program Files (x86)\Windows Kits\10'
$sdkVersion = '10.0.26100.0'
$compiler = Join-Path $msvc 'bin\Hostx64\x64\cl.exe'
$env:INCLUDE = "$msvc\include;$sdk\Include\$sdkVersion\ucrt;$sdk\Include\$sdkVersion\shared;$sdk\Include\$sdkVersion\um"
$env:LIB = "$msvc\lib\x64;$sdk\Lib\$sdkVersion\ucrt\x64;$sdk\Lib\$sdkVersion\um\x64"
$binary = Join-Path $runRoot 'native-resume-barriers.exe'
$source = Join-Path $PSScriptRoot 'native-resume-barriers.cpp'
$arguments = @('/nologo', '/std:c++17', '/EHsc', '/W4', '/WX', '/MT', "/Fe:$binary", "/Fo:$runRoot\native-resume-barriers.obj", $source, '/link', 'kernel32.lib')
& $compiler @arguments *> (Join-Path $runRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw "Compilation failed: $LASTEXITCODE; retained $runRoot" }
$windows = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
[ordered]@{
    head = (& git -C $repoRoot rev-parse HEAD)
    tree = (& git -C $repoRoot rev-parse 'HEAD^{tree}')
    sourceBlob = (& git -C $repoRoot hash-object $source)
    runnerBlob = (& git -C $repoRoot hash-object $PSCommandPath)
    windows = "$($windows.CurrentBuild).$($windows.UBR)"
    filesystem = (Get-Volume -DriveLetter E).FileSystem
    token = @(& whoami /groups | Select-String 'S-1-16') | ForEach-Object { $_.Line.Trim() }
    compiler = $compiler
    sdk = $sdkVersion
    compileArguments = $arguments
    command = @($binary, $runRoot)
    hashes = @(Get-FileHash -LiteralPath @($source, $PSCommandPath, $binary, $compiler) -Algorithm SHA256 | Select-Object Path, Hash)
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $runRoot 'manifest.json') -Encoding UTF8
& $binary $runRoot *> (Join-Path $runRoot 'native.log')
$probeExit = $LASTEXITCODE
$probeExit | Set-Content -LiteralPath (Join-Path $runRoot 'exit.txt')
Get-Content -LiteralPath (Join-Path $runRoot 'native.log')
Write-Output "Observation exit=$probeExit evidence=$runRoot; not product acceptance"
exit $probeExit
