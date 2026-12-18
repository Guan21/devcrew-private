import type { IpcMainInvokeEvent } from 'electron'
import type { SessionNativeAttemptSummary } from '../../shared/session-native-execution'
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
    prepare(scope: { projectId: string; workspaceId: string; prompt?: string }): Promise<unknown>
    submit(reference: string): Promise<unknown>
    read(projectId: string): unknown
    revoke(): unknown
  }
  listAttempts?(scope: {
    projectId: string
    workspaceId: string
  }): readonly SessionNativeAttemptSummary[]
  listWorkspaces?(projectId: string): readonly { id: string; label: string }[]
  read?: (projectId: string) => unknown
  readAttempt?: (selector: SessionNativeAttemptSelector) => SessionNativeAttemptResult
}
const unavailable = () => ({ availability: 'NOT_PROVEN' as const })
const blocked = () => ({ ...unavailable(), state: 'BLOCKED' as const })
function scope(
  value: unknown,
  withPrompt = false
): { projectId: string; workspaceId: string; prompt?: string } | null {
  try {
    const hasPrompt =
      withPrompt && !!value && typeof value === 'object' && Object.hasOwn(value, 'prompt')
    const parsed = parseAssignmentArgs(value, [
      'projectId',
      'workspaceId',
      ...(hasPrompt ? ['prompt'] : [])
    ])
    if (
      hasPrompt &&
      (typeof parsed.prompt !== 'string' ||
        !parsed.prompt.trim() ||
        parsed.prompt.length > 8000 ||
        parsed.prompt.includes('\0'))
    ) {
      return null
    }
    return isAssignmentId(parsed.projectId) && isAssignmentId(parsed.workspaceId)
      ? {
          projectId: parsed.projectId,
          workspaceId: parsed.workspaceId,
          ...(hasPrompt ? { prompt: parsed.prompt as string } : {})
        }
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
    listAttempts: (
      event: IpcMainInvokeEvent,
      value: unknown
    ): readonly SessionNativeAttemptSummary[] => {
      if (!d.enabled(event) || !d.document.current()) {
        return []
      }
      const parsed = scope(value)
      if (!parsed || d.source?.current?.(parsed.workspaceId)?.projectId !== parsed.projectId) {
        return []
      }
      try {
        return d.listAttempts?.(parsed) ?? []
      } catch {
        return []
      }
    },
    workspaces: (
      event: IpcMainInvokeEvent,
      value: unknown
    ): readonly { id: string; label: string }[] => {
      if (!d.enabled(event) || !d.document.current()) {
        return []
      }
      try {
        const parsed = parseAssignmentArgs(value, ['projectId'])
        return isAssignmentId(parsed.projectId) ? (d.listWorkspaces?.(parsed.projectId) ?? []) : []
      } catch {
        return []
      }
    },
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
      const parsed = scope(value, true)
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
