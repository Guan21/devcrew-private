import { z } from 'zod'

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

const device = z.string().regex(/^[0-9a-f]{24}$/)
const taskId = z
  .string()
  .min(1)
  .max(80)
  .refine((s) => s.trim() === s && s.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s))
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
export const collaborationCommands = [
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
export const collaborationView = z.strictObject({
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
