param([string]$Root)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64') {
  throw 'This provisioning script runs only on disposable GitHub-hosted Windows X64 runners.'
}
if (-not $env:RUNNER_TEMP) { throw 'RUNNER_TEMP is required' }
$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
if (-not $Root) { $Root = Join-Path $runnerTemp ('devcrew-acceptance-provider-' + $env:GITHUB_RUN_ID + '-' + $env:GITHUB_RUN_ATTEMPT) }
$Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
if (-not $Root.StartsWith($runnerTemp + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Provider root must be a child of RUNNER_TEMP' }
if (Test-Path -LiteralPath $Root) { throw 'Refuse to overwrite an existing provider attempt' }
$actualHome = [Environment]::GetFolderPath('UserProfile')
if (-not $actualHome -or $actualHome -ne $env:USERPROFILE) { throw 'Actual profile and USERPROFILE disagree' }
$codexHome = Join-Path $actualHome '.codex'
if (Test-Path -LiteralPath $codexHome) { throw 'Refuse to reuse or inspect an existing Codex home or credentials' }
if ((Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue)) { throw 'Ollama port already has an owner' }
$pins = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'provider-pins.json') -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Path $Root | Out-Null
$downloads = Join-Path $Root 'downloads'
$bin = Join-Path $Root 'bin'
$engine = Join-Path $Root 'engine'
$models = Join-Path $Root 'models'
New-Item -ItemType Directory -Path $downloads,$bin,$engine,$models | Out-Null
$evidence = [Collections.Generic.List[object]]::new()
function Receive-PinnedFile([string]$Url, [string]$Path, [string]$Sha256, [long]$Bytes) {
  if (-not $Url.StartsWith('https://github.com/') -and -not $Url.StartsWith('https://registry.ollama.ai/')) { throw 'Unapproved provider asset origin' }
  $directory = [IO.Path]::GetDirectoryName($Path)
  [IO.Directory]::CreateDirectory($directory) | Out-Null
  Invoke-WebRequest -Uri $Url -OutFile $Path -MaximumRedirection 8
  $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  $length = (Get-Item -LiteralPath $Path).Length
  if ($actual -ne $Sha256 -or $length -ne $Bytes) { throw "Provider asset fingerprint mismatch: $Path" }
  $evidence.Add([pscustomobject]@{ url=$Url; file=$Path; bytes=$length; sha256=$actual })
  $evidence[$evidence.Count - 1] | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $Root 'download-fingerprints.jsonl') -Encoding utf8
}
$codex = Join-Path $bin 'codex.exe'
Receive-PinnedFile $pins.codex.url $codex $pins.codex.sha256 $pins.codex.bytes
$signature = Get-AuthenticodeSignature -LiteralPath $codex
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'OpenAI') { throw 'Codex publisher signature unavailable or unexpected' }
$zipPath = Join-Path $downloads 'ollama-windows-amd64.zip'
Receive-PinnedFile $pins.ollama.url $zipPath $pins.ollama.sha256 $pins.ollama.bytes
$zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  foreach ($entry in $zip.Entries) {
    if ($entry.FullName.EndsWith('/') -or $entry.FullName -match '^lib/ollama/(cuda_v12|cuda_v13|vulkan)/') { continue }
    $target = [IO.Path]::GetFullPath((Join-Path $engine $entry.FullName))
    if (-not $target.StartsWith($engine + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe engine archive entry' }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    $sourceStream = $entry.Open()
    $destinationStream = [IO.File]::Create($target)
    try { $sourceStream.CopyTo($destinationStream) } finally { $destinationStream.Dispose(); $sourceStream.Dispose() }
  }
} finally { $zip.Dispose() }
$ollama = Join-Path $engine 'ollama.exe'
if ((Get-FileHash -LiteralPath $ollama -Algorithm SHA256).Hash.ToLowerInvariant() -ne $pins.ollama.executableSha256) { throw 'Ollama ZIP member mismatch' }
$modelManifest = Join-Path $models 'manifests/registry.ollama.ai/library/qwen3/0.6b-q4_K_M'
Receive-PinnedFile $pins.model.url $modelManifest $pins.model.sha256 $pins.model.bytes
foreach ($blob in $pins.model.blobs) {
  Receive-PinnedFile ('https://registry.ollama.ai/v2/library/qwen3/blobs/sha256:' + $blob.sha256) (Join-Path $models ('blobs/sha256-' + $blob.sha256)) $blob.sha256 $blob.bytes
}
New-Item -ItemType Directory -Path $codexHome | Out-Null
$config = @'
model = "qwen3:0.6b-q4_K_M"
model_provider = "acceptance_local_ollama"
model_context_window = 6144
web_search = "disabled"
approval_policy = "never"
sandbox_mode = "read-only"
notify = []

[features]
shell_tool = false
hooks = false
plugins = false
plugin_hooks = false
apps = false
multi_agent = false
multi_agent_v2 = false

[model_providers.acceptance_local_ollama]
name = "Local Ollama (installed UI acceptance)"
base_url = "http://127.0.0.1:11434/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
'@
[IO.File]::WriteAllText((Join-Path $codexHome 'config.toml'), $config, [Text.UTF8Encoding]::new($false))
$env:PATH = $bin + ';' + $env:PATH
$env:CODEX_HOME = $codexHome
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_MODELS = $models
$env:OLLAMA_KEEP_ALIVE = '30m'
$env:OLLAMA_LOAD_TIMEOUT = '10m'
$env:OLLAMA_NUM_PARALLEL = '1'
$env:OLLAMA_MAX_LOADED_MODELS = '1'
$env:OLLAMA_CONTEXT_LENGTH = '6144'
$env:ORCA_BACKGROUND_LAUNCH = '1'
$server = Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Root 'ollama.stdout.log') -RedirectStandardError (Join-Path $Root 'ollama.stderr.log')
[pscustomobject]@{ pid=$server.Id; startTimeUtc=$server.StartTime.ToUniversalTime().ToString('o'); image=$ollama } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Root 'server-identity.json') -Encoding utf8
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  if ($server.HasExited) { throw 'Ollama exited before readiness' }
  try {
    $version = Invoke-RestMethod 'http://127.0.0.1:11434/api/version' -TimeoutSec 2
    if ($version.version -ne $pins.ollama.version) { throw 'Wrong engine version' }
    $ready = $true
    break
  } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $ready) { throw 'Ollama did not become ready' }
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort 11434)
if (-not $listeners.Count -or @($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -ne $server.Id }).Count) { throw 'Unexpected Ollama listener owner or non-loopback bind' }
$warmBody = @{ model=$pins.model.name; prompt='Reply READY. /no_think'; stream=$false; think=$false; keep_alive='30m'; options=@{ num_predict=16; num_ctx=6144; temperature=0 } } | ConvertTo-Json -Depth 4 -Compress
$warm = Invoke-RestMethod 'http://127.0.0.1:11434/api/generate' -Method Post -ContentType 'application/json' -Body $warmBody -TimeoutSec 600
$warm | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Root 'warm-real-model.json') -Encoding utf8
if ($warm.done -ne $true -or $warm.eval_count -lt 1) { throw 'Real model warmup did not finish with generated tokens' }
$evidence | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Root 'download-fingerprints.json') -Encoding utf8
$receipt = [ordered]@{
  schemaVersion=1; providerProvisioning='PASS'; modelWarmup='PASS'; nativeInstalledAcceptance='NOT_RUN';
  root=$Root; bin=$bin; codexHome=$codexHome; models=$models; ollamaPid=$server.Id;
  codexVersionExpected=$pins.codex.version; codexSha256=$pins.codex.sha256;
  codexSignatureStatus=[string]$signature.Status; codexSigner=$signature.SignerCertificate.Subject;
  ollamaVersion=$version.version; model=$pins.model.name; manifestSha256=$pins.model.sha256;
  sourceBaseline=$pins.productBaseline; baselineWindowsAccountStatus=$pins.baselineWindowsAccountStatus;
  accountSetup='Normal system-default ~/.codex config only; no managed account records, login, auth or product database writes';
  utc=[DateTime]::UtcNow.ToString('o')
}
$receipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Root 'provider-ready.json') -Encoding utf8
if ($env:GITHUB_PATH) { Add-Content -LiteralPath $env:GITHUB_PATH -Value $bin }
if ($env:GITHUB_ENV) {
  Add-Content -LiteralPath $env:GITHUB_ENV -Value ('CODEX_HOME=' + $codexHome)
  Add-Content -LiteralPath $env:GITHUB_ENV -Value ('DEV_CREW_ACCEPTANCE_PROVIDER_ROOT=' + $Root)
  Add-Content -LiteralPath $env:GITHUB_ENV -Value 'ORCA_BACKGROUND_LAUNCH=1'
}
$receipt | ConvertTo-Json -Depth 5
