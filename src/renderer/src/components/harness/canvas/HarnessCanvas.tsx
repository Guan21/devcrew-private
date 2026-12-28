import { useId, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import type { HarnessManifest } from '../../../../../shared/harness/manifest'
import { splitRestriction, splitTask, type CanvasTask } from './canvas-graph'
import { WorkflowGraph } from './WorkflowGraph'

type Props = {
  manifest: HarnessManifest
  onChange: (manifest: HarnessManifest) => void
  selectedId: string
  onSelect: (id: string) => void
  readOnly: boolean
  layoutKey: string
  runStates?: ReadonlyMap<string, string>
}

type Change = { before: CanvasTask[]; after: CanvasTask[]; selected: string }

export default function HarnessCanvas({
  manifest,
  onChange,
  selectedId,
  onSelect,
  readOnly,
  layoutKey,
  runStates
}: Props) {
  const id = useId()
  const [view, setView] = useState(readOnly ? 'run' : 'design')
  const [history, setHistory] = useState<Change[]>([])
  const editing = useRef<string | null>(null)
  const { tasks } = manifest
  const selected = tasks.find((t) => t.id === selectedId) ?? tasks[0]
  const last = history.at(-1)
  const canUndo = last && last.after === tasks
  const locked = readOnly || view === 'run'

  function change(next: HarnessManifest, nextId = selected.id, text = false) {
    if (locked) {
      return
    }
    const group = text && editing.current === selected.id && canUndo
    const before = group ? last.before : tasks
    const previous = canUndo ? history.slice(-29, group ? -1 : undefined) : []
    setHistory([...previous, { before, after: next.tasks, selected: selected.id }])
    editing.current = text ? selected.id : null
    onChange(next)
    if (nextId !== selected.id) {
      onSelect(nextId)
    }
  }
  function edit(patch: Partial<Pick<CanvasTask, 'spec' | 'agent' | 'dependsOn'>>) {
    change(
      { ...manifest, tasks: tasks.map((t) => (t === selected ? { ...t, ...patch } : t)) },
      selected.id,
      patch.spec !== undefined
    )
  }

  const list = (run: boolean) => (
    <ol className="scrollbar-sleek max-h-64 divide-y overflow-y-auto rounded-lg border p-1">
      {tasks.map((t) => (
        <li key={t.id}>
          <Button
            type="button"
            variant={selected === t ? 'secondary' : 'ghost'}
            className="h-auto w-full flex-wrap justify-start py-2 text-start whitespace-normal"
            aria-pressed={selected === t}
            onClick={() => onSelect(t.id)}
          >
            <span className="break-all">{t.id}</span>
            <span className="text-xs font-normal text-muted-foreground">
              {t.agent} · {t.role}
            </span>
            {!!t.dependsOn.length && (
              <span className="text-xs font-normal break-all text-muted-foreground">
                {translate('harness.after', 'After {{steps}}', { steps: t.dependsOn.join(', ') })}
              </span>
            )}
            {run && (
              <span className="ml-auto text-xs">
                {runStates?.get(t.id) ?? translate('harness.taskUnverified', 'Unverified')}
              </span>
            )}
          </Button>
        </li>
      ))}
    </ol>
  )

  return (
    <section className="min-w-0 space-y-3">
      <Tabs value={view} onValueChange={setView}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="design">{translate('harness.canvasDesign', 'Design')}</TabsTrigger>
            <TabsTrigger value="list">{translate('harness.canvasList', 'List')}</TabsTrigger>
            <TabsTrigger value="run">{translate('harness.canvasRun', 'Run')}</TabsTrigger>
          </TabsList>
          {!locked && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canUndo}
              onClick={() => {
                if (!canUndo || locked) {
                  return
                }
                editing.current = null
                setHistory(history.slice(0, -1))
                onChange({ ...manifest, tasks: last.before })
                onSelect(last.selected)
              }}
            >
              <Undo2 />
              {translate('harness.canvasUndo', 'Undo edit')}
            </Button>
          )}
        </div>
        <TabsContent value="design">
          <WorkflowGraph
            key={layoutKey}
            tasks={tasks}
            selectedId={selected.id}
            onSelect={onSelect}
            readOnly={readOnly}
            layoutKey={layoutKey}
          />
        </TabsContent>
        <TabsContent value="list">{list(false)}</TabsContent>
        <TabsContent value="run" className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {runStates?.size
              ? translate(
                  'harness.reportCaution',
                  'Check the files and test results before acceptance. Exports omit instructions and worker messages.'
                )
              : translate('harness.canvasNoRun', 'No verified run data for this workflow.')}
          </p>
          {list(true)}
        </TabsContent>
      </Tabs>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Label className="mr-auto break-all" htmlFor={id}>
            {selected.id} · {selected.role}
          </Label>
          <Select
            value={selected.agent}
            disabled={locked}
            onValueChange={(agent) => {
              if (agent === 'codex' || agent === 'claude') {
                edit({ agent })
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={translate('harness.canvasAgent', 'Agent')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="codex">{translate('harness.codex', 'Codex')}</SelectItem>
              <SelectItem value="claude">{translate('harness.claude', 'Claude')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Textarea
          id={id}
          value={selected.spec}
          maxLength={4000}
          readOnly={locked}
          aria-invalid={!selected.spec.trim()}
          aria-label={translate('harness.canvasInstructions', 'Step instructions')}
          onChange={(event) => edit({ spec: event.target.value })}
          onBlur={() => {
            editing.current = null
          }}
        />
        {!locked && (
          <>
            <fieldset className="flex flex-wrap gap-x-4 gap-y-2" disabled={!!manifest.repair}>
              <legend className="mb-2 text-xs text-muted-foreground">
                {translate('harness.canvasDepends', 'Run after these steps')}
              </legend>
              {[
                ...new Set([
                  ...tasks.map((t) => t.id).filter((key) => key !== selected.id),
                  ...selected.dependsOn
                ])
              ].map((dep) => {
                const connected = selected.dependsOn.includes(dep)
                return (
                  <Label key={dep} className="text-xs font-normal break-all">
                    <Checkbox
                      checked={connected}
                      disabled={!!manifest.repair}
                      onCheckedChange={(checked) =>
                        edit({
                          dependsOn: checked
                            ? [...selected.dependsOn, dep]
                            : selected.dependsOn.filter((item) => item !== dep)
                        })
                      }
                    />
                    {dep}
                  </Label>
                )
              })}
            </fieldset>
            <SplitStep key={selected.id} task={selected} manifest={manifest} apply={change} />
          </>
        )}
      </div>
    </section>
  )
}

function SplitStep({
  task,
  manifest,
  apply
}: {
  task: CanvasTask
  manifest: HarnessManifest
  apply: (next: HarnessManifest, id: string) => void
}) {
  const id = useId()
  const [spec, setSpec] = useState('')
  const [error, setError] = useState('')
  const reason = splitRestriction(manifest, task)
  return (
    <details>
      <summary className="cursor-pointer text-xs font-medium">
        {translate('harness.canvasSplit', 'Split step')}
      </summary>
      {reason ? (
        <p className="pt-2 text-xs text-muted-foreground">{reason}</p>
      ) : (
        <div className="space-y-2 pt-3">
          <Label htmlFor={id}>
            {translate('harness.canvasFollow', 'Instructions for the second step')}
          </Label>
          <Textarea
            id={id}
            maxLength={4000}
            value={spec}
            onChange={(e) => {
              setSpec(e.target.value)
              setError('')
            }}
          />
          <p className="text-xs text-muted-foreground">
            {translate(
              'harness.canvasFollowHint',
              'The original step keeps its instructions. All downstream steps will wait for the new step.'
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!spec.trim()}
            onClick={() => {
              try {
                const { next, nextId } = splitTask(manifest, task.id, spec)
                apply(next, nextId)
              } catch (err) {
                setError(
                  err instanceof Error
                    ? err.message
                    : translate('harness.badPlan', 'Check the workflow and limits.')
                )
              }
            }}
          >
            {translate('harness.canvasInsert', 'Insert step')}
          </Button>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </details>
  )
}
