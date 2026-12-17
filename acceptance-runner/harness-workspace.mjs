import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runProcess } from './run-process.mjs'
import { contractFile, seedContract } from './harness-contract.mjs'

function inside(parent, candidate) {
  const path = relative(realpathSync.native(parent), realpathSync.native(candidate))
  return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

function check(condition) {
  if (!condition) {
    throw new Error('Workspace condition not met')
  }
}

function writeJson(root, name, value) {
  const path = join(root, name)
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { flag: 'wx' })
  renameSync(`${path}.tmp`, path)
}

export async function prepareWorkspace({ page, profile, cli, root, clean, digest, content }) {
  let code = 'WORKSPACE_GUARD'
  try {
    const { env } = process
    check(
      process.platform === 'win32' &&
        process.arch === 'x64' &&
        env.GITHUB_ACTIONS === 'true' &&
        env.GITHUB_REPOSITORY === 'Guan21/devcrew-private' &&
        env.RUNNER_ENVIRONMENT === 'github-hosted' &&
        env.RUNNER_OS === 'Windows' &&
        env.RUNNER_ARCH === 'X64' &&
        /^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID) &&
        env.ORCA_BACKGROUND_LAUNCH === '1' &&
        env.ORCA_DISPOSABLE_NATIVE_UI === '1' &&
        clean.ORCA_BACKGROUND_LAUNCH === '1'
    )
    check([root, profile, cli, env.RUNNER_TEMP].every(isAbsolute))
    check([root, profile, cli].every((path) => inside(env.RUNNER_TEMP, path)))
    check(lstatSync(root).isDirectory() && readdirSync(root).length === 0)
    check(lstatSync(profile).isDirectory() && lstatSync(cli).isFile())
    check(typeof content === 'string' && Buffer.byteLength(content) <= 65536)
    check(
      createHash('sha256')
        .update(JSON.stringify(JSON.parse(content)))
        .digest('hex') === digest
    )
    const options = {
      env: { ...clean, ORCA_USER_DATA_PATH: profile },
      cwd: root,
      timeoutMs: 30000
    }
    const invoke = async (...args) => {
      const result = await runProcess(cli, [...args, '--json'], options)
      check(result.exitCode === 0)
      const response = JSON.parse(result.stdout)
      check(response.ok === true && response.result)
      return response.result
    }

    code = 'WORKSPACE_FIXTURE'
    const fixture = fileURLToPath(new URL('./fixture-agent.mjs', import.meta.url))
    const shim = join(root, 'codex.cmd')
    check(lstatSync(fixture).isFile())
    for (const path of [fixture, root, process.execPath, profile]) {
      check(!/[\r\n"'%!&|<>^]/.test(path))
    }
    writeJson(root, 'hosted.json', {
      repository: env.GITHUB_REPOSITORY,
      runner: env.RUNNER_ENVIRONMENT,
      platform: env.RUNNER_OS,
      background: env.ORCA_BACKGROUND_LAUNCH,
      runId: env.GITHUB_RUN_ID
    })
    writeFileSync(join(root, 'blocks.json'), content, { flag: 'wx' })
    writeFileSync(
      shim,
      [
        '@echo off',
        'setlocal',
        'set "ORCA_BACKGROUND_LAUNCH=1"',
        'set "ORCA_DISPOSABLE_NATIVE_UI=1"',
        `set "ORCA_USER_DATA_PATH=${profile}"`,
        `"${process.execPath}" "${fixture}" "${root}" %*`,
        ''
      ].join('\r\n'),
      { flag: 'wx' }
    )

    code = 'WORKSPACE_GIT'
    const repo = join(root, 'repo')
    mkdirSync(repo)
    const editContract = seedContract(root)
    const git = join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd', 'git.exe')
    check(lstatSync(git).isFile())
    for (const args of [
      ['init', '--quiet'],
      ['add', '--', contractFile],
      ['symbolic-ref', 'HEAD', 'refs/heads/main'],
      [
        '-c',
        'user.name=Harness QA',
        '-c',
        'user.email=qa@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'Seed disposable Harness checkout'
      ]
    ]) {
      const result = await runProcess(git, args, { ...options, cwd: repo })
      check(result.exitCode === 0)
    }

    code = 'WORKSPACE_SETTINGS'
    const configured = await page.evaluate(async (command) => {
      const settings = window.api.settings
      await settings.set({
        terminalWindowsShell: 'powershell.exe',
        agentCmdOverrides: { codex: command }
      })
      const current = await settings.get()
      return (
        current.terminalWindowsShell === 'powershell.exe' &&
        current.agentCmdOverrides?.codex === command
      )
    }, `& '${shim}'`)
    check(configured === true)

    code = 'WORKSPACE_REPO'
    const added = await invoke('repo', 'add', '--path', repo)
    check(typeof added.repo?.id === 'string' && added.repo.id.length > 0)
    code = 'WORKSPACE_CREATE'
    const created = await invoke(
      'worktree',
      'create',
      '--repo',
      `id:${added.repo.id}`,
      '--name',
      'harness-qa',
      '--base-branch',
      'main',
      '--setup',
      'skip',
      '--no-parent'
    )
    code = 'WORKSPACE_IDENTITY'
    check(typeof created.worktree?.id === 'string' && created.worktree.id.length > 0)
    const shown = await invoke('worktree', 'show', '--worktree', `id:${created.worktree.id}`)
    const tree = shown.worktree
    check(
      tree.id === created.worktree.id &&
        tree.repoId === added.repo.id &&
        tree.hostId === 'local' &&
        tree.isMainWorktree === false &&
        tree.isBare === false &&
        tree.identity?.executionHostId === 'local' &&
        /^wt2:local:[a-zA-Z0-9_-]{1,128}$/.test(tree.identity.key)
    )
    const worktree = `identity:${tree.identity.key}`
    writeJson(root, 'target.json', { worktree, cli, digest, content })
    // Keep the granting terminal in a different checkout from its workers.
    code = 'WORKSPACE_AGENT'
    const coordinator = await invoke(
      'worktree',
      'create',
      '--repo',
      `id:${added.repo.id}`,
      '--name',
      'harness-control',
      '--base-branch',
      'main',
      '--setup',
      'skip',
      '--no-parent',
      '--agent',
      'codex'
    )
    check(coordinator.worktree?.id && coordinator.worktree.id !== tree.id)

    const end = performance.now() + 60000
    const runPath = join(root, 'run.json')
    const marker = join(root, 'coordinator.txt')
    while (!existsSync(runPath)) {
      code = 'WORKSPACE_AGENT'
      if (existsSync(marker)) {
        check(!readFileSync(marker, 'utf8').startsWith('FAIL_'))
      }
      code = 'WORKSPACE_TIMEOUT'
      check(performance.now() < end)
      await delay(250)
    }
    code = 'WORKSPACE_RECEIPT'
    const stat = lstatSync(runPath)
    check(stat.isFile() && stat.size < 4096)
    const { run, executionDigest } = JSON.parse(readFileSync(runPath, 'utf8'))
    check(/^run_[a-zA-Z0-9_-]{1,120}$/.test(run) && /^[0-9a-f]{64}$/.test(executionDigest))
    return { worktree, run, executionDigest, editContract: () => editContract(tree.path) }
  } catch {
    throw Object.assign(new Error(code), { code })
  }
}
