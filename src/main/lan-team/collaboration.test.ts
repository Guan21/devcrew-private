import { randomUUID } from 'node:crypto'
import { expect, it, vi, onTestFinished } from 'vitest'
import { createActivityGraph } from '../../shared/activity-graph/activity-graph-reducer'
import { projectActivityGraphState } from '../../shared/project-state/project-state'
import {
  ACTIVITY_TTL_MS,
  HANDOFF_TTL_MS,
  SHARE_DURATION_MS,
  type LanCollaboration
} from '../../shared/lan-collaboration'
import { createCollaboration } from './collaboration'
import { visibleCollaboration } from './projection'

function setup() {
  const teamId = randomUUID()
  const host = 'a'.repeat(24),
    peer = 'b'.repeat(24)
  const snapshot = projectActivityGraphState(createActivityGraph(), 'project')
  snapshot.tasks.push({
    projectId: 'project',
    taskId: 'queue',
    taskNodeId: 'one',
    lifecycle: 'started',
    runs: [],
    changedFiles: [],
    testResults: { passed: 0, failed: 0, skipped: 0 },
    reviews: { requested: 0, completed: 0 },
    observedSignals: { failedTest: false, failedRun: false, reviewRequested: false },
    evidenceRefs: Array.from({ length: 6 }, () => randomUUID()),
    lastObservedAt: ''
  })
  const life = new AbortController()
  onTestFinished(() => life.abort())
  let clock = 1
  const board = createCollaboration(
    teamId,
    host,
    life.signal,
    () => true,
    () => snapshot,
    () => clock
  )
  const send = vi.fn<(value: unknown) => void>()
  const channel = new AbortController()
  board.attach(
    peer,
    'member',
    { signal: channel.signal, send, close: () => channel.abort(), receive: async () => undefined },
    () => !channel.signal.aborted
  )
  const view = () => (send.mock.calls.at(-1)![0] as { view: LanCollaboration }).view
  const scope = { teamId, sessionId: board.state()!.sessionId }
  const share = {
    ...scope,
    type: 'share',
    taskId: 'queue',
    agent: 'codex',
    phase: 'running',
    shareId: randomUUID(),
    paths: ['src/queue.ts']
  } as const
  const apply = board.apply
  return {
    board,
    host,
    peer,
    send,
    view,
    scope,
    snapshot,
    advance: (n: number) => {
      clock += n
    },
    channel,
    start: () => apply(host, { ...share, paths: [...share.paths] }),
    renew: () => apply(host, { ...share, paths: [...share.paths], type: 'sync' }),
    transfer: () =>
      apply(host, {
        ...scope,
        type: 'handoff',
        taskId: 'queue',
        recipientId: peer,
        intent: 'test',
        targetAgent: 'claude'
      })
  }
}

it('expires silent shares, and does not rebroadcast unchanged activity on each renewal', async () => {
  const f = setup()
  expect(f.start()).toBe('ok')
  await Promise.resolve()
  expect(f.view().activity).toHaveLength(1)
  const prior = f.send.mock.calls.length
  f.advance(15000)
  expect(f.renew()).toBe('ok')
  await Promise.resolve()
  expect(f.send).toHaveBeenCalledTimes(prior)
  f.advance(ACTIVITY_TTL_MS - 1)
  expect(f.board.state()?.activity).toHaveLength(1)
  f.advance(1)
  expect(f.renew()).toBe('denied')
  await Promise.resolve()
  expect(f.view().activity).toEqual([])
})

it('never extends an approval beyond 30 minutes by heartbeating', () => {
  const f = setup()
  expect(f.start()).toBe('ok')
  for (let ms = 15000; ms < SHARE_DURATION_MS; ms += 15000) {
    f.advance(15000)
    expect(f.renew()).toBe('ok')
  }
  f.advance(15000)
  expect(f.renew()).toBe('denied')
  expect(f.board.state()?.activity).toEqual([])
})

it('bounds inboxes, validates task evidence and expires handoffs', async () => {
  const f = setup()
  for (let i = 0; i < 8; i++) {
    expect(f.transfer()).toBe('ok')
  }
  expect(f.transfer()).toBe('conflict')
  await Promise.resolve()
  const view = f.view()
  expect(view.inbox[0].refs).toHaveLength(4)
  expect(visibleCollaboration(view, f.snapshot).inbox).toHaveLength(8)
  expect(visibleCollaboration(view, undefined).inbox).toEqual([])
  f.snapshot.tasks[0].evidenceRefs = [randomUUID()]
  expect(visibleCollaboration(view, f.snapshot).inbox).toEqual([])
  f.advance(HANDOFF_TTL_MS)
  f.board.state()
  await Promise.resolve()
  expect(f.view().inbox).toEqual([])
  f.channel.abort()
  expect(f.transfer()).toBe('denied')
})

it('withholds the entire dependency snapshot until both ends have replayed', () => {
  const f = setup()
  const dependencies = { revision: 1, links: [{ taskId: 'queue', dependsOn: 'new' }] }
  const live = { ...f.board.state()!, dependencies }
  expect(visibleCollaboration(live, f.snapshot).dependencies).toBeUndefined()
  f.snapshot.tasks.push({ ...f.snapshot.tasks[0], taskId: 'new' })
  expect(visibleCollaboration(live, f.snapshot).dependencies).toEqual(dependencies)
})
