import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, normalize } from 'node:path'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../shared/activity-graph/development-event-to-activity-graph'
import { projectActivityGraphState } from '../shared/project-state/project-state'

/** Read only the explicitly selected local regular file; never follow a redirected path. */
export async function readOfflineContextFile(path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || /(^|[\\/])\.\.([\\/]|$)/.test(path)) {
    throw new Error('Local file required')
  }
  const expected = await lstat(path)
  const resolved = await realpath(path)
  if (normalize(resolved).toLowerCase() !== normalize(path).toLowerCase()) {
    throw new Error('Redirected path denied')
  }
  if (
    !expected.isFile() ||
    expected.isSymbolicLink() ||
    expected.size < 1 ||
    expected.size > 1_048_576
  ) {
    throw new Error('Bounded regular file required')
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat()
    if (
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.size !== expected.size
    ) {
      throw new Error('File changed')
    }
    if ((await realpath(path)) !== resolved) {
      throw new Error('File moved')
    }
    const bytes = Buffer.alloc(actual.size + 1)
    let count = 0
    while (count < bytes.length) {
      signal.throwIfAborted()
      const read = await file.read(bytes, count, bytes.length - count, count)
      if (read.bytesRead === 0) {
        break
      }
      count += read.bytesRead
    }
    signal.throwIfAborted()
    const final = await file.stat()
    const current = await lstat(path)
    if (
      (await realpath(path)) !== resolved ||
      current.ino !== actual.ino ||
      current.dev !== actual.dev ||
      final.mtimeMs !== actual.mtimeMs ||
      final.size !== actual.size ||
      current.isSymbolicLink()
    ) {
      throw new Error('File changed')
    }
    if (count !== actual.size) {
      throw new Error('File changed')
    }
    const content = bytes.subarray(0, count)
    const events: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content))
    if (!Array.isArray(events) || events.length < 1 || events.length > 1000) {
      throw new Error('Bounded event array required')
    }
    let graph = createActivityGraph()
    let projectId: string | undefined
    for (const event of events) {
      signal.throwIfAborted()
      const update = projectDevelopmentEventToGraphUpdates(event)
      if (!update || (projectId !== undefined && update.projectId !== projectId)) {
        throw new Error('One valid Project required')
      }
      projectId = update.projectId
      graph = applyActivityGraphUpdate(graph, update)
    }
    if (!projectId) {
      throw new Error('Project required')
    }
    const snapshot = projectActivityGraphState(graph, projectId)
    if (snapshot.tasks.length < 1 || snapshot.tasks.length > 8) {
      throw new Error('Select an export containing one to eight tasks')
    }
    return { snapshot, sha256: createHash('sha256').update(content).digest('hex') }
  } finally {
    await file.close()
  }
}
