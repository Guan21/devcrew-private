import { z } from 'zod'
import { parseLanCommand } from '../../shared/lan-team'
import { collaborationCommand } from '../../shared/lan-collaboration'
import type {
  openOfflineTeamProjectJournal,
  OfflineTeamProjectClient
} from '../offline-team-project-journal'
import type { TeamChannel } from './secure-socket'
import type { createRoster } from './roster'
import type { createCollaboration } from './collaboration'
import { answer, hello, principal, publishTask, receiveWithin } from './protocol'

type Journal = ReturnType<typeof openOfflineTeamProjectJournal>
type Roster = ReturnType<typeof createRoster>
const publication = z.looseObject({ requestId: z.uuid(), requestedAt: z.iso.datetime() })

async function streamUpdates(
  channel: TeamChannel,
  stream: NonNullable<Exclude<ReturnType<OfflineTeamProjectClient['subscribe']>, string>>
) {
  for await (const batch of stream) {
    if (batch.type === 'retired' || !stream.isCurrent()) {
      return
    }
    channel.send(batch)
  }
}

export async function serve(
  channel: TeamChannel,
  journal: Journal,
  roster: Roster,
  projectId: string,
  board?: ReturnType<typeof createCollaboration>,
  supportsOverlap = false,
  supportsDependencies = false
) {
  const request = hello.parse(await receiveWithin(channel))
  const role = await roster.authorize(request, channel)
  if (!role || channel.signal.aborted) {
    channel.send({ type: 'denied' })
    return
  }
  const who = principal(request.publicKey)
  const session = await journal.authenticateMember(
    projectId,
    who,
    async (bytes) => {
      channel.send({ type: 'challenge', bytes: Buffer.from(bytes).toString('base64') })
      const response = answer.parse(await receiveWithin(channel, 5000))
      return Buffer.from(response.signature, 'base64')
    },
    () => !channel.signal.aborted
  )
  const stream = session?.client.subscribe(projectId, 0, channel.signal)
  if (
    !session ||
    !stream ||
    typeof stream === 'string' ||
    !stream.isCurrent() ||
    journal.describeMembership(projectId, who)?.role !== role
  ) {
    channel.send({ type: 'denied' })
    return
  }
  roster.attach(who.clientId, channel)
  channel.send({ type: 'approved', role, head: stream.cursor })
  if (request.live && board) {
    board.attach(
      who.clientId,
      role,
      channel,
      stream.isCurrent,
      supportsOverlap && !!request.overlap,
      supportsDependencies && !!request.overlap
    )
  }
  const writes = async () => {
    let windowStart = performance.now(),
      count = 0
    while (!channel.signal.aborted) {
      const { requestId, requestedAt, ...command } = publication.parse(await channel.receive())
      const update = parseLanCommand(command)
      if (performance.now() - windowStart >= 1000) {
        windowStart = performance.now()
        count = 0
      }
      if (++count > 8 || !stream.isCurrent()) {
        return
      }
      if (update?.type !== 'publish') {
        const live = collaborationCommand.safeParse(update)
        if (!live.success || !request.live || !board) {
          return
        }
        channel.send({ type: 'result', result: board.apply(who.clientId, live.data) })
        continue
      }
      const result = publishTask(
        session.client,
        projectId,
        who.actorId,
        update,
        requestId,
        requestedAt
      )
      channel.send({ type: 'result', result })
    }
  }
  await Promise.race([streamUpdates(channel, stream), writes()])
}
