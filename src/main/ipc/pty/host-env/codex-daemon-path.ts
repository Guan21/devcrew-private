import {
  CODEX_NON_INTERACTIVE_SUBCOMMANDS,
  CODEX_GLOBAL_FLAGS_WITH_VALUES
} from '../../../../shared/codex-cli-options'
import { win32 } from 'node:path'
import { runProcess } from '../../../../shared/child-process/run-process'
import type { CodexAccountSelectionTarget } from '../../../../shared/codex-selection-lane'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import type { CodexManagedAccount } from '../../../../shared/managed-account-types'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '../../../../shared/setup-agent-sequencing'
import { tokenizeStartupCommand } from '../../../../shared/tui-agent-startup-shell'
import { resolveOrcaManagedCodexHomePath } from '../../../codex/codex-home-paths'
import { resolveCodexCommand, withCliRuntimeOnPath } from '../../../codex-cli/command'
import { codexHomePathsEqual } from './codex-home'

type CodexTuiLaunch = {
  args: {
    launchAgent?: string
    connectionId?: string | null
    sessionId?: string
    isNewSession?: boolean
  }
  selectedCodexHomePath: string | null
  codexResumeHomeSelected?: boolean
  codexSelectionTarget: CodexAccountSelectionTarget
  deps: {
    getSettings?: () =>
      | {
          codexManagedAccounts?: Pick<
            CodexManagedAccount,
            'managedHomePath' | 'managedHomeRuntime'
          >[]
        }
      | undefined
  }
  launchCommand?: string
}

const incompatible =
  'Windows Codex socket path too long for this managed account. Update Codex CLI to a version supporting --no-daemon, then reopen this session in the same account and worktree.'

function interactiveCodex(command: string) {
  const parsed = tokenizeStartupCommand(command, 'powershell')
  if (!parsed.ok) {
    return
  }
  const { tokens, spans } = parsed
  const start = tokens[0] === '&' ? 1 : 0
  const program = tokens[start]
  if (!program || !/^codex(?:\.exe|\.cmd|\.ps1)?$/i.test(win32.basename(program))) {
    return
  }
  for (let index = start + 1; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (
      ['--no-daemon', '-h', '--help', '-V', '--version', '--remote'].includes(token) ||
      token.startsWith('--remote=') ||
      token === '--remote-auth-token-env' ||
      token.startsWith('--remote-auth-token-env=')
    ) {
      return
    }
    if (token === '--daemon' || token.startsWith('--daemon=')) {
      throw new Error(
        'Windows Codex socket path too long. Remove the explicit --daemon setting and retry with --no-daemon in this same account.'
      )
    }
    if (CODEX_GLOBAL_FLAGS_WITH_VALUES.has(token) || token === '--prefill') {
      index++
    } else if (!token.startsWith('-')) {
      if (
        CODEX_NON_INTERACTIVE_SUBCOMMANDS.has(token.toLowerCase()) ||
        ['login', 'app-server-daemon', 'serve', 'proxy'].includes(token.toLowerCase())
      ) {
        return
      }
      if (token !== 'resume' && token !== 'fork') {
        break
      }
    }
  }
  return { program, end: spans[start].end }
}

async function supportsStandalone(program: string): Promise<boolean> {
  try {
    // Never run a path supplied by a renderer or a workspace to probe a CLI.
    const binary = resolveCodexCommand()
    if (
      !win32.isAbsolute(binary) ||
      (program.toLowerCase() !== 'codex' &&
        program.toLowerCase() !== win32.basename(binary).toLowerCase() &&
        !codexHomePathsEqual(program, binary))
    ) {
      return false
    }
    const result = await runProcess({
      program: binary,
      args: ['--help'],
      env: withCliRuntimeOnPath(binary, process.env),
      timeoutMs: 5000,
      maxOutputBytes: 65536
    })
    return (
      !result.timedOut &&
      !result.outputTruncated &&
      result.code === 0 &&
      /^\s*--no-daemon(?:\s|$)/m.test(result.stdout)
    )
  } catch {
    return false
  }
}

export async function prepareWindowsCodexTui(
  ctx: CodexTuiLaunch,
  env: Record<string, string> | undefined,
  platform: NodeJS.Platform = process.platform
) {
  const { args, selectedCodexHomePath: home } = ctx
  if (
    platform !== 'win32' ||
    !home ||
    args.launchAgent !== 'codex' ||
    args.connectionId ||
    // A deferred attach can cold-create the old PTY with a verified resume command.
    (args.sessionId && !args.isNewSession && !ctx.codexResumeHomeSelected) ||
    ctx.codexSelectionTarget.runtime !== 'host' ||
    getOrcaBuildProfile() === 'corporate'
  ) {
    return env
  }

  // SOCKADDR_UN.sun_path includes its trailing NUL. Count UTF-8 bytes, not JS characters.
  const socket = win32.join(home, 'app-server-control', 'app-server-control.sock')
  if (Buffer.byteLength(socket) < 108) {
    return env
  }
  const sequenced = env?.[sequence]
  const command = sequenced?.trim() ? sequenced : ctx.launchCommand
  if (!command) {
    return env
  }
  const owned = ctx.deps
    .getSettings?.()
    ?.codexManagedAccounts?.some(
      (account) =>
        account.managedHomeRuntime !== 'wsl' && codexHomePathsEqual(home, account.managedHomePath)
    )
  if (!owned && !codexHomePathsEqual(home, resolveOrcaManagedCodexHomePath())) {
    return env
  }

  const invocation = interactiveCodex(command)
  if (!invocation) {
    return env
  }
  if (!(await supportsStandalone(invocation.program))) {
    throw new Error(incompatible)
  }
  const adjusted = `${command.slice(0, invocation.end)} --no-daemon${command.slice(invocation.end)}`
  if (sequenced?.trim()) {
    return { ...env, [sequence]: adjusted }
  }
  ctx.launchCommand = adjusted
  return env
}
