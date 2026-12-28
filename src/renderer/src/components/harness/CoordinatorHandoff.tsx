import { CoordinatorGuide } from './CoordinatorGuide'
import { useState } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { coordinatorCommands, runInput } from './coordinator-commands'
import { HarnessMapLink } from './HarnessMapLink'
import { LiveHarness } from './LiveHarness'
import { LocalWorktreePicker } from './LocalWorktreePicker'
import { ExecutionReportPanel } from './ExecutionReport'
import type { DesktopPlan } from './desktop-plan'

function Command({
  text,
  label,
  disabled = false
}: {
  text: string
  label: string
  disabled?: boolean
}) {
  async function copy() {
    try {
      await window.api.ui.writeClipboardText(text)
      toast.success(translate('harness.copied', 'Command copied'))
    } catch {
      toast.error(
        translate('harness.copyFailed', 'Could not copy the command. Select the text manually.')
      )
    }
  }
  return (
    <div className="space-y-2 rounded-lg border p-3">
      {!disabled && (
        <code className="block select-text text-xs [overflow-wrap:anywhere]">{text}</code>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => void copy()}
      >
        <Copy />
        {label}
      </Button>
    </div>
  )
}

export const initialTarget = { run: '', worktree: '', parallel: '1' }
export function CoordinatorHandoff({
  file,
  plan,
  target,
  setTarget
}: {
  file: string
  plan: DesktopPlan
  target: typeof initialTarget
  setTarget: (target: typeof initialTarget) => void
}) {
  const [receipt, setReceipt] = useState('')
  const { digest } = plan
  const [confirmed, setConfirmed] = useState(false)
  const linux =
    window.api?.platform?.get?.()?.platform === 'linux' || navigator.userAgent.includes('Linux')
  const commands = coordinatorCommands({
    manifest: plan.manifest,
    file,
    digest,
    ...target,
    receipt,
    linux
  })
  function field(key: keyof typeof target, label: string, hint: string) {
    return (
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`harness-${key}`}>{label}</Label>
        <Input
          id={`harness-${key}`}
          value={target[key]}
          placeholder={hint}
          spellCheck={false}
          onChange={(event) => {
            setTarget({
              ...target,
              [key]: key === 'run' ? runInput(event.target.value) : event.target.value
            })
            setReceipt('')
            setConfirmed(false)
          }}
        />
      </div>
    )
  }
  const progress = commands?.progress
  return (
    <div className="space-y-3 text-sm">
      <p className="break-all font-mono">{file}</p>
      <CoordinatorGuide />
      <p className="text-xs text-muted-foreground">
        {translate(
          'harness.instructions',
          'Confirm the terminal and CLI belong to this desktop installation. Use a local coordinator in the saved file’s private folder. Check the bound Run with orca orchestration run-current --json. Choose a secondary local worktree. Copying a command does not run it.'
        ).replace('orca orchestration', linux ? 'orca-ide orchestration' : 'orca orchestration')}
      </p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
        {field(
          'run',
          translate('harness.run', 'Run ID'),
          translate('harness.useRunResult', 'Paste a Run ID or run-current JSON')
        )}
        <div className="max-w-32">
          {field('parallel', translate('harness.parallel', 'Parallelism'), '1–4')}
        </div>
      </div>
      {field(
        'worktree',
        translate('harness.worktree', 'Worktree identity'),
        'identity:wt2:local:…'
      )}
      <LocalWorktreePicker
        onPick={(worktree) => {
          setTarget({ ...target, worktree })
          setReceipt('')
          setConfirmed(false)
        }}
      />
      {!commands && target.worktree && target.run && (
        <p role="alert" className="text-xs text-destructive">
          {translate(
            'harness.badTarget',
            'Check the local identity, Run ID and parallelism (1–4).'
          )}
        </p>
      )}
      {commands && (
        <>
          {window.api?.harnessControl && (
            <>
              <HarnessMapLink
                target={{
                  digest,
                  run: target.run,
                  worktree: target.worktree,
                  maxParallel: Number(target.parallel)
                }}
              />
              <LiveHarness
                key={commands.connect}
                connect={commands.connect}
                plan={plan}
                target={{
                  digest,
                  run: target.run,
                  worktree: target.worktree,
                  maxParallel: Number(target.parallel)
                }}
              />
              <Command
                text={commands.connect}
                label={translate('harness.copyConnect', 'Copy connection command')}
              />
              <p className="text-xs text-muted-foreground">
                {translate(
                  'harness.liveHint',
                  'Keep the coordinator open for desktop control. Pausing stops new starts only. To work manually, use the commands below instead.'
                )}
              </p>
            </>
          )}
          <details className="space-y-3" open={!window.api?.harnessControl}>
            <summary className="cursor-pointer text-xs font-medium">
              {translate('harness.manualCommands', 'Manual commands and receipts')}
            </summary>
            <div className="grid gap-2 sm:grid-cols-2">
              <Command
                text={commands.plan}
                label={translate('harness.plan', 'Copy plan command')}
              />
              <Command
                text={commands.status}
                label={translate('harness.status', 'Copy status command')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="harness-receipt">
                {translate('harness.receipt', 'Paste the CLI JSON result')}
              </Label>
              <Textarea
                id="harness-receipt"
                spellCheck={false}
                className="h-20 font-mono text-xs"
                value={receipt}
                onChange={(e) => {
                  setReceipt(e.target.value)
                  setConfirmed(false)
                }}
                aria-invalid={!!commands.invalidReceipt}
              />
              {commands.invalidReceipt && (
                <p role="alert" className="text-xs text-destructive">
                  {translate(
                    'harness.mismatch',
                    'The result is invalid or does not match this workflow and target. Check the CLI version and options.'
                  )}
                </p>
              )}
              {progress && (
                <p role="status" className="text-xs">
                  {translate(
                    'harness.report',
                    'Pasted report · {{status}} · {{done}} of {{total}} completed',
                    { status: progress.status, done: progress.completed, total: progress.total }
                  )}
                  {progress.totalEstimatedUsdCents !== undefined &&
                    translate('harness.reportCost', ' · {{total}}¢ estimated', {
                      total: progress.totalEstimatedUsdCents
                    })}
                </p>
              )}
            </div>
            {commands.approved && (
              <>
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="harness-confirm"
                    checked={confirmed}
                    onCheckedChange={(value) => setConfirmed(value === true)}
                  />
                  <Label htmlFor="harness-confirm" className="text-xs leading-relaxed">
                    {translate(
                      'harness.confirm',
                      'I reviewed the tasks, target and allowance. Running the command can change files and incur charges. The coordinator rechecks approval.'
                    )}
                  </Label>
                </div>
                <Command
                  text={commands.approved}
                  disabled={!confirmed}
                  label={
                    commands.action === 'resume'
                      ? translate('harness.copyResume', 'Copy resume command')
                      : translate('harness.copyStart', 'Copy start command')
                  }
                />
              </>
            )}
            {progress && <ExecutionReportPanel plan={plan} receipt={receipt} />}
            <Command
              text={commands.report}
              label={translate('harness.saveReadOnly', 'Copy report command')}
            />
          </details>
        </>
      )}
    </div>
  )
}
