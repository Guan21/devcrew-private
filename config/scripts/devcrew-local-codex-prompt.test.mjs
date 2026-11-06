import { expect, it } from 'vitest'
import { workerPrompt } from './devcrew-local-codex-prompt.mjs'

it('assigns full types to parent CI and gives the child a focused direct test command', () => {
  const task = {
    mode: 'repair',
    sha: 'a'.repeat(40),
    typecheck: 'isolated-ci',
    files: ['src/shared/example.ts'],
    goal: 'Repair this explicitly allowed file.'
  }
  const prompt = workerPrompt(task)
  expect(prompt).toContain('Full Node/Web typechecks and builds belong to parent CI')
  expect(prompt).toContain('node_modules/vitest/vitest.mjs')
  expect(prompt).toContain('--maxWorkers=1')
  expect(prompt).toContain(task.files[0])
  expect(prompt).toContain(task.sha)
  expect(workerPrompt({ ...task, typecheck: undefined })).not.toContain('Full Node/Web')
  expect(workerPrompt({ ...task, typecheck: 'deferred' })).toContain(
    'full Node/Web typechecks and builds are deferred'
  )
  expect(workerPrompt({ ...task, typecheck: 'deferred' })).toContain('full validation pending')
})
