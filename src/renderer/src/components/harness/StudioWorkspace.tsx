import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { ReviewIssue } from '../../../../shared/harness/studio/workflow'
import HarnessCanvas from './canvas/HarnessCanvas'
import { StudioTemplate } from './StudioTemplate'
import { studioManifest } from '../../../../shared/harness/studio/workflow'
import ReviewSuggestions from './session/ReviewSuggestions'
import { StudioInput } from './StudioInput'
import { StudioReview, CoverageEditor, type Review } from './StudioReview'
import { changesSince, reviewDraft, type Rehearsal } from './studio-rehearsal'

export default function StudioWorkspace({ initial }: { initial: Rehearsal }) {
  const [locked, setLocked] = useState(false)
  const [draft, setDraft] = useState(initial)
  const [selected, setSelected] = useState(initial.manifest.tasks[0].id)
  const [editing, setEditing] = useState(!!initial.coverage)
  const [base, setBase] = useState<Review | undefined>(() =>
    initial.coverage ? undefined : reviewDraft(initial)
  )
  const [review, setReview] = useState(base)
  const [checked, setChecked] = useState(initial)
  const [preview, setPreview] = useState(false)
  const graph = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  const stale = checked !== draft
  function check() {
    checkDraft(draft)
  }
  function checkDraft(current: Rehearsal) {
    const next = reviewDraft(current)
    if (!base) {
      setBase(next)
    }
    setDraft(current)
    setReview(next)
    setChecked(current)
    setEditing(false)
    setPreview(false)
    heading.current?.scrollIntoView?.({ block: 'start' })
  }
  function locate(issue: ReviewIssue) {
    if (locked) {
      return
    }
    if (issue.target === 'pbi') {
      setEditing(true)
      return
    }
    setSelected(issue.target)
    const plan = issue.acId && document.getElementById(`plan-${issue.acId}`)
    if (plan) {
      plan.focus()
      return
    }
    graph.current?.scrollIntoView?.({ block: 'start' })
  }
  const canReuse =
    !draft.coverage &&
    studioManifest().tasks.every(({ id, role }) =>
      draft.manifest.tasks.some((task) => task.id === id && task.role === role)
    )
  const stage = review?.stages.find((s) => s.id === selected)
  const invalidPbi = review?.issues.some((i) => i.target === 'pbi' && i.severity === 'block')
  const changes = base ? changesSince(base, draft) : []
  return (
    <div ref={heading} className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto break-all font-medium">{draft.manifest.name}</h2>
        {canReuse && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setDraft({ ...draft, source: 'paste', input: '', coverage: [] })
              setEditing(true)
              setPreview(false)
              setBase(undefined)
              setReview(undefined)
            }}
          >
            {translate('harness.studioNewPbi', 'Use with a new PBI')}
          </Button>
        )}
        {!locked && draft.coverage && review && (
          <Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>
            {editing
              ? translate('harness.studioReturn', 'Return to review')
              : translate('harness.studioInput', 'Review input')}
          </Button>
        )}
        {!editing && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (stale) {
                check()
              }
              setPreview(!preview || stale)
            }}
          >
            {translate('harness.studioPreview', 'Local rehearsal')}
          </Button>
        )}
      </div>
      {editing || !review ? (
        <StudioInput
          draft={draft}
          onChange={(next) => {
            setDraft(next)
            setBase(undefined)
            setReview(undefined)
            setPreview(false)
          }}
          onConfirm={check}
        />
      ) : (
        <>
          <p className="break-all text-xs text-muted-foreground">
            {review.pbi.feature && <strong>{review.pbi.feature} · </strong>}
            {locked
              ? translate(
                  'harness.studioLocked',
                  'Execution version locked. Check live status before reconnecting.'
                )
              : translate(
                  'harness.studioDraftMode',
                  'Local review starts no agents. Only a verified coordinator can request execution.'
                )}
          </p>
          <StudioReview
            key={stale ? 'changed' : 'checked'}
            review={review}
            stale={stale}
            changes={changes}
            locked={locked}
            onLock={setLocked}
            onReview={check}
            onLocate={locate}
          />
          {!locked && !stale && review.coverage && (
            <ReviewSuggestions
              review={review}
              onChange={(manifest) => checkDraft({ ...draft, manifest })}
            />
          )}
          {preview && !stale && (
            <section className="space-y-2 rounded-lg border p-3 text-xs">
              <h3 className="font-medium">
                {translate('harness.studioFiles', 'Planned reads → writes and manual checks')}
              </h3>
              {review.order.length ? (
                <ol className="list-inside list-decimal space-y-2">
                  {review.stages.map((s) => (
                    <li key={s.id} className="break-all">
                      <strong>{s.label}</strong> · {s.inputs.join(', ')} → {s.outputs.join(', ')} ·{' '}
                      {s.approval}
                    </li>
                  ))}
                </ol>
              ) : (
                <p>
                  {translate('harness.studioInvalid', 'Resolve graph errors to view the order.')}
                </p>
              )}
              <ul className="list-inside list-disc space-y-1 text-muted-foreground">
                {review.executionConditions.map((condition) => (
                  <li key={condition}>{condition}</li>
                ))}
              </ul>
            </section>
          )}
          <div ref={graph} className="space-y-2">
            <HarnessCanvas
              manifest={draft.manifest}
              onChange={(manifest) => setDraft({ ...draft, manifest })}
              selectedId={selected}
              onSelect={setSelected}
              readOnly={locked}
              layoutKey={draft.layoutKey}
            />
            {stage && (
              <p className="break-all text-xs text-muted-foreground">
                {stage.label} · {stage.inputs.join(', ')} → {stage.outputs.join(', ')} ·{' '}
                {stage.approval}
              </p>
            )}
          </div>
          {!locked && draft.coverage && !invalidPbi && (
            <CoverageEditor
              rows={draft.coverage}
              review={review}
              onChange={(coverage) => setDraft({ ...draft, coverage })}
            />
          )}
          {!stale && review.manifest && <StudioTemplate manifest={review.draft} />}
          {stale && (
            <Button size="sm" onClick={check}>
              {translate('harness.studioCheck', 'Review again')}
            </Button>
          )}
        </>
      )}
    </div>
  )
}
