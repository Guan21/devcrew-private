import { isDeepStrictEqual } from 'node:util'
import { createHash, createPublicKey, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { vpnBinding } from './vpn-binding'
import { collaborationView, type LanCollaboration } from '../../shared/lan-collaboration'
import {
  relayEndpoint,
  lanOffer,
  lanLabel,
  lanRole,
  type LanOffer,
  type LanCommand,
  type LanState
} from '../../shared/lan-team'
import { DEVELOPMENT_EVENT_VERSION } from '../../shared/development-event-schema'
import type { TeamDevelopmentEvent } from '../../shared/team-development-event'
import type { OfflineTeamProjectClient } from '../offline-team-project-journal'
import type { TeamChannel } from './secure-socket'

export const deviceKey = z
  .string()
  .length(60)
  .refine((value) => {
    try {
      return !!devicePublicKey(value)
    } catch {
      return false
    }
  })
export const relayBinding = z.strictObject({ endpoint: relayEndpoint, host: deviceKey })
const absent = z.never().optional()
const relayOffer = lanOffer
  .omit({ address: true, port: true })
  .extend({ relay: relayBinding, address: absent, port: absent })
export const invitation = z.strictObject({
  offer: z.union([
    lanOffer.extend({ vpn: z.literal(true).optional(), relay: absent }),
    relayOffer.extend({ vpn: absent })
  ]),
  secret: z.string().regex(/^[a-f0-9]{48}$/),
  expiresAt: z.number().int().positive()
})
export type Invitation = z.infer<typeof invitation>
export type Publish = Extract<LanCommand, { type: 'publish' }>
export type Failure = NonNullable<LanState['error']>
export type PublishResult = 'ok' | 'denied' | 'invalid' | 'conflict'

function invitePrefix(offer: LanOffer) {
  return offer.relay ? 'DCR1' : offer.vpn ? 'DCV1' : 'DCT1'
}
export function readLanInvite(text: string): Invitation | null {
  try {
    if (!/^DC[TVR]1\.[\w-]{32,1024}$/.test(text)) {
      return null
    }
    const value = JSON.parse(Buffer.from(text.slice(5), 'base64url').toString('utf8'))
    const result = invitation.safeParse(value)
    return result.success && invitePrefix(result.data.offer) === text.slice(0, 4)
      ? result.data
      : null
  } catch {
    return null
  }
}

export function createInvite(offer: LanOffer) {
  const expiresAt = Date.now() + 300000
  const secret = randomBytes(24).toString('hex')
  return {
    secret,
    expiresAt,
    code: `${invitePrefix(offer)}.${Buffer.from(JSON.stringify({ offer, secret, expiresAt })).toString('base64url')}`
  }
}

export function devicePublicKey(publicKey: string) {
  const key = createPublicKey({
    key: Buffer.from(publicKey, 'base64'),
    format: 'der',
    type: 'spki'
  })
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    key.export({ format: 'der', type: 'spki' }).toString('base64') !== publicKey
  ) {
    throw new Error('Invalid node key')
  }
  return key
}
function fingerprint(text: string) {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}
export function principal(publicKey: string) {
  const id = fingerprint(publicKey)
  return { actorId: `node-${id}`, clientId: id }
}
export function teamScope({ teamId, hostKey }: Pick<LanOffer, 'teamId' | 'hostKey'>) {
  const organizationId = fingerprint(hostKey)
  return { organizationId, teamId, projectId: `lan-${organizationId}-${teamId}` }
}
export function publishTask(
  client: OfflineTeamProjectClient,
  { projectId, teamId }: ReturnType<typeof teamScope>,
  actorId: string,
  input: Publish,
  requestId: string = randomUUID(),
  requestedAt = new Date().toISOString()
): PublishResult {
  const { taskId, action, reviewId } = input
  const identity = {
    projectId,
    eventId: requestId,
    taskId,
    actor: { type: 'human', id: actorId }
  } as const
  const result = client.publish(
    projectId,
    action === 'task.started' || action === 'task.completed'
      ? ({
          ...identity,
          teamId,
          schemaVersion: 1,
          timestamp: requestedAt,
          eventType: action === 'task.started' ? 'TASK_STARTED' : 'TASK_STATUS_CHANGED',
          summary: action === 'task.started' ? 'Task started' : 'Task completed',
          payload: action === 'task.started' ? {} : { status: 'completed' }
        } satisfies TeamDevelopmentEvent)
      : {
          ...identity,
          version: DEVELOPMENT_EVENT_VERSION,
          eventType: action,
          occurredAt: requestedAt,
          source: 'lan-team',
          payload: { provider: 'team', reviewId: reviewId ?? requestId, status: action.slice(7) }
        }
  )
  switch (result.status) {
    case 'accepted':
    case 'duplicate':
      return 'ok'
    case 'invalid':
    case 'denied':
      return result.status
    default:
      return 'conflict'
  }
}

export function enrollmentBytes(
  offer: Pick<LanOffer, 'hostKey' | 'teamId'> & { deviceName: string },
  key: string,
  secret: string
) {
  return Buffer.from(
    JSON.stringify([
      'devcrew.lan-team.enroll.v1',
      offer.hostKey,
      offer.teamId,
      offer.deviceName,
      key,
      secret
    ])
  )
}
export const BASE_PROTOCOL = 'devcrew.team.v1'
export const LIVE_PROTOCOL = 'devcrew.team.live.v1'
export const OVERLAP_PROTOCOL = 'devcrew.team.live.v2'
export const DEPENDENCY_PROTOCOL = 'devcrew.team.live.v3'
export const OWNERSHIP_PROTOCOL = 'devcrew.team.live.v4'
export const IMPACT_PROTOCOL = 'devcrew.team.live.v5'
// Older ws servers pick the first protocol. The current host chooses the highest shared version.
export const TEAM_PROTOCOLS = [
  BASE_PROTOCOL,
  LIVE_PROTOCOL,
  OVERLAP_PROTOCOL,
  DEPENDENCY_PROTOCOL,
  OWNERSHIP_PROTOCOL,
  IMPACT_PROTOCOL
] as const
export function supportsOwnership(value: string) {
  return value === OWNERSHIP_PROTOCOL || value === IMPACT_PROTOCOL
}
export function supportsDependencies(value: string) {
  return value === DEPENDENCY_PROTOCOL || supportsOwnership(value)
}
export function supportsOverlaps(value: string) {
  return value === OVERLAP_PROTOCOL || supportsDependencies(value)
}
export function isLiveProtocol(value: string) {
  return value === LIVE_PROTOCOL || supportsOverlaps(value)
}
export function isCurrentLiveView(
  protocol: string,
  prior: LanCollaboration | undefined,
  next: LanCollaboration
) {
  if (
    supportsOverlaps(protocol) !== (next.overlaps !== undefined) ||
    supportsDependencies(protocol) !== (next.dependencies !== undefined) ||
    supportsOwnership(protocol) !== (next.ownership !== undefined) ||
    (protocol === IMPACT_PROTOCOL) !== (next.impacts !== undefined) ||
    (protocol === IMPACT_PROTOCOL) !== (next.reports !== undefined) ||
    (prior && prior.sessionId !== next.sessionId)
  ) {
    return false
  }
  function advances(before?: { revision: number }, after?: { revision: number }) {
    return (
      !before ||
      (after !== undefined &&
        (after.revision > before.revision || isDeepStrictEqual(before, after)))
    )
  }
  return (
    advances(prior?.dependencies, next.dependencies) && advances(prior?.ownership, next.ownership)
  )
}
export const target = z.union([
  lanOffer.extend({ deviceName: lanLabel(48), vpnBinding: vpnBinding.optional(), relay: absent }),
  relayOffer.extend({ deviceName: lanLabel(48), vpnBinding: absent })
])
export const liveFrame = z.strictObject({ type: z.literal('team.live'), view: collaborationView })
export const denied = z.strictObject({ type: z.literal('denied') })
export const result = z.strictObject({
  type: z.literal('result'),
  result: z.enum(['ok', 'denied', 'invalid', 'conflict'])
})

export const hello = z.strictObject({
  overlap: z.literal(true).optional(),
  live: z.literal(true).optional(),
  enrollment: z.string().length(88).optional(),
  type: z.literal('hello'),
  teamId: z.uuid(),
  name: lanLabel(48),
  publicKey: z.string().max(80),
  secret: z
    .string()
    .regex(/^[a-f0-9]{48}$/)
    .optional()
})
export const approved = z.strictObject({
  type: z.literal('approved'),
  role: lanRole,
  head: z.number().int().nonnegative()
})
export const answer = z.strictObject({
  type: z.literal('proof'),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
})
export const challenge = z.strictObject({
  type: z.literal('challenge'),
  bytes: z.string().max(1024)
})
export const proofBody = z.strictObject({
  domain: z.literal('devcrew.offline-team.device.v1'),
  projectId: z.string(),
  actorId: z.string(),
  clientId: z.string(),
  nonce: z.string().regex(/^[a-f0-9]{64}$/)
})
export async function receiveWithin(channel: TeamChannel, ms = 7000) {
  const timer = setTimeout(() => channel.close(), ms)
  try {
    return await channel.receive()
  } finally {
    clearTimeout(timer)
  }
}
