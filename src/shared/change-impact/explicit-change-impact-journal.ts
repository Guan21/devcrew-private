import { z } from 'zod'
import {
  applyExplicitChangeImpactDecisions,
  type ExplicitChangeImpactDecision,
  type ExplicitChangeImpactWarning
} from './explicit-change-impact'

export const EXPLICIT_CHANGE_IMPACT_JOURNAL_VERSION = 1 as const

export type ExplicitChangeImpactDecisionJournal = {
  version: typeof EXPLICIT_CHANGE_IMPACT_JOURNAL_VERSION
  projectId: string
  warningId: string
  authorizationRevision: number
  decisions: ExplicitChangeImpactDecision[]
}

type JournalResult<T> = { ok: true; value: T } | { ok: false; error: string }

const journalSchema = z
  .object({
    version: z.literal(EXPLICIT_CHANGE_IMPACT_JOURNAL_VERSION),
    projectId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value.trim() === value),
    warningId: z
      .string()
      .min(1)
      .max(2048)
      .refine((value) => value.trim() === value),
    authorizationRevision: z.number().int().positive(),
    decisions: z.array(z.unknown()).max(512)
  })
  .strict()

export function createExplicitChangeImpactDecisionJournal(
  warning: ExplicitChangeImpactWarning
): ExplicitChangeImpactDecisionJournal {
  return {
    version: EXPLICIT_CHANGE_IMPACT_JOURNAL_VERSION,
    projectId: warning.projectId,
    warningId: warning.warningId,
    authorizationRevision: warning.authorizationRevision,
    decisions: []
  }
}

export function replayExplicitChangeImpactDecisionJournal(
  value: unknown,
  warning: ExplicitChangeImpactWarning,
  allowedActorIds: readonly string[]
): JournalResult<ExplicitChangeImpactWarning> {
  const parsed = journalSchema.safeParse(value)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid impact journal' }
  }
  const journal = parsed.data
  if (
    journal.projectId !== warning.projectId ||
    journal.warningId !== warning.warningId ||
    journal.authorizationRevision !== warning.authorizationRevision
  ) {
    return { ok: false, error: 'Impact journal binding changed' }
  }
  return applyExplicitChangeImpactDecisions(
    warning,
    journal.decisions,
    journal.authorizationRevision,
    allowedActorIds
  )
}

export function appendExplicitChangeImpactDecisionJournal(
  value: unknown,
  warning: ExplicitChangeImpactWarning,
  decisions: readonly unknown[],
  allowedActorIds: readonly string[]
): JournalResult<{
  journal: ExplicitChangeImpactDecisionJournal
  warning: ExplicitChangeImpactWarning
}> {
  const replayed = replayExplicitChangeImpactDecisionJournal(value, warning, allowedActorIds)
  if (!replayed.ok) {
    return replayed
  }
  const applied = applyExplicitChangeImpactDecisions(
    warning,
    [...replayed.value.audit, ...decisions],
    warning.authorizationRevision,
    allowedActorIds
  )
  if (!applied.ok) {
    return applied
  }
  return {
    ok: true,
    value: {
      journal: {
        version: EXPLICIT_CHANGE_IMPACT_JOURNAL_VERSION,
        projectId: warning.projectId,
        warningId: warning.warningId,
        authorizationRevision: warning.authorizationRevision,
        decisions: structuredClone(applied.value.audit)
      },
      warning: applied.value
    }
  }
}
