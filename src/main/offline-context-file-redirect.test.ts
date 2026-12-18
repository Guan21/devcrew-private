import { expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { readOfflineContextFile } from './offline-context-file-selection'

const files = vi.hoisted(() => ({
  realpath: vi.fn(async () => 'C:/CASE/events.json'),
  open: vi.fn(),
  lstat: vi.fn(async () => ({ isFile: () => true, isSymbolicLink: () => false, size: 2 }))
}))
vi.mock('node:fs/promises', () => files)

it('denies a case-only redirected input before acquiring a file handle', async () => {
  const selected = resolve('case/events.json')
  files.realpath.mockResolvedValue(selected.toUpperCase())
  await expect(readOfflineContextFile(selected, new AbortController().signal)).rejects.toThrow(
    'Redirected path denied'
  )
  expect(files.open).not.toHaveBeenCalled()
})
