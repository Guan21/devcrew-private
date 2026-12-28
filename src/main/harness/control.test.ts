import { randomUUID, createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  harnessPulseSchema,
  harnessRequestSchema,
  type HarnessPulse
} from '../../shared/harness/control'
import { HarnessControl } from './control'

function setup() {
  let time = 0
  const hub = new HarnessControl(() => time)
  const target = {
    run: 'run_example',
    worktree: 'identity:wt2:local:tree',
    digest: 'a'.repeat(64),
    maxParallel: 1
  }
  const input: HarnessPulse = {
    protocol: 1,
    from: 'term_example',
    generation: 1,
    seq: 1,
    sessionId: randomUUID(),
    target,
    phase: 'ready',
    executionDigest: 'b'.repeat(64),
    maxStarts: 2,
    maxMinutes: 15,
    tasks: []
  }
  const pulse = (extra: Partial<HarnessPulse> = {}, owner = 'owner') =>
    hub.pulse({ ...input, ...extra }, owner)
  pulse()
  const { sessionId, revision } = hub.snapshot(target)!
  const approve = { type: 'start' as const, target, sessionId, revision }
  return {
    hub,
    target,
    input,
    pulse,
    approve,
    advance: () => {
      time += 20000
    }
  }
}
it.each(['once', 'pbi', 'stale', 'pause', 'revoke', 'path'])(
  'binds a Studio start to the approved local task and input: %s',
  (fault) => {
    const { input } = setup()
    let now = 1
    const hub = new HarnessControl(() => now)
    const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-lease-')))
    const pbi = join(path, 'PBI.md')
    writeFileSync(pbi, 'approved')
    const target = {
      ...input.target,
      studioDigest: '2'.repeat(64),
      studioModel: 'allowed',
      studioPbiDigest: createHash('sha256').update('approved').digest('hex'),
      studioReviewDigest: '3'.repeat(64)
    }
    const ready = { ...input, target, maxStarts: 1, studioNext: 'init' }
    const args = {
      path,
      authority: 'owner',
      taskId: 'task_0',
      generation: 1,
      from: input.from,
      worktree: target.worktree,
      run: target.run,
      model: 'allowed'
    }
    try {
      expect(harnessPulseSchema.safeParse(ready).success).toBe(true)
      expect(harnessPulseSchema.safeParse({ ...ready, maxStarts: 2 }).success).toBe(false)
      expect(
        harnessPulseSchema.safeParse({
          ...ready,
          target: { ...target, studioPbiDigest: undefined }
        }).success
      ).toBe(false)
      expect(() => hub.pulse(ready, 'owner')).toThrow()
      hub.pulse(ready, 'owner', path)
      expect(hub.hasStudioSession(target.run)).toBe(true)
      expect(hub.snapshot(input.target)).toBeNull()
      const approve = {
        type: 'start' as const,
        target,
        sessionId: ready.sessionId,
        revision: hub.snapshot(target)!.revision
      }
      expect(hub.queue(approve, () => true)?.queued).toBe('start')
      expect(hub.pulse({ ...ready, seq: 2 }, 'owner', path).command).toBe('start')
      expect(hub.consumeStudioStart(args)).toBe(false)
      hub.pulse(
        {
          ...ready,
          seq: 3,
          phase: 'running',
          studioNext: undefined,
          tasks: [{ id: 'init', taskId: 'task_0', state: 'queued' }]
        },
        'owner',
        path
      )
      if (fault === 'pause') {
        hub.queue(
          { ...approve, type: 'pause', revision: hub.snapshot(target)!.revision },
          () => true
        )
      }
      if (fault === 'pbi') {
        writeFileSync(pbi, 'other')
      }
      if (fault === 'stale') {
        now += 13000
      }
      if (fault === 'revoke') {
        hub.revoke()
      }
      if (fault === 'path') {
        args.path = join(path, 'missing')
      }
      for (const patch of [
        { taskId: 'task_1' },
        { authority: 'other' },
        { model: 'other' },
        { generation: 2 },
        { worktree: 'other' }
      ]) {
        expect(hub.consumeStudioStart({ ...args, ...patch })).toBe(false)
      }
      expect(hub.consumeStudioStart(args)).toBe(fault === 'once')
      expect(hub.consumeStudioStart(args)).toBe(false)
      now += 13000
      expect(() => hub.pulse({ ...input, sessionId: randomUUID() }, 'owner')).toThrow()
    } finally {
      rmSync(path, { recursive: true, force: true })
    }
  }
)
it('matches the entire proposal and delivers each click once', () => {
  const { hub, target, pulse, approve } = setup()
  expect(hub.snapshot({ ...target, maxParallel: 2 })).toBeNull()
  expect(hub.queue({ ...approve, type: 'resume' }, () => true)).toBeNull()
  expect(hub.queue({ ...approve, target: { ...target, run: 'run_other' } }, () => true)).toBeNull()
  expect(hub.queue(approve, () => true)?.queued).toBe('start')
  expect(hub.queue(approve, () => true)).toBeNull()
  expect(pulse({ seq: 2 }).command).toBe('start')
  expect(pulse({ seq: 3 }).command).toBe('wait')
  expect(hub.queue(approve, () => true)).toBeNull()
})
it('refuses stale ownership, replay, another process and changed targets', () => {
  const { pulse, hub, target, approve } = setup()
  expect(() => pulse({ seq: 2 }, 'other')).toThrow()
  expect(() => pulse()).toThrow()
  expect(() => pulse({ seq: 2, generation: 2 })).toThrow()
  expect(() => pulse({ seq: 2, executionDigest: 'f'.repeat(64) })).toThrow()
  expect(() => pulse({ sessionId: randomUUID() })).toThrow()
  expect(hub.snapshot(target)?.revision).toBe(approve.revision)
})
it('expires approvals, drops revoked windows and fences replaced proposals', () => {
  for (const cause of ['expired', 'window', 'revoked', 'changed']) {
    const { hub, pulse, approve, advance, target } = setup()
    let valid = true
    hub.queue(approve, () => valid)
    if (cause === 'expired') {
      advance()
      expect(hub.snapshot(target)).toBeNull()
    }
    if (cause === 'window') {
      valid = false
    }
    if (cause === 'revoked') {
      hub.revoke()
    }
    expect(
      pulse({ seq: 2, ...(cause === 'changed' ? { phase: 'running' as const } : {}) }).command
    ).toBe(cause === 'changed' ? 'pause' : 'wait')
    expect(hub.queue(approve, () => true)).toBeNull()
  }
})
it('preserves a pause across running updates and requires a fresh resume decision', () => {
  const { hub, pulse, approve, target } = setup()
  hub.queue(approve, () => true)
  pulse({ seq: 2 })
  pulse({ seq: 3, phase: 'running' })
  const prior = hub.snapshot(target)!
  expect(
    hub.queue({ ...approve, type: 'pause', revision: prior.revision }, () => true)?.queued
  ).toBe('pause')
  expect(
    pulse({
      seq: 4,
      phase: 'running',
      tasks: [{ id: 'build', taskId: 'task_1', state: 'running', dispatchId: 'ctx_1' }]
    }).command
  ).toBe('pause')
  const resume = { phase: 'resumable' as const, resumeDigest: 'f'.repeat(64) }
  pulse({ seq: 5, ...resume })
  const state = hub.snapshot(target)!
  expect(JSON.stringify(state)).not.toContain(resume.resumeDigest)
  expect(
    hub.queue({ ...approve, type: 'resume', revision: state.revision }, () => true)?.queued
  ).toBe('resume')
  expect(pulse({ seq: 6, ...resume, resumeDigest: 'd'.repeat(64) }).command).toBe('wait')
  expect(hub.snapshot(target)?.history.length).toBeGreaterThan(1)
})
it('rejects extra fields, nonlocal placement, forged methods and incomplete approvals', () => {
  const { input, target, approve } = setup()
  expect(harnessPulseSchema.safeParse(input).success).toBe(true)
  for (const patch of [
    { protocol: 2 },
    { from: '' },
    { target: { ...target, worktree: 'current' } },
    { phase: 'resumable' },
    { tasks: [{ id: 'cmd' }] },
    { argv: [] }
  ]) {
    expect(harnessPulseSchema.safeParse({ ...input, ...patch }).success).toBe(false)
  }
  expect(harnessRequestSchema.safeParse(approve).success).toBe(true)
  for (const patch of [
    { revision: undefined },
    { type: 'workerStart' },
    { target: { ...target, maxParallel: 99 } },
    { command: 'launch' }
  ]) {
    expect(harnessRequestSchema.safeParse({ ...approve, ...patch }).success).toBe(false)
  }
})
it('prevents a new launch if the granting window is revoked after approval', () => {
  const { hub, pulse, approve } = setup()
  hub.queue(approve, () => true)
  expect(pulse({ seq: 2 }).command).toBe('start')
  hub.revoke()
  expect(pulse({ seq: 3, phase: 'running' }).command).toBe('pause')
})
it('keeps a requested pause when a worker launch takes longer than the live window', () => {
  const { hub, pulse, approve, target, advance } = setup()
  hub.queue(approve, () => true)
  expect(pulse({ seq: 2 }).command).toBe('start')
  expect(pulse({ seq: 3, phase: 'running' }).command).toBe('wait')
  const view = hub.snapshot(target)!
  expect(
    hub.queue({ ...approve, revision: view.revision, type: 'pause' }, () => true)?.queued
  ).toBe('pause')
  advance()
  expect(hub.snapshot(target)).toBeNull()
  expect(pulse({ seq: 4, phase: 'running' }).command).toBe('pause')
})
it('cannot start a new approval while a previously approved start is being consumed', () => {
  const { hub, pulse, approve, target } = setup()
  hub.queue(approve, () => true)
  expect(pulse({ seq: 2 }).command).toBe('start')
  const view = hub.snapshot(target)!
  expect(hub.queue({ ...approve, revision: view.revision }, () => true)).toBeNull()
})
it('retains a completed snapshot for evidence without granting control', () => {
  const { hub, pulse, approve, target, advance } = setup()
  pulse({
    seq: 2,
    phase: 'completed',
    tasks: [{ taskId: 'task_1', id: 'build', dispatchId: 'ctx_1', state: 'succeeded' }]
  })
  advance()
  expect(hub.snapshot(target)?.phase).toBe('completed')
  expect(hub.queue(approve, () => true)).toBeNull()
})
it('retains an unverifiable report without allowing start, resume or pause', () => {
  const { hub, pulse, target, approve, advance } = setup()
  pulse({ seq: 2, phase: 'unverifiable', gap: 'missing_status' })
  const view = hub.snapshot(target)!
  expect(view.gap).toBe('missing_status')
  for (const type of ['start', 'resume', 'pause'] as const) {
    expect(hub.queue({ ...approve, revision: view.revision, type }, () => true)).toBeNull()
  }
  advance()
  expect(hub.snapshot(target)?.phase).toBe('unverifiable')
})

it('expires the native approval deadline even if the latest heartbeat is fresh', () => {
  const { hub, pulse, approve, target } = setup()
  const waitUntil = Date.now() + 2000
  pulse({ seq: 2, waitUntil })
  const view = hub.snapshot(target)!
  expect(view.waitUntil).toBe(waitUntil)
  expect(hub.queue({ ...approve, revision: view.revision }, () => true)?.queued).toBe('start')
  expect(pulse({ seq: 3, waitUntil: Date.now() - 1 }).command).toBe('wait')
  expect(hub.snapshot(target)).toBeNull()
})
it('invalidates a next-stage approval if the reviewed node changes', () => {
  const { hub, pulse, approve, target } = setup()
  const resume = { phase: 'resumable' as const, resumeDigest: 'a'.repeat(64), next: 'test' }
  pulse({ seq: 2, ...resume })
  const view = hub.snapshot(target)!
  expect(
    hub.queue({ ...approve, revision: view.revision, type: 'resume' }, () => true)?.queued
  ).toBe('resume')
  expect(pulse({ seq: 3, ...resume, next: 'review' }).command).toBe('wait')
})
it('does not silently grant a different coordinator the disconnected Run', () => {
  const { pulse, advance } = setup()
  advance()
  expect(() => pulse({ sessionId: randomUUID() }, 'stranger')).toThrow()
})
it('requires a new decision after a gap in a running legacy connection', () => {
  const { hub, pulse, approve, advance } = setup()
  hub.queue(approve, () => true)
  expect(pulse({ seq: 2 }).command).toBe('start')
  expect(pulse({ seq: 3, phase: 'running' }).command).toBe('wait')
  advance()
  expect(pulse({ seq: 4, phase: 'running' }).command).toBe('pause')
})

it('only accepts attention and test results for the displayed dispatch, without granting control', () => {
  const { input, hub, target, approve, pulse } = setup()
  const blocked = {
    phase: 'blocked' as const,
    seq: 2,
    tasks: [{ id: 'build', state: 'running' as const, taskId: 'task_1', dispatchId: 'ctx_1' }],
    attention: 'approval' as const,
    attentionTaskId: 'task_1',
    modifiedFiles: ['src/orders.mjs']
  }
  const value = { ...input, ...blocked }
  expect(harnessPulseSchema.safeParse(value).success).toBe(true)
  for (const patch of [
    { attentionTaskId: 'task_2' },
    { attentionSessionId: 'other' },
    { phase: 'ready' },
    { modifiedFiles: ['../orders.mjs'] },
    { testResult: { dispatchId: 'ctx_2', passed: 4, failed: 0, exitCode: 0 } }
  ]) {
    expect(harnessPulseSchema.safeParse({ ...value, ...patch }).success).toBe(false)
  }
  expect(pulse(blocked).command).toBe('wait')
  const view = hub.snapshot(target)!
  expect(view).toMatchObject({
    attention: 'approval',
    attentionTaskId: 'task_1',
    modifiedFiles: ['src/orders.mjs']
  })
  for (const type of ['pause', 'start', 'resume'] as const) {
    expect(hub.queue({ ...approve, revision: view.revision, type }, () => true)).toBeNull()
  }
})
