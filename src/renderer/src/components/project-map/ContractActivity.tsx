import type { ContractEvent } from './contract-snapshot'
import { useLanText } from './LanTeamControls'
import { Button } from '../ui/button'

export function ContractActivity({
  events,
  filter,
  open
}: {
  events: ContractEvent[]
  filter?: string
  open: (path: string) => void
}) {
  const text = useLanText()
  const rows = filter ? events.filter((e) => e.payload.path === filter) : events
  if (!rows.length) {
    return null
  }
  const label = text('Latest local comparison', '最近一次本地对比')
  return (
    <section aria-label={label} className="space-y-2 border-b px-5 py-3 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">
          {label} · {rows.length}
        </h3>
        <time dateTime={rows[0].occurredAt} className="text-muted-foreground">
          {new Date(rows[0].occurredAt).toLocaleString()}
        </time>
      </div>
      <p className="text-muted-foreground">
        {text(
          'Files with declaration changes since the baseline. The time is when you compared them.',
          '以下文件的声明与基线不同。时间为本地对比时间。'
        )}
      </p>
      <ol className="max-h-44 divide-y overflow-auto scrollbar-sleek">
        {rows.map(({ eventId, payload }) => (
          <li key={eventId} className="flex flex-wrap items-center gap-2 break-all py-1">
            {/\.sql$/i.test(payload.path) ? (
              <bdi className="select-text font-mono">{payload.path}</bdi>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="min-w-0 font-mono"
                onClick={() => open(payload.path)}
              >
                <bdi className="truncate">{payload.path}</bdi>
              </Button>
            )}
            <span className="ml-auto">
              {text('Declarations', '声明')} · {Number(payload.metadata?.changedDeclarations)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
