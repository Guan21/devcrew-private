// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionNativeExecutionApi } from '../../shared/session-native-execution'
import { SessionNativeExecutionPanel } from '../../renderer/src/components/project-map/SessionNativeExecutionPanel'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeStructuredOperation } from './session-native-structured-operation'

let root: Root, element: HTMLDivElement
const cleanups: (() => void)[] = []
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})
afterEach(async () => {
  await act(async () => root.unmount())
  for (const stop of cleanups.splice(0)) {
    stop()
  }
  element.remove()
  vi.unstubAllGlobals()
})
function fixture(terminalState: 'succeeded' | 'failed' = 'succeeded') {
  const db = new OrchestrationDb(':memory:')
  const results = new SessionNativeAttemptResults(db)
  const verifyEnvironment = vi.fn(async () => true)
  const proof = Object.freeze({
    projectId: 'p-a',
    workspaceId: 'w-1',
    grantId: 'grant',
    ownershipEpoch: 'epoch',
    sessionId: 'document',
    expiresAt: 60000,
    canonicalRoot: 'E:/qa'
  })
  const document = {}
  const c = createSessionNativeStructuredOperation({
    db,
    results,
    source: { current: () => proof, subscribe: () => () => {} },
    document: { current: () => document },
    enabled: () => true,
    now: () => 1,
    readLaunch: () => ({
      launch: { command: 'fixture', args: [], cwd: proof.canonicalRoot },
      current: () => true,
      verifyEnvironment,
      readChildEvidence: () => null,
      acceptsConnection: async () => true
    }),
    createTransport: ({ identity }) => ({
      start: async () => {},
      close: async () => true,
      cleanupState: () => 'exited',
      bind: () => ({
        provider: 'codex',
        providerSessionId: 'thread',
        providerThreadId: 'thread',
        providerTurnId: 'turn',
        startedAt: 1,
        subscribe(listener) {
          listener({
            ...identity,
            provider: 'codex',
            providerSessionId: 'thread',
            providerThreadId: 'thread',
            providerTurnId: 'turn',
            event: 'turn/completed',
            source: 'main-owned-provider',
            terminalState,
            result: terminalState === 'failed' ? 'fixture provider failed' : 'OK',
            observedAt: 2
          })
          return () => {}
        }
      })
    })
  })
  cleanups.push(() => {
    c.dispose()
    db.close()
  })
  const api: SessionNativeExecutionApi = {
    enabled: async () => true,
    authorize: async () => ({ availability: 'NOT_PROVEN' }),
    prepare: (scope) => c.prepare(scope),
    submit: (scope) => c.submit(scope.operationRef),
    read: async (scope) => c.read(scope.projectId) ?? { availability: 'NOT_PROVEN' },
    readAttempt: async (selector) => results.read(selector),
    revoke: async () => c.revoke(),
    // This is the actual Main bridge: operation subscription sends isolated-native:invalidated.
    onInvalidated: (listener) => c.subscribe(listener)
  }
  return { c, api, verifyEnvironment }
}
async function render(api: SessionNativeExecutionApi) {
  await act(async () =>
    root.render(<SessionNativeExecutionPanel projectId="p-a" workspaceId="w-1" api={api} />)
  )
}
async function click(action: string) {
  await act(async () =>
    element.querySelector<HTMLButtonElement>(`[data-native-${action}]`)!.click()
  )
}
it('retains the real controller PREPARED response across the Main invalidation bridge', async () => {
  const f = fixture()
  await render(f.api)
  await click('prepare')
  expect(element.textContent).toContain('PREPARED')
  expect(element.querySelector<HTMLButtonElement>('[data-native-submit]')!.disabled).toBe(false)
})
it('retains the real controller completed attempt response and still clears immediately on revoke', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p-a', workspaceId: 'w-1' })
  f.api.prepare = async () => ready
  await render(f.api)
  await click('prepare')
  await click('submit')
  expect(element.querySelector('[data-native-proof]')).not.toBeNull()
  expect(element.textContent).toContain('qa-structured:')
  await act(async () => f.c.revoke())
  expect(element.querySelector('[data-native-proof]')).toBeNull()
})

it('shows a rejected environment reason from the real controller response', async () => {
  const f = fixture()
  f.verifyEnvironment.mockResolvedValue(false)
  await render(f.api)
  await click('prepare')
  expect(element.textContent).toContain('FAILED')
  expect(element.textContent).toContain('OFFLINE_ENGINE_UNPROVEN')
  expect(element.querySelector<HTMLButtonElement>('[data-native-submit]')!.disabled).toBe(true)
})

it('shows the exact immutable provider failure without labeling the result successful', async () => {
  const f = fixture('failed')
  await render(f.api)
  await click('prepare')
  await click('submit')
  const button = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent === 'Read result'
  )!
  await act(async () => button.click())
  expect(element.textContent).toContain('State: failed')
  expect(element.textContent).toContain('fixture provider failed')
  expect(element.textContent).not.toContain('State: succeeded')
})
