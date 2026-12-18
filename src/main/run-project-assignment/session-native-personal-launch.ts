import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { resolveCodexCommand } from '../codex-cli/command'
import { resolveSpawn } from '../../shared/child-process/run-process'
import { CODEX_SPAWN_TOKEN_ENV } from '../codex/codex-structured-owner-identity'
import { readProcessStartTimeMs } from '../runtime/agent-session-process-identity-probe'
import { readProcessTable, type ProcessTableReader } from '../pty-descendant-termination'
import {
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessImageSnapshot
} from '../windows/windows-process-table'
import type { CodexAppServerConnection } from '../codex/codex-app-server-connection'
import type { SessionNativeOfflineLaunch } from './session-native-offline-launch'
import {
  readSessionNativeAttestationFailure,
  type SessionNativeAttestationFailure
} from './session-native-launch-contract'
import {
  inspectSessionNativePersonalConfiguration,
  SESSION_NATIVE_PERSONAL_CONFIG_OVERRIDES
} from './session-native-personal-configuration'

export type SessionNativePersonalSelection = Readonly<{
  profileId: string
  accountId: string | null
  codexHome: string
  environment?: Readonly<Record<string, string>>
}>

export type SessionNativePersonalLaunchDependencies = {
  // The Main profile/account service owns this callback; no IPC launch paths are accepted.
  selection(): SessionNativePersonalSelection | null
  resolveCommand?: typeof resolveCodexCommand
  readStartTime?: typeof readProcessStartTimeMs
  readProcessTable?: ProcessTableReader
  platform?: NodeJS.Platform
}

const stamp = (path: string, directory = false): string => {
  const stat = statSync(path)
  if (directory ? !stat.isDirectory() : !stat.isFile()) {
    throw new Error('PERSONAL_LAUNCH_ARTIFACT_INVALID')
  }
  return JSON.stringify(
    directory ? [stat.dev, stat.ino] : [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]
  )
}

// Ordinary configured providers may incur their normal costs; this is not an offline QA issuer.
export function readSessionNativePersonalLaunch(
  cwd: string,
  d: SessionNativePersonalLaunchDependencies
): SessionNativeOfflineLaunch | null {
  try {
    const platform = d.platform ?? process.platform
    if (!['win32', 'darwin'].includes(platform) || !isAbsolute(cwd)) {
      return null
    }
    const selected = d.selection()
    if (!selected || !selected.profileId || !isAbsolute(selected.codexHome)) {
      return null
    }
    const selectionStamp = JSON.stringify(selected)
    const samePath = (a: string, b: string) => {
      const left = resolve(a),
        right = resolve(b)
      return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
    }
    const home = realpathSync.native(selected.codexHome)
    if (lstatSync(selected.codexHome).isSymbolicLink() || !samePath(home, selected.codexHome)) {
      return null
    }
    const homeStamp = stamp(home, true)
    const environment = { ...selected.environment }
    const resolveCommand = () =>
      (d.resolveCommand ?? resolveCodexCommand)({
        platform,
        pathEnv: environment.PATH ?? environment.Path ?? null,
        ...((environment.HOME ?? environment.USERPROFILE)
          ? { homePath: environment.HOME ?? environment.USERPROFILE }
          : {})
      })
    const command = resolveCommand()
    if (!isAbsolute(command)) {
      return null
    }
    const commandPath = realpathSync.native(command)
    const commandStamp = stamp(commandPath)
    const config = join(home, 'config.toml')
    const configStamp = () => {
      try {
        return `${realpathSync.native(config)}:${stamp(config)}`
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return 'absent'
        }
        throw error
      }
    }
    const initialConfig = configStamp()
    const args = [
      '-c',
      'sandbox_mode="read-only"',
      '-c',
      'approval_policy="never"',
      '-c',
      'features.shell_tool=false',
      '-c',
      'features.multi_agent=false',
      ...Object.entries(SESSION_NATIVE_PERSONAL_CONFIG_OVERRIDES).flatMap(([key, value]) => [
        '-c',
        `${key}=${JSON.stringify(value)}`
      ]),
      'app-server'
    ]
    const env = {
      ...environment,
      CODEX_HOME: home,
      ORCA_BACKGROUND_LAUNCH: '1',
      [CODEX_SPAWN_TOKEN_ENV]: randomUUID()
    }
    const spawned =
      platform === 'win32'
        ? resolveSpawn({ program: command, args, cwd, env: { ...process.env, ...env } }, platform)
        : null
    // Resolve npm shims before pinning the actual Windows owner image.
    const ownerImage = realpathSync.native(spawned?.file ?? process.execPath)
    const ownerImageStamp = stamp(ownerImage)
    const scripts = (spawned?.args ?? [])
      .filter((arg) => isAbsolute(arg) && /\.[cm]?js$/i.test(arg))
      .map((path) => ({ path: realpathSync.native(path), stamp: stamp(realpathSync.native(path)) }))
    let retired = false
    let attestationFailure: SessionNativeAttestationFailure | null = null
    const deny = (reason: SessionNativeAttestationFailure): false => {
      attestationFailure = reason
      return false
    }
    let bound: CodexAppServerConnection | undefined
    let child: ReturnType<SessionNativeOfflineLaunch['readChildEvidence']> = null
    let configuration:
      | Awaited<ReturnType<typeof inspectSessionNativePersonalConfiguration>>
      | undefined
    const current = () => {
      if (retired) {
        return false
      }
      try {
        if (
          JSON.stringify(d.selection()) === selectionStamp &&
          samePath(realpathSync.native(home), home) &&
          stamp(home, true) === homeStamp &&
          samePath(realpathSync.native(resolveCommand()), commandPath) &&
          stamp(commandPath) === commandStamp &&
          stamp(ownerImage) === ownerImageStamp &&
          scripts.every((script) => stamp(script.path) === script.stamp) &&
          (!configuration || configuration.current()) &&
          configStamp() === initialConfig &&
          (!bound || !bound.closed)
        ) {
          return true
        }
      } catch {
        // Missing or changed launch facts permanently retire this reservation.
      }
      retired = true
      child = null
      return false
    }
    const readStartTime = d.readStartTime ?? readProcessStartTimeMs
    const verifyEnvironment = async () => {
      if (!current()) {
        return false
      }
      if (bound && child) {
        const time = await readStartTime(child.pid, platform)
        if (!current() || time !== child.creationTimeMs) {
          retired = true
          child = null
          return false
        }
      }
      if (configuration && !(await configuration.verify())) {
        retired = true
        child = null
        return false
      }
      return current()
    }
    return {
      launch: { command, args, cwd, env },
      current,
      verifyEnvironment,
      readThreadConfig: () =>
        current() && bound && configuration ? configuration.overrides : null,
      readChildEvidence: () => (current() ? child : null),
      readAttestationFailure: () => attestationFailure,
      async acceptsConnection(connection) {
        attestationFailure = null
        try {
          if (!current()) {
            return deny('LAUNCH_FACTS_CHANGED')
          }
          if (connection.closed) {
            return deny('CONNECTION_CLOSED')
          }
          if (!connection.pid) {
            return deny('CONNECTION_PID_UNAVAILABLE')
          }
          if (!connection.initializedCodexHome) {
            return deny('INITIALIZED_HOME_UNAVAILABLE')
          }
          if (!samePath(realpathSync.native(connection.initializedCodexHome), home)) {
            return deny('INITIALIZED_HOME_MISMATCH')
          }
          if (bound && bound !== connection) {
            return deny('CONNECTION_ALREADY_BOUND')
          }
          const creationTimeMs = await readStartTime(connection.pid, platform)
          if (!current()) {
            return deny('LAUNCH_FACTS_CHANGED')
          }
          if (connection.closed) {
            return deny('CONNECTION_CLOSED')
          }
          if (!Number.isFinite(creationTimeMs) || !creationTimeMs) {
            return deny('PROCESS_START_TIME_UNAVAILABLE')
          }
          if (platform === 'win32') {
            const row = (await readWindowsProcessIdentityTableFresh()).find(
              (value) => value.pid === connection.pid && value.ppid === process.pid
            )
            const image = await readWindowsProcessImageSnapshot(connection.pid, creationTimeMs)
            if (row?.creationTimeMs !== creationTimeMs) {
              return deny('WINDOWS_PROCESS_IDENTITY_MISMATCH')
            }
            if (image.status !== 'available') {
              return deny('WINDOWS_PROCESS_IMAGE_UNAVAILABLE')
            }
            if (!samePath(image.imagePath, ownerImage)) {
              return deny('WINDOWS_PROCESS_IMAGE_MISMATCH')
            }
          } else {
            const table = await (d.readProcessTable ?? readProcessTable)()
            const row = table.rows.find((value) => value.pid === connection.pid)
            if (row?.ppid !== process.pid) {
              return deny('POSIX_PROCESS_OWNER_MISMATCH')
            }
            if (row.pgid !== connection.pid) {
              return deny('POSIX_PROCESS_GROUP_MISMATCH')
            }
            if (Date.parse(row.startedAt) !== creationTimeMs) {
              return deny('POSIX_PROCESS_START_TIME_MISMATCH')
            }
          }
          if (!current()) {
            return deny('LAUNCH_FACTS_CHANGED')
          }
          if (connection.closed) {
            return deny('CONNECTION_CLOSED')
          }
          if ((await readStartTime(connection.pid, platform)) !== creationTimeMs) {
            return deny('PROCESS_START_TIME_CHANGED')
          }
          const inspected = await inspectSessionNativePersonalConfiguration({
            connection,
            cwd,
            current
          })
          if (!current()) {
            return deny('LAUNCH_FACTS_CHANGED')
          }
          if (connection.closed) {
            return deny('CONNECTION_CLOSED')
          }
          configuration = inspected
          bound = connection
          // On POSIX the owned PID/image is the supervisor; the provider is bound by its sole pipe.
          child = Object.freeze({
            pid: connection.pid,
            creationTimeMs,
            imagePath: ownerImage,
            codexHome: home
          })
          return true
        } catch (error) {
          const message = error instanceof Error ? error.message : null
          const reason = readSessionNativeAttestationFailure(message)
          return deny(
            reason && (reason.startsWith('PERSONAL_CONFIG_') || reason.startsWith('PERSONAL_MCP_'))
              ? reason
              : 'ATTESTATION_QUERY_FAILED'
          )
        }
      }
    }
  } catch {
    return null
  }
}
