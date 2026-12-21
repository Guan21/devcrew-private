import { parseGitHubIssueOrPRLink } from './github/links'
import { parseGitLabIssueOrMRLink } from './new-workspace/gitlab-links'
import type { ReviewItem } from './review-queue-types'

export function getSafeReviewTargetUrl(
  subject: Pick<ReviewItem['subject'], 'id' | 'provider' | 'url'>
): string | null {
  const { id, provider, url } = subject
  if (!url || !/^[1-9]\d*$/.test(id)) {
    return null
  }
  try {
    const parsed = new URL(url)
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password
    ) {
      return null
    }
    const target = parsed.toString()
    if (provider === 'github') {
      const link = parseGitHubIssueOrPRLink(target)
      return link?.type === 'pr' && String(link.number) === id ? target : null
    }
    if (provider === 'gitlab') {
      const link = parseGitLabIssueOrMRLink(target)
      return link?.type === 'mr' && String(link.number) === id ? target : null
    }
    const kind =
      provider === 'bitbucket'
        ? 'pull-requests'
        : provider === 'azure-devops'
          ? 'pullrequest'
          : provider === 'gitea'
            ? 'pulls'
            : null
    return kind && parsed.pathname.replace(/\/+$/, '').endsWith(`/${kind}/${id}`) ? target : null
  } catch {
    return null
  }
}
