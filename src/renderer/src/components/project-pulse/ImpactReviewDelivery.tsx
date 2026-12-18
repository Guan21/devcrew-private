import React, { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type {
  ImpactReviewAction,
  ImpactReviewDeliveryMessage,
  ImpactReviewDisplayWarning,
  RequestImpactReviewDecision
} from '../../../../shared/change-impact/impact-review-delivery-contract'

const openActions = [
  ['acknowledged', 'Acknowledge'],
  ['dismissed', 'Dismiss']
] as const
const closedActions = [['reopened', 'Reopen']] as const

function DecisionControls({
  warning,
  decide
}: {
  warning: ImpactReviewDisplayWarning
  decide: RequestImpactReviewDecision
}): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function save(action: ImpactReviewAction): Promise<void> {
    setPending(true)
    setFailed(false)
    try {
      setFailed(!(await decide(warning.warningId, action)))
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  const actions: readonly (readonly [ImpactReviewAction, string])[] =
    warning.status === 'open' ? openActions : closedActions
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {actions.map(([action, label]) => (
        <Button
          key={action}
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => void save(action)}
        >
          {label}
        </Button>
      ))}
      {failed && <p role="alert">Unable to save this decision.</p>}
    </div>
  )
}

export function ImpactReviewDelivery({
  projectId,
  taskId
}: {
  projectId: string
  taskId?: string
}): React.JSX.Element | null {
  const [delivery, setDelivery] = useState<{
    message: Extract<ImpactReviewDeliveryMessage, { type: 'state' }>
    decide?: RequestImpactReviewDecision
  } | null>(null)

  useEffect(() => {
    let active = true
    let binding: string | undefined
    let revision = 0
    const unsubscribe = window.api.projectSource.subscribeImpactReview(
      projectId,
      (message, decide) => {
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
          setDelivery(null)
          return
        }
        setDelivery({ message, decide })
      }
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [projectId])

  if (!delivery || delivery.message.projectId !== projectId) {
    return null
  }

  const {
    message: { warnings, revision },
    decide
  } = delivery
  const visibleWarnings = taskId
    ? warnings.filter(
        (warning) => warning.sourceTaskId === taskId || warning.impactedTaskIds.includes(taskId)
      )
    : warnings
  return (
    <section
      aria-label="Change Impact"
      className="max-h-96 shrink-0 overflow-y-auto rounded-lg border border-border bg-card p-4 text-sm text-card-foreground scrollbar-sleek"
    >
      <h2 className="font-semibold">Change Impact</h2>
      {!visibleWarnings.length && <p>No active impact warnings.</p>}
      {visibleWarnings.map((warning) => (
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
          {decide && <DecisionControls key={revision} warning={warning} decide={decide} />}
        </article>
      ))}
    </section>
  )
}
