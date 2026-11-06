import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateChecksConfiguration } from './devcrew-local-codex-ci-workflow.mjs'

export function readExecutionPolicy(home) {
  const path = join(home, 'execution-policy.json')
  const state = lstatSync(path, { throwIfNoEntry: false })
  if (!state) {
    return 'standard'
  }
  if (!state.isFile() || state.isSymbolicLink() || state.size > 1024) {
    throw new Error('Worker execution policy is not an owned regular file')
  }
  const policy = JSON.parse(readFileSync(path, 'utf8'))
  if (
    !policy ||
    Object.keys(policy).join(',') !== 'mode' ||
    !['local-only', 'standard'].includes(policy.mode)
  ) {
    throw new Error('Worker execution policy is invalid')
  }
  return policy.mode
}

export function readChecksConfiguration(home) {
  const path = join(home, 'ci-repository.json')
  const state = lstatSync(path, { throwIfNoEntry: false })
  if (!state?.isFile() || state.isSymbolicLink() || state.size > 2048) {
    throw new Error(
      'Dedicated CI requires an operator-installed ci-repository.json in shared Worker state'
    )
  }
  return validateChecksConfiguration(JSON.parse(readFileSync(path, 'utf8')))
}
