import { z } from 'zod'

export const EXPLICIT_CHANGE_IMPACT_VERSION = 1 as const

export const EXPLICIT_CHANGE_IMPACT_KINDS = [
  'task_dependency',
  'module_change',
  'public_api_change',
  'shared_type_change',
  'schema_change',
  'package_dependency_change'
] as const

export type ExplicitChangeImpactKind = (typeof EXPLICIT_CHANGE_IMPACT_KINDS)[number]

export type ExplicitChangeImpactFact = {
  factId: string
  revision: number
  kind: ExplicitChangeImpactKind
  sourceTaskId: string
  impactedTaskIds: string[]
  ownerIds: string[]
  scopeRefs: string[]
  evidenceRefs: string[]
  explanation: string
  status: 'active' | 'retracted'
}

export type ExplicitChangeImpactEnvelope = {
  version: typeof EXPLICIT_CHANGE_IMPACT_VERSION
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
  observedAt: string
  facts: ExplicitChangeImpactFact[]
}

export type ExplicitChangeImpactAdmission = {
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
  allowedTaskIds: readonly string[]
  allowedOwnerIds: readonly string[]
  allowedKinds: readonly ExplicitChangeImpactKind[]
  allowedScopeRefs: readonly string[]
}

export type ExplicitChangeImpactDecision = {
  decisionId: string
  warningId: string
  revision: number
  action: 'acknowledged' | 'dismissed' | 'reopened'
  actorId: string
  authorizationRevision: number
  decidedAt: string
  reason?: string
  evidenceRefs: string[]
}

export type ExplicitChangeImpactWarning = {
  warningId: string
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
  observedAt: string
  kind: ExplicitChangeImpactKind
  sourceTaskId: string
  impactedTaskIds: string[]
  ownerIds: string[]
  scopeRefs: string[]
  evidenceRefs: string[]
  explanation: string
  status: 'open' | 'acknowledged' | 'dismissed'
  audit: ExplicitChangeImpactDecision[]
  blocksWork: false
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const boundedId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value, 'Identity must not have surrounding whitespace')
const boundedText = z.string().trim().min(1).max(2000)
const boundedList = (limit: number) => z.array(boundedId).max(limit)
const positiveRevision = z.number().int().positive()
const warningId = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => value.trim() === value, 'Warning identity must be canonical')
const timestamp = z.string().refine((value) => {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})$/.exec(
      value
    )
  if (!match || Number.isNaN(Date.parse(value))) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!
}, 'Invalid timestamp')

const factSchema = z
  .object({
    factId: boundedId,
    revision: positiveRevision,
    kind: z.enum(EXPLICIT_CHANGE_IMPACT_KINDS),
    sourceTaskId: boundedId,
    impactedTaskIds: boundedList(64).min(1),
    ownerIds: boundedList(64).min(1),
    scopeRefs: boundedList(128).min(1),
    evidenceRefs: boundedList(128).min(1),
    explanation: boundedText,
    status: z.enum(['active', 'retracted'])
  })
  .strict()
  .superRefine((fact, context) => {
    if (new Set(fact.impactedTaskIds).size !== fact.impactedTaskIds.length) {
      context.addIssue({ code: 'custom', message: 'Duplicate impacted task' })
    }
    if (fact.impactedTaskIds.includes(fact.sourceTaskId)) {
      context.addIssue({ code: 'custom', message: 'Source task cannot impact itself' })
    }
  })

const envelopeSchema = z
  .object({
    version: z.literal(EXPLICIT_CHANGE_IMPACT_VERSION),
    projectId: boundedId,
    sourceId: boundedId,
    producerRevision: positiveRevision,
    authorizationRevision: positiveRevision,
    observedAt: timestamp,
    facts: z.array(factSchema).max(256)
  })
  .strict()

const decisionSchema = z
  .object({
    decisionId: boundedId,
    warningId,
    revision: positiveRevision,
    action: z.enum(['acknowledged', 'dismissed', 'reopened']),
    actorId: boundedId,
    authorizationRevision: positiveRevision,
    decidedAt: timestamp,
    reason: z.string().trim().min(1).max(1000).optional(),
    evidenceRefs: boundedList(64)
  })
  .strict()

const sortedUnique = (values: readonly string[]) => [...new Set(values)].sort()

export function parseExplicitChangeImpactEnvelope(
  value: unknown
): ParseResult<ExplicitChangeImpactEnvelope> {
  const parsed = envelopeSchema.safeParse(value)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid envelope' }
}

export function admitExplicitChangeImpact(
  value: unknown,
  admission: ExplicitChangeImpactAdmission
): ParseResult<ExplicitChangeImpactWarning[]> {
  const parsed = parseExplicitChangeImpactEnvelope(value)
  if (!parsed.ok) {
    return parsed
  }
  const envelope = parsed.value
  if (
    envelope.projectId !== admission.projectId ||
    envelope.sourceId !== admission.sourceId ||
    envelope.producerRevision !== admission.producerRevision ||
    envelope.authorizationRevision !== admission.authorizationRevision
  ) {
    return { ok: false, error: 'Impact source binding changed' }
  }
  const allowedTasks = new Set(admission.allowedTaskIds)
  const allowedOwners = new Set(admission.allowedOwnerIds)
  const allowedKinds = new Set(admission.allowedKinds)
  const allowedScopes = new Set(admission.allowedScopeRefs)
  const facts = new Map<string, ExplicitChangeImpactFact>()
  for (const fact of envelope.facts) {
    if (
      !allowedTasks.has(fact.sourceTaskId) ||
      fact.impactedTaskIds.some((id) => !allowedTasks.has(id))
    ) {
      return { ok: false, error: 'Impact fact references an unauthorized task' }
    }
    if (fact.ownerIds.some((id) => !allowedOwners.has(id))) {
      return { ok: false, error: 'Impact fact references an unauthorized owner' }
    }
    if (!allowedKinds.has(fact.kind)) {
      return { ok: false, error: 'Impact fact kind is unauthorized' }
    }
    if (fact.scopeRefs.some((scope) => !allowedScopes.has(scope))) {
      return { ok: false, error: 'Impact fact scope is unauthorized' }
    }
    const previous = facts.get(fact.factId)
    if (!previous && fact.status === 'retracted') {
      return { ok: false, error: 'Impact fact retracts an unknown identity' }
    }
    if (previous && previous.revision >= fact.revision) {
      return { ok: false, error: 'Impact fact revision is not monotonic' }
    }
    if (
      previous &&
      (previous.kind !== fact.kind ||
        previous.sourceTaskId !== fact.sourceTaskId ||
        JSON.stringify([...previous.impactedTaskIds].sort()) !==
          JSON.stringify([...fact.impactedTaskIds].sort()) ||
        JSON.stringify([...previous.scopeRefs].sort()) !==
          JSON.stringify([...fact.scopeRefs].sort()))
    ) {
      return { ok: false, error: 'Impact fact identity changed across revisions' }
    }
    facts.set(fact.factId, fact)
  }
  const warnings = [...facts.values()]
    .filter((fact) => fact.status === 'active')
    .map((fact): ExplicitChangeImpactWarning => ({
      warningId: ['impact', 'v1', envelope.projectId, fact.factId, fact.revision]
        .map(encodeURIComponent)
        .join(':'),
      projectId: envelope.projectId,
      sourceId: envelope.sourceId,
      producerRevision: envelope.producerRevision,
      authorizationRevision: envelope.authorizationRevision,
      observedAt: envelope.observedAt,
      kind: fact.kind,
      sourceTaskId: fact.sourceTaskId,
      impactedTaskIds: [...fact.impactedTaskIds].sort(),
      ownerIds: sortedUnique(fact.ownerIds),
      scopeRefs: sortedUnique(fact.scopeRefs),
      evidenceRefs: sortedUnique(fact.evidenceRefs),
      explanation: fact.explanation,
      status: 'open',
      audit: [],
      blocksWork: false
    }))
  return { ok: true, value: warnings.sort((a, b) => a.warningId.localeCompare(b.warningId)) }
}

export function applyExplicitChangeImpactDecisions(
  warning: ExplicitChangeImpactWarning,
  values: readonly unknown[],
  authorizationRevision: number,
  allowedActorIds: readonly string[]
): ParseResult<ExplicitChangeImpactWarning> {
  const actors = new Set(allowedActorIds)
  const decisions: ExplicitChangeImpactDecision[] = []
  const ids = new Set<string>()
  let revision = 0
  let status: ExplicitChangeImpactWarning['status'] = 'open'
  for (const value of values) {
    const parsed = decisionSchema.safeParse(value)
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid decision' }
    }
    const decision = parsed.data
    if (
      decision.warningId !== warning.warningId ||
      decision.authorizationRevision !== authorizationRevision ||
      !actors.has(decision.actorId)
    ) {
      return { ok: false, error: 'Impact decision is unauthorized or out of scope' }
    }
    if (ids.has(decision.decisionId) || decision.revision <= revision) {
      return { ok: false, error: 'Impact decision replay or stale revision' }
    }
    ids.add(decision.decisionId)
    revision = decision.revision
    status = decision.action === 'reopened' ? 'open' : decision.action
    decisions.push(decision)
  }
  return { ok: true, value: { ...warning, status, audit: decisions, blocksWork: false } }
}
