import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { readChecksConfiguration } from './devcrew-local-codex-ci-config.mjs'

it('requires a deliberately installed exact configuration before enabling dedicated CI', () => {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-ci-config-'))
  try {
    expect(() => readChecksConfiguration(root)).toThrow(/operator-installed/)
    const config = {
      repository: 'Guan21/devcrew-checks-private',
      repositoryId: 123,
      workflowId: 456,
      workflowSha: 'a'.repeat(40)
    }
    writeFileSync(join(root, 'ci-repository.json'), JSON.stringify(config))
    expect(readChecksConfiguration(root)).toEqual(config)
    writeFileSync(
      join(root, 'ci-repository.json'),
      JSON.stringify({ ...config, workflowSha: 'main' })
    )
    expect(() => readChecksConfiguration(root)).toThrow(/exact reviewed/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
