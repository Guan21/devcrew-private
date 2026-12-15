import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const title = 'DevCrew Harness'
const error = (code) => Object.assign(new Error(code), { code })
const start = 'Start this workflow?'
const resume = 'Resume this workflow with a fresh allowance?'

export function inspectDialog(rows, pid, answer) {
  const roots = rows.filter((r) => r.hwnd === r.root && r.visible && r.class === '#32770')
  if (!roots.length) {
    return null
  }
  const [root] = roots
  const group = rows.filter((r) => r.root === root.hwnd && r.visible)
  const buttons = group.filter((r) => r.class === 'Button')
  const expected = ['Cancel', answer === 'Resume' ? 'Resume' : 'Start']
  if (
    !Number.isSafeInteger(root.hwnd) ||
    root.hwnd <= 0 ||
    roots.length !== 1 ||
    root.text !== title ||
    !root.enabled ||
    group.some((r) => r.pid !== pid) ||
    buttons.length !== 2 ||
    buttons.some((r) => !r.enabled) ||
    !expected.every((name) => buttons.some((r) => r.text.replaceAll('&', '') === name))
  ) {
    throw error('DIALOG_SCOPE')
  }
  return { hwnd: root.hwnd, text: group.map((r) => r.text) }
}

export function checkText(text, scope, answer) {
  const lines = new Set(text.flatMap((part) => part.split(/\r?\n/)).map((line) => line.trim()))
  const message = answer === 'Resume' ? resume : start
  const fields = {
    'Run: ': scope.run,
    'Local worktree: ': scope.worktree,
    'Workflow SHA-256: ': scope.digest,
    'Execution SHA-256: ': scope.executionDigest
  }
  return (
    lines.has(message) &&
    !lines.has(message === start ? resume : start) &&
    Object.entries(fields).every(
      ([prefix, value]) =>
        lines.has(prefix + value) &&
        ![...lines].some((line) => line.startsWith(prefix) && line !== prefix + value)
    )
  )
}

// TaskDialog can paint the body in DirectUI without exposing WM_GETTEXT.
const readDialog = String.raw`
$ErrorActionPreference='Stop'
[void][Reflection.Assembly]::LoadWithPartialName('UIAutomationClient')
[void][Reflection.Assembly]::LoadWithPartialName('UIAutomationTypes')
$root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$env:QA_HWND))
if ($root.Current.ProcessId -ne [int]$env:QA_PID -or $root.Current.Name -cne 'DevCrew Harness' -or $root.Current.ClassName -cne '#32770') { exit 1 }
$items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
if($items.Count -gt 100){exit 1}
$names=@(foreach($item in $items){
 if($item.Current.ProcessId -ne [int]$env:QA_PID){exit 1}
 if($item.Current.ControlType.ProgrammaticName -eq 'ControlType.Text'){$item.Current.Name}
})
ConvertTo-Json -InputObject $names -Compress
`

export function readerEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/^(?:GITHUB_|ACTIONS_|GH_|ORCA_|ELECTRON_|NODE_|NPM_)|TOKEN|SECRET|CREDENTIAL|PASSWORD|AUTH|KEY/i.test(
          key
        )
    )
  )
}
async function readBody(pid, hwnd, timeoutMs) {
  const { runProcess } = await import('./run-process.mjs')
  const { SystemRoot } = process.env
  const result = await runProcess(
    join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-Command', readDialog],
    {
      env: {
        ...readerEnvironment(process.env),
        ORCA_BACKGROUND_LAUNCH: '1',
        QA_PID: String(pid),
        QA_HWND: String(hwnd)
      },
      cwd: process.env.RUNNER_TEMP,
      timeoutMs
    }
  )
  if (result.exitCode !== 0 || typeof result.stdout !== 'string' || result.stdout.length > 32768) {
    throw error('DIALOG_BODY')
  }
  const text = JSON.parse(result.stdout)
  if (!Array.isArray(text) || !text.every((s) => typeof s === 'string')) {
    throw error('DIALOG_BODY')
  }
  return text
}

export async function respond({ native, target, answer, ...scope }) {
  const env = process.env
  if (
    !['Cancel', 'Start', 'Resume'].includes(answer) ||
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    env.GITHUB_ACTIONS !== 'true' ||
    env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    env.RUNNER_OS !== 'Windows' ||
    env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
    env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
    env.ORCA_BACKGROUND_LAUNCH !== '1'
  ) {
    throw error('DIALOG_SCOPE')
  }
  const deadline = performance.now() + 20000
  let failure = 'DIALOG_SCOPE'
  try {
    const { pid } = native.identity(target)
    if (!Number.isSafeInteger(pid) || pid < 1) {
      throw error('DIALOG_SCOPE')
    }
    let dialog
    while (performance.now() < deadline) {
      dialog = inspectDialog(native.list(target), pid, answer)
      if (dialog) {
        break
      }
      await delay(125)
    }
    if (!dialog) {
      failure = 'DIALOG_TIMEOUT'
      throw error(failure)
    }
    let accessible = []
    if (answer !== 'Cancel') {
      failure = 'DIALOG_BODY'
      if (
        !/^run_[\w-]{1,120}$/.test(scope.run) ||
        !/^identity:wt2:local:[\w-]{1,128}$/.test(scope.worktree) ||
        ![scope.digest, scope.executionDigest].every(
          (d) => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d)
        )
      ) {
        throw error(failure)
      }
      if (!checkText(dialog.text, scope, answer)) {
        const left = Math.min(10000, Math.floor(deadline - performance.now()))
        if (left < 1) {
          throw error(failure)
        }
        accessible = await readBody(pid, dialog.hwnd, left)
        if (!checkText([...dialog.text, ...accessible], scope, answer)) {
          throw error(failure)
        }
      }
    }
    failure = 'DIALOG_SCOPE'
    const latest = inspectDialog(native.list(target), pid, answer)
    const recognition = native.recognize(target, title)
    if (
      latest?.hwnd !== dialog.hwnd ||
      !recognition.matched ||
      recognition.pid !== pid ||
      recognition.hwnd !== dialog.hwnd ||
      recognition.title !== title
    ) {
      throw error(failure)
    }
    if (answer !== 'Cancel' && !checkText([...latest.text, ...accessible], scope, answer)) {
      failure = 'DIALOG_BODY'
      throw error(failure)
    }
    if (performance.now() >= deadline) {
      failure = 'DIALOG_TIMEOUT'
      throw error(failure)
    }
    failure = 'DIALOG_ACTION'
    if (native.confirm(target, title, answer) !== true) {
      throw error(failure)
    }
    return true
  } catch {
    throw error(failure)
  }
}
