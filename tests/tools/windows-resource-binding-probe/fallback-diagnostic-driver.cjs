const fs = require('node:fs')
const path = require('node:path')
const [requestedScenario, root, binary, packageRoot] = process.argv.slice(2)
const scenario = requestedScenario.replace(/-plain$/, '')
const allowedRoot = 'E:\\AgentData\\Codex\\task-work\\phase2-fallback-diagnosis-20261126\\'
if (!root.startsWith(allowedRoot) || process.env.ORCA_BACKGROUND_LAUNCH !== '1') {
  throw new Error('Dedicated background evidence directory required')
}
const record = (entry) =>
  fs.appendFileSync(path.join(root, 'stages.jsonl'), `${JSON.stringify(entry)}\n`)
record({
  stage: 'driver-entry',
  scenario,
  node: process.version,
  abi: process.versions.modules,
  napi: process.versions.napi
})
if (scenario.startsWith('pure-')) {
  const { Worker } = require('node:worker_threads')
  const count = Number(/-(\d+)$/.exec(scenario)?.[1] ?? 2)
  const workers = Array.from(
    { length: count },
    () =>
      new Worker(
        `require('node:worker_threads').parentPort.postMessage('ready');setInterval(()=>{},1000)`,
        { eval: true }
      )
  )
  Promise.all(workers.map((worker) => new Promise((resolve) => worker.once('message', resolve))))
    .then(async () => {
      record({ stage: 'pure-workers-ready', count: workers.length })
      if (scenario.startsWith('pure-report') || scenario.startsWith('pure-burst')) {
        const reports = scenario.startsWith('pure-burst') ? 20 : 1
        for (let iteration = 0; iteration < reports; iteration++) {
          record({ stage: 'pure-report-enter', iteration })
          const report = process.report.getReport()
          record({ stage: 'pure-report-returned', iteration, workerReports: report.workers.length })
        }
      }
      await Promise.all(workers.map((worker) => worker.terminate()))
      record({ stage: 'pure-workers-stopped' })
      process.exit(0)
    })
    .catch((error) => {
      record({ stage: 'pure-error', message: error.message })
      process.exit(1)
    })
  return
}
const pty = require(packageRoot)
record({ stage: 'package-loaded', packageRoot })
const valid = path.join(root, 'valid')
fs.mkdirSync(valid)
const missing = path.join(root, 'missing')
const options = {
  cols: 80,
  rows: 24,
  env: process.env,
  useConptyDll: scenario !== 'fallback-system'
}
const report = path.join(root, 'child.txt')
if (scenario === 'repaired-probe') {
  process.env.ORCA_NATIVE_PROBE_NODE_PTY = packageRoot
  process.argv = [process.argv[0], 'probe', binary, missing, report, valid]
  require('./node-pty-cwd-probe.cjs')
  return
}
const spawnAt = (cwd, attempt) => {
  record({ stage: 'spawn-enter', attempt, cwd })
  const result = pty.spawn(binary, ['--child', report], { ...options, cwd })
  record({ stage: 'spawn-returned', attempt, pid: result.pid })
  return result
}
let proc
try {
  if (scenario === 'product-fallback') {
    const { spawnNativeDaemonPty } = require(process.env.ORCA_NATIVE_PROBE_PRODUCT_BUNDLE)
    const result = spawnNativeDaemonPty({
      shellPath: binary,
      shellArgs: ['--child', report],
      spawnCwd: missing,
      env: process.env,
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: [
        { shellPath: binary, shellArgs: ['--child', report], effectiveCwd: missing },
        { shellPath: binary, shellArgs: ['--child', report], effectiveCwd: valid }
      ]
    })
    proc = result.process
    record({
      stage: 'product-fallback-returned',
      shellPath: result.shellPath,
      spawnCwd: result.spawnCwd,
      launchOutcome: 'ordinary-unverified'
    })
  } else {
    proc = spawnAt(scenario === 'valid-only' ? valid : missing, 'primary')
  }
} catch (error) {
  record({ stage: 'primary-error', message: error.message })
  if (scenario === 'product-fallback') {
    throw error
  }
  if (scenario === 'missing-only') {
    record({ stage: 'missing-only-observed', handles: process.getActiveResourcesInfo() })
    setTimeout(() => {
      record({ stage: 'missing-only-stop', handles: process.getActiveResourcesInfo() })
      process.exit(0)
    }, 1200)
    return
  }
  proc = spawnAt(valid, 'fallback')
}
record({
  stage: 'addon-loaded',
  modules: Object.keys(require.cache).filter((file) => file.endsWith('.node'))
})
if (scenario === 'fallback-report') {
  record({ stage: 'report-enter' })
  const modules = process.report.getReport().sharedObjects.filter((file) => /conpty/i.test(file))
  record({ stage: 'report-returned', modules })
}
const timer = setTimeout(() => {
  record({ stage: 'deadline-cleanup-enter', reportExists: fs.existsSync(report) })
  proc.kill()
  record({ stage: 'deadline-cleanup-returned' })
  setTimeout(() => process.exit(2), 1000)
}, 10000)
proc.onData(() => {})
proc.onExit(({ exitCode, signal }) => {
  record({ stage: 'child-exit', exitCode, signal, reportExists: fs.existsSync(report) })
  clearTimeout(timer)
  record({ stage: 'driver-exit' })
  process.exit(exitCode === 0 && fs.existsSync(report) ? 0 : 1)
})
