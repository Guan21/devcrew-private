#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function buildSessionProjectRoot({ platform = process.platform, arch = process.arch } = {}) {
  if (!['win32', 'darwin'].includes(platform)) {
    return
  }
  if (
    platform !== process.platform ||
    !['x64', 'arm64'].includes(arch) ||
    (platform === 'win32' && arch !== 'x64')
  ) {
    throw new Error(
      `Unsupported session root build target ${platform}-${arch} on ${process.platform}`
    )
  }
  const project = resolve(import.meta.dirname, '../..')
  const source = join(project, 'native/session-project-root')
  const output = join(source, '.build', `${platform}-${arch}`)
  mkdirSync(output, { recursive: true })
  const scratch = process.env.ORCA_SESSION_ROOT_BUILD_DIR
  if (scratch && !isAbsolute(scratch)) {
    throw new Error('ORCA_SESSION_ROOT_BUILD_DIR must be an absolute build-only directory')
  }
  if (scratch) {
    mkdirSync(scratch, { recursive: true })
  }
  // Preserve each compiler attempt while avoiding MSBuild's long intermediate paths.
  const buildDirectory = scratch
    ? mkdtempSync(join(scratch, `session-root-${platform}-${arch}-`))
    : output
  for (const file of ['binding.gyp', 'session-project-root.cc', 'session-project-root-posix.cc']) {
    copyFileSync(join(source, file), join(buildDirectory, file))
  }
  const require = createRequire(import.meta.url)
  const rebuildRequire = createRequire(require.resolve('@electron/rebuild'))
  const gyp = rebuildRequire.resolve('node-gyp/bin/node-gyp.js')
  const version = JSON.parse(
    readFileSync(join(project, 'node_modules/electron/package.json'), 'utf8')
  ).version
  execFileSync(
    process.execPath,
    [
      gyp,
      'rebuild',
      `--directory=${buildDirectory}`,
      `--target=${version}`,
      `--arch=${arch}`,
      '--dist-url=https://electronjs.org/headers'
    ],
    {
      cwd: project,
      stdio: 'inherit',
      windowsHide: true
    }
  )
  copyFileSync(
    join(buildDirectory, 'build/Release/session-project-root.node'),
    join(output, 'session-project-root.node')
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const value = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1]
  buildSessionProjectRoot({ platform: value('platform'), arch: value('arch') })
}
