import { translate } from '@/i18n/i18n'
import {
  lanOverlaps,
  MAX_LAN_OVERLAP_DECISIONS,
  type LanImpactWarning,
  type LanOverlap,
  type LanOverlapCommand,
  type LanOverlapHistory
} from '../../../../shared/lan-collaboration'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { AccessTime } from './LanAccessHistory'
import { ImpactExplanation, LanChangeImpacts } from './LanChangeImpacts'
import { useLanText } from './LanTeamControls'

type Props = {
  state: LanState
  busy: boolean
  send: (command: LanCommand) => Promise<void>
}

export function hostOverlapHistory(state: LanState) {
  const history = state.overlapHistory
  if (
    state.mode === 'hosting' &&
    state.role === 'host' &&
    !state.error &&
    state.collaboration?.overlaps &&
    history?.entries.length &&
    history.projectId === state.snapshot?.projectId
  ) {
    return history
  }
  return undefined
}

function warningVersion(revision: number) {
  return translate('auto.components.projectMap.lanWarningVersion', 'v{{revision}}', { revision })
}

function History({ history }: { history: LanOverlapHistory }) {
  const text = useLanText()
  const labels = {
    acknowledged: text('Acknowledged', '已知悉'),
    dismissed: text('Dismissed as false positive', '已标为误报'),
    reopened: text('Reopened', '已重新打开')
  }
  return (
    <details data-overlap-history className="min-w-0 space-y-1 text-xs">
      <summary className="cursor-pointer">
        {text('Overlap and impact history', '重叠与影响处理记录')}
      </summary>
      <p className="text-muted-foreground">
        {text(
          'The host records decisions without file paths.',
          '主机保存处理记录，不保存文件路径。'
        )}
      </p>
      {(history.hasMore || history.entries.length > MAX_LAN_OVERLAP_DECISIONS) && (
        <p className="text-muted-foreground">
          {text(
            `Showing the latest ${MAX_LAN_OVERLAP_DECISIONS} decisions.`,
            `仅显示最近 ${MAX_LAN_OVERLAP_DECISIONS} 条处理记录。`
          )}
        </p>
      )}
      <ol className="max-h-64 divide-y divide-border overflow-y-auto scrollbar-sleek">
        {history.entries.slice(0, MAX_LAN_OVERLAP_DECISIONS).map((row) => (
          <li key={row.sequence} data-overlap-sequence={row.sequence} className="space-y-1 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <span className="font-medium">{labels[row.decision]}</span>
              <AccessTime
                value={row.recordedAt}
                fallback={text('Time unavailable', '时间暂无记录')}
              />
            </div>
            <p className="break-all">
              {text('Tasks', '任务')} ·{' '}
              {row.taskIds.map((task) => (
                <bdi key={task} className="mr-2">
                  {task}
                </bdi>
              ))}
            </p>
            <p className="break-all text-muted-foreground">
              {text('Warning', '提示')} · <code className="select-text">{row.warningId}</code> ·{' '}
              {warningVersion(row.revision)}
            </p>
            <p className="break-all text-muted-foreground">
              {text('Host device', '主机设备')} ·{' '}
              <code className="select-text">{row.operatorId}</code>
            </p>
          </li>
        ))}
      </ol>
    </details>
  )
}

type Decision = LanOverlapCommand['decision']
type WarningRow = LanOverlap | LanImpactWarning

function Warning({
  row,
  decide,
  busy
}: {
  row: WarningRow
  decide?: (row: WarningRow, action: Decision) => void
  busy: boolean
}) {
  const text = useLanText()
  const open = row.status === 'open'
  return (
    <div
      role="group"
      aria-label={row.path}
      data-overlap-id={'participants' in row ? row.id : undefined}
      data-overlap-status={'participants' in row ? row.status : undefined}
      data-impact-id={'sourceTaskId' in row ? row.id : undefined}
      data-impact-status={'sourceTaskId' in row ? row.status : undefined}
      className="space-y-1 py-2"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <code className="select-text break-all font-medium">{row.path}</code>
        {!open && (
          <span>
            {row.status === 'dismissed'
              ? text('Dismissed as false positive', '已标为误报')
              : text('Acknowledged', '已知悉')}
          </span>
        )}
      </div>
      {'participants' in row ? (
        row.participants.map((p) => (
          <p key={p.deviceId} className="break-all">
            <bdi className="font-medium">{p.taskId}</bdi> ·{' '}
            <span className="text-muted-foreground">
              {text('Device', '设备')} <code>{p.deviceId}</code>
            </span>
          </p>
        ))
      ) : (
        <ImpactExplanation row={row} />
      )}
      <p className="break-all text-muted-foreground">
        {text('Warning', '提示')} · <code className="select-text">{row.id}</code> ·{' '}
        {warningVersion(row.revision)}
      </p>
      {row.operatorId && (
        <p className="break-all text-muted-foreground">
          {text('Host device', '主机设备')} · <code>{row.operatorId}</code> ·{' '}
          <AccessTime value={row.recordedAt} fallback={text('Time unavailable', '时间暂无记录')} />
        </p>
      )}
      {decide && (
        <div className="flex flex-wrap gap-2 pt-1">
          {open ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => decide(row, 'acknowledged')}
              >
                {text('Acknowledge', '已知悉')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => decide(row, 'dismissed')}
              >
                {text('Dismiss as false positive', '标为误报')}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => decide(row, 'reopened')}
            >
              {text('Reopen', '重新打开')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function LanOverlapReview({ state, busy, send }: Props) {
  const text = useLanText()
  const { collaboration, teamId, snapshot } = state
  if (
    !teamId ||
    !snapshot ||
    !collaboration ||
    state.error ||
    (state.mode !== 'hosting' && state.mode !== 'connected')
  ) {
    return null
  }
  const { activity, overlaps, sessionId } = collaboration
  const local = lanOverlaps(activity)
  const title = text('Potential file overlap', '文件可能重叠')
  const explanation = text(
    'Multiple devices reported the same path. Compare the changes before merging. A shared path alone does not establish a conflict.',
    '多台设备上报了相同路径。请在合并前核对改动，仅凭路径相同不能确定存在冲突。'
  )
  if (!overlaps) {
    return local.length ? (
      <div role="alert" className="space-y-1 rounded-md border p-3 text-xs">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{explanation}</p>
        {local.map(({ path, participants }) => (
          <p key={path} className="break-all">
            <code>{path}</code> · {participants.length} {text('devices', '台设备')}
          </p>
        ))}
      </div>
    ) : null
  }
  const scopedTasks = new Set(
    snapshot.tasks.filter((t) => t.projectId === snapshot.projectId).map((t) => t.taskId)
  )
  const current = overlaps.filter((row) => {
    const match = local.find((item) => item.path === row.path)
    return (
      match &&
      match.participants.length === row.participants.length &&
      match.participants.every(
        (p) =>
          scopedTasks.has(p.taskId) &&
          row.participants.some(
            (other) => other.deviceId === p.deviceId && other.taskId === p.taskId
          )
      )
    )
  })
  const open = current.filter((row) => row.status === 'open')
  const reviewed = current.filter((row) => row.status !== 'open')
  const history = hostOverlapHistory(state)
  const decide =
    state.mode === 'hosting' && state.role === 'host'
      ? (row: WarningRow, decision: Decision) =>
          void send({
            type: 'decideOverlap',
            teamId,
            sessionId,
            warningId: row.id,
            revision: row.revision,
            decision,
            path: row.path
          })
      : undefined
  const item = (row: WarningRow) => <Warning key={row.id} row={row} busy={busy} decide={decide} />
  return (
    <>
      {open.length > 0 && (
        <section role="alert" className="space-y-1 rounded-md border p-3 text-xs">
          <h4 className="font-medium">{title}</h4>
          <p className="text-muted-foreground">{explanation}</p>
          <div className="max-h-80 divide-y divide-border overflow-auto scrollbar-sleek">
            {open.map(item)}
          </div>
        </section>
      )}
      {reviewed.length > 0 && (
        <details className="text-xs" data-reviewed-overlaps>
          <summary className="cursor-pointer">
            {text('Reviewed overlaps', '已处理的重叠提示')} ({reviewed.length})
          </summary>
          <div className="max-h-80 divide-y divide-border overflow-auto scrollbar-sleek">
            {reviewed.map(item)}
          </div>
        </details>
      )}
      <LanChangeImpacts state={state} scopedTasks={scopedTasks} renderWarning={item} />
      {history && <History key={history.projectId} history={history} />}
    </>
  )
}
