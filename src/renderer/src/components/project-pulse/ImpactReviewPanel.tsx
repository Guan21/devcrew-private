import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import type { ExplicitChangeImpactDecision } from '../../../../shared/change-impact/explicit-change-impact'
import type { ExplicitImpactReviewSession } from '../../../../shared/change-impact/explicit-impact-review-session'

export type ImpactReviewPanelProps = {
  session: Pick<ExplicitImpactReviewSession, 'read' | 'decide'>
  actorId: string
  createDecisionMetadata: () => { decisionId: string; decidedAt: string }
  selection?: { projectId: string; taskId: string }
}

export function ImpactReviewPanel({
  session,
  actorId,
  createDecisionMetadata,
  selection
}: ImpactReviewPanelProps): React.JSX.Element {
  const [, refresh] = useState(0)
  const [error, setError] = useState(false)
  let view: ReturnType<ExplicitImpactReviewSession['read']>
  try {
    view = session.read()
  } catch {
    return (
      <section
        aria-label="Change Impact"
        className="max-h-96 shrink-0 overflow-y-auto rounded-lg border border-border bg-card p-4 text-sm text-card-foreground scrollbar-sleek"
      >
        <h2 className="font-semibold">Change Impact</h2>
        <p role="alert">Impact review is unavailable. Reload the authorized source.</p>
      </section>
    )
  }

  const decide = (warningId: string, action: ExplicitChangeImpactDecision['action']) => {
    try {
      const warning = session.read().warnings.find((item) => item.warningId === warningId)
      if (!warning) {
        throw new Error('Warning is unavailable')
      }
      session.decide({
        ...createDecisionMetadata(),
        warningId,
        action,
        actorId,
        authorizationRevision: warning.authorizationRevision,
        revision: (warning.audit.at(-1)?.revision ?? 0) + 1,
        evidenceRefs: [...warning.evidenceRefs]
      })
      setError(false)
    } catch {
      setError(true)
    }
    refresh((revision) => revision + 1)
  }

  const warnings = selection
    ? view.warnings.filter(
        (warning) =>
          warning.projectId === selection.projectId &&
          (warning.sourceTaskId === selection.taskId ||
            warning.impactedTaskIds.includes(selection.taskId))
      )
    : view.warnings

  return (
    <section
      aria-label="Change Impact"
      className="max-h-96 shrink-0 overflow-y-auto rounded-lg border border-border bg-card p-4 text-sm text-card-foreground scrollbar-sleek"
    >
      <h2 className="font-semibold">Change Impact</h2>
      <p className="text-xs text-muted-foreground">
        Review warnings; local work remains available.
      </p>
      {error && <p role="alert">Decision was not saved. Reload and check source access.</p>}
      {!warnings.length && <p>No active impact warnings.</p>}
      {warnings.map((warning) => (
        <article
          key={warning.warningId}
          aria-label={`Impact ${warning.warningId}`}
          className="mt-3 border-t border-border pt-3"
        >
          <p>{warning.explanation}</p>
          <p>Owners: {warning.ownerIds.join(', ')}</p>
          <p>
            Tasks: {warning.sourceTaskId} → {warning.impactedTaskIds.join(', ')}
          </p>
          <p>Scope: {warning.scopeRefs.join(', ')}</p>
          <p>Evidence: {warning.evidenceRefs.join(', ')}</p>
          <Badge variant="secondary" role="status">
            {warning.status}
          </Badge>
          <div className="flex gap-3">
            <Button
              size="sm"
              type="button"
              onClick={() => decide(warning.warningId, 'acknowledged')}
            >
              Acknowledge
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => decide(warning.warningId, 'dismissed')}
            >
              Dismiss
            </Button>
            <Button
              size="sm"
              variant="outline"
              type="button"
              onClick={() => decide(warning.warningId, 'reopened')}
            >
              Reopen
            </Button>
          </div>
          <details>
            <summary>Decision history ({warning.audit.length})</summary>
            <ol>
              {warning.audit.map((entry) => (
                <li key={entry.decisionId}>
                  {entry.actorId}: {entry.action} · {entry.decidedAt}
                </li>
              ))}
            </ol>
          </details>
        </article>
      ))}
    </section>
  )
}
