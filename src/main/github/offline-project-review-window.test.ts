import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { OFFLINE_CONTEXT_HANDOFF_CHANNEL } from '../../shared/shared-project-context/manual-handoff-ipc'
import type { ImpactReviewGrant } from '../../shared/change-impact/explicit-impact-review-session'
import {
  IMPACT_REVIEW_DECIDE_CHANNEL,
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  type ImpactReviewDeliveryMessage
} from '../../shared/change-impact/impact-review-delivery-contract'
import { attachOfflineProjectReviewWindow } from './offline-project-review-window'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  save: vi.fn()
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: (contents: { owner: unknown }) => contents.owner },
  dialog: { showSaveDialog: electron.save },
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      electron.handlers.set(name, handler),
    removeHandler: (name: string) => electron.handlers.delete(name)
  }
}))

it('links explicitly approved portable context to the current window review and rejects stale saves', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'offline-impact-handoff-'))
  const url = 'file:///approved/index.html'
  const contents = Object.assign(new EventEmitter(), {
    id: 1,
    session: {},
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: { url, processId: 1, routingId: 1, isDestroyed: () => false },
    send: vi.fn<(channel: string, message: ImpactReviewDeliveryMessage) => void>()
  })
  const window = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    webContents: contents
  }) as unknown as BrowserWindow
  Object.assign(contents, { owner: window })
  const admission = {
    projectId: 'project-a',
    sourceId: 'source-a',
    producerRevision: 1,
    authorizationRevision: 1
  }
  const grant: ImpactReviewGrant = {
    admission: {
      ...admission,
      allowedTaskIds: ['task-a', 'task-b'],
      allowedOwnerIds: ['owner-b'],
      allowedKinds: ['public_api_change'],
      allowedScopeRefs: ['api:users']
    },
    allowedActorIds: ['owner-b']
  }
  const source = JSON.stringify({
    ...admission,
    version: 1,
    observedAt: '2026-11-20T00:00:00Z',
    facts: [
      {
        factId: 'api-1',
        revision: 1,
        kind: 'public_api_change',
        sourceTaskId: 'task-a',
        impactedTaskIds: ['task-b'],
        ownerIds: ['owner-b'],
        scopeRefs: ['api:users'],
        evidenceRefs: ['approved-api-evidence'],
        explanation: 'User API affects payment task.',
        status: 'active'
      }
    ]
  })
  const filePath = join(directory, 'impact.json')
  const destination = join(directory, 'context.json')
  electron.save.mockResolvedValue({ canceled: false, filePath: destination })
  const now = Date.now()
  const selection = {
    projectId: admission.projectId,
    taskId: 'task-b',
    kind: 'handoff',
    targetProvider: 'codex',
    selectionGeneration: 1
  }
  const candidate = {
    ...selection,
    contextId: 'payment-handoff',
    revision: 1,
    generatedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 86400000).toISOString(),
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
  }
  let retireImpact = () => {}
  let dispose: (() => void) | undefined
  try {
    await writeFile(filePath, source)
    const contextApproval = {
      includeLinkedImpactReview: false,
      readExportSelection: () => ({ selection, candidate, impactSession: undefined }),
      readImportSelection: () => null,
      subscribeInvalidation: () => () => {}
    }
    dispose = attachOfflineProjectReviewWindow(
      window,
      { expectedDocumentUrl: url, currentAppProfile: () => 'personal' },
      {
        impactReview: {
          auditPath: join(directory, 'audit.json'),
          snapshot: { filePath, sha256: createHash('sha256').update(source).digest('hex') },
          readGrant: () => grant,
          readActorId: () => 'owner-b',
          subscribeInvalidation: (retire) => {
            retireImpact = retire
            return () => {}
          }
        },
        offlineContext: contextApproval
      }
    )
    const event = { sender: contents, senderFrame: contents.mainFrame }
    const invoke = (action: string, payload: unknown) =>
      electron.handlers.get(OFFLINE_CONTEXT_HANDOFF_CHANNEL)?.(event, action, payload)
    contents.emit('did-finish-load')
    const plain = { ok: true, document: { content: { risks: [], evidenceRefs: [] } } }
    await expect(invoke('preview', selection)).resolves.toMatchObject(plain)
    contextApproval.includeLinkedImpactReview = true
    await vi.waitFor(async () =>
      expect(await invoke('preview', selection)).toMatchObject({
        ok: true,
        document: {
          content: {
            risks: [expect.stringContaining('User API affects payment task.')],
            evidenceRefs: ['approved-api-evidence']
          }
        }
      })
    )
    const firstReview = await invoke('preview', selection)
    const subscribed = await electron.handlers.get(IMPACT_REVIEW_SUBSCRIBE_CHANNEL)?.(
      event,
      'handoff-review',
      admission.projectId
    )
    expect(subscribed).toBe(true)
    const displayed = contents.send.mock.lastCall?.[1]
    if (displayed?.type !== 'state' || !displayed.warnings[0]) {
      throw new Error('Expected displayed Impact review')
    }
    expect(
      await electron.handlers.get(IMPACT_REVIEW_DECIDE_CHANNEL)?.(
        event,
        'handoff-review',
        displayed.revision,
        displayed.warnings[0].warningId,
        'dismissed'
      )
    ).toBe(true)
    await expect(invoke('save', firstReview)).resolves.toEqual({
      ok: false,
      reason: 'stale_preview'
    })
    expect(electron.save).not.toHaveBeenCalled()
    const reviewed = await invoke('preview', selection)
    expect(reviewed).toMatchObject({
      ok: true,
      document: { content: { decisions: [expect.stringContaining('dismissed')], risks: [] } }
    })
    await expect(invoke('save', reviewed)).resolves.toMatchObject({ ok: true })
    const saved = await readFile(destination, 'utf8')
    expect(saved).toContain('dismissed')
    electron.save.mockClear()
    retireImpact()
    await expect(invoke('save', reviewed)).resolves.toEqual({ ok: false, reason: 'stale_preview' })
    expect(electron.save).not.toHaveBeenCalled()
    await expect(readFile(destination, 'utf8')).resolves.toBe(saved)
    await expect(invoke('preview', selection)).resolves.toMatchObject(plain)
  } finally {
    dispose?.()
    await rm(directory, { recursive: true, force: true })
  }
})
