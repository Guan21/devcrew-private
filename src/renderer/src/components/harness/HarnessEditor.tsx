import { ChevronDown, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { buildHarness } from '../../../../shared/harness/builder'
import { getHarnessStarters } from './harness-starters'

export const initialDraft = {
  mode: 'guided',
  goal: '',
  acceptance: '',
  constraints: '',
  agent: 'codex',
  reviewer: 'codex',
  starts: '3',
  minutes: '15',
  estimate: '',
  codex: '',
  claude: '',
  source: '',
  importedName: ''
}
export type Draft = typeof initialDraft

export function draftSource(draft: Draft) {
  if (draft.mode === 'import') {
    return draft.source
  }
  const { goal, acceptance, constraints, agent, reviewer } = draft
  const provider = (name: string) => (name === 'claude' ? 'claude' : 'codex')
  const cents = (name: 'codex' | 'claude') =>
    [agent, reviewer].includes(name) ? Number(draft[name]) : undefined
  const estimate =
    draft.estimate || draft[provider(agent)] || draft[provider(reviewer)]
      ? {
          maxUsdCents: Number(draft.estimate),
          usdCentsPerStart: { codex: cents('codex'), claude: cents('claude') }
        }
      : undefined
  return JSON.stringify(
    buildHarness({
      goal,
      acceptance,
      constraints: constraints.trim() ? constraints : undefined,
      agent: provider(agent),
      reviewer: provider(reviewer),
      limits: { maxStarts: Number(draft.starts), maxMinutes: Number(draft.minutes), estimate }
    })
  )
}

type Props = { draft: Draft; change: (patch: Partial<Draft>) => void; load: (file: File) => void }
export function HarnessEditor({ draft, change, load }: Props) {
  function choose(key: 'agent' | 'reviewer', label: string) {
    const id = `harness-${key}`
    return (
      <div className="space-y-2">
        <Label htmlFor={id}>{label}</Label>
        <Select value={draft[key]} onValueChange={(value) => change({ [key]: value })}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="codex">{translate('harness.codex', 'Codex')}</SelectItem>
            <SelectItem value="claude">{translate('harness.claude', 'Claude')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    )
  }
  function amount(
    key: 'starts' | 'minutes' | 'estimate' | 'codex' | 'claude',
    label: string,
    max?: number
  ) {
    const id = `harness-${key}`
    return (
      <div className="min-w-0 space-y-2">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          className="scroll-my-4"
          onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: 'nearest' })}
          maxLength={max ? 2 : 15}
          placeholder={max ? `1–${max}` : '—'}
          value={draft[key]}
          onChange={(e) => {
            if (/^\d*$/.test(e.target.value)) {
              change({ [key]: e.target.value })
            }
          }}
        />
      </div>
    )
  }
  return (
    <Tabs value={draft.mode} onValueChange={(mode) => change({ mode })} className="gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>
          <TabsTrigger value="guided">{translate('harness.guided', 'Guided setup')}</TabsTrigger>
          <TabsTrigger value="import">{translate('harness.import', 'Import')}</TabsTrigger>
        </TabsList>
        {draft.mode === 'guided' &&
          !draft.goal &&
          !draft.acceptance &&
          !draft.constraints &&
          !draft.source &&
          !draft.importedName && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="sm">
                  {translate('harness.starterMenu', 'Start from an example')}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {getHarnessStarters().map(({ label, goal, acceptance, constraints }) => (
                  <DropdownMenuItem
                    key={label}
                    onSelect={() => change({ goal, acceptance, constraints })}
                  >
                    {label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
      </div>
      <TabsContent value="guided" className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="harness-goal">{translate('harness.goal', 'Goal')}</Label>
          <Textarea
            id="harness-goal"
            maxLength={2000}
            value={draft.goal}
            placeholder={translate('harness.goalHint', 'What should change for the user?')}
            onChange={(e) => change({ goal: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="harness-acceptance">
            {translate('harness.acceptance', 'Acceptance criteria')}
          </Label>
          <Textarea
            id="harness-acceptance"
            maxLength={1000}
            value={draft.acceptance}
            placeholder={translate(
              'harness.acceptanceHint',
              'Give an example and a failure case to test.'
            )}
            onChange={(e) => change({ acceptance: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="harness-constraints">
            {translate('harness.constraints', 'Constraints (optional)')}
          </Label>
          <Input
            id="harness-constraints"
            maxLength={600}
            value={draft.constraints}
            onChange={(e) => change({ constraints: e.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {choose('agent', translate('harness.agent', 'Implementation and tests'))}
          {choose('reviewer', translate('harness.reviewer', 'Independent review'))}
        </div>
        <details className="rounded-lg border bg-muted/30 p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {translate('harness.limits', 'Limits per approval')}{' '}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {translate('harness.limitSummary', '{{starts}} starts · {{minutes}} min', {
                starts: draft.starts,
                minutes: draft.minutes
              })}
            </span>
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {amount('starts', translate('harness.starts', 'Worker starts'), 3)}
            {amount('minutes', translate('harness.minutes', 'Scheduling minutes'), 60)}
          </div>
          <p className="my-3 text-xs text-muted-foreground">
            {translate(
              'harness.estimateHint',
              'Optional estimates in US cents. Enter an allowance and a rate per worker. Provider charges can exceed these estimates.'
            )}
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {amount('estimate', translate('harness.allowance', 'Allowance'))}
            {[draft.agent, draft.reviewer].includes('codex') && amount('codex', 'Codex')}
            {[draft.agent, draft.reviewer].includes('claude') && amount('claude', 'Claude')}
          </div>
        </details>
      </TabsContent>
      <TabsContent value="import" className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => document.getElementById('harness-file')?.click()}
          >
            <Upload />
            {translate('harness.choose', 'Choose file')}
          </Button>
          <input
            hidden
            id="harness-file"
            type="file"
            accept=".json,.yaml,.yml,.md,.markdown"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) {
                load(file)
              }
            }}
          />
          <span className="text-xs text-muted-foreground">
            {translate('harness.formats', 'JSON, YAML or fenced Markdown · up to 64 KiB')}
          </span>
        </div>
        <Label htmlFor="harness-source">{translate('harness.source', 'Workflow source')}</Label>
        <Textarea
          className="h-64 font-mono text-xs"
          id="harness-source"
          spellCheck={false}
          value={draft.source}
          onChange={(e) => change({ source: e.target.value, importedName: '' })}
        />
      </TabsContent>
    </Tabs>
  )
}
