import { isDeepStrictEqual } from 'node:util'
import type { HarnessManifest } from '../../shared/harness/manifest'
import { type Attempt, type Observation, requireProof } from './worker-proof'

type Task = HarnessManifest['tasks'][number]
export type RepairBatch = {
  steps: Task[]
  previous: Map<string, string>
  unchanged: (rows: { id: string }[]) => boolean
}
export type Review = {
  taskId: string
  dispatchId: string
  messageId: string
  verdict: 'pass' | 'repair'
}
type Message = {
  id: string
  run_id: string
  delivery_contract: string
  from_handle: string
  to_handle: string
  type: string
  subject: string
  body: string
  payload: string
}
export type Inbox = { count: number; messages: Message[] }

function record(input: unknown) {
  let parsed: unknown
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input)
    } catch {
      /* Reject missing or malformed evidence below. */
    }
  }
  requireProof(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'review_evidence')
  return parsed as Record<string, unknown>
}

export function verifyReport(
  run: string,
  attempt: Attempt,
  observation: Observation,
  result: unknown,
  inbox: Inbox
) {
  // task.result can be edited. Corroborate it against the original, dispatch-bound report.
  const pointer = record(result)
  const sender = observation.dispatch.assigneeHandle
  const receiver = `run:${run}`
  requireProof(
    sender &&
      attempt.dispatchId &&
      pointer.provenance === 'worker_report' &&
      pointer.outcome === 'succeeded' &&
      pointer.reportedBy === sender &&
      pointer.completedBy === sender &&
      Array.isArray(pointer.filesModified),
    'review_evidence'
  )
  requireProof(
    Array.isArray(inbox.messages) && inbox.messages.length === inbox.count && inbox.count < 100,
    'review_inbox'
  )
  const matches = inbox.messages.filter((m) => m.id === pointer.messageId)
  requireProof(matches.length === 1, 'review_message')
  const message = matches[0]
  requireProof(
    /^msg_[\w-]{1,120}$/.test(message.id) &&
      message.run_id === run &&
      message.type === 'worker_done' &&
      message.delivery_contract === 'current_delivery' &&
      message.from_handle === sender &&
      message.to_handle === receiver &&
      message.subject === pointer.subject &&
      typeof message.body === 'string' &&
      message.body.trim() &&
      message.body === pointer.body,
    'review_message'
  )
  const reports = inbox.messages
    .filter((m) => m.type === 'worker_done' && m.from_handle === sender)
    .map((m) => record(m.payload))
    .filter((p) => p.dispatchId === attempt.dispatchId || p.taskId === attempt.taskId)
  const payload = record(message.payload)
  requireProof(
    reports.length === 1 &&
      payload.taskId === attempt.taskId &&
      payload.dispatchId === attempt.dispatchId &&
      payload.outcome === 'succeeded' &&
      !Object.hasOwn(payload, '_orcaLifecycleRejection') &&
      isDeepStrictEqual(
        payload.filesModified === undefined ? [] : payload.filesModified,
        pointer.filesModified
      ),
    'review_dispatch'
  )
  return { message, filesModified: pointer.filesModified, dispatchId: attempt.dispatchId }
}

export function reviewDecision(
  run: string,
  attempt: Attempt,
  observation: Observation,
  result: unknown,
  inbox: Inbox
): Review {
  const { message, filesModified, dispatchId } = verifyReport(
    run,
    attempt,
    observation,
    result,
    inbox
  )
  requireProof(filesModified.length === 0, 'review_evidence')
  requireProof(
    message.subject === 'DEVCREW_PASS' || message.subject === 'DEVCREW_REPAIR',
    'review_verdict'
  )
  return {
    taskId: attempt.taskId,
    dispatchId,
    messageId: message.id,
    verdict: message.subject === 'DEVCREW_PASS' ? 'pass' : 'repair'
  }
}

export function repairBatch(
  manifest: HarnessManifest,
  round: number,
  attempts: Map<string, Attempt>,
  rows: Map<string, { id: string }>
): RepairBatch {
  const policy = manifest.repair
  requireProof(policy && round <= policy.maxRounds, 'repair_limit')
  const original = (role: Task['role']) => manifest.tasks.find((t) => t.role === role)!
  const previous = new Map([...attempts].map(([key, task]) => [key, task.taskId]))
  const last = [...attempts.keys()].at(-1)!
  const prefix = `repair_${round}_`
  // Only the preapproved instructions, never the review body, can reach another worker.
  const steps = [
    { ...original('implement'), id: `${prefix}fix`, spec: policy.spec, dependsOn: [last] },
    { ...original('test'), id: `${prefix}test`, spec: policy.retest, dependsOn: [`${prefix}fix`] },
    { ...original('review'), id: `${prefix}review`, dependsOn: [`${prefix}test`] }
  ]
  return {
    steps,
    previous,
    unchanged: (current) => isDeepStrictEqual(new Map(current.map((row) => [row.id, row])), rows)
  }
}
