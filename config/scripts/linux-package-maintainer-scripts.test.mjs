import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '../../src/shared/child-process/run-process'

const read = (action) =>
  readFileSync(
    new URL(`../../resources/linux/packaging/after-${action}.sh`, import.meta.url),
    'utf8'
  )
const bash =
  process.platform === 'win32'
    ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
    : '/bin/bash'
const shim = '/opt/DevCrew/resources/bin/orca-ide'
const sandbox = '/opt/DevCrew/chrome-sandbox'
const link = '/usr/bin/orca-ide'

// Simulate package metadata and record commands without touching the host's files.
async function commands(
  action,
  { target = '', unsafe = '', metadata = '0 755 1', symlink = '', arg = '' } = {}
) {
  const result = await runProcess({
    program: bash,
    args: ['--noprofile', '--norc', '-s', '--', arg],
    env: { ...process.env, CLI_TARGET: target, unsafe, metadata, symlink },
    input: `
function [ {
  if [[ "$1" = "!" ]]; then shift; ! [ "$@"; return; fi
  case "$1" in
    -L) [[ "$2" = "$symlink" || ("$2" = "${link}" && "$CLI_TARGET" != regular && -n "$CLI_TARGET") ]]; return ;;
    -e) [[ "$2" != "${link}" || "$CLI_TARGET" = regular ]]; return ;;
    -f|-x) [[ "$2" = "${shim}" || "$2" = "${sandbox}" ]]; return ;;
    -d) [[ "$2" != "${shim}" && "$2" != "${sandbox}" ]]; return ;;
  esac
  builtin [ "$@"
}
stat() { if [[ "\${!#}" = "$unsafe" ]]; then echo "$metadata"; else echo '0 755 1'; fi; }
readlink() { if [[ "\${!#}" = "${link}" ]]; then echo "$CLI_TARGET"; else echo "\${!#}"; fi; }
chmod() { echo chmod "$@"; }
ln() { echo ln "$@"; }
rm() { echo rm "$@"; }
${read(action)}
`
  })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout.trim()
}

describe('Linux package maintainer scripts', () => {
  it('keeps upgrades from removing the installed CLI', () => {
    const script = read('remove')
    const unlinkStart = script.indexOf('link="/usr/bin/orca-ide"')
    const upgradeGuard = script.slice(0, unlinkStart)
    expect(unlinkStart).toBeGreaterThan(-1)
    expect(upgradeGuard).toContain('case "${1-}" in')
    expect(upgradeGuard).toContain('0 | remove | purge) ;;')
    expect(upgradeGuard).toContain('*) exit 0 ;;')
  })

  it('targets the exact packaged DevCrew launcher on install and removal', () => {
    expect(read('install')).toContain('/opt/DevCrew')
    expect(read('remove')).toContain(shim)
  })

  describe.skipIf(!existsSync(bash))('package lifecycle', () => {
    it('registers the DevCrew launcher and repairs the bundled sandbox on a fresh install', async () => {
      expect(await commands('install')).toBe(`chmod 4755 ${sandbox}\nln -sfn -- ${shim} ${link}`)
    })
    it('migrates legacy links and preserves the launcher on upgrade', async () => {
      for (const dir of ['Orca', 'orca-ide', 'orca', 'DevCrew']) {
        const target = `/opt/${dir}/resources/bin/orca-ide`
        expect(await commands('install', { target })).toContain(`ln -sfn -- ${shim} ${link}`)
        expect(await commands('remove', { target, arg: 'upgrade' })).toBe('')
        expect(await commands('remove', { target, arg: 'remove' })).toBe(`rm -f ${link}`)
      }
    })
    it('leaves unrelated files and symlinks alone even inside historical install roots', async () => {
      for (const target of ['regular', '/custom/cli', '/opt/Orca/other', '/opt/DevCrew/other']) {
        expect(await commands('install', { target })).not.toContain('ln ')
        expect(await commands('remove', { target, arg: 'purge' })).toBe('')
      }
    })
    it('does not elevate untrusted files or register redirected launchers', async () => {
      for (const metadata of ['1000 755 1', '0 775 1', '0 755 2']) {
        expect(await commands('install', { unsafe: sandbox, metadata })).not.toContain('chmod')
      }
      expect(await commands('install', { symlink: sandbox })).not.toContain('chmod')
      expect(await commands('install', { symlink: '/opt/DevCrew' })).toBe('')
      expect(await commands('install', { unsafe: '/opt/DevCrew', metadata: '0 777 2' })).toBe('')
      expect(await commands('install', { symlink: shim })).not.toContain('ln ')
    })
  })
})
