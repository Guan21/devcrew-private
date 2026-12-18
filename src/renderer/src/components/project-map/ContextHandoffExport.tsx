import React, { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import type {
  ContextHandoffTask,
  OfflineContextHandoffApi
} from '../../../../shared/shared-project-context/manual-handoff-ipc'
import type { ManualContextExportPreview } from '../../../../shared/shared-project-context/manual-export-preview'

type ApprovedPreview = Extract<ManualContextExportPreview, { ok: true }>
type ReviewedBytes = Pick<ApprovedPreview, 'json' | 'selectionGeneration'>
type SaveOutcome = { ok: true; pin: { sha256: string } } | { ok: false; reason: string }

export type ContextHandoffExportBinding = Readonly<{
  preview: ApprovedPreview
  save: (reviewed: ReviewedBytes) => Promise<SaveOutcome>
}>

export function ContextHandoffPreviewRequest({
  task,
  api
}: {
  task: ContextHandoffTask
  api: Pick<OfflineContextHandoffApi, 'preview' | 'save'>
}): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'loading' | 'unavailable' | ApprovedPreview>('idle')
  async function prepare(): Promise<void> {
    setState('loading')
    try {
      const preview = await api.preview(task)
      setState(preview.ok ? preview : 'unavailable')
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
        {translate('auto.components.projectMap.prepareContextHandoff', 'Prepare task handoff')}
      </Button>
      {state === 'unavailable' && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'auto.components.projectMap.contextHandoffUnavailable',
            'No approved handoff is available for this task.'
          )}
        </p>
      )}
      {typeof state !== 'string' && (
        <ContextHandoffExport
          projectId={task.projectId}
          taskId={task.taskId}
          binding={{ preview: state, save: api.save }}
        />
      )}
    </div>
  )
}

export function ContextHandoffExport({
  binding,
  projectId,
  taskId
}: {
  binding: ContextHandoffExportBinding
  projectId: string
  taskId: string
}): React.JSX.Element | null {
  const { preview } = binding
  const { document } = preview
  if (
    document.kind !== 'handoff' ||
    document.projectId !== projectId ||
    document.taskId !== taskId
  ) {
    return null
  }
  return (
    <HandoffPreview
      key={JSON.stringify([projectId, taskId, document.contextId, preview.selectionGeneration])}
      binding={binding}
    />
  )
}

function HandoffPreview({ binding }: { binding: ContextHandoffExportBinding }): React.JSX.Element {
  const { preview, save } = binding
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<{ json: string; outcome: SaveOutcome }>()
  const outcome = result?.json === preview.json ? result.outcome : undefined

  async function saveReviewed(): Promise<void> {
    if (pending) {
      return
    }
    setPending(true)
    setResult(undefined)
    const reviewed = { json: preview.json, selectionGeneration: preview.selectionGeneration }
    try {
      setResult({ json: reviewed.json, outcome: await save(reviewed) })
    } catch {
      setResult({ json: reviewed.json, outcome: { ok: false, reason: 'file_unavailable' } })
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="rounded-md border border-border bg-card p-3 text-sm text-card-foreground">
      <summary className="cursor-pointer font-medium">
        {translate('auto.components.projectMap.reviewContextHandoff', 'Review task handoff')}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-muted-foreground">
          {translate(
            'auto.components.projectMap.contextHandoffUnverified',
            'Manual, unverified context. Check the exact contents before saving.'
          )}
        </p>
        <pre className="max-h-64 overflow-auto scrollbar-sleek whitespace-pre-wrap break-words rounded-md border border-border p-2 text-xs">
          {preview.json}
        </pre>
        <Button type="button" size="sm" disabled={pending} onClick={() => void saveReviewed()}>
          {translate('auto.components.projectMap.saveContextHandoff', 'Save handoff file')}
        </Button>
        {outcome?.ok ? (
          <p role="status" className="break-all text-xs">
            {translate(
              'auto.components.projectMap.shareContextDigest',
              'Saved. Share this SHA-256 separately from the file.'
            )}
            <code className="block">{outcome.pin.sha256}</code>
          </p>
        ) : outcome && outcome.reason !== 'cancelled' ? (
          <p role="alert" className="text-xs">
            {outcome.reason === 'destination_exists'
              ? translate(
                  'auto.components.projectMap.contextHandoffFileExists',
                  'A file already exists at that destination. Choose a new file name.'
                )
              : translate(
                  'auto.components.projectMap.contextHandoffSaveFailed',
                  'The handoff could not be saved. Review the current task and try again.'
                )}
          </p>
        ) : null}
      </div>
    </details>
  )
}
