import { isDeepStrictEqual } from 'node:util'
import type { LanCommand } from '../../shared/lan-team'
import { readLanInvite } from './protocol'

function relayConsent(endpoint: string, name: string, hostKey?: string) {
  return `Relay: ${endpoint}\nTeam: ${name}\n${
    hostKey ? `Host key prefix: ${hostKey.slice(0, 12)}\n` : ''
  }Verify this endpoint is approved. The relay sees device public keys and routing metadata. Team content is end-to-end encrypted. Save this route and reconnect on startup until paused.`
}

export function confirmation(input: LanCommand): [string, string] | null {
  const target = 'teamId' in input && input.teamId ? `Team ID: ${input.teamId}\n` : ''
  switch (input.type) {
    case 'host':
      if (input.relayEndpoint) {
        return ['Host a Team through this relay?', relayConsent(input.relayEndpoint, input.name)]
      }
      if (input.vpn) {
        return [
          'Host an invite-only VPN team?',
          `Team: ${input.name}\nLocal VPN address: ${input.address}\nPrivate IPv4 peers across subnets may request access. Check the VPN route and verify each device before approval. No multicast discovery. This pairing resumes on startup.`
        ]
      }
      return [
        'Host a LAN team?',
        `Team: ${input.name}\nListen on ${input.address}. Save this team in this profile and resume it on startup.`
      ]
    case 'join': {
      const offer = readLanInvite(input.invite)?.offer
      if (!offer || (input.found && !isDeepStrictEqual(input.found, offer))) {
        return null
      }
      if (offer.relay?.endpoint !== input.relayEndpoint) {
        return null
      }
      if (offer.relay) {
        return [
          'Join a Team through this relay?',
          relayConsent(offer.relay.endpoint, offer.name, offer.hostKey)
        ]
      }
      if (offer.vpn && input.vpnAddress) {
        return [
          'Join this VPN team?',
          `Team: ${offer.name}\nLocal VPN address: ${input.vpnAddress}\nHost: ${offer.address}:${offer.port}\nHost key prefix: ${offer.hostKey.slice(0, 12)}\nVerify the host and your VPN route. Save the pairing and reconnect using this address.`
        ]
      }
      return [
        'Join this LAN team?',
        `Team: ${offer.name}\nHost: ${offer.address}:${offer.port}\nHost key prefix: ${offer.hostKey.slice(0, 12)}\nSave this connection in this profile and reconnect on startup.`
      ]
    }
    case 'discover':
      return ['Find LAN teams?', 'Send a discovery request on the local network.']
    case 'invite':
      return [
        'Create an invitation?',
        'Show a private invitation that allows another device to request access.'
      ]
    case 'approve':
      return ['Approve this device?', `Device: ${input.id}\nRole: ${input.role}`]
    case 'role':
      return ['Change this team role?', `Device: ${input.id}\nNew role: ${input.role}`]
    case 'reject':
      return ['Reject this request?', `Device: ${input.id}`]
    case 'remove':
      return ['Remove this team member?', `Device: ${input.id}`]
    case 'stop':
      return ['Pause Team networking?', `${target}Keep the saved team connection in this profile.`]
    case 'park':
      return [
        'Save this paused team for later?',
        `Team ID: ${input.teamId}\nKeep the pairing on this device. No team will be active.`
      ]
    case 'select':
      return [
        'Select this saved team?',
        `Team ID: ${input.teamId}\nNetworking will stay paused until you reconnect.`
      ]
    case 'resume':
      return ['Resume Team networking?', `${target}Reconnect to the team saved in this profile.`]
    case 'leave':
      return [
        'Forget this team permanently?',
        `${target}Stop networking and remove this profile’s team link. If you host the team, its history stays on disk but the old team will no longer be available.`
      ]
    case 'report':
      return [
        'Save a report for the team?',
        `${target}Task: ${input.taskId}\nReport: ${input.eventType}\nReported source: ${input.producer}\nTime: ${input.observedAt}\nEvent ID: ${input.eventId}\nThe host saves this report with your device ID. Team members can read it. Task status stays unchanged.`
      ]
    case 'publish':
      return [
        'Share this manual task update?',
        `Task: ${input.taskId}\nAction: ${input.action}${input.reviewId ? `\nReview: ${input.reviewId}` : ''}\nNo files will be shared.`
      ]
    case 'share':
      return [
        'Share this activity with the team?',
        `${target}Task: ${input.taskId}\nSource: ${input.agent} · ${input.phase}\n` +
          `Share status changes and only the paths listed below for up to 30 minutes. All compatible members can see these details. No file contents.\n${input.paths.join('\n') || '(no paths)'}`
      ]
    case 'setOwner':
      return [
        input.deviceId
          ? 'Set the device responsible for this task?'
          : 'Release this task assignment?',
        `${target}Task: ${input.taskId}\nOwner device: ${input.deviceId ?? 'Unassigned'}\nAssignment revision ${input.revision}\nCompatible members can see the owner device ID. The host records this change. This grants no execution rights.`
      ]
    case 'setDependency':
      return [
        input.action === 'link' ? 'Add a task dependency?' : 'Remove this task dependency?',
        `${target}Task: ${input.taskId}\nPrerequisite: ${input.dependsOn}\nAction: ${input.action} · revision ${input.revision}\nThe host records this decision. Compatible team members can see active links. Task status will not change.`
      ]
    case 'decideOverlap':
      return [
        'Record this change warning decision?',
        `${target}Path: ${input.path}\nDecision: ${input.decision}\nWarning: ${input.warningId} · revision ${input.revision}\nThe host saves task IDs and the decision. For dependency warnings, it also saves the owner device ID and impact category. The path stays out of the history.`
      ]
    case 'handoff':
      return [
        'Send a task handoff through the team host?',
        `${target}Recipient device: ${input.recipientId}\nTask: ${input.taskId}\nTarget: ${input.targetAgent} · ${input.intent}\nInclude up to 4 team evidence IDs. No files or conversation will be sent. This cannot start an agent.`
      ]
    case 'dismissHandoff':
      return [
        'Dismiss this handoff?',
        `${target}Remove handoff ${input.handoffId} from this session.`
      ]
    case 'unshare':
    case 'sync':
    case 'status':
      return null
  }
}
