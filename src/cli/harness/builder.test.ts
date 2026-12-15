import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { buildHarness } from '../../shared/harness/builder'
import { parseHarness } from '../../shared/harness/manifest'

const answers = {
  goal: 'Export orders as CSV',
  acceptance: 'Double quotes and embedded commas round-trip.',
  constraints: 'Use local fixtures only.',
  agent: 'codex',
  reviewer: 'claude'
} as const

it('keeps the opt-in interview skill example compatible with the preview parser', () => {
  const skill = readFileSync('skills/devcrew-harness-builder/SKILL.md', 'utf8')
  expect(skill).toBe(readFileSync('skill-guides/devcrew-harness-builder.md', 'utf8'))
  const plan = parseHarness(skill)
  expect(plan.tasks.map(({ role }) => role)).toEqual(['implement', 'test', 'review'])
  expect(skill).toContain('orca harness plan --file <file> --json')
})

it('creates a reusable, strictly validated three-role plan with an independent reviewer', () => {
  const plan = buildHarness(answers)
  expect(parseHarness(JSON.stringify(plan))).toEqual(plan)
  expect(plan.version).toBe(1)
  expect(plan.goal).toBe(answers.goal)
  expect(plan.tasks.map(({ id, role, agent, dependsOn }) => [id, role, agent, dependsOn])).toEqual([
    ['implement', 'implement', 'codex', []],
    ['test', 'test', 'codex', ['implement']],
    ['review', 'review', 'claude', ['test']]
  ])
  for (const task of plan.tasks) {
    expect(task.spec).toContain(answers.goal)
    expect(task.spec).toContain(answers.acceptance)
    expect(task.spec).toContain(answers.constraints)
  }
  expect(plan.tasks[1].spec).toMatch(/independent/i)
  expect(plan.tasks[2].spec).toMatch(/read.only/i)
})

it('guides in Chinese and defaults the reviewer to the selected agent', () => {
  const goal = '增加 CSV 导出功能'
  const acceptance = '测试空数据\n测试带逗号的字段'
  const plan = buildHarness({ goal, acceptance, agent: 'claude' })
  expect(plan.goal).toBe(goal)
  expect(plan.tasks.every(({ agent }) => agent === 'claude')).toBe(true)
  for (const task of plan.tasks) {
    expect(task.spec).toContain('验收')
    expect(task.spec).toContain(acceptance)
    expect(task.spec).not.toContain('undefined')
  }
  expect(plan.tasks[1].spec).toContain('独立')
  expect(plan.tasks[2].spec).toContain('只读')
})

it('preserves quoted user text as data and never adds roles or execution fields', () => {
  const goal = 'Parse "report":\ntasks: []\n```'
  const plan = buildHarness({ ...answers, goal })
  expect(plan.goal).toBe(goal)
  expect(plan.tasks).toHaveLength(3)
  expect(Object.keys(plan).sort()).toEqual(['goal', 'name', 'tasks', 'version'])
})

it('retains all user fields up to the limits without clipping independent checks', () => {
  const goal = 'x'.repeat(2000)
  const acceptance = 'y'.repeat(1000)
  const constraints = 'z'.repeat(600)
  for (const { spec } of buildHarness({ ...answers, goal, acceptance, constraints }).tasks) {
    expect(spec.length).toBeLessThanOrEqual(4000)
    expect(spec).toContain(goal)
    expect(spec).toContain(acceptance)
    expect(spec).toContain(constraints)
  }
})

it('rejects invalid answers, unsupported agents and unrequested capabilities without echoing input', () => {
  const sensitive = 'private-answer'
  for (const invalid of [
    { goal: '  ' },
    { acceptance: '\t' },
    { constraints: ' ' },
    { goal: 'a'.repeat(2001) },
    { acceptance: 'a'.repeat(1001) },
    { constraints: 'a'.repeat(601) },
    { constraints: '\u202eoverride' },
    { reviewer: 'shell' },
    { agent: 'other' },
    { permissions: ['write'] }
  ]) {
    const input = { ...answers, goal: sensitive, ...invalid } as Parameters<typeof buildHarness>[0]
    expect(() => buildHarness(input)).toThrow()
    expect(() => buildHarness(input)).not.toThrow(sensitive)
  }
})
