import { createRequire } from 'node:module'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve, join, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function gate() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.RUNNER_OS !== 'Windows' || process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1') {
    throw new Error('Native dialog input is restricted to the explicitly enabled disposable Windows runner')
  }
}

export function createNativeDialogs(child, evidenceDirectory, { mainPid = child?.pid, executablePath = child?.spawnfile } = {}) {
  gate()
  if (!child?.pid || typeof child.kill !== 'function' || !evidenceDirectory) {
    throw new Error('Pass the installed app ChildProcess owned directly by this Node acceptance driver')
  }
  const native = createRequire(import.meta.url)('./build/Release/native_dialogs.node')
  if (!Number.isInteger(mainPid) || !executablePath || !isAbsolute(executablePath) ||
      /(?:^|[\\/])cmd\.exe$/i.test(executablePath)) {
    throw new Error('Supply the actual Main PID and exact installed executable path for Playwright shell launches')
  }
  const target = native.bind(child.pid, mainPid, realpathSync.native(executablePath))
  const identity = native.identity(target)
  const evidence = resolve(evidenceDirectory)
  mkdirSync(evidence, { recursive: true })
  writeFileSync(join(evidence, 'target-identity.json'), JSON.stringify(identity, null, 2))
  writeFileSync(join(evidence, 'target-initial-diagnostics.json'), JSON.stringify(native.diagnostics(target), null, 2))
  let sequence = 0
  const check = (pid) => {
    gate()
    if (pid !== identity.pid || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Target PID or owned child lifetime differs')
    }
    native.identity(target)
  }
  const capture = (expectedDialogText = '', label = 'dialog') => {
    check(identity.pid)
    const prefix = `${String(++sequence).padStart(3, '0')}-${label.replace(/[^a-z0-9_-]/gi, '_')}`
    const rows = native.list(target)
    writeFileSync(join(evidence, `${prefix}-tree.json`), JSON.stringify(rows, null, 2))
    writeFileSync(join(evidence, `${prefix}-diagnostics.json`), JSON.stringify(native.diagnostics(target), null, 2))
    if (expectedDialogText) {
      writeFileSync(join(evidence, `${prefix}-recognition.json`), JSON.stringify(native.recognize(target, expectedDialogText), null, 2))
      writeFileSync(join(evidence, `${prefix}-screenshot.json`), JSON.stringify({
        status: 'NOT_RUN',
        reason: 'Synchronous PrintWindow has no bounded completion; owned dialog tree and recognition are retained.'
      }, null, 2))
    }
    return rows
  }
  return {
    identity,
    readExit(pid = identity.pid) {
      gate()
      if (pid !== identity.pid) throw new Error('Target PID differs from retained actual Main')
      const result = native.readExit(target)
      writeFileSync(join(evidence, `retained-main-exit-${String(++sequence).padStart(3, '0')}.json`), JSON.stringify(result, null, 2))
      return result
    },
    stopOwnedMain(pid, gracefulWaitMs) {
      gate()
      if (pid !== identity.pid || !Number.isInteger(gracefulWaitMs) || gracefulWaitMs < 45000) {
        throw new Error('Emergency cleanup requires the retained actual Main and at least 45 seconds failed graceful quit')
      }
      const result = native.stopOwnedMain(target, gracefulWaitMs)
      writeFileSync(join(evidence, `forced-main-cleanup-${String(++sequence).padStart(3, '0')}.json`), JSON.stringify(result, null, 2))
      return result
    },
    cancelOwnedDialogs(pid = identity.pid) {
      gate()
      if (pid !== identity.pid) throw new Error('Cleanup PID differs from retained actual Main')
      const result = native.cancelOwnedDialogs(target)
      writeFileSync(join(evidence, `cancel-owned-dialogs-${String(++sequence).padStart(3, '0')}.json`), JSON.stringify(result, null, 2))
      return result
    },
    list(pid) { check(pid); return native.list(target) },
    diagnostics(pid) { check(pid); return native.diagnostics(target) },
    capture,
    async waitForDialog(pid, expectedDialogText, timeoutMs = 15000) {
      const until = Date.now() + Math.min(timeoutMs, 60000)
      while (Date.now() < until) {
        check(pid)
        const recognition = native.recognize(target, expectedDialogText)
        if (recognition.matched) {
          if (recognition.ownerAcceptedScopeRecognition) {
            writeFileSync(join(evidence, `owner-accepted-scope-recognition-${String(++sequence).padStart(3, '0')}.json`), JSON.stringify(recognition, null, 2))
          }
          return capture(expectedDialogText, 'ready')
        }
        await delay(150)
      }
      capture(expectedDialogText, 'timeout')
      throw new Error(`Native dialog did not appear: ${expectedDialogText}`)
    },
    confirm(pid, expectedDialogText, buttonText) {
      check(pid)
      capture(expectedDialogText, 'before-confirm')
      try { return native.confirm(target, expectedDialogText, buttonText) }
      catch (error) { capture(expectedDialogText, 'confirm-failed'); throw error }
    },
    chooseDirectory(pid, path, expectedDialogText = 'Select Folder', buttonText = 'Select Folder') {
      check(pid)
      if (!isAbsolute(path)) throw new Error('Folder picker requires an absolute directory')
      capture(expectedDialogText, 'before-folder')
      try { return native.chooseDirectory(target, path, expectedDialogText, buttonText) }
      catch (error) { capture(expectedDialogText, 'folder-failed'); throw error }
    }
  }
}
