import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { desktopPlan, importWorkflow } from './desktop-plan'
import { buildHarness } from '../../../../shared/harness/builder'

const plan = {
  version: 1,
  name: '复核',
  goal: '核验导出',
  limits: { maxStarts: 1 },
  tasks: [
    { id: 'check', role: 'review', agent: 'claude', spec: 'Check', dependsOn: ['build'] },
    { id: 'build', role: 'implement', agent: 'codex', spec: 'Build', dependsOn: [] }
  ]
}
const json = JSON.stringify(plan)
it('previews CLI order and the exact canonical SHA-256 even when the input is reordered', async () => {
  const result = await desktopPlan(json)
  expect(result.order).toEqual(['build', 'check'])
  expect(result.digest).toBe(
    createHash('sha256').update(JSON.stringify(result.manifest)).digest('hex')
  )
  expect(result.budget?.maxStarts).toBe(1)
  expect((await desktopPlan(result.content)).digest).toBe(result.digest)
  expect((await desktopPlan(`\`\`\`devcrew-harness\n${json}\n\`\`\``)).digest).toBe(result.digest)
})
it('rejects malformed, oversized and unsupported file imports before preview', async () => {
  await expect(importWorkflow(new File([new Uint8Array([255])], 'bad.json'))).rejects.toThrow()
  await expect(importWorkflow(new File([json], 'bad.txt'))).rejects.toThrow()
  await expect(importWorkflow(new File(['中'.repeat(25000)], 'big.yml'))).rejects.toThrow()
  await expect(importWorkflow(new File(['version: 1'], 'not-json.json'))).rejects.toThrow()
  expect(JSON.parse(await importWorkflow(new File([json], 'plan.YAML')))).toEqual(plan)
})
it('accepts generated Chinese instructions without a Node buffer in the browser', async () => {
  const draft = buildHarness({ goal: '导出', acceptance: '验证空文件', agent: 'claude' })
  expect((await desktopPlan(JSON.stringify(draft))).order).toEqual(['implement', 'test', 'review'])
})
