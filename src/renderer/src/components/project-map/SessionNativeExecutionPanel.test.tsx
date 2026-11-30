// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  SessionNativeExecutionApi,
  SessionNativeExecutionResult
} from '../../../../shared/session-native-execution'
import { SessionNativeExecutionPanel } from './SessionNativeExecutionPanel'

let root: Root, element: HTMLDivElement
const proof = {
  availability: 'PROVEN',
  evidenceId: 'e-1',
  projectId: 'p-a',
  workspaceId: 'w-1',
  runId: 'run-1',
  taskId: 'task-1',
  attemptId: 'attempt-1',
  agent: 'codex',
  agentInstanceId: 'agent-1',
  requestId: 'turn-1'
} as const
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})
afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  vi.unstubAllGlobals()
})
function fixture() {
  let invalidated = () => {}
  const api: SessionNativeExecutionApi = {
    enabled: vi.fn(async () => true),
    authorize: vi.fn(async (): Promise<SessionNativeExecutionResult> => ({
      availability: 'NOT_PROVEN'
    })),
    read: vi.fn(async () => ({ ...proof, snapshotExpiresAt: Date.now() + 500 })),
    revoke: vi.fn(async () => {}),
    onInvalidated: vi.fn((listener) => {
      invalidated = listener
      return () => {
        invalidated = () => {}
      }
    })
  }
  return { api, invalidate: () => invalidated() }
}
async function click(action: string) {
  await act(async () =>
    element.querySelector<HTMLButtonElement>(`[data-native-${action}]`)!.click()
  )
}
it('shows one full execution chain only from Main proof, and clears on revoke', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  expect(element.textContent).toContain('NOT_PROVEN')
  await click('authorize')
  expect(f.api.authorize).toHaveBeenCalledWith({ projectId: 'p-a', workspaceId: 'w-1' })
  await click('read')
  for (const value of [
    'p-a',
    'w-1',
    'run-1',
    'task-1',
    'attempt-1',
    'codex',
    'agent-1',
    'turn-1',
    'e-1'
  ]) {
    expect(element.textContent).toContain(value)
  }
  await click('revoke')
  expect(f.api.revoke).toHaveBeenCalledOnce()
  expect(element.textContent).not.toContain('run-1')
})
it('rejects late proof on invalidation and cross-Project responses', async () => {
  const f = fixture()
  let finish!: (value: SessionNativeExecutionResult) => void
  vi.mocked(f.api.read).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  await act(async () => f.invalidate())
  await act(async () => finish({ ...proof, snapshotExpiresAt: Date.now() + 500 }))
  expect(element.textContent).not.toContain('run-1')
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-b" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  expect(element.textContent).not.toContain('run-1')
})
it('clears current proof immediately on Project change and document unload', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  await act(async () => window.dispatchEvent(new Event('beforeunload')))
  expect(element.textContent).not.toContain('run-1')
  await click('read')
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-b" workspaceId="w-1" api={f.api} />)
  )
  expect(f.api.revoke).toHaveBeenCalledOnce()
  expect(element.textContent).not.toContain('run-1')
})

it('expires proof locally when invalidation delivery is lost', async () => {
  vi.useFakeTimers()
  try {
    const f = fixture()
    await act(async () =>
      root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
    )
    await click('read')
    expect(element.querySelector('[data-native-proof]')).not.toBeNull()
    await act(async () => vi.advanceTimersByTime(501))
    expect(element.querySelector('[data-native-proof]')).toBeNull()
    expect(f.api.read).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('clears displayed proof when Main replaces or revokes its session', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  expect(element.querySelector('[data-native-proof]')).not.toBeNull()
  await act(async () => f.invalidate())
  expect(element.querySelector('[data-native-proof]')).toBeNull()
  expect(element.textContent).toContain('NOT_PROVEN')
})

it('hides controls and sends no intents when isolated Main support is disabled', async () => {
  const f = fixture()
  vi.mocked(f.api.enabled).mockResolvedValue(false)
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  expect(element.textContent).toBe('')
  expect(f.api.authorize).not.toHaveBeenCalled()
  expect(f.api.read).not.toHaveBeenCalled()
  expect(f.api.onInvalidated).not.toHaveBeenCalled()
})
