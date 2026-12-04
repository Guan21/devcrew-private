import { describe, expect, it, vi } from 'vitest'
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock('electron', () => ({ ipcRenderer: { invoke } }))
import { runProjectAssignmentApi } from './run-project-assignment-bridge'
describe('dedicated Run assignment preload', () => {
  it('uses the separate bounded records channel without widening assignment selections', async () => {
    invoke.mockClear()
    await runProjectAssignmentApi.records!({ projectId: 'p', runId: 'r' })
    expect(invoke.mock.calls).toEqual([['run-assignment:records', { projectId: 'p', runId: 'r' }]])
    invoke.mockClear()
  })
  it('uses only dedicated channels and exact selection token arguments', async () => {
    await runProjectAssignmentApi.options()
    await runProjectAssignmentApi.select({ runId: 'r1', projectId: null })
    await runProjectAssignmentApi.mutate({ selectionId: 'token', action: 'clear_history' })
    expect(invoke.mock.calls).toEqual([
      ['run-assignment:options'],
      ['run-assignment:select', { runId: 'r1', projectId: null }],
      ['run-assignment:mutate', { selectionId: 'token', action: 'clear_history' }]
    ])
  })
})
