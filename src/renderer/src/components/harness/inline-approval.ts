import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import type { HarnessView } from '../../../../shared/harness/control'

export function decisionKey(view: HarnessView) {
  return JSON.stringify([
    view.target.run,
    view.runtimeId,
    view.executionDigest,
    view.sessionId,
    view.revision,
    view.phase,
    view.waitUntil,
    view.next,
    view.studioNext,
    ...(view.phase === 'blocked'
      ? [
          view.attention,
          view.attentionTaskId,
          view.attentionSessionId,
          view.tasks
            .filter((task) => task.taskId === view.attentionTaskId)
            .map((task) => [task.id, task.state, task.dispatchId])
        ]
      : [])
  ])
}

const inline = new Map<HTMLElement, string>()
const listeners = new Set<() => void>()
let visible = new Set<string>()
function publish() {
  visible = new Set(inline.values())
  for (const listener of listeners) {
    listener()
  }
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function useInlineApprovals() {
  return useSyncExternalStore(
    subscribe,
    () => visible,
    () => visible
  )
}

export function useInlineApproval(
  ref: RefObject<HTMLButtonElement | null>,
  key: string | undefined
) {
  useEffect(() => {
    const button = ref.current
    if (!button || !key) {
      return
    }
    const details: HTMLDetailsElement[] = []
    for (let node = button.parentElement; node; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement) {
        details.push(node)
      }
    }
    const update = () => {
      if (details.every((node) => node.open)) {
        inline.set(button, key)
      } else {
        inline.delete(button)
      }
      publish()
    }
    for (const node of details) {
      node.addEventListener('toggle', update)
    }
    update()
    return () => {
      for (const node of details) {
        node.removeEventListener('toggle', update)
      }
      if (inline.delete(button)) {
        publish()
      }
    }
  }, [ref, key])
}
