import { expect, it } from 'vitest'
import { parseTeamDevelopmentEvent, type TeamDevelopmentEvent } from './team-development-event'

const base = {
  schemaVersion: 1,
  eventId: 'e1',
  teamId: 'team',
  projectId: 'app',
  taskId: 'Auth API',
  timestamp: '2026-12-17T12:00:00Z',
  eventType: 'TASK_STARTED',
  actor: { type: 'human', id: 'engineer' },
  summary: 'Task started',
  payload: {}
} satisfies TeamDevelopmentEvent

const vocabulary = [
  'TASK_STARTED',
  'TASK_STATUS_CHANGED',
  'PLAN_CHANGED',
  'SCOPE_CHANGED',
  'FILES_CHANGED',
  'PUBLIC_CONTRACT_CHANGED',
  'IMPLEMENTATION_COMPLETED',
  'REVIEW_REQUESTED',
  'REVIEW_FINDING_CREATED',
  'REVIEW_FINDING_RESOLVED',
  'TEST_RESULT',
  'SECURITY_CHECK_RESULT',
  'DEPENDENCY_IMPACT',
  'HUMAN_DECISION_REQUIRED',
  'HANDOFF_CREATED',
  'HANDOFF_ACCEPTED',
  'PR_READY'
]

it.each(vocabulary)('accepts Team v1 %s', (eventType) => {
  const event = { ...base, eventType }
  expect(parseTeamDevelopmentEvent(event)).toEqual({ ok: true, value: event })
})

const examples: TeamDevelopmentEvent[] = [
  { ...base, actor: { type: 'agent', id: 'a1' }, agent: { provider: 'claude' }, runId: 'r1' },
  {
    ...base,
    eventId: 'e2',
    eventType: 'FILES_CHANGED',
    actor: { type: 'agent', id: 'a2' },
    agent: { provider: 'codex' },
    scope: { files: ['src/auth.ts'] },
    summary: 'Auth updated',
    payload: { counts: { added: 2, removed: 1 }, tests: [true, null] }
  },
  { ...base, eventId: 'e3', eventType: 'HUMAN_DECISION_REQUIRED', summary: 'Select API version' },
  {
    ...base,
    eventId: 'e4',
    eventType: 'TEST_RESULT',
    actor: { type: 'ci', id: 'ci1' },
    evidenceRefs: [{ kind: 'test', id: 'report1' }],
    summary: 'Unit tests passed',
    payload: { passed: 3 }
  },
  {
    ...base,
    eventId: 'e5',
    eventType: 'REVIEW_FINDING_CREATED',
    actor: { type: 'human', id: 'reviewer' },
    summary: 'Missing timeout',
    evidenceRefs: [{ kind: 'review', id: 'finding1' }]
  },
  {
    ...base,
    eventId: 'e6',
    eventType: 'PR_READY',
    actor: { type: 'system', id: 'scm' },
    summary: 'Ready for review',
    evidenceRefs: [{ kind: 'pr', id: 'pr1' }]
  }
]
it.each(examples)('replays $eventId with stable identity and evidence', (example) => {
  const event = { ...example, correlationId: 'flow', idempotencyKey: example.eventId }
  const first = parseTeamDevelopmentEvent(event)
  expect(first).toEqual({ ok: true, value: event })
  if (first.ok) {
    expect(parseTeamDevelopmentEvent(JSON.parse(JSON.stringify(first.value)))).toEqual(first)
  }
})

const cycle: Record<string, unknown> = {}
cycle.self = cycle
it.each([
  { schemaVersion: 2 },
  { schemaVersion: '1' },
  { eventType: 'UNKNOWN' },
  { eventId: '' },
  { projectId: undefined },
  { teamId: ' ' },
  { actor: { type: 'agent', id: 'a' } },
  { actor: { type: 'user', id: 'x' } },
  { agent: { provider: '' } },
  { timestamp: '2026-02-30T12:00:00Z' },
  { timestamp: '2026-12-17T12:00:00' },
  { payload: cycle },
  { payload: { value: Number.NaN } },
  { payload: { value: new Map() } },
  { payload: { value: BigInt(3) } },
  { payload: { value: undefined } },
  { payload: { value: new Date() } },
  { payload: [] },
  { evidenceRefs: [{ kind: 'test', id: 't', body: 'raw' }] },
  { source: 'legacy' },
  { summary: '  ' }
])('rejects invalid Team data %#', (change) => {
  expect(parseTeamDevelopmentEvent({ ...base, ...change })).toEqual({
    ok: false,
    error: expect.any(String)
  })
})
