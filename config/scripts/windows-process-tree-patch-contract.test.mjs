import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseAllDocuments } from 'yaml'
import { describe, expect, it } from 'vitest'

const projectDir = resolve(import.meta.dirname, '../..')

describe('Windows process-tree patch contract', () => {
  it('adds an opt-in single-handle kernel image snapshot rather than an image table scan', () => {
    const patch = readFileSync(
      join(projectDir, 'config/patches/@vscode__windows-process-tree@0.8.0.patch'),
      'utf8'
    )
    const added = patch
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
      .map((line) => line.slice(1))
      .join('\n')
    expect(added).toContain('getProcessImageSnapshot')
    expect(added).toContain('IMAGEPATH = 8')
    expect(added).toContain('QueryFullProcessImageNameW(')
    expect(added).toContain('GetProcessTimes(hProcess, &creationTime')
    expect(added).not.toMatch(/OpenProcess\([^\n]*PROCESS_VM_READ/)
    expect(added).not.toContain('ReadProcessMemory(')
    // Image lookup must stay out of the every-process walk and its row projection.
    expect(added).not.toMatch(/GetProcessImageSnapshot\(pinfo/)
    expect(added).not.toMatch(/object\.Set\("imagePath"/)
  })

  it('keeps the patch LF-only and hash-synced with the lockfile', () => {
    const patchBytes = readFileSync(
      join(projectDir, 'config/patches/@vscode__windows-process-tree@0.8.0.patch')
    )
    // pnpm hashes patches CRLF-normalized, so CR bytes cannot affect install
    // behavior; keep the file LF-only so the bytes match main and diff clean.
    expect(patchBytes.includes(0x0d)).toBe(false)
    const patchHash = createHash('sha256')
      .update(patchBytes.toString('utf8').replaceAll('\r\n', '\n'))
      .digest('hex')
    const lockfile = parseAllDocuments(readFileSync(join(projectDir, 'pnpm-lock.yaml'), 'utf8'))
      .map((document) => document.toJS())
      .find((document) => document.patchedDependencies)
    expect(lockfile.patchedDependencies['@vscode/windows-process-tree@0.8.0']).toBe(patchHash)
  })
})
