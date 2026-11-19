import ProjectPulsePage from '../components/project-pulse/ProjectPulsePage'
import { useActiveRepo, useProjectHostSetupProjection } from '../store/selectors'
import { useAppStore } from '../store'
import { getExecutionHostIdForFolderWorkspace } from '../lib/folder-workspace-runtime-owner'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'

export default function ProjectPulseDesktopPage(): React.JSX.Element {
  const repo = useActiveRepo()
  const projection = useProjectHostSetupProjection()
  const selectedKey = useAppStore((state) => state.activeWorkspaceKey ?? state.activeWorktreeId)
  const selection = selectedKey ? parseWorkspaceKey(selectedKey) : null
  const folderId = selection?.type === 'folder' ? selection.folderWorkspaceId : undefined
  const hostId = useAppStore((state) =>
    folderId
      ? getExecutionHostIdForFolderWorkspace(state, folderId)
      : (state.activeWorkspaceExecutionHostId ?? (repo ? getRepoExecutionHostId(repo) : null))
  )
  const matchingProjects =
    !folderId && repo
      ? projection.projects.filter(
          (project) =>
            project.sourceRepoIds.includes(repo.id) &&
            projection.setups.some(
              (setup) =>
                setup.projectId === project.id &&
                setup.repoId === repo.id &&
                setup.hostId === hostId
            )
        )
      : []
  // Folder UUIDs and linked task contexts do not establish a Main Project mapping.
  const projectId = matchingProjects.length === 1 ? matchingProjects[0].id : undefined
  const scopeKey = JSON.stringify([
    hostId,
    folderId ? 'folder' : 'repository',
    folderId ?? repo?.id ?? null,
    projectId ?? null
  ])

  return <ProjectPulsePage key={scopeKey} projectId={projectId} />
}
