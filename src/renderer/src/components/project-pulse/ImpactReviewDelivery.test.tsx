// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImpactReviewDeliveryMessage } from '../../../../shared/change-impact/impact-review-delivery-contract'
import { ProjectPulsePage } from './ProjectPulsePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement
let listeners: ((message: ImpactReviewDeliveryMessage) => void)[]
let unsubscribes: ReturnType<typeof vi.fn>[]

function state(projectId = 'project-a', revision = 1): ImpactReviewDeliveryMessage {
  return {
    version: 1,
    subscriptionId: 'binding-a',
    revision,
    type: 'state',
    projectId,
    warnings: [
      {
        warningId: 'warning-a',
        explanation: 'API change affects checkout.',
        ownerIds: ['owner-alice'],
        sourceTaskId: 'task-api',
        impactedTaskIds: ['task-checkout'],
        status: 'acknowledged',
        audit: [
          {
            decisionId: 'decision-a',
            actorId: 'owner-alice',
            action: 'acknowledged',
            decidedAt: '2026-11-19T00:00:00Z'
          }
        ]
      }
    ]
  }
}

async function render(projectId?: string): Promise<void> {
  if (!root) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    listeners = []
    unsubscribes = []
    vi.stubGlobal('api', {
      projectSource: {
        subscribeImpactReview: (
          _projectId: string,
          listener: (message: ImpactReviewDeliveryMessage) => void
        ) => {
          listeners.push(listener)
          const unsubscribe = vi.fn()
          unsubscribes.push(unsubscribe)
          return unsubscribe
        }
      }
    })
  }
  await act(async () => root!.render(<ProjectPulsePage projectId={projectId} events={[]} />))
}

async function deliver(message: ImpactReviewDeliveryMessage, index = 0): Promise<void> {
  expect(listeners[index], 'Mounted Pulse must subscribe to Main review state').toBeTypeOf(
    'function'
  )
  await act(async () => listeners[index](message))
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  vi.unstubAllGlobals()
})

describe('Pulse authorized Impact delivery', () => {
  it('renders Main review reason, owner, tasks, status and permitted audit without decision buttons', async () => {
    await render('project-a')
    await deliver(state())
    expect(container.textContent).toContain('API change affects checkout.')
    expect(container.textContent).toContain('owner-alice')
    expect(container.textContent).toContain('task-api → task-checkout')
    expect(container.textContent).toContain('acknowledged')
    expect(container.textContent).toContain('2026-11-19T00:00:00Z')
    expect(container.querySelector('[aria-label="Change Impact"] button')).toBeNull()
  })

  it('clears the rendered state on revocation and rejects late messages from that binding', async () => {
    await render('project-a')
    await deliver(state())
    expect(container.textContent).toContain('API change affects checkout.')
    await deliver({ version: 1, subscriptionId: 'binding-a', revision: 2, type: 'clear' })
    expect(container.textContent).not.toContain('API change affects checkout.')
    await deliver(state('project-a', 3))
    expect(container.querySelector('[aria-label="Change Impact"]')).toBeNull()
  })

  it('drops foreign projects, foreign bindings and out of order state', async () => {
    await render('project-a')
    await deliver(state('project-b'))
    expect(container.textContent).not.toContain('API change affects checkout.')
    await deliver(state('project-a', 3))
    const stale = state('project-a', 2)
    if (stale.type === 'state') {
      stale.warnings[0].explanation = 'stale explanation'
    }
    await deliver(stale)
    const foreign = state('project-a', 4)
    if (foreign.type === 'state') {
      foreign.warnings[0].explanation = 'foreign binding explanation'
    }
    await deliver({ ...foreign, subscriptionId: 'binding-other' })
    expect(container.textContent).toContain('API change affects checkout.')
    expect(container.textContent).not.toContain('stale explanation')
    expect(container.textContent).not.toContain('foreign binding explanation')
  })

  it('unsubscribes on project switch and never renders the previous project in the new view', async () => {
    await render('project-a')
    await deliver(state())
    await render('project-b')
    expect(unsubscribes[0]).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('API change affects checkout.')
    await deliver(state('project-a', 2))
    await deliver(state('project-a', 2), 1)
    expect(container.textContent).not.toContain('API change affects checkout.')
    await deliver({ ...state('project-b'), subscriptionId: 'binding-b' }, 1)
    expect(container.textContent).toContain('API change affects checkout.')
  })

  it('invalidates an unmounted page subscription before accepting navigation callbacks', async () => {
    await render('project-a')
    await deliver(state())
    await act(async () => root!.unmount())
    root = undefined
    expect(unsubscribes[0]).toHaveBeenCalledOnce()
    await deliver(state('project-a', 2))
    expect(container.textContent).toBe('')
  })

  it('does not subscribe without a current project', async () => {
    await render()
    expect(listeners).toHaveLength(0)
  })
})
