import type { RuntimeWorktreeRecord } from '../../shared/runtime-worktree-contracts'
import { canonicalWorktreeIdentity } from '../../shared/worktree/identity'
import type { HandlerContext } from '../dispatch'
import { setTimeout as delay } from 'node:timers/promises'
import {
  RuntimeClientError,
  RuntimeIdentityChangedError,
  RuntimeRpcFailureError,
  type RuntimeRpcSuccess
} from '../runtime/types'
import type { ExecutionTarget } from './plan'
import { requireProof, type Attempt } from './worker-proof'
import { verifyInventory, type Inventory } from './checkpoint'

export type TaskRow = {
  id: string
  run_id: string
  status: string
  task_title: string
  spec: string
  deps: string
  dispatch_id?: string
  result?: string | null
}
type TaskList = { runId: string; legacyReadOnly: boolean; count: number; tasks: TaskRow[] }
type Binding = { run: { id: string; legacy: number; consumer_generation: number } | null }
type GateList = { runId: string; count: number; gates: unknown[] }

export type BindingOperation =
  | 'orchestration.runCurrent'
  | 'worktree.show'
  | 'orchestration.gateList'
  | 'orchestration.taskList'
  | 'orchestration.workerList'

export async function pinCoordinator(
  client: HandlerContext['client'],
  { run, worktree }: Pick<ExecutionTarget, 'run' | 'worktree'>,
  from: string,
  timeLeft: () => number,
  verifyExisting?: (
    runtimeId: string | undefined,
    pinned: { workspace: string; generation: number }
  ) => void,
  onRead?: (operation: BindingOperation) => void
) {
  async function inspect<T>(method: BindingOperation, params: unknown) {
    onRead?.(method)
    try {
      return await client.call<T>(method, params)
    } catch (error) {
      requireProof(!(error instanceof RuntimeIdentityChangedError), 'runtime_changed')
      throw error
    }
  }
  let runtimeId: string | undefined
  function read<T>(response: RuntimeRpcSuccess<T>): T {
    const id = response._meta?.runtimeId
    requireProof(id && (!runtimeId || id === runtimeId), 'runtime_changed')
    runtimeId = id
    return response.result
  }
  async function binding() {
    timeLeft()
    const current = read(await inspect<Binding>('orchestration.runCurrent', { from })).run
    requireProof(
      current?.id === run &&
        current.legacy === 0 &&
        Number.isSafeInteger(current.consumer_generation),
      'run_changed'
    )
    const tree = read(
      await inspect<{ worktree: RuntimeWorktreeRecord }>('worktree.show', { worktree })
    ).worktree
    requireProof(
      tree?.id &&
        tree.hostId === 'local' &&
        tree.isBare === false &&
        tree.isMainWorktree === false &&
        tree.identity?.executionHostId === 'local' &&
        tree.identity.instanceId &&
        `identity:${tree.identity.key}` === worktree &&
        canonicalWorktreeIdentity({ ...tree.identity, worktreeId: tree.id }) === tree.identity.key,
      'workspace_changed'
    )
    const gates = read(await inspect<GateList>('orchestration.gateList', { run }))
    requireProof(
      gates.runId === run &&
        gates.count === 0 &&
        Array.isArray(gates.gates) &&
        gates.gates.length === 0,
      'decision_gate'
    )
    return { workspace: tree.id, generation: current.consumer_generation, path: tree.path }
  }

  // One lost local read may be repeated only under an existing pin. Never retry a mutation.
  let retried = false
  async function readWithRecovery<T>(query: () => Promise<T>, beforeRepeat?: () => Promise<void>) {
    try {
      return await query()
    } catch (error) {
      if (
        retried ||
        client.isRemote ||
        !(error instanceof RuntimeClientError) ||
        error instanceof RuntimeRpcFailureError ||
        error.code !== 'runtime_unavailable'
      ) {
        throw error
      }
      retried = true
      timeLeft()
      await delay(150)
      if (beforeRepeat) {
        await beforeRepeat()
      }
      return query()
    }
  }
  const { path, ...pinned } = verifyExisting ? await readWithRecovery(binding) : await binding()
  verifyExisting?.(runtimeId, pinned)
  async function check() {
    const current = await readWithRecovery(binding)
    requireProof(
      current.workspace === pinned.workspace &&
        current.generation === pinned.generation &&
        current.path === path,
      'binding_changed'
    )
    timeLeft()
  }

  async function taskRows(attempts: Map<string, Attempt>) {
    const list = read(await inspect<TaskList>('orchestration.taskList', { run }))
    requireProof(
      list.runId === run &&
        list.legacyReadOnly === false &&
        list.count === attempts.size &&
        list.tasks.length === attempts.size,
      'task_set_changed'
    )
    return new Map(list.tasks.map((row) => [row.id, row]))
  }
  async function checkHistory(attempts: Map<string, Attempt>) {
    const inventory = read(
      await readWithRecovery(
        () => inspect<Inventory>('orchestration.workerList', { run, paginate: true, limit: 50 }),
        check
      )
    )
    verifyInventory(run, attempts, inventory)
  }
  return { pinned, path, check, read, runtimeId, checkHistory, taskRows }
}
