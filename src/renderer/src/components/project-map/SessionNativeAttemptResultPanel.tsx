import { useEffect, useId, useRef, useState } from 'react'
import type { SessionNativeAttemptSnapshot } from '../../../../shared/session-native-attempt-result'
import type { SessionNativeExecutionApi } from '../../../../shared/session-native-execution'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'

type Props = {
  api: SessionNativeExecutionApi
  projectId: string
  workspaceId: string
  currentAttemptId?: string
}

function isSnapshot(value: unknown): value is SessionNativeAttemptSnapshot {
  if (!value || typeof value !== 'object') {
    return false
  }
  const snapshot = value as Partial<SessionNativeAttemptSnapshot>
  return (
    [
      snapshot.projectId,
      snapshot.workspaceId,
      snapshot.runId,
      snapshot.taskId,
      snapshot.attemptId,
      snapshot.authorizationEpoch,
      snapshot.authorizationSessionId,
      snapshot.grantId,
      snapshot.agentInstanceId,
      snapshot.requestId,
      snapshot.providerSessionId,
      snapshot.providerThreadId,
      snapshot.providerTurnId
    ].every((field) => typeof field === 'string' && field.trim().length > 0) &&
    typeof snapshot.result === 'string' &&
    typeof snapshot.resultSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(snapshot.resultSha256) &&
    Number.isSafeInteger(snapshot.generation) &&
    (snapshot.generation ?? -1) >= 0 &&
    Number.isFinite(snapshot.observedAt) &&
    Number.isFinite(snapshot.receivedAt)
  )
}

export function SessionNativeAttemptResultPanel(props: Props): React.JSX.Element | null {
  if (!props.api.readAttempt) {
    return null
  }
  return <AttemptResult key={JSON.stringify([props.projectId, props.workspaceId])} {...props} />
}

function AttemptResult({
  api,
  projectId,
  workspaceId,
  currentAttemptId
}: Props): React.JSX.Element {
  const inputId = useId()
  const [userSelection, setUserSelection] = useState(currentAttemptId)
  const attemptId = userSelection ?? currentAttemptId ?? ''
  const [snapshot, setSnapshot] = useState<SessionNativeAttemptSnapshot | null>(null)
  const [pending, setPending] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    const invalidate = () => {
      generation.current++
      setSnapshot(null)
      setPending(false)
    }
    invalidate()
    const unsubscribe = api.onInvalidated(invalidate)
    return () => {
      invalidate()
      unsubscribe()
    }
  }, [api])

  const read = async () => {
    const readAttempt = api.readAttempt
    if (!readAttempt || !attemptId || !projectId || !workspaceId) {
      return
    }
    const selected = attemptId
    setUserSelection(selected)
    const request = ++generation.current
    setSnapshot(null)
    setPending(true)
    try {
      const result = await readAttempt({ projectId, workspaceId, attemptId: selected })
      if (generation.current !== request) {
        return
      }
      if (
        result.availability === 'PROVEN' &&
        isSnapshot(result.snapshot) &&
        result.snapshot.projectId === projectId &&
        result.snapshot.workspaceId === workspaceId &&
        result.snapshot.attemptId === selected &&
        result.snapshot.source === 'main-owned-provider' &&
        result.snapshot.event === 'turn/completed' &&
        result.snapshot.provider === 'codex' &&
        ['succeeded', 'failed'].includes(result.snapshot.terminalState)
      ) {
        setSnapshot(result.snapshot)
      }
    } catch {
      if (generation.current === request) {
        setSnapshot(null)
      }
    } finally {
      if (generation.current === request) {
        setPending(false)
      }
    }
  }

  return (
    <section className="space-y-2 border-t border-border pt-3" aria-label="Task attempt result">
      <Label htmlFor={inputId}>Task attempt</Label>
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          value={attemptId}
          onChange={(event) => {
            generation.current++
            setUserSelection(event.target.value)
            setSnapshot(null)
            setPending(false)
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={pending || !attemptId || !projectId || !workspaceId}
          onClick={() => void read()}
        >
          Read result
        </Button>
      </div>
      <div className="space-y-1 text-xs" aria-live="polite">
        {snapshot ? (
          <>
            <div>Attempt: {snapshot.attemptId}</div>
            <div>State: {snapshot.terminalState}</div>
            <pre className="whitespace-pre-wrap break-words font-mono">{snapshot.result}</pre>
            <dl className="space-y-1 break-all text-muted-foreground">
              <div>
                <dt className="inline">Main request: </dt>
                <dd className="inline">{snapshot.requestId}</dd>
              </div>
              <div>
                <dt className="inline">Provider thread: </dt>
                <dd className="inline">{snapshot.providerThreadId}</dd>
              </div>
              <div>
                <dt className="inline">Provider turn: </dt>
                <dd className="inline">{snapshot.providerTurnId}</dd>
              </div>
              <div>
                <dt className="inline">Result SHA-256: </dt>
                <dd className="inline">{snapshot.resultSha256}</dd>
              </div>
            </dl>
          </>
        ) : (
          <p className="text-muted-foreground">
            NOT_PROVEN — no verified result loaded for this attempt.
          </p>
        )}
      </div>
    </section>
  )
}
