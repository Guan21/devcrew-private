import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, afterAll, describe, expect, it, vi } from 'vitest'
import { getRuntimeMetadataPath } from '../../shared/runtime-bootstrap'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { RuntimeClient } from './client'
import { getCliStatus, projectRemoteAppStatus } from './status'
import * as transport from './transport'
import { RuntimeClientError } from './types'

describe('local status when the first read times out', () => {
  const metadata = {
    runtimeId: 'r5',
    pid: process.pid,
    startedAt: 100,
    authToken: 'fixture',
    transports: [{ kind: 'named-pipe', endpoint: 'local' }]
  }
  const directory = mkdtempSync(join(tmpdir(), 'cli-probe-'))
  const file = getRuntimeMetadataPath(directory)
  const timeout = new RuntimeClientError('runtime_timeout', 'fixture')
  afterEach(() => {
    vi.restoreAllMocks()
  })
  afterAll(() => rmSync(directory, { recursive: true, force: true }))
  it.each([
    'stable',
    'timeout',
    'changed token',
    'changed pid',
    'changed endpoint',
    'wrong response',
    'missing metadata',
    'runtime_unavailable'
  ])('does not infer runtime identity from the local PID: %s', async (mode) => {
    writeFileSync(file, JSON.stringify(metadata))
    const send = vi
      .spyOn(transport, 'sendRequest')
      .mockImplementationOnce(async () => {
        if (mode === 'changed token') {
          writeFileSync(file, JSON.stringify({ ...metadata, authToken: 'changed' }))
        }
        if (mode === 'changed pid') {
          writeFileSync(file, JSON.stringify({ ...metadata, pid: 1 }))
        }
        if (mode === 'changed endpoint') {
          writeFileSync(
            file,
            JSON.stringify({ ...metadata, transports: [{ kind: 'named-pipe', endpoint: 'other' }] })
          )
        }
        if (mode === 'missing metadata') {
          rmSync(file)
        }
        if (mode === 'runtime_unavailable') {
          throw new RuntimeClientError('runtime_unavailable', 'fixture')
        }
        throw timeout
      })
      .mockImplementation(async () => {
        if (mode === 'timeout') {
          throw timeout
        }
        return {
          id: 'test',
          ok: true as const,
          _meta: { runtimeId: 'r5' },
          result: { runtimeId: mode === 'wrong response' ? 'r6' : 'r5', graphStatus: 'ready' }
        }
      })
    const response = await getCliStatus(directory)
    expect(send).toHaveBeenCalledTimes(
      ['stable', 'timeout', 'wrong response'].includes(mode) ? 2 : 1
    )
    expect(send.mock.calls.every((c) => c[1] === 'status.get')).toBe(true)
    expect(response.result.runtime.reachable).toBe(mode === 'stable')
    expect(response.result.runtime.runtimeId).toBe(mode === 'stable' ? 'r5' : null)
    expect(JSON.stringify(response)).not.toContain('fixture')
  })
})

const servers = new Set<ReturnType<typeof createServer>>()
const sockets = new Set<Socket>()

afterEach(async () => {
  for (const socket of sockets) {
    socket.destroy()
  }
  sockets.clear()
  await Promise.all(
    [...servers].map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
  servers.clear()
})

// Why: legacy runtime metadata compatibility only applies to local Unix socket
// metadata; Windows uses named pipes and cannot run this fixture directly.
describe.skipIf(process.platform === 'win32')('CLI runtime status', () => {
  it('uses the legacy singular runtime transport when reporting status', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-status-'))
    const endpoint = join(userDataPath, 'runtime.sock')
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      socket.once('data', (data) => {
        const request = JSON.parse(String(data).trim()) as { id: string }
        socket.write(
          `${JSON.stringify({
            id: request.id,
            ok: true,
            result: {
              runtimeId: 'runtime-legacy',
              rendererGraphEpoch: 1,
              graphStatus: 'ready',
              authoritativeWindowId: null,
              liveTabCount: 0,
              degradations: [
                {
                  code: 'browser_unavailable',
                  capability: 'browser.headless.v1',
                  message: 'Browser automation is unavailable.'
                }
              ]
            },
            _meta: { runtimeId: 'runtime-legacy' }
          })}\n`
        )
      })
    })
    servers.add(server)
    await new Promise<void>((resolve) => server.listen(endpoint, resolve))
    writeFileSync(
      getRuntimeMetadataPath(userDataPath),
      JSON.stringify({
        runtimeId: 'runtime-legacy',
        pid: process.pid,
        transport: { kind: 'unix', endpoint },
        authToken: 'token',
        startedAt: Date.now()
      })
    )

    const status = await new RuntimeClient(userDataPath).getCliStatus()

    expect(status.result.runtime).toMatchObject({
      reachable: true,
      connectionState: 'connected',
      runtimeId: 'runtime-legacy',
      state: 'ready',
      degradations: [expect.objectContaining({ code: 'browser_unavailable' })]
    })
  })
})

describe('projectRemoteAppStatus', () => {
  function remoteStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
    return {
      runtimeId: 'remote-runtime',
      graphStatus: 'ready',
      authoritativeWindowId: null,
      ...overrides
    } as RuntimeStatus
  }

  // STA-4792 defect 4: the reported output was running:false alongside desktopWindowStatus
  // 'available', while the target's GUI was demonstrably up.
  it('reports the target app as running when a renderer owns the graph there', () => {
    expect(projectRemoteAppStatus(remoteStatus({ desktopWindowStatus: 'available' }))).toEqual({
      running: true,
      pid: null,
      desktopWindowStatus: 'available'
    })
  })

  it.each(['openable', 'initializing', 'blocked'] as const)(
    'does not claim a running desktop for window status %s',
    (desktopWindowStatus) => {
      expect(projectRemoteAppStatus(remoteStatus({ desktopWindowStatus })).running).toBe(false)
    }
  )

  // A headless `serve` reports no window at all.
  it('reports not running when the target has no desktop window status', () => {
    expect(projectRemoteAppStatus(remoteStatus())).toEqual({ running: false, pid: null })
  })

  // Why: old runtimes predate the explicit status but a positive window id still proves a window.
  it('honors the authoritativeWindowId fallback for older runtimes', () => {
    expect(projectRemoteAppStatus(remoteStatus({ authoritativeWindowId: 3 }))).toEqual({
      running: true,
      pid: null,
      desktopWindowStatus: 'available'
    })
  })

  // Why: the SSH host-passthrough answers for the DevCrew host the caller reached, and used to
  // claim running:true unconditionally. Both transports now share this projection.
  it('does not claim a desktop app for a headless serve on any transport', () => {
    expect(projectRemoteAppStatus(remoteStatus({ desktopWindowStatus: 'openable' }))).toEqual({
      running: false,
      pid: null,
      desktopWindowStatus: 'openable'
    })
  })

  it('never reports a remote pid', () => {
    expect(
      projectRemoteAppStatus(remoteStatus({ desktopWindowStatus: 'available' })).pid
    ).toBeNull()
  })
})
