import { useEffect, useRef, useState } from 'react'
import { Activity, Pause, Play } from 'lucide-react'
import type { HarnessAction, HarnessTarget, HarnessView } from '../../../../shared/harness/control'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

function matches(view: HarnessView | null, target: HarnessTarget) {
  const other = view?.target
  return (
    !!other &&
    other.digest === target.digest &&
    other.run === target.run &&
    other.worktree === target.worktree &&
    other.maxParallel === target.maxParallel
  )
}
export function LiveHarness({ target }: { target: HarnessTarget }) {
  const [view, setView] = useState<HarnessView | null>(null)
  const [busy, setBusy] = useState(false)
  const [offline, setOffline] = useState(true)
  const [declined, setDeclined] = useState(false)
  const requesting = useRef(false)
  const version = useRef(0)
  const { digest, run, worktree, maxParallel } = target
  useEffect(() => {
    const api = window.api.harnessControl
    if (!api) {
      return
    }
    const selected = { digest, run, worktree, maxParallel }
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      if (!requesting.current) {
        const generation = version.current
        let value: HarnessView | null = null
        try {
          value = await api!.request({ type: 'status', target: selected })
        } catch {
          /* Contact loss is not completion. */
        }
        if (closed) {
          return
        }
        if (generation === version.current) {
          if (matches(value, selected)) {
            setView(value)
            setOffline(false)
          } else {
            setOffline(true)
          }
        }
      }
      timer = setTimeout(() => void poll(), 1500)
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [digest, run, worktree, maxParallel])
  const current = matches(view, target) ? view : null
  async function submit(type: HarnessAction) {
    const api = window.api.harnessControl
    if (!api || !current || offline || requesting.current || current.queued) {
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
        setOffline(true)
      }
    } catch {
      setOffline(true)
    } finally {
      requesting.current = false
      setBusy(false)
    }
  }
  const phases = {
    unverifiable: translate(
      'harness.liveUnverifiable',
      'Worker status unverified · scheduling stopped'
    ),
    ready: translate('harness.liveReady', 'Waiting for approval'),
    running: translate('harness.liveRunning', 'Supervising workers'),
    blocked: translate('harness.liveBlocked', 'Waiting for active workers'),
    resumable: translate('harness.liveResumable', 'Ready to resume'),
    completed: translate('harness.liveCompleted', 'Workers finished · verify results')
  }
  const actions = {
    start: translate('harness.liveStart', 'Approve start'),
    pause: translate('harness.livePause', 'Pause scheduling'),
    resume: translate('harness.liveResume', 'Renew allowance and resume')
  }
  const action = offline
    ? null
    : current?.phase === 'ready'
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
          {offline || !current
            ? translate('harness.liveUnavailable', 'No current coordinator update')
            : phases[current.phase]}
        </span>
        {action && (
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
      {offline && (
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
              {translate(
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
            <ol className="divide-y rounded-md border bg-background px-3">
              {current.tasks.map((task) => (
                <li key={task.taskId} className="py-2 text-xs [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong>{task.id}</strong>
                    <span>{task.state}</span>
                  </div>
                  <code className="select-text text-muted-foreground">
                    {task.taskId}
                    {task.dispatchId && ` · ${task.dispatchId}`}
                  </code>
                </li>
              ))}
            </ol>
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
                {review.verdict} · {review.dispatchId} · {review.messageId}
              </code>
            ))}
            <code className="mt-2 block select-text break-all text-xs">
              {current.executionDigest}
            </code>
          </details>
        </>
      )}
    </section>
  )
}
