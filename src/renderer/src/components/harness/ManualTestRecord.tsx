import { useState } from 'react'
import type { ExecutionReport } from '../../../../shared/harness/report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'

type Dispatch = { id: string; taskId: string; dispatchId: string }
const initial = {
  candidate: '',
  command: '',
  exitCode: '',
  criteria: '',
  evidence: '',
  conclusion: ''
}
export type TestRecord = Dispatch &
  Pick<ExecutionReport, 'run' | 'digest' | 'executionDigest' | 'worktree' | 'maxParallel'> &
  Omit<typeof initial, 'exitCode'> & {
    version: 1
    source: 'manual'
    snapshot: ExecutionReport['source']
    recordedAt: string
    exitCode: number
  }

export function ManualTestRecord({
  report,
  task,
  saving,
  save
}: {
  report: ExecutionReport
  task: Dispatch
  saving: boolean
  save: (record: TestRecord) => void
}) {
  const [draft, setDraft] = useState(initial)
  const code = draft.exitCode.trim()
  const exitCode = /^-?\d+$/.test(code) ? Number(code) : Number.NaN
  const valid = Number.isSafeInteger(exitCode)
  const ready = valid && Object.values(draft).every((value) => value.trim())
  const { run, digest, executionDigest, worktree, maxParallel } = report
  function field(name: keyof typeof draft, label: string) {
    return (
      <Label className="flex-col items-stretch gap-1 text-xs">
        {label}
        <Input
          name={name}
          value={draft[name]}
          maxLength={name === 'exitCode' ? 17 : 512}
          aria-invalid={name === 'exitCode' && !!code && !valid}
          spellCheck={false}
          onChange={(event) => setDraft({ ...draft, [name]: event.target.value })}
        />
      </Label>
    )
  }
  return (
    <details className="space-y-2 rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        {translate('harness.manualCheck', 'Manual test check')} · {task.id}
      </summary>
      <code className="block select-text">
        {task.taskId} · {task.dispatchId}
      </code>
      <p className="text-muted-foreground">
        {translate(
          'harness.checkHint',
          'Use redacted details only. This separate record cannot approve a run or change the execution report.'
        )}
      </p>
      {field('candidate', translate('harness.checkCandidate', 'Exact candidate version'))}
      {field('command', translate('harness.checkCommand', 'Test command'))}
      <div className="grid grid-cols-2 gap-2">
        {field('exitCode', translate('harness.checkCode', 'Exit code'))}
        {field('criteria', translate('harness.checkCriteria', 'Acceptance criteria IDs'))}
      </div>
      {field('evidence', translate('harness.checkEvidence', 'Test output reference'))}
      {field('conclusion', translate('harness.checkDecision', 'Reviewer conclusion'))}
      {valid && (
        <p role="status">
          {exitCode === 0
            ? translate(
                'harness.checkOutput',
                'Check test output before deciding whether tests passed.'
              )
            : translate('harness.checkFailed', 'Command failed · Check the test output.')}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!ready || saving}
        onClick={() =>
          save({
            version: 1,
            source: 'manual',
            snapshot: report.source,
            recordedAt: new Date().toISOString(),
            run,
            digest,
            executionDigest,
            worktree,
            maxParallel,
            ...task,
            ...draft,
            exitCode
          })
        }
      >
        {translate('harness.checkSave', 'Save test record')}
      </Button>
    </details>
  )
}
