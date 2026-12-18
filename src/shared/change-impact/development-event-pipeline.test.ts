import { describe, expect, it } from 'vitest'
import { parseDevelopmentEvent, parseDevelopmentEventReplay } from '../development-event-schema'
import { fileChangedDevelopmentEventFixture } from '../development-event-fixtures'
import { projectDevelopmentEventToGraphUpdates } from '../activity-graph/development-event-to-activity-graph'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../activity-graph/activity-graph-reducer'
import { activityGraphNodeId } from '../activity-graph/activity-graph-identities'
import { detectChangeImpact } from './detect-change-impact'

const changed = (projectId: string, taskId: string, eventId: string, path = 'src/共有/🚀.ts') =>
  fileChangedDevelopmentEventFixture({
    projectId,
    taskId,
    eventId,
    payload: { path, changeType: 'modified' }
  })

function replay(raw: unknown[]) {
  let graph = createActivityGraph()
  for (const input of raw) {
    const parsed = parseDevelopmentEvent(input)
    if (!parsed.ok) {
      continue
    }
    const update = projectDevelopmentEventToGraphUpdates(parsed.value)
    if (update) {
      graph = applyActivityGraphUpdate(graph, update)
    }
  }
  return graph
}

const pair = () => [changed('项目🚀', 'task-a', 'event-a'), changed('项目🚀', 'task-b', 'event-b')]

describe('verified DevelopmentEvent to graph to Change Impact pipeline', () => {
  it('retains exact Unicode scope and task-specific evidence through a JSON round trip', () => {
    const graph = replay(JSON.parse(JSON.stringify(pair())))
    const signals = detectChangeImpact(graph)
    expect(signals).toHaveLength(1)
    expect(signals[0]).toMatchObject({
      projectId: '项目🚀',
      signalType: 'potential_file_overlap',
      taskIds: ['task-a', 'task-b'],
      affectedFiles: ['src/共有/🚀.ts'],
      evidenceRefs: ['event-a', 'event-b']
    })
    expect(
      signals[0].taskEvidence.map(({ taskId, evidenceRefs }) => ({ taskId, evidenceRefs }))
    ).toEqual([
      { taskId: 'task-a', evidenceRefs: ['event-a'] },
      { taskId: 'task-b', evidenceRefs: ['event-b'] }
    ])
    expect(signals[0].explanation).toContain('does not establish')
  })

  it('keeps matching event/task/file identities isolated across projects', () => {
    const first = changed('project-a', 'task-a', 'same-event')
    const foreign = changed('project-b', 'task-a', 'same-event')
    const graph = replay([first, foreign])
    expect(detectChangeImpact(graph)).toEqual([])
    expect(graph.nodes.filter((node) => node.type === 'task').map((node) => node.id)).toEqual([
      activityGraphNodeId('project-a', 'task', 'task-a'),
      activityGraphNodeId('project-b', 'task', 'task-a')
    ])
    const [signal] = detectChangeImpact(
      replay([first, foreign, changed('project-a', 'task-b', 'other-event')])
    )
    expect(signal.projectId).toBe('project-a')
    expect(
      signal.taskEvidence.every((entry) => entry.taskNodeId.startsWith('project:project-a:'))
    ).toBe(true)
  })

  it('is stable when identical events are replayed or delivered in a different order', () => {
    const events = pair()
    const expected = replay(events)
    expect(replay([...events, ...events])).toEqual(expected)
    expect(replay(events.toReversed())).toEqual(expected)
    expect(detectChangeImpact(replay([...events, ...events]))).toEqual(detectChangeImpact(expected))
  })

  it('uses canonical relative file identity across slash and dot-segment spellings', () => {
    const graph = replay([
      changed('p', 'a', 'a', './src/sub/../shared.ts'),
      changed('p', 'b', 'b', 'src\\shared.ts')
    ])
    expect(detectChangeImpact(graph)).toMatchObject([
      {
        projectId: 'p',
        affectedFiles: ['src/shared.ts'],
        evidenceRefs: ['a', 'b']
      }
    ])
  })

  it.each(['\ud800', '\udfff'])(
    'rejects malformed identity %j without partial graph evidence',
    (bad) => {
      const original = pair()
      const expected = replay(original)
      const base = changed('bad-project', 'bad-task', 'bad-event')
      const malformed = [
        { ...base, projectId: bad },
        { ...base, taskId: bad },
        { ...base, eventId: bad },
        { ...base, actor: { type: 'agent', id: bad, provider: 'codex' } },
        { ...base, payload: { ...base.payload, path: `src/${bad}.ts` } }
      ].map((value) => JSON.parse(JSON.stringify(value)))
      for (const event of malformed) {
        expect(parseDevelopmentEvent(event).ok).toBe(true)
        expect(projectDevelopmentEventToGraphUpdates(event)).toBeUndefined()
      }
      expect(replay([...original, ...malformed])).toEqual(expected)
      expect(detectChangeImpact(replay([...original, ...malformed]))).toEqual(
        detectChangeImpact(expected)
      )
    }
  )

  it('rejects calendar and cyclic metadata errors before any new graph evidence is applied', () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const base = changed('bad-project', 'bad-task', 'bad-event')
    const invalid = [
      { ...base, occurredAt: '2025-02-29T12:00:00Z' },
      { ...base, payload: { ...base.payload, metadata: cycle } }
    ]
    for (const event of invalid) {
      expect(parseDevelopmentEvent(event).ok).toBe(false)
      expect(projectDevelopmentEventToGraphUpdates(event)).toBeUndefined()
      expect(parseDevelopmentEventReplay([pair()[0], event])).toMatchObject({ ok: false, index: 1 })
    }
    expect(replay([...pair(), ...invalid])).toEqual(replay(pair()))
  })
})
