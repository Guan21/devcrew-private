import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectReceipt } from './platform-receipt.mjs'

function receipt(os, arch, signature) {
  const windows = os === 'win32'
  const env = {
    TARGET: windows ? 'windows-x64' : `macos-${arch}`,
    RUNNER_OS: windows ? 'Windows' : 'macOS',
    RUNNER_ARCH: arch.toUpperCase(),
    ORCA_BUILD_COMMIT: 'a'.repeat(40),
    PRODUCT_TREE: 'b'.repeat(40),
    GITHUB_SHA: 'c'.repeat(40),
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    STAGES: Array(12).fill('success').join(' ')
  }
  const product = {
    commit: env.ORCA_BUILD_COMMIT,
    tree: env.PRODUCT_TREE,
    dirty: false,
    appAsarSha256: '1'.repeat(64)
  }
  const digest = 'd'.repeat(64)
  const native = { platform: os, arch, checks: [{ status: 'PASS' }] }
  return projectReceipt(
    env,
    {
      manifest: {
        ...product,
        product,
        sha256: digest,
        platform: env.RUNNER_OS,
        architecture: env.RUNNER_ARCH,
        signature
      },
      installed: {
        product,
        installerEntry: 'PASS',
        installedSource: 'PASS',
        installedNativeCustody: 'PASS',
        applicationLaunch: 'PASS_COMPONENT_CHECKS',
        frameworkWithinInstalledBundle: 'PASS'
      },
      digest,
      native,
      installedNative: native,
      tests: {
        success: true,
        numTotalTests: 2,
        numPassedTests: 1,
        numFailedTests: 0,
        numPendingTests: 1
      },
      electron: {
        packagedMain: 'PASS',
        launch: 'PASS',
        hiddenRenderer: 'PASS',
        executionEntry: 'PASS',
        ungrantedRead: 'PASS',
        shutdown: 'PASS_ROOT_EXIT'
      }
    },
    os,
    arch
  )
}
test('PowerShell uses Status and unsigned candidates can only pass components', () => {
  for (const Status of ['NotSigned', 'Valid']) {
    const r = receipt('win32', 'x64', { Status, StatusMessage: 'private' })
    assert.equal(r.signatureStatus, Status)
    assert.equal(r.status, 'PASS_COMPONENTS_ONLY')
    assert.equal(r.releaseAcceptance, 'NOT_RUN')
    assert.doesNotMatch(JSON.stringify(r), /private/)
  }
})
test('unrecognized or inconsistent signature fields cannot pass', () => {
  for (const s of [
    null,
    {},
    { status: 'Valid' },
    { Status: 'HashMismatch' },
    { Status: 'NotSigned', status: 'Valid' }
  ]) {
    assert.equal(receipt('win32', 'x64', s).errorCategory, 'platform_integrity')
  }
})
test('both Macs require the codesign verification result and a recognized identity', () => {
  for (const arch of ['x64', 'arm64']) {
    const signature = { status: 'AdHoc', verification: { exit: 0 } }
    assert.equal(receipt('darwin', arch, signature).status, 'PASS_COMPONENTS_ONLY')
    assert.equal(
      receipt('darwin', arch, { ...signature, verification: { exit: 1 } }).errorCategory,
      'platform_integrity'
    )
    assert.equal(
      receipt('darwin', arch, { ...signature, status: 'UnsignedOrUnverified' }).errorCategory,
      'platform_integrity'
    )
  }
})
