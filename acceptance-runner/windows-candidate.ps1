$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'beta-transition'
$destination = Join-Path $root 'installed'
$driver = 'v/acceptance-runner/beta-upgrade.mjs'
if ($env:CANDIDATE_FROM -ne 'beta5' -or $env:TARGET -ne 'windows-x64') { throw 'Invalid candidate target' }
if ((git -C p rev-parse HEAD) -ne $env:ORCA_BUILD_COMMIT -or
    (git -C p rev-parse 'HEAD^{tree}') -ne $env:PRODUCT_TREE -or
    (git -C v rev-parse HEAD) -ne $env:GITHUB_SHA) { throw 'Checkout identity mismatch' }
$lifecycle = Get-Content -Raw -LiteralPath (Join-Path $env:RUNNER_TEMP 'beta-lifecycle.json') | ConvertFrom-Json
if ($lifecycle.status -ne 'PASS' -or $lifecycle.stages.removal -ne 'PASS' -or
    $lifecycle.productSha -ne $env:ORCA_BUILD_COMMIT -or $lifecycle.productTree -ne $env:PRODUCT_TREE -or
    $lifecycle.harnessSha -ne $env:GITHUB_SHA -or $lifecycle.runId -ne $env:GITHUB_RUN_ID -or
    $lifecycle.runAttempt -ne $env:GITHUB_RUN_ATTEMPT) { throw 'Windows lifecycle prerequisite failed' }

New-Item -ItemType Directory -Path $root | Out-Null
Set-Content -LiteralPath (Join-Path $root 'upgrade.json') -Encoding utf8 -Value '{"kind":"candidate-upgrade","status":"FAIL","errorCategory":"preparation"}'
$versions = @(node $driver candidate-plan)
if ($LASTEXITCODE -ne 0 -or $versions.Count -ne 2 -or
    $versions[0] -ne '1.4.197-beta.5' -or $versions[1] -ne '1.4.197-beta.6') { throw 'Candidate plan failed' }
$previous = $versions[0]
$url = "https://github.com/Guan21/devcrew-private/releases/download/v$previous/DevCrew-Beta-$previous-windows-x64.exe"
curl.exe --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 150 --retry 2 -o "$root/$previous.exe" $url
if ($LASTEXITCODE -ne 0) { throw 'Previous installer download failed' }
node $driver candidate-verify
if ($LASTEXITCODE -ne 0) { throw 'Installer verification failed' }
if (Test-Path -LiteralPath $destination) { throw 'Expected a fresh installation path' }
foreach ($phase in 'previous','replacement','reopen') {
  if ($phase -ne 'reopen') {
    $version = if ($phase -eq 'previous') { $versions[0] } else { $versions[1] }
    $program = Join-Path $root "$version.exe"
    $result = Start-Process -WindowStyle Hidden -FilePath $program -ArgumentList '/S',"/D=$destination" -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw "Silent install failed during $phase" }
  }
  node $driver "candidate-$phase" *> "$root/$phase.log"
  if ($LASTEXITCODE -ne 0) { throw "Profile verification failed during $phase" }
}
