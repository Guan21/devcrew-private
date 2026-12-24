import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'

// Diagnostic hints only. Never use a command line to authorize a process action.
function role(command) {
  if (!command || typeof command !== 'string') {
    return 'unknown'
  }
  const kind = /(?:^|[\s"])--type=([^"\s]+)/.exec(command)?.[1]
  switch (kind) {
    case 'crashpad-handler':
      return 'crashpad'
    case 'utility':
      return 'utility'
    case 'renderer':
      return 'renderer'
    case 'gpu-process':
      return 'gpu'
  }
  if (/\bdaemon-entry\.(?:c?js|mjs)\b/i.test(command) && command.includes('--pid-record')) {
    return 'daemon'
  }
  if (/[\\/]out[\\/]cli[\\/]index\.js\b/i.test(command)) {
    return 'cli'
  }
  if (/parcel-watcher-process|parcel-watcher-entry/i.test(command)) {
    return 'watcher'
  }
  if (/session-scanner/i.test(command)) {
    return 'scanner'
  }
  if (/plugin-host-entry/.test(command)) {
    return 'plugin'
  }
  if (/--user-data-dir=/.test(command)) {
    return 'profile'
  }
  return 'unknown'
}

export function createRoleSampler(reader, exe, relocated) {
  let initial
  let beforeUninstall
  return async (stage) => {
    if (stage === 'beforeUninstall') {
      beforeUninstall = undefined
    }
    try {
      if (
        !reader.isWindowsProcessTableAvailable() ||
        !reader.isWindowsProcessStartTimeAvailable()
      ) {
        return { status: 'unavailable' }
      }
      const table = await reader.readWindowsProcessTableFresh()
      if (!table.some((row) => row.pid === process.pid)) {
        return { status: 'unavailable' }
      }
      const rows = table.filter((row) => row.name.toLowerCase() === 'devcrew beta.exe')
      if (rows.length > 32) {
        return { status: 'unavailable' }
      }
      const summary = {
        status: 'observed',
        installed: [],
        relocated: [],
        unverified: 0,
        matchedInitial: 0
      }
      const current = new Set()
      const daemons = new Set()
      for (const row of rows) {
        const image = await reader.readWindowsProcessImageSnapshot(row.pid, row.creationTimeMs)
        if (
          image.status !== 'available' ||
          !Number.isSafeInteger(row.creationTimeMs) ||
          image.pid !== row.pid ||
          image.creationTimeMs !== row.creationTimeMs
        ) {
          summary.unverified++
          continue
        }
        if (relative(exe, image.imagePath) === '') {
          const identity = `${row.pid}:${row.creationTimeMs}`
          current.add(identity)
          if (initial?.has(identity)) {
            summary.matchedInitial++
          }
          summary.installed.push(role(row.command))
        } else if (relative(relocated, image.imagePath) === '') {
          const kind = role(row.command)
          summary.relocated.push(kind)
          if (kind === 'daemon') {
            daemons.add(`${row.pid}:${row.creationTimeMs}`)
          }
        }
      }
      if (
        stage === 'beforeUninstall' &&
        !summary.unverified &&
        daemons.size === 1 &&
        summary.relocated.length === 1
      ) {
        beforeUninstall = [...daemons][0]
      }
      if (stage === 'afterRemoval') {
        summary.relocatedIdentity =
          !beforeUninstall || summary.unverified
            ? 'unverifiable'
            : daemons.has(beforeUninstall)
              ? 'same'
              : summary.relocated.length === 0
                ? 'not-observed'
                : daemons.size === 1 && summary.relocated.length === 1
                  ? 'different'
                  : 'unverifiable'
      }
      initial ??= current
      return summary
    } catch {
      return { status: 'unavailable' }
    }
  }
}

// Invoked only in the two existing synthetic, isolated Windows verification programs.
export function expectedBetaVersion(commit) {
  if (commit === '3b3bda5e7595cdf476827fa9e67b7a2f4689fda3') {
    return '1.4.197-beta.4'
  }
  if (commit === 'fcde2e9992e30ecc23153cc8a7558750d7ba36e5') {
    return '1.4.197-beta.3'
  }
  if (commit === 'd3f716574c6014a8d81b3c24cc1e72dd40281270') {
    return '1.4.197-beta.2'
  }
  if (commit === 'e3e22d3a33958686e3d5fc03f800484f1a7367bb') {
    return '1.4.197-beta.5'
  }
  return commit === 'bcd5676791bb1c52bc2209c1c7e04c7511756168' ? '1.4.197-beta.1' : '1.4.197-beta.6'
}

export function candidateSampler(dist, executable) {
  const env = process.env
  if (
    process.platform !== 'win32' ||
    env.DEVCREW_ROLE_DIAGNOSTIC !== '1' ||
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
    env.GITHUB_REF !== 'refs/heads/ci/devcrew-internal-beta-20261216' ||
    env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
    env.ORCA_BACKGROUND_LAUNCH !== '1' ||
    !env.LOCALAPPDATA ||
    !env.RUNNER_TEMP
  ) {
    return null
  }
  try {
    if (
      relative(
        join(
          realpathSync.native(env.RUNNER_TEMP),
          'devcrew-installed-candidate',
          'DevCrew Beta.exe'
        ),
        executable
      ) !== ''
    ) {
      return null
    }
    const reader = createRequire(import.meta.url)(
      join(dist, 'win-unpacked', 'resources', 'process-snapshot.cjs')
    )
    return createRoleSampler(
      reader,
      executable,
      join(
        realpathSync.native(env.LOCALAPPDATA),
        'DevCrew Beta',
        'daemon-host',
        expectedBetaVersion(env.ORCA_BUILD_COMMIT),
        'DevCrew Beta.exe'
      )
    )
  } catch {
    return async () => ({ status: 'unavailable' })
  }
}
