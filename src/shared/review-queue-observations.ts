import type { DevelopmentEvent } from './development-event-types'
import { detectDisagreements } from './disagreement-signal'
import type { NormalizedReviewResult } from './review-result-types'
import {
  resolveReviewSubjectIdentity,
  sortDevelopmentEvents,
  buildReviewSubjectIndex
} from './review-queue-subject-identity'
import type { ReviewPriorityReason } from './review-queue-types'

function observationKey(event: DevelopmentEvent): string | undefined {
  const scope = [event.source, event.taskId, event.sessionId]
  switch (event.eventType) {
    case 'test.completed':
      return event.payload.suite && event.payload.status !== 'skipped'
        ? JSON.stringify(['test', ...scope, event.actor.id, event.payload.suite])
        : undefined
    case 'agent.failed':
    case 'agent.completed':
      return JSON.stringify(['agent', ...scope, event.payload.agentId])
    case 'pull_request.created':
      return event.source === 'hosted-review-cache'
        ? JSON.stringify(['hosted', event.payload.provider, event.payload.pullRequestId])
        : undefined
    case 'review.completed':
      return event.source === 'desktop-harness' && event.taskId
        ? JSON.stringify([
            'review',
            event.payload.metadata?.run,
            event.taskId,
            event.payload.provider
          ])
        : undefined
  }
  return undefined
}

// Pulse retains history. Only comparable later observations can supersede a queue reason.
export function currentReviewEvents(
  events: readonly DevelopmentEvent[],
  projectId: string
): DevelopmentEvent[] {
  const ordered = sortDevelopmentEvents(events.filter((event) => event.projectId === projectId))
  const seen = new Set<string>()
  return ordered
    .toReversed()
    .filter((event) => {
      const key = observationKey(event)
      if (key) {
        if (seen.has(key)) {
          return false
        }
        seen.add(key)
      }
      if (event.source === 'hosted-review-cache' && event.eventType === 'pull_request.created') {
        const metadata = event.payload.metadata
        return (
          metadata?.observation === true &&
          metadata.state === 'open' &&
          (metadata.reviewDecision !== 'APPROVED' ||
            metadata.checksStatus === 'failure' ||
            metadata.mergeable === 'CONFLICTING')
        )
      }
      return true
    })
    .toReversed()
}

export function harnessDisagreements(events: DevelopmentEvent[]) {
  const index = buildReviewSubjectIndex(events)
  const byRun = new Map<string, NormalizedReviewResult[]>()
  for (const event of events) {
    if (
      event.source !== 'desktop-harness' ||
      event.eventType !== 'review.completed' ||
      !event.taskId
    ) {
      continue
    }
    const verdict = event.payload.metadata?.verdict
    const run = event.payload.metadata?.run
    if (typeof run !== 'string' || !run) {
      continue
    }
    const subject = resolveReviewSubjectIdentity(event, index)
    if (!subject || (verdict !== 'repair' && verdict !== 'pass')) {
      continue
    }
    const results = byRun.get(run) ?? []
    byRun.set(run, results)
    results.push({
      reviewId: event.payload.reviewId,
      subjectId: subject.key,
      reviewer: event.actor,
      reviewedAt: event.occurredAt,
      verdict: verdict === 'repair' ? 'issue' : 'pass',
      findings: [],
      evidenceRefs: [event.eventId]
    })
  }
  return [...byRun.values()].flatMap((results) => detectDisagreements(results))
}

export function observedReviewReasons(event: DevelopmentEvent): ReviewPriorityReason[] {
  const reasons: ReviewPriorityReason[] = []
  const add = (type: ReviewPriorityReason['type'], summary: string) => {
    reasons.push({
      type,
      summary,
      severity: type === 'review_pending' ? 'medium' : 'high',
      evidenceEventIds: [event.eventId]
    })
  }
  const metadata = event.payload.metadata
  if (
    event.source === 'local-git-status' &&
    event.eventType === 'file.changed' &&
    metadata?.conflicted === true
  ) {
    add('merge_conflict', 'Merge conflict')
  }
  if (
    event.source === 'desktop-harness' &&
    event.eventType === 'review.completed' &&
    metadata?.verdict === 'repair'
  ) {
    add('changes_requested', 'Changes requested')
  }
  if (
    event.source === 'hosted-review-cache' &&
    event.eventType === 'pull_request.created' &&
    metadata?.observation === true &&
    metadata.state === 'open'
  ) {
    if (metadata.checksStatus === 'failure') {
      add('checks_failed', 'Checks failed')
    }
    if (metadata.mergeable === 'CONFLICTING') {
      add('merge_conflict', 'Merge conflict')
    }
    if (metadata.reviewDecision === 'CHANGES_REQUESTED') {
      add('changes_requested', 'Changes requested')
    }
    if (metadata.reviewDecision === 'REVIEW_REQUIRED') {
      add('review_pending', 'Review requested but not completed')
    }
  }
  return reasons
}
