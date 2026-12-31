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

function uncertain(line: string) {
  return /[?？]|如果|假如|若|是否|未确认|待确认|目标|计划|要求|期望|预计|预期|可能|尚未|还没|没有证据|无证据|并未|未完成|不要|未实现|未通过|未验证|通过后|失败后|通过再|通过才|通过则|尚无|不确定|\b(?:if|unless|whether|should|would|could|might|maybe|when|until|once|goal|target|expect(?:ed)?|plan(?:ned)?|pending|assuming|unconfirmed|unverified|not|never|no evidence|without evidence)\b/i.test(
    line
  )
}

function testResults(lines: string[]) {
  let failure = -1
  let tested = -1
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(
      /\b(?:0|no)\s+(?:tests?\s+(?:passed|failed)|failing tests?)\b|(?:未发现|没有|未)测试(?:通过|失败)/gi,
      ''
    )
    if (
      /未(?:实际)?(?:运行|执行|进行)(?:任何)?测试|测试未(?:运行|执行)|\b(?:no tests? (?:were )?run|tests? (?:were )?(?:not|never) (?:run|executed))\b/i.test(
        line
      )
    ) {
      tested = -1
      continue
    }
    if (uncertain(line)) {
      continue
    }
    if (/\b(?:tests? failed|failing tests?)\b|测试失败|テスト失敗/i.test(line)) {
      if (failure === -1) {
        failure = index
      }
      tested = -1
      continue
    }
    if (
      /(?:退出码|exit(?: code)?)\s*[:=：]?\s*-?[1-9]|未(?:实际)?(?:运行|执行)|没有(?:运行|执行)|\b(?:didn't|weren't|wasn't)\b/i.test(
        line
      )
    ) {
      continue
    }
    // Require a result statement. A prompt or an arbitrary mention is not a test report.
    if (
      /^\s*(?:[-*#]\s*)?(?:AC[- ]?\d+\s*[:：]\s*)?(?:(?:rerun|retest|result|复测|重测|结果)\s*[:：]\s*)?(?:(?:(?:all|\d+|unit|integration|independent|automated)\s+){0,3}tests? passed\b|(?:最后|最终)?(?:所有|全部)?(?:独立|单元|集成|自动化)?测试(?:全部)?通过(?=$|[\s，。；：、,.!:！;])|テスト成功)/i.test(
        line
      )
    ) {
      tested = index
    }
  }
  return { failure, tested }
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
    lines.findIndex(
      (s) =>
        !uncertain(s) &&
        /requirements? (changed|updated)|(?:updated|changed) requirements?|scope change|需求变更|变更需求|需求调整|调整需求|仕様変更/i.test(
          s
        )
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
    lines.findIndex(
      (s) =>
        !uncertain(s) &&
        /\bimplemented\b|implementation completed?|patch applied|完成开发|已实现|(?:实现|开发)已?完成|^开发[:：]\s*修改|実装完了/i.test(
          s
        )
    ),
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
  const { failure, tested } = testResults(lines)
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
  }
  if (tested !== -1) {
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
  } else if (failure === -1) {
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
    lines.findIndex(
      (s) =>
        !uncertain(s) &&
        /reviewed candidate|review completed?|完成评审|(?:复核|评审|审查)已?完成|レビュー完了/i.test(
          s
        )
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
