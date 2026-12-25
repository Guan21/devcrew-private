import type { LanOwnerHistory } from './lan-ownership'
import type { ProjectStateSnapshot } from './project-state/project-state'
import { z } from 'zod'
import {
  collaborationCommands,
  decideOverlap,
  setDependency,
  type LanDependencyCommand,
  type LanDependencyHistory,
  type LanOverlapCommand,
  type LanOverlapHistory,
  type LanCollaboration,
  type LanCollaborationCommand
} from './lan-collaboration'

export const LAN_TEAM_CHANNEL = 'devCrew:lanTeam:command'
export type LanRole = 'member' | 'reviewer' | 'tech-lead'
export type LanOffer = {
  name: string
  teamId: string
  hostKey: string
} & (
  | { vpn?: true; address: string; port: number; relay?: never }
  | { vpn?: never; address?: never; port?: never; relay: { endpoint: string; host: string } }
)
export type LanMember = {
  id: string
  name: string
  role: LanRole
  online: boolean
  lastSeenAt?: number | null
  projectRestricted?: boolean
  roleManaged?: boolean
}
export const MAX_LAN_ACCESS_ENTRIES = 20
export type LanAccessEntry = {
  sequence: number
  deviceId: string
  operatorId: string
  role: LanRole | null
  recordedAt: number
}
export type LanAccessHistory = { projectId: string; entries: LanAccessEntry[]; hasMore: boolean }
export const MAX_LAN_PROJECTS = 4
export type LanCommand =
  | LanCollaborationCommand
  | LanOverlapCommand
  | LanDependencyCommand
  | { type: 'park' | 'select'; teamId: string }
  | { type: 'status' | 'discover' | 'invite' }
  | { type: 'stop' | 'resume' | 'leave'; teamId?: string }
  | { type: 'host'; name: string; address: string; vpn?: true; relayEndpoint?: never }
  | { type: 'host'; name: string; address?: never; vpn?: never; relayEndpoint: string }
  | {
      type: 'join'
      invite: string
      deviceName: string
      found?: LanOffer
      vpnAddress?: string
      relayEndpoint?: string
    }
  | { type: 'approve' | 'role'; id: string; role: LanRole }
  | { type: 'reject' | 'remove'; id: string }
  | {
      type: 'publish'
      taskId: string
      action: 'task.started' | 'task.completed' | 'review.requested' | 'review.completed'
      reviewId?: string
    }
export const MAX_LAN_RECENT_EVENTS = 48
export type LanTaskEvent = {
  projectId: string
  taskId: string
  eventId: string
  deviceId: string
  action: Extract<LanCommand, { type: 'publish' }>['action']
  occurredAt: string
  reviewId?: string
}
export type LanState = {
  collaboration?: LanCollaboration
  ownerHistory?: LanOwnerHistory
  dependencyHistory?: LanDependencyHistory
  overlapHistory?: LanOverlapHistory
  mode: 'idle' | 'hosting' | 'joining' | 'connected' | 'reconnecting' | 'disconnected'
  addresses: string[]
  teamId?: string
  pausedTeamId?: string
  projects?: { teamId: string; name: string; hosting: boolean }[]
  interfaceNames?: Record<string, string>
  vpnInterfaces?: Record<string, string>
  vpn?: true
  relay?: {
    endpoint: string
    role: 'host' | 'member'
    status: 'connecting' | 'online' | 'retrying' | 'paused' | 'offline'
    authenticated: boolean
    sync: 'pending' | 'current' | 'stopped'
    diagnostic?:
      | 'unreachable'
      | 'authentication'
      | 'denied'
      | 'host_offline'
      | 'expired'
      | 'unavailable'
      | 'sync'
  }
  name?: string
  address?: string
  deviceId?: string
  role?: LanRole | 'host'
  invitation?: string
  expiresAt?: number
  discovered?: LanOffer[]
  pending?: { id: string; name: string }[]
  members?: LanMember[]
  accessHistory?: LanAccessHistory
  snapshot?: ProjectStateSnapshot
  recentEvents?: LanTaskEvent[]
  reviews?: { taskId: string; reviewId: string }[]
  error?:
    | 'unavailable'
    | 'denied'
    | 'invalid'
    | 'busy'
    | 'network'
    | 'expired'
    | 'storage'
    | 'conflict'
    | 'outcome_unknown'
}
export type LanTeamApi = { command: (input: LanCommand) => Promise<LanState> }

export const lanLabel = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s.trim() === s && s.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s))
export const lanRole = z.enum(['member', 'reviewer', 'tech-lead'])
const address = z.ipv4()
const name = lanLabel(48)
const id = z.string().regex(/^[0-9a-f]{24}$/)
export const lanOffer = z.strictObject({
  name,
  address,
  port: z.number().int().min(1024).max(65535),
  teamId: z.uuid(),
  hostKey: z.string().regex(/^[a-zA-Z0-9+/]{43}=$/)
})
export const relayEndpoint = z
  .string()
  .max(200)
  .refine((value) => {
    if (!URL.canParse(value)) {
      return false
    }
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      value === url.origin &&
      url.port !== '0' &&
      /^[a-z0-9.:[\]-]+$/.test(url.host)
    )
  })
const relayCommands = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('host'), name, relayEndpoint }),
  z.strictObject({
    type: z.literal('join'),
    deviceName: name,
    invite: z.string().regex(/^DCR1\.[\w-]{32,1024}$/),
    relayEndpoint
  })
])
const commands = z.discriminatedUnion('type', [
  ...collaborationCommands,
  setDependency,
  decideOverlap,
  z.strictObject({ type: z.enum(['park', 'select']), teamId: z.uuid() }),
  z.strictObject({ type: z.enum(['status', 'discover', 'invite']) }),
  z.strictObject({ type: z.enum(['stop', 'resume', 'leave']), teamId: z.uuid().optional() }),
  z.strictObject({ type: z.literal('host'), name, address, vpn: z.literal(true).optional() }),
  z.strictObject({
    type: z.literal('join'),
    invite: z.string().regex(/^DC[TV]1\.[\w-]{32,1024}$/),
    vpnAddress: address.optional(),
    deviceName: name,
    found: lanOffer.optional()
  }),
  z.strictObject({ type: z.enum(['approve', 'role']), id, role: lanRole }),
  z.strictObject({ type: z.enum(['reject', 'remove']), id }),
  z.strictObject({
    type: z.literal('publish'),
    taskId: lanLabel(80),
    action: z.enum(['task.started', 'task.completed', 'review.requested', 'review.completed']),
    reviewId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,96}$/)
      .optional()
  })
])
export function parseLanCommand(value: unknown): LanCommand | null {
  if (value && typeof value === 'object' && 'relayEndpoint' in value) {
    const relay = relayCommands.safeParse(value)
    return relay.success ? relay.data : null
  }
  const result = commands.safeParse(value)
  if (!result.success) {
    return null
  }
  const command = result.data
  if (
    command.type === 'join' &&
    (command.invite.startsWith('DCV1.') !== !!command.vpnAddress ||
      (command.vpnAddress && command.found))
  ) {
    return null
  }
  if (
    command.type === 'publish' &&
    ((command.action === 'review.completed' && !command.reviewId) ||
      (command.action.startsWith('task.') && command.reviewId))
  ) {
    return null
  }
  return command
}
