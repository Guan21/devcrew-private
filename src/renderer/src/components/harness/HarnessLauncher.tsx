import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { isWebClientLocation } from '@/lib/web-client-location'
import { translate } from '@/i18n/i18n'

const HarnessDialog = lazy(() => import('./HarnessDialog'))

export function HarnessTrigger() {
  if (isWebClientLocation()) {
    return null
  }
  return (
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
  )
}

// The toolbar unmounts during a focus refresh when the automation list is empty.
export function HarnessDialogHost({
  children,
  onOpenStudio
}: {
  children: ReactNode
  onOpenStudio?: () => void
}) {
  const [loaded, setLoaded] = useState(false)
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setLoaded(true)
        }
      }}
    >
      {children}
      {loaded && (
        <Suspense fallback={null}>
          <HarnessDialog onOpenStudio={onOpenStudio} />
        </Suspense>
      )}
    </Dialog>
  )
}

export function HarnessLauncher() {
  return (
    <HarnessDialogHost>
      <HarnessTrigger />
    </HarnessDialogHost>
  )
}
