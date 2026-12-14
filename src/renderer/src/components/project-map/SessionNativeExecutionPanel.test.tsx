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
  const listeners = new Set<() => void>()
  const api: SessionNativeExecutionApi = {
    enabled: vi.fn(async () => true),
    authorize: vi.fn(async (): Promise<SessionNativeExecutionResult> => ({
      availability: 'NOT_PROVEN'
    })),
    prepare: vi.fn(async () => ({
      availability: 'NOT_PROVEN' as const,
      state: 'PREPARED' as const,
      operationRef: 'operation-1',
      projectId: 'p-a',
      workspaceId: 'w-1',
      expiresAt: Date.now() + 60_000,
      prompt: 'fixed Main prompt'
    })),
    submit: vi.fn(async () => ({ availability: 'NOT_PROVEN' as const, state: 'BLOCKED' as const })),
    read: vi.fn(async () => ({ ...proof, snapshotExpiresAt: Date.now() + 500 })),
    revoke: vi.fn(async () => {}),
    onInvalidated: vi.fn((listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    })
  }
  return {
    api,
    invalidate: () => {
      for (const listener of listeners) {
        listener()
      }
    }
  }
}
async function click(action: string) {
  await act(async () =>
    element.querySelector<HTMLButtonElement>(`[data-native-${action}]`)!.click()
  )
}
it('drafts an architecture question without starting execution and invalidates prior preparation', async () => {
  const { api } = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={api} />)
  )
  await click('prepare')
  expect(element.querySelector<HTMLButtonElement>('[data-native-submit]')!.disabled).toBe(false)
  await click('architecture')
  expect(element.querySelector('textarea')?.value).toContain('main modules')
  expect(element.querySelector<HTMLButtonElement>('[data-native-submit]')!.disabled).toBe(true)
  expect(api.revoke).toHaveBeenCalledOnce()
  expect(api.authorize).not.toHaveBeenCalled()
  expect(api.prepare).toHaveBeenCalledOnce()
  expect(api.submit).not.toHaveBeenCalled()
})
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
  expect(f.api.onInvalidated).toHaveBeenCalledOnce()
})

it('prepares separately and submits only the Main operation reference once', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('prepare')
  expect(f.api.prepare).toHaveBeenCalledWith({
    projectId: 'p-a',
    workspaceId: 'w-1',
    prompt: 'Summarize this project.'
  })
  expect(f.api.submit).not.toHaveBeenCalled()
  expect(element.textContent).toContain('fixed Main prompt')
  await click('submit')
  expect(f.api.submit).toHaveBeenCalledExactlyOnceWith({ operationRef: 'operation-1' })
  expect(element.querySelector<HTMLButtonElement>('[data-native-submit]')!.disabled).toBe(true)
})

it('keeps revoke available during pending prepare and rejects its late response', async () => {
  const f = fixture()
  let finish!: (value: Awaited<ReturnType<SessionNativeExecutionApi['prepare']>>) => void
  vi.mocked(f.api.prepare).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('prepare')
  expect(element.querySelector<HTMLButtonElement>('[data-native-revoke]')!.disabled).toBe(false)
  await click('revoke')
  await act(async () =>
    finish({
      availability: 'NOT_PROVEN',
      state: 'PREPARED',
      operationRef: 'old',
      projectId: 'p-a',
      workspaceId: 'w-1',
      expiresAt: Date.now() + 60_000,
      prompt: 'old prompt'
    })
  )
  expect(element.textContent).not.toContain('old prompt')
})

it('labels Main request identity honestly and does not claim a completed result', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  const labels = [...element.querySelectorAll('dt')].map((node) => node.textContent)
  expect(labels).toContain('Request')
  expect(labels).not.toContain('Turn')
  expect(element.textContent).toContain('STARTED')
  expect(element.textContent).toContain('NOT_PROVEN — completion evidence is unavailable.')
})

it('keeps a pending authorization serialized when Main invalidates evidence before replying', async () => {
  const f = fixture()
  let finish!: (value: SessionNativeExecutionResult) => void
  vi.mocked(f.api.authorize).mockImplementationOnce(() => {
    f.invalidate()
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('read')
  expect(element.querySelector('[data-native-proof]')).not.toBeNull()
  await click('authorize')
  expect(element.querySelector('[data-native-proof]')).toBeNull()
  for (const action of ['authorize', 'prepare', 'read']) {
    expect(element.querySelector<HTMLButtonElement>(`[data-native-${action}]`)!.disabled).toBe(true)
    await click(action)
  }
  expect(element.querySelector<HTMLButtonElement>('[data-native-revoke]')!.disabled).toBe(false)
  expect(f.api.authorize).toHaveBeenCalledOnce()
  expect(f.api.prepare).not.toHaveBeenCalled()
  expect(f.api.read).toHaveBeenCalledOnce()
  await act(async () => finish({ ...proof, snapshotExpiresAt: Date.now() + 500 }))
  expect(element.querySelector('[data-native-proof]')).toBeNull()
  expect(element.querySelector<HTMLButtonElement>('[data-native-authorize]')!.disabled).toBe(false)
  expect(element.querySelector<HTMLButtonElement>('[data-native-prepare]')!.disabled).toBe(false)
})

it('does not let a superseded authorization settle a newer pending request after explicit revoke', async () => {
  const f = fixture()
  let finishAuthorization!: (value: SessionNativeExecutionResult) => void
  let finishPreparation!: (value: Awaited<ReturnType<SessionNativeExecutionApi['prepare']>>) => void
  vi.mocked(f.api.authorize).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishAuthorization = resolve
      })
  )
  vi.mocked(f.api.prepare).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishPreparation = resolve
      })
  )
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  await click('authorize')
  await click('revoke')
  await click('prepare')
  await act(async () => finishAuthorization({ ...proof, snapshotExpiresAt: Date.now() + 500 }))
  expect(element.querySelector('[data-native-proof]')).toBeNull()
  expect(element.querySelector<HTMLButtonElement>('[data-native-prepare]')!.disabled).toBe(true)
  expect(element.querySelector<HTMLButtonElement>('[data-native-authorize]')!.disabled).toBe(true)
  expect(element.querySelector<HTMLButtonElement>('[data-native-revoke]')!.disabled).toBe(false)
  await click('prepare')
  expect(f.api.prepare).toHaveBeenCalledOnce()
  await act(async () => finishPreparation({ availability: 'NOT_PROVEN', state: 'BLOCKED' }))
  expect(element.querySelector<HTMLButtonElement>('[data-native-authorize]')!.disabled).toBe(false)
})

it('shows an editable bounded Codex task and sends the entered prompt to Main', async () => {
  const f = fixture()
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  const input = element.querySelector<HTMLTextAreaElement>('[data-native-prompt]')
  expect(input).not.toBeNull()
  expect(input!.maxLength).toBe(8000)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'Inspect README'
    )
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('prepare')
  expect(f.api.prepare).toHaveBeenCalledWith({
    projectId: 'p-a',
    workspaceId: 'w-1',
    prompt: 'Inspect README'
  })
})

it('uses Main workspace labels instead of asking users for raw workspace IDs', async () => {
  const f = fixture()
  f.api.workspaces = vi.fn(async () => [{ id: 'w-1', label: 'My project folder' }])
  await act(async () => root.render(<SessionNativeExecutionPanel projectId="p-a" api={f.api} />))
  expect(f.api.workspaces).toHaveBeenCalledWith({ projectId: 'p-a' })
  expect(element.querySelector('[data-native-workspace-select]')).not.toBeNull()
  expect(element.querySelector('input')).toBeNull()
  expect(element.textContent).toContain('My project folder')
  await click('authorize')
  expect(f.api.authorize).toHaveBeenCalledWith({ projectId: 'p-a', workspaceId: 'w-1' })
})

it('reveals execution when Main becomes ready after the initial document load', async () => {
  const f = fixture()
  vi.mocked(f.api.enabled).mockResolvedValue(false)
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={f.api} />)
  )
  expect(element.textContent).toBe('')
  vi.mocked(f.api.enabled).mockResolvedValue(true)
  await act(async () => f.invalidate())
  expect(element.textContent).toContain('Project execution')
  expect(f.api.enabled).toHaveBeenCalledTimes(2)
})
