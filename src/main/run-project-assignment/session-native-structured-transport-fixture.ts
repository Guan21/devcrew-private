import { vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex/codex-app-server-connection'
import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'
import {
  createSessionNativeStructuredTransport,
  type SessionNativeStructuredTransportDependencies
} from './session-native-structured-transport'

export const identity: SessionNativeAttemptIdentity = {
  projectId: 'project',
  workspaceId: 'workspace',
  runId: 'run',
  taskId: 'task',
  attemptId: 'attempt',
  authorizationEpoch: 'epoch',
  authorizationSessionId: 'document',
  grantId: 'grant',
  agentInstanceId: 'child',
  generation: 1,
  requestId: 'request'
}
export const launch = { command: 'pinned-codex', args: ['app-server'], cwd: 'E:/isolated', env: {} }
export function fixture(overrides: Partial<SessionNativeStructuredTransportDependencies> = {}) {
  const abort = new AbortController()
  let current = true
  let handlers: CodexAppServerConnectionHandlers = {}
  const close = vi.fn(async () => true)
  const request = vi.fn(
    async (method: string, _params?: Record<string, unknown>): Promise<unknown> =>
      method === 'thread/start' ? { thread: { id: 'thread' } } : { turn: { id: 'turn' } }
  )
  const connection: CodexAppServerConnection = {
    pid: 42,
    closed: false,
    request,
    close,
    notify: vi.fn(),
    respond: vi.fn(),
    respondWithError: vi.fn()
  }
  const openConnection = vi.fn(
    async (_launch: unknown, observed: CodexAppServerConnectionHandlers = {}) => {
      handlers = observed
      return connection
    }
  )
  const owner = createSessionNativeStructuredTransport({
    identity,
    launch,
    signal: abort.signal,
    current: () => current,
    now: () => 100,
    openConnection,
    acceptsConnection: async () => true,
    ...overrides
  })
  const emit = (method: string, params: unknown) => handlers.onNotification?.(method, params)
  const started = (turnId = 'turn', threadId = 'thread') =>
    emit('turn/started', { threadId, turn: { id: turnId } })
  const item = (text = 'OK', turnId = 'turn', id = 'answer') =>
    emit('item/completed', { threadId: 'thread', turnId, item: { id, type: 'agentMessage', text } })
  const complete = (status: string | undefined = 'completed', turnId = 'turn') =>
    emit('turn/completed', { threadId: 'thread', turn: { id: turnId, status } })
  return {
    owner,
    abort,
    close,
    request,
    openConnection,
    connection,
    emit,
    started,
    item,
    complete,
    revoke: () => {
      current = false
    }
  }
}
