import { useEffect, useRef, useState } from 'react'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import {
  RECORDED_TASK_STATUSES,
  type LocalRunRecords,
  type RecordedTaskStatus
} from '../../../../shared/local-run-records'
import type { RunProjectAssignmentApi } from '../../../../shared/run-project-assignment'
import { Button } from '../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

const statusLabel: Record<RecordedTaskStatus, string> = {
  pending: 'Pending (recorded)',
  ready: 'Ready (recorded)',
  dispatched: 'Dispatched; start unverified',
  completed: 'Completed in database; success unverified',
  failed: 'Failed (recorded)',
  blocked: 'Blocked (recorded)'
}
type Props = { projectId: string; api?: RunProjectAssignmentApi }

export function LocalRunRecordsPanel(props: Props): React.JSX.Element | null {
  if (getOrcaBuildProfile() === 'corporate') {
    return null
  }
  return <RecordsContent {...props} />
}

function RecordsContent({
  projectId,
  api = window.api.runProjectAssignment
}: Props): React.JSX.Element | null {
  const generation = useRef(0)
  const [options, setOptions] = useState<{ projectId: string; runs: { id: string }[] } | null>(null)
  const [runId, setRunId] = useState('')
  const [result, setResult] = useState<LocalRunRecords | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('Choose a Run and read its current local records.')
  useEffect(() => {
    let disposed = false
    const retire = () => {
      generation.current++
    }
    retire()
    setOptions(null)
    setResult(null)
    setRunId('')
    setBusy(false)
    setMessage('Choose a Run and read its current local records.')
    const clear = () => {
      generation.current++
      setResult(null)
      setBusy(false)
      setMessage('Run declaration changed. Refresh records; reconfirm the declaration if required.')
    }
    const unsubscribe = api.onRecordsInvalidated?.(clear)
    const load = () => {
      void api
        .options()
        .then((value) => {
          if (!disposed && value.enabled && api.records) {
            setOptions({ projectId, runs: value.runs.slice(0, 100) })
            setRunId(value.runs[0]?.id ?? '')
          }
        })
        .catch(() => {
          if (!disposed) {
            setMessage('Local Run records are unavailable.')
          }
        })
    }
    let loadTimer: ReturnType<typeof setTimeout> | undefined
    const loaded = () => {
      loadTimer = setTimeout(load, 0)
    }
    if (document.readyState === 'complete') {
      load()
    } else {
      window.addEventListener('load', loaded, { once: true })
    }
    return () => {
      disposed = true
      retire()
      window.removeEventListener('load', loaded)
      clearTimeout(loadTimer)
      unsubscribe?.()
    }
  }, [api, projectId])
  useEffect(() => {
    if (!result) {
      return
    }
    const timer = setTimeout(() => {
      generation.current++
      setResult(null)
      setBusy(false)
      setMessage('Local record snapshot expired. Read records again.')
    }, 15_000)
    return () => clearTimeout(timer)
  }, [result])

  const read = async () => {
    if (!api.records || !runId) {
      return
    }
    const request = ++generation.current
    setResult(null)
    setMessage('Reading local records...')
    setBusy(true)
    try {
      const value = await api.records({ projectId, runId })
      if (request !== generation.current) {
        return
      }
      if (value.projectId !== projectId || value.runId !== runId) {
        throw new Error('Scope mismatch')
      }
      if (!['ready', 'unavailable', 'revoked', 'error'].includes(value.status)) {
        throw new Error('Unknown status')
      }
      if (
        value.status === 'ready' &&
        (value.association !== 'user_declared' ||
          value.source !== 'committed_local_database' ||
          value.agentIdentity !== 'unavailable' ||
          value.executionIdentity !== 'unavailable' ||
          value.taskProjectOwnership !== 'unverified' ||
          !Number.isSafeInteger(value.revision) ||
          value.revision < 1 ||
          typeof value.truncated !== 'boolean' ||
          !Array.isArray(value.tasks) ||
          value.tasks.length > 100 ||
          value.tasks.some(
            (task) =>
              typeof task.taskId !== 'string' ||
              !task.taskId ||
              task.taskId.length > 256 ||
              /[\p{Cc}\p{Cf}]/u.test(task.taskId) ||
              !RECORDED_TASK_STATUSES.includes(task.recordedStatus)
          ))
      ) {
        throw new Error('Unsupported records')
      }
      setResult(value)
      setMessage('')
    } catch {
      if (request === generation.current) {
        setMessage('Local records could not be read. No previous records are shown.')
      }
    } finally {
      if (request === generation.current) {
        setBusy(false)
      }
    }
  }

  if (options?.projectId !== projectId) {
    return null
  }
  const current = result?.projectId === projectId && result.runId === runId ? result : null
  return (
    <section
      aria-label="Local Run records"
      className="mx-5 mt-4 shrink-0 space-y-2 rounded-lg border border-border bg-card p-4 text-card-foreground md:mx-6"
    >
      <h2 className="text-sm font-medium">Local Run records</h2>
      <p className="text-xs text-muted-foreground">
        Run → Project: user_declared organization. This snapshot is not live team state or verified
        execution.
      </p>
      <div className="flex flex-wrap gap-2">
        <Select
          value={runId}
          onValueChange={(value) => {
            generation.current++
            setRunId(value)
            setResult(null)
            setBusy(false)
          }}
        >
          <SelectTrigger aria-label="Local Run">
            <SelectValue placeholder="Choose a Run" />
          </SelectTrigger>
          <SelectContent>
            {options.runs.map((run) => (
              <SelectItem key={run.id} value={run.id}>
                {run.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          data-read-local-records
          size="sm"
          variant="outline"
          disabled={!runId || busy}
          onClick={() => void read()}
        >
          Read records
        </Button>
      </div>
      {options.runs.length === 0 && (
        <p className="text-xs text-muted-foreground">No eligible local Runs.</p>
      )}
      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {current?.status === 'revoked' && (
        <p role="status" className="text-xs text-muted-foreground">
          Run declaration revoked. No task records are shown.
        </p>
      )}
      {current?.status === 'unavailable' && (
        <p role="status" className="text-xs text-muted-foreground">
          Local records unavailable:{' '}
          {current.reason === 'reconfirmation_required'
            ? 'Run declaration needs reconfirmation.'
            : 'No current declaration for this Project and Run.'}
        </p>
      )}
      {current?.status === 'error' && (
        <p role="alert" className="text-xs text-muted-foreground">
          Local records could not be read.
        </p>
      )}
      {current?.status === 'ready' && (
        <>
          <p className="text-xs text-muted-foreground">
            Task → Run: recorded in local database. Task Project ownership unverified. Agent
            identity unavailable. Execution identity unavailable.
          </p>
          {current.tasks.length === 0 && (
            <p className="text-xs text-muted-foreground">No task records in this Run.</p>
          )}
          <ul className="max-h-48 space-y-1 overflow-auto scrollbar-sleek text-xs">
            {current.tasks.map((task) => (
              <li key={task.taskId}>
                {task.taskId} · {statusLabel[task.recordedStatus]}
              </li>
            ))}
          </ul>
          {current.truncated && (
            <p className="text-xs text-muted-foreground">Showing the first 100 task records.</p>
          )}
        </>
      )}
    </section>
  )
}
