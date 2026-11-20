import React, { useId, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import type {
  ContextHandoffRecipient,
  ContextHandoffTask,
  OfflineContextHandoffApi
} from '../../../../shared/shared-project-context/manual-handoff-ipc'
import type { ManualHandoffReadResult } from '../../../../shared/shared-project-context/manual-handoff-receiver'

type Handoff = Extract<ManualHandoffReadResult, { ok: true }>['value']
type ImportOutcome = { ok: true; value: Handoff } | { ok: false; reason: string }

export type ContextHandoffImportBinding = Readonly<{
  expected: ContextHandoffRecipient['expected']
  selectionGeneration: number
  open: (pin: { sha256: string }) => Promise<ImportOutcome>
}>

export function ContextHandoffRecipientRequest({
  task,
  api
}: {
  task: ContextHandoffTask
  api: Pick<OfflineContextHandoffApi, 'recipient' | 'open'>
}): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'loading' | 'unavailable' | ContextHandoffRecipient>(
    'idle'
  )
  async function prepare(): Promise<void> {
    setState('loading')
    try {
      const result = await api.recipient(task)
      setState(result.ok ? result.recipient : 'unavailable')
    } catch {
      setState('unavailable')
    }
  }
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={state === 'loading'}
        onClick={() => void prepare()}
      >
        {translate('auto.components.projectMap.prepareContextImport', 'Prepare handoff import')}
      </Button>
      {state === 'unavailable' && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'auto.components.projectMap.contextImportUnavailable',
            'This task has no approved handoff recipient.'
          )}
        </p>
      )}
      {typeof state !== 'string' && (
        <ContextHandoffImport
          projectId={task.projectId}
          taskId={task.taskId}
          binding={{
            expected: state.expected,
            selectionGeneration: state.generation,
            open: (pin) => api.open(pin, state)
          }}
        />
      )}
    </div>
  )
}

export function ContextHandoffImport({
  binding,
  projectId,
  taskId
}: {
  binding: ContextHandoffImportBinding
  projectId: string
  taskId: string
}): React.JSX.Element | null {
  if (binding.expected.projectId !== projectId || binding.expected.taskId !== taskId) {
    return null
  }
  const { contextId, revision, targetProvider } = binding.expected
  return (
    <ImportForm
      key={JSON.stringify([
        projectId,
        taskId,
        contextId,
        revision,
        targetProvider,
        binding.selectionGeneration
      ])}
      binding={binding}
    />
  )
}

function ImportForm({ binding }: { binding: ContextHandoffImportBinding }): React.JSX.Element {
  const digestId = useId()
  const [digest, setDigest] = useState('')
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<ImportOutcome>()
  const sha256 = digest.trim().toLowerCase()
  const valid = /^[a-f0-9]{64}$/.test(sha256)

  async function openHandoff(): Promise<void> {
    if (!valid || pending) {
      return
    }
    setPending(true)
    setOutcome(undefined)
    const expected = { ...binding.expected }
    try {
      const result = await binding.open({ sha256 })
      if (result.ok) {
        const item = result.value
        if (
          item.kind !== 'handoff' ||
          item.projectId !== expected.projectId ||
          item.taskId !== expected.taskId ||
          item.contextId !== expected.contextId ||
          item.revision !== expected.revision ||
          item.targetProvider !== expected.targetProvider
        ) {
          setOutcome({ ok: false, reason: 'scope_mismatch' })
          return
        }
      }
      setOutcome(result)
    } catch {
      setOutcome({ ok: false, reason: 'file_unavailable' })
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="rounded-md border border-border bg-card p-3 text-sm text-card-foreground">
      <summary className="cursor-pointer font-medium">
        {translate('auto.components.projectMap.openContextHandoff', 'Open task handoff')}
      </summary>
      <div className="mt-3 space-y-3">
        <label htmlFor={digestId} className="block text-xs text-muted-foreground">
          {translate(
            'auto.components.projectMap.receivedContextDigest',
            'SHA-256 received separately from the file'
          )}
        </label>
        <Input
          id={digestId}
          type="text"
          spellCheck={false}
          autoComplete="off"
          disabled={pending}
          value={digest}
          onChange={(event) => {
            setDigest(event.currentTarget.value)
            setOutcome(undefined)
          }}
          className="font-mono text-xs"
        />
        <Button
          type="button"
          size="sm"
          disabled={!valid || pending}
          onClick={() => void openHandoff()}
        >
          {translate('auto.components.projectMap.chooseContextHandoff', 'Choose handoff file')}
        </Button>
        {outcome?.ok ? (
          <div role="status" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.projectMap.importedContextUnverified',
                'File matches the supplied digest. Its contents are manual and unverified.'
              )}
            </p>
            <pre className="max-h-64 overflow-auto scrollbar-sleek whitespace-pre-wrap break-words rounded-md border border-border p-2 text-xs">
              {JSON.stringify(outcome.value, null, 2)}
            </pre>
          </div>
        ) : outcome && outcome.reason !== 'cancelled' ? (
          <p role="alert" className="text-xs">
            {translate(
              'auto.components.projectMap.contextHandoffOpenFailed',
              'The file could not be verified for the current task.'
            )}
          </p>
        ) : null}
      </div>
    </details>
  )
}
