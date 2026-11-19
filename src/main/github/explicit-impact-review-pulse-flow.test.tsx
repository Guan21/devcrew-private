// @vitest-environment happy-dom

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExplicitChangeImpactEnvelope } from '../../shared/change-impact/explicit-change-impact'
import type {
  ExplicitImpactReviewSession,
  ImpactReviewGrant
} from '../../shared/change-impact/explicit-impact-review-session'
import { ProjectPulsePage } from '../../renderer/src/components/project-pulse/ProjectPulsePage'
import { createMainImpactReviewSession } from './explicit-impact-review-main-composition'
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

async function render(session: ExplicitImpactReviewSession, sequence: { value: number }) {
  if (!container) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  await act(async () =>
    root?.render(
      <ProjectPulsePage
        events={[]}
        impactReview={{
          session,
          actorId: 'owner-b',
          createDecisionMetadata: () => ({
            decisionId: `decision-${++sequence.value}`,
            decidedAt: '2026-11-19T00:01:00Z'
          })
        }}
      />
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

  it('reloads facts and the full decision audit, then isolates a revoked source', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'devcrew-impact-pulse-'))
    directories.push(directory)
    const filePath = join(directory, 'impact-review.json')
    let currentScope: MainImpactReviewScope | undefined = scope()
    const readGrant = () => (currentScope ? grant() : undefined)
    const session = () => createMainImpactReviewSession({ enabled: true, filePath, readGrant })!
    const sequence = { value: 0 }

    const first = session()
    first.ingest(facts())
    await render(first, sequence)
    expect(container!.textContent).toContain('User API affects payment task.')
    expect(container!.textContent).toContain('Owners: owner-b')
    expect(container!.textContent).toContain('Tasks: task-a → task-b')
    await click('Acknowledge')
    await click('Dismiss')
    await click('Reopen')

    const durableBeforeRevocation = readFileSync(filePath, 'utf8')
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
    expect(readFileSync(filePath, 'utf8')).toBe(durableBeforeRevocation)
  })
})
