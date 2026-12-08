// @vitest-environment happy-dom

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImpactReviewGrant } from '../../shared/change-impact/explicit-impact-review-session'
import {
  IMPACT_REVIEW_DECIDE_CHANNEL,
  IMPACT_REVIEW_EVENT_CHANNEL,
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  type ImpactReviewDeliveryMessage
} from '../../shared/change-impact/impact-review-delivery-contract'
import { createImpactReviewSubscription } from '../../preload/api/impact-review-subscription'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../../shared/activity-graph/development-event-to-activity-graph'
import { taskLifecycleDevelopmentEventFixture } from '../../shared/development-event-fixtures'
import { projectActivityGraphState } from '../../shared/project-state/project-state'
import { buildManualContextExportPreview } from '../../shared/shared-project-context/manual-export-preview'
import { ProjectMapPage } from '../../renderer/src/components/project-map/ProjectMapPage'
import { ProjectPulsePage } from '../../renderer/src/components/project-pulse/ProjectPulsePage'
import { createMainImpactReviewProducer } from './explicit-impact-review-main-composition'
import { createMainImpactReviewHost } from './explicit-impact-review-host'
import { attachMainImpactReviewWindow } from './explicit-impact-review-window'
import { createMainImpactSnapshotReader } from './explicit-impact-snapshot-reader'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  windows: new Map<unknown, unknown>()
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: (contents: unknown) => electron.windows.get(contents) },
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) =>
      electron.handlers.set(channel, listener)
  }
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined
const cleanups: (() => void)[] = []
const scratch = tmpdir()
const explanation = 'User API affects payment task.'
const documentUrl = 'file:///approved/index.html'
const grant: ImpactReviewGrant = {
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
}
const facts = {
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
      evidenceRefs: ['private-evidence'],
      explanation,
      status: 'active'
    }
  ]
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  container = undefined
  cleanups
    .splice(0)
    .toReversed()
    .forEach((cleanup) => cleanup())
  electron.windows.clear()
  vi.unstubAllGlobals()
})

async function fixture(
  enabled = true,
  readFacts = async (_signal: AbortSignal) => facts,
  actor?: string
) {
  mkdirSync(scratch, { recursive: true })
  const directory = mkdtempSync(join(scratch, 'impact-ipc-pulse-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'review.json')
  let authorized = true
  const readGrant = () => (authorized ? grant : undefined)
  const sourcePath = join(directory, 'approved-export.json')
  const approvedBytes = JSON.stringify(facts)
  writeFileSync(sourcePath, approvedBytes)
  const seed = createMainImpactReviewProducer({
    enabled: true,
    filePath,
    readGrant,
    readFacts: createMainImpactSnapshotReader({
      filePath: sourcePath,
      sha256: createHash('sha256').update(approvedBytes).digest('hex')
    })
  })!
  await seed.refresh()
  const warning = seed.review.read().warnings[0]!
  seed.review.decide({
    warningId: warning.warningId,
    decisionId: 'decision-1',
    revision: 1,
    action: 'acknowledged',
    actorId: 'owner-b',
    authorizationRevision: 1,
    decidedAt: '2026-11-19T00:01:00Z',
    evidenceRefs: ['private-evidence']
  })
  seed.retire()
  const durable = readFileSync(filePath, 'utf8')
  const renderer = new EventEmitter()
  const navigation = new EventTarget()
  const sent: ImpactReviewDeliveryMessage[] = []
  const frame = { url: documentUrl, processId: 1, routingId: 1, isDestroyed: () => false }
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    session: {},
    mainFrame: frame,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: (channel: string, message: ImpactReviewDeliveryMessage) => {
      sent.push(message)
      renderer.emit(channel, {}, message)
    }
  })
  const windowOwner = Object.assign(new EventEmitter(), {
    id: 1,
    webContents: sender,
    isDestroyed: () => false
  })
  electron.windows.set(sender, windowOwner)
  let event: unknown = { sender, senderFrame: frame }
  let invalidate = () => {}
  const host = createMainImpactReviewHost({
    enabled,
    filePath,
    readGrant,
    readFacts,
    readActorId: () => actor,
    delivery: {
      window: windowOwner as never,
      expectedDocumentUrl: documentUrl,
      currentAppProfile: () => 'personal',
      isEnabled: () => enabled,
      subscribeInvalidation: (listener) => {
        invalidate = listener
        return () => {}
      }
    }
  })
  if (host) {
    cleanups.push(host.dispose)
  }
  const ipc = {
    invoke: async (channel: string, ...args: (string | number)[]) =>
      electron.handlers.get(channel)?.(event, ...args),
    on: (channel: string, listener: (event: unknown, message: unknown) => void) =>
      renderer.on(channel, listener),
    removeListener: (channel: string, listener: (event: unknown, message: unknown) => void) =>
      renderer.removeListener(channel, listener)
  }
  let sequence = 0
  const subscribeImpactReview = createImpactReviewSubscription(
    ipc,
    navigation,
    () => `subscription-${++sequence}`
  )
  const previousApi = window.api
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { projectSource: { subscribeImpactReview } }
  })
  cleanups.push(() =>
    Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
  )
  return {
    sender,
    frame,
    sent,
    ipc,
    setActor: (next: string) => {
      actor = next
    },
    openProducer: () =>
      createMainImpactReviewProducer({ enabled: true, filePath, readGrant, readFacts })!,
    navigation,
    host,
    attachWindow: () => {
      host?.dispose()
      const dispose = attachMainImpactReviewWindow(
        windowOwner as never,
        { expectedDocumentUrl: documentUrl, currentAppProfile: () => 'personal' },
        {
          auditPath: filePath,
          snapshot: {
            filePath: sourcePath,
            sha256: createHash('sha256').update(approvedBytes).digest('hex')
          },
          readGrant,
          readActorId: () => actor,
          subscribeInvalidation: (listener) => {
            invalidate = listener
            return () => {}
          }
        }
      )
      cleanups.push(dispose)
    },
    replaceSnapshot: () => writeFileSync(sourcePath, '{}'),
    replay: (message: ImpactReviewDeliveryMessage) =>
      renderer.emit(IMPACT_REVIEW_EVENT_CHANNEL, {}, message),
    revoke: () => {
      authorized = false
      invalidate()
    },
    changeEvent: (next: unknown) => {
      event = next
    },
    durableUnchanged: () => expect(readFileSync(filePath, 'utf8')).toBe(durable)
  }
}

async function showPage(element: ReactElement) {
  if (!container) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  await act(async () => root!.render(element))
}

async function render(projectId = 'project-a') {
  await showPage(createElement(ProjectPulsePage, { events: [], projectId }))
}

async function clickDecision(label: string) {
  const button = Array.from(container!.querySelectorAll('button')).find(
    ({ textContent }) => textContent === label
  )
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

describe('Main durable review → IPC substitute → preload → Pulse DOM', () => {
  it('waits for the first approved load, rebinds after reload, and clears on authority revocation', async () => {
    const f = await fixture(true, undefined, 'owner-b')
    f.attachWindow()
    await render()
    expect(container!.textContent).not.toContain(explanation)
    await act(async () => {
      f.sender.emit('did-finish-load')
      await vi.waitFor(() => expect(f.sent.at(-1)?.type).toBe('state'))
    })
    expect(container!.textContent).toContain('owner-b: acknowledged')
    expect(container!.textContent).toContain(explanation)

    await act(async () => f.sender.emit('did-start-navigation', {}, documentUrl, false, true))
    expect(container!.textContent).not.toContain(explanation)
    await render('project-b')
    await render()
    await act(async () => {
      f.sender.emit('did-finish-load')
      await vi.waitFor(() => expect(f.sent.at(-1)?.type).toBe('state'))
    })
    expect(container!.textContent).toContain('owner-b: acknowledged')
    await act(async () => f.revoke())
    expect(container!.textContent).not.toContain(explanation)
    expect(f.sender.listenerCount('did-finish-load')).toBe(0)
    f.durableUnchanged()
    expect(await f.ipc.invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, 'after-revoke', 'project-a')).toBe(
      false
    )
  })

  it('settles waiting subscriptions on load failure and rejects a replaced snapshot without changing audit bytes', async () => {
    const f = await fixture()
    f.attachWindow()
    const pending = f.ipc.invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, 'load-failure', 'project-a')
    f.sender.emit('did-fail-load', {}, -2, 'ERR_FAILED', documentUrl, true)
    expect(await pending).toBe(false)
    f.sender.emit('did-start-navigation', {}, documentUrl, false, true)
    f.replaceSnapshot()
    const rejected = f.ipc.invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, 'changed-snapshot', 'project-a')
    f.sender.emit('did-finish-load')
    expect(await rejected).toBe(false)
    expect(f.sent).toEqual([])
    f.durableUnchanged()
  })

  it('shows authorized facts and persisted audit without exposing write controls or private evidence', async () => {
    const f = await fixture()
    await render()
    expect(container!.textContent).toContain(explanation)
    expect(container!.textContent).toContain('Owners: owner-b')
    expect(container!.textContent).toContain('Tasks: task-a → task-b')
    expect(container!.textContent).toContain('acknowledged')
    expect(container!.textContent).toContain('Decision history (1)')
    expect(container!.textContent).toContain('owner-b: acknowledged')
    expect(container!.textContent).not.toContain('private-evidence')
    expect(container!.querySelector('button')).toBeNull()
    expect(f.sent).toHaveLength(1)
    f.durableUnchanged()
  })

  it('saves Pulse decisions with the Main reviewer, reloads audit, and isolates a retired subscription', async () => {
    const f = await fixture(true, undefined, 'owner-b')
    await render()
    const state = f.sent[0]!
    if (state.type !== 'state') {
      throw new Error('Expected an authorized review')
    }
    const warningId = state.warnings[0]!.warningId
    await clickDecision('Reopen')
    await clickDecision('Dismiss')
    await clickDecision('Reopen')
    await clickDecision('Acknowledge')
    expect(
      f
        .openProducer()
        .review.read()
        .warnings[0]?.audit.map(({ actorId, action }) => [actorId, action])
    ).toEqual([
      ['owner-b', 'acknowledged'],
      ['owner-b', 'reopened'],
      ['owner-b', 'dismissed'],
      ['owner-b', 'reopened'],
      ['owner-b', 'acknowledged']
    ])
    expect(container!.textContent).toContain('Decision history (5)')
    expect(
      await f.ipc.invoke(
        IMPACT_REVIEW_DECIDE_CHANNEL,
        state.subscriptionId,
        state.revision,
        warningId,
        'reopened'
      )
    ).toBe(false)
    const latestRevision = f.sent.at(-1)!.revision
    const beforeRetirement = f.openProducer().review.read()
    await act(async () => f.sender.emit('did-start-navigation'))
    expect(
      await f.ipc.invoke(
        IMPACT_REVIEW_DECIDE_CHANNEL,
        state.subscriptionId,
        latestRevision,
        warningId,
        'reopened'
      )
    ).toBe(false)
    expect(container!.querySelector('[aria-label="Change Impact"]')).toBeNull()
    expect(f.openProducer().review.read()).toEqual(beforeRetirement)
  })

  it('reuses the durable decision history in Map and scopes it to the selected task', async () => {
    const f = await fixture(true, undefined, 'owner-b')
    await render()
    await clickDecision('Reopen')
    await showPage(createElement(ProjectMapPage, { impactDeliveryProjectId: 'project-a' }))
    expect(container!.textContent).toContain('No authorized project-state source is connected')
    expect(container!.textContent).toContain('Decision history (2)')

    const graph = ['task-a', 'task-b', 'task-c'].reduce((graph, taskId) => {
      const event = taskLifecycleDevelopmentEventFixture({
        eventId: taskId,
        taskId,
        projectId: 'project-a'
      })
      return applyActivityGraphUpdate(graph, projectDevelopmentEventToGraphUpdates(event)!)
    }, createActivityGraph())
    await showPage(
      createElement(ProjectMapPage, {
        snapshot: projectActivityGraphState(graph, 'project-a'),
        impactDeliveryProjectId: 'project-a'
      })
    )
    const select = async (taskId: string) => {
      const task = Array.from(container!.querySelectorAll('button[aria-pressed]')).find(
        (button) => button.firstElementChild?.textContent === taskId
      ) as HTMLButtonElement
      expect(task).toBeDefined()
      await act(async () => task.click())
    }
    await select('task-c')
    expect(container!.textContent).not.toContain(explanation)
    await select('task-b')
    expect(container!.textContent).toContain(explanation)
    await clickDecision('Dismiss')
    await render()
    expect(container!.textContent).toContain('Decision history (3)')
    const source = f.openProducer().review
    expect(source.read().warnings[0]?.status).toBe('dismissed')
    const now = Date.now()
    const selection = {
      projectId: 'project-a',
      taskId: 'task-b',
      kind: 'handoff',
      targetProvider: 'codex',
      selectionGeneration: 1
    }
    const preview = () =>
      buildManualContextExportPreview(
        selection,
        {
          ...selection,
          contextId: 'payment-handoff',
          revision: 1,
          generatedAt: new Date(now - 1000).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
          source: { provider: 'human', runId: null },
          content: {
            goal: 'Review payment',
            completedClaims: [],
            decisions: [],
            relevantFiles: [],
            evidenceRefs: [],
            risks: [],
            remainingWork: [],
            nextAction: 'Check the API'
          }
        },
        now,
        source
      )

    const context = preview()
    expect(context).toMatchObject({
      ok: true,
      document: {
        content: {
          decisions: [expect.stringContaining('dismissed')],
          risks: []
        }
      }
    })
    await act(async () => f.revoke())
    expect(preview()).toEqual({ ok: false, reason: 'impact_unavailable' })
    expect(container!.querySelector('[aria-label="Change Impact"]')).toBeNull()
    await showPage(createElement(ProjectMapPage, { impactDeliveryProjectId: 'project-a' }))
    expect(container!.textContent).not.toContain(explanation)
  })

  it('refreshes a stale Pulse view without appending its decision', async () => {
    const f = await fixture(true, undefined, 'owner-b')
    await render()
    const latest = f.openProducer()
    const warning = latest.review.read().warnings[0]!
    latest.review.decide({
      ...warning.audit[0]!,
      decisionId: 'intervening-review',
      action: 'reopened',
      revision: 2
    })
    await act(async () => container!.querySelector('button')!.click())
    expect(container!.textContent).toContain('Decision history (2)')
    expect(container!.querySelector('button')?.textContent).toBe('Acknowledge')
    expect(latest.review.read().warnings[0]?.audit.map(({ decisionId }) => decisionId)).toEqual([
      'decision-1',
      'intervening-review'
    ])
    latest.retire()
  })

  it('rejects a decision when the Main reviewer changes after display', async () => {
    const f = await fixture(true, undefined, 'owner-b')
    await render()
    f.setActor('unauthorized')
    const button = container!.querySelector('button')!
    expect(button.textContent).toBe('Reopen')
    await act(async () => button.click())
    expect(container!.querySelector('button')).toBeNull()
    f.durableUnchanged()
  })

  it('actually clears on host source revoke and rejects late messages even with higher revisions', async () => {
    const f = await fixture()
    await render()
    const old = f.sent[0]!
    expect(container!.textContent).toContain(explanation)
    await act(async () => f.revoke())
    expect(container!.querySelector('[aria-label="Change Impact"]')).toBeNull()
    expect(f.sent.at(-1)?.type).toBe('clear')
    await act(async () => {
      f.replay(old)
      f.replay({ ...old, revision: 999 })
    })
    expect(container!.textContent).not.toContain(explanation)
    await expect(f.host!.refresh()).rejects.toThrow('authorization is unavailable')
    f.durableUnchanged()
  })

  it('retires a pending producer read before navigation clears Pulse', async () => {
    let signal!: AbortSignal
    let resolveFacts!: (value: typeof facts) => void
    const f = await fixture(true, (activeSignal) => {
      signal = activeSignal
      return new Promise((resolve) => {
        resolveFacts = resolve
      })
    })
    await render()
    const refreshing = f.host!.refresh()
    await act(async () => f.sender.emit('did-start-navigation'))
    const aborted = signal.aborted
    resolveFacts({
      ...facts,
      observedAt: '2026-11-19T00:02:00Z',
      facts: [{ ...facts.facts[0]!, revision: 2 }]
    })
    await expect(refreshing).rejects.toThrow('authorization is unavailable')
    expect(aborted).toBe(true)
    expect(container!.textContent).not.toContain(explanation)
    f.durableUnchanged()
  })

  it.each(['main-navigation', 'preload-navigation', 'project-switch'] as const)(
    'clears on %s and cannot restore the previous project',
    async (cause) => {
      const f = await fixture()
      await render()
      const old = f.sent[0]!
      expect(container!.textContent).toContain(explanation)
      const navigate = {
        'main-navigation': () => f.sender.emit('did-start-navigation'),
        'preload-navigation': () => f.navigation.dispatchEvent(new Event('pagehide'))
      }
      await (cause === 'project-switch'
        ? render('project-b')
        : act(async () => {
            navigate[cause]()
          }))
      await act(async () => {
        f.replay(old)
        f.replay({ ...old, revision: 999 })
      })
      expect(container!.textContent).not.toContain(explanation)
      expect(container!.querySelector('[aria-label="Change Impact"]')).toBeNull()
    }
  )

  it.each(['wrong-window', 'wrong-document', 'wrong-project'] as const)(
    'isolates %s using the real Main window/document validator',
    async (cause) => {
      const f = await fixture()
      if (cause === 'wrong-window') {
        f.changeEvent({ sender: {}, senderFrame: f.frame })
      }
      if (cause === 'wrong-document') {
        f.frame.url = 'file:///unapproved/index.html'
      }
      if (cause === 'wrong-project') {
        expect(
          await electron.handlers.get(IMPACT_REVIEW_SUBSCRIBE_CHANNEL)?.(
            { sender: f.sender, senderFrame: f.frame },
            'forged',
            'project-b'
          )
        ).toBe(false)
      }
      await render(cause === 'wrong-project' ? 'project-b' : 'project-a')
      expect(container!.textContent).not.toContain(explanation)
      expect(f.sent).toHaveLength(0)
      f.durableUnchanged()
    }
  )

  it('delivers no protected state with the feature disabled', async () => {
    const f = await fixture(false)
    expect(f.host).toBeUndefined()
    await render()
    expect(f.sent).toHaveLength(0)
    expect(container!.textContent).not.toContain(explanation)
  })
})
