import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readExecutionPanelDiagnostics } from '../acceptance-ui.mjs'

const requestedPath = 'E:/acceptance/repo'
const repo = { id: 'repo-secret', path: requestedPath, kind: 'git' }
const project = { id: 'project-secret', sourceRepoIds: [repo.id] }
const setup = { projectId: project.id, repoId: repo.id, hostId: 'local' }

async function diagnose({ enabled = true, repos = [repo], projects = [project], setups = [setup] } = {}) {
  globalThis.window = { api: {
    sessionNativeExecution: { enabled: async () => enabled },
    repos: { list: async () => repos },
    projects: { list: async () => projects, listHostSetups: async () => setups }
  } }
  try { return await readExecutionPanelDiagnostics({ requestedPath, timeoutMs: 5 }) }
  finally { delete globalThis.window }
}

test('distinguishes denied capability from missing exact Project mapping without leaking records', async () => {
  const denied = await diagnose({ enabled: false })
  assert.equal(denied.capability.status, 'DISABLED')
  assert.equal(denied.localProjectMapping.status, 'UNIQUE_EXACT_LOCAL_MATCH')
  const missing = await diagnose({ setups: [] })
  assert.equal(missing.capability.status, 'ENABLED')
  assert.equal(missing.localProjectMapping.status, 'NO_EXACT_LOCAL_MATCH')
  assert(!JSON.stringify(denied).includes('secret'))
  assert(!JSON.stringify(denied).includes(requestedPath))
  assert.equal(denied.rendererSelection, 'UNVERIFIABLE_FROM_PUBLIC_READ_APIS')
})

test('does not accept case redirection, remote setup, folder or ambiguous Projects', async () => {
  assert.equal((await diagnose({ repos: [{ ...repo, path: requestedPath.toUpperCase() }] })).localProjectMapping.status, 'NO_EXACT_LOCAL_MATCH')
  assert.equal((await diagnose({ setups: [{ ...setup, hostId: 'ssh:remote' }] })).localProjectMapping.status, 'NO_EXACT_LOCAL_MATCH')
  assert.equal((await diagnose({ repos: [{ ...repo, kind: 'folder' }] })).localProjectMapping.status, 'NO_EXACT_LOCAL_MATCH')
  const second = { ...project, id: 'second' }
  assert.equal((await diagnose({ projects: [project, second], setups: [setup, { ...setup, projectId: second.id }] })).localProjectMapping.status, 'AMBIGUOUS_EXACT_LOCAL_MATCH')
})

test('bounds missing, failed and nonresponsive public reads with sanitized statuses', async () => {
  globalThis.window = { api: {
    sessionNativeExecution: { enabled: () => new Promise(() => {}) },
    repos: { list: async () => { throw new Error('credential-secret') } },
    projects: { list: async () => [], listHostSetups: async () => [] }
  } }
  try {
    const result = await readExecutionPanelDiagnostics({ requestedPath, timeoutMs: 5 })
    assert.equal(result.capability.status, 'TIMEOUT')
    assert.equal(result.reads.repos, 'ERROR')
    assert.equal(result.localProjectMapping.status, 'UNVERIFIABLE')
    assert(!JSON.stringify(result).includes('credential-secret'))
    delete window.api.sessionNativeExecution
    assert.equal((await readExecutionPanelDiagnostics({ requestedPath, timeoutMs: 5 })).capability.status, 'API_MISSING')
  } finally { delete globalThis.window }
})
