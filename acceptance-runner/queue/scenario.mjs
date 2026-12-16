import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createServer } from './api.mjs'
import { summarize, renderSummary } from './client.mjs'
import { replayOfflineProjectEvents } from '@product/main/offline-project-event-replay'
import { detectChangeImpact } from '@product/shared/change-impact/detect-change-impact'
import { buildManualContextExportPreview } from '@product/shared/shared-project-context/manual-export-preview'
import {
  prepareManualContextHandoffTransfer,
  readPinnedManualContextHandoff
} from '@product/shared/shared-project-context/manual-handoff-transfer'

let server
let incoming = ''
const taskId = 'A-API'
const contextId = 'queue-contract'
const port = 30481

async function preview(projectId, refs) {
  const now = Date.now()
  const selected = {
    projectId,
    taskId,
    kind: 'handoff',
    targetProvider: 'codex',
    selectionGeneration: 1
  }
  const candidate = {
    ...selected,
    contextId,
    revision: 1,
    generatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 3600000).toISOString(),
    source: { provider: 'codex', runId: null },
    content: {
      goal: 'Review the summary contract',
      completedClaims: ['Queue API and client are ready for review.'],
      decisions: ['Preserve both clauses of the shared contract.'],
      relevantFiles: ['CONTRACT.md', 'api.mjs', 'client.mjs'],
      evidenceRefs: refs,
      risks: ['Two tasks touched the same contract.'],
      remainingWork: ['Check the client and API together.'],
      nextAction: 'Review the merged contract.'
    }
  }
  const seen = buildManualContextExportPreview(selected, candidate, now)
  assert(seen.ok)
  const transfer = await prepareManualContextHandoffTransfer(seen, selected, candidate)
  assert(transfer.ok)
  return { json: transfer.json, pin: transfer.pin }
}

function verifyOverlap(projectId) {
  // These are explicit offline test observations. LAN status does not report Git files.
  const rows = [
    ['A-API', 'api.mjs'],
    ['A-API', 'CONTRACT.md'],
    ['B-CLIENT', 'client.mjs'],
    ['B-CLIENT', 'CONTRACT.md']
  ]
  const events = rows.map(([taskId, path], index) => ({
    version: 1,
    projectId,
    taskId,
    eventId: `queue-${index}`,
    eventType: 'file.changed',
    occurredAt: '2026-12-16T00:00:00.000Z',
    source: 'qa-queue',
    actor: { type: 'agent', id: taskId, provider: 'codex' },
    payload: { path, changeType: path === 'CONTRACT.md' ? 'modified' : 'added' }
  }))
  const { graph } = replayOfflineProjectEvents(events, new AbortController().signal, projectId)
  const signals = detectChangeImpact(graph)
  assert.equal(signals.length, 1)
  assert.deepEqual(signals[0].affectedFiles, ['CONTRACT.md'])
  assert.deepEqual(signals[0].taskIds, ['A-API', 'B-CLIENT'])
}

export async function runQueue(action, state, address) {
  const projectId = state.snapshot?.projectId
  assert(projectId && !state.error && state.snapshot.tasks.length === 4)
  assert.equal(state.snapshot.tasks.find((t) => t.taskId === taskId)?.lifecycle, 'started')
  if (action.step === 'serve') {
    assert(!server && state.mode === 'hosting')
    server = createServer()
    server.listen(port, address)
    await once(server, 'listening')
    return { listening: true }
  }
  if (action.step === 'fetch') {
    assert(state.mode === 'connected' && state.role === 'member')
    const origin = `http://${address}:${port}`
    const tasks = state.snapshot.tasks.map((t) => ({
      id: t.taskId,
      status: t.lifecycle === 'started' ? 'open' : 'done'
    }))
    const summary = await summarize(origin, tasks)
    assert.deepEqual(summary, { total: 4, open: 4, review: 0, done: 0 })
    assert.match(renderSummary(summary), /<dt>Open<\/dt><dd>4<\/dd>/)
    await assert.rejects(summarize(origin, [tasks[0], tasks[0]]), /unique/)
    return { summary }
  }
  if (action.step === 'export') {
    assert(state.mode === 'hosting' && server?.listening)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
    verifyOverlap(projectId)
    const refs = state.snapshot.tasks.find((t) => t.taskId === taskId).evidenceRefs
    assert.equal(refs.length, 1)
    return preview(projectId, refs)
  }
  assert(state.mode === 'connected')
  if (action.step === 'chunk') {
    const { offset, data } = action
    assert.equal(offset, incoming.length)
    assert(
      typeof data === 'string' &&
        /^[\n -~]{1,192}$/.test(data) &&
        incoming.length + data.length < 4096
    )
    incoming += data
    return { received: incoming.length }
  }
  assert(action.step === 'import' && incoming.length > 0)
  const json = incoming
  incoming = ''
  const { pin } = action
  const expected = { projectId, taskId, contextId, targetProvider: 'codex', revision: 1 }
  const read = (content, scope = expected) =>
    readPinnedManualContextHandoff(Buffer.from(content), scope, pin)
  let accepted = await read(json)
  let waited = false
  if (!accepted.ok && accepted.reason === 'invalid_contract') {
    // A guest clock may trail the sender. Only retry after the original validity window opens.
    const delta = Date.parse(JSON.parse(json).generatedAt) - Date.now()
    if (delta > 0 && delta <= 10000) {
      await wait(delta + 25)
      waited = true
      accepted = await read(json)
    }
  }
  if (!accepted.ok) {
    return {
      blocked: accepted.reason === 'integrity_mismatch' ? 'HANDOFF_DIGEST' : 'HANDOFF_REJECTED'
    }
  }
  assert.deepEqual(
    accepted.value.content.evidenceRefs,
    state.snapshot.tasks.find((t) => t.taskId === taskId).evidenceRefs
  )
  assert.equal((await read(`${json} `)).reason, 'integrity_mismatch')
  assert.equal((await read(json, { ...expected, taskId: 'B-CLIENT' })).reason, 'scope_mismatch')
  assert.equal((await read(json, { ...expected, revision: 2 })).reason, 'revision_mismatch')
  return { validated: true, waited }
}
