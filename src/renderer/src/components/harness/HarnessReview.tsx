import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { DesktopPlan } from './desktop-plan'

export function HarnessReview({ plan }: { plan: DesktopPlan }) {
  const { manifest, order, budget } = plan
  const roles = {
    implement: translate('harness.implement', 'Implement'),
    test: translate('harness.test', 'Test'),
    review: translate('harness.review', 'Review')
  }
  return (
    <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <h3 className="font-medium">{manifest.name}</h3>
        <p className="whitespace-pre-wrap text-muted-foreground">{manifest.goal}</p>
      </div>
      <ol className="divide-y rounded-lg border">
        {order.map((id, index) => {
          const task = manifest.tasks.find((t) => t.id === id)!
          return (
            <li key={id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-3 rounded-md px-3 py-2.5 hover:bg-accent">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs text-muted-foreground">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1 font-medium">
                    {roles[task.role]}{' '}
                    {id !== task.role && (
                      <span className="ml-1 font-mono text-xs text-muted-foreground">{id}</span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {task.agent === 'codex'
                      ? translate('harness.codex', 'Codex')
                      : translate('harness.claude', 'Claude')}
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground group-open:rotate-90" />
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  {task.dependsOn.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {translate('harness.after', 'After {{steps}}', {
                        steps: task.dependsOn
                          .map((dep) => {
                            const prior = manifest.tasks.find((t) => t.id === dep)!
                            return dep === prior.role ? roles[prior.role] : dep
                          })
                          .join(', ')
                      })}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap">{task.spec}</p>
                </div>
              </details>
            </li>
          )
        })}
      </ol>
      {manifest.repair && (
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="font-medium">
            {translate('harness.repairs', 'Maximum repair rounds · {{rounds}}', {
              rounds: manifest.repair.maxRounds
            })}
          </h4>
          <p className="whitespace-pre-wrap">{manifest.repair.spec}</p>
          <p className="whitespace-pre-wrap">{manifest.repair.retest}</p>
        </div>
      )}
      <div className="space-y-2 rounded-lg bg-muted/50 p-3">
        <p className="font-medium">
          {translate('harness.workers', 'Up to {{total}} worker starts', {
            total: plan.maxWorkerStarts ?? order.length
          })}
        </p>
        {budget && (
          <p>
            {translate('harness.window', 'Per approval · {{starts}} starts · {{minutes}} min', {
              starts: budget.maxStarts,
              minutes: budget.maxMinutes
            })}
          </p>
        )}
        {budget?.maxUsdCents !== undefined && (
          <>
            <p>
              {translate(
                'harness.estimate',
                'Estimated allowance · {{budget}}¢ per approval · {{total}}¢ for all rounds',
                { budget: budget.maxUsdCents, total: budget.worstCaseEstimatedUsdCents }
              )}
            </p>
            <p>
              {Object.entries(budget.usdCentsPerStart ?? {})
                .map(([agent, price]) => `${agent} ${price}¢`)
                .join(' · ')}
            </p>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          {translate(
            'harness.cap',
            'Provider spending is uncapped. Each approved resume grants a fresh allowance.'
          )}
        </p>
      </div>
    </div>
  )
}
