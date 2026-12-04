// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RunProjectAssignmentSection,
  RunProjectAssignmentView
} from './RunProjectAssignmentSection'
import { RunAssignmentController } from './run-assignment-controller'
import type { RunProjectAssignmentApi } from '../../../../shared/run-project-assignment'

afterEach(() => {
  delete globalThis.__ORCA_BUILD_PROFILE__
})
describe('Run Project assignment presentation', () => {
  it.each([
    ['missing_native_admission', 'No current local Run admission is available.'],
    ['missing_authorized_project_root', 'Project folder execution authorization is unavailable.'],
    ['unknown secret path', null]
  ])('explains %s using bounded unavailable copy', async (reason, explanation) => {
    const controller = new RunAssignmentController({
      options: async () => ({
        enabled: true,
        profile: 'personal',
        runs: [{ id: 'r' }],
        projects: []
      }),
      select: async () => ({
        selectionId: 't',
        view: {
          runId: 'r',
          projectId: null,
          projectLabel: null,
          revision: 0,
          status: 'unassigned',
          executionIdentity: { availability: 'unavailable', reason }
        }
      })
    } as unknown as RunProjectAssignmentApi)
    await controller.load()
    await controller.select('r', null)
    const html = renderToStaticMarkup(<RunProjectAssignmentView controller={controller} />)
    expect(html).toContain('Trusted execution is unavailable')
    expect(html).not.toContain('unknown secret path')
    if (explanation) {
      expect(html).toContain(explanation)
      await controller.select(null, null)
      expect(
        renderToStaticMarkup(<RunProjectAssignmentView controller={controller} />)
      ).not.toContain(explanation)
    }
    controller.dispose()
    expect(renderToStaticMarkup(<RunProjectAssignmentView controller={controller} />)).toBe('')
  })

  it('hides Corporate and remote contexts', () => {
    globalThis.__ORCA_BUILD_PROFILE__ = 'corporate'
    expect(renderToStaticMarkup(<RunProjectAssignmentSection local />)).toBe('')
    delete globalThis.__ORCA_BUILD_PROFILE__
    expect(renderToStaticMarkup(<RunProjectAssignmentSection local={false} />)).toBe('')
  })
  it('renders explicit selectors, profile and untrusted provenance without Run objectives', async () => {
    const controller = new RunAssignmentController({
      options: async () => ({
        enabled: true,
        profile: 'isolated-development',
        runs: [{ id: 'actual-run-id', objective: 'secret' }],
        projects: [{ id: 'p1', label: 'One' }]
      })
    } as unknown as RunProjectAssignmentApi)
    await controller.load()
    const html = renderToStaticMarkup(<RunProjectAssignmentView controller={controller} />)
    expect(html).toContain('Choose a Run')
    expect(html).toContain('Choose a Project')
    expect(html).toContain('isolated-development')
    expect(html).toContain('user_declared')
    expect(html).toContain('Trusted execution is unavailable')
    expect(html).toContain('Task completion')
    expect(html).not.toContain('secret')
  })
  it.each(['unassigned', 'user_declared', 'revoked', 'needs_reconfirmation'] as const)(
    'displays %s without promotion',
    async (status) => {
      const controller = new RunAssignmentController({
        options: async () => ({
          enabled: true,
          profile: 'personal',
          runs: [{ id: 'r' }],
          projects: []
        }),
        select: async () => ({
          selectionId: 't',
          view: { runId: 'r', projectId: null, projectLabel: null, revision: 0, status }
        })
      } as unknown as RunProjectAssignmentApi)
      await controller.load()
      await controller.select('r', null)
      expect(renderToStaticMarkup(<RunProjectAssignmentView controller={controller} />)).toContain(
        status
      )
    }
  )
})
