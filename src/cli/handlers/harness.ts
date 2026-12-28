import { mkdirSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRequiredStringFlag, getOptionalStringFlag } from '../flags'
import { buildHarness } from '../../shared/harness/builder'
import type { Mode } from '../harness/checkpoint'
import {
  readHarnessPlan,
  executionTarget,
  type ExecutionTarget,
  type HarnessPlan
} from '../harness/plan'
import { supervise, type StagingGuard } from '../harness/supervise'
import { connectDesktop, type DesktopControl } from '../harness/connect'
import { preflightCommand } from '../harness/preflight-command'
import { printExecutionReport } from '../harness/print-report'
import type { RepairBatch } from '../harness/repair'
import { RuntimeClientError } from '../runtime/types'
import { isOrchestrationRetryRequestId } from '../../shared/orchestration-retry-request-id'
import { callOrchestrationMutation } from './orchestration/mutation-request'

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function localOnly({ flags }: HandlerContext) {
  if (flags.has('environment') || flags.has('pairing-code') || flags.has('host')) {
    invalid('Harness commands use the local machine. Remote selection is not supported.')
  }
}

function agent(value: string): 'codex' | 'claude' {
  if (value !== 'claude' && value !== 'codex') {
    invalid('Select codex or claude.')
  }
  return value
}

function draftLimits(flags: HandlerContext['flags']) {
  function count(name: string) {
    if (!flags.has(name)) {
      return undefined
    }
    const raw = getRequiredStringFlag(flags, name)
    if (!/^[1-9]\d*$/.test(raw)) {
      invalid(`Use a positive decimal integer for --${name}.`)
    }
    return Number(raw)
  }
  const maxStarts = count('max-starts')
  const maxMinutes = count('max-minutes')
  const maxUsdCents = count('estimate-limit-cents')
  const codex = count('codex-start-cents')
  const claude = count('claude-start-cents')
  if (!maxUsdCents && (codex || claude)) {
    invalid('Supply --estimate-limit-cents with per-start estimates.')
  }
  if (!maxStarts && !maxMinutes && !maxUsdCents) {
    return undefined
  }
  return {
    maxStarts,
    maxMinutes,
    estimate: maxUsdCents ? { maxUsdCents, usdCentsPerStart: { codex, claude } } : undefined
  }
}

function preview(context: HandlerContext) {
  localOnly(context)
  const file = getRequiredStringFlag(context.flags, 'file')
  try {
    return readHarnessPlan(context.cwd, file)
  } catch (error) {
    invalid(error instanceof Error ? error.message : 'Invalid harness file.')
  }
}

function output(value: unknown, json: boolean) {
  console.log(JSON.stringify(json ? { ok: true, result: value } : value, null, 2))
}

type Row = { id: string; run_id: string; status: string }
async function stageTasks(
  context: HandlerContext,
  plan: HarnessPlan,
  target?: ExecutionTarget,
  mode: Mode = 'supervise',
  control?: DesktopControl
) {
  const { flags } = context
  if (plan.manifest.repair && !target) {
    invalid('Repair plans require a targeted preview and harness supervise.')
  }
  if (plan.manifest.limits && !target) {
    invalid('Plans with limits require supervised execution and a checkpoint.')
  }
  const run = getRequiredStringFlag(flags, 'run')
  if (
    mode === 'supervise' &&
    getRequiredStringFlag(flags, 'approve') !== (target?.executionDigest ?? plan.digest)
  ) {
    invalid('Review the current plan and supply its exact digest.')
  }
  if (!/^run_[a-zA-Z0-9_-]{1,120}$/.test(run)) {
    invalid('Expected an explicit Run ID.')
  }
  const from = process.env.ORCA_TERMINAL_HANDLE
  if (!from || process.env.ORCA_CLI_CWD) {
    invalid('Use a local coordinator with its own terminal identity.')
  }
  const stage = (guard?: StagingGuard, batch?: RepairBatch) =>
    writeTasks(context, plan, run, from, guard, batch)
  if (mode !== 'supervise') {
    if (!target?.checkpoint) {
      invalid('Repeat the original checkpoint and target options.')
    }
    if (mode === 'resume') {
      getRequiredStringFlag(flags, 'approve')
    }
    return supervise(context, plan, target, from, stage, mode, control)
  }
  // Serialize initial writers. Recovery uses exclusive checkpoint entries, even after a crash.
  const lock = join(tmpdir(), `devcrew-harness-${run}.lock`)
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch {
    invalid('Cannot claim this Run. Check for an active or interrupted harness apply.')
  }
  try {
    return target
      ? await supervise(context, plan, target, from, stage, mode, control)
      : await stage()
  } finally {
    rmdirSync(lock)
  }
}

async function writeTasks(
  { client, flags }: HandlerContext,
  plan: HarnessPlan,
  run: string,
  from: string,
  guard?: StagingGuard,
  batch?: RepairBatch
) {
  const current = await client.call<{ run: { id: string; legacy: number } | null }>(
    'orchestration.runCurrent',
    { from }
  )
  guard?.validate(current)
  if (current.result.run?.id !== run || current.result.run.legacy !== 0) {
    invalid('Bind a dedicated non-legacy Run first.')
  }
  const list = await client.call<{
    runId: string
    legacyReadOnly: boolean
    tasks: Row[]
    count: number
  }>('orchestration.taskList', { run })
  guard?.validate(list)
  if (
    list.result.runId !== run ||
    list.result.legacyReadOnly !== false ||
    list.result.count !== (batch?.previous.size ?? 0) ||
    list.result.tasks.length !== list.result.count ||
    (batch && !batch.unchanged(list.result.tasks))
  ) {
    invalid('Use a dedicated empty Run. Inspect any existing tasks before recovery.')
  }
  const staged = new Map<string, string>(batch?.previous)
  const steps = batch?.steps ?? plan.manifest.tasks
  const order = batch ? steps.map((step) => step.id) : plan.order
  for (const id of order) {
    const task = steps.find((t) => t.id === id)!
    const deps = task.dependsOn.map((dep) => staged.get(dep)!)
    try {
      await guard?.check()
      const response = await callOrchestrationMutation<{ task: Row }>(
        client,
        flags,
        'orchestration.taskCreate',
        {
          run,
          callerTerminalHandle: from,
          taskTitle: `[${task.role}] ${task.id}`,
          spec: task.spec,
          ...(deps.length ? { deps: JSON.stringify(deps) } : {})
        }
      )
      guard?.validate(response)
      const row = response.result.task
      if (
        row.run_id !== run ||
        !/^task_[a-zA-Z0-9_-]+$/.test(row.id) ||
        [...staged.values()].includes(row.id) ||
        row.status !==
          (task.dependsOn.some((dep) => !batch?.previous.has(dep)) ? 'pending' : 'ready')
      ) {
        throw new Error('Unexpected task receipt')
      }
      staged.set(id, row.id)
    } catch (error) {
      // A per-task retry command cannot safely replay a partially staged plan.
      const data = error instanceof RuntimeClientError ? error.data : undefined
      const requestId =
        data && typeof data === 'object' && 'orchestrationRequestId' in data
          ? data.orchestrationRequestId
          : undefined
      throw new RuntimeClientError(
        'harness_staging_incomplete',
        `Stopped at ${id}. Inspect task-list for ${run} and any request receipt before recovery. No workers were started in this batch.`,
        {
          run,
          digest: plan.digest,
          created: Object.fromEntries(staged),
          uncertain: id,
          ...(isOrchestrationRetryRequestId(requestId) ? { requestId } : {})
        }
      )
    }
  }
  return {
    effect: 'tasks_created',
    run,
    digest: plan.digest,
    workersStarted: 0,
    tasks: order.map((id) => ({
      id,
      taskId: staged.get(id),
      agent: steps.find((t) => t.id === id)!.agent
    }))
  }
}

export const HARNESS_HANDLERS: Record<string, CommandHandler> = {
  'harness create': async (context) => {
    localOnly(context)
    const { flags, json } = context
    const reviewer = getOptionalStringFlag(flags, 'reviewer')
    const input = {
      goal: getRequiredStringFlag(flags, 'goal'),
      acceptance: getRequiredStringFlag(flags, 'acceptance'),
      agent: agent(getRequiredStringFlag(flags, 'agent')),
      limits: draftLimits(flags),
      reviewer: reviewer === undefined ? undefined : agent(reviewer),
      constraints: getOptionalStringFlag(flags, 'constraints')
    }
    let result
    try {
      result = buildHarness(input)
    } catch (error) {
      invalid(error instanceof Error ? error.message : 'Invalid harness answers.')
    }
    output(result, json)
  },
  'harness plan': async (context) => {
    const plan = preview(context)
    const targeted = ['run', 'worktree', 'max-parallel', 'checkpoint', 'pause-after'].some((key) =>
      context.flags.has(key)
    )
    output(targeted ? { ...plan, ...executionTarget(context, plan) } : plan, context.json)
  },
  'harness preflight': async (context) => {
    localOnly(context)
    output(await preflightCommand(context), context.json)
  },
  'harness connect': async (context) => {
    const plan = preview(context)
    const target = executionTarget(context, plan)
    output(
      await connectDesktop(context, plan, target, async (flags, mode, control) => {
        const result = await stageTasks({ ...context, flags }, plan, target, mode, control)
        if (!('status' in result)) {
          invalid('Missing supervised result.')
        }
        return result
      }),
      context.json
    )
  },
  'harness supervise': async (context) => {
    const plan = preview(context)
    output(await stageTasks(context, plan, executionTarget(context, plan)), context.json)
  },
  'harness status': async (context) => {
    const plan = preview(context)
    output(await stageTasks(context, plan, executionTarget(context, plan), 'status'), context.json)
  },
  'harness report': async (context) => printExecutionReport(context, preview(context)),
  'harness resume': async (context) => {
    const plan = preview(context)
    output(await stageTasks(context, plan, executionTarget(context, plan), 'resume'), context.json)
  },
  'harness apply': async (context) =>
    output(await stageTasks(context, preview(context)), context.json)
}
