import { z } from 'zod'
import { harnessLimits, parseHarness, type HarnessManifest } from './manifest'

const provider = z.enum(['codex', 'claude'])
const field = (limit: number) => z.string().max(limit).regex(/\S/u)
const answers = z.strictObject({
  goal: field(2000),
  acceptance: field(1000),
  agent: provider,
  reviewer: provider.optional(),
  limits: harnessLimits.optional(),
  constraints: field(600).optional()
})

export function buildHarness(input: z.infer<typeof answers>): HarnessManifest {
  const parsed = answers.safeParse(input)
  if (!parsed.success) {
    const key = parsed.error.issues[0]?.path[0]
    throw new Error(key ? `Invalid harness answer for ${String(key)}` : 'Invalid harness answers')
  }
  const { goal, acceptance, constraints, agent, reviewer = agent } = parsed.data
  const zh = /\p{Script=Han}/u.test(goal + acceptance + (constraints ?? ''))
  const context = [zh ? '目标' : 'Goal', goal, zh ? '验收条件' : 'Acceptance criteria', acceptance]
  if (constraints) {
    context.push(zh ? '限制' : 'Constraints', constraints)
  }
  const directions = zh
    ? {
        implement: '只实现目标范围内的变更，记录修改文件、候选版本和未解决的问题。',
        test: '根据验收条件独立推导预期结果。验证候选版本的正常与失败场景，记录复现步骤、实际结果和未测项。不要修改实现。',
        review:
          '只读复核同一候选版本，独立核对验收条件和测试证据。列出缺陷、风险和未验证项，给出验收建议。'
      }
    : {
        implement:
          'Implement only the requested change. Record affected files, the exact candidate and open issues.',
        test: 'Derive expectations independently from the criteria. Check success and failure cases on that candidate without editing the implementation. Record steps, observations and skipped checks.',
        review:
          'Perform a read-only review of the same candidate. Independently check the criteria and evidence. List defects, risks and unverified cases before recommending acceptance.'
      }

  const roles = ['implement', 'test', 'review'] as const
  const plan: HarnessManifest = {
    version: 1,
    name: zh ? '开发、验证与复核' : 'Implementation, testing and review',
    goal,
    ...(parsed.data.limits ? { limits: parsed.data.limits } : {}),
    tasks: roles.map((role, index) => ({
      id: role,
      role,
      agent: role === 'review' ? reviewer : agent,
      spec: [...context, directions[role]].join('\n'),
      dependsOn: index === 0 ? [] : [roles[index - 1]]
    }))
  }
  return parseHarness(JSON.stringify(plan))
}
