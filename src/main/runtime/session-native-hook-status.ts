import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import type { RuntimeAgentRowStore } from './runtime-agent-row-store'

// The server stamps origin/boundary; OSC bodies and old-host snapshots cannot declare them.
export function getSessionNativeHookStatus(args: {
  store: RuntimeAgentRowStore
  pty: RuntimePtyWorktreeRecord | undefined
  handle: string
  hookRows: readonly AgentStatusIpcPayload[]
  floor: number | undefined
}) {
  const pty = args.pty
  if (
    !pty?.launchToken ||
    !pty.incarnationId ||
    pty.launchIncarnationId !== pty.incarnationId ||
    pty.launchAgent !== 'codex' ||
    pty.connectionId !== null ||
    pty.isWsl !== false ||
    !pty.paneKey ||
    !pty.worktreeId
  ) {
    return null
  }
  const hookRows = args.hookRows.filter(
    (row) =>
      row.observation?.origin === 'hook' &&
      row.observation.kind === 'transition' &&
      row.observation.boundary === true &&
      row.launchToken === pty.launchToken &&
      row.agentType === pty.launchAgent &&
      row.paneKey === pty.paneKey &&
      row.worktreeId === pty.worktreeId &&
      row.connectionId === null &&
      (row.terminalHandle === undefined || row.terminalHandle === args.handle) &&
      !row.providerSessionOnly
  )
  const hook = args.store.getFreshExplicit({
    handle: args.handle,
    paneKey: pty.paneKey,
    hookRows,
    hookRowsOnly: true
  })
  return hook && (args.floor === undefined || hook.updatedAt > args.floor) ? hook : null
}
