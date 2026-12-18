import { describe, expect, it } from 'vitest'
import { buildManualContextExportPreview } from './manual-export-preview'

const NOW = Date.parse('2026-11-18T00:00:00.000Z')
const selected = () => ({
  projectId: 'project-a',
  taskId: 'task-a',
  kind: 'handoff',
  targetProvider: 'codex',
  selectionGeneration: 1
})
const proposed = () => ({
  ...selected(),
  contextId: 'context-a',
  revision: 1,
  generatedAt: '2026-11-17T00:00:00.000Z',
  expiresAt: '2026-11-19T00:00:00.000Z',
  source: { provider: 'human', runId: null },
  content: {
    goal: 'Review changes',
    completedClaims: [],
    decisions: ['Review required'],
    relevantFiles: ['src/example.ts'],
    evidenceRefs: [],
    risks: [],
    remainingWork: ['Verify'],
    nextAction: 'Verify'
  }
})
const fail = () => {
  throw new Error('synthetic accessor failure')
}

describe('Context preview untrusted accessor boundary', () => {
  it.each(['projectId', 'taskId', 'kind', 'targetProvider', 'selectionGeneration'])(
    'returns a bounded failure for a throwing selection %s',
    (key) => {
      const selection = selected()
      Object.defineProperty(selection, key, { enumerable: true, get: fail })
      expect(buildManualContextExportPreview(selection, proposed(), NOW)).toEqual({
        ok: false,
        reason: 'invalid_input'
      })
    }
  )

  it.each(['source', 'content'])('returns a bounded failure for throwing candidate %s', (key) => {
    const candidate = proposed()
    Object.defineProperty(candidate, key, { enumerable: true, get: fail })
    expect(buildManualContextExportPreview(selected(), candidate, NOW)).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
  })

  it.each(['source', 'content'] as const)('captures candidate %s exactly once', (key) => {
    const candidate = proposed()
    const original = candidate[key]
    let reads = 0
    Object.defineProperty(candidate, key, {
      enumerable: true,
      get: () => (++reads === 1 ? original : null)
    })
    const preview = buildManualContextExportPreview(selected(), candidate, NOW)
    expect(preview.ok).toBe(true)
    expect(reads).toBe(1)
    if (preview.ok) {
      expect(preview.document.projectId).toBe('project-a')
      expect(preview.document.source.provenance).toBe('manual_unverified')
    }
  })

  it.each(['selection', 'candidate'])('contains a throwing %s prototype trap', (target) => {
    const selection =
      target === 'selection' ? new Proxy(selected(), { getPrototypeOf: fail }) : selected()
    const candidate =
      target === 'candidate' ? new Proxy(proposed(), { getPrototypeOf: fail }) : proposed()
    expect(buildManualContextExportPreview(selection, candidate, NOW)).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
  })

  it('contains a throwing list element accessor', () => {
    const candidate = proposed()
    Object.defineProperty(candidate.content.decisions, '0', { get: fail })
    expect(buildManualContextExportPreview(selected(), candidate, NOW)).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
  })

  it('contains a throwing allowlisted text accessor', () => {
    const candidate = proposed()
    Object.defineProperty(candidate.content, 'goal', { get: fail })
    expect(buildManualContextExportPreview(selected(), candidate, NOW)).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
  })
})
