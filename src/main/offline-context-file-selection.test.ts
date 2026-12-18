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

  it.each([
    { taskId: 'task-2' },
    { eventType: 'task.completed' },
    { actor: { type: 'human', id: 'other' } },
    { payload: { title: 'Changed title' } },
    { source: 'other' },
    { occurredAt: '2026-11-26T08:00:00.000Z' },
    { eventId: ' event-1 ', taskId: 'task-2' }
  ])('rejects the entire file if an event ID is reused with changed content %o', async (patch) => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-'))
    try {
      const path = join(directory, 'events.json')
      await writeFile(path, JSON.stringify([event(), { ...event(), ...patch }]))
      await expect(readOfflineContextFile(path, new AbortController().signal)).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps the exact file digest while accepting equivalent retries with reordered keys', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-'))
    try {
      const path = join(directory, 'events.json')
      const retry = { ...event(), actor: { id: 'owner', type: 'human' } }
      const json = JSON.stringify([event(), { ...event(), eventId: 'event-2' }, retry])
      await writeFile(path, json)
      const result = await readOfflineContextFile(path, new AbortController().signal)
      expect(result.sha256).toBe(createHash('sha256').update(json).digest('hex'))
      expect(result.snapshot.tasks).toMatchObject([
        { taskId: 'task-1', evidenceRefs: ['event-1', 'event-2'] }
      ])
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
