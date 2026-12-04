import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const projectDir = resolve(import.meta.dirname, '..', '..')
const dependencyDir = dirname(require.resolve('node-pty/package.json'))
const patch = readFileSync(join(projectDir, 'config/patches/node-pty@1.1.0.patch'), 'utf8')

// Exercise the checked-in patch before installing it into an isolated dependency tree.
export function readPatchedNodePtySource(file) {
  let source = readFileSync(join(dependencyDir, file), 'utf8').replaceAll('\r\n', '\n')
  const section = patch.split(`diff --git a/${file} b/${file}\n`)[1]?.split('\ndiff --git ')[0]
  if (!section) {
    return source
  }
  for (const hunk of section.split(/^@@[^\n]*\n/m).slice(1)) {
    const lines = hunk.split('\n').filter((line) => /^[ +-]/.test(line))
    const before = lines
      .filter((line) => line[0] !== '+')
      .map((line) => line.slice(1))
      .join('\n')
    const after = lines
      .filter((line) => line[0] !== '-')
      .map((line) => line.slice(1))
      .join('\n')
    if (source.includes(after)) {
      continue
    }
    if (!source.includes(before)) {
      throw new Error(`Missing node-pty patch context: ${file}`)
    }
    source = source.replace(before, after)
  }
  if (/^-.*\n\\ No newline at end of file/m.test(section) && !source.endsWith('\n')) {
    source += '\n'
  }
  return source
}

export function readPristineNodePtySource(file) {
  let source = readPatchedNodePtySource(file)
  const section = patch.split(`diff --git a/${file} b/${file}\n`)[1]?.split('\ndiff --git ')[0]
  for (const hunk of (section?.split(/^@@[^\n]*\n/m).slice(1) ?? []).toReversed()) {
    const lines = hunk.split('\n').filter((line) => /^[ +-]/.test(line))
    const before = lines
      .filter((line) => line[0] !== '+')
      .map((line) => line.slice(1))
      .join('\n')
    const after = lines
      .filter((line) => line[0] !== '-')
      .map((line) => line.slice(1))
      .join('\n')
    if (!source.includes(after)) {
      throw new Error(`Missing reverse node-pty patch context: ${file}`)
    }
    source = source.replace(after, before)
  }
  if (/^-.*\n\\ No newline at end of file/m.test(section ?? '') && source.endsWith('\n')) {
    source = source.slice(0, -1)
  }
  return source
}
