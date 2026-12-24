// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  commitDevelopmentEventFixture,
  fileChangedDevelopmentEventFixture,
  pullRequestDevelopmentEventFixture,
  taskLifecycleDevelopmentEventFixture
} from '../../../../shared/development-event-fixtures'
import type { DevelopmentEvent } from '../../../../shared/development-event-types'
import { ProjectPulsePage } from './ProjectPulsePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

async function renderPage(props: Parameters<typeof ProjectPulsePage>[0]): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<ProjectPulsePage {...props} />)
  })
}

function text(): string {
  return container?.textContent ?? ''
}

function select(name: string): HTMLSelectElement {
  const field = container?.querySelector(`select[aria-label="${name}"]`)
  if (!(field instanceof HTMLSelectElement)) {
    throw new Error(`Missing select: ${name}`)
  }
  return field
}

function eventAt<T extends DevelopmentEvent>(event: T, occurredAt: string): T {
  return { ...event, occurredAt }
}

type AgentDevelopmentEvent = Extract<
  DevelopmentEvent,
  { eventType: 'agent.started' | 'agent.completed' | 'agent.failed' }
>

function agentDevelopmentEventFixture(
  overrides: Partial<AgentDevelopmentEvent> & Pick<AgentDevelopmentEvent, 'eventType'>
): AgentDevelopmentEvent {
  const { eventType, ...rest } = overrides
  return {
    version: 1,
    eventId: 'agent-event',
    eventType,
    occurredAt: '2026-09-30T00:00:00.000Z',
    projectId: 'project-1',
    source: 'devcrew.fixture',
    actor: { type: 'agent', id: 'agent-1', provider: 'codex' },
    payload: { agentId: 'agent-1', status: 'started' },
    ...rest
  } as AgentDevelopmentEvent
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
  }
  root = null
  container?.remove()
  container = null
})

describe('ProjectPulsePage', () => {
  it('shows observed Git conflicts without inferring an edit or a task', async () => {
    await renderPage({
      events: [
        fileChangedDevelopmentEventFixture({
          source: 'local-git-status',
          payload: {
            path: 'src/entry.ts',
            changeType: 'modified',
            metadata: { observation: true, conflicted: true }
          }
        })
      ]
    })
    expect(text()).toContain('Merge conflicts')
    expect(text()).toContain('src/entry.ts')
    expect(text()).toContain('Observed')
    expect(text()).not.toContain('src/entry.ts changed')
  })

  it('opens only a valid provider target for the actual pull request number', async () => {
    const openUrl = vi.fn()
    const url = 'https://github.com/example/registered/pull/19'
    vi.stubGlobal('api', { shell: { openUrl } })
    try {
      await renderPage({
        events: [url, `${url}2`, 'javascript:void(0)'].map((target, index) =>
          pullRequestDevelopmentEventFixture({
            eventId: `pr-${index}`,
            payload: { provider: 'github', pullRequestId: '19', url: target }
          })
        )
      })
      const targets = container!.querySelectorAll('ol > li button')
      expect(targets).toHaveLength(1)
      fireEvent.click(targets[0])
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(url)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps a missing collection distinct from a successful empty read', async () => {
    await renderPage({})
    expect(text()).not.toContain('Build Project Pulse timeline MVP')
    expect(text()).not.toContain('abc1234')
    expect(text()).not.toContain('No recent timeline events')
    expect(text()).not.toContain('fixture')
    expect(text()).toContain('Could not read project activity.')
    expect(container?.querySelector('ol')).toBeNull()
  })

  it('limits counters, filters and timeline to the selected project before deduplication', async () => {
    const events = ['foreign', 'selected'].map((projectId) =>
      taskLifecycleDevelopmentEventFixture({
        projectId,
        eventId: 'same-event',
        taskId: 'same-task',
        actor: { type: 'human', id: projectId },
        payload: { title: `${projectId} activity` }
      })
    )
    vi.stubGlobal('api', { projectSource: { subscribeImpactReview: () => () => {} } })
    try {
      await renderPage({ projectId: 'selected', events })
      expect(text()).not.toContain('foreign')
      expect(text()).toContain('selected activity')
      expect(container?.querySelector('section')?.textContent).toContain('1Active tasks')
      expect([...select('Filter by actor').options].map((o) => o.value)).toEqual(['', 'selected'])
      expect(container?.querySelectorAll('ol > li')).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('identifies the commit source, full SHA and timestamp without exposing metadata', async () => {
    const sha = 'feb117dc08ae0c7c787cecfc08433c97591ec453'
    const commit = commitDevelopmentEventFixture({
      source: 'git.log',
      payload: { sha, message: 'Keep receipts', metadata: { secret: 'redacted-value' } }
    })
    await renderPage({ events: [commit] })
    const row = container?.querySelector('ol > li')
    expect(row?.textContent).toContain('Keep receipts')
    expect(row?.textContent).toContain(commit.source)
    const timestamp = row?.querySelector('time')
    const instant = new Date(commit.occurredAt)
    expect(timestamp?.dateTime).toBe(commit.occurredAt)
    expect(timestamp?.textContent).toBe(
      instant.toLocaleTimeString(undefined, { timeStyle: 'short' })
    )
    expect(timestamp?.title).toBe(
      instant.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'long' })
    )
    expect(row?.querySelector(`[title="${sha}"]`)).not.toBeNull()
    expect(row?.textContent).not.toContain('redacted-value')
  })

  it('preserves separate rows for matching event IDs in different projects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const events = ['Project A', 'Project B'].map((title) =>
        taskLifecycleDevelopmentEventFixture({
          projectId: title,
          eventId: 'same-event',
          payload: { title }
        })
      )
      await renderPage({ events })
      const rows = [...(container?.querySelectorAll('ol > li') ?? [])]
      expect(rows).toHaveLength(2)
      expect(rows[0].textContent).toContain('Project A')
      expect(rows[1].textContent).toContain('Project B')
      await act(async () => {
        root?.render(<ProjectPulsePage events={[events[1], events[0]]} />)
      })
      const reorderedRows = [...(container?.querySelectorAll('ol > li') ?? [])]
      expect(reorderedRows[0]).toBe(rows[1])
      expect(reorderedRows[1]).toBe(rows[0])
      expect(error).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  it('renders DevCrew pulse counters and a chronological timeline from DevelopmentEvent fixtures', async () => {
    await renderPage({
      events: [
        eventAt(
          taskLifecycleDevelopmentEventFixture({
            eventId: 'task-started',
            eventType: 'task.started',
            taskId: '42',
            payload: { title: 'Build pulse' }
          }),
          '2026-09-30T14:22:00Z'
        ),
        eventAt(
          fileChangedDevelopmentEventFixture({
            eventId: 'file-changed',
            payload: { path: 'src/auth.ts', changeType: 'modified' }
          }),
          '2026-09-30T14:25:00Z'
        ),
        eventAt(
          commitDevelopmentEventFixture({
            eventId: 'commit-created',
            payload: { sha: 'abcdef123456', message: 'Add pulse' }
          }),
          '2026-09-30T14:31:00Z'
        )
      ]
    })

    expect(text()).toContain('DevCrew Project Pulse')
    expect(text()).toContain('Active tasks')
    expect(text()).toContain('1')
    const commitIndex = text().indexOf('Commit abcdef1 created')
    const fileIndex = text().indexOf('src/auth.ts changed')
    const taskIndex = text().indexOf('Started task #42')
    expect(commitIndex).toBeGreaterThanOrEqual(0)
    expect(commitIndex).toBeLessThan(fileIndex)
    expect(fileIndex).toBeLessThan(taskIndex)
  })

  it('filters the timeline without duplicating event state', async () => {
    await renderPage({
      events: [
        fileChangedDevelopmentEventFixture({
          eventId: 'file-changed',
          payload: { path: 'src/auth.ts', changeType: 'modified' }
        }),
        agentDevelopmentEventFixture({
          eventId: 'agent-started',
          eventType: 'agent.started',
          actor: { type: 'agent', id: 'codex-1', provider: 'codex' },
          payload: { agentId: 'codex-1', status: 'started' }
        })
      ]
    })

    await act(async () => {
      fireEvent.change(select('Filter by category'), { target: { value: 'agent' } })
    })

    expect(text()).toContain('codex-1 (Codex) started')
    expect(text()).not.toContain('src/auth.ts changed')
  })

  it('selects literal all actor and task IDs separately from the all choice', async () => {
    await renderPage({
      events: [
        taskLifecycleDevelopmentEventFixture({
          eventId: 'literal-all',
          taskId: 'all',
          actor: { type: 'agent', id: 'all' },
          payload: { title: 'Literal identity' }
        }),
        taskLifecycleDevelopmentEventFixture({
          eventId: 'other',
          taskId: 'other',
          actor: { type: 'agent', id: 'other' },
          payload: { title: 'Other identity' }
        })
      ]
    })

    for (const label of ['Filter by actor', 'Filter by task']) {
      await act(async () => {
        fireEvent.change(select(label), { target: { value: 'all' } })
      })
      expect(text()).toContain('Literal identity')
      expect(text()).not.toContain('Other identity')
      await act(async () => {
        fireEvent.change(select(label), { target: { value: '' } })
      })
      expect(text()).toContain('Literal identity')
      expect(text()).toContain('Other identity')
    }
  })

  it('renders empty, loading, and error states', async () => {
    await renderPage({ events: [] })
    expect(text()).toContain('No recent timeline events')

    await act(async () => {
      root?.render(<ProjectPulsePage events={[]} state="loading" />)
    })
    expect(text()).toContain('Loading DevCrew activity')

    await act(async () => {
      root?.render(
        <ProjectPulsePage events={[]} state="error" errorMessage="Fixture load failed" />
      )
    })
    expect(text()).toContain('DevCrew activity is unavailable')
    expect(text()).toContain('Fixture load failed')
  })

  it('does not render raw payload metadata', async () => {
    await renderPage({
      events: [
        taskLifecycleDevelopmentEventFixture({
          eventId: 'task-started',
          payload: { title: 'Build pulse', metadata: { secret: 'raw-payload-marker' } }
        })
      ]
    })

    expect(text()).toContain('Build pulse')
    expect(text()).not.toContain('raw-payload-marker')
    expect(text()).not.toContain('"metadata"')
  })
})
