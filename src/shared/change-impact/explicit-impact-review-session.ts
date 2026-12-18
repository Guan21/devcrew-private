import { z } from 'zod'
import type {
  ExplicitChangeImpactAdmission,
  ExplicitChangeImpactDecision,
  ExplicitChangeImpactWarning
} from './explicit-change-impact'
import {
  appendExplicitChangeImpactLedger,
  createExplicitChangeImpactLedger
} from './explicit-change-impact-ledger'
import {
  appendExplicitChangeImpactDecisionJournal,
  createExplicitChangeImpactDecisionJournal,
  type ExplicitChangeImpactDecisionJournal
} from './explicit-change-impact-journal'
import { projectExplicitChangeImpactWarning } from './explicit-change-impact-projection'

/** A host must supply an authorized, atomic storage adapter. No global storage is accessed. */
export type ImpactReviewStorage = {
  read(): string | null
  compareAndSwap(expected: string | null, next: string): boolean
}

export type ImpactReviewGrant = {
  admission: ExplicitChangeImpactAdmission
  allowedActorIds: readonly string[]
}

const operation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('facts'), value: z.unknown() }).strict(),
  z.object({ type: z.literal('decision'), value: z.unknown() }).strict()
])
const snapshotSchema = z
  .object({ version: z.literal(1), operations: z.array(operation).max(256) })
  .strict()
type Snapshot = z.infer<typeof snapshotSchema>

/** Bounded offline review orchestration; grants are re-read for every read and write. */
export class ExplicitImpactReviewSession {
  constructor(
    private readonly storage: ImpactReviewStorage,
    private readonly getGrant: () => ImpactReviewGrant | undefined
  ) {}

  private restore(raw: string | null) {
    const grant = this.getGrant()
    if (!grant) {
      throw new Error('Impact review authorization is unavailable')
    }
    if (raw !== null && raw.length > 4_000_000) {
      throw new Error('Impact review snapshot is too large')
    }
    const snapshot: Snapshot = snapshotSchema.parse(
      raw === null ? { version: 1, operations: [] } : JSON.parse(raw)
    )
    let ledger = createExplicitChangeImpactLedger(grant.admission)
    let warnings: ExplicitChangeImpactWarning[] = []
    const journals = new Map<string, ExplicitChangeImpactDecisionJournal>()
    for (const entry of snapshot.operations) {
      if (entry.type === 'facts') {
        const appended = appendExplicitChangeImpactLedger(ledger, entry.value, grant.admission)
        if (!appended.ok) {
          throw new Error(appended.error)
        }
        ledger = appended.value.ledger
        warnings = appended.value.warnings.map((warning) => {
          const journal = journals.get(warning.warningId)
          if (!journal) {
            return warning
          }
          const applied = appendExplicitChangeImpactDecisionJournal(
            journal,
            warning,
            [],
            grant.allowedActorIds
          )
          if (!applied.ok) {
            throw new Error(applied.error)
          }
          return applied.value.warning
        })
      } else {
        const id = (entry.value as Partial<ExplicitChangeImpactDecision> | null)?.warningId
        const warning = warnings.find((item) => item.warningId === id)
        if (!warning) {
          throw new Error('Impact decision warning is no longer active')
        }
        const applied = appendExplicitChangeImpactDecisionJournal(
          journals.get(warning.warningId) ?? createExplicitChangeImpactDecisionJournal(warning),
          warning,
          [entry.value],
          grant.allowedActorIds
        )
        if (!applied.ok) {
          throw new Error(applied.error)
        }
        journals.set(warning.warningId, applied.value.journal)
        warnings = warnings.map((item) =>
          item.warningId === warning.warningId ? applied.value.warning : item
        )
      }
    }
    return { snapshot, warnings }
  }

  read() {
    const restored = this.restore(this.storage.read())
    return {
      warnings: restored.warnings,
      projections: restored.warnings.map(projectExplicitChangeImpactWarning),
      operationCount: restored.snapshot.operations.length
    }
  }

  private append(
    entry: Snapshot['operations'][number],
    expectedOperationCount?: number,
    reuseLatestFacts = false
  ): void {
    const previous = this.storage.read()
    const current = this.restore(previous)
    if (
      expectedOperationCount !== undefined &&
      current.snapshot.operations.length !== expectedOperationCount
    ) {
      throw new Error('Impact review changed; reload before saving')
    }
    if (reuseLatestFacts && entry.type === 'facts') {
      const latest = current.snapshot.operations.findLast((operation) => operation.type === 'facts')
      if (latest && JSON.stringify(latest.value) === JSON.stringify(entry.value)) {
        return
      }
    }
    const next = JSON.stringify({
      version: 1,
      operations: [...current.snapshot.operations, entry]
    })
    this.restore(next)
    if (!this.storage.compareAndSwap(previous, next)) {
      throw new Error('Impact review changed; reload before saving')
    }
  }

  ingest(envelope: unknown): void {
    this.append({ type: 'facts', value: envelope })
  }

  ingestApprovedSnapshot(envelope: unknown): void {
    this.append({ type: 'facts', value: envelope }, undefined, true)
  }

  decide(decision: ExplicitChangeImpactDecision, expectedOperationCount?: number): void {
    this.append({ type: 'decision', value: decision }, expectedOperationCount)
  }
}
