import ProjectPulsePage from '../components/project-pulse/ProjectPulsePage'
import { useSelectedImpactProject } from './use-selected-impact-project'

export default function ProjectPulseDesktopPage(): React.JSX.Element {
  const { projectId, scopeKey } = useSelectedImpactProject()
  return <ProjectPulsePage key={scopeKey} projectId={projectId} />
}
