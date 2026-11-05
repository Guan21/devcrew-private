import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCommandRunner } from './devcrew-local-codex-runtime.mjs'
import {
  preparePublicationHooks,
  publishDraft,
  requirePreCommitTrace,
  sourceFingerprint
} from './devcrew-local-codex-publication.mjs'

const directories = []
const source = 'src/main/repair.ts'
function temporary() {
  const path = mkdtempSync(join(tmpdir(), 'devcrew-publication-'))
  directories.push(path)
  return path
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const path of directories.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

async function fixture(kind = 'success') {
  const root = temporary()
  vi.stubEnv('XDG_CONFIG_HOME', join(temporary(), 'hook-config'))
  const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
  await command('git', ['init', root])
  for (const [key, value] of [
    ['user.name', 'Worker fixture'],
    ['user.email', 'worker@example.invalid'],
    ['commit.gpgsign', 'false']
  ]) {
    await command('git', ['-C', root, 'config', key, value])
  }
  mkdirSync(join(root, 'src/main'), { recursive: true })
  mkdirSync(join(root, '.husky'), { recursive: true })
  writeFileSync(join(root, source), 'export const value = 1\n')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { prepare: 'husky' } }))
  writeFileSync(join(root, '.gitignore'), '.context/\n.husky/_/\n.omx/\n')
  writeFileSync(
    join(root, '.husky/pre-commit'),
    `${[
      '#!/bin/sh',
      'mkdir -p .context',
      'printf observed > .context/hook-ran',
      ...(kind === 'failure' ? ['exit 9'] : []),
      ...(kind === 'omx' ? ['mkdir .omx'] : []),
      ...(kind === 'drift' ? ["printf 'export const value = 99\\n' > src/main/repair.ts"] : [])
    ].join('\n')}\n`
  )
  await command('git', [
    '-C',
    root,
    'add',
    '--',
    '.gitignore',
    'package.json',
    '.husky/pre-commit',
    source
  ])
  await command('git', ['-C', root, 'commit', '-m', 'Prepare fixture'])
  await command('git', ['-C', root, 'config', 'core.hooksPath', '.husky/_'])
  await command('git', [
    '-C',
    root,
    'remote',
    'add',
    'origin',
    'https://github.com/Guan21/devcrew-private.git'
  ])
  const configBefore = readFileSync(join(root, '.git/config'), 'utf8')
  const sha = (await command('git', ['-C', root, 'rev-parse', 'HEAD'])).trim()
  writeFileSync(join(root, source), 'export const value = 2\n')
  const task = {
    id: 'publication-real-git-fixture',
    branch: 'review/publication-fixture',
    sha,
    publish: true,
    mode: 'repair',
    files: [source]
  }
  const calls = []
  const adapter = async (bin, args, cwd, input, timeout, env) => {
    calls.push({ bin, args, env })
    if (bin === 'gh') {
      return args[0] === 'api'
        ? '{"private":true,"full_name":"Guan21/devcrew-private"}'
        : 'https://github.com/Guan21/devcrew-private/pull/123\n'
    }
    if (bin === 'corepack') {
      if (kind === 'missing') {
        return ''
      }
      await command(
        'git',
        ['-C', root, 'config', 'core.hooksPath', '.husky/_'],
        root,
        undefined,
        undefined,
        env
      )
      mkdirSync(join(root, '.husky/_'), { recursive: true })
      writeFileSync(join(root, '.husky/_/h'), '# fixture runtime\n')
      const hook = join(root, '.husky/_/pre-commit')
      writeFileSync(hook, '#!/bin/sh\nsh .husky/pre-commit\n')
      chmodSync(hook, 0o755)
      return 'prepared fixture runtime'
    }
    if (args[2] === 'ls-remote') {
      return args.at(-1).endsWith(task.branch) ? `${sha}\trefs/heads/${task.branch}\n` : ''
    }
    if (args[2] === 'push') {
      return ''
    }
    return command(bin, args, cwd, input, timeout, env)
  }
  return { root, task, calls, command, adapter, configBefore }
}

describe('native Git commit publication gates (remote writes stubbed)', () => {
  it('refuses to commit or push a tree different from the isolated CI snapshot', async () => {
    const f = await fixture()
    await expect(
      publishDraft(
        { ...f.task, typecheck: 'isolated-ci' },
        f.root,
        f.adapter,
        await sourceFingerprint(f.root, [source]),
        [source],
        'a'.repeat(40)
      )
    ).rejects.toThrow('Draft tree differs from the tree checked by isolated CI')
    expect(f.calls.some(({ args }) => args.includes('commit') || args.includes('push'))).toBe(false)
  })
  it('executes a real pre-commit hook and leaves the repository config byte-identical', async () => {
    const f = await fixture()
    const result = await publishDraft(
      f.task,
      f.root,
      f.adapter,
      await sourceFingerprint(f.root, [source]),
      [source]
    )
    expect(result).toMatch(/\/pull\/123$/)
    expect(readFileSync(join(f.root, '.context/hook-ran'), 'utf8')).toBe('observed')
    expect(readFileSync(join(f.root, '.git/config'), 'utf8')).toBe(f.configBefore)
    expect(f.calls.filter((call) => call.args[2] === 'push')).toHaveLength(1)
    expect(f.calls.find((call) => call.bin === 'gh' && call.args[0] === 'pr').args).toContain(
      '--draft'
    )
    expect(() =>
      requirePreCommitTrace(
        join(f.root, '.context/devcrew-local-codex-publication/commit-trace.jsonl')
      )
    ).not.toThrow()
  })
  it.each(['failure', 'omx', 'drift', 'missing'])(
    'does not push or create a PR when original hook execution fails integrity: %s',
    async (kind) => {
      const f = await fixture(kind)
      await expect(
        publishDraft(f.task, f.root, f.adapter, await sourceFingerprint(f.root, [source]), [source])
      ).rejects.toThrow()
      expect(
        f.calls.some(
          (call) => call.args[2] === 'push' || (call.bin === 'gh' && call.args[0] === 'pr')
        )
      ).toBe(false)
      expect(readFileSync(join(f.root, '.git/config'), 'utf8')).toBe(f.configBefore)
    }
  )
  it('refuses to replace a custom hook policy', async () => {
    const f = await fixture()
    await f.command('git', ['-C', f.root, 'config', 'core.hooksPath', 'owner-hooks'])
    await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow('Unsupported hook')
    expect(
      (await f.command('git', ['-C', f.root, 'config', '--get', 'core.hooksPath'])).trim()
    ).toBe('owner-hooks')
    expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
  })
  it('refuses a different prepare script without executing it', async () => {
    const f = await fixture()
    writeFileSync(
      join(f.root, 'package.json'),
      JSON.stringify({ scripts: { prepare: 'other-tool' } })
    )
    await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow('Husky-only')
    expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
  })
  it('refuses an explicitly disabled hook environment', async () => {
    const f = await fixture()
    const prior = process.env.HUSKY
    process.env.HUSKY = '0'
    try {
      await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow('disabled Husky')
      expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
    } finally {
      if (prior === undefined) {
        delete process.env.HUSKY
      } else {
        process.env.HUSKY = prior
      }
    }
  })
  it('refuses a host startup script that can disable the original hook', async () => {
    const f = await fixture()
    const config = join(process.env.XDG_CONFIG_HOME, 'husky')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'init.sh'), 'HUSKY=0\n')
    await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow('startup')
    expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
  })
  it.each(['h', 'pre-commit'])(
    'refuses an existing generated %s alias before prepare can overwrite its target',
    async (name) => {
      const f = await fixture()
      const external = join(temporary(), 'owner-file')
      writeFileSync(external, 'owner bytes\n')
      mkdirSync(join(f.root, '.husky/_'))
      linkSync(external, join(f.root, '.husky/_', name))
      await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow('fresh')
      expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
      expect(readFileSync(external, 'utf8')).toBe('owner bytes\n')
    }
  )
  it('uses a Lore intent and bounded decision trailers for the generated commit', async () => {
    const f = await fixture()
    await publishDraft(f.task, f.root, f.adapter, await sourceFingerprint(f.root, [source]), [
      source
    ])
    const message = f.calls.find((call) => call.args[2] === 'commit').args[4]
    expect(message.split('\n')[0]).toMatch(/^Preserve the validated Owner repair/)
    expect(message).toContain('Confidence: high')
    expect(message).toContain('Scope-risk: narrow')
  })
  it.each(['.context', '.husky/_'])(
    'refuses redirected runtime directory %s before installation',
    async (path) => {
      const f = await fixture()
      const external = temporary()
      symlinkSync(external, join(f.root, path), 'junction')
      await expect(preparePublicationHooks(f.root, f.adapter)).rejects.toThrow(
        'owned regular directory'
      )
      expect(f.calls.some((call) => call.bin === 'corepack')).toBe(false)
      expect(readdirSync(external)).toEqual([])
    }
  )
})

it.each([
  [],
  [{ event: 'child_start', sid: 'a', child_id: 0, child_class: 'hook', hook_name: 'pre-commit' }],
  [
    { event: 'child_start', sid: 'a', child_id: 0, child_class: 'hook', hook_name: 'pre-commit' },
    { event: 'child_exit', sid: 'other', child_id: 0, code: 0 }
  ],
  [
    { event: 'child_start', sid: 'a', child_id: 0, child_class: 'hook', hook_name: 'pre-commit' },
    { event: 'child_exit', sid: 'a', child_id: 0, code: 1 }
  ]
])('rejects absent/incomplete/failed/mismatched native hook evidence %#', (...events) => {
  const trace = join(temporary(), 'trace.jsonl')
  writeFileSync(trace, events.map((event) => JSON.stringify(event)).join('\n'))
  expect(() => requirePreCommitTrace(trace)).toThrow()
})

it('rejects a successful hook trace from a different configured wrapper', () => {
  const trace = join(temporary(), 'wrong-hook.jsonl')
  writeFileSync(
    trace,
    [
      {
        event: 'child_start',
        sid: 'a',
        child_id: 0,
        child_class: 'hook',
        hook_name: 'pre-commit',
        argv: ['owner-hooks/pre-commit']
      },
      { event: 'child_exit', sid: 'a', child_id: 0, code: 0 }
    ]
      .map((event) => JSON.stringify(event))
      .join('\n')
  )
  expect(() => requirePreCommitTrace(trace)).toThrow()
})
