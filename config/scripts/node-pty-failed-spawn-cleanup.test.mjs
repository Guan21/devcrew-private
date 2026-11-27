import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { transpileModule } from 'typescript-api'

const require = createRequire(import.meta.url)
const projectDir = resolve(import.meta.dirname, '..', '..')
const dependencyDir = dirname(require.resolve('node-pty/package.json'))
const patch = readFileSync(join(projectDir, 'config/patches/node-pty@1.1.0.patch'), 'utf8')

// Exercise the checked-in patch even before the local dependency is reinstalled.
function patchedFile(file) {
  let source = readFileSync(join(dependencyDir, file), 'utf8').replaceAll('\r\n', '\n')
  const section = patch.split(`diff --git a/${file} b/${file}\n`)[1]?.split('\ndiff --git ')[0]
  if (!section) {
    return source
  }
  for (const hunk of section.split(/^@@[^\n]*\n/m).slice(1)) {
    const lines = hunk.split('\n').filter((line) => /^[ +-]/.test(line))
    const before = lines
      .filter((line) => line[0] !== '+')
      .map((line) => line.slice(1))
      .join('\n')
    const after = lines
      .filter((line) => line[0] !== '-')
      .map((line) => line.slice(1))
      .join('\n')
    if (source.includes(after)) {
      continue
    }
    expect(source.includes(before), `patch context: ${file}`).toBe(true)
    source = source.replace(before, after)
  }
  return source
}

function fixture({ cleanupFailure, setupFailure, useConptyDll = true, file } = {}) {
  const calls = []
  const original = new Error('Cannot create process, error code: 267')
  const setupError = new Error(`controlled setup failure: ${setupFailure}`)
  const failSetup = (stage) => {
    if (stage === setupFailure) {
      throw setupError
    }
  }
  const workers = []
  const sockets = []
  let nextId = 0
  const cleanup = (label) => {
    calls.push(label)
    if (cleanupFailure === label) {
      throw new Error(`cleanup ${label}`)
    }
  }
  class Socket extends EventEmitter {
    constructor(options) {
      super()
      failSetup(options?.fd === undefined ? 'out-socket' : 'in-socket')
      this.id = sockets.length
      sockets.push(this)
    }
    setEncoding() {
      failSetup(this.id === 0 ? 'out-encoding' : 'in-encoding')
    }
    on(event, listener) {
      if (event === 'connect') {
        failSetup('socket-listener')
      }
      return super.on(event, listener)
    }
    destroy() {
      cleanup(`socket-${this.id}`)
    }
  }
  class ConoutConnection {
    constructor() {
      failSetup('worker-constructor')
      workers.push(this)
    }
    onReady(callback) {
      this.ready = callback
      failSetup('worker-ready')
    }
    connectSocket() {
      calls.push('worker-connect')
    }
    dispose() {
      cleanup('worker-dispose')
    }
    abort() {
      this.aborted = true
      cleanup('worker-dispose')
    }
  }
  const native = {
    startProcess() {
      return { pty: ++nextId, fd: -1, conin: 'in', conout: 'out' }
    },
    connect(id, command, cwd) {
      calls.push(`connect-${id}`)
      if (cwd.includes('missing')) {
        throw original
      }
      return { pid: 123 }
    },
    kill(id) {
      cleanup(`native-${id}`)
    }
  }
  const exports = {}
  const source = patchedFile(file)
  vm.runInNewContext(
    file.endsWith('.ts')
      ? transpileModule(source, { compilerOptions: { module: 1 } }).outputText
      : source,
    {
      exports,
      require(name) {
        if (name === 'fs') {
          return {
            openSync: () => {
              failSetup('input-open')
              return 10
            },
            closeSync: (fd) => cleanup(`fd-${fd}`)
          }
        }
        if (name === 'os') {
          return { release: () => '10.0.19045' }
        }
        if (name === 'path') {
          return require('node:path')
        }
        if (name === 'net') {
          return { Socket }
        }
        if (name === 'child_process') {
          return {
            fork() {
              throw new Error('must not enumerate processes')
            }
          }
        }
        if (name === './windowsConoutConnection') {
          return { ConoutConnection }
        }
        if (name === './utils') {
          return { loadNativeModule: () => ({ module: native }) }
        }
        throw new Error(`unexpected require ${name}`)
      }
    }
  )
  return {
    calls,
    original,
    setupError,
    workers,
    sockets,
    launch(cwd) {
      return new exports.WindowsPtyAgent('test.exe', [], [], cwd, 80, 24, false, true, useConptyDll)
    }
  }
}

describe.each(['lib/windowsPtyAgent.js', 'src/windowsPtyAgent.ts'])(
  'node-pty failed ConPTY constructor cleanup (%s)',
  (file) => {
    for (const [setupFailure, expected] of [
      ['out-socket', ['native-1']],
      ['out-encoding', ['native-1', 'socket-0']],
      ['worker-constructor', ['native-1', 'socket-0']],
      ['worker-ready', ['native-1', 'socket-0', 'worker-dispose']],
      ['socket-listener', ['native-1', 'socket-0', 'worker-dispose']],
      ['input-open', ['native-1', 'socket-0', 'worker-dispose']],
      ['in-socket', ['fd-10', 'native-1', 'socket-0', 'worker-dispose']],
      ['in-encoding', ['socket-1', 'native-1', 'socket-0', 'worker-dispose']]
    ]) {
      it(`releases acquired pre-connect resources when ${setupFailure} throws`, () => {
        const f = fixture({ setupFailure, file })
        let caught
        try {
          f.launch('valid')
        } catch (error) {
          caught = error
        }
        expect(caught).toBe(f.setupError)
        expect(f.calls).toEqual(expected)
        for (const worker of f.workers) {
          expect(worker.aborted).toBe(true)
          worker.ready?.()
        }
        let readyEvents = 0
        f.sockets[0]?.on('ready_datapipe', () => readyEvents++)
        f.sockets[0]?.emit('connect')
        expect(readyEvents).toBe(0)
        expect(f.calls).not.toContain('worker-connect')
        expect(f.calls.some((call) => call.startsWith('connect-'))).toBe(false)
      })
    }
    it('keeps the setup error and retires native ownership if closing an unadopted fd fails', () => {
      const f = fixture({ setupFailure: 'in-socket', cleanupFailure: 'fd-10', file })
      let caught
      try {
        f.launch('valid')
      } catch (error) {
        caught = error
      }
      expect(caught).toBe(f.setupError)
      expect(f.calls).toEqual(['fd-10', 'native-1', 'socket-0', 'worker-dispose'])
    })
    for (const useConptyDll of [true, false]) {
      it(`retires only the failed session and ignores late readiness (DLL=${useConptyDll})`, () => {
        const f = fixture({ useConptyDll, file })
        try {
          f.launch('missing')
          expect.unreachable()
        } catch (error) {
          expect(error).toBe(f.original)
        }
        expect(f.calls).toEqual(['connect-1', 'socket-1', 'native-1', 'socket-0', 'worker-dispose'])
        f.workers[0].ready()
        expect(f.workers[0].aborted).toBe(true)
        expect(f.calls).not.toContain('worker-connect')
      })
    }
    for (const cleanupFailure of ['socket-1', 'native-1', 'socket-0', 'worker-dispose']) {
      it(`preserves the spawn error and continues cleanup after ${cleanupFailure} fails`, () => {
        const f = fixture({ cleanupFailure, file })
        try {
          f.launch('missing')
          expect.unreachable()
        } catch (error) {
          expect(error).toBe(f.original)
        }
        expect(f.calls).toEqual(['connect-1', 'socket-1', 'native-1', 'socket-0', 'worker-dispose'])
      })
    }
    it('keeps a later ordinary fallback session usable without retiring it', () => {
      const f = fixture({ file })
      expect(() => f.launch('missing')).toThrow(f.original)
      const ordinary = f.launch('fallback')
      expect(ordinary.innerPid).toBe(123)
      f.workers[1].ready()
      expect(f.calls.slice(-2)).toEqual(['connect-2', 'worker-connect'])
      expect(f.calls).not.toContain('native-2')
    })
  }
)

function conoutFixture(file, rejectsTermination = false) {
  const worker = new EventEmitter()
  worker.terminate = vi.fn(() =>
    rejectsTermination ? Promise.reject(new Error('worker already failed')) : Promise.resolve(0)
  )
  const ready = vi.fn()
  const timers = new Map()
  let timerId = 0
  const exports = {}
  vm.runInNewContext(
    file.endsWith('.ts')
      ? transpileModule(patchedFile(file), { compilerOptions: { module: 1 } }).outputText
      : patchedFile(file),
    {
      exports,
      __dirname: join(dependencyDir, 'lib'),
      console,
      setTimeout(callback) {
        timers.set(++timerId, callback)
        return timerId
      },
      clearTimeout(id) {
        timers.delete(id)
      },
      require(name) {
        if (name === 'worker_threads') {
          return {
            Worker: class {
              constructor() {
                return worker
              }
            }
          }
        }
        if (name === './eventEmitter2') {
          return {
            EventEmitter2: class {
              fire = ready
            }
          }
        }
        if (name === './shared/conout') {
          return { ConoutWorkerMessage: { READY: 1 } }
        }
        return require(name)
      }
    }
  )
  return {
    worker,
    ready,
    timers,
    connection: new exports.ConoutConnection('test-owned-pipe', true)
  }
}

describe.each(['lib/windowsConoutConnection.js', 'src/windowsConoutConnection.ts'])(
  'failed-session worker abort (%s)',
  (file) => {
    it('terminates immediately once and suppresses expected late pipe errors and readiness', async () => {
      const f = conoutFixture(file)
      f.connection.abort()
      f.connection.abort()
      expect(f.worker.terminate).toHaveBeenCalledOnce()
      expect(f.timers.size).toBe(0)
      expect(() => f.worker.emit('error', new Error('late ENOENT'))).not.toThrow()
      f.worker.emit('message', 1)
      expect(f.ready).not.toHaveBeenCalled()
      await Promise.resolve()
    })
    it('cancels a queued drain and handles rejected termination without an unhandled rejection', async () => {
      const f = conoutFixture(file, true)
      f.connection.dispose()
      expect(f.timers.size).toBe(1)
      f.connection.abort()
      expect(f.timers.size).toBe(0)
      expect(f.worker.terminate).toHaveBeenCalledOnce()
      await Promise.resolve()
      await Promise.resolve()
    })
    it('retains the normal connected-session drain before worker termination', async () => {
      const f = conoutFixture(file)
      f.connection.dispose()
      expect(f.worker.terminate).not.toHaveBeenCalled()
      expect(f.timers.size).toBe(1)
      await [...f.timers.values()][0]()
      expect(f.worker.terminate).toHaveBeenCalledOnce()
    })
  }
)

it('keeps pre-connect handle release before native baton retirement in the patch', () => {
  const nativeSection = patch
    .split('diff --git a/src/win/conpty.cc b/src/win/conpty.cc\n')[1]
    .split('\ndiff --git ')[0]
  const kill = nativeSection
    .split('\n')
    .filter((line) => /^[ +]/.test(line))
    .map((line) => line.slice(1))
    .join('\n')
  expect(kill).toContain(
    'if (handle->shellPid == 0) {\n        CloseHandle(handle->hIn);\n        CloseHandle(handle->hOut);\n        handle->shellExited = true;\n      }'
  )
  expect(kill.indexOf('handle->shellExited = true;')).toBeLessThan(
    kill.indexOf('if (handle->shellExited)')
  )
})

it('owns attribute storage and initialized Win32 attributes across spawn errors', () => {
  expect(patch).toContain('+  auto attrList = std::make_unique<BYTE[]>(size);')
  expect(patch).toContain(
    '+  std::unique_ptr<_PROC_THREAD_ATTRIBUTE_LIST, decltype(&DeleteProcThreadAttributeList)>'
  )
  expect(patch).toContain(
    '+      initializedAttributes(siEx.lpAttributeList, DeleteProcThreadAttributeList);'
  )
})
