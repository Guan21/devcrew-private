import {
  assertDevelopmentEvent,
  type DevelopmentEvent
} from '../../../shared/development-event-schema'
import type { SessionNativeAttemptSummary } from '../../../shared/session-native-execution'
import type { HarnessMapSnapshot } from '../components/harness/map-snapshots'

export function attemptActivity(
  projectId: string,
  workspaceId: string,
  rows: readonly SessionNativeAttemptSummary[]
): DevelopmentEvent[] {
  return rows.slice(0, 50).flatMap((row) => {
    const { runId, attemptId, taskId, receivedAt, terminalState } = row
    if (
      ![runId, attemptId, taskId].every((id) => typeof id === 'string' && id.trim()) ||
      !['succeeded', 'failed'].includes(terminalState) ||
      !Number.isFinite(receivedAt) ||
      !Number.isFinite(new Date(receivedAt).getTime())
    ) {
      return []
    }
    const failed = terminalState === 'failed'
    return [
      assertDevelopmentEvent({
        version: 1,
        projectId,
        taskId,
        sessionId: runId,
        eventId: JSON.stringify(['native-attempt', projectId, workspaceId, runId, attemptId]),
        eventType: failed ? 'agent.failed' : 'agent.completed',
        occurredAt: new Date(receivedAt).toISOString(),
        actor: { type: 'agent', id: 'codex', provider: 'codex' },
        source: 'session-native-attempt',
        payload: {
          agentId: 'codex',
          status: failed ? 'failed' : 'completed',
          metadata: { runId, attemptId }
        }
      })
    ]
  })
}

export function harnessActivity(
  projectId: string,
  target: string | undefined,
  report: HarnessMapSnapshot | undefined,
  pendingOnly: boolean
): DevelopmentEvent[] {
  if (!target || report?.source !== 'desktop_snapshot' || report.worktree !== target) {
    return []
  }
  const { run, digest, executionDigest, maxParallel } = report
  const scope = ['desktop-harness', target, run, digest, executionDigest, maxParallel]
  const latestReview = report.tasks.findLast((task) => task.review)?.review
  const events: DevelopmentEvent[] = []
  for (const event of report.agentEvents) {
    if (
      event.projectId !== scope.join(':') ||
      event.source !== 'desktop-harness' ||
      !report.tasks.some(
        (step) =>
          step.taskId === event.taskId &&
          step.dispatchId === event.sessionId &&
          step.agent === event.actor.provider
      ) ||
      (pendingOnly &&
        event.eventType === 'review.completed' &&
        event.payload.reviewId !== latestReview?.messageId)
    ) {
      continue
    }
    events.push({ ...event, projectId, eventId: JSON.stringify([projectId, event.eventId]) })
  }
  for (const step of report.observations) {
    const { id, taskId, dispatchId, agent, state, at } = step
    if (
      !dispatchId ||
      (state !== 'running' && state !== 'succeeded') ||
      !report.tasks.some(
        (task) =>
          task.id === id &&
          task.taskId === taskId &&
          task.dispatchId === dispatchId &&
          task.agent === agent
      )
    ) {
      continue
    }
    events.push(
      assertDevelopmentEvent({
        version: 1,
        source: 'desktop-harness',
        projectId,
        taskId,
        sessionId: dispatchId,
        eventId: JSON.stringify([projectId, ...scope, taskId, dispatchId, state]),
        eventType: state === 'running' ? 'task.started' : 'task.completed',
        occurredAt: at,
        actor: { type: 'agent', id: agent, provider: agent },
        payload: { title: id, metadata: { run, observedState: state } }
      })
    )
  }
  return events
}
