// @vitest-environment jsdom
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportApprovedManualContextHandoffFile } from '../../../../main/manual-context-handoff-file'
import { buildManualContextExportPreview } from '../../../../shared/shared-project-context/manual-export-preview'
import type {
  ProjectStateSnapshot,
  ProjectTaskState
} from '../../../../shared/project-state/project-state'
import { ProjectMapPage } from './ProjectMapPage'

vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({}) }))
vi.mock('../change-impact/ChangeImpactSection', () => ({ ChangeImpactSection: () => null }))
vi.mock('../project-pulse/ImpactReviewDelivery', () => ({ ImpactReviewDelivery: () => null }))
vi.mock('../project-pulse/ImpactReviewPanel', () => ({ ImpactReviewPanel: () => null }))
afterEach(cleanup)

function snapshotFor(projectId: string): ProjectStateSnapshot {
  return {
    projectId,
    tasks: ['task-b', 'task-a'].map((taskId): ProjectTaskState => ({
      projectId,
      taskId,
      taskNodeId: taskId,
      lifecycle: 'unknown',
      runs: [],
      changedFiles: [],
      testResults: { passed: 0, failed: 0, skipped: 0 },
      reviews: { requested: 0, completed: 0 },
      observedSignals: { failedTest: false, failedRun: false, reviewRequested: false },
      evidenceRefs: [],
      lastObservedAt: ''
    })),
    summary: {
      total: 2,
      unknown: 2,
      started: 0,
      completed: 0,
      withRequestedReviews: 0,
      withFailedTests: 0,
      withFailedRuns: 0
    }
  }
}

const now = () => Date.parse('2026-11-20T08:00:00.000Z')

function handoff() {
  const selection = {
    projectId: 'project-a',
    taskId: 'task-a',
    kind: 'handoff' as const,
    targetProvider: 'codex' as const,
    selectionGeneration: 1
  }
  const candidate = {
    ...selection,
    contextId: 'handoff-a',
    revision: 1,
    generatedAt: '2026-11-20T07:00:00.000Z',
    expiresAt: '2026-11-21T07:00:00.000Z',
    source: { provider: 'claude-code', runId: 'run-a' },
    content: {
      goal: 'Review changed login behavior',
      completedClaims: [],
      decisions: [],
      relevantFiles: [],
      evidenceRefs: [],
      risks: [],
      remainingWork: [],
      nextAction: 'Review the diff'
    }
  }
  const preview = buildManualContextExportPreview(selection, candidate, now())
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  return { selection, candidate, preview }
}

describe('Project Map handoff export', () => {
  it('displays the exact reviewed bytes and saves only after an explicit action', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'context-handoff-panel-'))
    try {
      const path = join(directory, 'handoff.json')
      const { selection, candidate, preview } = handoff()
      const save = vi.fn((reviewed: { json: string; selectionGeneration: number }) =>
        exportApprovedManualContextHandoffFile(
          reviewed,
          () => ({ path, selection, candidate, impactSession: undefined }),
          now
        )
      )
      const binding = { preview, save }
      const { container, rerender } = render(
        <ProjectMapPage contextHandoffExport={binding} snapshot={snapshotFor('another-project')} />
      )
      expect(container.querySelector('pre')).toBeNull()
      rerender(
        <ProjectMapPage contextHandoffExport={binding} snapshot={snapshotFor('project-a')} />
      )
      expect(container.querySelector('pre')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: /^task-a/ }))
      expect(save).not.toHaveBeenCalled()
      expect(container.querySelector('pre')?.textContent).toBe(preview.json)
      fireEvent.click(screen.getByText('Review task handoff'))
      fireEvent.click(screen.getByRole('button', { name: 'Save handoff file' }))
      expect(save).toHaveBeenCalledWith({ json: preview.json, selectionGeneration: 1 })
      expect((await screen.findByRole('status')).querySelector('code')?.textContent).toMatch(
        /^[0-9a-f]{64}$/
      )
      expect(await readFile(path, 'utf8')).toBe(preview.json)

      fireEvent.click(screen.getByRole('button', { name: /^task-b/ }))
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
