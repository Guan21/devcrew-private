import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { readReviewedRehearsal } from '../../../../shared/harness/studio/rehearsal'
import { coordinatorCommands, isCoordinatorFile } from './coordinator-commands'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { LiveHarness } from './LiveHarness'
import type { Review } from './StudioReview'

type Props = {
  file: string
  review: Review
  run: string
  worktree: string
  model: string
  binding: string
  linux: boolean
  locked: boolean
  onLock: (locked: boolean) => void
}
async function hash(text: string) {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function prepareConnection(review: Review) {
  const { layoutKey: _layout, ...checked } = readReviewedRehearsal(JSON.stringify(review))
  const plan = await desktopPlan(JSON.stringify(checked.manifest))
  return {
    plan,
    studioReviewDigest: await hash(JSON.stringify(checked)),
    studioPbiDigest: await hash(checked.input)
  }
}

export function StudioConnection({
  file,
  review,
  run,
  worktree,
  model,
  binding,
  linux,
  locked,
  onLock
}: Props) {
  const [saved, setSaved] = useState<{
    plan: DesktopPlan
    studioReviewDigest: string
    studioPbiDigest: string
    name: string
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function save() {
    setBusy(true)
    setError(false)
    try {
      const checked = await prepareConnection(review)
      const result = await window.api.fs.saveDownloadedFile({
        suggestedName: `workflow-${checked.plan.digest.slice(0, 12)}.json`,
        content: checked.plan.content,
        encoding: 'utf8'
      })
      if (!result.canceled) {
        const name = result.destinationPath?.split(/[\\/]/).at(-1)
        if (!name || !isCoordinatorFile(name) || name.toLowerCase() === file.toLowerCase()) {
          setError(true)
        } else {
          setSaved({ ...checked, name })
        }
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const commands =
    saved &&
    coordinatorCommands({
      ...saved.plan,
      file: saved.name,
      run,
      worktree,
      parallel: '1',
      receipt: '',
      linux
    })
  return (
    <div className="space-y-2">
      {!locked && (
        <p>
          {translate(
            'harness.studioConnectHelp',
            'Save a separate v1 file beside the reviewed plan. Run the connection command once in the authenticated coordinator. Each approval permits one structured Codex start.'
          )}
        </p>
      )}
      {!saved && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void save()}
        >
          {translate('harness.studioSaveV1', 'Save execution manifest')}
        </Button>
      )}
      {error && (
        <p role="alert">
          {translate(
            'harness.preflightFile',
            'Export again using a simple JSON filename without spaces.'
          )}
        </p>
      )}
      {saved && commands && (
        <>
          {!locked && (
            <code className="block select-text break-all rounded-md bg-muted p-3">
              {commands.connect.replace(
                ' --json',
                ` --studio ${file} --expected-digest ${binding} --codex-model ${model} --json`
              )}
            </code>
          )}
          <LiveHarness
            target={{
              digest: saved.plan.digest,
              run,
              worktree,
              maxParallel: 1,
              studioDigest: binding,
              studioReviewDigest: saved.studioReviewDigest,
              studioPbiDigest: saved.studioPbiDigest,
              studioModel: model
            }}
            plan={saved.plan}
            onLock={onLock}
          />
        </>
      )}
    </div>
  )
}
