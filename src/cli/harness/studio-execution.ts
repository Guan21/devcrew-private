import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isStudioModel } from '../../shared/harness/studio/rehearsal'
import { requireTestEvidence } from './test-evidence'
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
    const observed = await proveV1(attempt, initial, timeLeft, binding, client, studioModel)
    const evidence = observed.worker.modelEvidence
    requireProof(evidence, 'model_evidence_changed')
    const task = plan.manifest.tasks.find((t) => t.id === attempt.id)
    if (task?.role === 'test') {
      requireTestEvidence(task.spec, observed)
    }
    return {
      id: attempt.id,
      taskId: attempt.taskId,
      dispatchId: evidence.dispatchId,
      model: studioModel,
      source: evidence.source,
      outputTokens: evidence.outputTokens,
      ...(evidence.test && { test: evidence.test }),
      turnDigest: createHash('sha256').update(evidence.turnId).digest('hex')
    }
  }
  return { target: { studioDigest, ...reviewDigests, studioModel }, verify, prove }
}

// worker_done may arrive before the app server closes the accepted turn.
export async function proveV1(
  attempt: Attempt,
  initial: Observation,
  timeLeft: () => number,
  binding: Coordinator,
  client: HandlerContext['client'],
  studioModel?: string
) {
  const until = performance.now() + Math.min(12000, timeLeft())
  let observed = initial
  const { dispatch, worker } = initial
  while (true) {
    const { startOptions, modelEvidence: evidence } = observed.worker
    const launch = startOptions.launch
    if (studioModel) {
      requireProof(
        launch?.requested?.agent === 'codex' &&
          launch.requested.model === studioModel &&
          launch.effective?.agent === 'codex' &&
          launch.effective.model === studioModel,
        'model_selection_changed'
      )
    }
    if (evidence) {
      requireProof(
        evidence.dispatchId === attempt.dispatchId &&
          evidence.agent === 'codex' &&
          evidence.source === 'codex_app_server' &&
          isStudioModel(evidence.model) &&
          (!launch?.requested?.model || launch.requested.model === evidence.model) &&
          (!launch?.effective?.model || launch.effective.model === evidence.model) &&
          typeof evidence.turnId === 'string' &&
          evidence.turnId.trim() &&
          evidence.turnId.length <= 128 &&
          Number.isSafeInteger(evidence.outputTokens) &&
          evidence.outputTokens > 0,
        'model_evidence_changed'
      )
      return observed
    }
    const left = until - performance.now()
    if (left <= 0) {
      throw new UnverifiableWorker('worker_read')
    }
    await delay(Math.min(750, timeLeft(), left))
    const remaining = until - performance.now()
    if (remaining <= 0) {
      throw new UnverifiableWorker('worker_read')
    }
    observed = binding.read(
      await client.call<Observation>(
        'orchestration.workerShow',
        { dispatch: attempt.dispatchId },
        { timeoutMs: Math.ceil(Math.min(3000, timeLeft(), remaining)) }
      )
    )
    requireProof(
      checkObservation(
        observed,
        attempt,
        dispatch.runId,
        binding.pinned.workspace,
        worker.startOptions.worktree,
        'codex',
        binding.runtimeId
      ) &&
        observed.dispatch.assigneeHandle === dispatch.assigneeHandle &&
        observed.worker.completionEvidence?.messageId === worker.completionEvidence?.messageId &&
        observed.worker.startOptions.mode?.mode === worker.startOptions.mode?.mode &&
        JSON.stringify(observed.worker.startOptions.launch) ===
          JSON.stringify(worker.startOptions.launch),
      'worker_identity'
    )
  }
}

export type ModelReceipt = Awaited<
  ReturnType<NonNullable<ReturnType<typeof studioExecution>>['prove']>
>
