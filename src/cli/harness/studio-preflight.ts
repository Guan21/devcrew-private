import { createHash } from 'node:crypto'
import {
  inspectStudioInput,
  StudioPreflightError
} from '../../shared/harness/studio/worktree-input'
import { isHarnessPlacement } from '../../shared/harness/preview'
import {
  isStudioModel,
  MAX_STUDIO_BYTES,
  readReviewedRehearsal
} from '../../shared/harness/studio/rehearsal'

export { MAX_STUDIO_BYTES }

export type StudioPreflightInput = {
  rehearsal: string
  run: string
  worktree: string
  pinned: { workspace: string; generation: number; path: string }
  runtimeId: string | undefined
  models: Partial<Record<'codex' | 'claude', string>>
  expectedDigest?: string
}

export { StudioPreflightError }

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function reviewed(text: string) {
  try {
    if (Buffer.byteLength(text) <= MAX_STUDIO_BYTES) {
      const review = readReviewedRehearsal(text)
      if (
        review.issues.some((issue) => issue.code === 'design-approval' && issue.severity === 'wait')
      ) {
        return review
      }
    }
  } catch {
    // Parsing failures may include private input.
  }
  throw new StudioPreflightError('invalid_rehearsal')
}

// An observation for comparison only. A launch would require fresh host and provider proof.
export function studioPreflight({
  rehearsal,
  run,
  worktree,
  pinned,
  runtimeId,
  models,
  expectedDigest
}: StudioPreflightInput) {
  if (
    !isHarnessPlacement(run, worktree, '1') ||
    typeof runtimeId !== 'string' ||
    !runtimeId.trim() ||
    typeof pinned?.workspace !== 'string' ||
    !pinned.workspace.trim() ||
    !Number.isSafeInteger(pinned.generation) ||
    pinned.generation < 0
  ) {
    throw new StudioPreflightError('invalid_binding')
  }
  const { layoutKey: _layoutKey, ...review } = reviewed(rehearsal)
  const { manifest, input, coverage, ruleVersion } = review
  const selections = manifest.tasks.map(({ id, agent }) => {
    const model = models?.[agent]
    if (!isStudioModel(model)) {
      throw new StudioPreflightError('invalid_models')
    }
    return [id, agent, model]
  })
  const { checkout, pbiDigest } = inspectStudioInput(pinned.path, input)
  const summary = {
    version: 1 as const,
    ruleVersion,
    manifestDigest: digest(manifest),
    pbiDigest,
    coverageDigest: digest(coverage),
    reviewDigest: digest(review),
    modelsDigest: digest(selections),
    taskCount: manifest.tasks.length,
    exceptionCount: coverage.filter((row) => row.exception?.trim()).length
  }
  const bindingDigest = digest([
    'studio-preflight-v1',
    summary,
    run,
    worktree,
    runtimeId,
    pinned.workspace,
    pinned.generation,
    checkout
  ])
  if (expectedDigest !== undefined && bindingDigest !== expectedDigest) {
    throw new StudioPreflightError('binding_changed')
  }
  return {
    ...summary,
    bindingDigest,
    effect: 'preflight' as const,
    workersStarted: 0 as const,
    executable: false as const,
    designApproval: 'pending' as const,
    providerEvidence: 'unavailable' as const
  }
}
