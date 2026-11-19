import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verify: vi.fn(() => true),
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, listener)
  }
}))
vi.mock('./project-source-window-document', () => ({
  verifyProjectSourceWindowDocument: mocks.verify
}))
const invoke = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)?.(...args)
import { registerMainImpactReviewDelivery } from './explicit-impact-review-delivery'
import {
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL,
  IMPACT_REVIEW_EVENT_CHANNEL,
  parseImpactReviewDeliveryMessage
} from '../../shared/change-impact/impact-review-delivery-contract'

const cleanups: (() => void)[] = []
function fixture() {
  const sender = Object.assign(new EventEmitter(), { session: {}, mainFrame: {}, send: vi.fn() })
  const window = Object.assign(new EventEmitter(), { webContents: sender })
  let enabled = true
  let authorized = true
  let project = 'p1'
  let invalidate = () => {}
  const warning = {
    warningId: 'w',
    projectId: 'p1',
    explanation: 'API changed',
    ownerIds: ['owner'],
    sourceTaskId: 'a',
    impactedTaskIds: ['b'],
    status: 'open',
    audit: [],
    evidenceRefs: ['secret']
  }
  const read = vi.fn(() => ({ warnings: [warning] }))
  const delivery = registerMainImpactReviewDelivery({
    window: window as never,
    expectedDocumentUrl: 'file:///app/index.html',
    currentAppProfile: () => 'personal',
    isEnabled: () => enabled,
    isAuthorizedNow: () => authorized,
    readProjectId: () => project,
    session: { read } as never,
    subscribeInvalidation: (listener) => {
      invalidate = listener
      return () => {}
    }
  })
  cleanups.push(delivery.dispose)
  const event = { sender, senderFrame: sender.mainFrame }
  const subscribe = (id = 's1') => invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, event, id, 'p1')
  const messages = () => sender.send.mock.calls.map((call) => call[1])
  return {
    sender,
    window,
    event,
    subscribe,
    messages,
    delivery,
    read,
    disable: () => {
      enabled = false
    },
    revoke: () => {
      authorized = false
      invalidate()
    },
    switchProject: () => {
      project = 'p2'
      invalidate()
    }
  }
}
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  mocks.verify.mockReset().mockReturnValue(true)
})
describe('Main read-only Impact delivery', () => {
  it('delivers only display fields from the Main session to its verified subscription', () => {
    const f = fixture()
    f.subscribe()
    expect(f.sender.send).toHaveBeenCalledWith(IMPACT_REVIEW_EVENT_CHANNEL, {
      version: 1,
      subscriptionId: 's1',
      revision: 1,
      type: 'state',
      projectId: 'p1',
      warnings: [
        {
          warningId: 'w',
          explanation: 'API changed',
          ownerIds: ['owner'],
          sourceTaskId: 'a',
          impactedTaskIds: ['b'],
          status: 'open',
          audit: []
        }
      ]
    })
    expect(mocks.verify).toHaveBeenCalled()
  })
  it('clears on revoke and cannot publish or resubscribe after terminal retirement', () => {
    const f = fixture()
    f.subscribe()
    f.revoke()
    f.delivery.publish()
    f.subscribe('late')
    expect(f.messages().map((message) => message.type)).toEqual(['state', 'clear'])
    expect(f.messages()[1].revision).toBe(2)
  })
  it.each(['will-navigate', 'did-start-navigation', 'render-process-gone'])(
    'retires before %s can deliver old state',
    (event) => {
      const f = fixture()
      f.subscribe()
      f.sender.emit(event)
      f.delivery.publish()
      expect(f.messages().map((message) => message.type)).toEqual(['state', 'clear'])
    }
  )
  it('clears on project switch and never sends old project to a new subscription', () => {
    const f = fixture()
    f.subscribe()
    f.switchProject()
    f.subscribe('new')
    f.delivery.publish()
    expect(f.messages().map((message) => message.type)).toEqual(['state', 'clear'])
  })
  it('rejects unowned windows, invalid documents, renderer project claims and disabled delivery', () => {
    const f = fixture()
    invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, { ...f.event, sender: {} }, 's1', 'p1')
    mocks.verify.mockReturnValue(false)
    f.subscribe()
    mocks.verify.mockReturnValue(true)
    invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, f.event, 's1', 'forged')
    f.disable()
    f.subscribe()
    expect(f.sender.send).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
  })
  it('rechecks authority after session read and drops a stale in-flight read', () => {
    const f = fixture()
    f.read.mockImplementationOnce(() => {
      f.revoke()
      return { warnings: [] }
    })
    f.subscribe()
    expect(f.messages().some((message) => message.type === 'state')).toBe(false)
  })
  it('fails closed when session warnings belong to another project', () => {
    const f = fixture()
    f.read.mockReturnValueOnce({ warnings: [{ projectId: 'p2' }] } as never)
    f.subscribe()
    expect(f.messages().some((message) => message.type === 'state')).toBe(false)
  })
  it('bounds subscriptions and only lets the verified matching caller unsubscribe', () => {
    const f = fixture()
    f.subscribe()
    f.subscribe('s2')
    invoke(IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL, { ...f.event, sender: {} }, 's2')
    f.delivery.publish()
    expect(f.messages().at(-1).subscriptionId).toBe('s2')
    invoke(IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL, f.event, 's2')
    const count = f.messages().length
    f.delivery.publish()
    expect(f.messages()).toHaveLength(count)
  })
})

describe('Impact delivery wire contract', () => {
  it('rejects unknown versions, extra facts, invalid revisions and unbounded identities', () => {
    const clear = { version: 1, type: 'clear', subscriptionId: 's', revision: 1 }
    expect(parseImpactReviewDeliveryMessage(clear)).toEqual(clear)
    for (const value of [
      { ...clear, version: 2 },
      { ...clear, revision: 0 },
      { ...clear, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...clear, projectId: 'forged' },
      { ...clear, subscriptionId: 's'.repeat(257) },
      { ...clear, subscriptionId: ' ' }
    ]) {
      expect(parseImpactReviewDeliveryMessage(value)).toBeNull()
    }
  })
})

describe('Impact delivery lifecycle failures', () => {
  function installation(subscribeInvalidation: unknown) {
    const sender = Object.assign(new EventEmitter(), { session: {}, mainFrame: {}, send: vi.fn() })
    const window = Object.assign(new EventEmitter(), { webContents: sender })
    const options = {
      window: window as never,
      expectedDocumentUrl: 'file:///app/index.html',
      currentAppProfile: () => 'personal' as const,
      isEnabled: () => true,
      isAuthorizedNow: () => true,
      readProjectId: () => 'p1',
      session: { read: () => ({ warnings: [], projections: [], operationCount: 0 }) },
      subscribeInvalidation: subscribeInvalidation as (retire: () => void) => () => void
    }
    return { sender, window, options }
  }
  it.each([undefined, null, 42, () => undefined, () => null, () => 42])(
    'rejects unusable lifecycle subscriptions and releases the window owner',
    (subscription) => {
      const f = installation(subscription)
      expect(() => registerMainImpactReviewDelivery(f.options)).toThrow(
        'Impact review lifecycle unavailable'
      )
      expect(f.sender.eventNames()).toEqual([])
      expect(f.window.eventNames()).toEqual([])
      const delivery = registerMainImpactReviewDelivery({
        ...f.options,
        subscribeInvalidation: () => () => {}
      })
      delivery.dispose()
    }
  )
  it('detaches a lifecycle subscription returned after synchronous invalidation', () => {
    const detach = vi.fn()
    const f = installation((retire: () => void) => {
      retire()
      return detach
    })
    const delivery = registerMainImpactReviewDelivery(f.options)
    cleanups.push(delivery.dispose)
    expect(detach).toHaveBeenCalledOnce()
    expect(f.sender.eventNames()).toEqual([])
    expect(f.window.eventNames()).toEqual([])
    expect(
      invoke(
        IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
        { sender: f.sender, senderFrame: f.sender.mainFrame },
        's',
        'p1'
      )
    ).toBe(false)
  })
  it('detaches authority and native listeners if the window closes synchronously while installing', () => {
    const detach = vi.fn()
    const f = installation(() => {
      f.window.emit('closed')
      return detach
    })
    const delivery = registerMainImpactReviewDelivery(f.options)
    cleanups.push(delivery.dispose)
    expect(detach).toHaveBeenCalledOnce()
    expect(f.sender.eventNames()).toEqual([])
    expect(f.window.eventNames()).toEqual([])
  })
  it('continues native cleanup if the authority unsubscribe throws', () => {
    const f = installation(() => () => {
      throw new Error('provider unavailable')
    })
    const delivery = registerMainImpactReviewDelivery(f.options)
    expect(() => delivery.dispose()).not.toThrow()
    expect(f.sender.eventNames()).toEqual([])
    expect(f.window.eventNames()).toEqual([])
    expect(
      invoke(
        IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
        { sender: f.sender, senderFrame: f.sender.mainFrame },
        's',
        'p1'
      )
    ).toBe(false)
  })
  it('bounds synchronous publication reentrancy from session.read', () => {
    const f = fixture()
    f.read.mockImplementationOnce(() => {
      f.delivery.publish()
      return { warnings: [] }
    })
    f.subscribe()
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.messages().filter((message) => message.type === 'state')).toHaveLength(1)
  })
})

describe('Impact lifecycle admission before publication', () => {
  it.each([true, false])(
    'denies reentrant subscription until lifecycle installation is accepted (%s)',
    (valid) => {
      const sender = Object.assign(new EventEmitter(), {
        session: {},
        mainFrame: {},
        send: vi.fn()
      })
      const window = Object.assign(new EventEmitter(), { webContents: sender })
      const event = { sender, senderFrame: sender.mainFrame }
      const options = {
        window: window as never,
        expectedDocumentUrl: 'file:///app/index.html',
        currentAppProfile: () => 'personal' as const,
        isEnabled: () => true,
        isAuthorizedNow: () => true,
        readProjectId: () => 'p1',
        session: { read: () => ({ warnings: [], projections: [], operationCount: 0 }) },
        subscribeInvalidation: (() => {
          expect(invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, event, 'early', 'p1')).toBe(false)
          expect(sender.send).not.toHaveBeenCalled()
          return valid ? () => {} : undefined
        }) as (retire: () => void) => () => void
      }
      if (valid) {
        const delivery = registerMainImpactReviewDelivery(options)
        cleanups.push(delivery.dispose)
        expect(invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, event, 'ready', 'p1')).toBe(true)
        expect(sender.send).toHaveBeenCalledOnce()
      } else {
        expect(() => registerMainImpactReviewDelivery(options)).toThrow(
          'Impact review lifecycle unavailable'
        )
        expect(sender.send).not.toHaveBeenCalled()
      }
    }
  )
})
