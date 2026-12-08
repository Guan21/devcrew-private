import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createOfflineContextExportCandidate } from './offline-context-export-candidate'
import { exportApprovedManualContextHandoffFile } from './manual-context-handoff-file'
import type { ProjectStateSnapshot } from '../shared/project-state/project-state'

describe('Context destination identity at publication', () => {
  it('refuses and cleans staging when the approved directory changes before publication', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'context-destination-'))
    try {
      const now = Date.parse('2026-11-25T08:00:00.000Z')
      const handoff = createOfflineContextExportCandidate(
        {
          projectId: 'project-a',
          tasks: [
            {
              projectId: 'project-a',
              taskId: 'task-1',
              taskNodeId: 'task-node-1',
              lifecycle: 'unknown',
              runs: [],
              testResults: { passed: 0, failed: 0, skipped: 0 },
              reviews: { requested: 0, completed: 0 },
              lastObservedAt: '',
              changedFiles: [],
              evidenceRefs: [],
              observedSignals: { failedTest: false, failedRun: false, reviewRequested: false }
            }
          ],
          summary: {
            total: 1,
            unknown: 1,
            started: 0,
            completed: 0,
            withRequestedReviews: 0,
            withFailedTests: 0,
            withFailedRuns: 0
          }
        } as ProjectStateSnapshot,
        'project-a',
        'task-1',
        { contextId: 'context-1', selectionGeneration: 1, nowMs: now }
      )!
      let checks = 0
      const result = await exportApprovedManualContextHandoffFile(
        handoff.preview,
        () => ({
          path: join(directory, 'handoff.json'),
          selection: handoff.selection,
          candidate: handoff.candidate,
          impactSession: undefined,
          validateDestination: () => ++checks < 3
        }),
        () => now
      )
      expect(result).toEqual({ ok: false, reason: 'approval_unavailable' })
      expect(checks).toBe(3)
      expect(readdirSync(directory)).toEqual([])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
