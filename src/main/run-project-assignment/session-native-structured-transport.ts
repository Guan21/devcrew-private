import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'
import {
  openCodexAppServerConnection,
  type CodexAppServerConnection,
  type CodexAppServerLaunch
} from '../codex/codex-app-server-connection'
import { openCodexThread } from '../codex/codex-structured-thread-open'
import { startCodexTurn } from '../codex/codex-structured-turn-start'
import { readCodexThreadId, readCodexTurnId } from '../codex/codex-structured-thread-facts'
import {
  createSessionNativeStructuredCompletion,
  hasConsistentSessionNativeProviderIds,
  type SessionNativeStructuredFailureReason
} from './session-native-structured-completion'
import { SESSION_NATIVE_PROMPT } from './session-native-operation-contracts'
import { createSessionNativeOfflineTool } from './session-native-offline-tool'
import { sessionNativeThreadOptions } from './session-native-thread-options'
import { createSessionNativeRetiredTerminalAudit } from './session-native-structured-operation-state'

export type SessionNativeStructuredTransportDependencies = {
  identity: SessionNativeAttemptIdentity
  prompt?: string
  personal?: boolean
  readThreadConfig?(): Readonly<Record<string, unknown>> | null
  launch: CodexAppServerLaunch & { cwd: string }
  signal: AbortSignal
  // A trusted Main caller must own launch isolation and the complete live authorization chain.
  current(): boolean
  verifyEnvironment?(): Promise<boolean>
  acceptsConnection?(
    connection: CodexAppServerConnection,
    identity: SessionNativeAttemptIdentity
  ): Promise<boolean>
  now?(): number
  recordToolEvidence?(evidence: object): void
  recordRetiredTerminalEvidence?(evidence: object): void
  recordProviderErrorEvidence?(evidence: object): void
  onInvalidated?(reason: SessionNativeStructuredFailureReason): void
  openConnection?: typeof openCodexAppServerConnection
}

// Inert and deliberately uninstalled: transport ownership is not an offline launch issuer.
export function createSessionNativeStructuredTransport(
  d: SessionNativeStructuredTransportDependencies
) {
  const personal = d.personal === true
  const prompt = personal ? d.prompt : SESSION_NATIVE_PROMPT
  const cancellation = new AbortController()
  const identity = Object.freeze({ ...d.identity })
  const launch = Object.freeze({
    ...d.launch,
    args: [...d.launch.args],
    env: { ...d.launch.env },
    ...(d.launch.envToDelete ? { envToDelete: [...d.launch.envToDelete] } : {})
  })
  const fields: (keyof SessionNativeAttemptIdentity)[] = [
    'projectId',
    'workspaceId',
    'runId',
    'taskId',
    'attemptId',
    'authorizationEpoch',
    'authorizationSessionId',
    'grantId',
    'agentInstanceId',
    'generation',
    'requestId'
  ]
  const validIdentity =
    Object.keys(identity).length === fields.length &&
    fields.every((key) => {
      const value = identity[key]
      return key === 'generation'
        ? Number.isSafeInteger(value) && (value as number) >= 0
        : typeof value === 'string' && value.trim().length > 0 && value.length <= 512
    })
  let consumed = false,
    retired = false,
    sent = false,
    lastTime = -Infinity,
    requestedAt = 0
  let connection: CodexAppServerConnection | undefined
  let acquiring: Promise<CodexAppServerConnection> | undefined
  let closing: Promise<boolean> | undefined
  let cleanup: 'not-started' | 'pending' | 'exited' | 'unverifiable' = 'not-started'
  const clock = () => {
    const time = (d.now ?? Date.now)()
    if (!Number.isFinite(time) || time < 0 || time < lastTime) {
      throw new Error('SOURCE_CLOCK_UNVERIFIABLE')
    }
    lastTime = time
    return time
  }
  const live = (): boolean => {
    try {
      clock()
      if (
        !retired &&
        validIdentity &&
        !d.signal.aborted &&
        (!connection || !connection.closed) &&
        d.current()
      ) {
        return true
      }
    } catch {
      /* Invalid authorization or clock cannot retain observation authority. */
    }
    invalidate()
    return false
  }
  const completion = createSessionNativeStructuredCompletion({
    identity,
    live,
    invalidate,
    recordProviderErrorEvidence: d.recordProviderErrorEvidence
  })
  const tool = createSessionNativeOfflineTool({
    connection: () => connection,
    current: live,
    verifyEnvironment: d.verifyEnvironment,
    recordEvidence: (event) => d.recordToolEvidence?.({ ...event, identity }),
    invalidate
  })
  const retiredTerminalAudit = createSessionNativeRetiredTerminalAudit({
    identity,
    recordEvidence: d.recordRetiredTerminalEvidence
  })
  function invalidate(
    reason: SessionNativeStructuredFailureReason = 'STRUCTURED_TRANSPORT_INVALIDATED'
  ) {
    if (retired) {
      return
    }
    void close()
    d.onInvalidated?.(reason)
  }
  function check() {
    if (!live()) {
      throw new Error('STRUCTURED_OPERATION_REVOKED')
    }
  }
  function close(): Promise<boolean> {
    retired = true
    completion.clear()
    cancellation.abort()
    d.signal.removeEventListener('abort', onAbort)
    if (closing) {
      return closing
    }
    cleanup = 'pending'
    closing = (async () => {
      try {
        const child = connection ?? (await acquiring)
        const exited = child ? await child.close() : true
        // Connection/root exit proof does not attest every detached descendant is gone.
        cleanup = exited ? 'exited' : 'unverifiable'
        return exited
      } catch {
        cleanup = 'unverifiable'
        return false
      }
    })()
    return closing
  }
  const onAbort = () => void close()
  d.signal.addEventListener('abort', onAbort, { once: true })
  return {
    bind: completion.source.bind,
    cleanupState: () => cleanup,
    close,
    async start(): Promise<void> {
      if (consumed) {
        throw new Error('STRUCTURED_OPERATION_CONSUMED')
      }
      consumed = true
      try {
        check()
        if (
          typeof prompt !== 'string' ||
          !prompt.trim() ||
          prompt.length > 8000 ||
          prompt.includes('\0')
        ) {
          throw new Error('INVALID_PROMPT')
        }
        if (!d.acceptsConnection) {
          throw new Error('STRUCTURED_CHILD_ATTESTATION_UNAVAILABLE')
        }
        const open = d.openConnection ?? openCodexAppServerConnection
        acquiring = Promise.resolve().then(() => {
          check()
          return open(
            { ...launch, admission: { signal: cancellation.signal, check } },
            {
              onNotification(method, params) {
                if (!live()) {
                  retiredTerminalAudit.observe(method, params)
                  return
                }
                if (
                  !sent &&
                  ['turn/started', 'item/completed', 'turn/completed', 'error'].includes(method)
                ) {
                  invalidate()
                  return
                }
                try {
                  completion.observe(method, params, clock())
                } catch {
                  invalidate()
                }
              },
              onServerRequest: (request) => {
                if (!sent || personal) {
                  invalidate()
                } else {
                  tool.receive(request)
                }
              },
              onUnhandledFrame: () => invalidate(),
              onExit: () => invalidate('STRUCTURED_PROVIDER_EXITED')
            }
          )
        })
        connection = await acquiring
        check()
        const child = connection
        if (!(await d.acceptsConnection(child, identity))) {
          throw new Error('STRUCTURED_CHILD_ATTESTATION_DENIED')
        }
        check()
        const request: CodexAppServerConnection['request'] = async (method, params, options) => {
          if (d.verifyEnvironment && !(await d.verifyEnvironment())) {
            throw new Error('STRUCTURED_ENVIRONMENT_CHANGED')
          }
          check()
          if (child !== connection || child.closed) {
            throw new Error('STRUCTURED_CHILD_CHANGED')
          }
          if (method === 'turn/start') {
            sent = true
            requestedAt = clock()
          }
          // Production request writes synchronously; no await separates admission from stdin.
          const response = await child.request(
            method,
            method === 'thread/start'
              ? sessionNativeThreadOptions(params ?? {}, personal, d.readThreadConfig)
              : params,
            options
          )
          check()
          if (!hasConsistentSessionNativeProviderIds(response)) {
            throw new Error('STRUCTURED_PROVIDER_ID_CONFLICT')
          }
          if (method === 'turn/start' && !readCodexTurnId(response)) {
            throw new Error('STRUCTURED_TURN_RESPONSE_UNNAMED')
          }
          return response
        }
        const opened = await openCodexThread(
          { request },
          { cwd: launch.cwd, resumeThreadId: null },
          undefined
        )
        check()
        const host = {
          connection: {
            request: async (...args: Parameters<typeof request>) => {
              const response = await request(...args)
              const returnedThread = readCodexThreadId(response)
              if (returnedThread && returnedThread !== opened.threadId) {
                throw new Error('STRUCTURED_THREAD_CHANGED')
              }
              if (args[0] === 'turn/start') {
                retiredTerminalAudit.bind(opened.threadId, readCodexTurnId(response)!, child.pid)
              }
              return response
            }
          },
          threadId: opened.threadId,
          options: new Map<string, string>(),
          turnIdWaiters: [] as ((turnId: string) => void)[]
        }
        const turn = await startCodexTurn(host, {
          clientMessageId: identity.requestId,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: prompt }]
          }
        })
        check()
        if (!turn) {
          throw new Error('STRUCTURED_TURN_UNNAMED')
        }
        completion.bindTurn(opened.threadId, turn, requestedAt)
        tool.bind(opened.threadId, turn)
        check()
      } catch (error) {
        await close()
        throw error
      }
    }
  }
}
