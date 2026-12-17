import { createOverlapReview, type ActivityShare } from './overlap-review'
import type { createLanReports } from './task-reports'
import type { OfflineTeamProjectClient } from '../offline-team-project-journal'
import type {
  LanOverlapCommand,
  LanDependencyCommand,
  LanDependencyState
} from '../../shared/lan-collaboration'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  ACTIVITY_TTL_MS,
  HANDOFF_TTL_MS,
  MAX_HANDOFF_REFS,
  SHARE_DURATION_MS,
  type LanCollaboration,
  type LanCollaborationCommand,
  type LanHandoff
} from '../../shared/lan-collaboration'
import type { ProjectStateSnapshot } from '../../shared/project-state/project-state'
import type { LanRole } from '../../shared/lan-team'
import type { TeamChannel } from './secure-socket'
import { supportsDependencies, type PublishResult } from './protocol'
import { ownershipSession, type OwnershipStore } from './ownership-session'

type Peer = {
  deviceId: string
  sessionId: string
  role: LanRole | 'host'
  current: () => boolean
  channel?: TeamChannel
  protocol?: string
  inbox: LanHandoff[]
  share?: ActivityShare
}

// The host keeps one bounded, connection-local view per authenticated device.
export function createCollaboration(
  teamId: string,
  owner: string,
  active: AbortSignal,
  current: () => boolean,
  snapshot: () => ProjectStateSnapshot,
  now = Date.now,
  initialDependencies?: LanDependencyState,
  owners?: OwnershipStore,
  reports?: ReturnType<typeof createLanReports>
) {
  const ownership = owners && ownershipSession(owners, notify)
  let dependencies = initialDependencies
  const review = createOverlapReview()
  const peers = new Map<string, Peer>()
  const host: Peer = { deviceId: owner, sessionId: randomUUID(), role: 'host', current, inbox: [] }
  peers.set(owner, host)

  function view(peer: Peer): LanCollaboration {
    const all = [...peers.values()]
    return {
      sessionId: peer.sessionId,
      ...ownership?.view(peer),
      ...(dependencies && (peer === host || supportsDependencies(peer.protocol ?? ''))
        ? { dependencies }
        : {}),
      ...review.view(peer),
      ...reports?.view(peer),
      peers: all.filter((p) => p !== peer).map((p) => p.deviceId),
      activity: all.flatMap((p) => (p.share ? [p.share.value] : [])),
      inbox: peer.inbox
    }
  }
  function prune() {
    const time = now()
    let changed = ownership?.refresh() ?? false
    for (const [id, p] of peers) {
      if (p.channel?.signal.aborted || !p.current()) {
        peers.delete(id)
        changed = true
      } else if (p.share && time >= p.share.expires) {
        p.share = undefined
        changed = true
      }
    }
    for (const p of peers.values()) {
      const retained = p.inbox.filter(
        (m) => peers.has(m.deviceId) && time - m.createdAt < HANDOFF_TTL_MS
      )
      if (p.inbox.length !== retained.length) {
        p.inbox = retained
        changed = true
      }
    }
    return changed
  }
  let scheduled = false
  function notify() {
    review.reconcile(
      [...peers.values()].flatMap((p) => (p.share ? [p.share] : [])),
      view(host)
    )
    if (scheduled || active.aborted) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (active.aborted) {
        return
      }
      if (prune()) {
        notify()
        return
      }
      for (const p of peers.values()) {
        if (!p.channel || !p.current() || p.channel.signal.aborted) {
          continue
        }
        try {
          p.channel.send({ type: 'team.live', view: view(p) })
        } catch {
          p.channel.close()
        }
      }
    })
  }
  function refresh() {
    if (!active.aborted && prune()) {
      notify()
    }
  }
  const timer = setInterval(refresh, 1000)
  active.addEventListener(
    'abort',
    () => {
      clearInterval(timer)
      peers.clear()
    },
    { once: true }
  )

  function apply(
    id: string,
    input: LanCollaborationCommand,
    client?: OfflineTeamProjectClient
  ): PublishResult {
    refresh()
    const p = peers.get(id)
    if (
      active.aborted ||
      !p ||
      !peers.has(owner) ||
      input.teamId !== teamId ||
      input.sessionId !== p.sessionId
    ) {
      return 'denied'
    }
    if (input.type === 'setOwner') {
      return ownership?.change(p, input) ?? 'denied'
    }
    if (input.type === 'dismissHandoff') {
      if (!p.inbox.some((m) => m.id === input.handoffId)) {
        return 'denied'
      }
      p.inbox = p.inbox.filter((m) => m.id !== input.handoffId)
    } else if (input.type === 'unshare') {
      if (p.share?.id !== input.shareId) {
        return 'denied'
      }
      p.share = undefined
    } else {
      const task = snapshot().tasks.find((t) => t.taskId === input.taskId)
      if (!task?.evidenceRefs.length) {
        return 'denied'
      }
      if (input.type === 'report') {
        return reports?.append(p, input, client, notify) ?? 'denied'
      }
      if (p.role === 'reviewer') {
        return 'denied'
      }
      const time = now()
      if (input.type === 'handoff') {
        const target = peers.get(input.recipientId)
        if (!target || target === p || !target.current()) {
          return 'denied'
        }
        if (target.inbox.length >= 8) {
          return 'conflict'
        }
        target.inbox.push({
          id: randomUUID(),
          deviceId: id,
          taskId: input.taskId,
          intent: input.intent,
          targetAgent: input.targetAgent,
          createdAt: time,
          refs: task.evidenceRefs.slice(-MAX_HANDOFF_REFS)
        })
      } else {
        const prior = p.share
        const { agent, taskId, phase, paths, shareId } = input
        if (
          input.type === 'sync' &&
          (!prior ||
            prior.id !== shareId ||
            prior.value.taskId !== taskId ||
            prior.value.agent !== agent ||
            paths.some((path) => !prior.allowed.includes(path)))
        ) {
          return 'denied'
        }
        const end = input.type === 'sync' && prior ? prior.end : time + SHARE_DURATION_MS
        const allowed = input.type === 'sync' && prior ? prior.allowed : paths
        p.share = {
          generation: input.type === 'sync' && prior ? prior.generation : randomUUID(),
          id: shareId,
          allowed,
          end,
          expires: Math.min(end, time + ACTIVITY_TTL_MS),
          value: { deviceId: id, taskId, agent, phase, paths }
        }
        if (input.type === 'sync' && prior && isDeepStrictEqual(prior.value, p.share.value)) {
          return 'ok'
        }
      }
    }
    notify()
    return 'ok'
  }
  return {
    apply,
    decide(
      input: LanOverlapCommand | LanDependencyCommand,
      record: Parameters<typeof review.decide>[1],
      update: (input: LanDependencyCommand) => LanDependencyState | null
    ): PublishResult {
      refresh()
      if (
        active.aborted ||
        !peers.has(owner) ||
        input.teamId !== teamId ||
        input.sessionId !== host.sessionId
      ) {
        return 'denied'
      }
      if (input.type === 'setDependency') {
        if (!dependencies) {
          return 'denied'
        }
        const next = update(input)
        if (!next) {
          return 'conflict'
        }
        if (next.revision !== dependencies.revision) {
          dependencies = next
          notify()
        }
        return 'ok'
      }
      const result = review.decide(input, record)
      if (result === 'ok') {
        notify()
      }
      return result
    },
    state() {
      refresh()
      return peers.has(owner) ? structuredClone(view(host)) : undefined
    },
    attach(
      deviceId: string,
      role: LanRole,
      channel: TeamChannel,
      isCurrent: () => boolean,
      protocol?: string
    ) {
      refresh()
      if (active.aborted || !isCurrent() || channel.signal.aborted || peers.has(deviceId)) {
        return
      }
      const peer: Peer = {
        deviceId,
        sessionId: randomUUID(),
        role,
        current: isCurrent,
        protocol,
        channel,
        inbox: []
      }
      peers.set(deviceId, peer)
      channel.signal.addEventListener(
        'abort',
        () => {
          if (peers.get(deviceId) === peer) {
            peers.delete(deviceId)
            prune()
            notify()
          }
        },
        { once: true }
      )
      notify()
    }
  }
}
