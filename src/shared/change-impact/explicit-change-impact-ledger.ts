import { z } from 'zod'
import {
  admitExplicitChangeImpact,
  parseExplicitChangeImpactEnvelope,
  type ExplicitChangeImpactAdmission,
  type ExplicitChangeImpactEnvelope,
  type ExplicitChangeImpactWarning
} from './explicit-change-impact'

export const EXPLICIT_CHANGE_IMPACT_LEDGER_VERSION = 1 as const

export type ExplicitChangeImpactLedger = {
  version: typeof EXPLICIT_CHANGE_IMPACT_LEDGER_VERSION
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
  envelopes: ExplicitChangeImpactEnvelope[]
}

type LedgerResult<T> = { ok: true; value: T } | { ok: false; error: string }

const ledgerSchema = z
  .object({
    version: z.literal(EXPLICIT_CHANGE_IMPACT_LEDGER_VERSION),
    projectId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value.trim() === value),
    sourceId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value.trim() === value),
    producerRevision: z.number().int().positive(),
    authorizationRevision: z.number().int().positive(),
    envelopes: z.array(z.unknown()).max(64)
  })
  .strict()

export function createExplicitChangeImpactLedger(
  admission: ExplicitChangeImpactAdmission
): ExplicitChangeImpactLedger {
  return {
    version: EXPLICIT_CHANGE_IMPACT_LEDGER_VERSION,
    projectId: admission.projectId,
    sourceId: admission.sourceId,
    producerRevision: admission.producerRevision,
    authorizationRevision: admission.authorizationRevision,
    envelopes: []
  }
}

function parseLedger(
  value: unknown,
  admission: ExplicitChangeImpactAdmission
): LedgerResult<ExplicitChangeImpactLedger> {
  const parsed = ledgerSchema.safeParse(value)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid impact ledger' }
  }
  const ledger = parsed.data
  if (
    ledger.projectId !== admission.projectId ||
    ledger.sourceId !== admission.sourceId ||
    ledger.producerRevision !== admission.producerRevision ||
    ledger.authorizationRevision !== admission.authorizationRevision
  ) {
    return { ok: false, error: 'Impact ledger binding changed' }
  }
  const envelopes: ExplicitChangeImpactEnvelope[] = []
  let observedAt = Number.NEGATIVE_INFINITY
  for (const value of ledger.envelopes) {
    const envelope = parseExplicitChangeImpactEnvelope(value)
    if (!envelope.ok) {
      return envelope
    }
    if (
      envelope.value.projectId !== admission.projectId ||
      envelope.value.sourceId !== admission.sourceId ||
      envelope.value.producerRevision !== admission.producerRevision ||
      envelope.value.authorizationRevision !== admission.authorizationRevision
    ) {
      return { ok: false, error: 'Impact source binding changed' }
    }
    const timestamp = Date.parse(envelope.value.observedAt)
    if (timestamp <= observedAt) {
      return { ok: false, error: 'Impact ledger observation is stale or replayed' }
    }
    observedAt = timestamp
    envelopes.push(envelope.value)
  }
  return { ok: true, value: { ...ledger, envelopes } }
}

export function replayExplicitChangeImpactLedger(
  value: unknown,
  admission: ExplicitChangeImpactAdmission
): LedgerResult<ExplicitChangeImpactWarning[]> {
  const parsed = parseLedger(value, admission)
  if (!parsed.ok) {
    return parsed
  }
  if (!parsed.value.envelopes.length) {
    return { ok: true, value: [] }
  }
  const latest = parsed.value.envelopes.at(-1)!
  return admitExplicitChangeImpact(
    {
      ...latest,
      facts: parsed.value.envelopes.flatMap((envelope) => envelope.facts)
    },
    admission
  )
}

export function appendExplicitChangeImpactLedger(
  value: unknown,
  envelopeValue: unknown,
  admission: ExplicitChangeImpactAdmission
): LedgerResult<{ ledger: ExplicitChangeImpactLedger; warnings: ExplicitChangeImpactWarning[] }> {
  const ledger = parseLedger(value, admission)
  if (!ledger.ok) {
    return ledger
  }
  const envelope = parseExplicitChangeImpactEnvelope(envelopeValue)
  if (!envelope.ok) {
    return envelope
  }
  const prospective: ExplicitChangeImpactLedger = {
    ...ledger.value,
    envelopes: [...ledger.value.envelopes, envelope.value]
  }
  const warnings = replayExplicitChangeImpactLedger(prospective, admission)
  return warnings.ok
    ? { ok: true, value: { ledger: structuredClone(prospective), warnings: warnings.value } }
    : warnings
}
