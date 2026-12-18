import {
  assertDevelopmentEvent,
  type DevelopmentEvent
} from '../../../../shared/development-event-schema'
import type { ExportSurface } from './export-surface'
import type { readSqlSurface } from './sql-surface'

type Surface = ExportSurface | ReturnType<typeof readSqlSurface>
type Declaration = { name: string; kind: Surface['entries'][number]['kind']; hash: string }
export type ContractFile = { path: string; entries: Declaration[]; partial: boolean }

// Only a digest crosses the worker boundary. Signatures can contain literal types or defaults.
export async function fingerprintSurface(path: string, surface: Surface): Promise<ContractFile> {
  const encoder = new TextEncoder()
  let partial = surface.partial
  const entries = await Promise.all(
    surface.entries.flatMap(({ name, kind, signature }) => {
      if (!name || name.length > 256 || !name.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(name)) {
        partial = true
        return []
      }
      return [
        crypto.subtle.digest('SHA-256', encoder.encode(signature)).then((buffer) => ({
          name,
          kind,
          hash: Array.from(new Uint8Array(buffer), (v) => v.toString(16).padStart(2, '0')).join('')
        }))
      ]
    })
  )
  return { path, entries, partial }
}

type Change = Pick<Declaration, 'name' | 'kind'> & {
  path: string
  action: 'added' | 'removed' | 'changed'
}
const key = (e: Declaration) => JSON.stringify([e.kind, e.name])
export function compareContracts(before: ContractFile[], after: ContractFile[]) {
  const changes: Change[] = []
  const previous = new Map(before.map((file) => [file.path, file]))
  let compared = 0
  let partial = false
  for (const file of after) {
    const old = previous.get(file.path)
    if (!old) {
      continue
    }
    compared++
    const uncertain = old.partial || file.partial
    partial ||= uncertain
    const prior = new Map(old.entries.map((entry) => [key(entry), entry]))
    for (const entry of file.entries) {
      const earlier = prior.get(key(entry))
      prior.delete(key(entry))
      if (!earlier && uncertain) {
        continue
      }
      if (earlier?.hash !== entry.hash) {
        changes.push({
          path: file.path,
          name: entry.name,
          kind: entry.kind,
          action: earlier ? 'changed' : 'added'
        })
      }
    }
    if (!uncertain) {
      for (const { name, kind } of prior.values()) {
        changes.push({ path: file.path, name, kind, action: 'removed' })
      }
    }
  }
  changes.sort((a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name))
  return {
    changes,
    compared,
    partial: partial || compared !== before.length || compared !== after.length
  }
}

export type ContractEvent = Extract<DevelopmentEvent, { eventType: 'file.changed' }>
export function contractEvents(changes: readonly Change[]): ContractEvent[] {
  if (!changes.length) {
    return []
  }
  const id = crypto.randomUUID()
  const observedAt = new Date().toISOString()
  const counts = new Map<string, number>()
  for (const { path } of changes) {
    counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return Array.from(counts, ([path, changedDeclarations], index) => {
    const event = assertDevelopmentEvent({
      version: 1,
      source: 'local-contract-scan',
      actor: { type: 'system', id: 'architecture-scan' },
      eventType: 'file.changed',
      projectId: `local-comparison:${id}`,
      eventId: `${id}:${index}`,
      occurredAt: observedAt,
      payload: { path, changeType: 'modified', metadata: { changedDeclarations } }
    })
    if (event.eventType !== 'file.changed') {
      throw new Error('Unexpected file event')
    }
    return event
  })
}
