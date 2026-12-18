import { create } from 'zustand'
import {
  assertDevelopmentEvent,
  type DevelopmentEvent
} from '../../../../shared/development-event-schema'
import type { ExecutionReport } from '../../../../shared/harness/report'

type Step = ExecutionReport['tasks'][number]
type ObservedStep = Pick<Step, 'id' | 'taskId' | 'dispatchId' | 'agent' | 'state'> & {
  at: string
  verdict?: 'pass' | 'repair'
  messageId?: string
}
export type HarnessMapSnapshot = ExecutionReport & {
  observations: ObservedStep[]
  agentEvents: DevelopmentEvent[]
}
export const useHarnessSnapshots = create<HarnessMapSnapshot[]>(() => [])

// Scope observations to one local execution, never to a registered Team project.
function observeAgent(events: DevelopmentEvent[], report: ExecutionReport, task: Step) {
  const { dispatchId, taskId, agent, state } = task
  if (!dispatchId || (state !== 'running' && state !== 'succeeded')) {
    return
  }

  const completed = state === 'succeeded'
  const eventType = completed ? 'agent.completed' : 'agent.started'
  if (
    events.some(
      (e) =>
        e.sessionId === dispatchId &&
        (e.taskId !== taskId ||
          e.actor.provider !== agent ||
          e.eventType === eventType ||
          e.eventType === 'agent.completed')
    )
  ) {
    return
  }

  const { worktree, run, digest, executionDigest, maxParallel } = report
  const projectId = ['desktop-harness', worktree, run, digest, executionDigest, maxParallel].join(
    ':'
  )
  const agentId = `${agent}:${dispatchId}`
  const observation = {
    version: 1,
    source: 'desktop-harness',
    projectId,
    taskId,
    sessionId: dispatchId,
    occurredAt: report.generatedAt,
    actor: { type: 'agent', id: agentId, provider: agent }
  }
  const metadata = { run, step: task.id, role: task.role, observedState: state }
  const id = [projectId, taskId, agentId].join(':')
  events.push(
    assertDevelopmentEvent({
      ...observation,
      // The graph orders equal timestamps by event ID.
      eventId: `${id}:${completed ? 2 : 1}`,
      eventType,
      payload: { agentId, status: completed ? 'completed' : 'started', metadata }
    })
  )
  const review = task.review
  if (
    completed &&
    task.role === 'review' &&
    review?.dispatchId === dispatchId &&
    review.taskId === taskId
  ) {
    events.push(
      assertDevelopmentEvent({
        ...observation,
        eventId: `${id}:review:${review.messageId}`,
        eventType: 'review.completed',
        payload: {
          provider: agent,
          reviewId: review.messageId,
          status: 'completed',
          metadata: { ...metadata, verdict: review.verdict }
        }
      })
    )
  }
}

// Polls record observations only. Never infer an unobserved start, test or acceptance.
function collect(report: ExecutionReport, prior?: HarnessMapSnapshot): HarnessMapSnapshot {
  const previous =
    prior &&
    prior.run === report.run &&
    prior.digest === report.digest &&
    prior.maxParallel === report.maxParallel &&
    prior.executionDigest === report.executionDigest
      ? prior
      : undefined
  const observations = previous?.observations.slice() ?? []
  const agentEvents = previous?.agentEvents.slice() ?? []
  for (const task of report.tasks) {
    const { id, taskId, dispatchId, agent, state, review } = task
    const last = previous?.tasks.find((t) => t.taskId === taskId)
    if (
      last &&
      last.id === id &&
      last.dispatchId === dispatchId &&
      last.agent === agent &&
      last.state === state &&
      last.review?.messageId === review?.messageId &&
      last.review?.verdict === review?.verdict
    ) {
      continue
    }
    observeAgent(agentEvents, report, task)
    observations.push({
      id,
      taskId,
      dispatchId,
      agent,
      state,
      at: report.generatedAt,
      verdict: review?.verdict,
      messageId: review?.messageId
    })
  }
  return { ...report, observations: observations.slice(-48), agentEvents: agentEvents.slice(-48) }
}

export function rememberHarnessSnapshot(report: ExecutionReport) {
  if (report.source !== 'desktop_snapshot') {
    return
  }
  useHarnessSnapshots.setState(
    (previous) => [
      collect(
        report,
        previous.find((row) => row.worktree === report.worktree)
      ),
      ...previous.filter((row) => row.worktree !== report.worktree).slice(0, 11)
    ],
    true
  )
}
