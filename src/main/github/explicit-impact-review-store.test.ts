import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ExplicitImpactReviewSession,
  type ImpactReviewGrant
} from '../../shared/change-impact/explicit-impact-review-session'
import type { ExplicitChangeImpactEnvelope } from '../../shared/change-impact/explicit-change-impact'
import { MainImpactReviewStore, type MainImpactReviewScope } from './explicit-impact-review-store'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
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

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'devcrew-impact-review-'))
  directories.push(directory)
  const filePath = join(directory, 'impact-review.json')
  let currentScope: MainImpactReviewScope | undefined = scope()
  const storage = () => new MainImpactReviewStore({ filePath, readScope: () => currentScope })
  const session = () => new ExplicitImpactReviewSession(storage(), grant)
  return {
    filePath,
    storage,
    session,
    revoke: () => {
      currentScope = undefined
    },
    rotate: () => {
      currentScope = { ...scope(), authorizationRevision: 2 }
    }
  }
}

describe('Main durable explicit Impact review storage', () => {
  it('persists facts and decisions and reconstructs the audit in a new session', () => {
    const f = fixture()
    const first = f.session()
    first.ingest(facts())
    const warning = first.read().warnings[0]!
    first.decide({
      decisionId: 'decision-1',
      warningId: warning.warningId,
      revision: 1,
      actorId: 'owner-b',
      authorizationRevision: 1,
      action: 'acknowledged',
      decidedAt: '2026-11-19T00:01:00Z',
      evidenceRefs: ['review-1']
    })

    const restored = f.session().read()
    expect(restored.warnings[0]).toMatchObject({ status: 'acknowledged' })
    expect(restored.warnings[0]!.audit.map((entry) => entry.action)).toEqual(['acknowledged'])
    expect(restored.projections[0]!.attention.status).toBe('acknowledged')
    expect(JSON.parse(readFileSync(f.filePath, 'utf8'))).toMatchObject({
      version: 1,
      scope: scope()
    })
  })

  it('refuses reads and writes after revocation without changing durable bytes', () => {
    const f = fixture()
    f.session().ingest(facts())
    const before = readFileSync(f.filePath, 'utf8')
    f.revoke()
    expect(() => f.storage().read()).toThrow('scope is invalid')
    expect(() => f.storage().compareAndSwap(null, '{}')).toThrow('scope is invalid')
    expect(readFileSync(f.filePath, 'utf8')).toBe(before)
  })

  it('isolates authorization rotations and foreign project bindings', () => {
    const f = fixture()
    f.session().ingest(facts())
    const before = readFileSync(f.filePath, 'utf8')
    f.rotate()
    expect(() => f.storage().read()).toThrow('binding changed')
    expect(() => f.storage().compareAndSwap(null, '{}')).toThrow('binding changed')
    expect(readFileSync(f.filePath, 'utf8')).toBe(before)
  })

  it('rejects stale compare-and-swap and never overwrites malformed state', () => {
    const f = fixture()
    const store = f.storage()
    expect(store.compareAndSwap(null, '{"first":true}')).toBe(true)
    const winner = readFileSync(f.filePath, 'utf8')
    expect(store.compareAndSwap(null, '{"lost":true}')).toBe(false)
    expect(readFileSync(f.filePath, 'utf8')).toBe(winner)

    writeFileSync(f.filePath, '{"version":1,"unexpected":true}')
    const malformed = readFileSync(f.filePath, 'utf8')
    expect(() => store.compareAndSwap(null, '{}')).toThrow('snapshot is invalid')
    expect(readFileSync(f.filePath, 'utf8')).toBe(malformed)
  })
})
