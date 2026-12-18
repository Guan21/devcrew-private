import {
  parseSharedContextJsonV1,
  type ContextProvider,
  type SharedContextParseResult,
  type SharedContextV1
} from './context-v1'

type ExpectedHandoff = Readonly<{
  projectId: string
  taskId: string
  contextId: string
  targetProvider: ContextProvider
  revision: number
}>

type ManualHandoff = SharedContextV1 & {
  kind: 'handoff'
  taskId: string
  targetProvider: ContextProvider
}

export type ManualHandoffReadResult =
  | { ok: true; value: ManualHandoff }
  | Extract<SharedContextParseResult, { ok: false }>
  | { ok: false; reason: 'not_handoff' | 'scope_mismatch' | 'revision_mismatch' }

/** Match a manually supplied file to the receiver's independently chosen scope and revision. */
export function readManualContextHandoff(
  json: string,
  expected: ExpectedHandoff,
  nowMs: number
): ManualHandoffReadResult {
  const parsed = parseSharedContextJsonV1(json, nowMs)
  if (!parsed.ok) {
    return parsed
  }
  const { kind, taskId, targetProvider, projectId, contextId, revision } = parsed.value
  if (kind !== 'handoff' || taskId === null || targetProvider === null) {
    return { ok: false, reason: 'not_handoff' }
  }
  if (
    projectId !== expected.projectId ||
    taskId !== expected.taskId ||
    contextId !== expected.contextId ||
    targetProvider !== expected.targetProvider
  ) {
    return { ok: false, reason: 'scope_mismatch' }
  }
  if (revision !== expected.revision) {
    return { ok: false, reason: 'revision_mismatch' }
  }
  return { ok: true, value: { ...parsed.value, kind, taskId, targetProvider } }
}
