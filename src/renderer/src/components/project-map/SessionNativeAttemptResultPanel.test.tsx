// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionNativeAttemptSnapshot } from '../../../../shared/session-native-attempt-result'
import type { SessionNativeExecutionApi } from '../../../../shared/session-native-execution'
import { SessionNativeAttemptResultPanel } from './SessionNativeAttemptResultPanel'

let root: Root, element: HTMLDivElement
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
function snapshot(attemptId = 'attempt-a'): SessionNativeAttemptSnapshot {
  return {
    projectId: 'project-a',
    workspaceId: 'workspace-a',
    runId: 'run-a',
    taskId: 'task-a',
    attemptId,
    authorizationEpoch: 'epoch-a',
    authorizationSessionId: 'session-a',
    grantId: 'grant-a',
    agentInstanceId: 'agent-a',
    generation: 1,
    requestId: 'request-a',
    provider: 'codex',
    providerSessionId: 'provider-session-a',
    providerThreadId: 'thread-a',
    providerTurnId: 'turn-a',
    event: 'turn/completed',
    source: 'main-owned-provider',
    terminalState: 'succeeded',
    observedAt: 1,
    receivedAt: 2,
    result: `marker-${attemptId}`,
    resultSha256: 'a'.repeat(64)
  }
}
function fixture() {
  let invalidated = () => {}
  const readAttempt = vi.fn<NonNullable<SessionNativeExecutionApi['readAttempt']>>(
    async (scope) => ({
      availability: 'PROVEN',
      snapshot: snapshot(scope.attemptId)
    })
  )
  const api: SessionNativeExecutionApi = {
    readAttempt,
    enabled: vi.fn(async () => false),
    authorize: vi.fn(async () => ({ availability: 'NOT_PROVEN' as const })),
    prepare: vi.fn(async () => ({
      availability: 'NOT_PROVEN' as const,
      state: 'BLOCKED' as const
    })),
    submit: vi.fn(async () => ({ availability: 'NOT_PROVEN' as const, state: 'BLOCKED' as const })),
    read: vi.fn(async () => ({ availability: 'NOT_PROVEN' as const })),
    revoke: vi.fn(async () => {}),
    onInvalidated: (listener) => {
      invalidated = listener
      return () => {
        invalidated = () => {}
      }
    }
  }
  return { api, readAttempt, invalidate: () => invalidated() }
}
async function render(
  api: SessionNativeExecutionApi,
  currentAttemptId = 'attempt-a',
  projectId = 'project-a'
) {
  await act(async () =>
    root.render(
      <SessionNativeAttemptResultPanel
        api={api}
        projectId={projectId}
        workspaceId="workspace-a"
        currentAttemptId={currentAttemptId}
      />
    )
  )
}
async function select(value: string) {
  await act(async () => {
    const input = element.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function read() {
  await act(async () => element.querySelector<HTMLButtonElement>('button')!.click())
}
it('reads the selected attempt without invoking execution or write operations', async () => {
  const f = fixture()
  await render(f.api)
  await read()
  expect(f.readAttempt).toHaveBeenCalledWith({
    projectId: 'project-a',
    workspaceId: 'workspace-a',
    attemptId: 'attempt-a'
  })
  for (const value of [
    'succeeded',
    'marker-attempt-a',
    'Saved structured execution',
    'project-a',
    'workspace-a',
    'run-a',
    'task-a',
    'codex',
    'agent-a',
    'request-a',
    'thread-a',
    'turn-a',
    'a'.repeat(64)
  ]) {
    expect(element.textContent).toContain(value)
  }
  for (const operation of [f.api.authorize, f.api.prepare, f.api.submit, f.api.revoke]) {
    expect(operation).not.toHaveBeenCalled()
  }
})
it.each(['attemptId', 'projectId', 'workspaceId'] as const)(
  'rejects a mismatched %s',
  async (field) => {
    const f = fixture()
    f.readAttempt.mockResolvedValue({
      availability: 'PROVEN',
      snapshot: { ...snapshot(), [field]: 'wrong' }
    })
    await render(f.api)
    await read()
    expect(element.textContent).toContain('NOT_PROVEN')
    expect(element.textContent).not.toContain('marker-attempt-a')
  }
)
it('discards an old response after changing the selected attempt', async () => {
  const f = fixture()
  let finish!: (
    value: Awaited<ReturnType<NonNullable<SessionNativeExecutionApi['readAttempt']>>>
  ) => void
  f.readAttempt.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await render(f.api)
  await read()
  await select('attempt-b')
  await act(async () => finish({ availability: 'PROVEN', snapshot: snapshot() }))
  expect(element.textContent).not.toContain('marker-attempt-a')
  await read()
  expect(element.textContent).toContain('marker-attempt-b')
})
it('keeps a historical attempt selectable after a retry', async () => {
  const f = fixture()
  await render(f.api)
  await read()
  await render(f.api, 'attempt-b')
  expect(element.querySelector('input')!.value).toBe('attempt-a')
  expect(element.textContent).toContain('marker-attempt-a')
  await select('attempt-b')
  await read()
  expect(element.textContent).toContain('marker-attempt-b')
  await select('attempt-a')
  await read()
  expect(element.textContent).toContain('marker-attempt-a')
})
it('retains a selected historical result when current proof expires', async () => {
  const f = fixture()
  await render(f.api, 'attempt-b')
  await select('attempt-a')
  await read()
  await act(async () =>
    root.render(
      <SessionNativeAttemptResultPanel
        api={f.api}
        projectId="project-a"
        workspaceId="workspace-a"
      />
    )
  )
  expect(element.querySelector('input')!.value).toBe('attempt-a')
  expect(element.textContent).toContain('marker-attempt-a')
  await act(async () => f.invalidate())
  expect(element.querySelector('input')!.value).toBe('attempt-a')
  expect(element.textContent).not.toContain('marker-attempt-a')
})
it.each([
  { requestId: '' },
  { providerThreadId: '' },
  { providerTurnId: '' },
  { authorizationEpoch: '' },
  { agentInstanceId: '' },
  { resultSha256: 'invalid' },
  { resultSha256: 'g'.repeat(64) },
  { generation: Number.NaN },
  { observedAt: Infinity },
  { result: { untrusted: 'value' } }
])('rejects malformed result fields %j', async (fields) => {
  const f = fixture()
  f.readAttempt.mockResolvedValue({
    availability: 'PROVEN',
    snapshot: { ...snapshot(), ...fields } as SessionNativeAttemptSnapshot
  })
  await render(f.api)
  await read()
  expect(element.textContent).toContain('NOT_PROVEN')
  expect(element.textContent).not.toContain('marker-attempt-a')
})
it('clears on invalidation, retains selection and rejects pending completion', async () => {
  const f = fixture()
  await render(f.api)
  await read()
  let finish!: (
    value: Awaited<ReturnType<NonNullable<SessionNativeExecutionApi['readAttempt']>>>
  ) => void
  f.readAttempt.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await read()
  await act(async () => f.invalidate())
  await act(async () => finish({ availability: 'PROVEN', snapshot: snapshot() }))
  expect(element.querySelector('input')!.value).toBe('attempt-a')
  expect(element.textContent).not.toContain('marker-attempt-a')
})
it('rejects a pending response after changing project scope', async () => {
  const f = fixture()
  let finish!: (
    value: Awaited<ReturnType<NonNullable<SessionNativeExecutionApi['readAttempt']>>>
  ) => void
  f.readAttempt.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await render(f.api)
  await read()
  await render(f.api, 'attempt-a', 'project-b')
  await act(async () => finish({ availability: 'PROVEN', snapshot: snapshot() }))
  expect(element.textContent).not.toContain('marker-attempt-a')
})
it('hides when the attempt reader is unavailable', async () => {
  await render({ ...fixture().api, readAttempt: undefined })
  expect(element.textContent).toBe('')
})

it('reopens a saved result by choosing Main history without entering an attempt ID', async () => {
  const f = fixture()
  f.api.listAttempts = vi.fn<NonNullable<SessionNativeExecutionApi['listAttempts']>>(async () => [
    {
      attemptId: 'saved-attempt',
      runId: 'run-a',
      taskId: 'task-a',
      terminalState: 'succeeded',
      receivedAt: 2
    }
  ])
  await render(f.api, '')
  expect(element.querySelector('input')).toBeNull()
  await act(async () => element.querySelector<HTMLButtonElement>('[data-native-history]')!.click())
  expect(f.api.listAttempts).toHaveBeenCalledWith({
    projectId: 'project-a',
    workspaceId: 'workspace-a'
  })
  expect(element.querySelector('[data-native-attempt-select]')).not.toBeNull()
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-native-read-result]')!.click()
  )
  expect(f.readAttempt).toHaveBeenCalledWith({
    projectId: 'project-a',
    workspaceId: 'workspace-a',
    attemptId: 'saved-attempt'
  })
  expect(element.textContent).toContain('marker-saved-attempt')
})

it('discards history choices returned after authorization invalidation', async () => {
  const f = fixture()
  let finish!: (
    value: Awaited<ReturnType<NonNullable<SessionNativeExecutionApi['listAttempts']>>>
  ) => void
  f.api.listAttempts = vi.fn<NonNullable<SessionNativeExecutionApi['listAttempts']>>(
    () =>
      new Promise<Awaited<ReturnType<NonNullable<SessionNativeExecutionApi['listAttempts']>>>>(
        (resolve) => {
          finish = resolve
        }
      )
  )
  await render(f.api, '')
  await act(async () => element.querySelector<HTMLButtonElement>('[data-native-history]')!.click())
  await act(async () => f.invalidate())
  await act(async () =>
    finish([
      {
        attemptId: 'late-saved',
        runId: 'r',
        taskId: 't',
        terminalState: 'succeeded',
        receivedAt: 2
      }
    ])
  )
  expect(element.textContent).not.toContain('late-saved')
})
