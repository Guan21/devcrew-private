import type { MainRepositoryCatalog } from '../github/project-source-main-repository-registration'
import { resolveProjectExecutionRuntime } from '../../shared/project-execution-runtime'
import { isWslUncPath } from '../../shared/wsl-paths'

export function eligibleAssignmentProjects(
  catalog: MainRepositoryCatalog,
  windowsDefault: unknown,
  platform: string
): { id: string; label: string }[] {
  return catalog.projects
    .filter((project) => {
      const setups = catalog.setups.filter((setup) => setup.projectId === project.id)
      if (
        catalog.projects.filter((entry) => entry.id === project.id).length !== 1 ||
        setups.length !== 1
      ) {
        return false
      }
      const setup = setups[0]!
      const repos = catalog.repos.filter((repo) => repo.id === setup.repoId)
      if (repos.length !== 1) {
        return false
      }
      const repo = repos[0]!
      const runtime = resolveProjectExecutionRuntime({
        appPlatform: platform,
        projectId: project.id,
        projectRuntimePreference: project.localWindowsRuntimePreference,
        globalWindowsRuntimeDefault: windowsDefault
      })
      return (
        (platform !== 'win32' || !!windowsDefault) &&
        runtime.status === 'resolved' &&
        ['windows-host', 'local-host'].includes(runtime.runtime.kind) &&
        setup.hostId === 'local' &&
        (setup.executionHostId == null || setup.executionHostId === 'local') &&
        setup.connectionId == null &&
        setup.runtimeOwnerEnvironmentId == null &&
        setup.setupState === 'ready' &&
        project.sourceRepoIds.length === 1 &&
        project.sourceRepoIds[0] === repo.id &&
        setup.path === repo.path &&
        repo.connectionId == null &&
        (repo.executionHostId == null || repo.executionHostId === 'local') &&
        !isWslUncPath(repo.path) &&
        !isWslUncPath(setup.path)
      )
    })
    .map((project) => ({ id: project.id, label: project.displayName }))
}
