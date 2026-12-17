import { timingSafeEqual, verify } from 'node:crypto'
import type { LanMember, LanOffer, LanRole } from '../../shared/lan-team'
import type { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import type { LanIdentity, LanSaved } from './identity'
import type { TeamChannel } from './secure-socket'
import {
  createInvite,
  devicePublicKey,
  enrollmentBytes,
  principal,
  teamScope,
  type hello
} from './protocol'
import type { z } from 'zod'

type Hosting = NonNullable<LanSaved['hosting']>
type Member = Hosting['members'][number]
type Journal = ReturnType<typeof openOfflineTeamProjectJournal>
type Hello = z.infer<typeof hello>

export function createRoster(
  journal: Journal,
  identity: LanIdentity,
  saved: Hosting,
  offer: LanOffer
) {
  const scope = teamScope(offer)
  const owner = principal(identity.publicKey)
  let members = saved.members
  let ticket: ReturnType<typeof createInvite> | undefined
  const online = new Map<string, TeamChannel>()
  const pending = new Map<string, { peer: Hello; decide: (role?: LanRole) => void }>()
  const unbind = new Map<string, () => void>()
  let accessHistory: ReturnType<Journal['readLanAccessHistory']>
  const idOf = (member: { publicKey: string }) => principal(member.publicKey).clientId

  function sync() {
    journal.syncLanMembers(
      scope,
      owner,
      members.map((m) => ({ ...principal(m.publicKey), role: m.role }))
    )
    accessHistory = journal.readLanAccessHistory(scope, owner)
  }

  function enroll(member: Member) {
    const user = principal(member.publicKey)
    const off = journal.registerDevice(user, devicePublicKey(member.publicKey))
    unbind.set(user.clientId, off)
  }

  sync()
  for (const member of members) {
    enroll(member)
  }

  function change(id: string, role?: LanRole) {
    const known = members.find((m) => idOf(m) === id)
    const waiting = pending.get(id)
    const source = known ?? waiting?.peer
    if (!source || (!known && (!role || members.length >= 32))) {
      return false
    }
    if (role && journal.isProjectRoleManaged(scope, principal(source.publicKey))) {
      return false
    }
    const next = members.filter((m) => idOf(m) !== id)
    const updated = role ? { publicKey: source.publicKey, name: source.name, role } : null
    if (updated) {
      next.push(updated)
    }
    identity.save({ hosting: { ...saved, members: next } })
    members = next
    online.get(id)?.close()
    online.delete(id)
    unbind.get(id)?.()
    unbind.delete(id)
    sync()
    if (updated) {
      enroll(updated)
    }
    waiting?.decide(role)
    return true
  }

  async function authorize(peer: Hello, channel: TeamChannel) {
    if (peer.teamId !== offer.teamId || peer.publicKey === identity.publicKey) {
      return null
    }
    const known = members.find((m) => m.publicKey === peer.publicKey)
    if (known) {
      const membership = journal.describeMembership(scope.projectId, principal(known.publicKey))
      return membership?.active && membership.role !== 'admin' ? membership.role : null
    }
    const invite = ticket
    const id = idOf(peer)
    if (
      !peer.secret ||
      !peer.enrollment ||
      !invite ||
      Date.now() >= invite.expiresAt ||
      !timingSafeEqual(Buffer.from(peer.secret), Buffer.from(invite.secret)) ||
      pending.has(id) ||
      pending.size >= 4 ||
      members.length >= 32 ||
      !verify(
        null,
        enrollmentBytes({ ...offer, deviceName: peer.name }, peer.publicKey, peer.secret),
        devicePublicKey(peer.publicKey),
        Buffer.from(peer.enrollment, 'base64')
      )
    ) {
      return null
    }
    ticket = undefined
    return new Promise<LanRole | null>((resolve) => {
      const cancel = () => decide()
      const timer = setTimeout(cancel, Math.min(120000, invite.expiresAt - Date.now()))
      function decide(role?: LanRole) {
        clearTimeout(timer)
        channel.signal.removeEventListener('abort', cancel)
        pending.delete(id)
        resolve(role ?? null)
      }
      pending.set(id, { peer, decide })
      channel.signal.addEventListener('abort', cancel, { once: true })
      if (channel.signal.aborted) {
        cancel()
      }
    })
  }

  return {
    authorize,
    hasMember: (deviceId: string) => members.some((member) => idOf(member) === deviceId),
    invite() {
      ticket = createInvite(offer)
      return { invitation: ticket.code, expiresAt: ticket.expiresAt }
    },
    update(type: 'approve' | 'role' | 'remove' | 'reject', id: string, role?: LanRole) {
      if (type === 'reject') {
        const request = pending.get(id)
        request?.decide()
        return !!request
      }
      if ((type === 'approve') !== pending.has(id)) {
        return false
      }
      return change(id, role)
    },
    state() {
      return {
        accessHistory: structuredClone(accessHistory),
        members: members.map((m): LanMember => {
          const user = principal(m.publicKey)
          const id = user.clientId
          const current = journal.describeMembership(scope.projectId, user)
          if (!current?.active || current.role === 'admin') {
            return { id, name: m.name, role: m.role, online: false, projectRestricted: true }
          }
          return {
            id,
            name: m.name,
            role: current.role,
            ...(journal.isProjectRoleManaged(scope, user) ? { roleManaged: true } : {}),
            online: online.has(id),
            lastSeenAt: current.lastSeenAt
          }
        }),
        pending: Array.from(pending, ([id, { peer }]) => ({ id, name: peer.name }))
      }
    },
    attach(id: string, channel: TeamChannel) {
      online.get(id)?.close()
      online.set(id, channel)
      channel.signal.addEventListener(
        'abort',
        () => {
          if (online.get(id) === channel) {
            online.delete(id)
          }
        },
        { once: true }
      )
    },
    close() {
      ticket = undefined
      for (const request of pending.values()) {
        request.decide()
      }
      for (const channel of online.values()) {
        channel.close()
      }
      online.clear()
    }
  }
}
