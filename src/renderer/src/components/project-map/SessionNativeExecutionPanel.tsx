import { useEffect, useId, useRef, useState } from 'react'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import type {
  SessionNativeExecutionApi,
  SessionNativeExecutionResult
} from '../../../../shared/session-native-execution'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'

type Props = { projectId: string; workspaceId?: string; api?: SessionNativeExecutionApi }
type Proof = Extract<SessionNativeExecutionResult, { availability: 'PROVEN' }>

export function SessionNativeExecutionPanel(props: Props): React.JSX.Element | null {
  if (getOrcaBuildProfile() === 'corporate') {
    return null
  }
  return <SessionGate key={JSON.stringify([props.projectId, props.workspaceId])} {...props} />
}

function SessionGate({
  api = window.api?.sessionNativeExecution,
  ...props
}: Props): React.JSX.Element | null {
  const [enabledFor, setEnabledFor] = useState<SessionNativeExecutionApi | null>(null)
  useEffect(() => {
    let disposed = false
    const check = () => {
      void api
        ?.enabled()
        .then((enabled) => {
          if (!disposed) {
            setEnabledFor(enabled === true ? api : null)
          }
        })
        .catch(() => {
          if (!disposed) {
            setEnabledFor(null)
          }
        })
    }
    if (document.readyState === 'complete') {
      check()
    } else {
      window.addEventListener('load', check, { once: true })
    }
    return () => {
      disposed = true
      window.removeEventListener('load', check)
    }
  }, [api])
  return api && enabledFor === api ? <SessionContent {...props} api={api} /> : null
}

function isProof(
  value: SessionNativeExecutionResult,
  projectId: string,
  workspaceId: string
): value is Proof {
  return (
    value?.availability === 'PROVEN' &&
    value.projectId === projectId &&
    (!workspaceId || value.workspaceId === workspaceId) &&
    value.agent === 'codex' &&
    Number.isFinite(value.snapshotExpiresAt) &&
    value.snapshotExpiresAt > Date.now() &&
    value.snapshotExpiresAt <= Date.now() + 500 &&
    [
      value.evidenceId,
      value.projectId,
      value.workspaceId,
      value.runId,
      value.taskId,
      value.attemptId,
      value.agentInstanceId,
      value.requestId
    ].every((field) => typeof field === 'string' && field.length > 0)
  )
}

function SessionContent({
  projectId,
  workspaceId: initialWorkspaceId = '',
  api = window.api?.sessionNativeExecution
}: Props): React.JSX.Element {
  const id = useId()
  const revision = useRef(0)
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId)
  const [proof, setProof] = useState<Proof | null>(null)
  const [busy, setBusy] = useState(false)
  const clear = () => {
    revision.current++
    setProof(null)
    setBusy(false)
  }
  useEffect(() => {
    const retire = () => {
      revision.current++
    }
    const invalidate = () => {
      revision.current++
      setProof(null)
      setBusy(false)
    }
    const unsubscribe = api?.onInvalidated(invalidate)
    window.addEventListener('beforeunload', invalidate)
    return () => {
      retire()
      void api?.revoke().catch(() => {})
      unsubscribe?.()
      window.removeEventListener('beforeunload', invalidate)
    }
  }, [api])
  useEffect(() => {
    if (!proof) {
      return
    }
    const expire = () => {
      revision.current++
      setProof(null)
      setBusy(false)
    }
    const timer = setTimeout(
      expire,
      Math.min(500, Math.max(0, proof.snapshotExpiresAt - Date.now()))
    )
    return () => clearTimeout(timer)
  }, [proof])
  async function request(action: 'authorize' | 'read' | 'revoke') {
    if (!api) {
      return
    }
    clear()
    const expectedRevision = revision.current
    setBusy(true)
    try {
      if (action === 'revoke') {
        await api.revoke()
        return
      }
      const result =
        action === 'authorize'
          ? await api.authorize({ projectId, workspaceId })
          : await api.read({ projectId })
      if (revision.current === expectedRevision && isProof(result, projectId, workspaceId)) {
        setProof(result)
      }
    } catch {
      if (revision.current === expectedRevision) {
        setProof(null)
      }
    } finally {
      if (revision.current === expectedRevision) {
        setBusy(false)
      }
    }
  }
  return (
    <section
      aria-label="Session native execution"
      className="space-y-2 border-b border-border p-3 text-xs"
    >
      <div className="font-medium">Session native execution</div>
      <div className="space-y-1">
        <Label htmlFor={id}>Workspace</Label>
        <Input
          id={id}
          value={workspaceId}
          disabled={busy || !api}
          onChange={(event) => {
            clear()
            void api?.revoke().catch(() => {})
            setWorkspaceId(event.target.value)
          }}
        />
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!api || busy || !workspaceId}
          data-native-authorize
          onClick={() => void request('authorize')}
        >
          Bind session
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!api || busy}
          data-native-read
          onClick={() => void request('read')}
        >
          Read evidence
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!api || busy}
          data-native-revoke
          onClick={() => void request('revoke')}
        >
          Revoke session
        </Button>
      </div>
      {proof ? (
        <dl data-native-proof className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 break-all">
          {Object.entries({
            Project: proof.projectId,
            Workspace: proof.workspaceId,
            Run: proof.runId,
            Task: proof.taskId,
            'Task attempt': proof.attemptId,
            Agent: proof.agent,
            'Agent instance': proof.agentInstanceId,
            Turn: proof.requestId,
            Evidence: proof.evidenceId
          }).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p data-native-unproven className="text-muted-foreground">
          NOT_PROVEN — current execution evidence is unavailable.
        </p>
      )}
    </section>
  )
}
