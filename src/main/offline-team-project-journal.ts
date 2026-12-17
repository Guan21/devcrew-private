import { prepareLanOwnershipJournal } from './lan-team/ownership-journal'
import { compareDottedVersions } from './orcad/native-host-abi'
import { hardenSqliteDatabaseFiles } from './sqlite/harden-database-files'
import { createTeamDeviceRegistry } from './offline-team-project-device'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { createActivityGraph } from '../shared/activity-graph/activity-graph-reducer'
import { prepareLanDependencyJournal } from './lan-team/dependency-journal'
import { prepareLanOverlapAudit } from './lan-team/overlap-audit'
import { prepareTeamAccessAudit } from './offline-team-project-access-audit'
import type { ProjectPrincipal, TeamRole } from './offline-team-project-membership'
import { applyTeamEvent, readRow, type JournalRow } from './offline-team-project-projection'
import { prepareTeamActions } from './offline-team-project-actions'
import { prepareTeamObservations } from './team-observation-journal'
import { projectActivityGraphState } from '../shared/project-state/project-state'

import {
  prepareOfflineTeamMembership,
  type ReadMembership
} from './offline-team-project-membership'

const batchSize = 100

const isCursor = (value: number) => Number.isSafeInteger(value) && value >= 0

/** A private, explicitly opened journal for offline coordination. The host owns membership checks. */
export function openOfflineTeamProjectJournal(filePath: string) {
  if (!isAbsolute(filePath) || /^[\\/]{2}/.test(filePath)) {
    throw new Error('A private local journal path is required')
  }
  const database = new DatabaseSync(filePath)
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    // Keep existing journals in their original mode. Older SQLite builds may lack the WAL-reset fix.
    const fresh = database.prepare('PRAGMA page_count').get()?.page_count === 0
    if (fresh) {
      const version = database.prepare('SELECT sqlite_version() AS version').get()?.version
      if (typeof version === 'string' && compareDottedVersions(version, '3.51.3') >= 0) {
        database.exec('PRAGMA journal_mode = WAL')
      }
    }
    database.exec(`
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
      CREATE UNIQUE INDEX IF NOT EXISTS team_project_committed_id
        ON team_project_events (project_id, json_extract(event_json,'$.eventId'));
    `)
    if (fresh) {
      hardenSqliteDatabaseFiles(filePath)
    }
    const lifetime = new AbortController()
    const memberships = prepareOfflineTeamMembership(database, lifetime.signal)
    const devices = createTeamDeviceRegistry(database)
    const access = prepareTeamAccessAudit(database, memberships)
    const overlap = prepareLanOverlapAudit(database, memberships)
    const dependencies = prepareLanDependencyJournal(database, memberships)
    const ownership = prepareLanOwnershipJournal(database, memberships)
    const nextSequence = database.prepare(`
      SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM team_project_events WHERE project_id = ?
    `)
    // A cursor from a longer journal would silently skip new events after a restore.
    const head = (projectId: string) => Number(nextSequence.get(projectId)?.sequence) - 1
    const actions = prepareTeamActions(database, head)
    const connectObservations = prepareTeamObservations(database)
    const readBatch = database.prepare(`
      SELECT sequence, actor_id, request_id, request_json, event_json FROM team_project_events
      WHERE project_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
    `)
    const readAll = database.prepare(`
      SELECT sequence, actor_id, request_id, request_json, event_json FROM team_project_events WHERE project_id = ? ORDER BY sequence
    `)

    function page(projectId: string, afterSequence: number) {
      const rows = readBatch.all(projectId, afterSequence, batchSize + 1) as JournalRow[]
      const entries = rows
        .slice(0, batchSize)
        .map((row, index) => readRow(row, projectId, afterSequence + index + 1))
      return {
        entries,
        cursor: entries.at(-1)?.sequence ?? afterSequence,
        hasMore: rows.length > batchSize
      }
    }

    function readGraph(projectId: string) {
      const rows = readAll.all(projectId) as JournalRow[]
      const graph = rows.reduce(
        (current, row, index) =>
          applyTeamEvent(current, readRow(row, projectId, index + 1).event, projectId),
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
          const membership = lifetime.signal.aborted ? undefined : readMembership(projectId)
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
          canRead: (projectId: string) => !lifetime.signal.aborted && !!authorize(projectId),
          readAudit: (projectId: string, after = 0) => actions.audit(authorize(projectId), after),
          readAccessAudit: (projectId: string, after = 0) =>
            access.read(authorize(projectId), after),
          setRole: (projectId: string, subject: ProjectPrincipal, role: TeamRole | null) =>
            access.setRole(authorize, projectId, subject, role),
          publish: (projectId: string, request: unknown) =>
            actions.publish(authorize, projectId, request),
          ...connectObservations(authorize),
          pull(projectId: string, afterSequence: number) {
            return authorize(projectId) &&
              isCursor(afterSequence) &&
              afterSequence <= head(projectId)
              ? page(projectId, afterSequence)
              : null
          },

          subscribe(
            projectId: string,
            afterSequence: number,
            disconnected: AbortSignal,
            resumeEvent?: string
          ) {
            const binding = isCursor(afterSequence) ? bind(projectId, disconnected) : null
            if (!binding) {
              return null
            }
            const cursor = head(projectId)
            if (afterSequence > cursor) {
              return 'cursor_ahead' as const
            }
            if (resumeEvent !== undefined) {
              const row = readBatch.get(projectId, afterSequence - 1, 1) as JournalRow | undefined
              if (
                row?.sequence !== afterSequence ||
                readRow(row, projectId, afterSequence).event.eventId !== resumeEvent
              ) {
                return 'cursor_mismatch' as const
              }
            }
            return Object.assign(stream(projectId, afterSequence, binding), binding, { cursor })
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
                  graph = applyTeamEvent(graph, event, projectId)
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
      connect(read: ReadMembership) {
        return clientMethods.connect((id) => {
          if (!id.isWellFormed() || memberships.isScoped(id)) {
            return undefined
          }
          const member = read(id)
          return member && !member.role ? member : undefined
        })
      },
      setMembership: memberships.set,
      setTeamMember: access.setTeamMember,
      setProjectRole: access.setProjectRole,
      syncLanMembers: access.syncLanMembers,
      readLanAccessHistory: access.readLanAccessHistory,
      ...dependencies,
      ...ownership,
      recordLanOverlap: overlap.recordLanOverlap,
      readLanOverlapHistory: overlap.readLanOverlapHistory,
      isProjectRoleManaged: access.isProjectRoleManaged,
      describeMembership: memberships.describe,
      registerDevice: devices.register,
      async authenticateMember(
        projectId: string,
        { actorId, clientId }: Parameters<typeof memberships.bind>[1],
        sign: Parameters<typeof devices.authenticate>[2],
        sessionCurrent: () => boolean
      ) {
        const principal = { actorId, clientId }
        const expected = memberships.describe(projectId, principal)
        if (!expected?.active) {
          return null
        }
        const device = await devices.authenticate(projectId, principal, sign)
        if (!device || device.aborted || lifetime.signal.aborted) {
          return null
        }
        const bound = memberships.bind(
          projectId,
          principal,
          () => devices.isCurrent(device) && sessionCurrent(),
          expected
        )
        return bound && { device, client: clientMethods.connect(bound) }
      },
      connectMember(
        projectId: string,
        principal: Parameters<typeof memberships.bind>[1],
        isCurrent?: () => boolean
      ) {
        const bound = memberships.bind(projectId, principal, isCurrent, null)
        return bound && clientMethods.connect(bound)
      },
      close: () => {
        lifetime.abort()
        devices.close()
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
