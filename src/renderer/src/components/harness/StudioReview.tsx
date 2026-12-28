import { useState } from 'react'
import { Download, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import type { Coverage, ReviewIssue } from '../../../../shared/harness/studio/workflow'
import { StudioPreflight } from './StudioPreflight'
import type { Changes, reviewDraft } from './studio-rehearsal'

export type Review = ReturnType<typeof reviewDraft>
type Props = {
  review: Review
  changes: Changes
  stale: boolean
  onReview: () => void
  onLocate: (issue: ReviewIssue) => void
}

export function StudioReview({ review, changes, stale, onReview, onLocate }: Props) {
  const [message, setMessage] = useState('')
  const [file, setFile] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    setFile('')
    setMessage('')
    try {
      const result = await window.api.fs.saveDownloadedFile({
        suggestedName: 'harness-rehearsal.json',
        content: JSON.stringify({ ...review, changes }, null, 2),
        encoding: 'utf8'
      })
      if (!result.canceled) {
        setFile(result.destinationPath?.split(/[\\/]/).at(-1) ?? '')
        setMessage(translate('harness.studioSaved', 'Rehearsal saved.'))
      }
    } catch {
      setMessage(
        translate('harness.saveError', 'Unable to save the workflow. Choose another location.')
      )
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto flex items-center gap-2 font-medium">
          <ListChecks /> Workflow Review
        </h2>
        <Button size="sm" variant="outline" disabled={stale || saving} onClick={() => void save()}>
          <Download />
          {translate('harness.studioExport', 'Export plan and findings')}
        </Button>
        <Button size="sm" onClick={onReview}>
          {translate('harness.studioCheck', 'Review again')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {translate(
          'harness.studioExportNote',
          'Export includes the input, instructions and test plans in plain text. Remove sensitive data first.'
        )}
      </p>
      {message && !stale && <p role="status">{message}</p>}
      {!stale && file && review.manifest && review.coverage && (
        <StudioPreflight file={file} manifest={review.manifest} />
      )}
      {stale ? (
        <p role="status">
          {translate('harness.studioStale', 'Draft changed. Review again before exporting.')}
        </p>
      ) : (
        <>
          {review.manifest && (
            <p role="status">
              {translate(
                'harness.studioReady',
                'No blocking issues. Actual tests and acceptance are unverified.'
              )}
            </p>
          )}
          <ul className="divide-y">
            {Array.from(new Map(review.issues.map((issue) => [issue.message, issue])).values()).map(
              (issue) => (
                <li key={issue.message}>
                  <button
                    type="button"
                    onClick={() => onLocate(issue)}
                    className="flex w-full cursor-pointer items-baseline gap-3 rounded-md py-2 text-left text-xs hover:bg-accent"
                  >
                    <span
                      className={
                        issue.severity === 'block'
                          ? 'shrink-0 font-medium text-destructive'
                          : 'shrink-0 text-muted-foreground'
                      }
                    >
                      {issue.severity === 'block'
                        ? translate('harness.studioBlock', 'Blocked')
                        : issue.severity === 'wait'
                          ? translate('harness.studioWait', 'Waiting')
                          : translate('harness.studioNote', 'Note')}
                    </span>
                    <span className="min-w-0 break-all">{issue.message}</span>
                    <span className="ml-auto font-mono">{issue.target} →</span>
                  </button>
                </li>
              )
            )}
          </ul>
        </>
      )}
      {changes.length > 0 && (
        <details open>
          <summary className="cursor-pointer text-xs font-medium">
            {translate('harness.studioDiff', 'Changes since first review')}
          </summary>
          {changes.map(({ label, before, after }) => (
            <div key={label} className="mt-2 break-all text-xs">
              <strong>{label}</strong>
              <del className="block text-muted-foreground">{before || '—'}</del>
              <ins>{after || '—'}</ins>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}

export function CoverageEditor({
  rows,
  review,
  onChange
}: {
  rows: Coverage[]
  review: Review
  onChange: (rows: Coverage[]) => void
}) {
  function change(index: number, next: Coverage) {
    onChange(rows.map((row, i) => (i === index ? next : row)))
  }
  return (
    <section className="space-y-3">
      <h2 className="font-medium">
        {translate('harness.studioCoverage', 'Acceptance criteria and planned tests')}
      </h2>
      {rows.map((row, index) => (
        <div key={row.acId} className="space-y-1.5 rounded-lg border p-3">
          <label htmlFor={`plan-${row.acId}`} className="block break-all text-xs">
            <span className="font-mono">
              {row.acId} → {row.taskId} → {row.testId}
            </span>
            <span className="ml-2">{review.pbi.criteria[index]?.text}</span>
          </label>
          <Input
            id={`plan-${row.acId}`}
            maxLength={4000}
            placeholder={translate('harness.studioPlan', 'Describe the test and expected outcome')}
            value={row.plan}
            onChange={(e) => change(index, { ...row, plan: e.target.value, exception: undefined })}
          />
          {!row.plan.trim() && (
            <details open={!!row.exception}>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {translate('harness.studioException', 'Record a manual exception')}
              </summary>
              <Input
                aria-label={translate('harness.studioReason', 'Reason for exception')}
                maxLength={1000}
                value={row.exception ?? ''}
                onChange={(e) => change(index, { ...row, exception: e.target.value })}
              />
            </details>
          )}
        </div>
      ))}
    </section>
  )
}
