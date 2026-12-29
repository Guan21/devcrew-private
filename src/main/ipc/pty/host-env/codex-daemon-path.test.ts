import { beforeEach, expect, it, vi } from 'vitest'
import {
  buildAgentResumeStartupPlan,
  buildAgentStartupPlan
} from '../../../../shared/tui-agent-startup'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '../../../../shared/setup-agent-sequencing'
import { prepareWindowsCodexTui } from './codex-daemon-path'

const probe = vi.hoisted(() => vi.fn())
vi.mock('../../../../shared/child-process/run-process', () => ({ runProcess: probe }))
vi.mock('../../../codex-cli/command', () => ({
  resolveCodexCommand: () => 'E:\\tools\\codex.cmd',
  withCliRuntimeOnPath: (_: string, env: NodeJS.ProcessEnv) => env
}))
vi.mock('../../../codex/codex-home-paths', () => ({
  resolveOrcaManagedCodexHomePath: () => 'E:\\mirror\\home'
}))

const homeAtBytes = (size: number, prefix = 'E:\\') =>
  prefix + 'a'.repeat(size - Buffer.byteLength(prefix))
const supported = { code: 0, stdout: 'Options:\n      --no-daemon\n          Run standalone\n' }

function launch(command = 'codex', home = homeAtBytes(111)) {
  return {
    selectedCodexHomePath: home,
    codexSelectionTarget: { runtime: 'host' as const },
    launchCommand: command,
    args: { launchAgent: 'codex' },
    deps: { getSettings: () => ({ codexManagedAccounts: [{ managedHomePath: home }] }) }
  }
}

beforeEach(() => {
  vi.unstubAllGlobals()
  probe.mockReset().mockResolvedValue(supported)
})

it.each(['E:\\', 'E:\\中文 目录\\'])(
  'matches Windows socket boundaries in UTF-8 bytes for %s',
  async (prefix) => {
    for (const n of [49, 64, 65, 111]) {
      const ctx = launch('codex', homeAtBytes(n, prefix))
      await prepareWindowsCodexTui(ctx, undefined, 'win32')
      expect(ctx.launchCommand).toBe(n + 43 >= 108 ? 'codex --no-daemon' : 'codex')
    }
    expect(probe).toHaveBeenCalledTimes(2)
  }
)

it.each(['powershell', 'cmd'] as const)(
  'retains the original %s resume and prompt bytes, sandbox and approval',
  async (shell) => {
    const common = {
      agent: 'codex' as const,
      cmdOverrides: {},
      platform: 'win32' as const,
      shell,
      agentArgs: '--sandbox read-only --ask-for-approval on-request'
    }
    const resume = buildAgentResumeStartupPlan({
      ...common,
      providerSession: { key: 'session_id', id: 'session1' }
    })!
    const fresh = buildAgentStartupPlan({ ...common, prompt: '修复 AC3, --no-daemon is text' })!
    for (const plan of [resume, fresh]) {
      const ctx = launch(plan.launchCommand)
      const home = ctx.selectedCodexHomePath
      const env = { ORCA_TEST: 'retained' }
      await prepareWindowsCodexTui(ctx, env, 'win32')
      await prepareWindowsCodexTui(ctx, env, 'win32')
      expect(ctx.launchCommand).toBe(plan.launchCommand.replace('codex', 'codex --no-daemon'))
      expect(ctx.selectedCodexHomePath).toBe(home)
    }
    expect(probe).toHaveBeenCalledTimes(2)
    expect(probe.mock.calls[0][0]).toMatchObject({
      program: 'E:\\tools\\codex.cmd',
      args: ['--help'],
      timeoutMs: 5000
    })
  }
)

it('edits only the sequenced startup payload and keeps the setup gate intact', async () => {
  const env = { [sequence]: "codex --profile work 'resume' 'session'", OTHER: 'kept' }
  const ctx = launch('setup gate')
  const result = await prepareWindowsCodexTui(ctx, env, 'win32')
  expect(result).toEqual({
    ...env,
    [sequence]: "codex --no-daemon --profile work 'resume' 'session'"
  })
  expect(env[sequence]).toBe("codex --profile work 'resume' 'session'")
  expect(ctx.launchCommand).toBe('setup gate')
})

it.each([
  'codex --no-daemon resume id',
  "codex '--no-daemon' 'resume' 'id'",
  'codex exec --json',
  'codex --model fast exec resume id',
  'codex app-server --listen unix://',
  'codex app-server-daemon start',
  'codex login status',
  'codex plugin list',
  'codex doctor',
  'codex cloud-tasks status',
  'codex exec-server start',
  'codex --remote-auth-token-env REMOTE_KEY resume id',
  'codex --remote-auth-token-env=REMOTE_KEY resume id',
  'codex --remote server resume id',
  'codex --remote=server resume id',
  'codex --config foo=bar exec describe',
  'codex --enable feature review',
  'codex --config=foo=bar review',
  'codex app-server --help',
  'codex --version',
  'codex --help',
  'codex review',
  'codex mcp list',
  'codex execpolicy check',
  'claude',
  'echo codex'
])('does not rewrite %s', async (command) => {
  const ctx = launch(command)
  await prepareWindowsCodexTui(ctx, undefined, 'win32')
  expect(ctx.launchCommand).toBe(command)
  expect(probe).not.toHaveBeenCalled()
})

it('skips SSH, WSL, reattach, system accounts, corporate and non-Windows', async () => {
  for (const ctx of [
    { ...launch(), args: { launchAgent: 'codex', connectionId: 'ssh' } },
    { ...launch(), codexSelectionTarget: { runtime: 'wsl' as const } },
    { ...launch(), args: { launchAgent: 'codex', sessionId: 'existing' } },
    { ...launch(), deps: { getSettings: () => ({ codexManagedAccounts: [] }) } },
    { ...launch(), args: { launchAgent: 'claude' } }
  ]) {
    await prepareWindowsCodexTui(ctx, undefined, 'win32')
    expect(ctx.launchCommand).toBe('codex')
  }
  await prepareWindowsCodexTui(launch(), undefined, 'linux')
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'corporate')
  await prepareWindowsCodexTui(launch(), undefined, 'win32')
  vi.unstubAllGlobals()
  expect(probe).not.toHaveBeenCalled()
})

it.each(['powershell', 'cmd'] as const)(
  'preserves the verified fallback command on a %s cold restore with the previous PTY ID',
  async (shell) => {
    const providerSession = { key: 'session_id', id: 'original_session' } as const
    const plan = buildAgentResumeStartupPlan({
      agent: 'codex',
      cmdOverrides: {},
      platform: 'win32',
      shell,
      providerSession,
      agentArgs: '--sandbox read-only --ask-for-approval on-request'
    })!
    const ctx = {
      ...launch(plan.launchCommand),
      args: {
        launchAgent: 'codex',
        sessionId: 'previous-pty',
        resumeProviderSession: providerSession
      },
      codexResumeHomeSelected: true
    }
    await prepareWindowsCodexTui(ctx, undefined, 'win32')
    await prepareWindowsCodexTui(ctx, undefined, 'win32')
    expect(ctx.launchCommand).toBe(plan.launchCommand.replace('codex', 'codex --no-daemon'))
    expect(ctx.args.sessionId).toBe('previous-pty')
    expect(ctx.args.resumeProviderSession).toBe(providerSession)
    expect(probe).toHaveBeenCalledOnce()
  }
)

it('does not infer a verified cold restore from a PTY ID or raw resume text', async () => {
  const ctx = {
    ...launch('codex resume original_session'),
    args: { launchAgent: 'codex', sessionId: 'previous-pty' },
    codexResumeHomeSelected: false
  }
  await prepareWindowsCodexTui(ctx, undefined, 'win32')
  expect(ctx.launchCommand).toBe('codex resume original_session')
  await prepareWindowsCodexTui(
    { ...ctx, launchCommand: undefined, codexResumeHomeSelected: true },
    undefined,
    'win32'
  )
  expect(probe).not.toHaveBeenCalled()
})

it('refuses an explicit daemon on overlength without modifying the requested arguments', async () => {
  const ctx = launch('codex --daemon resume original')
  await expect(prepareWindowsCodexTui(ctx, undefined, 'win32')).rejects.toThrow(/--daemon/)
  expect(ctx.launchCommand).toBe('codex --daemon resume original')
  expect(probe).not.toHaveBeenCalled()
})

it('does not execute an overriding command as a capability probe', async () => {
  const ctx = launch(String.raw`& 'E:\another path\codex.exe' resume original`)
  await expect(prepareWindowsCodexTui(ctx, undefined, 'win32')).rejects.toThrow(/--no-daemon/)
  expect(probe).not.toHaveBeenCalled()
})

it.each([
  { code: 0, stdout: 'Options: --no-daemon-unavailable' },
  { ...supported, timedOut: true },
  { ...supported, code: 1 },
  { ...supported, outputTruncated: true }
])('stops once with a redacted actionable error on unsupported versions', async (result) => {
  probe.mockResolvedValue(result)
  const ctx = launch('codex resume secret')
  await expect(prepareWindowsCodexTui(ctx, undefined, 'win32')).rejects.toThrow(
    /Windows.*socket.*[Uu]pdate.*--no-daemon/
  )
  expect(ctx.launchCommand).toBe('codex resume secret')
  expect(probe).toHaveBeenCalledTimes(1)
})
