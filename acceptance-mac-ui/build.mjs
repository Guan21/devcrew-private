import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'macOS' || process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1') {
  throw new Error('Compilation is restricted to explicitly enabled disposable macOS Actions runners')
}
const root = dirname(fileURLToPath(import.meta.url))
const args = ['-fobjc-arc', '-fblocks', '-O2', '-Wall', '-framework', 'Foundation', '-framework', 'ApplicationServices', '-lproc', join(root, 'NativeHelper.m'), '-o', join(root, 'native-helper')]
const result = spawnSync('/usr/bin/clang', args, { encoding: 'utf8', timeout: 120000, shell: false })
writeFileSync(join(root, 'build-result.json'), JSON.stringify({ command: '/usr/bin/clang', args, status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, error: result.error?.message, completedAt: new Date().toISOString() }, null, 2))
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
if (result.error || result.status !== 0) process.exitCode = 1
