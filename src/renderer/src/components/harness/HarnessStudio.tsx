import { lastLiveRun, subscribeLiveRun, type LiveRunLink } from './live-run-link'
import { LiveHarness } from './LiveHarness'
import { useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, ChevronRight, FileText, FolderOpen, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '../../store'
import { MAX_STUDIO_BYTES } from '../../../../shared/harness/studio/rehearsal'
import { parseHarness } from '../../../../shared/harness/manifest'
import { HarnessLauncher } from './HarnessLauncher'
import { HarnessTemplates } from './HarnessTemplates'
import SessionDraft from './session/SessionDraft'
import { newRehearsal, restoreRehearsal, type Rehearsal } from './studio-rehearsal'
import StudioWorkspace from './StudioWorkspace'

export default function HarnessStudio() {
  const close = useAppStore((s) => s.closeHarnessPage)
  const link = useSyncExternalStore(subscribeLiveRun, lastLiveRun)
  const [returning, setReturning] = useState<LiveRunLink>()
  const [draft, setDraft] = useState<Rehearsal>()
  const [session, setSession] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  async function reopen(file: File) {
    setBusy(true)
    try {
      if (file.size > MAX_STUDIO_BYTES) {
        throw new Error('Unsupported file size or content')
      }
      const restored = restoreRehearsal(
        new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      )
      setDraft(restored)
      setError('')
    } catch {
      setError(
        translate(
          'harness.studioRestoreError',
          'Cannot reopen this rehearsal. Select an exported Studio plan with a valid workflow.'
        )
      )
    } finally {
      setBusy(false)
    }
  }
  function back() {
    if (draft || session || returning) {
      setReturning(undefined)
      setSession(false)
      setDraft(undefined)
    } else {
      close()
    }
  }
  return (
    <main className="scrollbar-sleek h-full min-w-0 flex-1 overflow-y-auto bg-background text-sm text-foreground">
      <div className="mx-auto max-w-5xl space-y-5 p-5">
        <header className="flex flex-wrap items-center gap-3 border-b pb-4">
          <Button variant="ghost" size="sm" onClick={back}>
            <ArrowLeft />
            {draft || session || returning
              ? translate('harness.studioHome', 'My workflows')
              : translate('harness.studioBack', 'Back')}
          </Button>
          <h1 className="mr-auto text-base font-semibold">Harness Studio</h1>
          <HarnessLauncher />
        </header>
        {returning ? (
          <LiveHarness
            target={returning.target}
            plan={returning.plan}
            returning={returning}
            connect={returning.connect}
          />
        ) : draft ? (
          <StudioWorkspace initial={draft} />
        ) : session ? (
          <SessionDraft onDraft={(manifest) => setDraft(newRehearsal('session', manifest))} />
        ) : (
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="mr-auto font-medium">
                {translate('harness.studioHome', 'My workflows')}
              </h2>
              {link && window.api?.harnessControl && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setReturning(link)}
                >
                  {translate('harness.returnRun', 'Return to Run')} · {link.target.run}
                </Button>
              )}
              <input
                ref={picker}
                type="file"
                hidden
                accept=".json"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) {
                    void reopen(file)
                  }
                }}
              />
              <Button size="sm" variant="outline" onClick={() => picker.current?.click()}>
                <FolderOpen />
                {translate('harness.studioReopen', 'Open rehearsal')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSession(true)}>
                {translate('harness.studioSession', 'Draft from session')}
              </Button>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="divide-y rounded-lg border">
              {(
                [
                  [
                    'demo',
                    Workflow,
                    translate('harness.studioDemo', 'Order filters · Demo'),
                    translate(
                      'harness.studioDemoHint',
                      'Review seven stages with the built-in PBI-042 and find a missing test.'
                    )
                  ],
                  [
                    'generic',
                    FileText,
                    translate('harness.studioGeneric', 'Seven stages · Your PBI'),
                    translate(
                      'harness.studioGenericHint',
                      'Paste a requirement or choose a local PBI.md to start a new rehearsal.'
                    )
                  ]
                ] as const
              ).map(([mode, Icon, title, hint]) => (
                <button
                  type="button"
                  key={mode}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-lg p-4 text-start hover:bg-accent"
                  onClick={() => setDraft(newRehearsal(mode))}
                >
                  <Icon className="size-5 shrink-0 text-muted-foreground" />
                  <span className="flex-1">
                    <span className="block font-medium">{title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </button>
              ))}
            </div>
            <HarnessTemplates
              readOnly
              onLoad={(source) => setDraft(newRehearsal('legacy', parseHarness(source, 'json')))}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'harness.studioLocal',
                'Rehearsals use local rules only. Use Harness for the original import and coordinator tools.'
              )}
            </p>
          </fieldset>
        )}
      </div>
    </main>
  )
}
