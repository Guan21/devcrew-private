const fs = require('node:fs')
const path = require('node:path')
const pty = require('node-pty')

// Test-owned binary and output only; this is not a host receipt producer.
const [binary, cwd, report, fallback] = process.argv.slice(2)
const taskRoot = 'E:\\AgentData\\Codex\\task-work\\phase2-native-20261126\\'
if (
  process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  ![binary, cwd, report, ...(fallback ? [fallback] : [])].every((value) =>
    value?.startsWith(taskRoot)
  )
) {
  throw new Error('Probe requires the dedicated background test root')
}
const nativePath = require.resolve('node-pty/package.json')
const record = (value) => fs.appendFileSync(`${report}.nodepty.jsonl`, `${JSON.stringify(value)}\n`)
record({ node: process.version, abi: process.versions.modules, nativePath })
const options = {
  cols: 80,
  rows: 24,
  env: process.env,
  useConptyDll: true
}
let proc
try {
  proc = pty.spawn(binary, ['--child', report], { ...options, cwd })
} catch (error) {
  record({ requestedCwd: cwd, primaryError: error.message, fallback })
  if (!fallback) {
    throw error
  }
  proc = pty.spawn(binary, ['--child', report], { ...options, cwd: fallback })
}
record({ stage: 'spawn-returned' })
record({
  loadedNative: Object.keys(require.cache).filter((file) => file.endsWith('.node')),
  loadedConpty: process.report.getReport().sharedObjects.filter((file) => /conpty/i.test(file))
})
const deadline = setTimeout(() => {
  record({ timeout: true, reportExists: fs.existsSync(report) })
  proc.kill()
  setTimeout(() => process.exit(2), 1000)
}, 5000)
proc.onData(() => {})
proc.onExit(({ exitCode, signal }) => {
  clearTimeout(deadline)
  record({ exitCode, signal, cwd, report: path.basename(report) })
  process.exit(exitCode !== 0 || !fs.existsSync(report) ? 1 : 0)
})
