import { reviewDraft } from '../../shared/harness/studio/rehearsal'
import {
  DEMO_PBI,
  initialCoverage,
  parsePbi,
  studioManifest
} from '../../shared/harness/studio/workflow'
import type { HarnessPulse } from '../../shared/harness/control'
import { expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, cli, root, target } from './supervise.test-support'

async function studioFixture(onPulse?: (p: HarnessPulse) => void) {
  const stages: string[] = []
  const f = fixture((p) => {
    onPulse?.(p)
    if (p.studioNext) {
      stages.push(p.studioNext)
    }
    return p.phase === 'ready' ? 'start' : p.phase === 'resumable' ? 'resume' : 'wait'
  })
  f.opts.studio = true
  const coverage = initialCoverage(parsePbi(DEMO_PBI), true)
  coverage[2].plan = 'Verify empty list'
  const review = reviewDraft({
    source: 'demo',
    input: DEMO_PBI,
    coverage,
    layoutKey: 'demo',
    manifest: studioManifest()
  })
  const studio = join(root, 'review.json')
  const manifest = join(root, 'studio.json')
  const pbi = join(root, 'PBI.md')
  writeFileSync(studio, JSON.stringify(review))
  writeFileSync(manifest, JSON.stringify(review.manifest))
  writeFileSync(pbi, DEMO_PBI)
  const model = { 'codex-model': 'approved' }
  const preflight = await cli('preflight', { ...target, file: studio, ...model }, f)
  const base = {
    ...target,
    file: manifest,
    checkpoint: join(mkdtempSync(join(root, 'case-')), 'journal')
  }
  const bound = { ...base, studio, ...model, 'expected-digest': preflight.bindingDigest }
  const connect = { ...bound, digest: preflight.manifestDigest }
  return { f, bound, base, connect, pbi, stages, review }
}

it('checks every Studio node, dispatch and Codex turn on native resume and live report', async () => {
  const { f, bound, base, connect, stages, review } = await studioFixture()
  const result = await cli('connect', connect, f)
  expect(result.status).toBe('workers_succeeded')
  expect(stages).toEqual(review.order)
  expect(f.launches).toHaveLength(7)
  for (const [method, args] of f.call.mock.calls) {
    if (method === 'orchestration.workerStart') {
      expect(args).toMatchObject({ model: 'approved', requireModelEvidence: true })
    }
  }
  const report = await cli('report', bound, f)
  expect(report.modelEvidence).toHaveLength(7)
  expect(report.modelEvidence[0]).toMatchObject({ dispatchId: 'ctx_task_0', outputTokens: 7 })
  expect(JSON.stringify(report)).not.toContain('private-turn')
  await expect(cli('status', base, f)).rejects.toMatchObject({
    data: { reason: 'checkpoint_changed' }
  })
  f.opts.wrongModel = true
  await expect(cli('status', bound, f)).rejects.toMatchObject({
    data: { reason: 'model_evidence_changed' }
  })
  expect(f.launches).toHaveLength(7)
})

it.each(['ready', 'running', 'resumable'])(
  'withdraws a changed Studio PBI during %s',
  async (phase) => {
    const { f, connect } = await studioFixture((p) => {
      if (p.phase === phase) {
        writeFileSync(join(root, 'PBI.md'), 'changed')
      }
    })
    await expect(cli('connect', connect, f)).rejects.toThrow(/pbi_mismatch/)
    expect(f.launches).toHaveLength(phase === 'resumable' ? 1 : 0)
  }
)
it('requires host support before staging and actual matching evidence before continuing', async () => {
  const { f, connect } = await studioFixture()
  f.opts.oldHost = true
  await expect(cli('connect', connect, f)).rejects.toMatchObject({
    code: 'harness_control_unavailable'
  })
  expect(f.rows).toHaveLength(0)
  f.opts.oldHost = false
  f.opts.wrongModel = true
  await expect(cli('connect', connect, f)).rejects.toMatchObject({
    data: { reason: 'model_evidence_changed' }
  })
  expect(f.launches).toEqual(['task_0'])
})
