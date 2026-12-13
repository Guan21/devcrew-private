import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const fields = [
  'identity',
  'windows_pm',
  'mac_pm',
  'dependencies',
  'regression',
  'native',
  'types',
  'build',
  'package',
  'windows_signature',
  'manifest',
  'installation'
]
const sha = (value) => (typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null)
const hash = (value) => (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null)
const id = (value) => (typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) ? value : null)
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null)
const check = (value) =>
  value === 'PASS' ? 'PASS' : value === 'NOT_RUN' || value == null ? 'NOT_RUN' : 'FAIL'

function read(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function custody(data, os, arch) {
  if (data?.platform !== os || data.arch !== arch || !Array.isArray(data.checks)) {
    return null
  }
  const passed = data.checks.filter((row) => row?.status === 'PASS').length
  const skipped = data.checks.filter((row) => row?.status === 'NOT_RUN').length
  return { passed, skipped, failed: data.checks.length - passed - skipped }
}

async function installerDigest(dist, manifest, windows) {
  try {
    const files = readdirSync(dist, { withFileTypes: true }).filter(
      (file) => file.isFile() && file.name.endsWith(windows ? '.exe' : '.dmg')
    )
    if (files.length !== 1 || files[0].name !== manifest?.file) {
      return null
    }
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(join(dist, files[0].name))) {
      digest.update(chunk)
    }
    return digest.digest('hex')
  } catch {
    return null
  }
}

// Only fixed fields survive projection. Full native and UI reports stay on the disposable runner.
export function projectReceipt(env, data, os, arch) {
  const windows = os === 'win32'
  const runner = windows ? 'Windows' : 'macOS'
  const platform = windows ? 'windows-x64' : `macos-${arch}`
  const targetMatches =
    ['darwin', 'win32'].includes(os) &&
    ['x64', 'arm64'].includes(arch) &&
    (!windows || arch === 'x64') &&
    env.TARGET === platform &&
    env.RUNNER_OS === runner &&
    env.RUNNER_ARCH === arch.toUpperCase()
  const values = (env.STAGES ?? '').trim().split(/\s+/)
  const stages = Object.fromEntries(
    fields.map((key, i) => [
      key,
      values[i] === 'success' ? 'PASS' : values[i] === 'skipped' ? 'NOT_RUN' : 'FAIL'
    ])
  )
  const required = fields.filter((key) =>
    windows ? key !== 'mac_pm' : !key.startsWith('windows_')
  )
  const productSha = sha(env.ORCA_BUILD_COMMIT)
  const productTree = sha(env.PRODUCT_TREE)
  const harnessSha = sha(env.GITHUB_SHA)
  const runId = id(env.GITHUB_RUN_ID)
  const runAttempt = id(env.GITHUB_RUN_ATTEMPT)
  const { manifest, installed, electron, tests } = data
  const appAsarSha256 = hash(manifest?.product?.appAsarSha256)
  const installerSha256 = hash(manifest?.sha256)
  const matches = (product) =>
    product?.commit === productSha &&
    product?.tree === productTree &&
    product?.dirty === false &&
    product?.appAsarSha256 === appAsarSha256
  const packaged =
    stages.manifest === 'PASS' &&
    installerSha256 &&
    appAsarSha256 &&
    installerSha256 === data.digest &&
    manifest.commit === productSha &&
    manifest.tree === productTree &&
    manifest.platform === runner &&
    manifest.architecture === env.RUNNER_ARCH &&
    matches(manifest.product)
  const signature = manifest?.signature
  // Windows preserves the PowerShell property name. The macOS producer emits lowercase JSON.
  const reportedStatus = windows ? signature?.Status : signature?.status
  const conflicting =
    signature?.Status !== undefined &&
    signature?.status !== undefined &&
    signature.Status !== signature.status
  const signatureStatus =
    ['Valid', 'NotSigned', 'AdHoc', 'DeveloperID', 'UnsignedOrUnverified'].includes(
      reportedStatus
    ) && !conflicting
      ? reportedStatus
      : 'UNVERIFIED'
  const native = custody(data.native, os, arch)
  const installedNative = custody(data.installedNative, os, arch)
  const regression = {
    passed: count(tests?.numPassedTests),
    failed: count(tests?.numFailedTests),
    skipped: count(tests?.numPendingTests),
    total: count(tests?.numTotalTests)
  }
  const components = {
    installerEntry: check(installed?.installerEntry),
    installedSource: check(installed?.installedSource),
    installedNativeCustody: check(installed?.installedNativeCustody),
    applicationLaunch: check(
      installed?.applicationLaunch === 'PASS_COMPONENT_CHECKS'
        ? 'PASS'
        : installed?.applicationLaunch
    ),
    packagedMain: check(electron?.packagedMain),
    launch: check(electron?.launch),
    hiddenRenderer: check(electron?.hiddenRenderer),
    executionEntry: check(electron?.executionEntry),
    ungrantedRead: check(electron?.ungrantedRead)
  }
  const rootExit = electron?.shutdown === 'PASS_ROOT_EXIT' ? 'PASS_ROOT_EXIT' : 'UNVERIFIABLE'
  const failed =
    required.find((key) => stages[key] === 'FAIL') ?? required.find((key) => stages[key] !== 'PASS')
  let errorCategory = null
  if (
    !targetMatches ||
    !productSha ||
    !productTree ||
    !harnessSha ||
    !runId ||
    !runAttempt ||
    values.length !== fields.length
  ) {
    errorCategory = 'identity'
  } else if (failed) {
    errorCategory = failed
  } else if (!packaged || !matches(installed?.product)) {
    errorCategory = 'product_digest'
  } else if (
    windows
      ? !['Valid', 'NotSigned'].includes(signatureStatus)
      : !['AdHoc', 'DeveloperID'].includes(signatureStatus) ||
        signature?.verification?.exit !== 0 ||
        installed?.frameworkWithinInstalledBundle !== 'PASS'
  ) {
    errorCategory = 'platform_integrity'
  } else if (
    tests?.success !== true ||
    !regression.passed ||
    regression.failed !== 0 ||
    regression.skipped === null ||
    regression.total !== regression.passed + regression.skipped
  ) {
    errorCategory = 'regression_receipt'
  } else if (
    !native?.passed ||
    native.failed ||
    !installedNative?.passed ||
    installedNative.failed
  ) {
    errorCategory = 'native_receipt'
  } else if (
    Object.values(components).some((value) => value !== 'PASS') ||
    rootExit === 'UNVERIFIABLE'
  ) {
    errorCategory = 'installed_receipt'
  }
  return {
    schemaVersion: 1,
    platform: targetMatches ? platform : null,
    productSha,
    productTree,
    harnessSha,
    runId,
    runAttempt,
    status: errorCategory ? 'FAIL' : 'PASS_COMPONENTS_ONLY',
    errorCategory,
    stages,
    installerSha256: packaged ? installerSha256 : null,
    appAsarSha256: packaged ? appAsarSha256 : null,
    signatureStatus,
    notarization: 'NOT_RUN',
    regression,
    native,
    installedNative,
    components,
    rootExit,
    descendantExitClaimed: false,
    teamFunctionalAcceptance: 'NOT_RUN',
    releaseAcceptance: 'NOT_RUN'
  }
}

async function main() {
  const env = process.env
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
    !env.RUNNER_TEMP
  ) {
    throw new Error('Expected a disposable platform runner')
  }
  const dist = resolve('p', 'dist')
  const manifest = read(join(dist, 'installer-identity.json'))
  const summary = projectReceipt(
    env,
    {
      manifest,
      digest: await installerDigest(dist, manifest, process.platform === 'win32'),
      tests: read(join(env.RUNNER_TEMP, 'regression.json')),
      native: read(join(dist, 'native-custody', 'native-custody-results.json')),
      installedNative: read(join(dist, 'installed-native-custody', 'native-custody-results.json')),
      installed: read(join(dist, 'installed-component-results.json')),
      electron: read(join(dist, 'installed-electron', 'results.json'))
    },
    process.platform,
    process.arch
  )
  writeFileSync(join(env.RUNNER_TEMP, 'platform-receipt.json'), JSON.stringify(summary, null, 2), {
    flag: 'wx'
  })
  if (summary.errorCategory) {
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main()
}
