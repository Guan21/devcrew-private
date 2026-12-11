param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable hosted runner required' }
$taskRoot = [IO.Path]::GetFullPath($Root).TrimEnd('\')
$temporary = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
if (-not $taskRoot.StartsWith($temporary + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Provider root escaped RUNNER_TEMP' }
$identity = Get-Content -LiteralPath (Join-Path $taskRoot 'server-identity.json') -Raw | ConvertFrom-Json
$receipt = Get-Content -LiteralPath (Join-Path $taskRoot 'provider-ready.json') -Raw | ConvertFrom-Json
if ($receipt.ollamaPid -ne $identity.pid) { throw 'Provider receipts disagree' }
$owned = Get-Process -Id $identity.pid -ErrorAction Stop
if ($owned.StartTime.ToUniversalTime().Ticks -ne ([DateTime]$identity.startTimeUtc).ToUniversalTime().Ticks -or
    -not [String]::Equals($owned.Path, $identity.image, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Provider PID, creation time or image changed; refusing outage injection'
}
Stop-Process -InputObject $owned -ErrorAction Stop
if (-not $owned.WaitForExit(10000)) { throw 'Exact provider process did not exit' }
[pscustomobject]@{ status='PASS'; method='Stopped exact retained real Ollama process'; pid=$identity.pid; creationTimeUtc=$identity.startTimeUtc; image=$identity.image; utc=[DateTime]::UtcNow.ToString('o') } |
  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskRoot 'intentional-provider-outage.json') -Encoding utf8
