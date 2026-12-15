import type { RuntimeWorktreeRecord } from '../../shared/runtime-worktree-contracts'
import { canonicalWorktreeIdentity } from '../../shared/worktree/identity'
import type { HandlerContext } from '../dispatch'
import type { RuntimeRpcSuccess } from '../runtime/types'
import type { ExecutionTarget } from './plan'
import { requireProof, type Attempt } from './worker-proof'
import { verifyInventory, type Inventory } from './checkpoint'

type Binding = { run: { id: string; legacy: number; consumer_generation: number } | null }
type GateList = { runId: string; count: number; gates: unknown[] }

export async function pinCoordinator(
  client: HandlerContext['client'],
  { run, worktree }: ExecutionTarget,
  from: string,
  timeLeft: () => number
) {
  let runtimeId: string | undefined
  function read<T>(response: RuntimeRpcSuccess<T>): T {
    const id = response._meta?.runtimeId
    requireProof(id && (!runtimeId || id === runtimeId), 'runtime_changed')
    runtimeId = id
    return response.result
  }
  async function binding() {
    timeLeft()
    const current = read(await client.call<Binding>('orchestration.runCurrent', { from })).run
    requireProof(
      current?.id === run &&
        current.legacy === 0 &&
        Number.isSafeInteger(current.consumer_generation),
      'run_changed'
    )
    const tree = read(
      await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', { worktree })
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
    const gates = read(await client.call<GateList>('orchestration.gateList', { run }))
    requireProof(
      gates.runId === run &&
        gates.count === 0 &&
        Array.isArray(gates.gates) &&
        gates.gates.length === 0,
      'decision_gate'
    )
    return { workspace: tree.id, generation: current.consumer_generation }
  }

  const pinned = await binding()
  async function check() {
    const current = await binding()
    requireProof(
      current.workspace === pinned.workspace && current.generation === pinned.generation,
      'binding_changed'
    )
    timeLeft()
  }

  async function checkHistory(attempts: Map<string, Attempt>) {
    const inventory = read(
      await client.call<Inventory>('orchestration.workerList', { run, paginate: true, limit: 50 })
    )
    verifyInventory(run, attempts, inventory)
  }
  return { pinned, check, read, runtimeId, checkHistory }
}
