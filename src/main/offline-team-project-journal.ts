import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../shared/activity-graph/activity-graph-reducer'
import type { ActivityGraph } from '../shared/activity-graph/activity-graph'
import { projectDevelopmentEventToGraphUpdates } from '../shared/activity-graph/development-event-to-activity-graph'
import {
  assertDevelopmentEvent,
  parseDevelopmentEvent,
  type DevelopmentEvent
} from '../shared/development-event-schema'
import { projectActivityGraphState } from '../shared/project-state/project-state'

import {
  prepareOfflineTeamMembership,
  type ReadMembership
} from './offline-team-project-membership'

type JournalRow = { sequence: number; event_json: string }
type StoredRequest = JournalRow & { request_json: string }
type PublishResult =
  | { status: 'accepted' | 'duplicate'; sequence: number; event: DevelopmentEvent }
  | { status: 'denied' | 'invalid' | 'request_conflict' }

const batchSize = 100

const isCursor = (value: number) => Number.isSafeInteger(value) && value >= 0

function readRow(row: JournalRow) {
  return { sequence: row.sequence, event: assertDevelopmentEvent(JSON.parse(row.event_json)) }
}

function applyEvent(graph: ActivityGraph, event: DevelopmentEvent, projectId: string) {
  const update = projectDevelopmentEventToGraphUpdates(event)
  if (!update || update.projectId !== projectId) {
    throw new Error('Project event journal contains an invalid entry')
  }
  return applyActivityGraphUpdate(graph, update)
}

/** A private, explicitly opened journal for offline coordination. The host owns membership checks. */
export function openOfflineTeamProjectJournal(filePath: string) {
  if (!isAbsolute(filePath) || /^[\\/]{2}/.test(filePath)) {
    throw new Error('A private local journal path is required')
  }
  const database = new DatabaseSync(filePath)
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS team_project_events (
        project_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request_json TEXT NOT NULL,
        event_json TEXT NOT NULL,
        PRIMARY KEY (project_id, sequence),
        UNIQUE (project_id, actor_id, client_id, request_id)
      ) STRICT;
    `)
    const lifetime = new AbortController()
    const memberships = prepareOfflineTeamMembership(database, lifetime.signal)
    const findRequest = database.prepare(`
      SELECT sequence, event_json, request_json FROM team_project_events
      WHERE project_id = ? AND actor_id = ? AND client_id = ? AND request_id = ?
    `)
    const nextSequence = database.prepare(`
      SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM team_project_events WHERE project_id = ?
    `)
    // A cursor from a longer journal would silently skip new events after a restore.
    const cursorAhead = (projectId: string, cursor: number) =>
      cursor > 0 && cursor >= Number(nextSequence.get(projectId)?.sequence)
    const insert = database.prepare(`
      INSERT INTO team_project_events
      (project_id, sequence, actor_id, client_id, request_id, request_json, event_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const readBatch = database.prepare(`
      SELECT sequence, event_json FROM team_project_events
      WHERE project_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
    `)
    const readAll = database.prepare(`
      SELECT sequence, event_json FROM team_project_events WHERE project_id = ? ORDER BY sequence
    `)

    function page(projectId: string, afterSequence: number) {
      const rows = readBatch.all(projectId, afterSequence, batchSize + 1) as JournalRow[]
      const entries = rows.slice(0, batchSize).map(readRow)
      return {
        entries,
        cursor: entries.at(-1)?.sequence ?? afterSequence,
        hasMore: rows.length > batchSize
      }
    }

    function readGraph(projectId: string) {
      const rows = readAll.all(projectId) as JournalRow[]
      const graph = rows.reduce(
        (current, row) => applyEvent(current, readRow(row).event, projectId),
        createActivityGraph()
      )
      return { graph, cursor: rows.at(-1)?.sequence ?? 0 }
    }

    async function* stream(
      projectId: string,
      cursor: number,
      binding: { signal: AbortSignal; isCurrent: () => boolean }
    ) {
      while (!binding.signal.aborted) {
        if (!binding.isCurrent()) {
          yield { type: 'retired' } as const
          return
        }
        const batch = page(projectId, cursor)
        if (batch.entries.length) {
          cursor = batch.cursor
          yield { type: 'events', ...batch } as const
          if (batch.hasMore) {
            continue
          }
        }
        await wait(250, undefined, { signal: binding.signal }).catch((error) => {
          if (!binding.signal.aborted) {
            throw error
          }
        })
      }
    }

    const clientMethods = {
      connect(readMembership: ReadMembership) {
        const authorize: ReadMembership = (projectId) => {
          const membership = readMembership(projectId)
          return membership?.projectId === projectId && membership.actorId && membership.clientId
            ? membership
            : undefined
        }

        const bind = (projectId: string, disconnected: AbortSignal) => {
          const member = authorize(projectId)
          const signal = AbortSignal.any([disconnected, lifetime.signal])
          if (!member || signal.aborted) {
            return null
          }
          return {
            signal,
            isCurrent: () => {
              const current = signal.aborted ? undefined : authorize(projectId)
              return current?.actorId === member.actorId && current.clientId === member.clientId
            }
          }
        }

        return {
          publish(projectId: string, request: unknown): PublishResult {
            const member = authorize(projectId)
            if (!member?.canPublish) {
              return { status: 'denied' }
            }
            const parsed = parseDevelopmentEvent(request)
            if (!parsed.ok) {
              return { status: 'invalid' }
            }
            const event = parsed.value
            // Pilot permits direct human task observations. Free-form payloads and run data stay local.
            if (
              event.projectId !== projectId ||
              event.actor.type !== 'human' ||
              event.actor.id !== member.actorId ||
              !event.actor.id.isWellFormed() ||
              !event.taskId?.isWellFormed() ||
              !event.projectId.isWellFormed() ||
              (event.eventType !== 'task.started' && event.eventType !== 'task.completed') ||
              Object.keys(event.payload).length !== 0
            ) {
              return { status: 'invalid' }
            }
            const observed: DevelopmentEvent = {
              version: event.version,
              eventId: event.eventId,
              eventType: event.eventType,
              occurredAt: event.occurredAt,
              projectId,
              taskId: event.taskId,
              actor: { type: 'human', id: member.actorId },
              source: 'offline-team-journal',
              payload: {}
            }
            const requestJson = JSON.stringify(observed)
            database.exec('BEGIN IMMEDIATE')
            try {
              const current = authorize(projectId)
              if (
                !current?.canPublish ||
                current.actorId !== member.actorId ||
                current.clientId !== member.clientId
              ) {
                database.exec('ROLLBACK')
                return { status: 'denied' }
              }
              const requestKey = [member.actorId, member.clientId, event.eventId] as const
              const old = findRequest.get(projectId, ...requestKey) as StoredRequest | undefined
              let result: PublishResult
              if (old) {
                result =
                  old.request_json === requestJson
                    ? { status: 'duplicate', ...readRow(old) }
                    : { status: 'request_conflict' }
              } else {
                const sequence = Number(nextSequence.get(projectId)?.sequence)
                if (!Number.isSafeInteger(sequence)) {
                  throw new Error('Project event sequence exhausted')
                }
                const record = { ...observed, eventId: randomUUID() }
                insert.run(projectId, sequence, ...requestKey, requestJson, JSON.stringify(record))
                result = { status: 'accepted', sequence, event: record }
              }
              database.exec('COMMIT')
              return result
            } catch (error) {
              database.exec('ROLLBACK')
              throw error
            }
          },

          pull(projectId: string, afterSequence: number) {
            return authorize(projectId) &&
              isCursor(afterSequence) &&
              !cursorAhead(projectId, afterSequence)
              ? page(projectId, afterSequence)
              : null
          },

          subscribe(projectId: string, afterSequence: number, disconnected: AbortSignal) {
            const binding = isCursor(afterSequence) ? bind(projectId, disconnected) : null
            if (binding && cursorAhead(projectId, afterSequence)) {
              return 'cursor_ahead' as const
            }
            return binding && Object.assign(stream(projectId, afterSequence, binding), binding)
          },

          subscribeMap(projectId: string, disconnected: AbortSignal) {
            const binding = bind(projectId, disconnected)
            if (!binding) {
              return null
            }
            const updates = (async function* () {
              if (binding.signal.aborted) {
                return
              }
              if (!binding.isCurrent()) {
                yield { type: 'retired' } as const
                return
              }
              let { graph, cursor } = readGraph(projectId)
              const snapshot = () => ({
                type: 'map' as const,
                cursor,
                snapshot: projectActivityGraphState(graph, projectId)
              })
              yield snapshot()
              for await (const batch of stream(projectId, cursor, binding)) {
                if (binding.signal.aborted) {
                  return
                }
                if (batch.type === 'retired' || !binding.isCurrent()) {
                  yield { type: 'retired' } as const
                  return
                }
                for (const { event } of batch.entries) {
                  graph = applyEvent(graph, event, projectId)
                }
                cursor = batch.cursor
                yield snapshot()
              }
            })()
            return Object.assign(updates, binding)
          },

          readMap(projectId: string) {
            if (!authorize(projectId)) {
              return null
            }
            const { graph, cursor } = readGraph(projectId)
            return { cursor, snapshot: projectActivityGraphState(graph, projectId) }
          }
        }
      }
    }

    return {
      ...clientMethods,
      setMembership: memberships.set,
      connectMember(...args: Parameters<typeof memberships.bind>) {
        const bound = memberships.bind(...args)
        return bound && clientMethods.connect(bound)
      },
      close: () => {
        lifetime.abort()
        database.close()
      }
    }
  } catch (error) {
    database.close()
    throw error
  }
}

export type OfflineTeamProjectClient = ReturnType<
  ReturnType<typeof openOfflineTeamProjectJournal>['connect']
>
