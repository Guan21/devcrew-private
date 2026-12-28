import { createHash } from 'node:crypto'
import { createReadStream, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '../../src/shared/child-process/run-process'
import { desktopPlan } from '../../src/renderer/src/components/harness/desktop-plan'
import {
  DEMO_PBI,
  initialCoverage,
  parsePbi,
  previewWorkflow,
  studioManifest
} from '../../src/shared/harness/studio/workflow'

const program = process.env.DEVCREW_HARNESS_TEST_CLI
const expectedHash = process.env.DEVCREW_HARNESS_TEST_CLI_SHA256

async function checkPackage(program: string) {
  const resources = dirname(dirname(program))
  const source = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
  expect(source.dirty).toBe(false)
  expect(source.commit).toMatch(/^[a-f0-9]{40}$/)
  expect(source.tree).toMatch(/^[a-f0-9]{40}$/)
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(join(resources, 'app.asar'))) {
    hash.update(bytes)
  }
  const appAsarSha256 = hash.digest('hex')
  expect(appAsarSha256).toBe(source.appAsarSha256)
  return { commit: source.commit, tree: source.tree, appAsarSha256 }
}

// Status must never carry the parent terminal's launch or remote identity.
async function inspectDesktop(cli: string, cwd: string, profile: string | undefined) {
  const version = process.env.DEVCREW_HARNESS_TEST_VERSION
  if (!version) {
    return null
  }
  if (!profile || !isAbsolute(profile)) {
    throw new Error('The optional desktop check requires an explicit absolute profile.')
  }
  const env: NodeJS.ProcessEnv = { ORCA_BACKGROUND_LAUNCH: '1', ORCA_USER_DATA_PATH: profile }
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'PATH',
    'PATHEXT',
    'TMP',
    'TEMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'LANG'
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key]
    }
  }
  const response = await runProcess({
    program: cli,
    cwd,
    args: ['status', '--json'],
    env,
    timeoutMs: 20000
  })
  expect(response.code).toBe(0)
  const { result } = JSON.parse(response.stdout)
  expect(result.target.kind).toBe('local')
  expect(result.app.running).toBe(true)
  expect(result.runtime.reachable).toBe(true)
  expect(result.runtime.appVersion).toBe(version)
  expect(result.runtime.runtimeId).toEqual(expect.any(String))
  return { version, reachable: true, target: 'local' }
}
it.skipIf(!program)(
  'checks the installed CLI against Studio and rejects a rehearsal as a v1 manifest',
  async () => {
    if (
      !program ||
      !isAbsolute(program) ||
      !expectedHash ||
      !/^[a-f0-9]{64}$/i.test(expectedHash)
    ) {
      throw new Error('Specify an absolute installed CLI and its SHA-256.')
    }
    const hash = createHash('sha256').update(readFileSync(program)).digest('hex')
    expect(hash).toBe(expectedHash.toLowerCase())
    const source = await checkPackage(program)
    const cli = program
    const cwd = mkdtempSync(join(tmpdir(), 'studio-plan-'))
    const coverage = initialCoverage(parsePbi(DEMO_PBI), true)
    const draft = { manifest: studioManifest(), coverage, input: DEMO_PBI, source: 'demo' as const }
    expect(previewWorkflow(draft).manifest).toBeNull()
    coverage[2].plan = 'Verify the stale list clears on zero matches.'
    const review = previewWorkflow(draft)
    expect(review.manifest).not.toBeNull()
    const plan = await desktopPlan(JSON.stringify(review.manifest))
    const write = (name: string, content: string) =>
      writeFileSync(join(cwd, name), content, { flag: 'wx' })
    write('workflow.json', plan.content)
    write('rehearsal.json', JSON.stringify(review))
    async function inspect(file: string) {
      const result = await runProcess({
        program: cli,
        cwd,
        args: ['harness', 'plan', '--file', file, '--json'],
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
        timeoutMs: 20000
      })
      expect(result.timedOut).toBe(false)
      return result
    }
    const valid = await inspect('workflow.json')
    expect(valid.code).toBe(0)
    const { result } = JSON.parse(valid.stdout)
    expect(result.digest).toBe(plan.digest)
    expect(result.order).toEqual(review.order)
    expect(result.manifest).toEqual(plan.manifest)
    const invalid = await inspect('rehearsal.json')
    expect(invalid.code).not.toBeNull()
    expect(invalid.code).not.toBe(0)
    expect(JSON.parse(invalid.stdout || invalid.stderr).ok).toBe(false)
    const expectedProfile = process.env.DEVCREW_HARNESS_TEST_PROFILE
    const actualProfile = process.env.ORCA_USER_DATA_PATH
    const profileMatch =
      expectedProfile && actualProfile && isAbsolute(expectedProfile) && isAbsolute(actualProfile)
        ? relative(actualProfile, expectedProfile) === ''
        : null
    const evidence = {
      source,
      cliSha256: hash,
      manifestDigest: result.digest,
      order: result.order,
      planExit: valid.code,
      rehearsalExit: invalid.code,
      profileMatch,
      isolatedStatus: await inspectDesktop(cli, cwd, expectedProfile),
      coordinator: 'NOT_RUN',
      model: 'NOT_RUN'
    }
    write('evidence.json', JSON.stringify(evidence, null, 2))
    console.log('Studio preflight evidence', cwd)
  },
  90000
)
