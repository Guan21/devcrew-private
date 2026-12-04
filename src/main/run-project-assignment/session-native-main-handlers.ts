import type { IpcMainInvokeEvent } from 'electron'
import { isAssignmentId, parseAssignmentArgs } from './assignment-request'
import type {
  SessionNativeAttemptResult,
  SessionNativeAttemptSelector
} from '../../shared/session-native-attempt-result'

type Dependencies = {
  enabled(event: IpcMainInvokeEvent): boolean
  document: { current(): object | null }
  source?: {
    authorize(projectId: string, workspaceId: string): Promise<unknown>
    revoke(): void
    current?(workspaceId: string): { projectId: string } | null
  }
  operations?: {
    canAuthorize(): boolean
    prepare(scope: { projectId: string; workspaceId: string }): Promise<unknown>
    submit(reference: string): Promise<unknown>
    read(projectId: string): unknown
    revoke(): unknown
  }
  read?: (projectId: string) => unknown
  readAttempt?: (selector: SessionNativeAttemptSelector) => SessionNativeAttemptResult
}
const unavailable = () => ({ availability: 'NOT_PROVEN' as const })
const blocked = () => ({ ...unavailable(), state: 'BLOCKED' as const })
function scope(value: unknown): { projectId: string; workspaceId: string } | null {
  try {
    const parsed = parseAssignmentArgs(value, ['projectId', 'workspaceId'])
    return isAssignmentId(parsed.projectId) && isAssignmentId(parsed.workspaceId)
      ? { projectId: parsed.projectId, workspaceId: parsed.workspaceId }
      : null
  } catch {
    return null
  }
}

export function createSessionNativeMainHandlers(d: Dependencies) {
  let authorizing = false
  let revision = 0
  const current = (event: IpcMainInvokeEvent, epoch: object | null, expected: number) =>
    !!epoch && d.enabled(event) && d.document.current() === epoch && revision === expected
  return {
    enabled: (event: IpcMainInvokeEvent) => d.enabled(event),
    readAttempt: (event: IpcMainInvokeEvent, value: unknown): SessionNativeAttemptResult => {
      const denied = (): SessionNativeAttemptResult => ({
        availability: 'NOT_PROVEN',
        reason: 'AUTHORIZATION_REQUIRED'
      })
      if (!d.enabled(event) || !d.document.current()) {
        return denied()
      }
      try {
        const parsed = parseAssignmentArgs(value, ['projectId', 'workspaceId', 'attemptId'])
        if (![parsed.projectId, parsed.workspaceId, parsed.attemptId].every(isAssignmentId)) {
          return denied()
        }
        const selector = parsed as SessionNativeAttemptSelector
        if (d.source?.current?.(selector.workspaceId)?.projectId !== selector.projectId) {
          return denied()
        }
        return d.readAttempt?.(selector) ?? denied()
      } catch {
        return denied()
      }
    },
    authorize: async (event: IpcMainInvokeEvent, value: unknown) => {
      const parsed = scope(value)
      if (
        !d.enabled(event) ||
        !parsed ||
        authorizing ||
        !d.source ||
        !d.operations?.canAuthorize()
      ) {
        return unavailable()
      }
      authorizing = true
      const epoch = d.document.current(),
        expected = revision
      try {
        await d.source.authorize(parsed.projectId, parsed.workspaceId)
        return current(event, epoch, expected)
          ? (d.read?.(parsed.projectId) ?? unavailable())
          : unavailable()
      } catch {
        return unavailable()
      } finally {
        authorizing = false
      }
    },
    prepare: async (event: IpcMainInvokeEvent, value: unknown) => {
      const parsed = scope(value)
      if (!d.enabled(event) || !parsed || authorizing || !d.operations) {
        return blocked()
      }
      const epoch = d.document.current(),
        expected = revision
      try {
        const result = await d.operations.prepare(parsed)
        return current(event, epoch, expected) ? result : { ...unavailable(), state: 'REVOKED' }
      } catch {
        return { ...unavailable(), state: 'FAILED' }
      }
    },
    submit: async (event: IpcMainInvokeEvent, value: unknown) => {
      if (!d.enabled(event) || authorizing || !d.operations) {
        return blocked()
      }
      try {
        const parsed = parseAssignmentArgs(value, ['operationRef'])
        if (!isAssignmentId(parsed.operationRef)) {
          return blocked()
        }
        const epoch = d.document.current(),
          expected = revision
        const result = await d.operations.submit(parsed.operationRef)
        return current(event, epoch, expected) ? result : { ...unavailable(), state: 'REVOKED' }
      } catch {
        return { ...unavailable(), state: 'FAILED' }
      }
    },
    read: (event: IpcMainInvokeEvent, value: unknown) => {
      if (!d.enabled(event)) {
        return unavailable()
      }
      try {
        const parsed = parseAssignmentArgs(value, ['projectId'])
        return isAssignmentId(parsed.projectId)
          ? (d.operations?.read(parsed.projectId) ?? d.read?.(parsed.projectId) ?? unavailable())
          : unavailable()
      } catch {
        return unavailable()
      }
    },
    revoke: (event: IpcMainInvokeEvent) => {
      if (d.enabled(event)) {
        revision++
        d.operations?.revoke()
        d.source?.revoke()
      }
    }
  }
}
