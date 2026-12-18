import type { ExplicitChangeImpactWarning } from '../change-impact/explicit-change-impact'
import type { ExplicitImpactReviewSession } from '../change-impact/explicit-impact-review-session'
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
}

export type ManualContextExportPreview =
  | {
      readonly ok: true
      readonly document: SharedContextV1
      readonly json: string
      /** Review binding only; omitted from the portable Context document. */
      readonly selectionGeneration: number
    }
  | {
      readonly ok: false
      readonly reason:
        | 'invalid_input'
        | 'selection_mismatch'
        | 'stale_selection'
        | 'stale_preview'
        | 'invalid_contract'
        | 'unsupported_version'
        | 'oversized'
        | 'expired'
        | 'impact_unavailable'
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

type ImpactProjection = Pick<
  SharedContextV1['content'],
  'risks' | 'decisions' | 'remainingWork' | 'evidenceRefs'
>

function appendUnique(base: string[], additions: string[]): string[] {
  return [...base, ...[...new Set(additions)].filter((item) => !base.includes(item))]
}

/** Use the same source-or-affected-task matching for every task-bound preview. */
function projectImpactWarnings(
  warnings: readonly ExplicitChangeImpactWarning[],
  { projectId, taskId }: Pick<SharedContextV1, 'projectId' | 'taskId'>
): ImpactProjection {
  const risks: string[] = []
  const decisions: string[] = []
  const remainingWork: string[] = []
  const evidenceRefs: string[] = []
  for (const warning of warnings) {
    if (
      warning.projectId !== projectId ||
      (taskId !== null &&
        warning.sourceTaskId !== taskId &&
        !warning.impactedTaskIds.includes(taskId))
    ) {
      continue
    }
    if (warning.status !== 'dismissed') {
      risks.push(`${warning.kind} (${warning.status}): ${warning.explanation}`)
      const owners = warning.ownerIds.join(', ')
      const tasks = [warning.sourceTaskId, ...warning.impactedTaskIds].join(', ')
      remainingWork.push(`${warning.kind} owner(s) ${owners}; tasks ${tasks}`)
    }
    const latest = warning.audit.at(-1)
    if (latest) {
      decisions.push(`${warning.kind} ${latest.action} at ${latest.decidedAt}`)
    }
    evidenceRefs.push(...warning.evidenceRefs)
  }
  return { risks, decisions, remainingWork, evidenceRefs }
}

/**
 * Bounded metadata-only projection. An allowlist prevents accidental copying
 * of arbitrary nested fields (rawPrompt, accessToken, conversationHistory, etc).
 * It CANNOT recognize secrets inserted inside allowed free-text fields.
 * Preview must still undergo human review and Main policy/data minimization.
 * An in-process host may supply its current review session separately from the candidate.
 */
export function buildManualContextExportPreview(
  selection: unknown,
  candidate: unknown,
  nowMs: number,
  impactSession?: Pick<ExplicitImpactReviewSession, 'read'>
): ManualContextExportPreview {
  try {
    return buildPreview(selection, candidate, nowMs, impactSession)
  } catch {
    // Unknown in-process inputs may contain throwing accessors or Proxy traps.
    // Return no raw exception details or partially constructed document.
    return { ok: false, reason: 'invalid_input' }
  }
}

/**
 * Rebuild the reviewed handoff from the current selection and session before use.
 * This pure check does not grant export authority or write the document.
 */
export function confirmManualContextExportPreview(
  reviewed: Pick<Extract<ManualContextExportPreview, { ok: true }>, 'json' | 'selectionGeneration'>,
  selection: unknown,
  candidate: unknown,
  nowMs: number,
  impactSession?: Pick<ExplicitImpactReviewSession, 'read'>
): ManualContextExportPreview {
  try {
    const { json, selectionGeneration } = reviewed
    const current = buildPreview(selection, candidate, nowMs, impactSession)
    if (!current.ok) {
      return current
    }
    if (selectionGeneration !== current.selectionGeneration) {
      return { ok: false, reason: 'stale_selection' }
    }
    return json === current.json ? current : { ok: false, reason: 'stale_preview' }
  } catch {
    return { ok: false, reason: 'invalid_input' }
  }
}

function buildPreview(
  selection: unknown,
  candidate: unknown,
  nowMs: number,
  impactSession: Pick<ExplicitImpactReviewSession, 'read'> | undefined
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
    typeof selected.selectionGeneration !== 'number' ||
    !Number.isSafeInteger(selected.selectionGeneration) ||
    selected.selectionGeneration < 1 ||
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
      decisions,
      relevantFiles,
      evidenceRefs,
      risks,
      remainingWork,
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

  let document = parsed.value
  if (impactSession) {
    let warnings: ExplicitChangeImpactWarning[]
    try {
      warnings = impactSession.read().warnings
    } catch {
      return { ok: false, reason: 'impact_unavailable' }
    }
    const impact = projectImpactWarnings(warnings, document)
    const base = document.content
    const enriched = parseSharedContextV1(
      {
        ...document,
        content: {
          ...base,
          decisions: appendUnique(base.decisions, impact.decisions),
          evidenceRefs: appendUnique(base.evidenceRefs, impact.evidenceRefs),
          risks: appendUnique(base.risks, impact.risks),
          remainingWork: appendUnique(base.remainingWork, impact.remainingWork)
        }
      },
      nowMs
    )
    if (!enriched.ok) {
      return {
        ok: false,
        reason: enriched.reason === 'invalid_json' ? 'invalid_contract' : enriched.reason
      }
    }
    document = enriched.value
  }

  // The on-disk pretty-printed representation can exceed the C1 limit even
  // when the compact JSON validated above is small enough.
  const json = `${JSON.stringify(document, null, 2)}\n`
  if (new TextEncoder().encode(json).byteLength > SHARED_CONTEXT_V1_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }

  return {
    ok: true,
    document,
    json,
    selectionGeneration: selected.selectionGeneration
  }
}
