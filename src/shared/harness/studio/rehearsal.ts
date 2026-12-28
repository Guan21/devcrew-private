import { z } from 'zod'
import { MAX_HARNESS_BYTES, parseHarness, type HarnessManifest } from '../manifest'
import { DEMO_PBI, parsePbi, validInput } from './pbi'
import { previewWorkflow, type WorkflowInput } from './workflow'

export function isStudioModel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,511}$/.test(value) &&
    !/^(auto|default)$/i.test(value)
  )
}

export const MAX_STUDIO_BYTES = MAX_HARNESS_BYTES * 32
export type Rehearsal = Omit<WorkflowInput, 'designApproved'> & { layoutKey: string }

const mapping = z
  .strictObject({
    acId: z.string(),
    taskId: z.literal('develop'),
    testId: z.literal('test'),
    plan: z.string().max(4000),
    exception: z.string().max(1000).optional()
  })
  .refine(({ plan, exception }) => !(plan.trim() && exception?.trim()))

const snapshot = z.object({
  effect: z.literal('preview'),
  workersStarted: z.literal(0),
  ruleVersion: z.literal(1),
  source: z.enum(['demo', 'file', 'paste']),
  input: z.string().refine(validInput),
  coverage: z.array(mapping).optional(),
  draft: z.unknown(),
  layoutKey: z.union([z.literal('demo'), z.literal('generic'), z.uuid()])
})

const change = z.strictObject({ label: z.string(), before: z.string(), after: z.string() })
const editable = z.looseObject({
  tasks: z
    .array(
      z.looseObject({
        id: z.string(),
        spec: z
          .string()
          .max(4000)
          .refine((s) => s.isWellFormed()),
        dependsOn: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/)).max(11)
      })
    )
    .min(1)
    .max(12)
})

function editableManifest(draft: unknown): HarnessManifest {
  const text = JSON.stringify(draft)
  try {
    return parseHarness(text, 'json')
  } catch (error) {
    // The editor can repair edges and empty instructions. Validate everything else with v1.
    const data = editable.parse(draft)
    if (data.repair || new TextEncoder().encode(text).length > MAX_HARNESS_BYTES) {
      throw error
    }
    const ids = data.tasks.filter((t) => t.role !== 'review').map((t) => t.id)
    const tasks = data.tasks.map((t) => ({
      ...t,
      spec: t.spec.trim() ? t.spec : '…',
      dependsOn: t.role === 'review' ? ids : []
    }))
    const valid = parseHarness(JSON.stringify({ ...data, tasks }), 'json')
    return {
      ...valid,
      tasks: valid.tasks.map((t, i) => ({
        ...t,
        spec: data.tasks[i].spec,
        dependsOn: data.tasks[i].dependsOn
      }))
    }
  }
}

function sameJson(actual: unknown, expected: unknown): boolean {
  if (actual === expected) {
    return true
  }
  if (
    !actual ||
    !expected ||
    typeof actual !== 'object' ||
    typeof expected !== 'object' ||
    Array.isArray(actual) !== Array.isArray(expected)
  ) {
    return false
  }
  const entries = Object.entries(expected)
  return (
    entries.length === Object.keys(actual).length &&
    entries.every(
      ([key, value]) =>
        Object.hasOwn(actual, key) && sameJson((actual as Record<string, unknown>)[key], value)
    )
  )
}

function decode(content: string) {
  if (!content.isWellFormed() || new TextEncoder().encode(content).length > MAX_STUDIO_BYTES) {
    throw new Error('Invalid rehearsal size or encoding.')
  }
  const stored: unknown = JSON.parse(content)
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    throw new Error('Expected a Studio rehearsal.')
  }
  // Studio writes JSON.stringify literals. Only insignificant whitespace can vary.
  const source = content.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (token) =>
    token.startsWith('"') ? token : ''
  )
  if (source !== JSON.stringify(stored)) {
    throw new Error('Expected an unambiguous Studio JSON export.')
  }
  return stored as Record<string, unknown>
}

function draftFrom(stored: Record<string, unknown>): Rehearsal {
  const { draft, source, input, coverage, layoutKey } = snapshot.parse(stored)
  if (
    (source === 'demo') !== (layoutKey === 'demo') ||
    (source === 'demo' && input !== DEMO_PBI) ||
    (!coverage && (input || source === 'demo'))
  ) {
    throw new Error('Invalid PBI source')
  }
  const pbi = parsePbi(input)
  if (
    !sameJson(stored.pbi, pbi) ||
    (coverage &&
      (pbi.criteria.length !== coverage.length ||
        coverage.some((c, i) => c.acId !== pbi.criteria[i].id)))
  ) {
    throw new Error('Invalid PBI snapshot or coverage')
  }
  return { manifest: editableManifest(draft), source, input, coverage, layoutKey }
}

export function restoreRehearsal(content: string): Rehearsal {
  return draftFrom(decode(content))
}

export function reviewDraft({ manifest, input, source, coverage, layoutKey }: Rehearsal) {
  return { ...previewWorkflow({ manifest, input, source, coverage }), layoutKey }
}

// Consistency check only. An exported document never grants execution authority.
export function readReviewedRehearsal(content: string) {
  const { changes, ...stored } = decode(content)
  z.array(change).optional().parse(changes)
  const draft = draftFrom(stored)
  const review = reviewDraft(draft)
  if (!draft.coverage || !review.manifest || !sameJson(stored, review)) {
    throw new Error('Reopen the rehearsal in Studio, resolve findings and review again.')
  }
  return { ...review, manifest: review.manifest, coverage: draft.coverage }
}
