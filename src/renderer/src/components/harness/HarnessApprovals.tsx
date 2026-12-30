import { useEffect, useState } from 'react'
import { BellRing, ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/lib/web-client-location'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import type { HarnessApprovalNotice } from '../../../../shared/harness/control'
import { withTimeout } from '../../../../shared/promise-timeout-fallback'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { decisionKey, useInlineApprovals } from './inline-approval'
import { LiveHarness } from './LiveHarness'
import { waitLabel } from './LiveStage'
import { reportFromView } from '../../../../shared/harness/report'

type Approval = HarnessApprovalNotice & { plan: DesktopPlan; key: string; node: string }

async function verify(notice: HarnessApprovalNotice): Promise<Approval | null> {
  try {
    const { view, manifest, retryUntil } = notice
    const { target, runtimeId, executionDigest, sessionId, revision, phase, waitUntil, queued } =
      view
    if (
      !runtimeId ||
      !executionDigest ||
      !sessionId ||
      !revision ||
      !waitUntil ||
      queued !== null ||
      !target.worktree.startsWith('identity:wt2:local:') ||
      (phase !== 'ready' && phase !== 'resumable' && phase !== 'blocked')
    ) {
      return null
    }
    const now = Date.now()
    if (
      retryUntil === undefined
        ? waitUntil <= now
        : waitUntil > now || retryUntil <= now || retryUntil - waitUntil > 120000
    ) {
      return null
    }
    const plan = await desktopPlan(manifest)
    // Blocked pulses identify the running dispatch, never a proposed next launch.
    let next = view.studioNext ?? view.next
    if (phase === 'blocked') {
      if (
        retryUntil !== undefined ||
        view.next !== undefined ||
        view.studioNext !== undefined ||
        waitUntil > now + 600000 ||
        !Number.isSafeInteger(waitUntil) ||
        !view.attentionSessionId?.trim() ||
        (view.attention !== 'approval' && view.attention !== 'input')
      ) {
        return null
      }
      const task = reportFromView(plan, view).tasks.find(
        (row) => row.taskId === view.attentionTaskId
      )
      if (task?.state !== 'running' || !task.dispatchId || task.agent !== 'codex') {
        return null
      }
      next = task.id
    } else if (
      view.attention !== undefined ||
      view.attentionTaskId !== undefined ||
      view.attentionSessionId !== undefined
    ) {
      return null
    }
    if (
      plan.digest !== target.digest ||
      !next ||
      !plan.manifest.tasks.some((task) => task.id === next) ||
      (phase === 'ready' && plan.order[0] !== next)
    ) {
      return null
    }
    return { ...notice, plan, node: next, key: decisionKey(view) + (retryUntil ? 'retry' : 'live') }
  } catch {
    return null
  }
}

function usePending() {
  const [items, setItems] = useState<Approval[]>([])
  useEffect(() => {
    const api = window.api?.harnessControl
    if (!api?.pending || !api.onPendingChange) {
      return
    }
    const query = api.pending
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = 0
    let queued = false
    let stopped = false
    let published: Approval[] = []
    function publish(next: Approval[]) {
      if (
        published.length === next.length &&
        next.every((item, index) => {
          const previous = published[index]
          return (
            previous.key === item.key &&
            previous.retryUntil === item.retryUntil &&
            previous.manifest === item.manifest &&
            previous.view.target.worktree === item.view.target.worktree
          )
        })
      ) {
        return
      }
      published = next
      setItems(next)
    }
    async function refresh() {
      if (stopped) {
        return
      }
      clearTimeout(timer)
      const version = ++generation
      // An IPC timeout does not cancel the call. Reserve one replacement and coalesce further signals.
      if (inFlight >= 2) {
        queued = true
        publish([])
        return
      }
      inFlight++
      const pending = Promise.resolve()
        .then(query)
        .then((notices) => Promise.all(notices.map(verify)))
        .finally(() => {
          inFlight--
          if (queued && !stopped) {
            queued = false
            void refresh()
          }
        })
      const result = await withTimeout(pending, 5000, [])
      if (version !== generation) {
        return
      }
      const next = result.filter((item): item is Approval => item !== null)
      const unique = next.filter(
        (item) =>
          next.filter((other) => item.view.target.run === other.view.target.run).length === 1
      )
      publish(unique)
      timer = setTimeout(() => void refresh(), unique.length ? 2500 : 15000)
    }
    const unsubscribe = api.onPendingChange(() => void refresh())
    void refresh()
    return () => {
      stopped = true
      ++generation
      clearTimeout(timer)
      unsubscribe()
    }
  }, [])
  return items
}

function Retry({ item }: { item: Approval }) {
  const [state, setState] = useState<'ready' | 'busy' | 'sent' | 'failed'>('ready')
  async function retry() {
    const { target, revision, sessionId } = item.view
    if (!item.retryUntil || Date.now() >= item.retryUntil || state === 'busy' || state === 'sent') {
      return
    }
    setState('busy')
    try {
      const ok = await window.api.harnessControl?.requestRetry?.({ target, revision, sessionId })
      setState(ok ? 'sent' : 'failed')
    } catch {
      setState('failed')
    }
  }
  return (
    <div className="space-y-2 text-xs">
      <p>
        {translate(
          'harness.expiredRetryHelp',
          'Approval expired. Request a new decision window for the same Run. This will not start a worker.'
        )}
      </p>
      <Button
        type="button"
        size="sm"
        disabled={!window.api.harnessControl?.requestRetry || state === 'busy' || state === 'sent'}
        onClick={() => void retry()}
      >
        {state === 'sent'
          ? translate('harness.livePending', 'Awaiting coordinator')
          : translate('harness.retryWindow', 'Request more time')}
      </Button>
      {state === 'failed' && (
        <p role="alert">
          {translate(
            'harness.liveDeclined',
            'Request canceled or no longer current. Check the latest status.'
          )}
        </p>
      )}
    </div>
  )
}

function ApprovalQueue() {
  const items = usePending()
  const inline = useInlineApprovals()
  const now = useNow(1000, items.length > 0)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [selected, select] = useState<string>()
  const visible = items.filter(
    ({ view, retryUntil }) =>
      (retryUntil ?? view.waitUntil!) > now && !inline.has(decisionKey(view))
  )
  const item = visible.find((entry) => entry.key === selected) ?? visible[0]
  if (!item) {
    return null
  }
  const open = visible.some((entry) => !collapsed.includes(entry.key))
  const seconds = Math.max(0, Math.ceil(((item.retryUntil ?? item.view.waitUntil!) - now) / 1000))
  const { view, plan } = item
  const toggleLabel =
    view.phase === 'blocked'
      ? waitLabel(view)
      : translate('harness.pendingApprovals', 'Harness · {{count}} pending approvals', {
          count: visible.length
        })
  return (
    <aside
      data-harness-approvals=""
      aria-label={toggleLabel}
      className="scrollbar-sleek fixed right-4 bottom-12 z-40 max-h-[70vh] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border bg-popover text-sm text-popover-foreground shadow-floating"
    >
      <Button
        type="button"
        variant="ghost"
        className="w-full justify-start gap-2"
        aria-expanded={open}
        onClick={() => setCollapsed(open ? visible.map((entry) => entry.key) : [])}
      >
        <BellRing aria-hidden="true" />
        <span className="mr-auto">{toggleLabel}</span>
        {(!open || item.retryUntil) && (
          <span className="text-xs tabular-nums">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </span>
        )}
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
      </Button>
      {open && (
        <div className="w-96 max-w-full space-y-2 border-t p-3 [overflow-wrap:anywhere]">
          {visible.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {visible.map((entry) => (
                <Button
                  key={entry.key}
                  type="button"
                  size="xs"
                  aria-pressed={entry === item}
                  variant={entry === item ? 'secondary' : 'outline'}
                  onClick={() => select(entry.key)}
                >
                  {entry.view.target.run}
                </Button>
              ))}
            </div>
          )}
          <p className="font-medium">
            {plan.manifest.name} · {item.node}
          </p>
          <code className="block select-text text-xs text-muted-foreground">
            {view.target.run} · {view.target.worktree}
          </code>
          {item.retryUntil ? (
            <Retry key={item.key} item={item} />
          ) : (
            <>
              {view.phase !== 'blocked' && (
                <p className="text-xs">
                  {translate(
                    'harness.desktopApprovalHelp',
                    'The terminal connected the coordinator. Review the stage here, then confirm in the native dialog to start work.'
                  )}
                </p>
              )}
              <LiveHarness key={item.key} target={view.target} plan={plan} notice={view} />
            </>
          )}
        </div>
      )}
    </aside>
  )
}

export default function HarnessApprovals() {
  if (isWebClientLocation() || getOrcaBuildProfile() === 'corporate') {
    return null
  }
  return <ApprovalQueue />
}
