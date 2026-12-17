import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { Button } from '../ui/button'
import { useLanText } from './LanTeamControls'
import { readVitestReport } from './vitest-report-event'

type Report = Awaited<ReturnType<typeof readVitestReport>>
export function LocalTestReport() {
  const text = useLanText()
  const input = useRef<HTMLInputElement>(null)
  const [state, show] = useState<Report | 'loading' | 'error'>()
  const loading = state === 'loading'
  const event = typeof state === 'object' ? state : undefined
  const choose = text('Choose Vitest JSON', '选择 Vitest JSON')
  async function load(file: File) {
    show('loading')
    try {
      show(await readVitestReport(file))
    } catch {
      show('error')
    }
  }
  const labels = {
    passed: text('Passed', '通过'),
    failed: text('Failed', '失败'),
    skipped: text('Skipped', '跳过')
  }
  return (
    <section className="mx-5 my-3 space-y-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{text('Local test report', '本地测试报告')}</h3>
        <div className="flex flex-wrap gap-2">
          <input
            ref={input}
            hidden
            type="file"
            aria-label={choose}
            accept=".json"
            disabled={loading}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) {
                void load(file)
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => input.current?.click()}
          >
            <FileUp />
            {loading ? text('Reading…', '读取中…') : choose}
          </Button>
          {event && (
            <Button type="button" size="sm" variant="ghost" onClick={() => show(undefined)}>
              {text('Clear report', '清除报告')}
            </Button>
          )}
        </div>
      </div>
      {event && (
        <div role="status" className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <strong className={event.payload.status === 'failed' ? 'text-destructive' : undefined}>
              {event.payload.status === 'failed'
                ? text('Run failed', '运行失败')
                : event.payload.status === 'skipped'
                  ? text('No tests ran', '没有执行测试')
                  : text('Run passed', '运行通过')}
            </strong>
            <time dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString()}</time>
          </div>
          <div className="flex flex-wrap gap-3 tabular-nums">
            <span>
              {labels.passed} · {event.payload.passed}
            </span>
            <span>
              {labels.failed} · {event.payload.failed}
            </span>
            <span>
              {labels.skipped} ·{' '}
              {(event.payload.skipped ?? 0) - Number(event.payload.metadata?.todo)}
            </span>
            <span>
              {text('Todo', '待办')} · {Number(event.payload.metadata?.todo)}
            </span>
            <span>
              {text('Failed suites', '失败套件')} · {Number(event.payload.metadata?.failedSuites)}
            </span>
          </div>
        </div>
      )}
      {state === 'error' && (
        <p role="alert" className="text-destructive">
          {text(
            'Choose a complete, consistent Vitest JSON report up to 4 MiB.',
            '请选择完整、统计一致且不超过 4 MiB 的 Vitest JSON 报告。'
          )}
        </p>
      )}
      <p className="text-muted-foreground">
        {text(
          'Local preview only. The report is unverified and clears when you leave Progress.',
          '仅在本机预览。报告来源未经核实，离开进度视图后自动清除。'
        )}
      </p>
    </section>
  )
}
