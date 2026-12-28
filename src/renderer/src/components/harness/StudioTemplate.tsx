import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { HarnessManifest } from '../../../../shared/harness/manifest'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { HarnessTemplates } from './HarnessTemplates'

export function StudioTemplate({ manifest }: { manifest: HarnessManifest }) {
  const [plan, setPlan] = useState<DesktopPlan>()
  const [failed, setFailed] = useState(false)
  async function prepare() {
    try {
      // Only the reviewed v1 instructions are reusable. Input and mappings belong to this rehearsal.
      setPlan(await desktopPlan(JSON.stringify(manifest)))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return plan ? (
    <HarnessTemplates plan={plan} defaultOpen />
  ) : (
    <>
      <Button size="sm" variant="outline" onClick={() => void prepare()}>
        {translate('harness.studioSaveSteps', 'Save steps without PBI or test plans')}
      </Button>
      {failed && (
        <p className="text-destructive" role="alert">
          {translate('harness.badPlan', 'Check the workflow and limits.')}
        </p>
      )}
    </>
  )
}
