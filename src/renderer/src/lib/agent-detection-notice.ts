import type { LocalAgentDetectionIssue } from '@/store/slices/local-detected-agent-store-state'
import { translate } from '@/i18n/i18n'

export function agentDetectionNotice(issue: LocalAgentDetectionIssue | undefined) {
  if (issue === 'cached') {
    return translate(
      'auto.components.settings.AgentsPane.cachedDetection',
      'Refresh failed. Showing cached results. Check your shell and PATH, then refresh.'
    )
  }
  if (issue === 'partial') {
    return translate(
      'auto.components.settings.AgentsPane.partialDetection',
      'Shell probe failed. Some agents may be missing. Check your shell and refresh.'
    )
  }
  if (issue === 'failed') {
    return translate(
      'auto.components.settings.AgentsPane.localDetectionFailed',
      'Agent detection failed. Check your shell and PATH, then retry.'
    )
  }
  return translate(
    'auto.components.settings.AgentsPane.remoteDetectionFailed',
    'Couldn’t detect installed agents. Check the host connection and try again.'
  )
}
