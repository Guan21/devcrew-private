import { useEffect, useId, useRef, useState } from 'react'
import type { SessionNativeAttemptSnapshot } from '../../../../shared/session-native-attempt-result'
import type {
  SessionNativeExecutionApi,
  SessionNativeAttemptSummary
} from '../../../../shared/session-native-execution'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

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
  const [history, setHistory] = useState<readonly SessionNativeAttemptSummary[]>([])
  const generation = useRef(0)

  useEffect(() => {
    const invalidate = () => {
      generation.current++
      setSnapshot(null)
      setHistory([])
      setPending(false)
    }
    invalidate()
    const unsubscribe = api.onInvalidated(invalidate)
    return () => {
      invalidate()
      unsubscribe()
    }
  }, [api])

  const readHistory = async () => {
    if (!api.listAttempts || !projectId || !workspaceId) {
      return
    }
    const request = ++generation.current
    setSnapshot(null)
    setHistory([])
    setPending(true)
    try {
      const choices = await api.listAttempts({ projectId, workspaceId })
      if (generation.current !== request) {
        return
      }
      const valid = Array.isArray(choices)
        ? choices
            .filter(
              (item) =>
                item &&
                [item.attemptId, item.runId, item.taskId].every(
                  (id) => typeof id === 'string' && id.length > 0
                ) &&
                ['succeeded', 'failed'].includes(item.terminalState) &&
                Number.isFinite(item.receivedAt)
            )
            .slice(0, 50)
        : []
      setHistory(valid)
      setUserSelection(
        valid.some((item) => item.attemptId === attemptId) ? attemptId : (valid[0]?.attemptId ?? '')
      )
    } catch {
      if (generation.current === request) {
        setHistory([])
      }
    } finally {
      if (generation.current === request) {
        setPending(false)
      }
    }
  }
  const select = (value: string) => {
    generation.current++
    setUserSelection(value)
    setSnapshot(null)
    setPending(false)
  }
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
    <section
      className="space-y-2 border-t border-border pt-3"
      aria-label={translate(
        'auto.components.projectMap.nativeAttemptResult',
        'Task attempt result'
      )}
    >
      <Label htmlFor={inputId}>
        {translate('auto.components.projectMap.nativeAttemptLabel', 'Task attempt')}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        {api.listAttempts ? (
          <>
            <Select value={attemptId} onValueChange={select} disabled={pending}>
              <SelectTrigger id={inputId} data-native-attempt-select>
                <SelectValue
                  placeholder={translate(
                    'auto.components.projectMap.nativeAttemptHistoryHint',
                    'Read saved task history'
                  )}
                />
              </SelectTrigger>
              <SelectContent>
                {currentAttemptId &&
                  !history.some((item) => item.attemptId === currentAttemptId) && (
                    <SelectItem value={currentAttemptId}>
                      {translate(
                        'auto.components.projectMap.nativeAttemptCurrent',
                        'Current task attempt'
                      )}
                    </SelectItem>
                  )}
                {history.map((item) => (
                  <SelectItem key={item.attemptId} value={item.attemptId}>
                    {item.terminalState}{' '}
                    {translate('auto.components.projectMap.nativeAttemptRun', '· Run')}{' '}
                    {item.runId.slice(0, 8)}{' '}
                    {translate('auto.components.projectMap.nativeAttemptTask', '· Task')}{' '}
                    {item.taskId.slice(0, 8)} · {new Date(item.receivedAt).toLocaleString()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              data-native-history
              disabled={pending || !projectId || !workspaceId}
              onClick={() => void readHistory()}
            >
              {translate('auto.components.projectMap.nativeAttemptReadHistory', 'Read history')}
            </Button>
          </>
        ) : (
          <Input id={inputId} value={attemptId} onChange={(event) => select(event.target.value)} />
        )}
        <Button
          variant="outline"
          size="sm"
          data-native-read-result
          disabled={pending || !attemptId || !projectId || !workspaceId}
          onClick={() => void read()}
        >
          {translate('auto.components.projectMap.nativeAttemptReadResult', 'Read result')}
        </Button>
      </div>
      <div className="space-y-1 text-xs" aria-live="polite">
        {snapshot ? (
          <>
            <div className="font-medium">
              {translate(
                'auto.components.projectMap.nativeAttemptSaved',
                'Saved structured execution'
              )}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 break-all">
              {Object.entries({
                Project: snapshot.projectId,
                Workspace: snapshot.workspaceId,
                Run: snapshot.runId,
                Task: snapshot.taskId,
                Agent: snapshot.provider,
                'Agent instance': snapshot.agentInstanceId,
                Attempt: snapshot.attemptId
              }).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <div>
              {translate('auto.components.projectMap.nativeAttemptState', 'State:')}{' '}
              {snapshot.terminalState}
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono">{snapshot.result}</pre>
            <dl className="space-y-1 break-all text-muted-foreground">
              <div>
                <dt className="inline">
                  {translate(
                    'auto.components.projectMap.nativeAttemptRequest',
                    'Main request:'
                  )}{' '}
                </dt>
                <dd className="inline">{snapshot.requestId}</dd>
              </div>
              <div>
                <dt className="inline">
                  {translate(
                    'auto.components.projectMap.nativeAttemptSession',
                    'Provider session:'
                  )}{' '}
                </dt>
                <dd className="inline">{snapshot.providerSessionId}</dd>
              </div>
              <div>
                <dt className="inline">
                  {translate(
                    'auto.components.projectMap.nativeAttemptThread',
                    'Provider thread:'
                  )}{' '}
                </dt>
                <dd className="inline">{snapshot.providerThreadId}</dd>
              </div>
              <div>
                <dt className="inline">
                  {translate('auto.components.projectMap.nativeAttemptTurn', 'Provider turn:')}{' '}
                </dt>
                <dd className="inline">{snapshot.providerTurnId}</dd>
              </div>
              <div>
                <dt className="inline">
                  {translate(
                    'auto.components.projectMap.nativeAttemptDigest',
                    'Result SHA-256:'
                  )}{' '}
                </dt>
                <dd className="inline">{snapshot.resultSha256}</dd>
              </div>
            </dl>
          </>
        ) : (
          <p className="text-muted-foreground">
            {translate(
              'auto.components.projectMap.nativeAttemptNoResult',
              'NOT_PROVEN — no verified result loaded for this attempt.'
            )}
          </p>
        )}
      </div>
    </section>
  )
}
