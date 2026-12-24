import { describe, expect, it } from 'vitest'
import {
  commitDevelopmentEventFixture,
  fileChangedDevelopmentEventFixture,
  humanActionDevelopmentEventFixture,
  pullRequestDevelopmentEventFixture,
  reviewDevelopmentEventFixture,
  taskLifecycleDevelopmentEventFixture,
  testCompletedDevelopmentEventFixture
} from '../../../../shared/development-event-fixtures'
import type { DevelopmentEvent } from '../../../../shared/development-event-types'
import {
  filterTimelineItems,
  projectDevelopmentEventsToTimeline,
  projectPulseSummary
} from './project-pulse-projection'

function eventAt<T extends DevelopmentEvent>(event: T, occurredAt: string): T {
  return { ...event, occurredAt }
}

type AgentDevelopmentEvent = Extract<
  DevelopmentEvent,
  { eventType: 'agent.started' | 'agent.completed' | 'agent.failed' }
>

function agentDevelopmentEventFixture(
  overrides: Partial<AgentDevelopmentEvent> & Pick<AgentDevelopmentEvent, 'eventType'>
): AgentDevelopmentEvent {
  return {
    version: 1,
    eventId: 'agent-event',
    occurredAt: '2026-09-30T00:00:00.000Z',
    projectId: 'project-1',
    source: 'devcrew.fixture',
    actor: { type: 'agent', id: 'agent-1', provider: 'codex' },
    payload: { agentId: 'agent-1', status: 'started' },
    ...overrides
  } as AgentDevelopmentEvent
}

describe('Pulse summary independent lifecycle identities', () => {
  it('keeps same-ID agents from different providers active independently', () => {
    const start = (provider: string, eventId: string) =>
      agentDevelopmentEventFixture({
        eventId,
        eventType: 'agent.started',
        actor: { type: 'agent', id: 'same', provider },
        payload: { agentId: 'same', status: 'started' }
      })
    const events = [start('claude', 'a'), start('codex', 'b')]
    expect(projectPulseSummary(events).activeAgents).toBe(2)
    events.push(
      agentDevelopmentEventFixture({
        eventId: 'c',
        eventType: 'agent.completed',
        occurredAt: '2026-09-30T00:01:00Z',
        actor: { type: 'agent', id: 'same', provider: 'claude' },
        payload: { agentId: 'same', status: 'completed' }
      })
    )
    expect(projectPulseSummary(events).activeAgents).toBe(1)
    expect(projectPulseSummary(events.toReversed()).activeAgents).toBe(1)
    const ambiguous = {
      ...events[2],
      eventId: 'd',
      actor: { type: 'system' as const, id: 'devcrew' },
      occurredAt: '2026-09-30T00:02:00Z'
    }
    expect(projectPulseSummary([events[0], events[1], ambiguous]).activeAgents).toBe(2)
  })

  it('keeps same-ID reviews on different PRs pending independently', () => {
    const request = (pullRequestId: string, eventId: string) =>
      humanActionDevelopmentEventFixture({
        eventId,
        payload: { provider: 'github', reviewId: 'same', status: 'requested', pullRequestId }
      })
    const events: DevelopmentEvent[] = [request('1', 'a'), request('2', 'b')]
    expect(projectPulseSummary(events).pendingReviews).toBe(2)
    events.push(
      reviewDevelopmentEventFixture({
        eventId: 'c',
        occurredAt: '2026-09-30T00:01:00Z',
        payload: { provider: 'github', reviewId: 'same', status: 'completed', pullRequestId: '1' }
      })
    )
    expect(projectPulseSummary(events).pendingReviews).toBe(1)
    expect(projectPulseSummary(events.toReversed()).pendingReviews).toBe(1)
  })
})

describe('projectDevelopmentEventsToTimeline', () => {
  it('includes unresolved hosted checks and approval obligations only for current open observations', () => {
    const failed = pullRequestDevelopmentEventFixture({
      source: 'hosted-review-cache',
      payload: {
        provider: 'github',
        pullRequestId: '42',
        url: 'https://github.com/example/registered/pull/42',
        metadata: {
          observation: true,
          state: 'open',
          checksStatus: 'failure',
          reviewDecision: 'REVIEW_REQUIRED'
        }
      }
    })
    const resolved = {
      ...failed,
      eventId: 'newer',
      occurredAt: '2026-10-01T00:00:00Z',
      payload: { ...failed.payload, metadata: { ...failed.payload.metadata, state: 'merged' } }
    }
    expect(projectPulseSummary([failed, failed])).toMatchObject({
      pendingReviews: 1,
      recentFailures: 1
    })
    expect(projectPulseSummary([resolved, failed])).toMatchObject({
      pendingReviews: 0,
      recentFailures: 0
    })
  })

  it('ties saved execution activity to its exact attempt without rendering unrelated metadata', () => {
    const [item] = projectDevelopmentEventsToTimeline([
      agentDevelopmentEventFixture({
        eventType: 'agent.completed',
        source: 'session-native-attempt',
        taskId: 'T1',
        sessionId: 'R1',
        payload: {
          agentId: 'codex',
          status: 'completed',
          metadata: { runId: 'R1', attemptId: 'A1', extra: 'private' }
        }
      })
    ])
    expect(item.badges).toEqual(expect.arrayContaining(['T1', 'R1', 'A1']))
    expect(item.badges).not.toContain('private')
  })

  it('keeps hosted status observations distinct from PR creation events', () => {
    const [pr] = projectDevelopmentEventsToTimeline([
      pullRequestDevelopmentEventFixture({
        source: 'hosted-review-cache',
        payload: {
          provider: 'gitlab',
          pullRequestId: '19',
          url: 'https://gitlab.example.org/team/project/-/merge_requests/19',
          title: 'Fix import',
          metadata: {
            observation: true,
            state: 'open',
            reviewDecision: 'CHANGES_REQUESTED',
            checksStatus: 'failure',
            mergeable: 'CONFLICTING',
            unrelated: 'do-not-render'
          }
        }
      })
    ])
    expect(pr.title).toContain('#19')
    expect(pr.title).not.toContain('created')
    expect(pr.status).toBe('danger')
    expect(pr.summary).toBe('Fix import')
    expect(pr.badges).toEqual(
      expect.arrayContaining(['GitLab', 'Changes requested', 'Checks failing', 'Merge conflicts'])
    )
    expect(pr.badges).not.toContain('do-not-render')
    expect(pr.related.pullRequest?.url).toBe(
      'https://gitlab.example.org/team/project/-/merge_requests/19'
    )
  })

  it.each([
    ['pass', 'Review passed', 'success'],
    ['repair', 'Repair requested', 'attention']
  ])('preserves the actual Harness review verdict %s', (verdict, label, status) => {
    const [review] = projectDevelopmentEventsToTimeline([
      reviewDevelopmentEventFixture({
        source: 'desktop-harness',
        payload: {
          provider: 'codex',
          reviewId: 'review-7',
          status: 'completed',
          metadata: { verdict, secret: 'do-not-render' }
        }
      })
    ])
    expect(review.title).not.toContain('PR')
    expect(review.status).toBe(status)
    expect(review.summary).toBe(label)
    expect(review.badges).not.toContain('do-not-render')
  })

  it('deduplicates replays while preserving time order, equal-time input order, and inputs', () => {
    const events = [
      commitDevelopmentEventFixture({ eventId: 'older', occurredAt: '2026-09-30T00:00:00Z' }),
      commitDevelopmentEventFixture({ eventId: 'z-first', occurredAt: '2026-09-30T00:01:00Z' }),
      commitDevelopmentEventFixture({ eventId: 'a-second', occurredAt: '2026-09-30T00:01:00Z' })
    ]
    const replayed = Object.freeze([...events, ...structuredClone(events)])
    const original = structuredClone(replayed)

    expect(projectDevelopmentEventsToTimeline(replayed).map((item) => item.eventId)).toEqual([
      'z-first',
      'a-second',
      'older'
    ])
    expect(
      projectDevelopmentEventsToTimeline(replayed.toReversed()).map((item) => item.eventId)
    ).toEqual(['a-second', 'z-first', 'older'])
    expect(replayed).toEqual(original)
  })

  it('retains the first observation before sorting duplicate identities', () => {
    const first = commitDevelopmentEventFixture({
      eventId: 'replayed',
      occurredAt: '2026-09-30T00:00:00Z',
      payload: { sha: '1234567', message: 'First observation' }
    })
    const later = {
      ...first,
      occurredAt: '2026-09-30T00:02:00Z',
      payload: { sha: 'abcdef0', message: 'Later observation' }
    }
    const middle = commitDevelopmentEventFixture({
      eventId: 'middle',
      occurredAt: '2026-09-30T00:01:00Z'
    })

    expect(projectDevelopmentEventsToTimeline([first, middle, later])).toEqual(
      projectDevelopmentEventsToTimeline([middle, first])
    )
    expect(projectDevelopmentEventsToTimeline([later, middle, first])).toEqual(
      projectDevelopmentEventsToTimeline([later, middle])
    )
  })

  it('keeps distinct project/event tuples even when IDs or delimiter-joined keys match', () => {
    const identities = [
      ['project-1', 'event-1'],
      ['project-1', 'event-2'],
      ['project-2', 'event-1'],
      ['project:1', 'event'],
      ['project', '1:event']
    ] as const
    const events = identities.map(([projectId, eventId]) =>
      commitDevelopmentEventFixture({ projectId, eventId })
    )

    expect(
      projectDevelopmentEventsToTimeline([...events, ...structuredClone(events)]).map(
        (item) => item.eventId
      )
    ).toEqual(identities.map(([, eventId]) => eventId))
  })

  it.each([
    { provider: 'github', context: ' (GitHub)', ids: ['actor-1', 'actor-2'] },
    { provider: 'codex', context: ' (Codex)', ids: ['actor-1', 'actor-2'] },
    { provider: 'codex', context: ' (Codex)', ids: ['task-actor', 'task_actor'] },
    { provider: undefined, context: '', ids: ['task-actor', 'task_actor'] },
    { provider: undefined, context: '', ids: ['Actor-1', 'actor-1'] }
  ])('preserves exact actor IDs for $ids with provider $provider', ({ provider, context, ids }) => {
    const events = ids.map((id, index) =>
      taskLifecycleDevelopmentEventFixture({
        eventId: `actor-event-${index}`,
        actor: { type: 'human', id, provider }
      })
    )
    const originalEvents = structuredClone(events)
    for (const event of events) {
      Object.freeze(event.actor)
      Object.freeze(event)
    }
    const items = projectDevelopmentEventsToTimeline(Object.freeze(events))

    expect(items.map((item) => item.actor)).toEqual(
      ids.map((id) => ({ id, label: `${id}${context}`, type: 'human', provider }))
    )
    expect(new Set(items.map((item) => item.actor.label)).size).toBe(ids.length)
    for (const [index, id] of ids.entries()) {
      expect(filterTimelineItems(items, { actorId: id }).map((item) => item.eventId)).toEqual([
        `actor-event-${index}`
      ])
    }
    expect(projectDevelopmentEventsToTimeline(events)).toEqual(items)
    expect(events).toEqual(originalEvents)
  })

  it('sorts by occurredAt with the most recent event first', () => {
    const items = projectDevelopmentEventsToTimeline([
      eventAt(taskLifecycleDevelopmentEventFixture({ eventId: 'older' }), '2026-09-30T14:22:00Z'),
      eventAt(commitDevelopmentEventFixture({ eventId: 'newer' }), '2026-09-30T14:31:00Z')
    ])

    expect(items.map((item) => item.eventId)).toEqual(['newer', 'older'])
  })

  it('shows the same local time for UTC and offset timestamps across midnight', () => {
    const utc = '2026-12-24T15:05:00Z'
    const tokyo = '2026-12-25T00:05:00+09:00'
    const items = projectDevelopmentEventsToTimeline([
      eventAt(commitDevelopmentEventFixture({ eventId: 'utc' }), utc),
      eventAt(commitDevelopmentEventFixture({ eventId: 'tokyo' }), tokyo)
    ])

    const expected = new Date(utc).toLocaleTimeString(undefined, { timeStyle: 'short' })
    expect(items.map((item) => item.timeLabel)).toEqual([expected, expected])
  })

  it('projects representative DevelopmentEvent v1 events into human-readable timeline rows', () => {
    const items = projectDevelopmentEventsToTimeline([
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-started',
        eventType: 'task.started',
        taskId: '42',
        payload: { title: 'Wire Project Pulse' }
      }),
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-completed',
        eventType: 'task.completed',
        taskId: '42',
        payload: { title: 'Wire Project Pulse', result: 'done' }
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-started',
        eventType: 'agent.started',
        actor: { type: 'agent', id: 'claude-1', provider: 'claude' },
        payload: { agentId: 'claude-1', status: 'started' }
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-completed',
        eventType: 'agent.completed',
        actor: { type: 'agent', id: 'codex-2', provider: 'codex' },
        payload: { agentId: 'codex-2', status: 'completed' }
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-failed',
        eventType: 'agent.failed',
        actor: { type: 'agent', id: 'codex-1', provider: 'codex' },
        payload: { agentId: 'codex-1', status: 'failed', errorMessage: 'typecheck failed' }
      }),
      fileChangedDevelopmentEventFixture({
        eventId: 'file-changed',
        payload: { path: 'src/auth.ts', changeType: 'modified' }
      }),
      commitDevelopmentEventFixture({
        eventId: 'commit-created',
        payload: { sha: 'abcdef123456', message: 'Add Project Pulse', branch: 'feature/pulse' }
      }),
      pullRequestDevelopmentEventFixture({
        eventId: 'pr-created',
        payload: {
          provider: 'github',
          pullRequestId: '105',
          url: 'https://github.com/acme/app/pull/105',
          title: 'Add Project Pulse'
        }
      }),
      humanActionDevelopmentEventFixture({
        eventId: 'review-requested',
        payload: {
          provider: 'github',
          reviewId: 'review-105',
          status: 'requested',
          pullRequestId: '105'
        }
      }),
      reviewDevelopmentEventFixture({
        eventId: 'review-completed',
        payload: {
          provider: 'github',
          reviewId: 'review-105',
          status: 'completed',
          pullRequestId: '105'
        }
      }),
      testCompletedDevelopmentEventFixture({
        eventId: 'tests-passed',
        payload: { status: 'passed', suite: 'unit', passed: 128, failed: 0 }
      }),
      testCompletedDevelopmentEventFixture({
        eventId: 'tests-failed',
        payload: { status: 'failed', suite: 'typecheck', passed: 12, failed: 1 }
      })
    ])

    expect(items.map((item) => [item.eventId, item.title, item.status])).toEqual([
      ['task-started', 'Started task #42', 'active'],
      ['task-completed', 'Completed task #42', 'success'],
      ['agent-started', 'claude-1 (Claude) started', 'active'],
      ['agent-completed', 'codex-2 (Codex) completed', 'success'],
      ['agent-failed', 'codex-1 (Codex) failed', 'danger'],
      ['file-changed', 'src/auth.ts changed', 'neutral'],
      ['commit-created', 'Commit abcdef1 created', 'success'],
      ['pr-created', 'PR #105 created', 'success'],
      ['review-requested', 'Review requested for PR #105', 'attention'],
      ['review-completed', 'Review completed for PR #105', 'success'],
      ['tests-passed', 'Tests passed', 'success'],
      ['tests-failed', 'Tests failed', 'danger']
    ])
    expect(items.find((item) => item.eventId === 'file-changed')?.related.file).toEqual({
      path: 'src/auth.ts',
      changeType: 'modified'
    })
  })

  it('handles missing optional data without leaking raw payload objects', () => {
    const items = projectDevelopmentEventsToTimeline([
      commitDevelopmentEventFixture({
        eventId: 'minimal-commit',
        payload: { sha: '1234567', metadata: { hidden: 'do-not-render' } }
      }),
      taskLifecycleDevelopmentEventFixture({
        eventId: 'minimal-task',
        taskId: undefined,
        payload: { metadata: { hidden: 'do-not-render' } }
      })
    ])

    const renderedText = items
      .flatMap((item) => [item.title, item.summary, item.actor.label, ...item.badges])
      .join(' ')

    expect(items.map((item) => item.title)).toEqual(['Commit 1234567 created', 'Started task'])
    expect(renderedText).not.toContain('do-not-render')
    expect(renderedText).not.toContain('{')
    expect(renderedText).not.toContain('"metadata"')
  })
})

describe('filterTimelineItems', () => {
  it.each(['24h', '7d'] as const)(
    'includes only the inclusive %s window through now',
    (timeWindow) => {
      const nowMs = Date.parse('2026-09-30T12:00:00.000Z')
      const durationMs = (timeWindow === '24h' ? 1 : 7) * 24 * 60 * 60 * 1000
      const items = projectDevelopmentEventsToTimeline(
        [
          { eventId: 'future', occurredAtMs: nowMs + 1 },
          { eventId: 'now', occurredAtMs: nowMs },
          { eventId: 'lower-bound', occurredAtMs: nowMs - durationMs },
          { eventId: 'too-old', occurredAtMs: nowMs - durationMs - 1 }
        ].map(({ eventId, occurredAtMs }) =>
          commitDevelopmentEventFixture({
            eventId,
            occurredAt: new Date(occurredAtMs).toISOString()
          })
        )
      )

      expect(filterTimelineItems(items, { timeWindow }, nowMs).map((item) => item.eventId)).toEqual(
        ['now', 'lower-bound']
      )
      expect(filterTimelineItems(items, { timeWindow: 'all' }, nowMs)).toEqual(items)
      expect(filterTimelineItems(items, {}, nowMs)).toEqual(items)
    }
  )

  it('distinguishes the literal all identity from an absent actor or task filter', () => {
    const items = projectDevelopmentEventsToTimeline([
      taskLifecycleDevelopmentEventFixture({
        eventId: 'literal-all',
        taskId: 'all',
        actor: { type: 'agent', id: 'all' }
      }),
      taskLifecycleDevelopmentEventFixture({
        eventId: 'other',
        taskId: 'other',
        actor: { type: 'agent', id: 'other' }
      })
    ])

    expect(filterTimelineItems(items, { actorId: 'all' }).map((item) => item.eventId)).toEqual([
      'literal-all'
    ])
    expect(filterTimelineItems(items, { taskId: 'all' }).map((item) => item.eventId)).toEqual([
      'literal-all'
    ])
    expect(filterTimelineItems(items, {})).toEqual(items)
    expect(filterTimelineItems(items, { actorId: '' })).toEqual(items)
    expect(filterTimelineItems(items, { taskId: '' })).toEqual(items)
  })

  it('filters projected items by category, actor, task, and time window', () => {
    const items = projectDevelopmentEventsToTimeline([
      eventAt(
        taskLifecycleDevelopmentEventFixture({
          eventId: 'task-1',
          taskId: 'task-1',
          occurredAt: '2026-09-30T10:00:00Z'
        }),
        '2026-09-30T10:00:00Z'
      ),
      eventAt(
        agentDevelopmentEventFixture({
          eventId: 'agent-1',
          eventType: 'agent.started',
          taskId: 'task-1',
          actor: { type: 'agent', id: 'agent-1', provider: 'codex' }
        }),
        '2026-09-30T10:05:00Z'
      ),
      eventAt(
        fileChangedDevelopmentEventFixture({
          eventId: 'file-1',
          taskId: 'task-2',
          actor: { type: 'agent', id: 'agent-2', provider: 'claude' }
        }),
        '2026-09-28T10:05:00Z'
      )
    ])

    expect(filterTimelineItems(items, { category: 'agent' }).map((item) => item.eventId)).toEqual([
      'agent-1'
    ])
    expect(filterTimelineItems(items, { actorId: 'agent-2' }).map((item) => item.eventId)).toEqual([
      'file-1'
    ])
    expect(filterTimelineItems(items, { taskId: 'task-1' }).map((item) => item.eventId)).toEqual([
      'agent-1',
      'task-1'
    ])
    expect(
      filterTimelineItems(items, { timeWindow: '24h' }, Date.parse('2026-09-30T12:00:00Z')).map(
        (item) => item.eventId
      )
    ).toEqual(['agent-1', 'task-1'])
  })
})

describe('projectPulseSummary', () => {
  it('uses the first event per project and event identity for timeline and summary', () => {
    const started = taskLifecycleDevelopmentEventFixture({
      projectId: 'project-a',
      eventId: 'same-id',
      taskId: 'task-a',
      eventType: 'task.started',
      occurredAt: '2026-09-30T00:00:00Z'
    })
    const completed = taskLifecycleDevelopmentEventFixture({
      ...started,
      eventType: 'task.completed',
      occurredAt: '2026-09-30T00:01:00Z'
    })
    const otherProject = { ...started, projectId: 'project-b' }
    const events = [started, completed, otherProject]
    const original = structuredClone(events)

    expect(projectDevelopmentEventsToTimeline(events).map((item) => item.eventType)).toEqual([
      'task.started',
      'task.started'
    ])
    expect(projectPulseSummary(events)).toMatchObject({ activeTasks: 2, recentlyCompletedTasks: 0 })
    expect(projectPulseSummary([completed, started])).toMatchObject({
      activeTasks: 0,
      recentlyCompletedTasks: 1
    })
    expect(events).toEqual(original)
  })

  it('counts the first observation when failure and success share an event identity', () => {
    const failed = testCompletedDevelopmentEventFixture({
      projectId: 'project-a',
      eventId: 'same-test',
      payload: { status: 'failed' }
    })
    const passed = testCompletedDevelopmentEventFixture({
      ...failed,
      payload: { status: 'passed' }
    })

    expect(projectPulseSummary([failed, passed]).recentFailures).toBe(1)
    expect(projectPulseSummary([passed, failed]).recentFailures).toBe(0)
    expect(
      projectPulseSummary([failed, { ...failed, projectId: 'project-b' }]).recentFailures
    ).toBe(2)
  })

  it('derives pulse counters from the same event collection', () => {
    const events = [
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-a-start',
        eventType: 'task.started',
        taskId: 'task-a'
      }),
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-b-start',
        eventType: 'task.started',
        taskId: 'task-b'
      }),
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-b-complete',
        occurredAt: '2026-09-30T00:01:00Z',
        eventType: 'task.completed',
        taskId: 'task-b'
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-a-start',
        eventType: 'agent.started',
        payload: { agentId: 'agent-a', status: 'started' }
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-b-start',
        eventType: 'agent.started',
        payload: { agentId: 'agent-b', status: 'started' }
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-b-failed',
        occurredAt: '2026-09-30T00:01:00Z',
        eventType: 'agent.failed',
        payload: { agentId: 'agent-b', status: 'failed' }
      }),
      humanActionDevelopmentEventFixture({
        eventId: 'review-open',
        payload: {
          provider: 'github',
          reviewId: 'review-open',
          status: 'requested',
          pullRequestId: '7'
        }
      }),
      testCompletedDevelopmentEventFixture({
        eventId: 'test-failed',
        payload: { status: 'failed', suite: 'unit', failed: 2 }
      })
    ]

    const expected = {
      activeTasks: 1,
      activeAgents: 1,
      pendingReviews: 1,
      recentFailures: 2,
      recentlyCompletedTasks: 1
    }
    const originalEvents = structuredClone(events)
    const replayedEvents = Object.freeze([...events, ...events])

    expect(projectPulseSummary(events)).toEqual(expected)
    expect(projectPulseSummary(replayedEvents)).toEqual(expected)
    expect(projectPulseSummary(replayedEvents.toReversed())).toEqual(expected)
    expect(events).toEqual(originalEvents)
    expect(replayedEvents).toEqual([...originalEvents, ...originalEvents])
  })

  it.each(['agent.failed', 'test.completed'] as const)(
    'counts distinct project/event tuples for %s failures',
    (eventType) => {
      const identities = [
        ['project-1', 'failure-1'],
        ['project-1', 'failure-2'],
        ['project-2', 'failure-1'],
        ['project:1', 'failure'],
        ['project', '1:failure']
      ] as const
      const events = identities.map(([projectId, eventId]) =>
        eventType === 'agent.failed'
          ? agentDevelopmentEventFixture({
              projectId,
              eventId,
              eventType,
              payload: { agentId: 'agent-1', status: 'failed' }
            })
          : testCompletedDevelopmentEventFixture({
              projectId,
              eventId,
              payload: { status: 'failed', suite: 'unit', failed: 1 }
            })
      )

      expect(projectPulseSummary([...events, ...events]).recentFailures).toBe(identities.length)
      expect(projectPulseSummary(events.toReversed()).recentFailures).toBe(identities.length)
    }
  )

  it('restores active and pending counts after a later restart or request', () => {
    const previous = [
      taskLifecycleDevelopmentEventFixture({
        eventId: 'task-complete',
        eventType: 'task.completed'
      }),
      agentDevelopmentEventFixture({
        eventId: 'agent-failed',
        eventType: 'agent.failed',
        payload: { agentId: 'agent-1', status: 'failed' }
      }),
      reviewDevelopmentEventFixture({
        payload: { provider: 'github', reviewId: 'review-request-1', status: 'completed' }
      })
    ]
    const later = '2026-09-30T09:01:00+09:00'
    const current = [
      taskLifecycleDevelopmentEventFixture({ occurredAt: later }),
      agentDevelopmentEventFixture({
        eventId: 'agent-restarted',
        eventType: 'agent.started',
        occurredAt: later
      }),
      humanActionDevelopmentEventFixture({ occurredAt: later })
    ]
    const expected = {
      activeTasks: 1,
      activeAgents: 1,
      pendingReviews: 1,
      recentFailures: 1,
      recentlyCompletedTasks: 0
    }

    expect(projectPulseSummary([...previous, ...current])).toEqual(expected)
    expect(projectPulseSummary(Object.freeze([...current, ...previous, ...current]))).toEqual(
      expected
    )
  })

  it('keeps matching task, agent, and review IDs separate across projects', () => {
    const events = [
      taskLifecycleDevelopmentEventFixture(),
      taskLifecycleDevelopmentEventFixture({
        eventType: 'task.completed',
        projectId: 'project-2'
      }),
      agentDevelopmentEventFixture({ eventType: 'agent.started' }),
      agentDevelopmentEventFixture({
        eventType: 'agent.completed',
        projectId: 'project-2',
        payload: { agentId: 'agent-1', status: 'completed' }
      }),
      humanActionDevelopmentEventFixture(),
      reviewDevelopmentEventFixture({
        projectId: 'project-2',
        payload: { provider: 'github', reviewId: 'review-request-1', status: 'completed' }
      })
    ]

    expect(projectPulseSummary(events)).toEqual({
      activeTasks: 1,
      activeAgents: 1,
      pendingReviews: 1,
      recentFailures: 0,
      recentlyCompletedTasks: 1
    })
  })

  it('breaks simultaneous lifecycle ties by event ID independently of input order', () => {
    const start = taskLifecycleDevelopmentEventFixture({ eventId: 'b-start' })
    const complete = taskLifecycleDevelopmentEventFixture({
      eventId: 'a-complete',
      occurredAt: '2026-09-30T09:00:00+09:00',
      eventType: 'task.completed'
    })

    expect(projectPulseSummary([start, complete]).activeTasks).toBe(1)
    expect(projectPulseSummary([complete, start]).activeTasks).toBe(1)
  })

  it('settles an agent when a system actor reports completion', () => {
    const start = agentDevelopmentEventFixture({ eventType: 'agent.started' })
    const complete = agentDevelopmentEventFixture({
      eventId: 'system-completion',
      eventType: 'agent.completed',
      occurredAt: '2026-09-30T00:01:00Z',
      actor: { type: 'system', id: 'devcrew' },
      payload: { agentId: 'agent-1', status: 'completed' }
    })

    expect(projectPulseSummary([complete, start]).activeAgents).toBe(0)
  })
})
