import { describe, expect, it } from 'vitest'
import { eligibleAssignmentProjects } from './project-eligibility'
import type { MainRepositoryCatalog } from '../github/project-source-main-repository-registration'

describe('organizational local Project choices', () => {
  function catalog() {
    return {
      projects: [{ id: 'p', displayName: 'Project', sourceRepoIds: ['r'] }],
      repos: [{ id: 'r', path: 'E:/repo', kind: 'git', executionHostId: 'local' }],
      setups: [
        {
          id: 's',
          projectId: 'p',
          repoId: 'r',
          path: 'E:/repo',
          hostId: 'local',
          setupState: 'ready'
        }
      ]
    } as unknown as {
      projects: MainRepositoryCatalog['projects'][number][]
      repos: MainRepositoryCatalog['repos'][number][]
      setups: MainRepositoryCatalog['setups'][number][]
    }
  }
  it('requires one coherent ready local native setup and refuses ambiguous remote additions', () => {
    const c = catalog()
    expect(eligibleAssignmentProjects(c, { kind: 'windows-host' }, 'win32')).toEqual([
      { id: 'p', label: 'Project' }
    ])
    c.setups.push({ ...c.setups[0], id: 'remote', hostId: 'ssh:host' })
    expect(eligibleAssignmentProjects(c, { kind: 'windows-host' }, 'win32')).toEqual([])
  })
  it('refuses missing runtime authority, WSL and paired runtime ownership', () => {
    const c = catalog()
    expect(eligibleAssignmentProjects(c, undefined, 'win32')).toEqual([])
    expect(eligibleAssignmentProjects(c, { kind: 'wsl', distro: 'Ubuntu' }, 'win32')).toEqual([])
    c.setups[0].runtimeOwnerEnvironmentId = 'paired'
    expect(eligibleAssignmentProjects(c, { kind: 'windows-host' }, 'win32')).toEqual([])
  })
})
