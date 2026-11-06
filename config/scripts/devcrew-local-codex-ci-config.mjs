import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateChecksConfiguration } from './devcrew-local-codex-ci-workflow.mjs'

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
