const stages = [
  'installed-launch',
  'normal-onboarding-and-blank-default',
  'native-folder-registration',
  'normal-workspace-activation',
  'project-map-local-selection',
  'native-project-authorization',
  'native-task-confirmation',
  'cancel-prepared-before-submit',
  'installed-execute-and-saved-result',
  'close-and-reopen-installed-app',
  'reauthorize-and-reopen-saved-history',
  'normal-ui-revocation',
  'cancel-observed-running-task',
  'real-provider-outage-cleanup'
]
const platforms = ['windows-x64', 'macos-x64', 'macos-arm64']
const outcomes = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN']
const status = (value, extra) =>
  outcomes.includes(value) || (extra && value === extra) ? value : 'BLOCKED'
const match = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null)
const sha = (value) => match(value, /^[a-f0-9]{40}$/)
const digest = (value) => match(value, /^[a-f0-9]{64}$/)
const id = (value) => match(value, /^[1-9][0-9]{0,19}$/)

function operation(check) {
  const result = status(check?.status ?? 'NOT_RUN')
  if (result !== 'PASS') {
    return { status: result }
  }
  const operationHash = digest(check.operationHash)
  return operationHash && check.ownedChildExited === true && check.descendantExitClaimed === false
    ? { status: 'PASS', operationHash, ownedChildExited: true }
    : { status: 'BLOCKED' }
}

// The renderer, provider, command output and exception messages can all contain private data.
export function publicSummary(report) {
  const ui = report.ui
  const checks = ui?.additionalScenarios
  const observed = Array.isArray(ui?.stages) ? ui.stages : []
  const stageResults = Object.fromEntries(
    stages.map((name) => [
      name,
      status(observed.find((s) => s?.name === name)?.status ?? 'NOT_RUN')
    ])
  )
  const verified = report.artifact === 'PASS'
  const summary = {
    schemaVersion: 1,
    platform: platforms.includes(report.platform) ? report.platform : null,
    harnessSha: sha(report.harnessSha),
    runId: id(report.runId),
    runAttempt: id(report.runAttempt),
    productSha: verified ? sha(report.productSha) : null,
    productTree: verified ? sha(report.productTree) : null,
    productRun: verified ? id(report.productRun) : null,
    artifactId: verified ? id(report.artifactId) : null,
    artifactSha256: verified ? digest(report.expectedDigest) : null,
    installerSha256: verified ? digest(report.installer?.sha256) : null,
    appAsarSha256: verified ? digest(report.installer?.product?.appAsarSha256) : null,
    status: status(report.status, 'PASS_WITH_GAPS'),
    artifact: status(report.artifact),
    installation: status(report.installation),
    installedSource: status(report.installedSource),
    installedNativeComponent: status(report.installedNativeComponent),
    provider: status(report.provider, 'PASS_REAL_LOCAL_MODEL'),
    nativeUiHelper: status(report.nativeUiHelper, 'PASS_COMPILED_ONLY'),
    normalUiAcceptance: status(report.normalUiAcceptance, 'PASS_WITH_GAPS'),
    stages: stageResults,
    reopenedHashMatched:
      stageResults['reauthorize-and-reopen-saved-history'] === 'PASS' && !!digest(ui?.resultSha256),
    additionalScenarios: {
      runningCancellation: operation(checks?.runningCancellation),
      providerFailureCleanup: operation(checks?.providerFailureCleanup),
      lateResultIsolation: { status: status(checks?.lateResultIsolation?.status ?? 'NOT_RUN') }
    },
    descendantExitClaimed: false
  }
  if (['PASS', 'PASS_WITH_GAPS'].includes(summary.status)) {
    const complete =
      verified &&
      summary.platform &&
      summary.harnessSha &&
      summary.runId &&
      summary.runAttempt &&
      summary.productSha &&
      summary.productTree &&
      summary.productRun &&
      summary.artifactId &&
      summary.artifactSha256 &&
      summary.installerSha256 &&
      summary.appAsarSha256 &&
      summary.installation === 'PASS' &&
      summary.installedSource === 'PASS' &&
      summary.installedNativeComponent === 'PASS' &&
      summary.normalUiAcceptance === summary.status &&
      summary.provider === 'PASS_REAL_LOCAL_MODEL' &&
      summary.nativeUiHelper === 'PASS_COMPILED_ONLY' &&
      summary.reopenedHashMatched &&
      Object.values(stageResults).every((value) => value === 'PASS') &&
      summary.additionalScenarios.runningCancellation.status === 'PASS' &&
      summary.additionalScenarios.providerFailureCleanup.status === 'PASS' &&
      summary.additionalScenarios.runningCancellation.operationHash !==
        summary.additionalScenarios.providerFailureCleanup.operationHash &&
      summary.additionalScenarios.lateResultIsolation.status ===
        (summary.status === 'PASS' ? 'PASS' : 'NOT_RUN')
    if (!complete) {
      summary.status = 'BLOCKED'
    }
  }
  return summary
}
