import { MAX_HARNESS_BYTES } from '../manifest'

export const DEMO_PBI = `Feature: PBI-042 订单筛选
用户故事: 作为订单管理员，我希望按状态筛选订单，以便处理待发货订单。
AC1: 默认显示全部可见订单
AC2: 筛选待发货并回到首页
AC3: 无匹配时清空旧列表并显示空态
AC4: 清除筛选后恢复全部可见订单并回到首页
限制: 仅使用专用示例工程，不改变可见范围
期望结果: 列表和分页与筛选条件一致`

export type Pbi = {
  feature: string
  story: string
  constraints: string
  expected: string
  criteria: { id: string; text: string }[]
}

export type Coverage = {
  acId: string
  taskId: string
  testId: string
  plan: string
  exception?: string
}

const headings = {
  feature: /^(?:feature|功能|特性|機能)/i,
  story: /^(?:(?:user\s*)?story|用户故事|ユーザーストーリー)/i,
  constraints: /^(?:constraints?|限制|约束|制約)/i,
  expected: /^(?:expected(?:\s+(?:results?|outcomes?))?|期望结果|预期结果|期待結果)/i,
  criteria: /^(?:acceptance criteria|验收条件|验收标准|受け入れ条件)/i
}

export function validInput(text: string) {
  return (
    text.isWellFormed() &&
    !text.includes('\0') &&
    new TextEncoder().encode(text).length <= MAX_HARNESS_BYTES
  )
}

export function parsePbi(text: string): Pbi {
  const pbi: Pbi = { feature: '', story: '', constraints: '', expected: '', criteria: [] }
  if (!validInput(text)) {
    return pbi
  }
  let section: keyof Pbi | undefined
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw
      .trim()
      .replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/, '')
      .replace(/^\[[xX ]\]\s+/, '')
      .replace(/\*\*/g, '')
    if (!line) {
      continue
    }
    const criterion = /^AC[\s#-]*(\d+)(?=$|[\s:：.)、-])[\s:：.)、-]*(.*)$/i.exec(line)
    if (criterion) {
      const id = `AC${criterion[1].replace(/^0+(?=\d)/, '')}`
      pbi.criteria.push({ id, text: criterion[2] })
      section = 'criteria'
      continue
    }
    let value = line
    for (const key of Object.keys(headings) as (keyof Pbi)[]) {
      const name = headings[key].exec(line)?.[0]
      if (name && /^[\s:：-]|^$/.test(line.slice(name.length))) {
        section = key
        value = line.slice(name.length).replace(/^[\s:：-]+/, '')
        break
      }
    }
    if (!value || !section) {
      continue
    }
    if (section === 'criteria') {
      const last = pbi.criteria.at(-1)
      if (last) {
        last.text = last.text ? `${last.text}\n${value}` : value
      }
    } else {
      pbi[section] = pbi[section] ? `${pbi[section]}\n${value}` : value
    }
  }
  return pbi
}

export function initialCoverage(pbi: Pbi, demo: boolean): Coverage[] {
  return pbi.criteria.map(({ id, text }) => ({
    acId: id,
    taskId: 'develop',
    testId: 'test',
    plan: demo && id !== 'AC3' ? `验证${text}` : ''
  }))
}
