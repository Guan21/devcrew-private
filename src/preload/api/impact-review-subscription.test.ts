import { describe, expect, it, vi } from 'vitest'
import { createImpactReviewSubscription } from './impact-review-subscription'

function fixture() {
  let receive: ((event: unknown, message: unknown) => void) | undefined
  const navigation = new EventTarget()
  const ipc = {
    invoke: vi.fn(async () => true),
    on: vi.fn((_channel: string, listener: typeof receive) => {
      receive = listener
    }),
    removeListener: vi.fn()
  }
  const listener = vi.fn()
  const subscribe = createImpactReviewSubscription(ipc, navigation, () => 'subscription-1')
  const stop = subscribe('project-a', listener)
  const state = (revision: number) => ({
    version: 1,
    type: 'state',
    subscriptionId: 'subscription-1',
    revision,
    projectId: 'project-a',
    warnings: []
  })
  return {
    ipc,
    listener,
    stop,
    navigation,
    send: (message: unknown) => receive?.({}, message),
    state
  }
}

describe('Impact preload subscription', () => {
  it('subscribes with a project filter and rejects foreign, malformed and reordered messages', () => {
    const f = fixture()
    expect(f.ipc.on).toHaveBeenCalledBefore(f.ipc.invoke)
    expect(f.ipc.invoke.mock.calls[0]?.slice(1)).toEqual(['subscription-1', 'project-a'])
    f.send({ ...f.state(1), subscriptionId: 'other' })
    f.send({ ...f.state(1), version: 2 })
    f.send({ ...f.state(10), projectId: 'foreign' })
    f.send(f.state(2))
    f.send(f.state(1))
    f.send(f.state(2))
    expect(f.listener).toHaveBeenCalledExactlyOnceWith(f.state(2))
  })

  it('makes clear terminal before notifying a reentrant consumer', () => {
    const f = fixture()
    f.send(f.state(1))
    f.listener.mockImplementation(() => f.send(f.state(99)))
    f.send({ version: 1, type: 'clear', subscriptionId: 'subscription-1', revision: 2 })
    f.send(f.state(3))
    expect(f.listener).toHaveBeenCalledTimes(2)
    expect(f.ipc.removeListener).toHaveBeenCalledTimes(1)
  })

  it.each(['pagehide', 'beforeunload'])('invalidates on %s and ignores late callbacks', (event) => {
    const f = fixture()
    f.send(f.state(1))
    f.navigation.dispatchEvent(new Event(event))
    f.send(f.state(100))
    expect(f.listener.mock.calls.at(-1)?.[0].type).toBe('clear')
    expect(f.listener).toHaveBeenCalledTimes(2)
    f.stop()
    expect(f.ipc.removeListener).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes idempotently and drops a queued callback', () => {
    const f = fixture()
    f.stop()
    f.stop()
    f.send(f.state(1))
    expect(f.listener).not.toHaveBeenCalled()
    expect(f.ipc.removeListener).toHaveBeenCalledTimes(1)
    expect(f.ipc.invoke).toHaveBeenCalledTimes(2)
  })
  it('clears and stops when Main declines the subscription', async () => {
    const f = fixture()
    f.ipc.invoke.mockResolvedValue(false)
    const listener = vi.fn()
    const subscribe = createImpactReviewSubscription(f.ipc, f.navigation, () => 'denied')
    subscribe('project-a', listener)
    await Promise.resolve()
    expect(listener.mock.calls.at(-1)?.[0].type).toBe('clear')
  })
})
