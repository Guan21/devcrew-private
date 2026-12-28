import { createHash } from 'node:crypto'
import { candidateFileDigest } from '../../shared/harness/studio/worktree-input'
import type { HandlerContext } from '../dispatch'
import type { pinCoordinator, TaskRow } from './coordinator-binding'
import type { HarnessPlan } from './plan'
import {
  type Inbox,
  type Review,
  type VerifiedReport,
  reviewDecision,
  verifyReport
} from './repair'
import { proveV1, type ModelReceipt, type studioExecution } from './studio-execution'
import { requireTestEvidence } from './test-evidence'
import { type Attempt, type Observation, Pause, requireProof } from './worker-proof'

type Task = HarnessPlan['manifest']['tasks'][number]
type Binding = Awaited<ReturnType<typeof pinCoordinator>>

export function structuredCodex({ worker }: Observation) {
  return worker.startOptions.mode?.mode === 'structured' && worker.startOptions.agent === 'codex'
}

export class StageEvidence {
  readonly reviews: Review[] = []
  readonly pinnedResults = new Map<string, string>()
  readonly models: ModelReceipt[] = []
  readonly candidates = new Map<string, string>()
  private readonly agents = new Set<string>()
  private testResult?: { dispatchId: string; exitCode: number; passed: number; failed: number }

  report(studioDigest?: string) {
    return {
      ...(studioDigest ? { studioDigest } : {}),
      ...(studioDigest || this.models.length ? { modelEvidence: this.models } : {}),
      ...(this.candidates.size ? { modifiedFiles: [...this.candidates.keys()] } : {}),
      ...(this.testResult && { testResult: this.testResult })
    }
  }

  verifier(
    plan: HarnessPlan,
    client: HandlerContext['client'],
    binding: Binding,
    studio: ReturnType<typeof studioExecution>,
    timeLeft: () => number,
    collect?: (receipt: VerifiedReport) => void
  ) {
    return async (task: Task, attempt: Attempt, row: TaskRow, observed: Observation) => {
      const { run_id: run, result } = row
      requireProof(typeof result === 'string', 'review_evidence')
      const inbox = binding.read(
        await client.call<Inbox>('orchestration.inbox', { terminal: `run:${run}`, limit: 100 })
      )
      const verified = verifyReport(run, attempt, observed, result, inbox)
      const structured = structuredCodex(observed)
      if (studio || structured) {
        await this.prove(task, attempt, observed, timeLeft, studio, binding, client)
      }
      if (structured && task.role === 'implement' && !plan.manifest.repair) {
        this.pin(binding.path, verified)
      }
      if (plan.manifest.repair && task.role === 'review') {
        this.reviews.push(reviewDecision(attempt, verified))
      }
      collect?.(verified)
      this.pinnedResults.set(row.id, result)
    }
  }

  private async prove(
    task: Task,
    attempt: Attempt,
    observed: Observation,
    timeLeft: () => number,
    studio: ReturnType<typeof studioExecution>,
    binding: Binding,
    client: HandlerContext['client']
  ) {
    let proof: ModelReceipt
    if (studio) {
      proof = await studio.prove(attempt, observed, timeLeft)
    } else {
      observed = await proveV1(attempt, observed, timeLeft, binding, client)
      const evidence = observed.worker.modelEvidence
      requireProof(evidence, 'model_evidence_changed')
      if (task.role === 'test') {
        if (evidence.test && (evidence.test.exitCode !== 0 || evidence.test.failed > 0)) {
          const { exitCode, passed, failed } = evidence.test
          this.testResult = { dispatchId: evidence.dispatchId, exitCode, passed, failed }
        }
        requireTestEvidence(task.spec, observed)
      }
      proof = {
        id: attempt.id,
        taskId: attempt.taskId,
        dispatchId: evidence.dispatchId,
        model: evidence.model,
        source: evidence.source,
        outputTokens: evidence.outputTokens,
        ...(evidence.test && { test: evidence.test }),
        turnDigest: createHash('sha256').update(evidence.turnId).digest('hex')
      }
    }
    if (structuredCodex(observed)) {
      const handle = observed.dispatch.assigneeHandle
      requireProof(handle && !this.agents.has(handle), 'reused_worker')
      this.agents.add(handle)
    }
    requireProof(
      !this.models.some((item) => item.turnDigest === proof.turnDigest),
      'reused_model_evidence'
    )
    if (task.role === 'test' && proof.test) {
      const { exitCode, passed, failed } = proof.test
      this.testResult = { dispatchId: proof.dispatchId, exitCode, passed, failed }
    }
    this.models.push(proof)
  }

  private digest(path: string, file: string) {
    try {
      return candidateFileDigest(path, file)
    } catch {
      throw new Pause('candidate_unverifiable')
    }
  }

  pin(path: string, { filesModified, message }: VerifiedReport) {
    requireProof(filesModified.length <= 32, 'candidate_unverifiable')
    const hashes = message.body.toLowerCase().match(/\b[a-f0-9]{64}\b/g)
    for (const file of filesModified) {
      requireProof(typeof file === 'string' && this.candidates.size < 32, 'candidate_unverifiable')
      const name = file.replaceAll('\\', '/')
      const digest = this.digest(path, name)
      requireProof(hashes?.includes(digest), 'candidate_changed')
      this.candidates.set(name, digest)
    }
  }

  recheck(path: string) {
    for (const [name, digest] of this.candidates) {
      requireProof(digest === this.digest(path, name), 'candidate_changed')
    }
  }
}
