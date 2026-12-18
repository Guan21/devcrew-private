import { z } from 'zod'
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
