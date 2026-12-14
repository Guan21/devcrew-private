// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ProjectStateSnapshot,
  ProjectTaskState
} from '../../../../shared/project-state/project-state'
import { ObservationMaps } from './ObservationMaps'

function task(id: string, patch: Partial<ProjectTaskState>): ProjectTaskState {
  return {
    projectId: 'p',
    taskNodeId: id,
    taskId: id,
    lastObservedAt: '',
    lifecycle: 'unknown',
    runs: [],
    changedFiles: [],
    testResults: { passed: 0, failed: 0, skipped: 0 },
    reviews: { requested: 0, completed: 0 },
    observedSignals: { failedRun: false, failedTest: false, reviewRequested: false },
    evidenceRefs: [],
    ...patch
  }
}

const snapshot: ProjectStateSnapshot = {
  projectId: 'p',
  tasks: [
    task('untriaged', { changedFiles: ['src/auth.ts'] }),
    task('running', {
      lifecycle: 'started',
      changedFiles: ['other/src/auth.ts'],
      lastObservedAt: '2026-12-01T12:34:56+09:00'
    }),
    task('shipped', {
      lifecycle: 'completed',
      changedFiles: ['src/auth.ts'],
      lastObservedAt: '2026-12-01T04:00:00Z',
      runs: [{ runId: 'r1', agentNodeIds: ['agent-a'], status: 'failed', evidenceRefs: [] }],
      testResults: { passed: 3, failed: 1, skipped: 2 },
      reviews: { requested: 1, completed: 2 },
      observedSignals: { failedRun: true, failedTest: true, reviewRequested: true }
    })
  ],
  summary: {
    total: 3,
    unknown: 1,
    started: 1,
    completed: 1,
    withFailedTests: 1,
    withFailedRuns: 1,
    withRequestedReviews: 1
  }
}

afterEach(cleanup)

describe('ObservationMaps', () => {
  it('orders latest observations by instant without changing the source, links files and tasks', () => {
    const onSelectTask = vi.fn()
    const onOpenFile = vi.fn()
    const { container } = render(
      <ObservationMaps
        view="activity"
        snapshot={snapshot}
        onSelectTask={onSelectTask}
        onOpenFile={onOpenFile}
      />
    )
    expect([...container.querySelectorAll('time')].map((time) => time.dateTime)).toEqual([
      '2026-12-01T04:00:00Z',
      '2026-12-01T12:34:56+09:00'
    ])
    expect(snapshot.tasks[0].taskId).toBe('untriaged')
    expect(container.textContent).toContain('Time unavailable')
    expect(container.textContent).toContain('agent-a')
    expect(container.textContent).toContain('r1')
    fireEvent.click(screen.getByRole('button', { name: 'shipped' }))
    expect(onSelectTask).toHaveBeenCalledWith('shipped')
    fireEvent.click(screen.getByRole('button', { name: 'other/src/auth.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith('other/src/auth.ts')
  })

  it('counts only matching tasks in progress and keeps failures separate from lifecycle', () => {
    const onSelectTask = vi.fn()
    const { container } = render(
      <ObservationMaps
        view="progress"
        snapshot={snapshot}
        selectedFile="src/auth.ts"
        onSelectTask={onSelectTask}
      />
    )
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
    expect(container.textContent).toContain('1 / 2')
    expect(container.textContent).toContain('Failed run recorded')
    expect(container.textContent).toContain('1 failed')
    expect(container.textContent).toContain('1 pending')
    expect(container.textContent).not.toContain('running')
    fireEvent.click(screen.getByRole('button', { name: 'untriaged' }))
    expect(onSelectTask).toHaveBeenCalledWith('untriaged')
  })

  it('distinguishes absent, empty, unmatched and mixed project data without showing stale tasks', () => {
    const props = { view: 'progress' as const, onSelectTask: vi.fn() }
    const { rerender } = render(<ObservationMaps {...props} snapshot={snapshot} />)
    rerender(<ObservationMaps {...props} snapshot={snapshot} selectedFile="src/Auth.ts" />)
    expect(screen.getByRole('status').textContent).toContain('No recorded tasks changed')
    rerender(<ObservationMaps {...props} snapshot={{ ...snapshot, tasks: [] }} />)
    expect(screen.getByRole('status').textContent).toContain('No tasks recorded')
    rerender(<ObservationMaps {...props} snapshot={undefined} />)
    expect(screen.getByRole('status').textContent).toContain('No authorized')
    rerender(<ObservationMaps {...props} snapshot={{ ...snapshot, projectId: 'another' }} />)
    expect(screen.getByRole('status').textContent).toContain('No authorized')
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
