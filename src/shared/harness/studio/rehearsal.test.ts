import { describe, expect, it } from 'vitest'
import {
  MAX_STUDIO_BYTES,
  readReviewedRehearsal,
  restoreRehearsal,
  reviewDraft,
  type Rehearsal
} from './rehearsal'
import { DEMO_PBI, initialCoverage, parsePbi, studioManifest } from './workflow'

function rehearsal(input = 'Feature: Filters\nAC1: Clear stale results') {
  const coverage = initialCoverage(parsePbi(input), false)
  coverage[0].plan = 'Expect "0 results" and no stale rows'
  return {
    manifest: studioManifest(),
    source: 'file' as const,
    input,
    coverage,
    layoutKey: 'generic'
  }
}

function exported(draft: Rehearsal = rehearsal()) {
  return JSON.stringify(
    { ...reviewDraft(draft), changes: [{ label: 'AC1', before: '', after: 'Check' }] },
    null,
    2
  )
}

describe('Studio rehearsal integrity', () => {
  it('rebuilds the current preview with v1 fields and no inherited authority', () => {
    const draft = rehearsal()
    const content = exported(draft).replaceAll('\n', '\r\n')
    const review = readReviewedRehearsal(content)
    expect(review).toEqual(reviewDraft(draft))
    expect(review.issues).toContainEqual(
      expect.objectContaining({ code: 'design-approval', severity: 'wait' })
    )
    expect(review.manifest.tasks[5].spec).toContain(draft.coverage[0].plan)
    expect(review).not.toHaveProperty('changes')
  })

  it('never trusts forged plans, hidden approvals, stale findings or model details', () => {
    const review = reviewDraft(rehearsal())
    const plan = structuredClone(review.manifest!)
    plan.tasks[5].spec = 'Unreviewed test'
    const row = review.coverage![0]
    for (const patch of [
      { manifest: plan },
      { issues: [] },
      { designApproved: true },
      { order: [] },
      { workersStarted: 1 },
      { model: 'auto' },
      { execution: {} },
      { executionConditions: [] },
      { draft: plan },
      { changes: [{ label: 'x', before: '', after: '', authority: true }] },
      { coverage: [{ ...row, plan: 'New test' }] },
      { coverage: [{ ...row, exception: 'Ignore' }] },
      { coverage: [row, row] },
      { coverage: undefined },
      { coverage: [{ ...row, taskId: 'init' }] },
      { coverage: [{ ...row, testId: 'review' }] },
      { layoutKey: 'other' },
      { ruleVersion: 2 },
      { input: 'Feature: Filters\nAC1: Keep the previous rows' },
      { pbi: { ...review.pbi, feature: 'Other' } }
    ]) {
      expect(() => readReviewedRehearsal(JSON.stringify({ ...review, ...patch }))).toThrow()
    }
    const edited = restoreRehearsal(
      JSON.stringify({ ...review, manifest: plan, issues: [], designApproved: true })
    )
    expect(edited).toEqual(rehearsal())
    const stale = { ...edited, designApproved: true }
    expect(reviewDraft(stale)).toEqual(review)
  })

  it('binds manual exceptions to the reviewed test step without turning them into test results', () => {
    const draft = rehearsal()
    draft.coverage[0] = {
      ...draft.coverage[0],
      plan: '',
      exception: 'Manual inspection on the target'
    }
    const review = readReviewedRehearsal(exported(draft))
    expect(review.manifest.tasks[5].spec).toContain('人工例外 Manual inspection')
    expect(review.workersStarted).toBe(0)
    draft.coverage[0].exception = 'Different reason'
    expect(() =>
      readReviewedRehearsal(JSON.stringify({ ...review, coverage: draft.coverage }))
    ).toThrow()
    draft.coverage[0].exception = '  '
    expect(() => readReviewedRehearsal(exported(draft))).toThrow()
  })

  it('reopens incomplete and duplicate AC drafts for editing without admitting them for preflight', () => {
    const missing = { ...rehearsal(DEMO_PBI), source: 'demo' as const, layoutKey: 'demo' }
    const duplicates = rehearsal('Feature: filters\nAC01: test\nAC-1: test')
    const cycle = rehearsal()
    cycle.manifest.tasks[2].dependsOn = ['develop']
    const broken = rehearsal()
    broken.manifest.tasks[2].dependsOn = ['removed']
    const blank = rehearsal()
    blank.manifest.tasks[4].spec = ''
    for (const draft of [missing, duplicates, cycle, broken, blank]) {
      const content = exported(draft)
      const restored = restoreRehearsal(content)
      expect(restored).toEqual(draft)
      expect(reviewDraft(restored).manifest).toBeNull()
      expect(() => readReviewedRehearsal(content)).toThrow()
    }
  })

  it('keeps a legacy workflow editable with explicitly unassessed coverage', () => {
    const content = exported({ ...rehearsal(), source: 'paste', input: '', coverage: undefined })
    const review = reviewDraft(restoreRehearsal(content))
    expect(review.issues.map((i) => i.code)).toEqual(['unassessed'])
    expect(() => readReviewedRehearsal(content)).toThrow()
  })

  it('rejects ambiguous documents and structural edits', () => {
    const text = exported()
    for (const invalid of [
      text.replace('{', '{"input":"hidden",'),
      text.replace('"agent":', '"agent":"claude","agent":'),
      text.replace('"version": 1', '"version": 9'),
      text.replace('Clear stale results', 'Changed input'),
      text.padEnd(MAX_STUDIO_BYTES + 1),
      '{}'
    ]) {
      expect(() => restoreRehearsal(invalid)).toThrow()
    }
    expect(() => readReviewedRehearsal(text.replace('{', '{"__proto__":{},'))).toThrow()
  })
})
