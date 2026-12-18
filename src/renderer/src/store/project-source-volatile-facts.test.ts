import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSelectedPrViewFacts } from '../../../shared/github/project-source-renderer-view-contract'
import { createVolatileSelectedPrView } from './project-source-volatile-facts'

const NOW = Date.parse('2026-10-25T13:00:00.000Z')
const SHA = 'a'.repeat(40)
const scope = { projectId: 'p', repositoryId: 23, prNumber: 42, bindingRevision: 7 }
function packet(revision = 0) {
  const event = {
    revision,
    packet: {
      version: 1,
      projectId: 'p',
      prNumber: 42,
      headSha: SHA,
      snapshot: {
        version: 1,
        projectId: 'p',
        bindingRevision: 7,
        repository: { host: 'github.com', id: 23, owner: 'Acme', name: 'Demo' },
        fetchedAt: new Date(NOW - 1000).toISOString(),
        facts: [
          {
            kind: 'pull_request',
            number: 42,
            headSha: SHA,
            state: 'open',
            updatedAt: new Date(NOW - 2000).toISOString()
          },
          { kind: 'commit', sha: SHA }
        ],
        attestation: 'not_verified_by_projection',
        agentExecution: 'unknown',
        taskCompletion: 'unknown'
      }
    }
  }
  const parsed = readSelectedPrViewFacts(event, NOW)
  if (!parsed) {
    throw new Error('offline test packet malformed')
  }
  return parsed
}

describe('G2-C3 volatile Renderer view — no persisted protected facts', () => {
  it('refuses display without an explicit current UI scope', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    expect(model.receive(packet())).toBe(false)
    expect(model.snapshot()).toBeNull()
    model.dispose()
  })

  it('shows only current scope and clears immediately upon A->B->A transition', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    const observe = vi.fn()
    model.subscribe(observe)
    model.select(scope)
    expect(model.receive(packet())).toBe(true)
    expect(model.snapshot()?.projectId).toBe('p')
    model.select({ ...scope, projectId: 'q' })
    expect(model.snapshot()).toBeNull()
    model.select(scope)
    // A reselected UI scope cannot restore the previous revision's protected facts.
    expect(model.receive(packet())).toBe(false)
    expect(model.snapshot()).toBeNull()
    expect(observe).toHaveBeenCalled()
    model.dispose()
  })

  it('rejects a cross-repository or changed revision even if the project label matches', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    model.select({ ...scope, repositoryId: 99 })
    expect(model.receive(packet(1))).toBe(false)
    model.select({ ...scope, bindingRevision: 8 })
    expect(model.receive(packet(2))).toBe(false)
    expect(model.snapshot()).toBeNull()
    model.dispose()
  })

  it('rejects delayed unseen revisions after repeated retire until explicitly selected again', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    const observe = vi.fn()
    model.subscribe(observe)
    model.select(scope)
    expect(model.receive(packet(1))).toBe(true)

    model.retire()
    model.retire()
    expect(observe).toHaveBeenCalledTimes(2)
    expect(model.receive(packet(3))).toBe(false)
    expect(model.snapshot()).toBeNull()

    model.select(scope)
    expect(model.receive(packet(1))).toBe(false)
    expect(model.receive(packet(2))).toBe(true)
    expect(model.snapshot()?.projectId).toBe('p')
    expect(model.receive(packet(2))).toBe(false)
    expect(model.snapshot()).toBeNull()
    model.dispose()
  })

  it.each(['retire', 'dispose'] as const)(
    'rejects synchronous receive reentry during %s notification',
    (action) => {
      const model = createVolatileSelectedPrView(() => NOW)
      model.select(scope)
      expect(model.receive(packet(1))).toBe(true)
      const results: boolean[] = []
      const observe = vi.fn(() => {
        if (results.length === 0) {
          results.push(false)
          results[0] = model.receive(packet(2))
        }
      })
      model.subscribe(observe)

      model[action]()

      expect(results).toEqual([false])
      expect(observe).toHaveBeenCalledTimes(1)
      expect(model.snapshot()).toBeNull()
      expect(model.receive(packet(3))).toBe(false)
      model.select(scope)
      expect(model.receive(packet(3))).toBe(action === 'retire')
      model.dispose()
    }
  )

  it.each([null, { ...scope, projectId: 'q' }])(
    'rejects a higher old-scope revision during selection change to %s',
    (next) => {
      const model = createVolatileSelectedPrView(() => NOW)
      model.select(scope)
      expect(model.receive(packet(1))).toBe(true)
      const results: boolean[] = []
      const unsubscribe = model.subscribe(() => {
        if (results.length === 0) {
          results.push(false)
          results[0] = model.receive(packet(2))
        }
      })

      model.select(next)

      expect(results).toEqual([false])
      expect(model.snapshot()).toBeNull()
      unsubscribe()
      model.select(scope)
      expect(model.receive(packet(1))).toBe(false)
      expect(model.receive(packet(2))).toBe(true)
      model.dispose()
    }
  )

  it.each(['retire', 'dispose'] as const)(
    'preserves reentrant %s during selection notification',
    (action) => {
      const model = createVolatileSelectedPrView(() => NOW)
      model.select(scope)
      expect(model.receive(packet(1))).toBe(true)
      const observe = vi.fn(() => model[action]())
      const unsubscribe = model.subscribe(observe)

      model.select(scope)

      expect(observe).toHaveBeenCalledTimes(1)
      expect(model.snapshot()).toBeNull()
      expect(model.receive(packet(2))).toBe(false)
      unsubscribe()
      model.select(scope)
      expect(model.receive(packet(1))).toBe(false)
      expect(model.receive(packet(2))).toBe(action === 'retire')
      expect(model.snapshot()?.projectId ?? null).toBe(action === 'retire' ? 'p' : null)
      model.dispose()
    }
  )

  it('preserves reentrant selection and its fresh facts after selection notification', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    model.select(scope)
    expect(model.receive(packet(1))).toBe(true)
    const results: boolean[] = []
    const unsubscribe = model.subscribe(() => {
      if (results.length === 0) {
        results.push(false)
        model.select(scope)
        results[0] = model.receive(packet(2))
      }
    })

    model.select({ ...scope, projectId: 'q' })

    expect(results).toEqual([true])
    expect(model.snapshot()?.projectId).toBe('p')
    unsubscribe()
    expect(model.receive(packet(3))).toBe(true)
    expect(model.receive(packet(2))).toBe(false)
    expect(model.snapshot()).toBeNull()
    model.dispose()
  })

  it('copies snapshots and forgets facts on clear, dispose and failed replays', () => {
    const model = createVolatileSelectedPrView(() => NOW)
    model.select(scope)
    expect(model.receive(packet(1))).toBe(true)
    const observed = model.snapshot()
    if (!observed) {
      throw new Error('missing test snapshot')
    }
    ;(observed as { projectId: string }).projectId = 'tampered'
    expect(model.snapshot()?.projectId).toBe('p')
    model.retire()
    expect(model.snapshot()).toBeNull()
    expect(model.receive(packet(1))).toBe(false)
    model.dispose()
    expect(model.receive(packet(2))).toBe(false)
  })
})

describe('selected PR display lifetime', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('automatically hides idle facts after the inclusive five-minute boundary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const model = createVolatileSelectedPrView()
    const observe = vi.fn()
    model.subscribe(observe)
    model.select(scope)
    expect(model.receive(packet(2))).toBe(true)
    vi.advanceTimersByTime(299000)
    expect(model.snapshot()?.projectId).toBe('p')
    vi.advanceTimersByTime(1)
    expect(observe).toHaveBeenCalledTimes(2)
    expect(model.snapshot()).toBeNull()
    vi.setSystemTime(NOW)
    expect(model.receive(packet(2))).toBe(false)
    model.dispose()
  })

  it.each([NOW + 299001, NOW - 2000, Number.NaN])(
    'rejects clock %s on read while timers are suspended',
    (clock) => {
      vi.useFakeTimers()
      let time = NOW
      const model = createVolatileSelectedPrView(() => time)
      model.select(scope)
      expect(model.receive(packet(1))).toBe(true)
      time = clock
      expect(model.snapshot()).toBeNull()
      time = NOW
      expect(model.snapshot()).toBeNull()
      model.dispose()
    }
  )

  it('refuses a delayed packet when the selection changes and returns during validation', () => {
    const now = vi.fn(() => NOW)
    const model = createVolatileSelectedPrView(now)
    model.select(scope)
    now.mockImplementationOnce(() => {
      model.select(null)
      model.select(scope)
      return NOW
    })
    expect(model.receive(packet(1))).toBe(false)
    expect(model.snapshot()).toBeNull()
    model.dispose()
  })

  it('replaces timers on refresh and cancels them on retirement or disposal', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const model = createVolatileSelectedPrView()
    model.select(scope)
    expect(model.receive(packet(1))).toBe(true)
    vi.advanceTimersByTime(2000)
    const fresh = packet(2)
    const snapshot = { ...fresh.packet.snapshot, fetchedAt: new Date(NOW + 2000).toISOString() }
    expect(model.receive({ ...fresh, packet: { ...fresh.packet, snapshot } })).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(297001)
    expect(model.snapshot()?.projectId).toBe('p')
    model.retire()
    expect(vi.getTimerCount()).toBe(0)
    model.select(scope)
    expect(model.receive({ ...fresh, revision: 3, packet: { ...fresh.packet, snapshot } })).toBe(
      true
    )
    model.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
