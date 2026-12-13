import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { publicSummary } from './public-summary.mjs'

const secret = 'do-not-publish'
const hash = 'a'.repeat(64)
const commit = 'b'.repeat(40)
const verified = {
  status: 'PASS',
  operationHash: hash,
  ownedChildExited: true,
  descendantExitClaimed: false,
  reason: secret,
  operationState: secret
}

function fixture() {
  return {
    status: 'PASS_WITH_GAPS',
    platform: 'windows-x64',
    harnessSha: commit,
    runId: '1',
    runAttempt: '2',
    productSha: commit,
    productTree: commit,
    productRun: '3',
    artifactId: '4',
    expectedDigest: hash,
    installer: { sha256: hash, product: { appAsarSha256: hash }, file: secret },
    artifact: 'PASS',
    installation: 'PASS',
    installedSource: 'PASS',
    installedNativeComponent: 'PASS',
    provider: 'PASS_REAL_LOCAL_MODEL',
    nativeUiHelper: 'PASS_COMPILED_ONLY',
    normalUiAcceptance: 'PASS_WITH_GAPS',
    providerReceipt: { environment: { CODEX_HOME: secret } },
    failures: [{ error: secret }],
    ui: {
      resultSha256: hash,
      savedResultText: secret,
      nativeWindowsOnFailure: [secret],
      stages: [
        ...readFileSync(new URL('../acceptance-ui.mjs', import.meta.url), 'utf8').matchAll(
          /await stage\('([^']+)'/g
        )
      ]
        .map(([, name]) => ({ name, status: 'PASS', error: secret }))
        .concat({ name: secret, status: 'PASS', error: secret }),
      additionalScenarios: {
        runningCancellation: { ...verified, operationHash: 'c'.repeat(64) },
        providerFailureCleanup: verified,
        lateResultIsolation: { status: 'NOT_RUN', reason: secret },
        [secret]: { status: 'PASS' }
      }
    }
  }
}

test('public receipt preserves immutable identities and explicit limits without private data', () => {
  for (const platform of ['windows-x64', 'macos-arm64', 'macos-x64']) {
    const summary = publicSummary({ ...fixture(), platform })
    assert.doesNotMatch(JSON.stringify(summary), /do-not-publish/)
    assert.equal(summary.platform, platform)
    assert.equal(summary.productTree, commit)
    assert.equal(summary.harnessSha, commit)
    assert.equal(summary.artifactSha256, hash)
    assert.equal(summary.installerSha256, hash)
    assert.equal(summary.appAsarSha256, hash)
    assert.equal(summary.status, 'PASS_WITH_GAPS')
    assert.equal(summary.additionalScenarios.runningCancellation.ownedChildExited, true)
    assert.equal(summary.additionalScenarios.providerFailureCleanup.operationHash, hash)
    assert.equal(summary.additionalScenarios.lateResultIsolation.status, 'NOT_RUN')
    assert.equal(summary.reopenedHashMatched, true)
    assert.equal(summary.descendantExitClaimed, false)
  }
})

test('incomplete identities, stale operation reuse and missing exit evidence block an apparent pass', () => {
  const missing = fixture()
  missing.productSha = secret
  assert.equal(publicSummary(missing).status, 'BLOCKED')
  const stale = fixture()
  stale.ui.additionalScenarios.runningCancellation.operationHash = hash
  assert.equal(publicSummary(stale).status, 'BLOCKED')
  const absent = fixture()
  absent.ui.additionalScenarios.runningCancellation.ownedChildExited = false
  assert.equal(publicSummary(absent).status, 'BLOCKED')
  const rejected = fixture()
  rejected.ui.stages[0].status = 'NOT_RUN'
  assert.equal(publicSummary(rejected).status, 'BLOCKED')
})

test('failed artifact verification withholds even well-formed identities and downstream checks', () => {
  const report = fixture()
  report.status = report.artifact = 'BLOCKED'
  report.ui = undefined
  report.installation = report.normalUiAcceptance = 'NOT_RUN'
  const summary = publicSummary(report)
  assert.equal(summary.status, 'BLOCKED')
  assert.equal(summary.artifactId, null)
  assert.equal(summary.productSha, null)
  assert.equal(summary.artifactSha256, null)
  assert.equal(summary.installation, 'NOT_RUN')
  assert.equal(summary.additionalScenarios.runningCancellation.status, 'NOT_RUN')
  assert.equal(summary.stages['installed-launch'], 'NOT_RUN')
})

test('untrusted strings and coercible arrays cannot enter status, identity or operation fields', () => {
  const report = fixture()
  report.status = 'FAIL'
  report.productSha = [commit]
  report.runId = report.platform = report.nativeUiHelper = report.installer.sha256 = secret
  report.ui.stages.find((stage) => stage.name === 'reauthorize-and-reopen-saved-history').status =
    secret
  report.ui.additionalScenarios.runningCancellation = { ...verified, operationHash: secret }
  report.ui.additionalScenarios.providerFailureCleanup = { status: 'FAIL', reason: secret }
  const summary = publicSummary(report)
  assert.doesNotMatch(JSON.stringify(summary), /do-not-publish/)
  assert.equal(summary.productSha, null)
  assert.equal(summary.status, 'FAIL')
  assert.equal(summary.additionalScenarios.runningCancellation.status, 'BLOCKED')
  assert.equal(summary.additionalScenarios.providerFailureCleanup.status, 'FAIL')
  assert.equal(summary.reopenedHashMatched, false)
})

test('both workflows upload exactly one summary and keep driver diagnostics off stdout', () => {
  const read = (name) =>
    readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const workflow = read('../.github/workflows/devcrew-desktop-installers.yml')
  assert.equal(read('devcrew-desktop-installers.yml'), workflow)
  assert.equal(workflow.match(/uses: actions\/upload-artifact@/g)?.length, 1)
  assert.match(workflow, /if: always\(\)\n +uses: actions\/upload-artifact@/)
  assert.ok(
    workflow.includes(
      'run: node acceptance-runner/runner-driver.mjs > "$RUNNER_TEMP/devcrew-driver.log" 2>&1\n'
    )
  )
  assert.doesNotMatch(workflow, /cat .*result\.json|\/evidence\/|\/provider\/|\/artifact\//)
  const path =
    '${{ runner.temp }}/devcrew-installed-ui-${{ github.run_id }}-${{ github.run_attempt }}/public-summary.json'
  assert.ok(workflow.includes(`          path: ${path}\n          if-no-files-found: error\n`))
  const driver = read('runner-driver.mjs')
  assert.match(driver, /const summary = publicSummary\(report\)/)
  assert.match(driver, /'public-summary\.json'\), JSON\.stringify\(summary,/)
  assert.match(driver, /finishAcceptanceDriver\(summary, uiSucceeded\(summary.status\) \? 0 : 1\)/)
})
