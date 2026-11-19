import React, { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import type { ImpactReviewDisplayWarning } from '../../../../shared/change-impact/impact-review-delivery-contract'

export function ImpactReviewDelivery({
  projectId
}: {
  projectId: string
}): React.JSX.Element | null {
  const [warnings, setWarnings] = useState<ImpactReviewDisplayWarning[] | null>(null)

  useEffect(() => {
    let active = true
    let binding: string | undefined
    let revision = 0
    const unsubscribe = window.api.projectSource.subscribeImpactReview(projectId, (message) => {
      if (!active || message.version !== 1 || message.revision <= revision) {
        return
      }
      if (binding && message.subscriptionId !== binding) {
        return
      }
      if (message.type === 'state' && message.projectId !== projectId) {
        return
      }
      binding = message.subscriptionId
      revision = message.revision
      if (message.type === 'clear') {
        active = false
        setWarnings(null)
        return
      }
      setWarnings(message.warnings)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [projectId])

  if (!warnings) {
    return null
  }

  return (
    <section
      aria-label="Change Impact"
      className="max-h-96 shrink-0 overflow-y-auto rounded-lg border border-border bg-card p-4 text-sm text-card-foreground scrollbar-sleek"
    >
      <h2 className="font-semibold">Change Impact</h2>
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
          <Badge variant="secondary" role="status">
            {warning.status}
          </Badge>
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
