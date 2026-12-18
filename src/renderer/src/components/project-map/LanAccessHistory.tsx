import {
  MAX_LAN_ACCESS_ENTRIES,
  type LanAccessHistory as History,
  type LanRole
} from '../../../../shared/lan-team'

type Props = {
  history: History
  text: (en: string, zh: string) => string
  roles: Record<LanRole, string>
}

export function AccessTime({
  value,
  fallback,
  authentication = false
}: {
  value?: number | null
  fallback: string
  authentication?: boolean
}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return <>{fallback}</>
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    return <>{fallback}</>
  }
  const iso = date.toISOString()
  return (
    <time dateTime={iso} title={iso} data-last-authenticated={authentication || undefined}>
      {date.toLocaleString()}
    </time>
  )
}

export function LanAccessHistory({ history, text, roles }: Props) {
  const label = text('Access history', '权限变更记录')
  const rows = history.entries.slice(0, MAX_LAN_ACCESS_ENTRIES)
  return (
    <details data-lan-access-history className="min-w-0 space-y-2">
      <summary className="cursor-pointer">{label}</summary>
      <section className="space-y-2 text-xs" aria-label={label}>
        {rows.length === 0 ? (
          <p className="text-muted-foreground">
            {text('No access changes recorded.', '尚无权限变更记录。')}
          </p>
        ) : (
          <>
            {(history.hasMore || history.entries.length > MAX_LAN_ACCESS_ENTRIES) && (
              <p className="text-muted-foreground">
                {text(
                  `Showing the most recent ${MAX_LAN_ACCESS_ENTRIES} changes.`,
                  `仅显示最近 ${MAX_LAN_ACCESS_ENTRIES} 条变更。`
                )}
              </p>
            )}
            <ol className="max-h-64 divide-y divide-border overflow-y-auto scrollbar-sleek">
              {rows.map((row) => (
                <li
                  key={row.sequence}
                  data-access-sequence={row.sequence}
                  data-access-action={row.role === null ? 'revoke' : 'role'}
                  data-access-role={row.role ?? undefined}
                  className="space-y-1 py-2"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                    <span className="font-medium">
                      {row.role === null
                        ? text('Access revoked', '已撤销权限')
                        : text(`Role set to ${roles[row.role]}`, `角色设为${roles[row.role]}`)}
                    </span>
                    <span className="text-muted-foreground">
                      <AccessTime
                        value={row.recordedAt}
                        fallback={text('Time unavailable', '时间暂无记录')}
                      />
                    </span>
                  </div>
                  <p className="break-all">
                    {text('Target device', '目标设备')} ·{' '}
                    <code data-access-device className="select-text">
                      {row.deviceId}
                    </code>
                  </p>
                  <p className="break-all text-muted-foreground">
                    {text('Host device', '主机设备')} ·{' '}
                    <code data-access-operator className="select-text">
                      {row.operatorId}
                    </code>
                  </p>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </details>
  )
}
