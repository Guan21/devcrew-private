const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, 'node-pty-cwd-probe.cjs'), 'utf8')
const root = 'E:\\AgentData\\Codex\\task-work\\phase2-native-20261126\\'
function exercise(failures) {
  const records = []
  const attempts = []
  const handlers = {}
  const exited = []
  const proc = {
    onData: () => {},
    onExit: (callback) => {
      handlers.exit = callback
    },
    kill: () => {}
  }
  const loader = (name) => {
    if (name === 'node:fs') {
      return {
        appendFileSync: (_file, line) => records.push(JSON.parse(line)),
        existsSync: () => true
      }
    }
    if (name === 'node:path') {
      return path
    }
    if (name === 'node-pty') {
      return {
        spawn: (_binary, _args, options) => {
          attempts.push(options.cwd)
          if (attempts.length <= failures) {
            throw new Error('Cannot create process, error code: 267')
          }
          return proc
        }
      }
    }
    throw new Error(`Unexpected require ${name}`)
  }
  loader.resolve = () => `${root}dependency\\node-pty\\package.json`
  loader.cache = { [`${root}dependency\\conpty.node`]: {} }
  const context = {
    require: loader,
    process: {
      argv: [
        'node',
        'probe',
        `${root}probe.exe`,
        `${root}missing`,
        `${root}report.txt`,
        `${root}fallback`
      ],
      env: { ORCA_BACKGROUND_LAUNCH: '1' },
      version: 'fixture-node',
      versions: { modules: 'fixture-abi' },
      report: {
        getReport: () => {
          throw new Error('unsafe concurrent DbgHelp report requested')
        }
      },
      exit: (code) => exited.push(code)
    },
    setTimeout: () => ({}),
    clearTimeout: () => {}
  }
  return { records, attempts, handlers, exited, run: () => vm.runInNewContext(source, context) }
}
test('module observation never invokes an in-process diagnostic report with live workers', () => {
  const f = exercise(0)
  assert.doesNotThrow(f.run)
  f.handlers.exit({ exitCode: 0 })
  assert.deepEqual(f.exited, [0])
  assert.ok(f.records.some((entry) => entry.loadedNative?.length === 1))
})
test('fallback reports its winning cwd separately from requested cwd and stays unverified', () => {
  const f = exercise(1)
  f.run()
  f.handlers.exit({ exitCode: 0 })
  assert.deepEqual(f.attempts, [`${root}missing`, `${root}fallback`])
  const exit = f.records.find((entry) => entry.exitCode === 0)
  assert.equal(exit.requestedCwd, `${root}missing`)
  assert.equal(exit.winningCwd, `${root}fallback`)
  assert.equal(exit.launchOutcome, 'ordinary-unverified')
})
test('two throwing attempts remain unconfirmed without proof of creation state', () => {
  const f = exercise(2)
  assert.throws(f.run, /error code: 267/)
  assert.equal(f.records.at(-1).launchOutcome, 'unconfirmed')
})
