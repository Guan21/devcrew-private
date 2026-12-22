import { useEffect, useRef, useState } from 'react'
import type {
  IsolatedTaskReceiptApi,
  IsolatedTaskReceiptResult,
  TaskCreateReceipt
} from '../../../../shared/isolated-task-create-receipt'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'

type Props = { api: IsolatedTaskReceiptApi; projectId: string; runId: string }
const fields = [
  'version',
  'projectId',
  'runId',
  'operationId',
  'taskId',
  'runIncarnation',
  'provenance',
  'committed'
].sort()
function validReceipt(
  value: IsolatedTaskReceiptResult,
  scope: Props,
  operationId: string
): TaskCreateReceipt | null {
  if (
    !value ||
    value.status !== 'ready' ||
    value.authorization !== 'injected_test_policy' ||
    Object.keys(value).sort().join() !== 'authorization,receipt,status'
  ) {
    return null
  }
  const receipt = value.receipt
  if (
    !receipt ||
    Object.keys(receipt).sort().join() !== fields.join() ||
    receipt.version !== 1 ||
    receipt.committed !== true ||
    receipt.provenance !== 'main_logical_task_create' ||
    receipt.projectId !== scope.projectId ||
    receipt.runId !== scope.runId ||
    receipt.operationId !== operationId ||
    ![receipt.taskId, receipt.runIncarnation].every(
      (value) => typeof value === 'string' && value.length > 0 && value.length <= 256
    )
  ) {
    return null
  }
  return receipt
}

export function TaskCreateReceiptControls(props: Props): React.JSX.Element | null {
  const [binding, setBinding] = useState({ api: props.api, revision: 0 })
  if (binding.api !== props.api) {
    setBinding({ api: props.api, revision: binding.revision + 1 })
    return null
  }
  if (props.api.authorization !== 'injected_test_policy') {
    return null
  }
  return (
    <ReceiptOperation
      key={JSON.stringify([props.projectId, props.runId, binding.revision])}
      {...props}
    />
  )
}

function ReceiptOperation({ api, projectId, runId }: Props): React.JSX.Element {
  const generation = useRef(0)
  const locked = useRef(false)
  const operation = useRef<string | null>(null)
  const [spec, setSpec] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<TaskCreateReceipt | null>(null)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let invalidated = false
    const retire = () => {
      generation.current++
      locked.current = true
      operation.current = null
    }
    const revoke = () => {
      if (invalidated) {
        return
      }
      invalidated = true
      retire()
      setAttempted(true)
      setReceipt(null)
      setBusy(false)
      setSpec('')
      setMessage('Task receipt unavailable. Authorization invalidated.')
      void api.revoke().catch(() => {})
    }
    const unsubscribe = api.onInvalidated(revoke)
    return () => {
      invalidated = true
      retire()
      unsubscribe()
      void api.revoke().catch(() => {})
    }
  }, [api])

  const accept = (value: IsolatedTaskReceiptResult, operationId: string) => {
    const next = validReceipt(value, { api, projectId, runId }, operationId)
    setReceipt(next)
    setMessage(next ? '' : 'Task receipt unavailable.')
  }
  const create = async () => {
    if (locked.current || !spec.trim()) {
      return
    }
    locked.current = true
    setAttempted(true)
    setBusy(true)
    setReceipt(null)
    const request = ++generation.current
    try {
      const prepared = await api.prepare({ projectId, runId, spec: spec.trim() })
      if (request !== generation.current) {
        return
      }
      if (
        !prepared ||
        Object.keys(prepared).join() !== 'operationId' ||
        typeof prepared.operationId !== 'string' ||
        !prepared.operationId ||
        prepared.operationId.length > 256
      ) {
        setMessage('Task receipt unavailable.')
        return
      }
      operation.current = prepared.operationId
      const value = await api.commit({ projectId, runId, operationId: prepared.operationId })
      if (request === generation.current) {
        accept(value, prepared.operationId)
      }
    } catch {
      if (request === generation.current) {
        setMessage('Task receipt unavailable. This operation cannot be retried.')
      }
    } finally {
      if (request === generation.current) {
        setBusy(false)
      }
    }
  }
  const read = async () => {
    const operationId = operation.current
    if (!operationId || busy) {
      return
    }
    const request = ++generation.current
    setBusy(true)
    setReceipt(null)
    try {
      const value = await api.read({ projectId, runId, operationId })
      if (request === generation.current) {
        accept(value, operationId)
      }
    } catch {
      if (request === generation.current) {
        setMessage('Task receipt unavailable.')
      }
    } finally {
      if (request === generation.current) {
        setBusy(false)
      }
    }
  }
  const revoke = () => {
    generation.current++
    operation.current = null
    locked.current = true
    setReceipt(null)
    setAttempted(true)
    setBusy(false)
    setSpec('')
    setMessage('Task receipt unavailable. Authorization revoked.')
    void api.revoke().catch(() => {})
  }
  return (
    <section
      aria-label={translate(
        'auto.components.projectMap.isolatedTaskReceipt',
        'Isolated Task receipt'
      )}
      className="space-y-2 border-t border-border pt-3"
    >
      <p className="text-xs text-muted-foreground">
        {translate(
          'auto.components.projectMap.isolatedTaskPolicy',
          'Isolated test authorization: injected_test_policy. Production authorization unavailable.'
        )}
      </p>
      <Textarea
        aria-label={translate(
          'auto.components.projectMap.isolatedTaskSpec',
          'Logical Task specification'
        )}
        value={spec}
        disabled={attempted}
        onChange={(event) => setSpec(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          data-task-receipt-create
          size="sm"
          disabled={attempted || !spec.trim()}
          onClick={() => void create()}
        >
          {translate(
            'auto.components.projectMap.isolatedTaskCreate',
            'Create logical Task and read receipt'
          )}
        </Button>
        <Button
          data-task-receipt-read
          size="sm"
          variant="outline"
          disabled={!operation.current || busy}
          onClick={() => void read()}
        >
          {translate('auto.components.projectMap.isolatedTaskRead', 'Read this receipt')}
        </Button>
        <Button
          data-task-receipt-revoke
          size="sm"
          variant="ghost"
          disabled={!attempted}
          onClick={revoke}
        >
          {translate('auto.components.projectMap.isolatedTaskRevoke', 'Revoke receipt access')}
        </Button>
      </div>
      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {receipt && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'auto.components.projectMap.isolatedTaskCommitted',
            'Logical Task record committed: {{taskId}}. Agent identity unavailable. Execution identity unavailable.',
            { taskId: receipt.taskId }
          )}
        </p>
      )}
    </section>
  )
}
