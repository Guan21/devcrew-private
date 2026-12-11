import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

const source = fileURLToPath(new URL('./stop-provider.ps1', import.meta.url)).replaceAll("'", "''")

for (const scenario of [
  'json-date',
  'string-date',
  'different-tick',
  'different-image',
  'invalid-date'
]) {
  test(`provider identity guard: ${scenario}`, { skip: process.platform !== 'win32' }, () => {
    const script = `
      $ErrorActionPreference = 'Stop'
      $tokens = $null; $parseErrors = $null
      $ast = [Management.Automation.Language.Parser]::ParseFile('${source}', [ref]$tokens, [ref]$parseErrors)
      if ($parseErrors.Count) { throw 'Production script did not parse' }
      $checks = @($ast.FindAll({ param($node)
        $node -is [Management.Automation.Language.IfStatementAst] -and
        $node.Extent.Text.Contains('Provider PID, creation time or image changed; refusing outage injection')
      }, $false))
      if ($checks.Count -ne 1) { throw 'Expected one production identity refusal guard' }
      $commands = @($checks[0].FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $false))
      if ($commands.Count) { throw 'Identity guard unexpectedly invokes a command' }
      $check = [scriptblock]::Create($checks[0].Extent.Text)
      $owned = Get-Process -Id $PID
      $identity = [pscustomobject]@{ pid=$owned.Id; image=$owned.Path; startTimeUtc=$owned.StartTime.ToUniversalTime().ToString('o') }
      $scenario = '${scenario}'
      if ($scenario -eq 'json-date') { $identity = $identity | ConvertTo-Json -Compress | ConvertFrom-Json }
      if ($scenario -eq 'different-tick') { $identity.startTimeUtc = $owned.StartTime.ToUniversalTime().AddTicks(1).ToString('o') }
      if ($scenario -eq 'different-image') { $identity.image = $identity.image + '.different' }
      if ($scenario -eq 'invalid-date') { $identity.startTimeUtc = 'not-a-timestamp' }
      $accepted = $false
      try { & $check; $accepted = $true } catch { }
      @{ accepted=$accepted; decodedType=$identity.startTimeUtc.GetType().FullName } | ConvertTo-Json -Compress
    `
    const result = spawnSync(
      process.env.ORCA_POWERSHELL_BIN ?? 'pwsh',
      ['-NoProfile', '-Command', script],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
      }
    )
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0, result.stderr)
    const reply = JSON.parse(result.stdout)
    assert.equal(reply.accepted, ['json-date', 'string-date'].includes(scenario))
  })
}
