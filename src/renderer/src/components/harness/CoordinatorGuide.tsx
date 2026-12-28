import { translate } from '@/i18n/i18n'

export function CoordinatorGuide() {
  return (
    <p className="text-xs text-muted-foreground">
      {translate(
        'harness.coordinatorGuide',
        'Use a dedicated local agent in this DevCrew window. The bundled orca CLI connects the workflow. Reading the orca-cli and orchestration guides installs nothing. Return here to approve each stage.'
      )}
    </p>
  )
}
