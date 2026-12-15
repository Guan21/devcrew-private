import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { realpathSync, readFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { inspectDialog, checkText } from './harness-dialog.mjs'

const env = process.env
if (
  process.platform !== 'win32' ||
  env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
  env.GITHUB_ACTIONS !== 'true' ||
  env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
  env.RUNNER_ENVIRONMENT !== 'github-hosted'
) {
  throw new Error('CI only')
}
const product = createRequire(resolve('p/package.json'))
const { spawnProcess, runProcess } = product('./out/shared/child-process/run-process.js')
const native = product(resolve('w/acceptance-win-ui/build/Release/native_dialogs.node'))
const electron = realpathSync.native(product('electron'))
const scope = {
  run: 'run_1234aabbccdd',
  worktree: 'identity:wt2:local:12121212-1111-1111-1111-111111111111',
  digest: '0123456789abcdef'.repeat(4),
  executionDigest: '1234567890abcdef'.repeat(4)
}
const clean = { ...env, QA_SAMPLE: JSON.stringify(scope) }
for (const key of Object.keys(clean)) {
  if (/^(GITHUB_|ACTIONS_|GH_TOKEN|DEBUG|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)/i.test(key)) {
    delete clean[key]
  }
}
const child = spawnProcess({
  program: electron,
  args: [
    resolve('v/acceptance-runner/dialog-sample.cjs'),
    '--lang=en-US',
    `--user-data-dir=${join(env.RUNNER_TEMP, 'synthetic-dialog')}`
  ],
  env: clean,
  cwd: env.RUNNER_TEMP
})
child.stdout.resume()
child.stderr.resume()
const finish = once(child, 'exit')
await delay(600)
const target = native.bind(child.pid, child.pid, electron)
const old = readFileSync(new URL('./harness-dialog.mjs', import.meta.url), 'utf8')
  .split(`const readDialog = String.raw${String.fromCharCode(96)}`)[1]
  .split(String.fromCharCode(96))[0]
const verbose =
  old.split('$names=@(')[0] +
  String.raw`
$rows=@(foreach($item in $items){
 if($item.Current.ProcessId -ne [int]$env:QA_PID){exit 11}
 [pscustomobject]@{kind=$item.Current.ControlType.ProgrammaticName;name=$item.Current.Name;help=$item.Current.HelpText}
})
ConvertTo-Json -InputObject $rows -Compress
`
function flags(names) {
  const text = names.join('\n')
  return {
    exact: checkText(names, scope, 'Start'),
    question: text.includes('Start this workflow?'),
    run: text.includes(scope.run),
    identity: text.includes(scope.worktree),
    manifest: text.includes(scope.digest),
    execution: text.includes(scope.executionDigest),
    chars: text.length,
    lines: text.split('\n').length
  }
}
const { SystemRoot, TEMP, TMP } = env
let dialog
for (let i = 0; i < 100 && !dialog; i++) {
  await delay(125)
  dialog = inspectDialog(native.list(target), child.pid, 'Start')
}
if (!dialog) {
  throw new Error('Owned test dialog missing')
}
console.log('Win32', JSON.stringify(flags(dialog.text)))
let exact = false
for (const [method, script, apartment] of [
  ['environment', verbose, '-MTA'],
  ['all', verbose, '-STA'],
  ['original', old, '-STA']
]) {
  const traced = script
    .replace('$root=', "Write-Output 'QA_ASSEMBLY';$root=")
    .replace('if ($root.Current', "Write-Output 'QA_HANDLE';if ($root.Current")
    .replace('$items=', "Write-Output 'QA_IDENTITY';$items=")
    .replace('if($items.Count', "Write-Output 'QA_ITEMS';if($items.Count")
  const result = await runProcess({
    program: join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', apartment, '-Command', traced],
    cwd: env.RUNNER_TEMP,
    env: {
      ...(method !== 'original' ? clean : {}),
      SystemRoot,
      TEMP,
      TMP,
      QA_PID: String(child.pid),
      QA_HWND: String(dialog.hwnd)
    },
    timeoutMs: 20000
  })
  const data = {
    code: result.code,
    timedOut: result.timedOut,
    error: result.stderr.length,
    steps: result.stdout.match(/QA_(?:ASSEMBLY|HANDLE|IDENTITY|ITEMS)/g)
  }
  try {
    const rows = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
    const names = method === 'original' ? rows : rows.map((row) => row.name)
    data.fields = flags(names)
    if (data.fields.exact && result.code === 0) {
      exact = true
    }
    data.lengths = names.map((n) => n.length).slice(0, 20)
    if (method !== 'original') {
      data.types = rows
        .map((row) => String(row.kind).replace(/^ControlType\./, ''))
        .filter((t) => /^[a-zA-Z]{1,32}$/.test(t))
        .slice(0, 20)
      data.help = flags(rows.map((row) => row.help))
    }
  } catch {
    data.invalid = true
  }
  console.log(method, JSON.stringify(data))
}
const last = inspectDialog(native.list(target), child.pid, 'Cancel')
if (last?.hwnd !== dialog.hwnd || native.confirm(target, 'DevCrew Harness', 'Cancel') !== true) {
  throw new Error('Cancel not verified')
}
const [exit] = await finish
if (exit !== 0) {
  throw new Error('Unexpected exit')
}
console.log('SYNTHETIC_CANCEL_PASS')
if (!exact) {
  throw new Error('No full prompt was verified')
}
