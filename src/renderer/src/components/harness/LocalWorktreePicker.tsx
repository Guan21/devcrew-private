import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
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
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'

const instance = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const localTree = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  head: z.string().min(1),
  hostId: z.literal('local'),
  runtimeOwnerEnvironmentId: z.undefined().optional(),
  isBare: z.literal(false),
  isMainWorktree: z.literal(false),
  prunable: z.literal(false).optional(),
  isArchived: z.literal(false).optional(),
  instanceId: instance.optional(),
  identity: z.object({ instanceId: instance, executionHostId: z.literal('local'), key: z.string() })
})

export function localWorktreeOptions(rows: unknown[]) {
  const options = new Map<string, string>()
  const duplicate = new Set<string>()
  for (const row of rows) {
    const parsed = localTree.safeParse(row)
    if (!parsed.success) {
      continue
    }
    const { id, path, identity, instanceId } = parsed.data
    if (
      id.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) ||
      (instanceId !== undefined && instanceId !== identity.instanceId) ||
      canonicalWorktreeIdentity({ ...identity, worktreeId: id }) !== identity.key
    ) {
      continue
    }
    const selector = `identity:${identity.key}`
    if (options.has(selector)) {
      duplicate.add(selector)
    }
    options.set(selector, path)
  }
  return [...options]
    .filter(([key]) => !duplicate.has(key))
    .map(([selector, path]) => ({ selector, path }))
}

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
