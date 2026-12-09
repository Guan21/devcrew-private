import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { runNativeHelperProcess } from './native-helper-process.mjs'

function gate() {
  if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'macOS' || process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1') {
    throw new Error('Native AX input is restricted to the explicitly enabled disposable macOS runner')
  }
}
export function createNativeDialogs(child, evidenceDirectory) {
  gate()
  if (!child?.pid || typeof child.kill !== 'function' || !evidenceDirectory) throw new Error('A directly owned installed-app ChildProcess and evidence directory are required')
  const evidence = resolve(evidenceDirectory)
  mkdirSync(evidence, { recursive: true })
  const binary = join(dirname(fileURLToPath(import.meta.url)), 'native-helper')
  let sequence = 0
  let identity
  const check = (pid) => {
    gate()
    if (pid !== child.pid || child.exitCode !== null || child.signalCode !== null) throw new Error('Target child lifetime differs')
  }
  const invoke = (command, extra = []) => {
    check(child.pid)
    const args = [command, String(child.pid), ...(identity ? [identity.startSec, identity.startUsec] : []), ...extra]
    const stem = `${String(++sequence).padStart(4, '0')}-${command}`
    const result = runNativeHelperProcess(binary, args, {
      timeout: command === 'choose' ? 90000 : 15000, stderrPath: join(evidence, `${stem}.stderr.log`)
    })
    const record = { command, args, status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, stderrPath: result.stderrPath, stderrBytes: result.stderrBytes, stderrTruncated: result.stderrTruncated, error: result.error?.message, at: new Date().toISOString() }
    writeFileSync(join(evidence, `${stem}.json`), JSON.stringify(record, null, 2))
    if (result.error || result.status !== 0) {
      throw new Error(`Native AX ${command}: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}; stderr tail: ${result.stderr}; full stderr: ${result.stderrPath}`)
    }
    return JSON.parse(result.stdout)
  }
  identity = invoke('identity')
  writeFileSync(join(evidence, 'target-identity.json'), JSON.stringify(identity, null, 2))
  return {
    identity,
    list(pid) { check(pid); return invoke('list') },
    capture(expectedText = '', label = 'capture') { const rows = invoke('list'); writeFileSync(join(evidence, `${String(++sequence).padStart(4, '0')}-${label.replace(/[^a-z0-9_-]/gi, '_')}.json`), JSON.stringify({ expectedText, rows }, null, 2)); return rows },
    async waitForDialog(pid, expectedText, timeoutMs = 15000) {
      check(pid)
      const until = Date.now() + Math.min(timeoutMs, 60000)
      let lastError
      while (Date.now() < until) {
        try { invoke('match', [expectedText]); return invoke('list') } catch (error) { lastError = error }
        await delay(150)
      }
      invoke('list')
      throw new Error(`Native dialog did not appear: ${expectedText}; ${lastError}`)
    },
    confirm(pid, expectedText, buttonText) { check(pid); invoke('list'); return invoke('confirm', [expectedText, buttonText]) },
    chooseDirectory(pid, folderPath, expectedText = 'Select Folder') {
      check(pid)
      if (!isAbsolute(folderPath) || expectedText !== 'Select Folder') throw new Error('Only the unambiguous native folder picker with absolute path is supported')
      invoke('list')
      return invoke('choose', [folderPath])
    }
  }
}
