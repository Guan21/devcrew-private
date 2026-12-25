import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { shallow } from 'zustand/shallow'
import {
  MAX_LAN_PROJECTS,
  type LanState,
  type LanCommand,
  type LanTeamApi
} from '../../../../shared/lan-team'
import { useLanText } from './LanTeamControls'

type TeamViewState = LanState & { setupBusy?: boolean }

function idleError(error: 'busy' | 'unavailable'): TeamViewState {
  return { mode: 'idle', addresses: [], error }
}

function nextView(
  previous: TeamViewState | undefined,
  next: LanState,
  action: LanCommand['type']
): TeamViewState {
  if (next.error) {
    // Keep only the local form mounted during contention, never cached team data or addresses.
    if (
      action === 'status' &&
      next.mode === 'idle' &&
      next.error === 'busy' &&
      previous?.mode === 'idle' &&
      (previous.setupBusy ||
        (!previous.error && (previous.projects?.length ?? 0) < MAX_LAN_PROJECTS))
    ) {
      return { ...idleError(next.error), setupBusy: true }
    }
    return {
      mode: next.mode,
      addresses: next.addresses,
      vpn: next.vpn,
      relay: next.relay,
      error: next.error,
      teamId: next.teamId,
      pausedTeamId: next.pausedTeamId
    }
  }
  if (
    (action === 'status' ||
      action === 'sync' ||
      action === 'share' ||
      action === 'handoff' ||
      action === 'dismissHandoff') &&
    previous?.mode === next.mode
  ) {
    if (next.mode === 'idle') {
      // A discovery belongs to the adapter set it was observed on.
      const { addresses, interfaceNames, vpnInterfaces, projects, discovered, ...prior } = previous
      const {
        addresses: ips,
        interfaceNames: names,
        vpnInterfaces: tunnels,
        projects: saved,
        ...rest
      } = next
      if (
        previous.error ||
        !shallow(addresses, ips) ||
        !shallow(interfaceNames, names) ||
        !shallow(vpnInterfaces, tunnels)
      ) {
        return next
      }
      const sameProjects =
        projects === saved ||
        (projects?.length === saved?.length &&
          projects?.every((entry, index) => shallow(entry, saved?.[index])))
      if (sameProjects && shallow(prior, rest)) {
        return previous
      }
      return { ...next, discovered }
    }
    if (
      next.mode === 'hosting' &&
      next.vpn === previous.vpn &&
      next.relay?.endpoint === previous.relay?.endpoint &&
      next.teamId === previous.teamId &&
      next.snapshot?.projectId === previous.snapshot?.projectId &&
      previous.expiresAt &&
      previous.expiresAt > Date.now() &&
      !next.pending?.some((device) => !previous.pending?.some((old) => old.id === device.id))
    ) {
      return { ...next, invitation: previous.invitation, expiresAt: previous.expiresAt }
    }
  }
  return next
}

export function useLanTeam(api: LanTeamApi) {
  const [state, setState] = useState<TeamViewState>()
  const [busy, setBusy] = useState(false)
  const [uncertainProject, setUncertainProject] = useState<string>()
  const inFlight = useRef<LanCommand | undefined>(undefined)
  const withdrawal = useRef<Extract<LanCommand, { type: 'unshare' }> | undefined>(undefined)
  const text = useLanText()
  const handoffMessage = text('Handoff accepted by the team host', '团队主机已接收交接')
  const handoffUnknown = text(
    'Handoff delivery is uncertain. Check with the recipient before resending.',
    '交接结果未知，请先与接收方核对再重新发送。'
  )
  const withdraw = useCallback(() => {
    const command = withdrawal.current
    withdrawal.current = undefined
    if (command) {
      void api.command(command).catch(() => {})
    }
  }, [api])
  const send = useCallback(
    async (command: LanCommand, projectId?: string) => {
      if (command.type === 'unshare') {
        if (withdrawal.current?.shareId === command.shareId) {
          withdraw()
        }
        return
      }
      if (inFlight.current && (command.type === 'status' || inFlight.current.type !== 'status')) {
        return
      }
      // A user operation supersedes any outstanding status read.
      inFlight.current = command
      if (command.type === 'share') {
        const { teamId, sessionId, shareId } = command
        withdrawal.current = { type: 'unshare', teamId, sessionId, shareId }
      }
      const timeout =
        command.type === 'status'
          ? setTimeout(() => {
              if (inFlight.current === command) {
                inFlight.current = undefined
                setState(idleError('unavailable'))
              }
            }, 5000)
          : undefined
      if (command.type !== 'status') {
        setBusy(true)
        if (command.type === 'leave' || command.type === 'stop') {
          setState(undefined)
        }
      }
      try {
        const next = await api.command(command)
        if (inFlight.current !== command) {
          return
        }
        const vpnRequest =
          (command.type === 'host' && command.vpn) ||
          (command.type === 'join' && command.vpnAddress)
        setState((previous) =>
          nextView(previous, next.error && vpnRequest ? { ...next, vpn: true } : next, command.type)
        )
        if (
          (command.type === 'publish' ||
            command.type === 'setOwner' ||
            command.type === 'report') &&
          (next.error === 'outcome_unknown' || next.error === 'unavailable')
        ) {
          setUncertainProject(projectId)
        } else if ((!next.error && next.mode === 'idle') || command.type === 'select') {
          setUncertainProject(undefined)
        } else if (next.snapshot) {
          setUncertainProject((previous) =>
            previous === next.snapshot?.projectId ? previous : undefined
          )
        }
        if (command.type === 'handoff') {
          if (!next.error) {
            toast.success(handoffMessage)
          } else if (next.error === 'outcome_unknown' || next.error === 'unavailable') {
            toast.warning(handoffUnknown)
          }
        }
        if (command.type === 'publish' && !next.error) {
          toast.success(`✓ ${command.taskId}`)
        }
      } catch {
        if (inFlight.current === command) {
          if (
            command.type === 'publish' ||
            command.type === 'setOwner' ||
            command.type === 'report'
          ) {
            setUncertainProject(projectId)
          } else if (command.type === 'handoff') {
            toast.warning(handoffUnknown)
          }
          setState(idleError('unavailable'))
        }
      } finally {
        clearTimeout(timeout)
        if (inFlight.current === command) {
          inFlight.current = undefined
          setBusy(false)
        }
      }
    },
    [api, withdraw, handoffMessage, handoffUnknown]
  )
  useEffect(() => {
    void send({ type: 'status' })
    const timer = setInterval(() => void send({ type: 'status' }), 1000)
    return () => {
      inFlight.current = undefined
      clearInterval(timer)
    }
  }, [send])
  const expiresAt = state?.expiresAt
  useEffect(() => {
    if (!expiresAt) {
      return
    }
    const timer = setTimeout(
      () => {
        setState((previous) =>
          previous?.expiresAt === expiresAt
            ? { ...previous, invitation: undefined, expiresAt: undefined }
            : previous
        )
      },
      Math.max(0, expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [expiresAt])
  return {
    state,
    busy,
    send: (command: LanCommand) => send(command, state?.snapshot?.projectId),
    uncertainProject,
    withdraw,
    dismissWarning: () => setUncertainProject(undefined)
  }
}
