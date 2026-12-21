import { translate } from '@/i18n/i18n'
import type { DevelopmentEvent } from '../../../../shared/development-event-types'
import { getWorkspaceCleanupReviewStateLabel } from '../workspace-cleanup/workspace-cleanup-facet-labels'
import {
  providerLabel,
  prLabel,
  pullRequestCreatedSummary,
  pullRequestCreatedTitle
} from './project-pulse-item-copy'
import type { TimelineItemViewModel } from './project-pulse-types'

export function pulsePullRequest(
  event: Extract<DevelopmentEvent, { eventType: 'pull_request.created' }>
): Pick<TimelineItemViewModel, 'title' | 'status' | 'badges' | 'summary'> {
  const { payload } = event
  const badges = [providerLabel(payload.provider) ?? payload.provider]
  if (event.source !== 'hosted-review-cache' || payload.metadata?.observation !== true) {
    return {
      title: pullRequestCreatedTitle(payload.pullRequestId),
      summary: payload.title || pullRequestCreatedSummary(payload.provider),
      status: 'success',
      badges
    }
  }
  const summary = payload.title || badges[0]
  const { state, checksStatus, mergeable, reviewDecision } = payload.metadata
  if (state === 'open' || state === 'closed' || state === 'merged' || state === 'draft') {
    badges.push(getWorkspaceCleanupReviewStateLabel(state))
  }
  const title = `${prLabel(payload.pullRequestId)} · ${translate('auto.components.projectPulse.page.observed', 'Observed')}`
  if (state === 'merged' || state === 'closed') {
    return { title, summary, status: state === 'merged' ? 'success' : 'neutral', badges }
  }
  if (reviewDecision === 'CHANGES_REQUESTED') {
    badges.push(translate('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested'))
  } else if (reviewDecision === 'REVIEW_REQUIRED') {
    badges.push(translate('auto.components.github.pr.merge.state.1f8eb81c0e', 'Approval required'))
  } else if (reviewDecision === 'APPROVED') {
    badges.push(translate('auto.components.GitLabItemDialog.22511537d2', 'Approved'))
  }
  if (mergeable === 'CONFLICTING') {
    badges.push(
      translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.mergeConflicts',
        'Merge conflicts'
      )
    )
  }
  if (checksStatus === 'failure' || checksStatus === 'success' || checksStatus === 'pending') {
    badges.push(
      checksStatus === 'failure'
        ? translate(
            'auto.components.rightSidebar.parentPrChecks.rowSummary.checksFailing',
            'Checks failing'
          )
        : checksStatus === 'pending'
          ? translate(
              'auto.components.rightSidebar.parentPrChecks.rowSummary.checksPending',
              'Checks pending'
            )
          : translate(
              'auto.components.rightSidebar.parentPrChecks.rowSummary.checksPassing',
              'Checks passing'
            )
    )
  }
  const status =
    checksStatus === 'failure' ||
    mergeable === 'CONFLICTING' ||
    reviewDecision === 'CHANGES_REQUESTED'
      ? 'danger'
      : reviewDecision === 'REVIEW_REQUIRED' || checksStatus === 'pending'
        ? 'attention'
        : 'neutral'
  return { title, summary, status, badges }
}
