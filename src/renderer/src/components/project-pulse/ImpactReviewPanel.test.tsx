// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ExplicitImpactReviewSession,
  type ImpactReviewGrant,
  type ImpactReviewStorage
} from '../../../../shared/change-impact/explicit-impact-review-session'
import type { ExplicitChangeImpactEnvelope } from '../../../../shared/change-impact/explicit-change-impact'
import { ProjectPulsePage } from './ProjectPulsePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
})

const grant = (): ImpactReviewGrant => ({
  admission: {
    projectId: 'project-a',
    sourceId: 'source-a',
    producerRevision: 1,
    authorizationRevision: 1,
    allowedTaskIds: ['task-a', 'task-b'],
    allowedOwnerIds: ['owner-b'],
    allowedKinds: ['public_api_change'],
    allowedScopeRefs: ['api:users']
  },
  allowedActorIds: ['owner-b']
})
const facts = (): ExplicitChangeImpactEnvelope => ({
  version: 1,
  projectId: 'project-a',
  sourceId: 'source-a',
  producerRevision: 1,
  authorizationRevision: 1,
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

function fixture() {
  let raw: string | null = null
  let current: ImpactReviewGrant | undefined = grant()
  let failSave = false
  const storage: ImpactReviewStorage = {
    read: () => raw,
    compareAndSwap: (expected, next) => {
      if (failSave || expected !== raw) {
        return false
      }
      raw = next
      return true
    }
  }
  const session = () => new ExplicitImpactReviewSession(storage, () => current)
  return {
    session,
    revoke: () => {
      current = undefined
    },
    fail: () => {
      failSave = true
    },
    raw: () => raw
  }
}

async function render(session: ExplicitImpactReviewSession) {
  if (!container) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  let sequence = session.read().operationCount
  await act(async () =>
    root?.render(
      <ProjectPulsePage
        events={[]}
        impactReview={{
          session,
          actorId: 'owner-b',
          createDecisionMetadata: () => ({
            decisionId: `decision-${++sequence}`,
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

describe('Pulse Impact review vertical flow', () => {
  it('loads facts, renders owners/reasons, saves decisions and restores their audit after reload', async () => {
    const f = fixture()
    const session = f.session()
    session.ingest(facts())
    await render(session)
    expect(container!.textContent).toContain('User API affects payment task.')
    expect(container!.textContent).toContain('Owners: owner-b')
    expect(container!.textContent).toContain('commit-1')
    await click('Acknowledge')
    expect(session.read().warnings[0].status).toBe('acknowledged')
    await click('Dismiss')
    const restored = f.session()
    await render(restored)
    expect(container!.querySelector('article [role="status"]')!.textContent).toBe('dismissed')
    expect(container!.textContent).toContain('Decision history (2)')
    await click('Reopen')
    expect(restored.read().warnings[0].audit.map((entry) => entry.action)).toEqual([
      'acknowledged',
      'dismissed',
      'reopened'
    ])
    expect(restored.read().projections[0].attention.status).toBe('open')
  })

  it('keeps the prior status and snapshot when storage rejects the write', async () => {
    const f = fixture()
    const session = f.session()
    session.ingest(facts())
    const before = f.raw()
    await render(session)
    f.fail()
    await click('Dismiss')
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain('not saved')
    expect(session.read().warnings[0].status).toBe('open')
    expect(f.raw()).toBe(before)
  })

  it('clears the view and refuses writes when authorization is revoked', async () => {
    const f = fixture()
    const session = f.session()
    session.ingest(facts())
    const before = f.raw()
    await render(session)
    f.revoke()
    await click('Acknowledge')
    expect(container!.textContent).not.toContain('User API affects payment task.')
    expect(container!.textContent).toContain('authorized source')
    expect(f.raw()).toBe(before)
  })

  it('retracts a reviewed warning while retaining prior decisions in the saved operation history', async () => {
    const f = fixture()
    const session = f.session()
    session.ingest(facts())
    await render(session)
    await click('Acknowledge')
    const retraction = facts()
    retraction.observedAt = '2026-11-19T00:02:00Z'
    retraction.facts[0] = { ...retraction.facts[0], revision: 2, status: 'retracted' }
    session.ingest(retraction)
    await render(f.session())
    expect(container!.textContent).not.toContain('User API affects payment task.')
    expect(f.raw()).toContain('acknowledged')
    expect(session.read().warnings).toEqual([])
  })

  it('rejects a foreign source and a decision targeting another warning before saving', () => {
    const f = fixture()
    const session = f.session()
    expect(() => session.ingest({ ...facts(), projectId: 'foreign' })).toThrow('binding changed')
    expect(f.raw()).toBeNull()
    session.ingest(facts())
    const before = f.raw()
    expect(() =>
      session.decide({
        decisionId: 'foreign',
        warningId: 'other',
        revision: 1,
        actorId: 'owner-b',
        authorizationRevision: 1,
        action: 'dismissed',
        decidedAt: '2026-11-19T00:01:00Z',
        evidenceRefs: []
      })
    ).toThrow('no longer active')
    expect(f.raw()).toBe(before)
  })
})
