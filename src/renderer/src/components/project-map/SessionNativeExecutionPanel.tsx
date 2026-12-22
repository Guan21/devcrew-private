import { useEffect, useId, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import type {
  SessionNativeExecutionApi,
  SessionNativeExecutionResult,
  SessionNativeOperationResult
} from '../../../../shared/session-native-execution'
import { Button } from '../ui/button'
import { SessionNativeTaskField, defaultTask } from './SessionNativeTaskField'
import { SessionNativeWorkspaceField } from './SessionNativeWorkspaceField'
import { SessionNativeAttemptResultPanel } from './SessionNativeAttemptResultPanel'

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
    let disposed = false,
      revision = 0
    const check = () => {
      const request = ++revision
      void api
        ?.enabled()
        .then((enabled) => {
          if (!disposed && request === revision) {
            setEnabledFor(enabled === true ? api : null)
          }
        })
        .catch(() => {
          if (!disposed && request === revision) {
            setEnabledFor(null)
          }
        })
    }
    const unsubscribe = api?.onInvalidated(check)
    if (document.readyState === 'complete') {
      check()
    } else {
      window.addEventListener('load', check, { once: true })
    }
    return () => {
      disposed = true
      unsubscribe?.()
      window.removeEventListener('load', check)
    }
  }, [api])
  return api && enabledFor === api ? <SessionContent {...props} api={api} /> : null
}

function isProof(
  value: SessionNativeExecutionResult | SessionNativeOperationResult,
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

function isOperationResult(
  value: unknown
): value is Extract<SessionNativeOperationResult, { availability: 'NOT_PROVEN' }> {
  if (
    !value ||
    typeof value !== 'object' ||
    !('availability' in value) ||
    value.availability !== 'NOT_PROVEN' ||
    !('state' in value) ||
    typeof value.state !== 'string' ||
    ![
      'PREPARING',
      'PREPARED',
      'SUBMITTING',
      'INPUT_ACCEPTED',
      'OBSERVING',
      'PROVEN',
      'REVOKED',
      'EXPIRED',
      'FAILED',
      'BLOCKED',
      'QUARANTINED'
    ].includes(value.state)
  ) {
    return false
  }
  return Object.entries(value).every(([key, field]) => {
    if (['operationRef', 'projectId', 'workspaceId', 'prompt', 'reason'].includes(key)) {
      return field === undefined || typeof field === 'string'
    }
    if (key === 'expiresAt') {
      return field === undefined || (typeof field === 'number' && Number.isFinite(field))
    }
    if (key === 'effects') {
      return (
        field === undefined ||
        (Array.isArray(field) && field.every((effect) => typeof effect === 'string'))
      )
    }
    return key === 'availability' || key === 'state'
  })
}

function SessionContent({
  projectId,
  workspaceId: initialWorkspaceId = '',
  api = window.api?.sessionNativeExecution
}: Props): React.JSX.Element {
  const id = useId()
  const revision = useRef(0)
  const pending = useRef<symbol | null>(null)
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId)
  const [prompt, setPrompt] = useState(defaultTask)
  const [proof, setProof] = useState<Proof | null>(null)
  const [operation, setOperation] = useState<SessionNativeOperationResult | null>(null)
  const [preparedReference, setPreparedReference] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const clear = () => {
    revision.current++
    setProof(null)
    setOperation(null)
    setPreparedReference(null)
    pending.current = null
    setBusy(false)
  }
  useEffect(() => {
    const retire = () => {
      revision.current++
      pending.current = null
    }
    const invalidate = () => {
      revision.current++
      setProof(null)
      setOperation(null)
      setPreparedReference(null)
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
    }
    const timer = setTimeout(
      expire,
      Math.min(500, Math.max(0, proof.snapshotExpiresAt - Date.now()))
    )
    return () => clearTimeout(timer)
  }, [proof])
  useEffect(() => {
    if (!preparedReference || operation?.availability !== 'NOT_PROVEN' || !operation.expiresAt) {
      return
    }
    const timer = setTimeout(
      () => setPreparedReference(null),
      Math.max(0, operation.expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [operation, preparedReference])
  async function request(action: 'authorize' | 'prepare' | 'submit' | 'read' | 'revoke') {
    if (!api || (pending.current && action !== 'revoke')) {
      return
    }
    const reference = operation?.operationRef
    if (
      action === 'submit' &&
      (!reference ||
        operation?.state !== 'PREPARED' ||
        preparedReference !== reference ||
        operation.availability !== 'NOT_PROVEN' ||
        !operation.expiresAt ||
        operation.expiresAt <= Date.now())
    ) {
      return
    }
    clear()
    const expectedRevision = revision.current
    const requestToken = Symbol(action)
    pending.current = requestToken
    setBusy(true)
    try {
      if (action === 'revoke') {
        await api.revoke()
        return
      }
      const result =
        action === 'authorize'
          ? await api.authorize({ projectId, workspaceId })
          : action === 'prepare'
            ? await api.prepare({ projectId, workspaceId, prompt })
            : action === 'submit'
              ? await api.submit({ operationRef: reference! })
              : await api.read({ projectId })
      if (revision.current === expectedRevision) {
        if (isProof(result, projectId, workspaceId)) {
          setProof(result)
        } else if (
          isOperationResult(result) &&
          (!result.projectId || result.projectId === projectId) &&
          (!result.workspaceId || result.workspaceId === workspaceId)
        ) {
          setOperation(result)
          setPreparedReference(
            result.state === 'PREPARED' &&
              result.operationRef &&
              result.expiresAt &&
              result.expiresAt > Date.now()
              ? result.operationRef
              : null
          )
        }
      }
    } catch {
      if (revision.current === expectedRevision) {
        setProof(null)
      }
    } finally {
      if (pending.current === requestToken) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  return (
    <section
      aria-label={translate(
        'auto.components.projectMap.nativeSessionExecution',
        'Session native execution'
      )}
      className="space-y-2 border-b border-border p-3 text-xs"
    >
      <div className="font-medium">
        {translate('auto.components.projectMap.nativeProjectExecution', 'Project execution')}
      </div>
      <SessionNativeWorkspaceField
        api={api}
        projectId={projectId}
        id={id}
        value={workspaceId}
        disabled={busy || !api}
        setWorkspaceId={setWorkspaceId}
        onChange={(value) => {
          clear()
          void api?.revoke().catch(() => {})
          setWorkspaceId(value)
        }}
      />
      <SessionNativeTaskField
        id={id}
        prompt={prompt}
        disabled={busy || !api}
        onChange={(value) => {
          clear()
          void api?.revoke().catch(() => {})
          setPrompt(value)
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!api || busy || !workspaceId}
          data-native-authorize
          onClick={() => void request('authorize')}
        >
          {translate('auto.components.projectMap.nativeBindSession', 'Bind session')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!api || busy || !workspaceId || !prompt.trim()}
          data-native-prepare
          onClick={() => void request('prepare')}
        >
          {translate('auto.components.projectMap.nativePrepare', 'Prepare execution')}
        </Button>
        <Button
          size="sm"
          disabled={
            !api ||
            busy ||
            operation?.state !== 'PREPARED' ||
            !operation.operationRef ||
            operation.availability !== 'NOT_PROVEN' ||
            preparedReference !== operation.operationRef
          }
          data-native-submit
          onClick={() => void request('submit')}
        >
          {translate('auto.components.projectMap.nativeExecute', 'Execute task')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!api || busy}
          data-native-read
          onClick={() => void request('read')}
        >
          {translate('auto.components.projectMap.nativeReadEvidence', 'Read evidence')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!api}
          data-native-revoke
          onClick={() => void request('revoke')}
        >
          {translate('auto.components.projectMap.nativeCancel', 'Cancel / revoke')}
        </Button>
      </div>
      {operation && 'state' in operation && (
        <div data-native-operation className="space-y-1 text-muted-foreground" role="status">
          <p>
            {operation.state}
            {operation.availability === 'NOT_PROVEN' && operation.reason
              ? ` — ${operation.reason}`
              : ''}
          </p>
          {operation.availability === 'NOT_PROVEN' && operation.prompt && <p>{operation.prompt}</p>}
        </div>
      )}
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
            Request: proof.requestId,
            Execution: 'STARTED',
            Result: 'NOT_PROVEN — completion evidence is unavailable.',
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
          {translate(
            'auto.components.projectMap.nativeNoEvidence',
            'NOT_PROVEN — current execution evidence is unavailable.'
          )}
        </p>
      )}
      {api && (
        <SessionNativeAttemptResultPanel
          api={api}
          projectId={projectId}
          workspaceId={workspaceId}
          currentAttemptId={proof?.attemptId}
        />
      )}
    </section>
  )
}
