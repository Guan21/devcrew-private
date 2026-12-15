import { launchCeiling, type HarnessManifest } from './manifest'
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

export function workflowPreview(manifest: HarnessManifest) {
  const tasks = new Map(manifest.tasks.map((task) => [task.id, task]))
  const seen = new Set<string>()
  function visit(task: HarnessManifest['tasks'][number]) {
    if (seen.has(task.id)) {
      return
    }
    for (const id of task.dependsOn) {
      visit(tasks.get(id)!)
    }
    seen.add(task.id)
  }
  manifest.tasks.forEach(visit)
  return {
    manifest,
    order: [...seen],
    ...(manifest.limits ? { budget: previewBudget(manifest) } : {}),
    ...(manifest.repair || manifest.limits ? { maxWorkerStarts: launchCeiling(manifest) } : {}),
    workersStarted: 0,
    effect: 'preview' as const
  }
}
export function isHarnessPlacement(run: string, worktree: string, parallel: string) {
  return (
    /^run_[A-Za-z0-9_-]{1,120}$/.test(run) &&
    /^identity:wt2:local:[A-Za-z0-9_-]{1,128}$/.test(worktree) &&
    /^[1-4]$/.test(parallel)
  )
}

export function repairSteps(manifest: HarnessManifest, round: number, last: string) {
  const policy = manifest.repair
  if (!policy || round < 1 || round > policy.maxRounds) {
    throw new Error('Invalid repair round')
  }
  const original = (role: HarnessManifest['tasks'][number]['role']) =>
    manifest.tasks.find((t) => t.role === role)!
  const prefix = `repair_${round}_`
  // Only the preapproved instructions, never the review body, can reach another worker.
  return [
    { ...original('implement'), id: `${prefix}fix`, spec: policy.spec, dependsOn: [last] },
    { ...original('test'), id: `${prefix}test`, spec: policy.retest, dependsOn: [`${prefix}fix`] },
    { ...original('review'), id: `${prefix}review`, dependsOn: [`${prefix}test`] }
  ]
}
