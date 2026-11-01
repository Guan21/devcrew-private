import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, win32 } from 'node:path'
import { createCommandRunner, workerLockDirectory } from './devcrew-local-codex-runtime.mjs'
import { verifyBootstrap } from './devcrew-local-codex-bootstrap.mjs'

const xml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

export function startupDefinition({ root, node, sha, sid }) {
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    !/^S-1-(?:\d+-)+\d+$/.test(sid) ||
    [root, node].some(
      (path) =>
        typeof path !== 'string' ||
        !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(path) ||
        !win32.isAbsolute(path) ||
        [...path].some((char) => char === '"' || char.charCodeAt(0) < 32) ||
        /[\\/]$/.test(path)
    )
  ) {
    throw new Error('Invalid pinned Windows startup identity')
  }
  const name = `DevCrew-Local-Codex-${createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16)}`
  const args = `"${win32.join(root, 'config/scripts/devcrew-local-codex-bootstrap.mjs')}" --foreground --expected-sha ${sha}`
  const document = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>DevCrew Owner-authorized local queue; pinned ${sha}; no merge or deployment</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(sid)}</UserId><Delay>PT30S</Delay></LogonTrigger></Triggers>
  <Principals><Principal id="Owner"><UserId>${xml(sid)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>false</AllowHardTerminate><StartWhenAvailable>true</StartWhenAvailable><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>
  <Actions Context="Owner"><Exec><Command>${xml(node)}</Command><Arguments>${xml(args)}</Arguments><WorkingDirectory>${xml(root)}</WorkingDirectory></Exec></Actions>
</Task>
`
  return { name, document, node, root, args, sid }
}

export function verifyStartupReadback(document, expected) {
  for (const [tag, value] of [
    ['Command', expected.node],
    ['Arguments', expected.args],
    ['WorkingDirectory', expected.root],
    ['LogonType', 'InteractiveToken'],
    ['RunLevel', 'LeastPrivilege']
  ]) {
    const matches = [...document.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))]
    if (matches.length !== 1 || matches[0][1] !== xml(value)) {
      throw new Error('Startup readback mismatch')
    }
  }
  const users = [...document.matchAll(/<UserId>([^<]*)<\/UserId>/g)]
  if (
    users.length !== 2 ||
    users.some((match) => match[1] !== expected.sid) ||
    [...document.matchAll(/<Exec(?:\s|>)/g)].length !== 1 ||
    [...document.matchAll(/<LogonTrigger(?:\s|>)/g)].length !== 1
  ) {
    throw new Error('Startup identity mismatch')
  }
}

export async function installStartup(root, command, platform = process.platform) {
  if (platform !== 'win32') {
    throw new Error('User-logon startup requires native Windows')
  }
  const sha = (await command('git', ['rev-parse', 'HEAD'])).trim()
  if ((await command('git', ['status', '--porcelain'])).trim()) {
    throw new Error('Startup requires a clean dedicated worktree')
  }
  // Resolve the executing user's SID without PowerShell, elevation or a stored password.
  const identity = await command('whoami', ['/user', '/fo', 'csv', '/nh'])
  const sid = identity.match(/S-1-(?:\d+-)+\d+/)?.[0]
  const definition = startupDefinition({ root, node: process.execPath, sha, sid })
  const home = await workerLockDirectory(root, command)
  return registerStartup(home, definition, command)
}

export async function registerStartup(home, definition, command) {
  mkdirSync(home, { recursive: true })
  const file = join(home, 'startup.xml')
  const old = lstatSync(file, { throwIfNoEntry: false })
  if (
    old &&
    (!old.isFile() ||
      old.isSymbolicLink() ||
      readFileSync(file, 'utf16le') !== `\ufeff${definition.document}`)
  ) {
    throw new Error('Existing startup definition differs; preserve it for explicit upgrade')
  }
  if (!old) {
    writeFileSync(file, `\ufeff${definition.document}`, {
      flag: 'wx',
      mode: 0o600,
      encoding: 'utf16le'
    })
  }
  // No /F: an existing scheduler entry is never replaced, even if a response was lost.
  await command('schtasks', ['/Create', '/TN', definition.name, '/XML', file])
  verifyStartupReadback(
    await command('schtasks', ['/Query', '/TN', definition.name, '/XML']),
    definition
  )
  return definition.name
}

async function main() {
  if (process.argv.slice(2).join(',') !== '--install') {
    throw new Error('Use --install')
  }
  const root = resolve(process.cwd())
  const command = await createCommandRunner(root)
  if (resolve((await command('git', ['rev-parse', '--show-toplevel'])).trim()) !== root) {
    throw new Error('Start in the dedicated primary worktree')
  }
  await verifyBootstrap(root, command)
  const name = await installStartup(root, command)
  console.log(`Registered ${name}. Native launch and logon verification are still required.`)
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    console.error(`[devcrew-startup] ${String(error)}`)
    process.exitCode = 1
  })
}
