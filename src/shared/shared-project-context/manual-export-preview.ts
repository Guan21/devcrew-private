import {
  parseSharedContextV1,
  SHARED_CONTEXT_V1_MAX_BYTES,
  type ContextProvider,
  type SharedContextV1
} from './context-v1'

/**
 * #145 C2-PURE: Construct a bounded, manual/unverified Context preview.
 *
 * This is not an authorization or consent API. Every caller-controlled selector
 * and candidate field is UNTRUSTED. A future approved Electron Main exporter must
 * independently authenticate the selected Project/Task and current document/session
 * before and after asynchronous file/destination operations.
 *
 * No fs, network, IPC, database, auth grant, or authoritative state mutation.
 */
export type ManualContextExportSelection = {
  readonly projectId: string
  readonly taskId: string | null
  readonly kind: 'project-context' | 'handoff'
  readonly targetProvider: ContextProvider | null
  /** UI generation, not an authenticated catalog/assignment revision. */
  readonly selectionGeneration: number
}

export type ManualContextExportCandidate = {
  readonly contextId: string
  readonly projectId: string
  readonly taskId: string | null
  readonly kind: 'project-context' | 'handoff'
  readonly targetProvider: ContextProvider | null
  readonly revision: number
  readonly selectionGeneration: number
  readonly generatedAt: string
  readonly expiresAt: string
  readonly source: {
    readonly provider: ContextProvider
    readonly runId: string | null
    readonly provenance?: 'manual_unverified'
  }
  readonly content: SharedContextV1['content']
  /** Optional selected-scope snapshot from the offline Impact review session. */
  readonly impactWarnings?: readonly unknown[]
}

export type ManualContextExportPreview =
  | { readonly ok: true; readonly document: SharedContextV1; readonly json: string }
  | {
      readonly ok: false
      readonly reason:
        | 'invalid_input'
        | 'selection_mismatch'
        | 'stale_selection'
        | 'invalid_contract'
        | 'unsupported_version'
        | 'oversized'
        | 'expired'
    }

function object(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function copyStringList(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    !value.every((item: unknown) => typeof item === 'string')
  ) {
    return null
  }
  return value.slice() as string[]
}

const IMPACT_KINDS = new Set([
  'task_dependency',
  'module_change',
  'public_api_change',
  'shared_type_change',
  'schema_change',
  'package_dependency_change'
])

type ImpactProjection = {
  risks: string[]
  decisions: string[]
  remainingWork: string[]
  evidenceRefs: string[]
}

function appendUnique(base: string[], additions: string[]): string[] | null {
  const result = [...new Set([...base, ...additions])]
  return result.length <= 32 ? result : null
}

/** Project only the selected project's warnings; handoffs are task-scoped. */
function projectImpactWarnings(
  value: unknown,
  projectId: unknown,
  taskId: unknown,
  kind: unknown
): ImpactProjection | null {
  if (value === undefined) {
    return { risks: [], decisions: [], remainingWork: [], evidenceRefs: [] }
  }
  if (!Array.isArray(value) || value.length > 256) {
    return null
  }
  const risks: string[] = []
  const decisions: string[] = []
  const remainingWork: string[] = []
  const evidenceRefs: string[] = []
  for (const candidate of value) {
    if (!object(candidate)) {
      return null
    }
    if (candidate.projectId !== projectId) {
      continue
    }
    const impactedTaskIds = candidate.impactedTaskIds
    if (!Array.isArray(impactedTaskIds) || impactedTaskIds.length > 64) {
      return null
    }
    if (
      kind === 'handoff' &&
      candidate.sourceTaskId !== taskId &&
      !impactedTaskIds.includes(taskId)
    ) {
      continue
    }
    const ownerIds = copyStringList(candidate.ownerIds)
    const evidence = copyStringList(candidate.evidenceRefs)
    if (
      typeof candidate.warningId !== 'string' ||
      candidate.warningId.length === 0 ||
      candidate.warningId.length > 2048 ||
      candidate.warningId.trim() !== candidate.warningId ||
      typeof candidate.kind !== 'string' ||
      !IMPACT_KINDS.has(candidate.kind) ||
      typeof candidate.sourceTaskId !== 'string' ||
      candidate.sourceTaskId.length === 0 ||
      !impactedTaskIds.every((id: unknown) => typeof id === 'string') ||
      ownerIds === null ||
      ownerIds.length === 0 ||
      evidence === null ||
      candidate.status !== 'open' &&
        candidate.status !== 'acknowledged' &&
        candidate.status !== 'dismissed' ||
      typeof candidate.explanation !== 'string' ||
      candidate.explanation.length === 0 ||
      candidate.explanation.length > 2000 ||
      !Array.isArray(candidate.audit) ||
      candidate.audit.length > 256
    ) {
      return null
    }
    const taskSummary = [candidate.sourceTaskId, ...impactedTaskIds].join(', ')
    const ownerSummary = ownerIds.join(', ')
    const summary = `${candidate.kind} owner(s) ${ownerSummary}; tasks ${taskSummary}`
    if (summary.length > 512) {
      return null
    }
    if (candidate.status !== 'dismissed') {
      const risk = `${candidate.kind} (${candidate.status}): ${candidate.explanation}`
      if (risk.length > 512) {
        return null
      }
      risks.push(risk)
      remainingWork.push(summary)
    }
    const latest = candidate.audit.at(-1)
    if (latest !== undefined) {
      if (
        !object(latest) ||
        (latest.action !== 'acknowledged' &&
          latest.action !== 'dismissed' &&
          latest.action !== 'reopened') ||
        typeof latest.decidedAt !== 'string'
      ) {
        return null
      }
      decisions.push(`${candidate.kind} ${latest.action} at ${latest.decidedAt}`)
    }
    evidenceRefs.push(...evidence)
  }
  return { risks, decisions, remainingWork, evidenceRefs }
}

/**
 * Bounded metadata-only projection. An allowlist prevents accidental copying
 * of arbitrary nested fields (rawPrompt, accessToken, conversationHistory, etc).
 * It CANNOT recognize secrets inserted inside allowed free-text fields.
 * Preview must still undergo human review and Main policy/data minimization.
 */
export function buildManualContextExportPreview(
  selection: unknown,
  candidate: unknown,
  nowMs: number
): ManualContextExportPreview {
  try {
    return buildPreview(selection, candidate, nowMs)
  } catch {
    // Unknown in-process inputs may contain throwing accessors or Proxy traps.
    // Return no raw exception details or partially constructed document.
    return { ok: false, reason: 'invalid_input' }
  }
}

function buildPreview(
  selection: unknown,
  candidate: unknown,
  nowMs: number
): ManualContextExportPreview {
  if (!object(selection) || !object(candidate)) {
    return { ok: false, reason: 'invalid_input' }
  }
  // Capture the selected scope once; caller-owned accessors may change on read.
  const selected = {
    projectId: selection.projectId,
    taskId: selection.taskId,
    kind: selection.kind,
    targetProvider: selection.targetProvider,
    selectionGeneration: selection.selectionGeneration
  }
  if (
    !Number.isSafeInteger(selected.selectionGeneration) ||
    (selected.selectionGeneration as number) < 1 ||
    !Number.isSafeInteger(candidate.selectionGeneration) ||
    (candidate.selectionGeneration as number) < 1
  ) {
    return { ok: false, reason: 'invalid_input' }
  }
  if (candidate.selectionGeneration !== selected.selectionGeneration) {
    return { ok: false, reason: 'stale_selection' }
  }
  if (
    candidate.projectId !== selected.projectId ||
    candidate.taskId !== selected.taskId ||
    candidate.kind !== selected.kind ||
    candidate.targetProvider !== selected.targetProvider
  ) {
    return { ok: false, reason: 'selection_mismatch' }
  }
  const source = candidate.source
  const content = candidate.content
  if (!object(source) || !object(content)) {
    return { ok: false, reason: 'invalid_input' }
  }
  const provenance = source.provenance
  if (provenance !== undefined && provenance !== 'manual_unverified') {
    return { ok: false, reason: 'invalid_contract' }
  }

  const completedClaims = copyStringList(content.completedClaims)
  const decisions = copyStringList(content.decisions)
  const relevantFiles = copyStringList(content.relevantFiles)
  const evidenceRefs = copyStringList(content.evidenceRefs)
  const risks = copyStringList(content.risks)
  const remainingWork = copyStringList(content.remainingWork)
  if (
    completedClaims === null ||
    decisions === null ||
    relevantFiles === null ||
    evidenceRefs === null ||
    risks === null ||
    remainingWork === null
  ) {
    return { ok: false, reason: 'invalid_input' }
  }

  const impact = projectImpactWarnings(
    candidate.impactWarnings,
    selected.projectId,
    candidate.taskId,
    candidate.kind
  )
  if (!impact) {
    return { ok: false, reason: 'invalid_input' }
  }
  const projectedRisks = appendUnique(risks, impact.risks)
  const projectedDecisions = appendUnique(decisions, impact.decisions)
  const projectedRemainingWork = appendUnique(remainingWork, impact.remainingWork)
  const projectedEvidenceRefs = appendUnique(evidenceRefs, impact.evidenceRefs)
  if (
    projectedRisks === null ||
    projectedDecisions === null ||
    projectedRemainingWork === null ||
    projectedEvidenceRefs === null
  ) {
    return { ok: false, reason: 'invalid_input' }
  }

  // Explicitly construct every field; never spread untrusted renderer/agent data.
  // Assertion is for TS only. The runtime parser validates the actual values.
  const projected = {
    schemaVersion: 1,
    kind: candidate.kind,
    contextId: candidate.contextId,
    projectId: candidate.projectId,
    taskId: candidate.taskId,
    revision: candidate.revision,
    generatedAt: candidate.generatedAt,
    expiresAt: candidate.expiresAt,
    projectStateSource: 'unavailable',
    source: {
      provider: source.provider,
      runId: source.runId,
      provenance: 'manual_unverified'
    },
    targetProvider: candidate.targetProvider,
    content: {
      goal: content.goal,
      completedClaims,
      decisions: projectedDecisions,
      relevantFiles,
      evidenceRefs: projectedEvidenceRefs,
      risks: projectedRisks,
      remainingWork: projectedRemainingWork,
      nextAction: content.nextAction
    }
  }

  const parsed = parseSharedContextV1(projected, nowMs)
  if (!parsed.ok) {
    return parsed.reason === 'invalid_json'
      ? { ok: false, reason: 'invalid_contract' }
      : { ok: false, reason: parsed.reason }
  }
  // Validate the actual serialized snapshot, not just earlier candidate reads.
  if (
    parsed.value.projectId !== selected.projectId ||
    parsed.value.taskId !== selected.taskId ||
    parsed.value.kind !== selected.kind ||
    parsed.value.targetProvider !== selected.targetProvider
  ) {
    return { ok: false, reason: 'selection_mismatch' }
  }
  if (Date.parse(parsed.value.generatedAt) > nowMs) {
    return { ok: false, reason: 'invalid_contract' }
  }

  // The on-disk pretty-printed representation can exceed the C1 limit even
  // when the compact JSON validated above is small enough.
  const json = `${JSON.stringify(parsed.value, null, 2)}\n`
  if (new TextEncoder().encode(json).byteLength > SHARED_CONTEXT_V1_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }

  return {
    ok: true,
    document: parsed.value,
    json
  }
}
