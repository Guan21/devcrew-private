import { z } from 'zod'
import { TEAM_EVENT_TYPES } from './team-development-event'
import {
  ownerTaskId as taskId,
  ownerDevice as device,
  lanOwnershipState,
  setOwner
} from './lan-ownership'

export const SHARE_DURATION_MS = 30 * 60_000
export const ACTIVITY_TTL_MS = 45_000
export const HANDOFF_TTL_MS = 15 * 60_000
export const MAX_SHARED_PATHS = 8
export const MAX_HANDOFF_REFS = 4

export function isShareablePath(value: string): boolean {
  if (
    !value ||
    value.length > 160 ||
    !value.isWellFormed() ||
    /[\\:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  ) {
    return false
  }
  return value
    .split('/')
    .every(
      (part) =>
        !!part &&
        !part.startsWith('.') &&
        !part.endsWith('.') &&
        part === part.trim() &&
        !/^(?:node_modules|credentials|secrets?|id_rsa|id_ed25519)(?:\.|$)|\.(?:pem|key|pfx|p12|env)$/i.test(
          part
        )
    )
}

const agent = z.enum(['codex', 'claude'])
const work = {
  taskId,
  agent: z.enum(['codex', 'claude', 'manual']),
  phase: z.enum(['queued', 'starting', 'running', 'succeeded', 'unverifiable', 'working']),
  paths: z
    .array(z.string().refine(isShareablePath))
    .max(MAX_SHARED_PATHS)
    .refine((paths) => new Set(paths).size === paths.length)
}
function validActivity(value: z.infer<typeof activityBase>) {
  return value.agent === 'manual'
    ? value.phase === 'working' && value.paths.length > 0
    : value.phase !== 'working'
}
const activityBase = z.strictObject(work)
const handoff = { taskId, targetAgent: agent, intent: z.enum(['review', 'test', 'continue']) }
const scope = { teamId: z.uuid(), sessionId: z.uuid() }
const reportFields = {
  eventId: z.uuid(),
  taskId,
  eventType: z.enum(TEAM_EVENT_TYPES),
  producer: z.enum(['human', 'codex', 'claude', 'ci']),
  observedAt: z.iso.datetime().max(40)
}
export const lanReport = z.strictObject({ ...reportFields, deviceId: device })
export type LanReport = z.infer<typeof lanReport>
export const collaborationCommands = [
  setOwner,
  z.strictObject({ type: z.literal('report'), ...scope, ...reportFields }),
  z
    .strictObject({ type: z.enum(['share', 'sync']), ...scope, shareId: z.uuid(), ...work })
    .refine(validActivity),
  z.strictObject({ type: z.literal('unshare'), ...scope, shareId: z.uuid() }),
  z.strictObject({ type: z.literal('handoff'), ...scope, recipientId: device, ...handoff }),
  z.strictObject({ type: z.literal('dismissHandoff'), ...scope, handoffId: z.uuid() })
] as const
export const collaborationCommand = z.discriminatedUnion('type', collaborationCommands)
export type LanCollaborationCommand = z.infer<typeof collaborationCommand>
const activity = z.strictObject({ deviceId: device, ...work }).refine(validActivity)
const delivery = z.strictObject({
  id: z.uuid(),
  deviceId: device,
  ...handoff,
  refs: z.array(z.uuid()).min(1).max(MAX_HANDOFF_REFS),
  createdAt: z.number().int().positive()
})
export const MAX_LAN_DEPENDENCIES = 64
export const MAX_LAN_DEPENDENCY_HISTORY = 20
const edge = z.strictObject({ taskId, dependsOn: taskId })
const revision = z.number().int().nonnegative()
export const setDependency = edge
  .extend({
    type: z.literal('setDependency'),
    ...scope,
    revision,
    action: z.enum(['link', 'unlink'])
  })
  .refine((link) => link.taskId !== link.dependsOn)
export type LanDependencyCommand = z.infer<typeof setDependency>
export type LanDependencyHistory = {
  projectId: string
  entries: (Pick<LanDependencyCommand, 'revision' | 'taskId' | 'dependsOn' | 'action'> & {
    operatorId: string
    recordedAt: number
  })[]
  hasMore: boolean
}
export const lanDependencyState = z
  .strictObject({
    revision,
    links: z.array(edge).max(MAX_LAN_DEPENDENCIES)
  })
  .refine(({ revision, links }) => {
    if (links.length > revision || links.length > MAX_LAN_DEPENDENCIES) {
      return false
    }
    const outgoing = new Map<string, Set<string>>()
    for (const { taskId, dependsOn } of links) {
      const targets = outgoing.get(taskId) ?? new Set<string>()
      if (targets.has(dependsOn)) {
        return false
      }
      targets.add(dependsOn)
      outgoing.set(taskId, targets)
    }
    const visiting = new Set<string>(),
      done = new Set<string>()
    function cycle(id: string): boolean {
      if (visiting.has(id)) {
        return true
      }
      if (done.has(id)) {
        return false
      }
      visiting.add(id)
      for (const next of outgoing.get(id) ?? []) {
        if (cycle(next)) {
          return true
        }
      }
      visiting.delete(id)
      done.add(id)
      return false
    }
    return !Array.from(outgoing.keys()).some(cycle)
  })
export type LanDependencyState = z.infer<typeof lanDependencyState>

export const MAX_LAN_OVERLAP_DECISIONS = 20
export const decideOverlap = z.strictObject({
  type: z.literal('decideOverlap'),
  ...scope,
  warningId: z.uuid(),
  revision: z.number().int().nonnegative(),
  decision: z.enum(['acknowledged', 'dismissed', 'reopened']),
  path: z.string().refine(isShareablePath)
})
export type LanOverlapCommand = z.infer<typeof decideOverlap>
export type LanOverlapDecision = Pick<LanOverlapCommand, 'warningId' | 'revision' | 'decision'> & {
  sequence: number
  operatorId: string
  recordedAt: number
  taskIds: string[]
}
export type LanOverlapHistory = {
  projectId: string
  entries: LanOverlapDecision[]
  hasMore: boolean
}
const participant = z.strictObject({ deviceId: device, taskId })
const overlap = z.strictObject({
  id: z.uuid(),
  path: z.string().refine(isShareablePath),
  participants: z.array(participant).min(2).max(33),
  revision: z.number().int().nonnegative(),
  status: z.enum(['open', 'acknowledged', 'dismissed']),
  operatorId: device.optional(),
  recordedAt: z.number().int().positive().optional()
})
export type LanOverlap = z.infer<typeof overlap>
const impact = overlap.omit({ participants: true }).extend({
  sourceTaskId: taskId,
  taskId,
  ownerId: device,
  kind: z.enum(['module', 'api', 'type', 'schema', 'package', 'dependency']),
  basis: z.enum(['directory', 'dependency'])
})
export type LanImpactWarning = z.infer<typeof impact>
export const collaborationView = z.strictObject({
  reports: z.array(lanReport).max(48).optional(),
  impacts: z
    .array(impact)
    .max(64 * MAX_SHARED_PATHS)
    .optional(),
  ownership: lanOwnershipState.optional(),
  dependencies: lanDependencyState.optional(),
  overlaps: z.array(overlap).max(132).optional(),
  sessionId: z.uuid(),
  peers: z.array(device).max(32),
  activity: z.array(activity).max(33),
  inbox: z.array(delivery).max(8)
})
export type LanCollaboration = z.infer<typeof collaborationView>
export type LanActivity = z.infer<typeof activity>
export type LanHandoff = z.infer<typeof delivery>

export function lanOverlaps(
  rows: readonly LanActivity[]
): Pick<LanOverlap, 'path' | 'participants'>[] {
  const byPath = new Map<string, Map<string, string>>()
  for (const row of rows) {
    for (const path of row.paths) {
      const devices = byPath.get(path) ?? new Map<string, string>()
      devices.set(row.deviceId, row.taskId)
      byPath.set(path, devices)
    }
  }
  return [...byPath]
    .filter(([, devices]) => devices.size > 1)
    .map(([path, devices]) => ({
      path,
      participants: [...devices].map(([deviceId, taskId]) => ({ deviceId, taskId }))
    }))
}
