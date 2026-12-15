import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectDialog, checkText, respond, readerEnvironment } from './harness-dialog.mjs'

const scope = {
  run: 'run_case',
  worktree: 'identity:wt2:local:qa',
  digest: 'a'.repeat(64),
  executionDigest: 'e'.repeat(64)
}
const lines = [
  'Start this workflow?',
  `Run: ${scope.run}`,
  `Local worktree: ${scope.worktree}`,
  `Workflow SHA-256: ${scope.digest}`,
  `Execution SHA-256: ${scope.executionDigest}`
]
const base = { pid: 23, visible: true, enabled: true, root: 40 }
const root = { ...base, hwnd: 40, class: '#32770', text: 'DevCrew Harness' }
const cancel = { ...base, hwnd: 41, class: 'Button', text: '&Cancel' }
const start = { ...cancel, hwnd: 42, text: 'Start' }
const resume = { ...start, text: 'Resume' }
const rows = [root, cancel, start]
test('retains desktop initialization variables but never passes agent or automation credentials', () => {
  const env = readerEnvironment({
    USERPROFILE: 'test',
    TEMP: 'temp',
    SystemRoot: 'windows',
    PATH: 'path',
    GITHUB_TOKEN: 'private',
    GH_TOKEN: 'private',
    ACTIONS_RUNTIME_TOKEN: 'private',
    ORCA_AGENT_LAUNCH_TOKEN: 'private',
    NODE_OPTIONS: 'private',
    MY_SECRET: 'private'
  })
  assert.equal(env.USERPROFILE, 'test')
  assert.equal(env.PATH, 'path')
  assert(!Object.values(env).includes('private'))
})

test('requires one exact owned visible dialog and two unique enabled buttons', () => {
  assert.equal(inspectDialog([], 23, 'Start'), null)
  assert.equal(inspectDialog(rows, 23, 'Cancel').hwnd, 40)
  assert.equal(inspectDialog([root, cancel, resume], 23, 'Resume').hwnd, 40)
  for (const bad of [
    [root, cancel, resume],
    [{ ...root, text: 'DevCrew Harness copy' }, cancel, start],
    [root, cancel, { ...start, enabled: false }],
    [root, cancel, { ...start, pid: 101 }],
    [...rows, { ...start, hwnd: 43 }],
    [...rows, { ...root, hwnd: 44, root: 44 }],
    [root, start]
  ]) {
    assert.throws(() => inspectDialog(bad, 23, 'Cancel'), { code: 'DIALOG_SCOPE' })
  }
})
test('affirmative actions require exact task, worktree and both hashes', () => {
  assert.ok(checkText([lines.join('\r\n')], scope, 'Start'))
  assert.ok(
    checkText(['Resume this workflow with a fresh allowance?', ...lines.slice(1)], scope, 'Resume')
  )
  assert.equal(checkText(lines, scope, 'Resume'), false)
  for (const key of Object.keys(scope)) {
    assert.equal(checkText(lines, { ...scope, [key]: `${scope[key]}x` }, 'Start'), false)
    assert.equal(
      checkText(
        lines.map((line) => line.replace(scope[key], `${scope[key]}x`)),
        scope,
        'Start'
      ),
      false
    )
  }
  assert.equal(checkText([...lines, 'Run: run_other'], scope, 'Start'), false)
  assert.equal(checkText([], scope, 'Start'), false)
})
test('refuses unrecognized actions before invoking a native helper', async () => {
  await assert.rejects(respond({ ...scope, answer: 'Approve' }), { code: 'DIALOG_SCOPE' })
})
