import { withTimeout } from '../../../../shared/promise-timeout-fallback'
import { phaseLabels, taskLabels } from './execution-labels'
import { useEffect, useRef, useState } from 'react'
import { Activity, Pause, Play } from 'lucide-react'
import type { HarnessAction, HarnessTarget, HarnessView } from '../../../../shared/harness/control'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { LiveRunCanvas } from './canvas/LiveRunCanvas'
import { ExecutionReportPanel } from './ExecutionReport'
import type { DesktopPlan } from './desktop-plan'

function matches(view: HarnessView | null, target: HarnessTarget) {
  const other = view?.target
  return (
    !!other &&
    other.digest === target.digest &&
    other.run === target.run &&
    other.worktree === target.worktree &&
    other.maxParallel === target.maxParallel &&
    other.studioDigest === target.studioDigest &&
    other.studioReviewDigest === target.studioReviewDigest &&
    other.studioPbiDigest === target.studioPbiDigest &&
    other.studioModel === target.studioModel
  )
}
export function LiveHarness({
  target,
  plan,
  onLock
}: {
  target: HarnessTarget
  plan?: DesktopPlan
  onLock?: (locked: boolean) => void
}) {
  const [view, setView] = useState<HarnessView | null>(null)
  const [busy, setBusy] = useState(false)
  const [declined, setDeclined] = useState(false)
  const requesting = useRef(false)
  const version = useRef(0)
  const {
    digest,
    run,
    worktree,
    maxParallel,
    studioDigest,
    studioReviewDigest,
    studioPbiDigest,
    studioModel
  } = target
  useEffect(() => {
    const api = window.api.harnessControl
    if (!api) {
      return
    }
    const selected = {
      digest,
      run,
      worktree,
      maxParallel,
      ...(studioDigest && { studioDigest, studioReviewDigest, studioPbiDigest, studioModel })
    }
    let closed = false
    let reading = false
    async function poll() {
      if (reading || requesting.current) {
        return
      }
      reading = true
      const generation = version.current
      const pending = Promise.resolve().then(() =>
        api!.request({ type: 'status', target: selected })
      )
      const value = await withTimeout(pending, 5_000, null)
      if (!closed && generation === version.current) {
        setView(matches(value, selected) ? value : null)
      }
      // Discard a late reply without stacking more reads on a stalled coordinator.
      await pending.catch(() => null)
      reading = false
    }
    const timer = setInterval(() => void poll(), 1500)
    void poll()
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [
    digest,
    run,
    worktree,
    maxParallel,
    studioDigest,
    studioReviewDigest,
    studioPbiDigest,
    studioModel
  ])
  const current = matches(view, target) ? view : null
  // A lost connection must not unlock an execution whose outcome is unknown.
  useEffect(() => {
    if (current && onLock) {
      onLock(current.phase !== 'completed')
    }
  }, [current, onLock])
  async function submit(type: HarnessAction) {
    const api = window.api.harnessControl
    if (!api || !current || requesting.current || current.queued) {
      return
    }
    requesting.current = true
    const generation = ++version.current
    setBusy(true)
    setDeclined(false)
    try {
      const result = await api.request({
        type,
        target,
        sessionId: current.sessionId,
        revision: current.revision
      })
      if (generation !== version.current) {
        return
      }
      if (matches(result, target) && result?.sessionId === current.sessionId) {
        setView(result)
      } else {
        setDeclined(true)
        setView(null)
      }
    } catch {
      setView(null)
    } finally {
      requesting.current = false
      setBusy(false)
    }
  }
  const needsAttention = current?.phase === 'unverifiable' && current.gap === 'attention'
  const phases = phaseLabels()
  const states = taskLabels()
  const actions = {
    start: studioDigest
      ? translate('harness.studioStart', 'Start execution')
      : translate('harness.liveStart', 'Approve start'),
    pause: translate('harness.livePause', 'Pause scheduling'),
    resume: translate('harness.liveResume', 'Renew allowance and resume')
  }
  const action =
    current?.phase === 'ready'
      ? 'start'
      : current?.phase === 'running'
        ? 'pause'
        : current?.phase === 'resumable'
          ? 'resume'
          : null
  return (
    <section className="space-y-3 rounded-lg border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium" role="status">
          <Activity className="size-4" />
          {!current
            ? translate('harness.liveUnavailable', 'No current coordinator update')
            : needsAttention
              ? translate('harness.workerAttention', 'Worker needs attention · Scheduling paused')
              : phases[current.phase]}
        </span>
        {current?.studioNext && (
          <code>
            {current.studioNext} · {studioModel}
          </code>
        )}
        {action &&
          (!studioDigest ||
            action === 'pause' ||
            (current?.maxStarts === 1 &&
              plan?.manifest.tasks.some((t) => t.id === current?.studioNext))) && (
            <Button
              type="button"
              size="sm"
              data-harness-action={action}
              disabled={busy || !!current?.queued}
              onClick={() => void submit(action)}
            >
              {action === 'pause' ? <Pause /> : <Play />}
              {current?.queued
                ? translate('harness.livePending', 'Awaiting coordinator')
                : actions[action]}
            </Button>
          )}
      </div>
      {declined && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'harness.liveDeclined',
            'Request canceled or no longer current. Check the latest status.'
          )}
        </p>
      )}
      {!current && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'harness.liveOffline',
            'Run the connection command once in a matching local desktop version. Previous results may be stale. Running workers can continue.'
          )}
        </p>
      )}
      {current && (
        <>
          {current.gap && (
            <p role="alert" className="text-xs text-destructive">
              {needsAttention
                ? translate(
                    'harness.workerAttentionHint',
                    'Check the worker tab for a pending approval or input request. Verify the Run and dispatch before reconnecting.'
                  )
                : translate(
                    'harness.inspectWorker',
                    'Inspect the Run and worker before reconnecting. Work may still be running.'
                  )}{' '}
              <code>{current.gap}</code>
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {translate('harness.window', 'Per approval · {{starts}} starts · {{minutes}} min', {
              starts: current.maxStarts,
              minutes: current.maxMinutes
            })}
            {current.maxUsdCents !== undefined &&
              translate(
                'harness.liveCost',
                ' · {{limit}}¢ per approval · {{total}}¢ cumulative estimate',
                {
                  limit: current.maxUsdCents,
                  total: current.totalEstimatedUsdCents ?? 0
                }
              )}
          </p>
          {current.tasks.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {translate('harness.unverifiedChecks', 'Tests unverified · Acceptance pending')}
            </p>
          )}
          {current.tasks.length > 0 && (
            <ol className="divide-y rounded-md border bg-background px-3">
              {current.tasks.map((task) => (
                <li key={task.taskId} className="py-2 text-xs [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong>{task.id}</strong>
                    <span>{states[task.state]}</span>
                  </div>
                  <code className="select-text text-muted-foreground">
                    {task.taskId}
                    {task.dispatchId && ` · ${task.dispatchId}`}
                  </code>
                </li>
              ))}
            </ol>
          )}
          {!busy && plan && current.tasks.length > 0 && current.phase !== 'unverifiable' && (
            <LiveRunCanvas
              key={JSON.stringify([current.sessionId, current.executionDigest, current.target.run])}
              plan={plan}
              view={current}
            />
          )}
          <details>
            <summary className="cursor-pointer text-xs font-medium">
              {translate('harness.liveHistory', 'Session history and execution digest')}
            </summary>
            <ol className="space-y-1 pt-2 text-xs">
              {current.history.map((item, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2">
                  <time>{new Date(item.at).toLocaleTimeString()}</time>
                  <span>{phases[item.phase]}</span>
                  <span>
                    {item.completed}/{item.total}
                  </span>
                </li>
              ))}
            </ol>
            {current.reviews?.map((review) => (
              <code key={review.messageId} className="mt-2 block select-text break-all text-xs">
                {states[review.verdict]} · {review.dispatchId} · {review.messageId}
              </code>
            ))}
            <code className="mt-2 block select-text break-all text-xs">
              {current.executionDigest}
            </code>
          </details>
          {plan && current.tasks.length > 0 && <ExecutionReportPanel plan={plan} view={current} />}
        </>
      )}
    </section>
  )
}
