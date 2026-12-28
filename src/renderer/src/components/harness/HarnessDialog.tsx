import { useState } from 'react'
import { ArrowLeft, ArrowRight, Download, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { desktopPlan, importWorkflow, type DesktopPlan } from './desktop-plan'
import { HarnessEditor, draftSource, initialDraft, type Draft } from './HarnessEditor'
import { HarnessReview } from './HarnessReview'
import { CoordinatorHandoff, initialTarget } from './CoordinatorHandoff'
import { isCoordinatorFile } from './coordinator-commands'
import { HarnessTemplates } from './HarnessTemplates'
import { ExecutionReportPanel } from './ExecutionReport'

export default function HarnessDialog({ onOpenStudio }: { onOpenStudio?: () => void }) {
  const [draft, setDraft] = useState(initialDraft)
  const [plan, setPlan] = useState<DesktopPlan>()
  const [file, setFile] = useState('')
  const [target, setTarget] = useState(initialTarget)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const empty = !draft.source && !draft.goal && !draft.acceptance && !draft.constraints
  function loadTemplate(source: string) {
    setDraft({ ...initialDraft, mode: 'import', source })
    setError('')
  }
  function change(patch: Partial<Draft>) {
    setDraft({ ...draft, ...patch })
    setError('')
  }
  async function load(input: File) {
    setBusy(true)
    try {
      const source = await importWorkflow(input)
      change({ source, importedName: input.name })
    } catch {
      setError(
        /^pbi(?:[-_]\d+)?\.(?:md|markdown)$/i.test(input.name)
          ? translate(
              'harness.pbiImport',
              'This looks like a PBI. Open Harness Studio and use the PBI input instead.'
            )
          : translate(
              'harness.badImport',
              'Cannot import this file. Check the format, UTF-8 encoding, task graph and 64 KiB limit.'
            )
      )
    } finally {
      setBusy(false)
    }
  }
  async function preview() {
    setBusy(true)
    setError('')
    try {
      setPlan(await desktopPlan(draftSource(draft)))
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : translate('harness.badPlan', 'Check the workflow and limits.')
      )
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!plan) {
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await window.api.fs.saveDownloadedFile({
        suggestedName: `harness-${plan.digest.slice(0, 12)}.json`,
        content: plan.content,
        encoding: 'utf8'
      })
      if (!result.canceled) {
        const filename = result.destinationPath.split(/[\\/]/).at(-1) ?? ''
        if (isCoordinatorFile(filename)) {
          setFile(filename)
        } else {
          setError(
            translate(
              'harness.rename',
              'Saved. For command preparation, save again using a simple .json filename with letters, numbers, underscores or hyphens.'
            )
          )
        }
      }
    } catch {
      setError(
        translate('harness.saveError', 'Unable to save the workflow. Choose another location.')
      )
    } finally {
      setBusy(false)
    }
  }
  const ready =
    draft.mode === 'guided' ? draft.goal.trim() && draft.acceptance.trim() : draft.source.trim()
  return (
    <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
      <DialogHeader className="gap-1 border-b px-6 py-4 pr-12">
        <DialogTitle className="flex items-center gap-2">
          <Workflow className="size-5 text-muted-foreground" />
          {file
            ? translate('harness.handoff', 'Local coordinator')
            : plan
              ? translate('harness.reviewHeading', 'Review workflow')
              : translate('harness.title', 'Build a Harness')}
        </DialogTitle>
        <DialogDescription>
          {file
            ? translate('harness.manual', 'Commands run only in the terminal you choose.')
            : plan
              ? translate(
                  'harness.verify',
                  'Expand each step to check its instructions before saving.'
                )
              : translate(
                  'harness.intro',
                  'Plan implementation, tests and review locally. No workers start here.'
                )}
        </DialogDescription>
      </DialogHeader>
      <div
        key={file ? 'handoff' : plan ? 'review' : 'edit'}
        className="scrollbar-sleek min-h-0 overflow-y-auto px-6 py-4"
      >
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {!plan && empty && <HarnessTemplates onLoad={loadTemplate} />}
          {!plan ? (
            <HarnessEditor draft={draft} change={change} load={(input) => void load(input)} />
          ) : (
            <>
              {file ? (
                <CoordinatorHandoff file={file} plan={plan} target={target} setTarget={setTarget} />
              ) : (
                <>
                  <HarnessReview plan={plan} />
                  <ExecutionReportPanel plan={plan} key={plan.digest} />
                  <HarnessTemplates plan={plan} onLoad={loadTemplate} />
                </>
              )}
              <p
                className="select-text break-all font-mono text-xs text-muted-foreground"
                data-manifest-digest={plan.digest}
              >
                {translate('harness.digest', 'SHA-256 · {{digest}}', { digest: plan.digest })}
              </p>
            </>
          )}
        </fieldset>
      </div>
      {error && (
        <p role="alert" className="px-6 pb-3 text-xs text-destructive">
          {error}
        </p>
      )}
      <DialogFooter className="flex-wrap items-center border-t px-6 py-4">
        {!plan && empty && onOpenStudio && (
          <Button type="button" variant="outline" disabled={busy} onClick={onOpenStudio}>
            {translate('harness.openStudio', 'Open Harness Studio')}
          </Button>
        )}
        {plan && (
          <Button
            type="button"
            variant="ghost"
            className="sm:mr-auto"
            disabled={busy}
            onClick={() => {
              setError('')
              if (file) {
                setFile('')
              } else {
                setPlan(undefined)
                setTarget(initialTarget)
              }
            }}
          >
            <ArrowLeft />
            {file ? translate('harness.back', 'Back to review') : translate('harness.edit', 'Edit')}
          </Button>
        )}
        {!plan && (
          <Button type="button" disabled={busy || !ready} onClick={() => void preview()}>
            {translate('harness.preview', 'Preview workflow')}
            <ArrowRight />
          </Button>
        )}
        {plan && !file && (
          <>
            {draft.mode === 'import' && isCoordinatorFile(draft.importedName) && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setFile(draft.importedName)}
              >
                {translate('harness.existing', 'Use imported file')}
              </Button>
            )}
            <Button type="button" disabled={busy} onClick={() => void save()}>
              <Download />
              {translate('harness.save', 'Save JSON')}
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  )
}
