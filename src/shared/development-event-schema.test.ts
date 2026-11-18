import { describe, expect, it } from 'vitest'
import {
  DEVELOPMENT_EVENT_TYPES,
  assertDevelopmentEvent,
  parseDevelopmentEvent,
  parseDevelopmentEventReplay,
  serializeDevelopmentEvent
} from './development-event-schema'
import {
  agentActionDevelopmentEventFixture,
  commitDevelopmentEventFixture,
  fileChangedDevelopmentEventFixture,
  humanActionDevelopmentEventFixture,
  pullRequestDevelopmentEventFixture,
  reviewDevelopmentEventFixture,
  taskLifecycleDevelopmentEventFixture,
  testCompletedDevelopmentEventFixture
} from './development-event-fixtures'

describe('DevelopmentEvent v1 validation', () => {
  it('accepts representative human, agent, lifecycle, source-control, review, and test events', () => {
    const fixtures = [
      humanActionDevelopmentEventFixture(),
      agentActionDevelopmentEventFixture(),
      taskLifecycleDevelopmentEventFixture(),
      fileChangedDevelopmentEventFixture(),
      commitDevelopmentEventFixture(),
      pullRequestDevelopmentEventFixture(),
      reviewDevelopmentEventFixture(),
      testCompletedDevelopmentEventFixture()
    ]

    for (const fixture of fixtures) {
      expect(parseDevelopmentEvent(fixture)).toEqual({ ok: true, value: fixture })
    }
  })

  it('keeps the initial v1 taxonomy intentionally small', () => {
    expect(DEVELOPMENT_EVENT_TYPES).toEqual([
      'task.started',
      'task.completed',
      'agent.started',
      'agent.completed',
      'agent.failed',
      'file.changed',
      'commit.created',
      'pull_request.created',
      'review.requested',
      'review.completed',
      'test.completed'
    ])
  })

  it('rejects invalid version, event type, timestamp, and missing required identity fields', () => {
    const event = humanActionDevelopmentEventFixture()

    expect(parseDevelopmentEvent({ ...event, version: 2 }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, eventType: 'timeline.created' }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, occurredAt: 'yesterday' }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, projectId: '' }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, actor: { type: 'human', id: '' } }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, actor: { type: 'robot', id: 'u-1' } }).ok).toBe(false)
  })

  it.each([
    '2025-02-29T12:00:00Z',
    '1900-02-29T12:00:00Z',
    '2100-02-29T12:00:00Z',
    '2024-02-30T12:00:00Z',
    '2026-04-31T12:00:00Z',
    '2025-02-29T00:30:00+09:00',
    '2025-02-29T23:30:00-09:00',
    '2025-02-29T12:00',
    '+002025-02-29T12:00:00Z'
  ])('rejects invalid calendar date %s instead of normalizing it', (occurredAt) => {
    expect(parseDevelopmentEvent({ ...humanActionDevelopmentEventFixture(), occurredAt })).toEqual({
      ok: false,
      error: 'occurredAt: Invalid ISO timestamp'
    })
  })

  it.each([
    '2024-00-01T00:00:00Z',
    '2024-13-01T00:00:00Z',
    '2024-01-00T00:00:00Z',
    '2024-01-32T00:00:00Z',
    '2024-02-29',
    '2024-02-29t12:00:00Z',
    '2024-02-29T1:00:00Z',
    '2024-02-29T12:00:00.Z',
    '2024-02-29T12:00:60Z',
    '2024-02-29T25:00:00Z',
    '2024-02-29T24:00:01Z',
    '2024-02-29T12:00:00+24:00',
    '2024-02-29T12:00:00+09:60',
    '2024-02-29T12:00:00+09',
    '2024-02-29T12:00:00Zjunk',
    'prefix2024-02-29T12:00:00Z',
    '12024-02-29T12:00:00Z',
    '-000000-02-29T12:00:00Z',
    ' 2024-02-29T12:00:00Z',
    '2024-02-29T12:00:00Z\n'
  ])('rejects malformed timestamp %j', (occurredAt) => {
    expect(parseDevelopmentEvent({ ...humanActionDevelopmentEventFixture(), occurredAt }).ok).toBe(
      false
    )
  })

  it.each([
    '2024-02-29T12:34:56.000Z',
    '2000-02-29T12:34:56Z',
    '0000-02-29T00:00:00Z',
    '0099-02-28T00:00:00Z',
    '1900-02-28T00:00:00Z',
    '2024-02-29T00:30:00+09:00',
    '2024-02-29T23:30:00-09:00',
    '2024-02-29T12:34:56.123456+0900',
    '2024-02-29T12:34:56-0530',
    '2024-02-29T12:34Z',
    '2024-02-29T12:34',
    '2024-02-29T12:34:56',
    '2024-02-29T12:34:56.1',
    '2024-02-29T12:34:56z',
    '2024-02-29T24:00:00Z',
    '+002024-02-29T00:00:00Z',
    '-000004-02-29T00:00:00Z'
  ])('preserves supported ISO timestamp representation %s', (occurredAt) => {
    const event = { ...humanActionDevelopmentEventFixture(), occurredAt }

    expect(parseDevelopmentEvent(event)).toEqual({ ok: true, value: event })
    expect(JSON.parse(serializeDevelopmentEvent(event))).toEqual(event)
  })

  it('validates optional task and session identifiers when present', () => {
    const event = taskLifecycleDevelopmentEventFixture()

    expect(parseDevelopmentEvent({ ...event, taskId: '' }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, sessionId: '' }).ok).toBe(false)
    expect(parseDevelopmentEvent({ ...event, taskId: undefined, sessionId: undefined }).ok).toBe(
      true
    )
  })

  it('validates event-specific payload fields without admitting raw provider objects', () => {
    expect(
      parseDevelopmentEvent({
        ...fileChangedDevelopmentEventFixture(),
        payload: { path: 'src/index.ts', changeType: 'rewritten' }
      }).ok
    ).toBe(false)
    expect(
      parseDevelopmentEvent({ ...commitDevelopmentEventFixture(), payload: { sha: '' } }).ok
    ).toBe(false)
    expect(
      parseDevelopmentEvent({
        ...pullRequestDevelopmentEventFixture(),
        payload: { provider: 'github', pullRequestId: 12, url: 'https://example.test/pr/12' }
      }).ok
    ).toBe(false)
    expect(
      parseDevelopmentEvent({
        ...reviewDevelopmentEventFixture(),
        payload: { provider: 'github', reviewId: 'review-1', status: 'dismissed' }
      }).ok
    ).toBe(false)
    expect(
      parseDevelopmentEvent({
        ...testCompletedDevelopmentEventFixture(),
        payload: { status: 'unknown' }
      }).ok
    ).toBe(false)
    expect(
      parseDevelopmentEvent({
        ...commitDevelopmentEventFixture(),
        payload: { sha: 'abc1234', metadata: { rawProviderObject: () => 'not-json' } }
      }).ok
    ).toBe(false)
  })
})

describe('DevelopmentEvent v1 serialization and replay', () => {
  const cyclicMetadataCases = [
    {
      name: 'object',
      create: () => {
        const metadata: Record<string, unknown> = {}
        metadata.self = metadata
        return metadata
      }
    },
    {
      name: 'array',
      create: () => {
        const values: unknown[] = []
        values.push(values)
        return { values }
      }
    },
    {
      name: 'indirect object/array',
      create: () => {
        const metadata: Record<string, unknown> = {}
        metadata.values = [{ parent: metadata }]
        return metadata
      }
    }
  ]

  describe.each(cyclicMetadataCases)('cyclic $name metadata', ({ create }) => {
    function cyclicEvent() {
      return { ...commitDevelopmentEventFixture(), payload: { sha: 'abc1234', metadata: create() } }
    }

    it('returns a parse failure rather than throwing', () => {
      expect(parseDevelopmentEvent(cyclicEvent())).toEqual({
        ok: false,
        error: expect.stringMatching(/^payload\.metadata:/)
      })
    })

    it('throws the validation assertion error', () => {
      expect(() => assertDevelopmentEvent(cyclicEvent())).toThrow(
        /^Invalid DevelopmentEvent v1: payload\.metadata:/
      )
    })

    it('rejects serialization through the validation assertion', () => {
      expect(() => serializeDevelopmentEvent(cyclicEvent())).toThrow(
        /^Invalid DevelopmentEvent v1: payload\.metadata:/
      )
    })

    it('returns the first invalid replay index rather than throwing', () => {
      expect(
        parseDevelopmentEventReplay([commitDevelopmentEventFixture(), cyclicEvent(), cyclicEvent()])
      ).toEqual({ ok: false, index: 1, error: expect.stringMatching(/^payload\.metadata:/) })
    })
  })

  it('preserves nested JSON and repeated noncyclic object and array references', () => {
    const object = { text: 'value', number: 42, boolean: true, empty: null }
    const array = [object, { nested: [false, null, 1.5] }]
    const event = commitDevelopmentEventFixture({
      payload: { sha: 'abc1234', metadata: { first: object, second: object, array, again: array } }
    })

    expect(parseDevelopmentEvent(event)).toEqual({ ok: true, value: event })
    expect(assertDevelopmentEvent(event)).toEqual(event)
    expect(JSON.parse(serializeDevelopmentEvent(event))).toEqual(event)
    expect(parseDevelopmentEventReplay([event, event])).toEqual({
      ok: true,
      events: [event, event]
    })
  })

  it('round-trips through JSON without changing the canonical event', () => {
    const event = agentActionDevelopmentEventFixture()
    const serialized = serializeDevelopmentEvent(event)

    expect(JSON.parse(serialized)).toEqual(event)
    expect(parseDevelopmentEvent(JSON.parse(serialized))).toEqual({ ok: true, value: event })
  })

  it('parses replay batches in the order supplied by the caller', () => {
    const first = taskLifecycleDevelopmentEventFixture({
      eventId: 'evt-task-started',
      eventType: 'task.started'
    })
    const second = taskLifecycleDevelopmentEventFixture({
      eventId: 'evt-task-completed',
      eventType: 'task.completed'
    })

    expect(parseDevelopmentEventReplay([first, second])).toEqual({
      ok: true,
      events: [first, second]
    })
  })

  it('fails replay parsing predictably on the first invalid event', () => {
    const first = taskLifecycleDevelopmentEventFixture()
    const second = { ...commitDevelopmentEventFixture(), occurredAt: 'not-a-date' }

    expect(parseDevelopmentEventReplay([first, second])).toMatchObject({
      ok: false,
      index: 1
    })
  })
})
