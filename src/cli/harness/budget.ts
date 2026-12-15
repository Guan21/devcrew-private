import { launchCeiling, type HarnessManifest } from './manifest'
import { requireProof, type Attempt } from './worker-proof'

type Task = HarnessManifest['tasks'][number]
export const defaultMinutes = 15

export function previewBudget(manifest: HarnessManifest) {
  const { limits, tasks, repair } = manifest
  const estimate = limits?.estimate
  // Each repair repeats the three original roles with the same providers.
  const base =
    estimate && tasks.reduce((sum, task) => sum + estimate.usdCentsPerStart[task.agent]!, 0)
  return {
    scope: 'per_approval' as const,
    providerSpendCap: 'unavailable' as const,
    maxStarts: limits?.maxStarts ?? launchCeiling(manifest),
    maxMinutes: limits?.maxMinutes ?? defaultMinutes,
    ...(estimate && base
      ? {
          estimateSource: 'manifest' as const,
          usdCentsPerStart: estimate.usdCentsPerStart,
          maxUsdCents: estimate.maxUsdCents,
          worstCaseEstimatedUsdCents: base * (1 + (repair?.maxRounds ?? 0))
        }
      : {})
  }
}

export function schedulingBudget(manifest: HarnessManifest, budgetMs: number) {
  const start = performance.now()
  const { limits } = manifest
  const estimate = limits?.estimate
  const preview = previewBudget(manifest)
  let startsUsed = 0
  let estimatedUsdCents = 0

  function timeLeft() {
    const left = budgetMs - (performance.now() - start)
    requireProof(left > 0, 'timeout')
    return left
  }
  function rate(task: Task) {
    if (!estimate) {
      return 0
    }
    const amount = estimate.usdCentsPerStart[task.agent]
    requireProof(amount, 'estimate_unavailable')
    return amount
  }
  function blocked(task: Task) {
    if (startsUsed >= preview.maxStarts) {
      return 'start_limit'
    }
    if (estimate && estimatedUsdCents + rate(task) > estimate.maxUsdCents) {
      return 'estimate_limit'
    }
    return undefined
  }
  function reserve(task: Task) {
    const reason = blocked(task)
    requireProof(!reason, reason ?? 'start_limit')
    estimatedUsdCents += rate(task)
    startsUsed++
  }
  function report(attempts: Map<string, Attempt>, tasks: Map<string, Task>) {
    if (!limits) {
      return {}
    }
    const issued = [...attempts.values()].filter((a) => a.state !== 'queued')
    return {
      budget: {
        ...preview,
        startsUsed,
        startsRemaining: preview.maxStarts - startsUsed,
        totalStarts: issued.length,
        ...(estimate
          ? {
              estimatedUsdCents,
              remainingUsdCents: estimate.maxUsdCents - estimatedUsdCents,
              totalEstimatedUsdCents: issued.reduce((sum, a) => sum + rate(tasks.get(a.id)!), 0)
            }
          : {})
      }
    }
  }
  return { timeLeft, blocked, reserve, report }
}
