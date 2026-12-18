import { translate } from '@/i18n/i18n'
export function phaseLabels() {
  return {
    paused: translate('harness.reportPaused', 'Paused'),
    unverifiable: translate(
      'harness.liveUnverifiable',
      'Worker status unverified · scheduling stopped'
    ),
    ready: translate('harness.liveReady', 'Waiting for approval'),
    running: translate('harness.liveRunning', 'Supervising workers'),
    blocked: translate('harness.liveBlocked', 'Waiting for active workers'),
    resumable: translate('harness.liveResumable', 'Ready to resume'),
    completed: translate('harness.liveCompleted', 'Workers finished · verify results')
  }
}
export function taskLabels() {
  return {
    queued: translate('harness.taskQueued', 'Queued'),
    starting: translate('harness.taskStarting', 'Starting'),
    running: translate('harness.taskRunning', 'Running'),
    succeeded: translate('harness.taskDone', 'Completed'),
    unverifiable: translate('harness.taskUnverified', 'Unverified'),
    repair: translate('harness.reviewRepair', 'Repair requested'),
    pass: translate('harness.reviewPass', 'Review passed')
  }
}
