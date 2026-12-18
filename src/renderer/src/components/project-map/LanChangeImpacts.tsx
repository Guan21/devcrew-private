import type { ReactNode } from 'react'
import { lanChangeImpacts, type LanChangeImpact } from '../../../../shared/lan-change-impact'
import type { LanImpactWarning } from '../../../../shared/lan-collaboration'
import type { LanState } from '../../../../shared/lan-team'
import { useLanText } from './LanTeamControls'

export function ImpactExplanation({ row }: { row: LanImpactWarning }) {
  const text = useLanText()
  const labels = {
    module: text('Module', '模块'),
    api: text('API', '接口'),
    type: text('Shared type', '共享类型'),
    schema: text('Database schema', '数据库结构'),
    package: text('Package dependencies', '软件包依赖'),
    dependency: text('Task dependency', '任务依赖')
  }
  return (
    <>
      <p className="break-all">
        <bdi className="font-medium">{row.taskId}</bdi>{' '}
        {row.basis === 'dependency'
          ? text('depends on', '依赖')
          : text('shares a directory with', '与')}{' '}
        <bdi className="font-medium">{row.sourceTaskId}</bdi>
        {row.basis === 'directory' && text('', ' 的共享文件位于同一目录')}
      </p>
      <p className="break-all text-muted-foreground">
        {labels[row.kind]} · {text('Task owner', '任务负责人')} <code>{row.ownerId}</code>
      </p>
    </>
  )
}

function evidenceKey(row: LanChangeImpact) {
  return JSON.stringify([row.sourceTaskId, row.taskId, row.ownerId, row.path, row.kind, row.basis])
}

type Props = {
  state: LanState
  scopedTasks: ReadonlySet<string>
  renderWarning: (row: LanImpactWarning) => ReactNode
}

export function LanChangeImpacts({ state, scopedTasks, renderWarning }: Props) {
  const text = useLanText()
  const live = state.collaboration
  const host = state.mode === 'hosting' && state.role === 'host'
  const member =
    state.mode === 'connected' && (state.role === 'member' || state.role === 'tech-lead')
  if (!live?.impacts?.length || (!host && !member)) {
    return null
  }
  const evidence = new Set(lanChangeImpacts(live).map(evidenceKey))
  const current = live.impacts.filter(
    (row) =>
      (host || row.ownerId === state.deviceId) &&
      scopedTasks.has(row.sourceTaskId) &&
      scopedTasks.has(row.taskId) &&
      evidence.has(evidenceKey(row))
  )
  if (!current.length) {
    return null
  }
  const open = current.filter((row) => row.status === 'open')
  const reviewed = current.filter((row) => row.status !== 'open')
  return (
    <>
      {open.length > 0 && (
        <section aria-live="polite" className="space-y-1 rounded-md border p-3 text-xs">
          <h4 className="font-medium">{text('Potential impact on tasks', '任务可能受影响')}</h4>
          <p className="text-muted-foreground">
            {text(
              'These warnings use shared paths and task relationships. Check the changes before merging.',
              '以下提示依据共享路径和任务关系推断，请在合并前核对改动。'
            )}
          </p>
          <div className="max-h-80 divide-y divide-border overflow-auto scrollbar-sleek">
            {open.map(renderWarning)}
          </div>
        </section>
      )}
      {reviewed.length > 0 && (
        <details className="text-xs" data-reviewed-impacts>
          <summary className="cursor-pointer">
            {text('Reviewed impacts', '已处理的影响提示')} ({reviewed.length})
          </summary>
          <div className="max-h-80 divide-y divide-border overflow-auto scrollbar-sleek">
            {reviewed.map(renderWarning)}
          </div>
        </details>
      )}
    </>
  )
}
