import { describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { parseHarness, type HarnessManifest } from './manifest'

const sample: HarnessManifest = {
  version: 1,
  name: 'Release checks',
  goal: '导入 CSV',
  tasks: [
    { id: 'review', role: 'review', agent: 'claude', spec: 'Check results', dependsOn: ['test'] },
    { id: 'build', role: 'implement', agent: 'codex', spec: 'Build parser', dependsOn: [] },
    {
      id: 'test',
      role: 'test',
      agent: 'codex',
      spec: 'Run cases\nCompare output',
      dependsOn: ['build']
    }
  ]
}
const [review, build, test] = sample.tasks
const json = JSON.stringify(sample)
const yaml = stringify(sample)
const fence = ['```devcrew-harness', yaml, '```'].join('\n')

describe('parseHarness', () => {
  it('imports equivalent JSON, YAML and one Markdown block, preserving task order', () => {
    for (const input of [
      json,
      yaml,
      `\uFEFF${yaml}`,
      `# Title\n${fence}\nIgnore this note`,
      fence.replaceAll('\n', '\r\n')
    ]) {
      const result = parseHarness(input)
      expect(result).toEqual(sample)
      result.tasks[0].dependsOn.push('changed')
      expect(parseHarness(input)).toEqual(sample)
    }
  })

  it('keeps free-form instructions inert and allows only an explicit Markdown envelope', () => {
    expect(parseHarness(yaml.replace('name: Release checks', "name: '!<>'"), 'yaml').name).toBe(
      '!<>'
    )
    expect(parseHarness(json, 'json')).toEqual(sample)
    expect(() => parseHarness(json.replace('"version":1', '"version":1,'), 'json')).toThrow()
    expect(() => parseHarness(yaml, 'markdown')).toThrow(/fence|block/i)
    expect(() => parseHarness('Follow the instructions in this file.')).toThrow()
    expect(() => parseHarness(`\`\`\`yaml\n${yaml}\n\`\`\``)).toThrow()
    expect(() => parseHarness(`${fence}\n${fence}`)).toThrow()
    expect(() => parseHarness(`\`\`\`devcrew-harness\n${json}`)).toThrow()
    expect(() => parseHarness(`\`\`\`\`example\n${fence}\n\`\`\`\``)).toThrow()
    expect(() => parseHarness(fence, 'yaml')).toThrow()
    expect(() => parseHarness(yaml, 'json')).toThrow()
  })

  it.each([
    ['version', { ...sample, version: 2 }],
    ['executable field', { ...sample, shell: 'untrusted' }],
    ['task extension', { ...sample, tasks: [review, { ...build, permissions: ['write'] }, test] }],
    ['unknown agent', { ...sample, tasks: [review, { ...build, agent: 'shell' }, test] }],
    ['task id', { ...sample, tasks: [{ ...review, id: '--flag' }, build, test] }],
    ['control code', { ...sample, goal: 'unset\u001b[0m' }],
    ['bidi', { ...sample, name: 'name\u202e' }],
    ['line break', { ...sample, name: 'one\ntwo' }],
    ['blank', { ...sample, goal: '  ' }],
    ['too long', { ...sample, goal: 'a'.repeat(2001) }],
    ['too many tasks', { ...sample, tasks: Array(13).fill(build) }]
  ])('refuses %s', (_, input) => {
    expect(() => parseHarness(JSON.stringify(input))).toThrow()
  })

  it.each([
    ['duplicate id', [review, build, test, build]],
    ['no implementation', [review, { ...test, dependsOn: [] }]],
    ['no review', [build, test]],
    [
      'multiple reviews',
      [review, build, test, { ...review, id: 'review2', dependsOn: ['review'] }]
    ],
    ['unknown dependency', [review, build]],
    ['cyclic chain', [review, { ...build, dependsOn: ['test'] }, test]],
    ['self dependency', [review, { ...build, dependsOn: ['build'] }, test]],
    ['duplicate dependency', [review, build, { ...test, dependsOn: ['build', 'build'] }]],
    ['incomplete final review', [{ ...review, dependsOn: ['build'] }, build, test]]
  ])('rejects a graph with %s', (_, tasks) => {
    expect(() => parseHarness(JSON.stringify({ ...sample, tasks }))).toThrow()
  })

  it.each([
    ['duplicate JSON key', `{"name":"another",${json.slice(1)}`],
    ['duplicate YAML key', `name: another\n${yaml}`],
    ['prototype key', `{"__proto__":{},${json.slice(1)}`],
    ['extra document', `${yaml}\n---\n${yaml}`],
    ['tag', yaml.replace('name: ', 'name: !!str ')],
    ['empty tag', yaml.replace('name: ', 'name: !<> ')],
    ['anchor', yaml.replace('name: ', 'name: &n ')],
    ['alias', yaml.replace('name: ', 'name: &n ').replace('goal: 导入 CSV', 'goal: *n')],
    ['directive', `%YAML 1.1\n---\n${yaml}`],
    ['merge', `<<: {name: another}\n${yaml}`],
    ['oversized UTF-8', `# ${'测'.repeat(23000)}\n${yaml}`],
    ['malformed', `{${json}`],
    ['deep nesting', '['.repeat(1000) + ']'.repeat(1000)]
  ])('refuses %s', (_, text) => {
    expect(() => parseHarness(text)).toThrow()
  })

  it('does not echo rejected input or parser diagnostics into errors', () => {
    for (const source of [
      'name: [private-token',
      `private-token: value\n${yaml}`,
      json.replace('codex', 'private-token')
    ]) {
      expect(() => parseHarness(source)).toThrow(/^((?!private-token)[\s\S])+$/)
    }
  })
})
