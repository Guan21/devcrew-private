import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { readOfflineContextFile } from './offline-context-file-selection'

function event(projectId = 'project-a') {
  return {
    version: 1,
    eventId: 'event-1',
    eventType: 'task.started',
    occurredAt: '2026-11-25T08:00:00.000Z',
    projectId,
    taskId: 'task-1',
    actor: { type: 'human', id: 'owner' },
    source: 'manual-import',
    payload: { title: 'Review changes' }
  }
}

describe('selected offline Context event file', () => {
  it('pins the exact selected bytes and projects a single scoped task', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-'))
    try {
      const path = join(directory, 'events.json')
      const json = JSON.stringify([event()])
      await writeFile(path, json)
      const result = await readOfflineContextFile(path, new AbortController().signal)
      expect(result.sha256).toBe(createHash('sha256').update(json).digest('hex'))
      expect(result.snapshot.tasks.map((task) => task.taskId)).toEqual(['task-1'])
      expect(result.snapshot.projectId).toBe('project-a')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('rejects mixed Projects, malformed input, oversized files and revoked reads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-'))
    try {
      const path = join(directory, 'events.json')
      for (const bytes of [
        JSON.stringify([event(), { ...event('project-b'), eventId: 'event-2' }]),
        '{}',
        '[{}]',
        'x'.repeat(1_048_577)
      ]) {
        await writeFile(path, bytes)
        await expect(readOfflineContextFile(path, new AbortController().signal)).rejects.toThrow()
      }
      await writeFile(path, JSON.stringify([event()]))
      const aborted = new AbortController()
      aborted.abort()
      await expect(readOfflineContextFile(path, aborted.signal)).rejects.toThrow()
      await expect(
        readOfflineContextFile(directory, new AbortController().signal)
      ).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it.runIf(process.platform !== 'win32')('rejects symlink sources', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-'))
    try {
      const path = join(directory, 'events.json')
      const link = join(directory, 'link.json')
      await writeFile(path, JSON.stringify([event()]))
      await symlink(path, link)
      await expect(readOfflineContextFile(link, new AbortController().signal)).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
