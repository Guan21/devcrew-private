import { z } from 'zod'
import { sha256 } from '@/lib/sha256'
import { getOrcaBuildProfile } from '../../../../../shared/corporate-build-profile'
import { sanitizeCrashReportString } from '../../../../../shared/crash-report-redaction'
import {
  previewWorkflow,
  type WorkflowPreview
} from '../../../../../shared/harness/studio/workflow'

const prose = z
  .string()
  .min(1)
  .max(480)
  .refine(
    (value) =>
      value === value.trim() &&
      value.isWellFormed() &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>@/\\$|]|\w\.\w|\b(?:customer|client|tenant|secret|token|password|key)(?:[-_ ]?id)?\s*[:=]|(?:客户|顧客)[:：]/iu.test(
        value
      ) &&
      sanitizeCrashReportString(value, value.length) === value
  )

const responseSchema = z.strictObject({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  ac: z.string().regex(/^AC\d+$/),
  task: z.string(),
  evidence: prose,
  append: prose
})

export function canReview(review: WorkflowPreview) {
  return (
    getOrcaBuildProfile() !== 'corporate' &&
    !!review.coverage?.length &&
    !review.issues.some((item) => item.severity === 'block' && item.code !== 'missing-test')
  )
}

export function reviewFingerprint(review: WorkflowPreview, salt: string) {
  const { draft, input, source, coverage, ruleVersion, issues } = review
  const bytes = new TextEncoder().encode(
    JSON.stringify({ salt, draft, input, source, coverage, ruleVersion, issues })
  )
  return Array.from(sha256(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function inspectResponse(review: WorkflowPreview, salt: string, raw: string) {
  if (!canReview(review) || raw.length > 4096) {
    throw new Error('Unavailable')
  }
  const response = responseSchema.parse(JSON.parse(raw))
  // Five string pairs only. JSON.parse silently overwrites duplicate keys.
  if (
    raw.match(/"(?:[^"\\]|\\.)*"/g)?.length !== 10 ||
    response.fingerprint !== reviewFingerprint(review, salt)
  ) {
    throw new Error('Review mismatch')
  }
  const { ac, task, evidence, append } = response
  const criterion = review.pbi.criteria.find((item) => item.id === ac)
  const mapped = review.coverage?.some(
    (row) => row.acId === ac && (row.taskId === task || row.testId === task)
  )
  const target = review.draft.tasks.find((item) => item.id === task)
  if (!criterion?.text.includes(evidence) || !mapped || !target || target.spec.includes(append)) {
    throw new Error('Unknown reference or repeated instruction')
  }
  const draft = structuredClone(review.draft)
  const index = review.draft.tasks.indexOf(target)
  draft.tasks[index].spec = [target.spec, append].join('\n')
  const next = previewWorkflow({
    manifest: draft,
    input: review.input,
    source: review.source,
    coverage: review.coverage
  })
  if (!canReview(next)) {
    throw new Error('Invalid draft')
  }
  return { ac, task, evidence, before: target.spec, append, draft: next.draft }
}
