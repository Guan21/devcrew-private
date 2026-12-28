import { translate } from '@/i18n/i18n'
import { parseHarness, type HarnessManifest } from '../../../../../shared/harness/manifest'

export type CanvasTask = HarnessManifest['tasks'][number]

export function splitRestriction(manifest: HarnessManifest, task: CanvasTask) {
  if (manifest.repair) {
    return translate(
      'harness.canvasRepair',
      'Automatic repair requires the original three-step chain.'
    )
  }
  if (task.role === 'review') {
    return translate('harness.canvasReview', 'Version 1 allows only one final review.')
  }
  if (manifest.tasks.length >= 12) {
    return translate('harness.canvasLimit', 'Version 1 allows up to 12 tasks.')
  }
  return undefined
}

export function splitTask(manifest: HarnessManifest, id: string, spec: string) {
  const task = manifest.tasks.find((item) => item.id === id)
  if (!task) {
    throw new Error('Missing task')
  }
  const restriction = splitRestriction(manifest, task)
  if (restriction) {
    throw new Error(restriction)
  }
  let index = 2
  let nextId: string
  do {
    const suffix = `_${index++}`
    nextId = task.id.slice(0, 48 - suffix.length) + suffix
  } while (manifest.tasks.some((item) => item.id === nextId))
  const tasks = manifest.tasks.flatMap((item) => {
    if (item === task) {
      return [task, { ...task, id: nextId, spec, dependsOn: [id] }]
    }
    return item.dependsOn.includes(id)
      ? [{ ...item, dependsOn: item.dependsOn.map((dep) => (dep === id ? nextId : dep)) }]
      : [item]
  })
  const next = { ...manifest, tasks }
  parseHarness(JSON.stringify(next), 'json')
  return { next, nextId }
}
