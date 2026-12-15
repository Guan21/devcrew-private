import { expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/types'
import { pinCoordinator } from './coordinator-binding'

const key = 'wt2:local:qa'
const target = {
  run: 'run_qa',
  worktree: `identity:${key}`,
  maxParallel: 1,
  budgetMs: 900000,
  executionDigest: 'a'.repeat(64)
}
const methods = ['orchestration.runCurrent', 'worktree.show', 'orchestration.gateList']
const unavailable = () => new RuntimeClientError('runtime_unavailable', 'offline')
async function setup(remote = false) {
  const state = {
    runtime: 'rt',
    generation: 2,
    workspace: 'repo::tree',
    gates: [] as string[],
    failAt: '',
    error: unavailable(),
    beforeRetry: () => {}
  }
  const call = vi.fn(async (method: string) => {
    if (method === state.failAt) {
      state.failAt = ''
      state.beforeRetry()
      throw state.error
    }
    const result =
      method === methods[0]
        ? { run: { id: target.run, consumer_generation: state.generation, legacy: 0 } }
        : method === methods[1]
          ? {
              worktree: {
                id: state.workspace,
                hostId: 'local',
                isMainWorktree: false,
                isBare: false,
                identity: { executionHostId: 'local', instanceId: 'qa', key }
              }
            }
          : { runId: target.run, count: state.gates.length, gates: state.gates }
    return { ok: true, _meta: { runtimeId: state.runtime }, result }
  })
  const time = vi.fn(() => 10000)
  const binding = await pinCoordinator(
    { call, isRemote: remote } as unknown as HandlerContext['client'],
    target,
    'term_qa',
    time
  )
  call.mockClear()
  return { state, call, time, binding }
}
it.each(methods)(
  're-reads the full pinned binding once after a lost %s transport',
  async (method) => {
    const { state, call, binding } = await setup()
    state.failAt = method
    await binding.check()
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      ...methods.slice(0, methods.indexOf(method) + 1),
      ...methods
    ])
    state.failAt = method
    await expect(binding.check()).rejects.toMatchObject({ code: 'runtime_unavailable' })
  }
)
it.each(['runtime', 'workspace', 'generation', 'gates'] as const)(
  'cannot recover when %s changes',
  async (field) => {
    const { state, binding } = await setup()
    state.failAt = methods[2]
    state.beforeRetry = () => {
      if (field === 'gates') {
        state.gates.push('decision')
      } else if (field === 'generation') {
        state.generation++
      } else {
        state[field] = 'changed'
      }
    }
    await expect(binding.check()).rejects.toThrow(
      /^(runtime_changed|binding_changed|decision_gate)$/
    )
  }
)
it('does not retry remote, rejected, timed out or non-binding calls', async () => {
  for (const [remote, error] of [
    [true, unavailable()],
    [false, new RuntimeClientError('runtime_timeout', 'timeout')],
    [
      false,
      new RuntimeRpcFailureError({
        id: '1',
        ok: false,
        _meta: { runtimeId: 'rt' },
        error: { code: 'runtime_unavailable', message: 'denied' }
      })
    ]
  ] as const) {
    const { state, call, binding } = await setup(remote)
    state.failAt = methods[0]
    state.error = error
    await expect(binding.check()).rejects.toBe(error)
    expect(call).toHaveBeenCalledTimes(1)
    call.mockClear()
    state.failAt = 'orchestration.taskList'
    await expect(binding.taskRows(new Map())).rejects.toBe(error)
    expect(call).toHaveBeenCalledTimes(1)
  }
})
it('does not retry the first unpinned lookup', async () => {
  const call = vi.fn().mockRejectedValue(unavailable())
  await expect(
    pinCoordinator(
      { call, isRemote: false } as unknown as HandlerContext['client'],
      target,
      'term_qa',
      () => 1000
    )
  ).rejects.toMatchObject({ code: 'runtime_unavailable' })
  expect(call).toHaveBeenCalledTimes(1)
})
it('respects the original deadline before sending another read', async () => {
  const { state, time, call, binding } = await setup()
  state.failAt = methods[0]
  state.beforeRetry = () => {
    time.mockImplementation(() => {
      throw new Error('timeout')
    })
  }
  await expect(binding.check()).rejects.toThrow('timeout')
  expect(call).toHaveBeenCalledTimes(1)
})
