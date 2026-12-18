#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

if (!['win32', 'darwin'].includes(process.platform)) {
  throw new Error(`Session root smoke is unavailable on ${process.platform}`)
}
const project = resolve(import.meta.dirname, '../..')
const addon = process.argv[2]
  ? resolve(process.argv[2])
  : join(
      project,
      'native/session-project-root/.build',
      `${process.platform}-${process.arch}`,
      'session-project-root.node'
    )
if (!process.argv[3]) {
  throw new Error('Supply addon path and a fresh evidence directory')
}
const evidence = resolve(process.argv[3])
const smoke = process.platform === 'win32' ? 'smoke.cjs' : 'smoke-posix.cjs'
execFileSync(
  process.execPath,
  [join(project, 'native/session-project-root', smoke), addon, evidence],
  {
    cwd: project,
    stdio: 'inherit',
    windowsHide: true
  }
)
