import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import type { pinCoordinator } from './coordinator-binding'
import { readBoundedFile, readHarnessPlan, type ExecutionTarget, type HarnessPlan } from './plan'
import { MAX_STUDIO_BYTES, studioPreflight, StudioPreflightError } from './studio-preflight'
import {
  checkObservation,
  Pause,
  requireProof,
  UnverifiableWorker,
  type Attempt,
  type Observation
} from './worker-proof'

type Coordinator = Awaited<ReturnType<typeof pinCoordinator>>

export function studioExecution(
  { cwd, flags, client }: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  binding: Coordinator
) {
  const { studioDigest, run, worktree } = target
  if (!studioDigest) {
    return
  }
  requireProof(!client.isRemote, 'invalid_binding')
  const studioModel = getRequiredStringFlag(flags, 'codex-model')
  const file = getRequiredStringFlag(flags, 'file')
  const exportFile = getRequiredStringFlag(flags, 'studio')
  const { workspace } = binding.pinned
  function verify() {
    try {
      const review = studioPreflight({
        rehearsal: readBoundedFile(cwd, exportFile, MAX_STUDIO_BYTES),
        run,
        worktree,
        pinned: { ...binding.pinned, path: binding.path },
        runtimeId: binding.runtimeId,
        models: { codex: studioModel },
        expectedDigest: studioDigest
      })
      requireProof(
        review.manifestDigest === plan.digest && readHarnessPlan(cwd, file).digest === plan.digest,
        'manifest_changed'
      )
      return { studioReviewDigest: review.reviewDigest, studioPbiDigest: review.pbiDigest }
    } catch (error) {
      if (error instanceof Pause) {
        throw error
      }
      throw new Pause(error instanceof StudioPreflightError ? error.code : 'invalid_rehearsal')
    }
  }
  const reviewDigests = verify()

  async function prove(attempt: Attempt, initial: Observation, timeLeft: () => number) {
    let observed = initial
    const until = performance.now() + Math.min(12000, timeLeft())
    while (true) {
      const { startOptions, modelEvidence: evidence } = observed.worker
      const launch = startOptions.launch
      requireProof(
        launch?.requested?.agent === 'codex' &&
          launch.requested.model === studioModel &&
          launch.effective?.agent === 'codex' &&
          launch.effective.model === studioModel,
        'model_selection_changed'
      )
      if (evidence) {
        requireProof(
          evidence.dispatchId === attempt.dispatchId &&
            evidence.agent === 'codex' &&
            evidence.source === 'codex_app_server' &&
            evidence.model === studioModel &&
            typeof evidence.turnId === 'string' &&
            evidence.turnId.trim() &&
            Number.isSafeInteger(evidence.outputTokens) &&
            evidence.outputTokens > 0,
          'model_evidence_changed'
        )
        return {
          id: attempt.id,
          taskId: attempt.taskId,
          dispatchId: evidence.dispatchId,
          model: studioModel,
          source: evidence.source,
          outputTokens: evidence.outputTokens,
          turnDigest: createHash('sha256').update(evidence.turnId).digest('hex')
        }
      }
      // A worker can report completion before the app server publishes final turn usage.
      if (performance.now() >= until) {
        throw new UnverifiableWorker('worker_read')
      }
      await delay(Math.min(750, timeLeft()))
      timeLeft()
      observed = binding.read(
        await client.call<Observation>(
          'orchestration.workerShow',
          {
            dispatch: attempt.dispatchId
          },
          { timeoutMs: Math.min(3000, Math.ceil(timeLeft())) }
        )
      )
      requireProof(
        checkObservation(observed, attempt, run, workspace, worktree, 'codex') &&
          observed.dispatch.assigneeHandle === initial.dispatch.assigneeHandle,
        'worker_identity'
      )
    }
  }
  return { target: { studioDigest, ...reviewDigests, studioModel }, verify, prove }
}

export type ModelReceipt = Awaited<
  ReturnType<NonNullable<ReturnType<typeof studioExecution>>['prove']>
>
