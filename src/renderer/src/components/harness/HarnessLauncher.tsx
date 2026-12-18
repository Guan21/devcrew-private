import { lazy, Suspense, useState } from 'react'
import { Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { isWebClientLocation } from '@/lib/web-client-location'
import { translate } from '@/i18n/i18n'

const HarnessDialog = lazy(() => import('./HarnessDialog'))

export function HarnessLauncher() {
  const [loaded, setLoaded] = useState(false)
  if (isWebClientLocation()) {
    return null
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setLoaded(true)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          data-harness-launcher=""
          type="button"
          variant="outline"
          size="sm"
          aria-label={translate('harness.launch', 'Harness')}
        >
          <Workflow className="size-4" />
          <span className="hidden md:inline">{translate('harness.launch', 'Harness')}</span>
        </Button>
      </DialogTrigger>
      {loaded && (
        <Suspense fallback={null}>
          <HarnessDialog />
        </Suspense>
      )}
    </Dialog>
  )
}
