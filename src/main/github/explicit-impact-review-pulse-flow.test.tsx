// @vitest-environment happy-dom

import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExplicitChangeImpactEnvelope } from '../../shared/change-impact/explicit-change-impact'
import type {
  ExplicitImpactReviewSession,
  ImpactReviewGrant
} from '../../shared/change-impact/explicit-impact-review-session'
import {
  buildManualContextExportPreview,
  confirmManualContextExportPreview
} from '../../shared/shared-project-context/manual-export-preview'
import { ProjectPulsePage } from '../../renderer/src/components/project-pulse/ProjectPulsePage'
import {
  createMainImpactReviewProducer,
  createMainImpactReviewSession
} from './explicit-impact-review-main-composition'
import { createMainImpactSnapshotReader } from './explicit-impact-snapshot-reader'
import type { MainImpactReviewScope } from './explicit-impact-review-store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined
const directories: string[] = []

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
  root = undefined
  container = undefined
})

const scope = (): MainImpactReviewScope => ({
  projectId: 'project-a',
  sourceId: 'source-a',
  producerRevision: 1,
  authorizationRevision: 1
})

const grant = (): ImpactReviewGrant => ({
  admission: {
    ...scope(),
    allowedTaskIds: ['task-a', 'task-b'],
    allowedOwnerIds: ['owner-b'],
    allowedKinds: ['public_api_change'],
    allowedScopeRefs: ['api:users']
  },
  allowedActorIds: ['owner-b']
})

const facts = (): ExplicitChangeImpactEnvelope => ({
  version: 1,
  ...scope(),
  observedAt: '2026-11-19T00:00:00Z',
  facts: [
    {
      factId: 'api-1',
      revision: 1,
      kind: 'public_api_change',
      sourceTaskId: 'task-a',
      impactedTaskIds: ['task-b'],
      ownerIds: ['owner-b'],
      scopeRefs: ['api:users'],
      evidenceRefs: ['commit-1'],
      explanation: 'User API affects payment task.',
      status: 'active'
    }
  ]
})

async function render(
  session: Pick<ExplicitImpactReviewSession, 'read' | 'decide'>,
  sequence: { value: number }
) {
  if (!container) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  await act(async () =>
    root?.render(
      createElement(ProjectPulsePage, {
        events: [],
        impactReview: {
          session,
          actorId: 'owner-b',
          createDecisionMetadata: () => ({
            decisionId: `decision-${++sequence.value}`,
            decidedAt: '2026-11-19T00:01:00Z'
          })
        }
      })
    )
  )
}

async function click(label: string) {
  const button = [...container!.querySelectorAll('button')].find(
    (item) => item.textContent === label
  )
  if (!button) {
    throw new Error(`Missing ${label}`)
  }
  await act(async () => fireEvent.click(button))
}

describe('durable Pulse Impact review integration', () => {
  it('stays inert until Main explicitly enables an approved path', () => {
    let grantReads = 0
    expect(
      createMainImpactReviewSession({
        readGrant: () => {
          grantReads += 1
          return grant()
        }
      })
    ).toBeUndefined()
    expect(grantReads).toBe(0)
    expect(() => createMainImpactReviewSession({ enabled: true, readGrant: grant })).toThrow(
      'path is unavailable'
    )
  })

  it('ingests only the approved export, reloads the decision audit, and isolates revocation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'devcrew-impact-pulse-'))
    directories.push(directory)
    const filePath = join(directory, 'impact-review.json')
    let currentScope: MainImpactReviewScope | undefined = scope()
    const readGrant = () => (currentScope ? grant() : undefined)
    const session = () => createMainImpactReviewSession({ enabled: true, filePath, readGrant })!
    const sequence = { value: 0 }

    const selection = {
      projectId: 'project-a',
      taskId: 'task-b',
      kind: 'handoff',
      targetProvider: 'codex',
      selectionGeneration: 1
    }
    const candidate = {
      ...selection,
      contextId: 'handoff-b',
      revision: 1,
      generatedAt: '2026-11-19T00:00:00.000Z',
      expiresAt: '2026-11-20T00:00:00.000Z',
      source: { provider: 'human', runId: null },
      content: {
        goal: 'Review the payment task',
        completedClaims: [],
        decisions: [],
        relevantFiles: [],
        evidenceRefs: [],
        risks: [],
        remainingWork: [],
        nextAction: 'Review the changed API'
      }
    }
    const now = Date.parse('2026-11-19T01:00:00.000Z')
    const preview = (review = session()) =>
      buildManualContextExportPreview(selection, candidate, now, review)

    const sourcePath = join(directory, 'approved-export.json')
    const approvedBytes = JSON.stringify(facts())
    const source = createMainImpactReviewProducer({
      enabled: true,
      filePath,
      readGrant,
      readFacts: createMainImpactSnapshotReader({
        filePath: sourcePath,
        sha256: createHash('sha256').update(approvedBytes).digest('hex')
      })
    })!
    writeFileSync(sourcePath, approvedBytes.replace('payment', 'another'))
    await expect(source.refresh()).rejects.toThrow('Approved Impact snapshot is unavailable')
    expect(source.review.read().warnings).toEqual([])
    expect(() => readFileSync(filePath)).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    writeFileSync(sourcePath, approvedBytes)
    await source.refresh()
    expect(source.review).not.toHaveProperty('ingest')
    await render(source.review, sequence)
    expect(container!.textContent).toContain('User API affects payment task.')
    expect(container!.textContent).toContain('Owners: owner-b')
    expect(container!.textContent).toContain('Tasks: task-a → task-b')
    const review = () => {
      const prepared = preview()
      if (!prepared.ok) {
        throw new Error(prepared.reason)
      }
      return prepared
    }
    const confirm = (reviewed: ReturnType<typeof review>, current = session()) =>
      confirmManualContextExportPreview(reviewed, selection, candidate, now, current)
    let reviewed = review()
    expect(confirm(reviewed)).toEqual(reviewed)
    for (const [label, action] of [
      ['Acknowledge', 'acknowledged'],
      ['Dismiss', 'dismissed'],
      ['Reopen', 'reopened']
    ] as const) {
      await click(label)
      expect(confirm(reviewed)).toEqual({ ok: false, reason: 'stale_preview' })
      reviewed = review()
      expect(confirm(reviewed)).toEqual(reviewed)
      expect(reviewed.document.content).toMatchObject({
        risks:
          action === 'dismissed' ? [] : [expect.stringContaining('User API affects payment task.')],
        decisions: [expect.stringContaining(action)],
        evidenceRefs: ['commit-1']
      })
    }

    const durableBeforeRevocation = readFileSync(filePath, 'utf8')
    writeFileSync(sourcePath, approvedBytes.replace('payment', 'another'))
    await expect(source.refresh()).rejects.toThrow('Approved Impact snapshot is unavailable')
    expect(readFileSync(filePath, 'utf8')).toBe(durableBeforeRevocation)
    const restored = session()
    await render(restored, sequence)
    expect(container!.querySelector('article [role="status"]')!.textContent).toBe('open')
    expect(container!.textContent).toContain('Decision history (3)')
    expect(restored.read().warnings[0]!.audit.map((entry) => entry.action)).toEqual([
      'acknowledged',
      'dismissed',
      'reopened'
    ])

    currentScope = undefined
    await render(restored, sequence)
    expect(container!.textContent).not.toContain('User API affects payment task.')
    expect(container!.textContent).toContain('authorized source')
    expect(confirm(reviewed, restored)).toEqual({ ok: false, reason: 'impact_unavailable' })
    expect(readFileSync(filePath, 'utf8')).toBe(durableBeforeRevocation)
  })

  it('drops a late refresh after retirement and rejects a concurrent refresh', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'devcrew-impact-source-'))
    directories.push(directory)
    const filePath = join(directory, 'impact-review.json')
    let signal: AbortSignal | undefined
    let release!: (payload: unknown) => void
    const source = createMainImpactReviewProducer({
      enabled: true,
      filePath,
      readGrant: grant,
      readFacts: async (incomingSignal) => {
        signal = incomingSignal
        return new Promise((resolve) => {
          release = resolve
        })
      }
    })!
    const refresh = source.refresh()
    await expect(source.refresh()).rejects.toThrow('already in progress')
    source.retire()
    expect(signal?.aborted).toBe(true)
    release(facts())
    await expect(refresh).rejects.toThrow('authorization is unavailable')
    expect(() => source.review.read()).toThrow()
    expect(() => readFileSync(filePath, 'utf8')).toThrow(
      expect.objectContaining({ code: 'ENOENT' })
    )
  })

  it('rejects foreign data and retires a grant whose permissions change without a revision bump', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'devcrew-impact-source-'))
    directories.push(directory)
    const filePath = join(directory, 'impact-review.json')
    let current = grant()
    let payload = { ...facts(), sourceId: 'foreign' }
    const source = createMainImpactReviewProducer({
      enabled: true,
      filePath,
      readGrant: () => current,
      readFacts: async () => payload
    })!
    await expect(source.refresh()).rejects.toThrow('Impact source binding changed')
    expect(source.review.read().warnings).toEqual([])
    payload = facts()
    current = { ...current, allowedActorIds: [] }
    await expect(source.refresh()).rejects.toThrow('authorization is unavailable')
    current = grant()
    expect(() => source.review.read()).toThrow()
    expect(() => readFileSync(filePath, 'utf8')).toThrow(
      expect.objectContaining({ code: 'ENOENT' })
    )
  })
})
