import { parseHarness, type HarnessManifest } from '../manifest'
import { workflowPreview } from '../preview'
import { DEMO_PBI, parsePbi, validInput, type Coverage, type Pbi } from './pbi'
import { describeStage } from './stages'

export { DEMO_PBI, initialCoverage, parsePbi, type Coverage, type Pbi } from './pbi'
export { studioManifest } from './stages'

export type WorkflowInput = {
  manifest: HarnessManifest
  input: string
  source: 'demo' | 'file' | 'paste'
  coverage?: Coverage[]
  designApproved?: boolean
}

export type ReviewIssue = {
  code: string
  severity: 'block' | 'wait' | 'info'
  target: string
  message: string
  acId?: string
}

function block(code: string, target: string, message: string, acId?: string): ReviewIssue {
  return { code, severity: 'block', target, message, ...(acId && { acId }) }
}

type Tasks = HarnessManifest['tasks']

function prerequisites(tasks: Tasks, id: string, seen = new Set<string>()) {
  if (!seen.has(id)) {
    seen.add(id)
    tasks
      .find((task) => task.id === id)
      ?.dependsOn.forEach((dep) => prerequisites(tasks, dep, seen))
  }
  return seen
}

// Explain the v1 validator's graph failures at the affected node.
function diagnose(tasks: Tasks, error: unknown): ReviewIssue {
  const fallback = block(
    'invalid-manifest',
    tasks[0]?.id ?? 'pbi',
    error instanceof Error ? error.message : '清单无效'
  )
  if (tasks.length > 12) {
    return fallback
  }
  const visited = new Set<string>()
  const path: string[] = []
  function visit(id: string): ReviewIssue | undefined {
    if (visited.has(id)) {
      return
    }
    const from = path.at(-1) ?? id
    const task = tasks.find((item) => item.id === id)
    if (!task) {
      return block('missing-dependency', from, `${from} 依赖的 ${id} 不存在，请重新连线。`)
    }
    if (path.includes(id)) {
      const cycle = [...path.slice(path.indexOf(id)), id].toReversed()
      return block('cycle', id, `依赖形成环路 ${cycle.join(' → ')}，请移除其中一条连线。`)
    }
    path.push(id)
    for (const dep of task.dependsOn) {
      const issue = visit(dep)
      if (issue) {
        return issue
      }
    }
    path.pop()
    visited.add(id)
    return undefined
  }
  for (const { id } of tasks) {
    const issue = visit(id)
    if (issue) {
      return issue
    }
  }
  const review = tasks.find((task) => task.role === 'review')
  if (review) {
    const included = prerequisites(tasks, review.id)
    const missed = tasks.find((task) => !included.has(task.id))
    if (missed) {
      return block('outside-review', missed.id, `${missed.id} 未纳入终审 ${review.id}。`)
    }
  }
  return fallback
}

function reviewPbi(pbi: Pbi, input: string, source: WorkflowInput['source']): ReviewIssue[] {
  if (!validInput(input)) {
    return [block('invalid-input', 'pbi', '请使用不超过 64 KiB 的 UTF-8 需求文本。')]
  }
  if (source === 'demo' && input !== DEMO_PBI) {
    return [block('source-conflict', 'pbi', '演示版仅使用内置 PBI-042。自定义输入请选择通用版。')]
  }
  const issues: ReviewIssue[] = []
  if (!pbi.feature) {
    issues.push(block('missing-feature', 'pbi', '请填写功能，例如 Feature: 订单筛选。'))
  }
  const ids = new Set<string>()
  for (const { id, text } of pbi.criteria) {
    if (ids.has(id)) {
      issues.push(
        block('duplicate-ac', 'pbi', `${id} 编号重复，请分行使用 AC1、AC2 等唯一编号。`, id)
      )
    }
    if (!text) {
      issues.push(block('empty-ac', 'pbi', `${id} 缺少内容，例如 AC1: 默认显示全部订单。`, id))
    }
    ids.add(id)
  }
  if (!ids.size) {
    issues.push(block('missing-ac', 'pbi', '请分行填写验收条件，例如 AC1: 默认显示全部订单。'))
  }
  return issues
}

function reviewCoverage(pbi: Pbi, coverage: Coverage[], tasks: Tasks): ReviewIssue[] {
  const issues: ReviewIssue[] = []
  const tests = new Map(
    tasks.filter((t) => t.role === 'test').map((t) => [t.id, prerequisites(tasks, t.id)])
  )
  const criteria = new Map(pbi.criteria.map(({ id, text }) => [id, text]))
  const covered = new Set<string>()
  for (const { acId, taskId, testId, plan, exception } of coverage) {
    if (
      !criteria.has(acId) ||
      !tests.get(testId)?.has(taskId) ||
      !tasks.some((t) => t.id === taskId && t.role === 'implement')
    ) {
      issues.push(
        block(
          'invalid-mapping',
          tests.has(testId) ? testId : 'test',
          `请核对 ${acId} → ${taskId} → ${testId} 的任务和测试依赖。`,
          acId
        )
      )
    } else if (plan.trim() || exception?.trim()) {
      covered.add(acId)
    }
  }
  for (const [id, text] of criteria) {
    if (!covered.has(id)) {
      issues.push(
        block(
          'missing-test',
          coverage.find((c) => c.acId === id)?.testId ?? 'test',
          `${id} 缺少测试计划。请补充「${text}」的用例或记录人工例外。`,
          id
        )
      )
    }
  }
  return issues
}

function mappedManifest(draft: HarnessManifest, coverage: Coverage[]) {
  const tasks = draft.tasks.map((task) => {
    const rows = coverage.filter((row) => row.testId === task.id)
    if (!rows.length) {
      return task
    }
    const plans = rows.map(
      ({ acId, taskId, plan, exception }) =>
        `${acId} (${taskId}) ${plan.trim() || `人工例外 ${exception?.trim()}`}`
    )
    return { ...task, spec: [task.spec, '计划测试（待实际验证）', ...plans].join('\n') }
  })
  return parseHarness(JSON.stringify({ ...draft, tasks }), 'json')
}

export function previewWorkflow({
  manifest,
  input,
  source,
  coverage,
  designApproved
}: WorkflowInput) {
  const draft = structuredClone(manifest)
  const pbi = parsePbi(input)
  const issues: ReviewIssue[] = []
  let validated: HarnessManifest | null = null
  let order: string[] = []
  try {
    validated = parseHarness(JSON.stringify(draft), 'json')
    order = workflowPreview(validated).order
  } catch (error) {
    issues.push(diagnose(draft.tasks, error))
  }
  if (coverage === undefined) {
    issues.push({
      code: 'unassessed',
      severity: 'info',
      target: draft.tasks[0]?.id ?? 'pbi',
      message: '历史流程没有映射表，尚未评估覆盖。'
    })
  } else {
    issues.push(...reviewPbi(pbi, input, source))
    if (validated) {
      if (!prerequisites(validated.tasks, 'develop').has('design')) {
        issues.push(block('missing-design', 'develop', '请确保开发阶段依赖设计阶段。'))
      }
      if (!issues.length) {
        issues.push(...reviewCoverage(pbi, coverage, validated.tasks))
      }
      if (!issues.length) {
        try {
          validated = mappedManifest(validated, coverage)
        } catch (error) {
          issues.push({ ...diagnose(draft.tasks, error), target: 'test' })
        }
      }
    }
    if (!designApproved) {
      issues.push({
        code: 'design-approval',
        severity: 'wait',
        target: 'develop',
        message: '开发前等待人工批准设计，可预演或执行前置阶段。'
      })
    }
    issues.push({
      code: 'pending-spec',
      severity: 'info',
      target: 'init',
      message: 'spec.json 后续确认。审批由人工检查，启动额度不代表批准。'
    })
  }
  const stageIds = order.length ? order : draft.tasks.map((task) => task.id)
  return {
    effect: 'preview' as const,
    workersStarted: 0 as const,
    ruleVersion: 1 as const,
    executionConditions: [
      '面板启动需要已打包的个人版、已认证的本地协调器和原生确认。',
      '首次启动使用专用空 Run 和本地次级工作树。重新连接时核对原绑定与执行记录。',
      ...(coverage
        ? ['核对 PBI.md 与本次输入快照，发现已有不同内容时停止。逐步调度，人工检查审批。']
        : []),
      '核对计划、目标工作树、规则版本和模型。内容变更后重新审查并绑定，无法核实时仅预演。'
    ],
    source,
    input,
    pbi,
    coverage: structuredClone(coverage),
    draft,
    manifest: issues.some((issue) => issue.severity === 'block') ? null : validated,
    order,
    stages: stageIds.map((id) => describeStage(id, coverage !== undefined)),
    issues
  }
}

export type WorkflowPreview = ReturnType<typeof previewWorkflow>
