import { useState } from 'react'
import { ReviewEvidence } from './LanTaskHistory'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useLanText, type Controls } from './LanTeamControls'

export function LanTeamInvite({ state, send }: Controls) {
  const text = useLanText()
  const { invitation, expiresAt } = state
  async function copy() {
    if (!invitation || !expiresAt || expiresAt <= Date.now()) {
      toast.error(text('Invite expired', '邀请码已过期'))
      return
    }
    try {
      await window.api.ui.writeClipboardText(invitation)
      toast.success(text('Invite copied', '已复制邀请码'))
    } catch {
      toast.error(text('Could not copy invite', '无法复制邀请码'))
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => send({ type: 'invite' })}>
        {invitation ? text('Replace invite', '更换邀请码') : text('Create invite', '生成邀请码')}
      </Button>
      {invitation && expiresAt && (
        <>
          <Button size="sm" onClick={() => void copy()}>
            {text('Copy invite', '复制邀请码')}
          </Button>
          <p className="text-xs text-muted-foreground">
            {text('One use · Share privately · Expires at ', '限用一次 · 请私下分享 · 过期时间 ')}
            {new Date(expiresAt).toLocaleTimeString()}
          </p>
        </>
      )}
    </div>
  )
}

export function LanTeamActivity({ state, send }: Controls) {
  const text = useLanText()
  const [task, setTask] = useState('')
  const taskId = task.trim()
  const { role, reviews } = state
  const lead = role === 'tech-lead' || role === 'host'
  return (
    <section className="space-y-2">
      {(lead || role === 'member') && (
        <>
          <h3 className="font-medium">{text('Report task progress', '手动上报任务进度')}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={text('Task ID', '任务 ID')}
              placeholder={text('Task ID', '任务 ID')}
              className="h-8 min-w-36 flex-1"
              maxLength={80}
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!taskId}
              onClick={() => send({ type: 'publish', action: 'task.started', taskId })}
            >
              {text('Mark started', '标记开始')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!taskId}
              onClick={() => send({ type: 'publish', action: 'task.completed', taskId })}
            >
              {text('Mark completed', '标记完成')}
            </Button>
            {lead && (
              <Button
                size="sm"
                variant="outline"
                disabled={!taskId}
                onClick={() => send({ type: 'publish', action: 'review.requested', taskId })}
              >
                {text('Request review', '发起复核')}
              </Button>
            )}
          </div>
        </>
      )}
      {role === 'reviewer' && (
        <>
          <h3 className="font-medium">{text('Review requests', '待复核')}</h3>
          {reviews?.length ? (
            <ul>
              {reviews.map((review) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 border-t py-2"
                  key={review.reviewId}
                >
                  <span className="break-all">
                    {review.taskId} · <code>{review.reviewId}</code>
                  </span>
                  <ReviewEvidence state={state} taskId={review.taskId} />
                  <Button
                    size="sm"
                    onClick={() =>
                      send({
                        type: 'publish',
                        action: 'review.completed',
                        taskId: review.taskId,
                        reviewId: review.reviewId
                      })
                    }
                  >
                    {text('Complete review', '完成复核')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{text('No pending reviews', '暂无待复核任务')}</p>
          )}
        </>
      )}
    </section>
  )
}
