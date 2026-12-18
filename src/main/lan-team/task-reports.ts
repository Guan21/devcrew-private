import { lanReport, type LanCollaborationCommand } from '../../shared/lan-collaboration'
import { MAX_LAN_RECENT_EVENTS } from '../../shared/lan-team'
import type { TeamDevelopmentEvent } from '../../shared/team-development-event'
import type { OfflineTeamProjectClient } from '../offline-team-project-journal'
import type { TeamProjectScope } from '../offline-team-project-membership'
import { IMPACT_PROTOCOL, type PublishResult } from './protocol'

type Peer = { role: string; protocol?: string; deviceId: string }
type Report = Extract<LanCollaborationCommand, { type: 'report' }>

function supported(peer: Peer) {
  return peer.role === 'host' || peer.protocol === IMPACT_PROTOCOL
}

// Only display the metadata explicitly confirmed for LAN, even when the journal holds richer evidence.
function displayReport(event: TeamDevelopmentEvent) {
  return lanReport.parse({
    taskId: event.taskId,
    eventId: event.eventId,
    eventType: event.eventType,
    observedAt: event.timestamp,
    producer: event.agent?.provider ?? event.actor.type,
    deviceId: event.actor.id.slice('node-'.length)
  })
}

export function createLanReports(
  { projectId, teamId }: TeamProjectScope,
  host: OfflineTeamProjectClient
) {
  const prior = host.recentLanReports(projectId)
  if (!prior) {
    throw new Error('Team reports unavailable')
  }
  const reports = prior.map(displayReport)
  return {
    view: (peer: Peer) => (supported(peer) ? { reports } : {}),
    append(
      peer: Peer,
      input: Report,
      client: OfflineTeamProjectClient | undefined,
      notify: () => void
    ): PublishResult {
      if (!client || !supported(peer)) {
        return 'denied'
      }
      const { eventId, eventType, taskId, producer, observedAt } = input
      const agent = producer === 'codex' || producer === 'claude'
      const result = client.appendObservation(projectId, {
        schemaVersion: 1,
        teamId,
        projectId,
        eventType,
        eventId,
        taskId,
        timestamp: observedAt,
        actor: { type: agent ? 'agent' : producer, id: `node-${peer.deviceId}` },
        ...(agent ? { agent: { provider: producer } } : {}),
        summary: 'LAN task report',
        payload: {}
      } satisfies TeamDevelopmentEvent)
      switch (result.status) {
        case 'accepted':
          reports.unshift(displayReport(result.event))
          if (reports.length > MAX_LAN_RECENT_EVENTS) {
            reports.pop()
          }
          notify()
          return 'ok'
        case 'duplicate':
          return 'ok'
        case 'request_conflict':
          return 'conflict'
        default:
          return result.status
      }
    }
  }
}
