import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { reviewDraft } from '../../shared/harness/studio/rehearsal'
import { initialCoverage, parsePbi, studioManifest } from '../../shared/harness/studio/workflow'
import {
  studioPreflight,
  type StudioPreflightInput,
  StudioPreflightError
} from './studio-preflight'

const input = 'Feature: Private workflow\nAC1: Check private result\n'
function exportDraft(text = input) {
  return {
    input: text,
    source: 'paste' as const,
    manifest: studioManifest(),
    coverage: initialCoverage(parsePbi(text), false).map((row) => ({
      ...row,
      plan: 'Private test plan',
      exception: ''
    })),
    layoutKey: 'generic'
  }
}
let folder: string
let pbi: string
let args: StudioPreflightInput
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'harness-studio-check-')))
  pbi = join(folder, 'PBI.md')
  args = {
    rehearsal: JSON.stringify(reviewDraft(exportDraft()), null, 2),
    run: 'run_test',
    worktree: 'identity:wt2:local:test',
    pinned: { workspace: 'workspace-private', generation: 3, path: folder },
    runtimeId: 'runtime-private',
    models: { codex: 'model-private' }
  }
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))
function rejects(code: StudioPreflightError['code'], patch: Partial<StudioPreflightInput> = {}) {
  expect(() => studioPreflight({ ...args, ...patch })).toThrow(new StudioPreflightError(code))
}

it('returns a stable redacted comparison without execution or implied approval', () => {
  writeFileSync(pbi, input)
  const report = studioPreflight(args)
  expect(report).toMatchObject({
    effect: 'preflight',
    version: 1,
    ruleVersion: 1,
    workersStarted: 0,
    executable: false,
    taskCount: 7,
    exceptionCount: 0,
    providerEvidence: 'unavailable',
    designApproval: 'pending',
    pbiDigest: createHash('sha256').update(input).digest('hex')
  })
  expect(report.bindingDigest).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(report)).not.toMatch(/private|PBI.md|run_test|wt2:local/i)
  const draft = exportDraft()
  draft.layoutKey = '6f9dbcc9-b0ff-4019-9266-cc7e1ef13081'
  const rehearsal = JSON.stringify({
    ...reviewDraft(draft),
    changes: [{ label: 'test', before: '', after: 'test' }]
  })
  expect(studioPreflight({ ...args, rehearsal, expectedDigest: report.bindingDigest })).toEqual(
    report
  )
  expect(readdirSync(folder)).toEqual(['PBI.md'])
  expect(readFileSync(pbi, 'utf8')).toBe(input)
})
it('requires a stable runtime, explicit model for every used agent and a local worktree selector', () => {
  rejects('invalid_binding', { runtimeId: undefined })
  rejects('invalid_binding', { worktree: 'identity:wt2:ssh:test' })
  rejects('invalid_binding', { run: 'run_bad id' })
  rejects('invalid_binding', { pinned: { ...args.pinned, generation: -1 } })
  for (const codex of ['', 'auto', 'default', ' --model', 'bad\nid']) {
    rejects('invalid_models', { models: { codex } })
  }
  const draft = exportDraft()
  draft.manifest.tasks[1].agent = 'claude'
  args.rehearsal = JSON.stringify(reviewDraft(draft))
  rejects('invalid_models')
  writeFileSync(pbi, input)
  expect(
    studioPreflight({ ...args, models: { ...args.models, claude: 'claude-model' } }).executable
  ).toBe(false)
})
it('detects drift across approvals, placement, model, plan, input and exceptions', () => {
  writeFileSync(pbi, input)
  args.expectedDigest = studioPreflight(args).bindingDigest
  const changed = exportDraft()
  changed.manifest.tasks[0].spec = 'Changed'
  for (const patch of [
    { run: 'run_other' },
    { runtimeId: 'other' },
    { pinned: { ...args.pinned, generation: 4 } },
    { pinned: { ...args.pinned, workspace: 'other' } },
    { worktree: 'identity:wt2:local:other' },
    { models: { codex: 'model-other' } },
    { rehearsal: JSON.stringify(reviewDraft(changed)) }
  ]) {
    rejects('binding_changed', patch)
  }
  const waived = exportDraft()
  waived.coverage[0].plan = ''
  waived.coverage[0].exception = 'Out of scope'
  const rehearsal = JSON.stringify(reviewDraft(waived))
  rejects('binding_changed', { rehearsal })
  expect(studioPreflight({ ...args, expectedDigest: undefined, rehearsal }).exceptionCount).toBe(1)
  const text = `${input}Constraints: offline`
  writeFileSync(pbi, text)
  rejects('binding_changed', { rehearsal: JSON.stringify(reviewDraft(exportDraft(text))) })
})
it('recomputes the review and rejects tampering before consulting the project file', () => {
  const review = reviewDraft(exportDraft())
  for (const patch of [
    { designApproved: true },
    { issues: [] },
    { workersStarted: 1 },
    { ruleVersion: 2 },
    { coverage: [] },
    { manifest: review.draft },
    { input: 'private' },
    { coverage: undefined }
  ]) {
    rejects('invalid_rehearsal', { rehearsal: JSON.stringify({ ...review, ...patch }) })
  }
  rejects('invalid_rehearsal', { rehearsal: '{bad' })
  expect(existsSync(pbi)).toBe(false)
})
it('refuses a missing or different byte sequence without creating or replacing a file', () => {
  rejects('pbi_missing')
  expect(existsSync(pbi)).toBe(false)
  for (const content of [
    input.replace('AC1', 'AC2'),
    input.replaceAll('\n', '\r\n'),
    `\ufeff${input}`,
    ''
  ]) {
    writeFileSync(pbi, content)
    rejects('pbi_mismatch')
    expect(readFileSync(pbi, 'utf8')).toBe(content)
  }
})
it('rejects ancestor aliases, ambiguous paths, links and directories', () => {
  const alias = join(folder, 'alias')
  const target = join(folder, 'target')
  mkdirSync(target)
  mkdirSync(join(target, 'child'))
  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  for (const path of [
    '.',
    'relative',
    '//server/share',
    `${folder}${sep}..`,
    alias,
    join(alias, 'child')
  ]) {
    rejects('unsafe_worktree', { pinned: { ...args.pinned, path } })
  }
  const path = join(target, 'PBI.md')
  writeFileSync(path, input)
  linkSync(path, pbi)
  rejects('pbi_unverifiable')
  rmSync(pbi)
  mkdirSync(pbi)
  rejects('pbi_unverifiable')
})
