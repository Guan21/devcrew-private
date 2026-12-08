import { describe, expect, it } from 'vitest'
import type { ProjectStateSnapshot } from '../shared/project-state/project-state'
import { createOfflineContextExportCandidate } from './offline-context-export-candidate'

const NOW = Date.parse('2026-11-25T08:00:00.000Z')

function snapshot(): ProjectStateSnapshot {
  return {
    projectId: 'project-a',
    tasks: [
      {
        projectId: 'project-a',
        taskId: 'task-1',
        taskNodeId: 'node-1',
        lifecycle: 'completed',
        runs: [],
        changedFiles: ['src/login.ts'],
        testResults: { passed: 0, failed: 1, skipped: 0 },
        reviews: { requested: 0, completed: 0 },
        observedSignals: { failedTest: true, failedRun: false, reviewRequested: false },
        evidenceRefs: ['commit:abc123'],
        lastObservedAt: '2026-11-25T07:00:00.000Z'
      }
    ],
    summary: {
      total: 1,
      unknown: 0,
      started: 0,
      completed: 1,
      withRequestedReviews: 0,
      withFailedTests: 1,
      withFailedRuns: 0
    }
  }
}

describe('Main offline Context export candidate', () => {
  it('projects only observed task references as manual and unverified', () => {
    const result = createOfflineContextExportCandidate(snapshot(), 'project-a', 'task-1', {
      contextId: 'context-1',
      selectionGeneration: 7,
      nowMs: NOW
    })

    expect(result?.preview.ok).toBe(true)
    if (!result?.preview.ok) {
      return
    }
    expect(result.preview.document).toMatchObject({
      projectId: 'project-a',
      taskId: 'task-1',
      projectStateSource: 'unavailable',
      source: { provider: 'human', runId: null, provenance: 'manual_unverified' },
      content: {
        completedClaims: [],
        decisions: [],
        relevantFiles: ['src/login.ts'],
        evidenceRefs: ['commit:abc123']
      }
    })
    expect(Date.parse(result.preview.document.expiresAt) - NOW).toBe(15 * 60_000)
    expect(result.preview.json).not.toContain('lifecycle')
  })

  it('refuses a missing, duplicate or foreign task instead of inventing authority', () => {
    const input = snapshot()
    const options = { contextId: 'context-1', selectionGeneration: 7, nowMs: NOW }
    expect(createOfflineContextExportCandidate(input, 'project-b', 'task-1', options)).toBeNull()
    expect(createOfflineContextExportCandidate(input, 'project-a', 'task-2', options)).toBeNull()
    input.tasks.push({ ...input.tasks[0]!, taskNodeId: 'node-2' })
    expect(createOfflineContextExportCandidate(input, 'project-a', 'task-1', options)).toBeNull()
    input.tasks[1] = { ...input.tasks[1]!, projectId: 'project-b', taskId: 'task-2' }
    expect(createOfflineContextExportCandidate(input, 'project-a', 'task-1', options)).toBeNull()
  })

  it('refuses unsafe imported paths and invalid grant generations', () => {
    const input = snapshot()
    const options = { contextId: 'context-1', selectionGeneration: 7, nowMs: NOW }
    input.tasks[0]!.changedFiles = ['C:\\Users\\Private\\token.txt']
    expect(createOfflineContextExportCandidate(input, 'project-a', 'task-1', options)).toBeNull()
    expect(
      createOfflineContextExportCandidate(snapshot(), 'project-a', 'task-1', {
        ...options,
        selectionGeneration: 0
      })
    ).toBeNull()
  })
})
