import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HarnessPulse } from '../../shared/harness/control'
import { cli, fixture, root, target } from './supervise.test-support'

it('publishes an inspection-only attention update on a worker input request', async () => {
  const pulses: HarnessPulse[] = []
  const f = fixture((p) => {
    pulses.push(structuredClone(p))
    return p.phase === 'ready' ? 'start' : 'wait'
  })
  f.opts.settle = false
  f.opts.human = true
  const flags = { ...target, checkpoint: join(mkdtempSync(join(root, 'attention-')), 'checkpoint') }
  const { digest } = await cli('plan', flags, f)
  await expect(cli('connect', { ...flags, digest }, f)).rejects.toMatchObject({
    code: 'harness_supervision_paused',
    data: { reason: 'human_input', gap: 'attention' }
  })
  expect(pulses.at(-1)).toMatchObject({ phase: 'unverifiable', gap: 'attention' })
  expect(pulses.at(-1)?.tasks[0]).toMatchObject({ state: 'unverifiable', dispatchId: 'ctx_task_0' })
  expect(f.launches).toEqual(['task_0'])
})
