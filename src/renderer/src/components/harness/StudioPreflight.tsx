import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type { HarnessManifest } from '../../../../shared/harness/manifest'
import { isStudioModel } from '../../../../shared/harness/studio/rehearsal'
import { isHarnessPlacement } from '../../../../shared/harness/preview'
import { getOrcaCliCommandNameForPlatform } from '../../../../shared/orca-cli-command-name'
import { isCoordinatorFile, runInput } from './coordinator-commands'
import { LocalWorktreePicker } from './LocalWorktreePicker'

type Agent = HarnessManifest['tasks'][number]['agent']

export function StudioPreflight({ file, manifest }: { file: string; manifest: HarnessManifest }) {
  const [run, setRun] = useState('')
  const [worktree, setWorktree] = useState('')
  const [models, setModels] = useState({ codex: '', claude: '' })
  const [previous, setPrevious] = useState('')
  const agents = Array.from(new Set(manifest.tasks.map((t) => t.agent)))
  const linux =
    window.api?.platform?.get?.()?.platform === 'linux' || navigator.userAgent.includes('Linux')
  const cli = linux ? getOrcaCliCommandNameForPlatform('linux') : 'orca'
  const valid =
    isCoordinatorFile(file) &&
    isHarnessPlacement(run, worktree, '1') &&
    agents.every((a) => isStudioModel(models[a])) &&
    (!previous || /^[a-f0-9]{64}$/.test(previous))
  const command = valid
    ? [
        cli,
        'harness preflight',
        '--file',
        file,
        '--run',
        run,
        '--worktree',
        worktree,
        ...agents.map((agent: Agent) => `--${agent}-model ${models[agent]}`),
        ...(previous ? ['--expected-digest', previous] : []),
        '--json'
      ].join(' ')
    : null
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        {translate('harness.preflightTitle', 'Check the execution target')}
      </summary>
      <div className="mt-3 space-y-3 text-xs">
        <p>
          {translate(
            'harness.preflightHelp',
            'Use a dedicated empty Run in the matching local coordinator terminal. Run the command in the export folder. The secondary worktree must already contain the exact reviewed PBI.md. This only checks the files and requested models. It cannot approve or start work.'
          )}
        </p>
        <code className="select-text break-all">{file}</code>
        {!isCoordinatorFile(file) ? (
          <p role="alert">
            {translate(
              'harness.preflightFile',
              'Export again using a simple JSON filename without spaces.'
            )}
          </p>
        ) : (
          <>
            <Label className="grid gap-1">
              {translate('harness.run', 'Run ID')}
              <Input
                value={run}
                placeholder="run_…"
                onChange={(e) => setRun(runInput(e.target.value))}
              />
            </Label>
            <Label className="grid gap-1">
              {translate('harness.worktree', 'Worktree identity')}
              <Input
                value={worktree}
                placeholder="identity:wt2:local:…"
                onChange={(e) => setWorktree(e.target.value.trim())}
              />
            </Label>
            <LocalWorktreePicker onPick={setWorktree} />
            {agents.map((agent) => (
              <Label key={agent} className="grid gap-1">
                {translate('harness.preflightModel', 'Requested model for {{agent}}', { agent })}
                <Input
                  value={models[agent]}
                  maxLength={512}
                  onChange={(e) => setModels({ ...models, [agent]: e.target.value.trim() })}
                />
              </Label>
            ))}
            <Label className="grid gap-1">
              {translate('harness.preflightDigest', 'Previous binding digest (optional)')}
              <Input value={previous} onChange={(e) => setPrevious(e.target.value.trim())} />
            </Label>
            {command ? (
              <code className="block select-text break-all rounded-md bg-muted p-3">{command}</code>
            ) : (
              <p className="text-muted-foreground">
                {translate(
                  'harness.preflightInvalid',
                  'Enter a valid local target and specific model IDs to prepare the read-only command.'
                )}
              </p>
            )}
          </>
        )}
      </div>
    </details>
  )
}
