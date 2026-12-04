const fs = require('node:fs')
const path = require('node:path')
const packageRoot = process.env.ORCA_NATIVE_PROBE_NODE_PTY
const pty = require(packageRoot ?? 'node-pty')

// Test-owned binary and output only; this is not a host receipt producer.
const [binary, cwd, report, fallback] = process.argv.slice(2)
const taskRoot = 'E:\\AgentData\\Codex\\task-work\\phase2-native-20261126\\'
const diagnosisRoot = 'E:\\AgentData\\Codex\\task-work\\phase2-fallback-diagnosis-20261126\\'
if (
  process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  ![binary, cwd, report, ...(fallback ? [fallback] : [])].every(
    (value) => value?.startsWith(taskRoot) || value?.startsWith(diagnosisRoot)
  )
) {
  throw new Error('Probe requires the dedicated background test root')
}
const nativePath = require.resolve(
  packageRoot ? `${packageRoot}/package.json` : 'node-pty/package.json'
)
const record = (value) => fs.appendFileSync(`${report}.nodepty.jsonl`, `${JSON.stringify(value)}\n`)
record({ node: process.version, abi: process.versions.modules, nativePath })
const options = {
  cols: 80,
  rows: 24,
  env: process.env,
  useConptyDll: true
}
let proc
let winningCwd = cwd
try {
  proc = pty.spawn(binary, ['--child', report], { ...options, cwd })
} catch (error) {
  record({ requestedCwd: cwd, primaryError: error.message, fallback })
  if (!fallback) {
    record({ launchOutcome: 'unconfirmed', requestedCwd: cwd })
    throw error
  }
  try {
    proc = pty.spawn(binary, ['--child', report], { ...options, cwd: fallback })
    winningCwd = fallback
  } catch (fallbackError) {
    record({ launchOutcome: 'unconfirmed', requestedCwd: cwd, fallback })
    throw fallbackError
  }
}
record({ stage: 'spawn-returned', launchOutcome: 'ordinary-unverified', winningCwd })
record({
  loadedNative: Object.keys(require.cache).filter((file) => file.endsWith('.node'))
})
const deadline = setTimeout(() => {
  record({ timeout: true, reportExists: fs.existsSync(report) })
  proc.kill()
  setTimeout(() => process.exit(2), 1000)
}, 5000)
proc.onData(() => {})
proc.onExit(({ exitCode, signal }) => {
  clearTimeout(deadline)
  record({
    exitCode,
    signal,
    requestedCwd: cwd,
    winningCwd,
    report: path.basename(report),
    launchOutcome: exitCode === 0 && fs.existsSync(report) ? 'ordinary-unverified' : 'unconfirmed'
  })
  process.exit(exitCode !== 0 || !fs.existsSync(report) ? 1 : 0)
})
