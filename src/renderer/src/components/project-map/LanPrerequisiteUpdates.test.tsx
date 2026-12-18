// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanState } from '../../../../shared/lan-team'
import { LanPrerequisiteUpdates } from './LanPrerequisiteUpdates'
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))
afterEach(cleanup)

const me = 'a'.repeat(24)
function state(): LanState {
  return {
    mode: 'connected',
    role: 'member',
    addresses: [],
    teamId: 'team',
    deviceId: me,
    collaboration: {
      sessionId: 'session',
      peers: [],
      activity: [],
      inbox: [],
      ownership: { revision: 1, assignments: [{ deviceId: me, taskId: 'UI', revision: 1 }] },
      dependencies: { revision: 1, links: [{ taskId: 'UI', dependsOn: 'API' }] }
    },
    snapshot: {
      projectId: 'P',
      tasks: [
        { taskId: 'UI', projectId: 'P', evidenceRefs: ['work'] },
        { taskId: 'API', projectId: 'P', evidenceRefs: ['start', 'done'] }
      ]
    } as LanState['snapshot'],
    recentEvents: [
      {
        projectId: 'P',
        taskId: 'API',
        deviceId: 'b'.repeat(24),
        eventId: 'start',
        occurredAt: '2026-12-16T00:00:00Z',
        action: 'task.started'
      }
    ]
  }
}

it('surfaces the newest evidence for a direct prerequisite to its owner, without repeating on poll', () => {
  const s = state()
  const { rerender } = render(<LanPrerequisiteUpdates state={s} />)
  expect(screen.getByText('Task started')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Mark seen' }))
  rerender(<LanPrerequisiteUpdates state={structuredClone(s)} />)
  expect(screen.queryByRole('button', { name: 'Mark seen' })).toBeNull()
  s.recentEvents!.push({ ...s.recentEvents![0], action: 'review.completed', eventId: 'done' })
  rerender(<LanPrerequisiteUpdates state={s} />)
  expect(screen.getByText('Review completed')).toBeTruthy()
  expect(screen.getByText('done')).toBeTruthy()
  expect(screen.queryByText('Task started')).toBeNull()
  expect(screen.getByRole('button', { name: 'Mark seen' })).toBeTruthy()
})
it('drops notice and read state on transfer and ignores unrelated evidence', () => {
  const s = state()
  const { rerender, container } = render(<LanPrerequisiteUpdates state={s} />)
  fireEvent.click(screen.getByRole('button', { name: 'Mark seen' }))
  for (const input of [
    { ...s, deviceId: 'other' },
    { ...s, mode: 'reconnecting' as const },
    { ...s, role: 'reviewer' as const },
    { ...s, recentEvents: [{ ...s.recentEvents![0], projectId: 'X' }] },
    { ...s, recentEvents: [{ ...s.recentEvents![0], eventId: 'unknown' }] },
    { ...s, collaboration: { ...s.collaboration!, dependencies: undefined } },
    { ...s, collaboration: { ...s.collaboration!, ownership: undefined } }
  ]) {
    rerender(<LanPrerequisiteUpdates state={input} />)
    expect(container.textContent).toBe('')
  }
  rerender(<LanPrerequisiteUpdates state={s} />)
  expect(screen.getByRole('button', { name: 'Mark seen' })).toBeTruthy()
})
