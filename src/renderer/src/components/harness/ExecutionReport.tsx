import { hasBoundTest } from './LiveStage'
import { phaseLabels, taskLabels } from './execution-labels'
import { rememberHarnessSnapshot } from './map-snapshots'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Download, FileText, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { HarnessView } from '../../../../shared/harness/control'
import {
  MAX_RECEIPT_BYTES,
  reportFromReceipt,
  reportFromView,
  reportMarkdown,
  type ExecutionReport
} from '../../../../shared/harness/report'
import { ManualTestRecord, type TestRecord } from './ManualTestRecord'
import type { DesktopPlan } from './desktop-plan'

type Props = { plan: DesktopPlan; view?: HarnessView; receipt?: string }

function parse({ plan, view, receipt }: Props) {
  try {
    if (view) {
      return reportFromView(plan, view)
    }
    if (receipt) {
      return reportFromReceipt(plan, receipt)
    }
  } catch {
    return null
  }
  return null
}

function Summary({ report, liveTest }: { report: ExecutionReport; liveTest: boolean }) {
  const phases = phaseLabels()
  const states = taskLabels()
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  async function save(format: 'json' | 'md', record?: TestRecord) {
    if (busy.current) {
      return
    }
    busy.current = true
    setSaving(true)
    try {
      const result = await window.api.fs.saveDownloadedFile({
        suggestedName: record
          ? `harness-${report.run}-${record.id}-manual.json`
          : `harness-${report.run}-${report.executionDigest.slice(0, 10)}.${format}`,
        content:
          format === 'json' ? JSON.stringify(record ?? report, null, 2) : reportMarkdown(report),
        encoding: 'utf8'
      })
      if (!result.canceled) {
        toast.success(
          record
            ? translate('harness.recordSaved', 'Test record saved')
            : translate('harness.reportSaved', 'Execution report saved')
        )
      }
    } catch {
      toast.error(
        translate('harness.reportSaveFailed', 'Could not save the report. Choose another location.')
      )
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return (
    <div className="space-y-3 text-xs [overflow-wrap:anywhere]">
      <p className="text-muted-foreground">
        {report.source === 'imported_receipt'
          ? translate(
              'harness.reportImported',
              'Imported snapshot. The runtime has not been rechecked.'
            )
          : translate('harness.reportLive', 'Local coordinator snapshot.')}
      </p>
      <div className="space-y-1">
        <p className="font-mono select-text">
          {report.run} · {phases[report.phase]}
        </p>
        <p>
          {translate(
            'harness.reportCounts',
            '{{done}} of {{total}} completed · Repair rounds {{rounds}}',
            { done: report.completed, total: report.tasks.length, rounds: report.repairRounds }
          )}
        </p>
        {report.totalEstimatedUsdCents !== undefined && (
          <p>
            {translate('harness.reportTotal', 'Cumulative estimate {{total}} US cents', {
              total: report.totalEstimatedUsdCents
            })}
          </p>
        )}
      </div>
      {!liveTest && (
        <p>{translate('harness.unverifiedChecks', 'Tests unverified · Acceptance pending')}</p>
      )}
      <ol className="divide-y">
        {report.tasks.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-1 py-1.5">
            <span className="font-mono">{t.id}</span>
            <span>
              {t.agent === 'codex'
                ? translate('harness.codex', 'Codex')
                : translate('harness.claude', 'Claude')}{' '}
              · {t.review ? <strong>{states[t.review.verdict]}</strong> : states[t.state]}
            </span>
          </li>
        ))}
      </ol>
      {report.phase !== 'unverifiable' &&
        report.tasks.map((task) =>
          task.role === 'test' && task.state === 'succeeded' && task.dispatchId ? (
            <ManualTestRecord
              key={JSON.stringify([
                report.source,
                report.digest,
                report.run,
                report.worktree,
                report.maxParallel,
                report.executionDigest,
                task.id,
                task.taskId,
                task.dispatchId
              ])}
              report={report}
              task={{ id: task.id, taskId: task.taskId, dispatchId: task.dispatchId }}
              saving={saving}
              save={(record) => void save('json', record)}
            />
          ) : null
        )}
      <p className="text-muted-foreground">
        {translate(
          'harness.reportCaution',
          'Check the files and test results before acceptance. Exports omit instructions and worker messages.'
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => void save('md')}
        >
          <Download />
          {translate('harness.reportMd', 'Save Markdown')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => void save('json')}
        >
          <Download />
          {translate('harness.reportJson', 'Save report JSON')}
        </Button>
      </div>
    </div>
  )
}

export function ExecutionReportPanel({ plan, view, receipt }: Props) {
  const id = useId()
  const [loaded, setLoaded] = useState<ExecutionReport | null>(null)
  const [failed, setFailed] = useState(false)
  const [reading, setReading] = useState(false)
  const importing = !view && receipt === undefined
  const data = useMemo(
    () => (importing ? loaded : parse({ plan, view, receipt })),
    [importing, loaded, plan, view, receipt]
  )
  useEffect(() => {
    if (data?.source === 'desktop_snapshot') {
      rememberHarnessSnapshot(data)
    }
  }, [data])
  async function load(file: File) {
    setLoaded(null)
    setFailed(false)
    setReading(true)
    try {
      if (file.size > MAX_RECEIPT_BYTES) {
        throw new Error('size')
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      setLoaded(reportFromReceipt(plan, text))
    } catch {
      setFailed(true)
    } finally {
      setReading(false)
    }
  }
  if (!importing && !data) {
    return null
  }
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        <FileText className="mr-1 inline size-4" />
        {importing
          ? translate('harness.openReport', 'Review a saved run')
          : translate('harness.exportReport', 'Execution report')}
      </summary>
      <div className="mt-3 space-y-3">
        {importing && (
          <>
            <p className="text-xs text-muted-foreground">
              {translate(
                'harness.openHint',
                'Choose a report or the original result JSON for this workflow. No coordinator connection is needed.'
              )}
            </p>
            <input
              hidden
              id={id}
              type="file"
              accept=".json"
              disabled={reading}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) {
                  void load(file)
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reading}
              onClick={() => document.getElementById(id)?.click()}
            >
              <Upload />
              {translate('harness.chooseResult', 'Choose result JSON')}
            </Button>
          </>
        )}
        {failed && (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'harness.badResult',
              'Check that the result belongs to this workflow, is complete and fits within 256 KiB.'
            )}
          </p>
        )}
        {data && (
          <Summary
            key={view?.sessionId}
            report={data}
            liveTest={!!view && hasBoundTest(view, plan)}
          />
        )}
      </div>
    </details>
  )
}
