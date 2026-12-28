import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { HarnessView } from '../../../../shared/harness/control'
import type { DesktopPlan } from './desktop-plan'

export function waitLabel(view: HarnessView) {
  if (view.attention === 'approval') {
    return translate('harness.commandApproval', 'Waiting for command approval')
  }
  if (view.attention === 'input' || view.attention === 'guidance') {
    return translate('harness.awaitInput', 'Waiting for your input')
  }
  return translate('harness.workerAttention', 'Worker needs attention · Scheduling paused')
}

function pendingWorker(view: HarnessView) {
  if (view.phase !== 'blocked' || !view.attention || !view.attentionTaskId) {
    return
  }
  const matches = view.tasks.filter((t) => t.taskId === view.attentionTaskId)
  const task = matches[0]
  return matches.length === 1 &&
    task.state === 'running' &&
    task.dispatchId &&
    view.tasks.filter((t) => t.dispatchId === task.dispatchId).length === 1
    ? task
    : undefined
}

function WorkerLink({
  view,
  plan,
  connect
}: {
  view: HarnessView
  plan: DesktopPlan
  connect?: string
}) {
  const [failed, setFailed] = useState(false)
  const [opening, setOpening] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const task = pendingWorker(view)
  const { attentionSessionId, runtimeId, target, executionDigest } = view
  if (
    !task ||
    !attentionSessionId ||
    !runtimeId ||
    plan.digest !== target.digest ||
    !plan.manifest.tasks.some((t) => t.id === task.id)
  ) {
    return null
  }
  async function open() {
    if (!task || !attentionSessionId || !runtimeId || opening) {
      return
    }
    setOpening(true)
    try {
      const { openHarnessWorker } = await import('./open-harness-worker')
      const fresh = await window.api.harnessControl?.request({ type: 'status', target })
      if (!mounted.current) {
        return
      }
      const pending = fresh && pendingWorker(fresh)
      const ok =
        fresh &&
        pending &&
        fresh.runtimeId === runtimeId &&
        fresh.target.run === target.run &&
        fresh.target.worktree === target.worktree &&
        fresh.executionDigest === executionDigest &&
        fresh.sessionId === view.sessionId &&
        fresh.attentionSessionId === attentionSessionId &&
        pending.taskId === task.taskId &&
        pending.dispatchId === task.dispatchId &&
        pending.id === task.id &&
        (!fresh.waitUntil || Date.now() < fresh.waitUntil) &&
        openHarnessWorker({ target, plan, connect, runtimeId, executionDigest }, attentionSessionId)
      setFailed(!ok)
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }
  return (
    <div className="space-y-1">
      <Button
        variant="outline"
        type="button"
        size="sm"
        data-harness-worker=""
        disabled={opening}
        onClick={() => void open()}
      >
        {translate('harness.openWorker', 'Open worker')}
      </Button>
      <p className="text-muted-foreground">
        {translate(
          'harness.workerReturn',
          'Check the request in the worker tab, then return to Harness Studio to follow this Run.'
        )}
      </p>
      {failed && (
        <p role="alert">
          {translate(
            'harness.inspectWorker',
            'Inspect the Run and worker before reconnecting. Work may still be running.'
          )}
        </p>
      )}
    </div>
  )
}

export function hasBoundTest(view: HarnessView, plan: DesktopPlan) {
  const { testResult } = view
  if (!testResult || view.target.digest !== plan.digest) {
    return false
  }
  const matches = view.tasks.filter((row) => row.dispatchId === testResult.dispatchId)
  return (
    matches.length === 1 &&
    plan.manifest.tasks.some((t) => t.id === matches[0].id && t.role === 'test')
  )
}

export function LiveStage({
  view,
  plan,
  connect,
  seconds
}: {
  view: HarnessView
  plan?: DesktopPlan
  connect?: string
  seconds?: number
}) {
  const { appVersion, runtimeId, modifiedFiles, testResult } = view
  const active = pendingWorker(view)
  const next = view.studioNext ?? view.next
  const manifest = plan?.digest === view.target.digest ? plan.manifest : undefined
  const task = manifest?.tasks.find(
    (t) => t.id === (active?.id ?? next ?? view.tasks.find((row) => row.state === 'running')?.id)
  )
  const verified = plan && hasBoundTest(view, plan)
  return (
    <div className="space-y-1 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
        <span>
          DevCrew {appVersion} · {view.target.run}
        </span>
        {seconds !== undefined && (
          <span role="timer" className="tabular-nums">
            {translate('harness.waitRemaining', 'Time left {{time}}', {
              time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
            })}
          </span>
        )}
      </div>
      {manifest && (
        <div className="line-clamp-2 select-text">
          {manifest.name} · {manifest.goal}
        </div>
      )}
      {view.phase === 'resumable' && (
        <p>
          {translate(
            'harness.nextApproval',
            'Next approval · Check the next stage before resuming.'
          )}
        </p>
      )}
      {task && (
        <>
          <strong>
            {task.id} ·{' '}
            {task.agent === 'codex'
              ? translate('harness.codex', 'Codex')
              : translate('harness.claude', 'Claude')}{' '}
            {view.target.studioModel}
          </strong>
          <p className="scrollbar-sleek max-h-24 overflow-y-auto select-text whitespace-pre-wrap">
            {task.spec}
          </p>
        </>
      )}
      {active && (
        <code className="block select-text">
          {active.taskId} · {active.dispatchId}
        </code>
      )}
      {active && plan && (
        <WorkerLink
          key={JSON.stringify([view.sessionId, active.dispatchId, view.attentionSessionId])}
          view={view}
          plan={plan}
          connect={connect}
        />
      )}
      {view.attention && !view.attentionSessionId && (
        <p>
          {translate(
            'harness.workerAttentionHint',
            'Check the worker tab for a pending approval or input request. Verify the Run and dispatch before reconnecting.'
          )}
        </p>
      )}
      {!!modifiedFiles?.length && (
        <p className="select-text">
          {translate('harness.modifiedFiles', 'Changed files')} · {modifiedFiles.join(', ')}
        </p>
      )}
      {verified && testResult ? (
        <p
          className={
            testResult.exitCode !== 0 || testResult.failed > 0 ? 'text-destructive' : undefined
          }
        >
          {translate(
            'harness.workerTests',
            'Independent test · {{passed}} passed · {{failed}} failed · Exit code {{code}} · Acceptance pending',
            { passed: testResult.passed, failed: testResult.failed, code: testResult.exitCode }
          )}{' '}
          · {testResult.dispatchId}
        </p>
      ) : (
        view.tasks.length > 0 && (
          <p className="text-muted-foreground">
            {translate('harness.unverifiedChecks', 'Tests unverified · Acceptance pending')}
          </p>
        )
      )}
      {runtimeId && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">Runtime</summary>
          <code className="select-text">
            {runtimeId} · {view.target.worktree}
          </code>
        </details>
      )}
    </div>
  )
}
