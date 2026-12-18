import { useEffect, useRef, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/lib/web-client-location'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { localWorktreeOptions } from './local-worktree-options'

export function LocalWorktreePicker({ onPick }: { onPick: (selector: string) => void }) {
  const revision = useRef<symbol | null>(null)
  const [options, setOptions] = useState<ReturnType<typeof localWorktreeOptions>>([])
  const [phase, setPhase] = useState<'loading' | 'empty' | 'failed' | 'partial' | 'ready'>(
    'loading'
  )
  useEffect(() => {
    return () => {
      revision.current = null
    }
  }, [])
  async function refresh(open: boolean) {
    const request = Symbol()
    revision.current = request
    if (!open) {
      return
    }
    setOptions([])
    setPhase('loading')
    try {
      // An active paired server can itself return rows labelled "local".
      const listing = await callRuntimeRpc<{ worktrees: unknown[]; truncated: boolean }>(
        { kind: 'local' },
        'worktree.list',
        { limit: 100 }
      )
      if (request !== revision.current) {
        return
      }
      const choices = localWorktreeOptions(listing.worktrees.slice(0, 100))
      setOptions(choices)
      setPhase(
        listing.truncated !== false || listing.worktrees.length > 100
          ? 'partial'
          : choices.length
            ? 'ready'
            : 'empty'
      )
    } catch {
      if (request === revision.current) {
        setPhase('failed')
      }
    }
  }
  if (isWebClientLocation() || !window.api?.runtime?.call) {
    return null
  }
  const label = translate('harness.pickLocal', 'Choose local worktree')
  const hint = {
    loading: translate('harness.loadingLocal', 'Loading local worktrees…'),
    partial: translate(
      'harness.partialLocal',
      'Partial list. You can also enter an identity manually.'
    ),
    empty: translate('harness.emptyLocal', 'No eligible local worktrees found.'),
    failed: translate(
      'harness.failedLocal',
      'Could not load worktrees. Enter the identity manually or reopen to retry.'
    ),
    ready: ''
  }[phase]
  return (
    <Select
      value=""
      onOpenChange={(open) => void refresh(open)}
      onValueChange={(selector) => {
        if (options.some((option) => option.selector === selector)) {
          onPick(selector)
        }
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className="max-w-full">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-[calc(100vw-2rem)]">
        {hint && (
          <p role="status" className="max-w-sm px-2 py-1.5 text-xs text-muted-foreground">
            {hint}
          </p>
        )}
        {options.map((option) => (
          <SelectItem key={option.selector} value={option.selector} textValue={option.path}>
            <span className="max-w-md break-all">{option.path}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
