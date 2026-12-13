import { get, type IncomingMessage } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { createActivityGraph } from '../shared/activity-graph/activity-graph-reducer'
import { assertDevelopmentEvent } from '../shared/development-event-schema'
import { projectActivityGraphState } from '../shared/project-state/project-state'
import type { OfflineContextHandoffApproval } from './manual-context-handoff-ipc'
import { applyTeamEvent } from './offline-team-project-projection'
import { isTeamObservation } from './offline-team-project-actions'

type Checkpoint = { cursor: number; eventId?: string }
type Session = {
  origin: string
  projectId: string
  token: string
  current: () => boolean
  lifetime: AbortSignal
}

function connect(session: Session, checkpoint: Checkpoint, signal: AbortSignal) {
  const { origin, projectId, token } = session
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || ['.', '..'].includes(projectId)) {
    throw new Error('Expected a local Team project')
  }
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = get(
      `${origin}/projects/${encodeURIComponent(projectId)}/events`,
      {
        agent: false,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Last-Event-ID': String(checkpoint.cursor),
          ...(checkpoint.eventId ? { 'X-DevCrew-Resume-Event': checkpoint.eventId } : {})
        }
      },
      resolve
    )
    req.once('error', reject)
    const timer = setTimeout(() => {
      req.destroy(Object.assign(new Error('Team stream did not open'), { code: 'ETIMEDOUT' }))
    }, 5000)
    req.once('response', () => clearTimeout(timer))
    req.once('close', () => clearTimeout(timer))
  })
}

// The loopback writer emits one JSON line per frame, at most 100 bounded events.
async function* frames(response: IncomingMessage) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = ''
  for await (const bytes of response as AsyncIterable<Buffer>) {
    pending += decoder.decode(bytes, { stream: true })
    let end
    while ((end = pending.indexOf('\n\n')) !== -1) {
      if (end > 1024 * 1024) {
        throw new Error('Oversized Team frame')
      }
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 2)
      yield frame
    }
    if (pending.length > 1024 * 1024) {
      throw new Error('Oversized Team frame')
    }
  }
}

function replayFrame(
  frame: string,
  projectId: string,
  previous: Checkpoint & { graph: ReturnType<typeof createActivityGraph> }
) {
  const match = /^id: (\d+)\nevent: project-events\ndata: ([^\r\n]+)$/.exec(frame)
  if (!match) {
    throw new Error('Unexpected Team frame')
  }
  return replayTeamBatch(JSON.parse(match[2]!), projectId, previous, match[1])
}

export function replayTeamBatch(
  value: unknown,
  projectId: string,
  previous: Checkpoint & { graph: ReturnType<typeof createActivityGraph> },
  frameId?: string
) {
  const batch = value as {
    type: string
    cursor: number
    hasMore: boolean
    entries: { sequence: number; event: unknown }[]
  }
  if (
    batch.type !== 'events' ||
    !Number.isSafeInteger(batch.cursor) ||
    (frameId !== undefined && String(batch.cursor) !== frameId) ||
    typeof batch.hasMore !== 'boolean' ||
    !Array.isArray(batch.entries) ||
    !batch.entries.length ||
    batch.entries.length > 100
  ) {
    throw new Error('Invalid Team event batch')
  }
  let { graph, cursor, eventId } = previous
  for (const row of batch.entries) {
    const event = assertDevelopmentEvent(row.event)
    if (
      row.sequence !== cursor + 1 ||
      event.projectId !== projectId ||
      event.source !== 'offline-team-journal' ||
      !isTeamObservation(event) ||
      !/^[a-f0-9-]{36}$/.test(event.eventId)
    ) {
      throw new Error('Invalid Team event sequence or scope')
    }
    graph = applyTeamEvent(graph, event, projectId)
    cursor = row.sequence
    eventId = event.eventId
  }
  if (cursor !== batch.cursor) {
    throw new Error('Team cursor mismatch')
  }
  return { graph, cursor, eventId, hasMore: batch.hasMore }
}

type Watch = NonNullable<OfflineContextHandoffApproval['watchTeamMap']>

export function createOfflineTeamMapWatch(session: Session): Watch {
  return (projectId, disconnected) => {
    const signal = AbortSignal.any([session.lifetime, disconnected])
    const isCurrent = () => !signal.aborted && session.current()
    if (projectId !== session.projectId || !isCurrent()) {
      return null
    }
    return (async function* () {
      const empty = () => ({
        graph: createActivityGraph(),
        cursor: 0,
        eventId: undefined as string | undefined,
        hasMore: false
      })
      let state = empty()
      const snapshot = () => ({
        type: 'map' as const,
        snapshot: projectActivityGraphState(state.graph, projectId),
        isCurrent
      })
      let retries = 0
      while (isCurrent()) {
        let response: IncomingMessage | undefined
        try {
          response = await connect(session, state, signal)
          if (!isCurrent()) {
            return
          }
          if (response.statusCode === 409 && state.cursor > 0) {
            state = empty()
            continue
          }
          if (
            response.statusCode !== 200 ||
            response.headers['content-type']?.split(';')[0] !== 'text/event-stream'
          ) {
            return
          }
          const raw = response.headers['x-devcrew-event-cursor']
          const head = Number(raw)
          if (
            typeof raw !== 'string' ||
            String(head) !== raw ||
            !Number.isSafeInteger(head) ||
            head < state.cursor
          ) {
            return
          }
          if (head === state.cursor) {
            yield snapshot()
          }
          for await (const frame of frames(response)) {
            if (!isCurrent() || frame === 'event: retired\ndata: {}') {
              return
            }
            state = replayFrame(frame, projectId, state)
            if (!state.hasMore && state.cursor >= head) {
              retries = 0
              yield snapshot()
            }
          }
        } catch (error) {
          if (signal.aborted) {
            return
          }
          // Only transport failures can resume a previously validated prefix.
          if (
            ![
              'ECONNRESET',
              'ECONNREFUSED',
              'ETIMEDOUT',
              'EPIPE',
              'ERR_STREAM_PREMATURE_CLOSE'
            ].includes((error as NodeJS.ErrnoException).code ?? '')
          ) {
            return
          }
        } finally {
          response?.destroy()
        }
        if (!isCurrent() || retries >= 3) {
          return
        }
        yield { type: 'reset' } as const
        await delay(100 * 2 ** retries++, undefined, { signal }).catch(() => {})
      }
    })()
  }
}
