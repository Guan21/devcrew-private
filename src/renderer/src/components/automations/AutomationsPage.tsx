import { HarnessDialogHost } from '@/components/harness/HarnessLauncher'
import { useAppStore } from '@/store'
import { AutomationsPageSurface } from './AutomationsPageSurface'
import { useAutomationsPageController } from './use-automations-page-controller'

export default function AutomationsPage(): React.JSX.Element {
  const controller = useAutomationsPageController()
  const openStudio = useAppStore((state) => state.openHarnessPage)
  return (
    <HarnessDialogHost onOpenStudio={openStudio}>
      <AutomationsPageSurface controller={controller} />
    </HarnessDialogHost>
  )
}
