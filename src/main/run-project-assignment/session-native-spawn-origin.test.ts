import { describe, expect, it, vi } from 'vitest'
import {
  recordSessionNativeSpawnConfiguration,
  subscribeSessionNativeSpawnConfiguration,
  type SessionNativeSpawnOrigin
} from './session-native-spawn-origin'

const origin: SessionNativeSpawnOrigin = {
  ptyId: 'pty-1',
  incarnationId: 'incarnation-1',
  workspaceId: 'workspace-1',
  cwd: 'E:\\repo',
  pid: 42,
  nativeWindows: true
}
const configuration = () => ({
  shellPath: 'C:\\Windows\\System32\\cmd.exe',
  configuredHome: 'E:/isolated/../codex-home/',
  launchSummary: { launchAgent: 'codex', startupCommandInShellArgs: true }
})

describe('session-native spawn configuration observation', () => {
  it('does not gather configuration without an exact matching subscriber', () => {
    const readConfiguration = vi.fn(configuration)
    recordSessionNativeSpawnConfiguration(origin, {
      terminalHandle: 'terminal-1',
      readConfiguration
    })
    const listener = vi.fn()
    const dispose = subscribeSessionNativeSpawnConfiguration('terminal-2', listener)
    try {
      recordSessionNativeSpawnConfiguration(origin, {
        terminalHandle: 'terminal-1',
        readConfiguration
      })
      expect(readConfiguration).not.toHaveBeenCalled()
      expect(listener).not.toHaveBeenCalled()
    } finally {
      dispose()
    }
  })

  it('projects and freezes only the narrow snapshot without retaining mutable inputs', () => {
    const mutableOrigin = { ...origin, secret: 'origin-secret' }
    const input = { ...configuration(), env: { TOKEN: 'secret' }, argv: ['secret'] }
    const snapshots: unknown[] = []
    const dispose = subscribeSessionNativeSpawnConfiguration('terminal-1', (snapshot) =>
      snapshots.push(snapshot)
    )
    try {
      recordSessionNativeSpawnConfiguration(mutableOrigin, {
        terminalHandle: 'terminal-1',
        readConfiguration: () => input
      })
      mutableOrigin.pid = 99
      input.launchSummary.launchAgent = 'changed'
      expect(snapshots).toEqual([
        {
          origin,
          terminalHandle: 'terminal-1',
          shellPath: input.shellPath,
          configuredHome: 'e:\\codex-home',
          launchSummary: { launchAgent: 'codex', startupCommandInShellArgs: true }
        }
      ])
      const snapshot = snapshots[0] as { origin: unknown; launchSummary: unknown }
      expect(Object.isFrozen(snapshot)).toBe(true)
      expect(Object.isFrozen(snapshot.origin)).toBe(true)
      expect(Object.isFrozen(snapshot.launchSummary)).toBe(true)
    } finally {
      dispose()
    }
  })

  it.each([
    'relative\\home',
    'C:relative',
    '\\rooted',
    '/home/codex',
    '\\\\wsl.localhost\\Ubuntu\\home\\codex',
    '\\\\wsl$\\Ubuntu\\home\\codex',
    '\\\\?\\C:\\home',
    '\\\\.\\C:\\home',
    null
  ])(
    'does not present non-native or relative home %s as configured native home',
    (configuredHome) => {
      const listener = vi.fn()
      const dispose = subscribeSessionNativeSpawnConfiguration('terminal-1', listener)
      try {
        recordSessionNativeSpawnConfiguration(origin, {
          terminalHandle: 'terminal-1',
          readConfiguration: () => ({ ...configuration(), configuredHome })
        })
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({ configuredHome: null }))
      } finally {
        dispose()
      }
    }
  )

  it('does not report a native configured home for non-native origins', () => {
    const listener = vi.fn()
    const dispose = subscribeSessionNativeSpawnConfiguration('terminal-1', listener)
    try {
      recordSessionNativeSpawnConfiguration(
        { ...origin, nativeWindows: false },
        {
          terminalHandle: 'terminal-1',
          readConfiguration: configuration
        }
      )
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ configuredHome: null }))
    } finally {
      dispose()
    }
  })

  it('isolates subscriber exceptions and disposal from other subscribers', () => {
    const disposeThrowing = subscribeSessionNativeSpawnConfiguration('terminal-1', () => {
      throw new Error('optional observer')
    })
    const listener = vi.fn()
    const dispose = subscribeSessionNativeSpawnConfiguration('terminal-1', listener)
    try {
      recordSessionNativeSpawnConfiguration(origin, {
        terminalHandle: 'terminal-1',
        readConfiguration: configuration
      })
      expect(listener).toHaveBeenCalledOnce()
      dispose()
      recordSessionNativeSpawnConfiguration(origin, {
        terminalHandle: 'terminal-1',
        readConfiguration: configuration
      })
      expect(listener).toHaveBeenCalledOnce()
    } finally {
      dispose()
      disposeThrowing()
    }
  })
})
