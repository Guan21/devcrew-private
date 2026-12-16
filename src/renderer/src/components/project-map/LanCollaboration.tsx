import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  ACTIVITY_TTL_MS,
  isShareablePath,
  MAX_SHARED_PATHS,
  SHARE_DURATION_MS,
  type LanActivity,
  type LanCollaborationCommand
} from '../../../../shared/lan-collaboration'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { useAppStore } from '../../store'
import { useHarnessSnapshots } from '../harness/map-snapshots'
import { taskLabels } from '../harness/execution-labels'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Choice, useLanText } from './LanTeamControls'
import type { MapWorkspace } from './map-workspace'
import { stepKey, useLanHarnessStep } from './use-lan-harness-step'

type Props = {
  state: LanState
  workspace?: MapWorkspace
  busy: boolean
  send: (command: LanCommand) => Promise<void>
}

type Share = Extract<LanCollaborationCommand, { type: 'share' | 'sync' }>
type Grant = { command: Share; expires: number; session?: string }

function overlaps(activity: LanActivity[]) {
  const files = new Map<string, Set<string>>()
  for (const row of activity) {
    for (const path of row.paths) {
      const devices = files.get(path) ?? new Set<string>()
      devices.add(row.deviceId)
      files.set(path, devices)
    }
  }
  return [...files].filter(([, devices]) => devices.size > 1)
}

function Activity({ rows }: { rows: LanActivity[] }) {
  const text = useLanText()
  const warnings = overlaps(rows)
  const phases = { ...taskLabels(), working: text('Working', '处理中') }
  return (
    <>
      {warnings.length > 0 && (
        <div role="alert" className="space-y-1 rounded-md border p-3 text-xs">
          <p className="font-medium">{text('Potential file overlap', '文件可能重叠')}</p>
          <p className="text-muted-foreground">
            {text(
              'Multiple devices reported the same path. Check the changes together before merging.',
              '多台设备上报相同路径，请在合并前一起核对改动。'
            )}
          </p>
          {warnings.map(([path, devices]) => (
            <p key={path} className="break-all">
              <code>{path}</code> · {devices.size} {text('devices', '台设备')}
            </p>
          ))}
        </div>
      )}
      <ul className="divide-y divide-border text-xs">
        {rows.map((row) => (
          <li className="space-y-1 break-all py-2" key={row.deviceId}>
            <p>
              <strong>{row.taskId}</strong> ·{' '}
              {row.agent === 'manual'
                ? text('Manual', '手动')
                : row.agent === 'codex'
                  ? 'Codex'
                  : 'Claude'}{' '}
              · {phases[row.phase]}
            </p>
            <p className="text-muted-foreground">
              {text('Device', '设备')} <code>{row.deviceId}</code>
            </p>
            {row.paths.map((path) => (
              <p key={path}>
                <code>{path}</code>
              </p>
            ))}
          </li>
        ))}
      </ul>
    </>
  )
}

export function LanCollaboration({ state, send, busy, workspace }: Props) {
  const text = useLanText()
  const remote = useAppStore((s) => Boolean(s.settings?.activeRuntimeEnvironmentId))
  const { collaboration, teamId, snapshot, role } = state
  if (
    !collaboration ||
    !teamId ||
    !snapshot ||
    state.error ||
    remote ||
    (state.mode !== 'hosting' && state.mode !== 'connected')
  ) {
    return null
  }
  const writable = role === 'member' || role === 'host' || role === 'tech-lead'
  const tasks = snapshot.tasks
    .filter((t) => t.projectId === snapshot.projectId)
    .map((t) => t.taskId)
  const available =
    writable &&
    workspace &&
    tasks.length > 0 &&
    parseWorkspaceKey(workspace.workspaceId)?.type !== 'folder'
  if (!available && !collaboration.activity.length) {
    return null
  }
  return (
    <section className="min-w-0 space-y-2 border-b px-5 py-3 text-sm">
      <h3 className="font-medium">{text('Shared activity', '共享动态')}</h3>
      <Activity rows={collaboration.activity} />
      {available && (
        <ShareControls
          key={JSON.stringify([
            teamId,
            collaboration.sessionId,
            snapshot.projectId,
            workspace.workspaceId,
            workspace.instanceId,
            workspace.root,
            workspace.harnessTarget
          ])}
          workspace={workspace}
          tasks={tasks}
          send={send}
          busy={busy}
          sessionId={collaboration.sessionId}
          teamId={teamId}
        />
      )}
    </section>
  )
}

type ControlProps = Pick<Props, 'busy' | 'send'> & {
  teamId: string
  sessionId: string
  workspace: MapWorkspace
  tasks: string[]
}
function ShareControls({ workspace, tasks, sessionId, teamId, send, busy }: ControlProps) {
  const [open, setOpen] = useState(false)
  const [taskId, setTask] = useState('')
  const [source, setSource] = useState('manual')
  const [paths, setPaths] = useState<string[]>([])
  const [grant, setGrant] = useState<Grant>()
  const [ended, setEnded] = useState(false)
  const text = useLanText()
  const last = useRef<{ phase: Share['phase']; at: number } | undefined>(undefined)
  const entries = useAppStore((s) => s.gitStatusByWorktree?.[workspace.workspaceId])
  const capped = useAppStore((s) => s.gitStatusHugeByWorktree?.[workspace.workspaceId])
  const listing = [...new Set(entries?.map((e) => e.path).filter(isShareablePath))]
  const visiblePaths = listing.slice(0, 100)
  if (!grant && paths.some((path) => !visiblePaths.includes(path))) {
    setPaths(paths.filter((path) => visiblePaths.includes(path)))
  }
  const report = useHarnessSnapshots((rows) =>
    workspace.harnessTarget?.startsWith('identity:wt2:local:')
      ? rows.find((r) => r.source === 'desktop_snapshot' && r.worktree === workspace.harnessTarget)
      : undefined
  )
  const steps = report?.tasks.filter((t) => !!t.dispatchId) ?? []
  const options = report ? steps.map((step) => ({ key: stepKey(report, step), step })) : []
  const selected = options.find((option) => option.key === source)?.step
  const live = useLanHarnessStep(report, selected)
  const manual = source === 'manual'
  const phase = manual ? 'working' : live?.phase
  const valid =
    tasks.includes(taskId) &&
    paths.every((path) => visiblePaths.includes(path)) &&
    (manual
      ? paths.length > 0
      : !!selected && !!live && (!grant || grant.session === live.sessionId))
  const stop = (unexpected = false) => {
    if (grant) {
      void send({ type: 'unshare', teamId, sessionId, shareId: grant.command.shareId })
    }
    last.current = undefined
    setGrant(undefined)
    setPaths([])
    setSource('manual')
    setTask('')
    setEnded(unexpected)
    setOpen(false)
  }
  function start() {
    if (!valid || busy || !phase || grant) {
      return
    }
    const command: Share = {
      type: 'share',
      teamId,
      sessionId,
      shareId: crypto.randomUUID(),
      agent: selected?.agent ?? 'manual',
      phase,
      taskId,
      paths
    }
    const now = Date.now()
    last.current = { phase, at: now }
    setGrant({ command, expires: now + SHARE_DURATION_MS, session: live?.sessionId })
    void send(command)
  }
  const renew = useEffectEvent((heartbeat = false) => {
    if (!grant || !last.current) {
      return
    }
    const now = Date.now()
    if (!valid || !phase || now >= grant.expires || now - last.current.at >= ACTIVITY_TTL_MS) {
      stop(true)
      return
    }
    if (!busy && (heartbeat || last.current.phase !== phase || now - last.current.at >= 15000)) {
      last.current = { phase, at: now }
      void send({ ...grant.command, type: 'sync', phase })
    }
  })
  useEffect(() => {
    if (!grant) {
      return
    }
    const interval = setInterval(() => renew(true), 15000)
    return () => clearInterval(interval)
  }, [grant])
  useEffect(() => {
    if (grant) {
      renew()
    }
  }, [grant, phase, busy, valid])

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setOpen(true)
            setEnded(false)
          }}
        >
          {text('Share activity', '共享动态')}
        </Button>
        {ended && (
          <p role="status" className="text-xs text-muted-foreground">
            {text(
              'Sharing ended. Select the task and files again to restart.',
              '共享已结束。如需重新开始，请重新选择任务和文件。'
            )}
          </p>
        )}
      </div>
    )
  }
  if (grant) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 break-all text-xs" role="status">
          {text('Sharing', '正在共享')} · {grant.command.taskId} · {text('Files', '文件')}{' '}
          {grant.command.paths.length}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => stop()}>
          {text('Stop sharing', '停止共享')}
        </Button>
      </div>
    )
  }
  return (
    <fieldset className="min-w-0 space-y-3" disabled={busy}>
      <p className="text-xs text-muted-foreground">
        {text(
          'Share the task, device ID, agent status and selected relative paths while Team is open, for up to 30 minutes. File contents and prompts stay local.',
          '在团队页面打开期间，最多共享 30 分钟。共享任务、设备 ID、Agent 状态及勾选的相对路径。文件内容和提示词保留在本机。'
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Choice
          title={text('Team task', '团队任务')}
          value={tasks.includes(taskId) ? taskId : ''}
          change={setTask}
          options={Object.fromEntries(tasks.map((id) => [id, id]))}
        />
        {(options.length > 0 || !manual) && (
          <Choice
            title={text('Progress source', '进度来源')}
            value={manual || selected ? source : ''}
            change={setSource}
            options={Object.fromEntries([
              ['manual', text('Manual · changed files', '手动 · 已变更文件')],
              ...options.map(({ key, step }) => [
                key,
                `${step.agent === 'codex' ? 'Codex' : 'Claude'} · ${step.id}`
              ])
            ])}
          />
        )}
      </div>
      {!manual && (
        <p className="text-xs text-muted-foreground">
          {selected && live
            ? taskLabels()[live.phase]
            : !selected || live === null
              ? text(
                  'Live task unavailable. Select a current source.',
                  '实时任务不可用。请选择当前可用的进度来源。'
                )
              : text('Checking the live agent task…', '正在确认实时 Agent 任务…')}
        </p>
      )}
      <div className="space-y-1 text-xs">
        <p>
          {text('Changed files', '已变更文件')} · {paths.length}/{MAX_SHARED_PATHS}
          {(capped || listing.length > 100) && text(' · Partial listing', ' · 仅部分记录')}
        </p>
        {!listing.length && (
          <p className="text-muted-foreground">
            {text(
              'No eligible changes in the local Git cache.',
              '本地 Git 缓存中没有可共享的变更。'
            )}
          </p>
        )}
        <div className="max-h-40 space-y-1 overflow-auto scrollbar-sleek">
          {visiblePaths.map((path) => {
            const checked = paths.includes(path)
            return (
              <label key={path} className="flex items-center gap-2 py-1">
                <Checkbox
                  checked={checked}
                  disabled={!checked && paths.length >= MAX_SHARED_PATHS}
                  onCheckedChange={(value) =>
                    setPaths((current) =>
                      value === true ? [...current, path] : current.filter((p) => p !== path)
                    )
                  }
                />
                <code className="break-all">{path}</code>
              </label>
            )
          })}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={start} disabled={!valid || busy}>
          {text('Start sharing', '开始共享')}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => stop()}>
          {text('Cancel', '取消')}
        </Button>
      </div>
    </fieldset>
  )
}
