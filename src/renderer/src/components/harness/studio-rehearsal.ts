import type { HarnessManifest } from '../../../../shared/harness/manifest'
import type { Rehearsal } from '../../../../shared/harness/studio/rehearsal'
import {
  DEMO_PBI,
  initialCoverage,
  parsePbi,
  studioManifest,
  type Coverage,
  type WorkflowPreview
} from '../../../../shared/harness/studio/workflow'

export {
  restoreRehearsal,
  reviewDraft,
  type Rehearsal
} from '../../../../shared/harness/studio/rehearsal'
export function newRehearsal(
  mode: 'demo' | 'generic' | 'legacy' | 'session',
  manifest = studioManifest()
): Rehearsal {
  const demo = mode === 'demo'
  const input = demo ? DEMO_PBI : ''
  return {
    manifest,
    input,
    source: demo ? 'demo' : 'paste',
    coverage: mode === 'legacy' ? undefined : initialCoverage(parsePbi(input), demo),
    layoutKey: mode === 'demo' || mode === 'generic' ? mode : crypto.randomUUID()
  }
}

export type Changes = { label: string; before: string; after: string }[]
export function changesSince(previous: WorkflowPreview, draft: Rehearsal): Changes {
  const changes: Changes = []
  function compare(label: string, before: string, after: string) {
    if (before !== after) {
      changes.push({ label, before, after })
    }
  }
  for (const row of draft.coverage ?? []) {
    const old = previous.coverage?.find((c) => c.acId === row.acId)
    compare(row.acId, old ? formatRow(old) : '', formatRow(row))
  }
  const tasks = (manifest: HarnessManifest) =>
    new Map(manifest.tasks.map((t) => [t.id, JSON.stringify(t)]))
  const from = tasks(previous.draft)
  const to = tasks(draft.manifest)
  for (const id of new Set([...from.keys(), ...to.keys()])) {
    compare(id, from.get(id) ?? '', to.get(id) ?? '')
  }
  return changes
}
function formatRow(item: Coverage) {
  return [item.taskId, item.testId, item.plan, item.exception].filter(Boolean).join(' → ')
}
