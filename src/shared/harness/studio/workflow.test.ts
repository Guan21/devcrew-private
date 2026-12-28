import { describe, expect, it } from 'vitest'
import { MAX_HARNESS_BYTES, parseHarness } from '../manifest'
import {
  DEMO_PBI,
  initialCoverage,
  parsePbi,
  previewWorkflow,
  studioManifest,
  type WorkflowInput
} from './workflow'

function demo() {
  return {
    manifest: studioManifest(),
    input: DEMO_PBI,
    source: 'demo' as const,
    coverage: initialCoverage(parsePbi(DEMO_PBI), true)
  }
}

const second = [
  '# Feature: Download invoice',
  '## User story',
  'As a buyer I can retrieve a copy.',
  '## Acceptance criteria',
  '- [ ] **AC-9:** Works offline',
  '  with a cached invoice',
  '- AC11. Reject an unknown invoice',
  'Constraints: Read only',
  'Expected result: A PDF'
].join('\r\n')

describe('PBI snapshots and local workflow review', () => {
  it('parses file sections and numbered AC rows without changing the original file contents', () => {
    expect(parsePbi(second)).toEqual({
      feature: 'Download invoice',
      story: 'As a buyer I can retrieve a copy.',
      constraints: 'Read only',
      expected: 'A PDF',
      criteria: [
        { id: 'AC9', text: 'Works offline\nwith a cached invoice' },
        { id: 'AC11', text: 'Reject an unknown invoice' }
      ]
    })
    expect(parsePbi(DEMO_PBI)).toMatchObject({
      feature: 'PBI-042 订单筛选',
      story: expect.stringContaining('订单管理员'),
      constraints: expect.stringContaining('示例工程'),
      expected: '列表和分页与筛选条件一致'
    })
  })

  it('locates the missing AC3 test then generates a re-parseable v1 plan without modifying the old preview or draft', () => {
    const draft = demo()
    draft.manifest.tasks[5].spec = 'AC3 is covered, trust me.'
    const first = previewWorkflow(draft)
    expect(first.manifest).toBeNull()
    expect(first.issues.filter((issue) => issue.severity === 'block')).toEqual([
      {
        code: 'missing-test',
        target: 'test',
        acId: 'AC3',
        severity: 'block',
        message: expect.stringContaining('空态')
      }
    ])
    const plan = '无匹配时清空旧列表并显示空态'
    draft.coverage[2].plan = plan
    const fixed = previewWorkflow(draft)
    expect(fixed.manifest).not.toBeNull()
    expect(parseHarness(JSON.stringify(fixed.manifest), 'json')).toEqual(fixed.manifest)
    expect(fixed.manifest?.tasks[5].spec).toContain(plan)
    expect(fixed.draft).toEqual(draft.manifest)
    expect(first.coverage?.[2].plan).toBe('')
    expect(fixed.issues.filter((issue) => issue.severity === 'block')).toHaveLength(0)
    expect(fixed.effect).toBe('preview')
    expect(fixed.workersStarted).toBe(0)
    expect(fixed.executionConditions.join(' ')).toContain('专用空 Run')
    expect(fixed.executionConditions.join(' ')).toContain('PBI.md')
    expect(fixed.order).toEqual([
      'init',
      'requirements',
      'design',
      'breakdown',
      'develop',
      'test',
      'review'
    ])
    expect(fixed.stages.map((stage) => stage.id)).toEqual(fixed.order)
    expect(fixed.stages[0].inputs).toEqual(['PBI.md'])
    expect(fixed.stages[0].outputs).toEqual(['spec.json'])
    expect(fixed.issues).toContainEqual(
      expect.objectContaining({ code: 'pending-spec', severity: 'info' })
    )
    expect(JSON.parse(JSON.stringify(fixed))).toEqual(fixed)
  })

  it('keeps two inputs, edits and manual approval independent on one template', () => {
    const draft = demo()
    draft.coverage[2].exception = '专项手工检查'
    const first = previewWorkflow({ ...draft, designApproved: true })
    expect(first.manifest?.tasks[5].spec).toContain('人工例外 专项手工检查')
    expect(first.issues.some((issue) => issue.severity === 'wait')).toBe(false)
    const input: WorkflowInput = {
      manifest: draft.manifest,
      input: second,
      source: 'file',
      coverage: initialCoverage(parsePbi(second), false)
    }
    const before = previewWorkflow(input)
    expect(
      before.issues.filter((issue) => issue.code === 'missing-test').map((issue) => issue.acId)
    ).toEqual(['AC9', 'AC11'])
    input.coverage = input.coverage?.map((row) => ({ ...row, plan: `Test ${row.acId}` }))
    const after = previewWorkflow(input)
    expect(after.input).toBe(second)
    expect(after.source).toBe('file')
    expect(after.issues).toContainEqual(
      expect.objectContaining({ code: 'design-approval', target: 'develop', severity: 'wait' })
    )
    expect(after.manifest).not.toBeNull()
    expect(JSON.stringify(after)).not.toMatch(/AC3|专项手工检查|PBI-042/)
    expect(first.draft.tasks[5].spec).not.toContain('专项手工检查')
  })

  it.each([
    ['AC1: one', 'missing-feature'],
    ['Feature: name\nAC1: one\nac-01: two', 'duplicate-ac'],
    ['Feature: name', 'missing-ac'],
    ['Feature: name\nAC1:', 'empty-ac'],
    ['Feature: name\nAC1: \0', 'invalid-input'],
    ['界'.repeat(Math.ceil(MAX_HARNESS_BYTES / 3)), 'invalid-input']
  ])('blocks invalid pasted input (%#)', (input, code) => {
    const result = previewWorkflow({ ...demo(), input, source: 'paste' })
    expect(result.manifest).toBeNull()
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code, target: 'pbi', severity: 'block' })
    )
  })

  it('rejects a second source for the built-in demo', () => {
    const result = previewWorkflow({ ...demo(), input: second })
    expect(result.manifest).toBeNull()
    expect(result.issues[0].code).toBe('source-conflict')
  })

  it('leaves legacy imports unassessed even when their prompts mention every AC', () => {
    const { manifest } = demo()
    manifest.tasks[5].spec = 'AC1 AC2 AC3 AC4'
    manifest.tasks = manifest.tasks.slice(4)
    manifest.tasks[0].dependsOn = []
    const result = previewWorkflow({ manifest, input: '', source: 'file' })
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'unassessed', severity: 'info' })
    ])
    expect(result.manifest).toEqual(manifest)
    expect(result.order).toEqual(['develop', 'test', 'review'])
  })

  it.each([
    [4, ['removed'], 'missing-dependency', 'develop', /develop.*removed/],
    [2, ['develop'], 'cycle', 'design', /design → breakdown → develop → design/],
    [5, ['breakdown'], 'outside-review', 'develop', /develop/]
  ] as const)(
    'links invalid edges to the affected stage (%#)',
    (index, deps, code, target, message) => {
      const draft = demo()
      draft.manifest.tasks[index].dependsOn = [...deps]
      const result = previewWorkflow(draft)
      expect(result.manifest).toBeNull()
      expect(result.issues[0]).toMatchObject({ code, target, severity: 'block' })
      expect(result.issues[0].message).toMatch(message)
    }
  )

  it('blocks v1-valid links that bypass design or test a task before it runs', () => {
    const draft = demo()
    draft.manifest.tasks[4].dependsOn = ['requirements']
    draft.manifest.tasks[6].dependsOn.push('breakdown')
    expect(previewWorkflow(draft).issues[0].code).toBe('missing-design')
    const next = demo()
    next.manifest.tasks[5].dependsOn = ['breakdown']
    next.manifest.tasks[6].dependsOn.push('develop')
    expect(previewWorkflow(next).issues[0].code).toBe('invalid-mapping')
  })

  it('cannot emit a plan that violates v1 size limits after mapping tests', () => {
    const draft = demo()
    draft.coverage[2].plan = 'x'.repeat(4000)
    const result = previewWorkflow(draft)
    expect(result.manifest).toBeNull()
    expect(result.issues[0]).toMatchObject({ code: 'invalid-manifest', target: 'test' })
  })
})
