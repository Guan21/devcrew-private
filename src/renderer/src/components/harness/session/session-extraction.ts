import { translate } from '@/i18n/i18n'
import { sanitizeCrashReportString } from '../../../../../shared/crash-report-redaction'
import { parseHarness } from '../../../../../shared/harness/manifest'
import { studioManifest } from '../../../../../shared/harness/studio/workflow'

type Suggestion = {
  id: string
  taskId: string
  source: string
  change: string
}

// Only fixed prompts, line numbers and normalized criterion numbers may leave the extractor.
export function extractSuggestions(text: string): Suggestion[] {
  const lines = text.split(/\r\n?|\n/).map((line) => sanitizeCrashReportString(line, line.length))
  const suggestions: Suggestion[] = []
  function suggest(id: string, taskId: string, index: number, label: string, change: string) {
    if (index === -1) {
      return
    }
    const ac = /^[\s*#-]*AC[- ]?([1-9]\d{0,2})(?![\w-])/i.exec(lines[index])
    const line = translate('harness.session.line', 'Line {{number}}', { number: index + 1 })
    const source = [line, ac && `AC${ac[1]}`, label].filter(Boolean).join(' · ')
    suggestions.push({ id, taskId, source, change })
  }
  suggest(
    'environment',
    'init',
    lines.findIndex((s) =>
      /ENOENT|EACCES|command not found|missing dependency|环境错误|依赖缺失|权限不足/i.test(s)
    ),
    translate('harness.session.environment', 'Environment error'),
    translate(
      'harness.session.checkTools',
      'Check required tools, versions and permissions first. Pause if a prerequisite is missing.'
    )
  )
  suggest(
    'changed',
    'requirements',
    lines.findIndex((s) =>
      /requirements? (changed|updated)|scope change|需求变更|需求调整|仕様変更/i.test(s)
    ),
    translate('harness.session.changed', 'Requirements change'),
    translate(
      'harness.session.refresh',
      'Compare the current criteria with the previous draft. Request new human approval for any design change.'
    )
  )
  suggest(
    'implemented',
    'develop',
    lines.findIndex((s) => /implemented|patch applied|完成开发|已实现|実装完了/i.test(s)),
    translate('harness.session.implemented', 'Implementation mentioned'),
    translate(
      'harness.session.record',
      'Record the files changed for each task and identify the exact candidate for independent testing.'
    )
  )
  let retries = 0
  suggest(
    'retries',
    'develop',
    lines.findIndex((s) => /retry|retried|重试|再試行/i.test(s) && ++retries === 2),
    translate('harness.session.retries', 'Repeated retries'),
    translate(
      'harness.session.bound',
      'After one unsuccessful repair, pause for human review. Record the failure and request a new hypothesis.'
    )
  )
  suggest(
    'empty',
    'test',
    lines.findIndex((s) => /empty state|no matches|无匹配|空态|空结果|該当なし/i.test(s)),
    translate('harness.session.empty', 'Empty results'),
    translate(
      'harness.session.clear',
      'Test a query with no matches after a successful search. Verify that stale results clear and the empty state appears.'
    )
  )
  // Preserve line numbers while excluding zero counts and negated outcomes.
  const results = lines.map((s) =>
    s.replace(
      /\b(?:0|no)\s+(?:tests?\s+(?:passed|failed)|failing tests?)\b|(?:未发现|没有|未)测试(?:通过|失败)/gi,
      ''
    )
  )
  const failure = results.findIndex((s) =>
    /\b(?:tests? failed|failing tests?)\b|测试失败|テスト失敗/i.test(s)
  )
  const tested = results.findIndex((s) => /\btests? passed\b|测试通过|テスト成功/i.test(s))
  if (failure !== -1) {
    suggest(
      'failed',
      'test',
      failure,
      translate('harness.session.failure', 'Test failure mentioned'),
      translate(
        'harness.session.reproduce',
        'Reproduce the failing case and retain the failure before retesting the new candidate.'
      )
    )
  } else if (tested !== -1) {
    suggest(
      'tested',
      'test',
      tested,
      translate('harness.session.tested', 'Past test result mentioned'),
      translate(
        'harness.session.retest',
        'Repeat the tests on the new candidate. Record the command, exit code and observed results for each criterion.'
      )
    )
  } else {
    suggestions.push({
      id: 'unverified',
      taskId: 'test',
      source: translate(
        'harness.session.unknown',
        'Needs confirmation · no recognized test result'
      ),
      change: translate(
        'harness.session.collect',
        'Obtain independent test output and an exit code for this candidate. Keep missing evidence unverified.'
      )
    })
  }
  suggest(
    'reviewed',
    'review',
    lines.findIndex((s) =>
      /reviewed candidate|review complete|完成评审|复核完成|レビュー完了/i.test(s)
    ),
    translate('harness.session.reviewed', 'Past review mentioned'),
    translate(
      'harness.session.verify',
      'Compare the final candidate with the tested version. Request separate human acceptance for this run.'
    )
  )
  return suggestions
}

export function sessionManifest(accepted: Suggestion[]) {
  const manifest = studioManifest()
  manifest.name = translate('harness.session.name', 'Session draft')
  for (const item of accepted) {
    const target = manifest.tasks.find((task) => task.id === item.taskId)
    if (target) {
      target.spec += `\n[${item.source}] ${item.change}`
    }
  }
  return parseHarness(JSON.stringify(manifest))
}
