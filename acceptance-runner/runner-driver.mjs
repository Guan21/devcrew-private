import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, createWriteStream, copyFileSync, mkdirSync, readFileSync,
  readdirSync, symlinkSync, writeFileSync, openSync, closeSync, cpSync, existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { finishAcceptanceDriver } from './bounded-operations.mjs'
import { uiSucceeded } from './installed-scenarios.mjs'

const windows = process.platform === 'win32'
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    !['win32', 'darwin'].includes(process.platform) ||
    !['X64', 'ARM64'].includes(process.env.RUNNER_ARCH) || process.env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private') {
  throw new Error('Acceptance is limited to the authorized disposable GitHub-hosted desktop runner')
}
const platform = windows ? 'windows-x64' : `macos-${process.arch}`
const python = windows ? 'python' : 'python3'
const checkout = resolve(import.meta.dirname, '..')
const temp = process.env.RUNNER_TEMP
if (!temp || !isAbsolute(temp)) { throw new Error('RUNNER_TEMP is required') }
const root = join(temp, `devcrew-installed-ui-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`)
mkdirSync(root)
const output = join(root, 'evidence')
mkdirSync(output)
if (process.env.GITHUB_ENV) { writeFileSync(process.env.GITHUB_ENV, `ACCEPTANCE_EVIDENCE_ROOT=${root}\n`, { flag: 'a' }) }
const productSha = process.env.INPUT_PRODUCT_SHA
const productRun = process.env.INPUT_PRODUCT_RUN
const artifactId = process.env.INPUT_ARTIFACT_ID
const expectedDigest = (process.env.INPUT_ARTIFACT_DIGEST ?? '').replace(/^sha256:/, '').toLowerCase()
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim()
const report = { productSha, productRun, artifactId, expectedDigest, harnessSha: git('rev-parse', 'HEAD'),
  startedAt: new Date().toISOString(), artifact: 'NOT_RUN', installation: 'NOT_RUN',
  installedSource: 'NOT_RUN', installedNativeComponent: 'NOT_RUN', provider: 'NOT_RUN',
  nativeUiHelper: 'NOT_RUN', normalUiAcceptance: 'NOT_RUN', status: 'RUNNING', failures: [] }
const save = () => writeFileSync(join(output, 'acceptance-summary.json'), JSON.stringify(report, null, 2))
save()
let commandIndex = 0
const run = (command, args, options = {}) => {
  const prefix = `command-${String(++commandIndex).padStart(2, '0')}`
  const stdout = openSync(join(output, `${prefix}.stdout.log`), 'wx')
  const stderr = openSync(join(output, `${prefix}.stderr.log`), 'wx')
  writeFileSync(join(output, `${prefix}.json`), JSON.stringify({ command, args, cwd: options.cwd ?? checkout }, null, 2))
  try { return execFileSync(command, args, { cwd: checkout, stdio: ['ignore', stdout, stderr], windowsHide: true, ...options }) }
  finally { closeSync(stdout); closeSync(stderr) }
}
const token = process.env.GITHUB_TOKEN
async function api(path) {
  const response = await fetch(`https://api.github.com/repos/Guan21/devcrew-private/${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  })
  if (!response.ok) { throw new Error(`GitHub metadata request failed: ${response.status}`) }
  return response.json()
}
async function hash(file) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) { digest.update(chunk) }
  return digest.digest('hex')
}
let stage = 'artifact'
try {
  if (!/^[0-9a-f]{40}$/.test(productSha ?? '') || !/^\d+$/.test(productRun ?? '') ||
      !/^\d+$/.test(artifactId ?? '') || !/^[0-9a-f]{64}$/.test(expectedDigest) || !token) {
    throw new Error('Exact product SHA, source run, artifact ID, ZIP digest and token are required')
  }
  const [artifact, sourceRun, commit] = await Promise.all([
    api(`actions/artifacts/${artifactId}`), api(`actions/runs/${productRun}`), api(`git/commits/${productSha}`)
  ])
  const tree = commit.tree?.sha
  if (artifact.expired || artifact.workflow_run?.id !== Number(productRun) ||
      artifact.workflow_run?.head_sha !== productSha || artifact.name !== `devcrew-${platform}-${productSha}` ||
      artifact.digest !== `sha256:${expectedDigest}` || sourceRun.head_sha !== productSha ||
      sourceRun.conclusion !== 'success' || sourceRun.status !== 'completed' ||
      sourceRun.path !== '.github/workflows/devcrew-desktop-installers.yml' || !/^[0-9a-f]{40}$/.test(tree ?? '')) {
    throw new Error('Artifact does not match the exact successful immutable product workflow')
  }
  writeFileSync(join(output, 'artifact-metadata.json'), JSON.stringify({ artifact, sourceRun, productTree: tree }, null, 2))
  const redirect = await fetch(`https://api.github.com/repos/Guan21/devcrew-private/actions/artifacts/${artifactId}/zip`, {
    redirect: 'manual', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }
  })
  if (redirect.status !== 302) { throw new Error(`Artifact redirect failed: ${redirect.status}`) }
  const location = new URL(redirect.headers.get('location'))
  if (location.protocol !== 'https:') { throw new Error('Artifact download requires HTTPS') }
  // Deliberately omit the repository token on the signed artifact storage redirect.
  const download = await fetch(location, { redirect: 'follow' })
  if (!download.ok || !download.body) { throw new Error('Artifact content download failed') }
  const archive = join(root, 'installer-artifact.zip')
  let received = 0
  await pipeline(Readable.fromWeb(download.body), new Transform({ transform(chunk, encoding, callback) {
    received += chunk.length
    callback(received > artifact.size_in_bytes ? new Error('Artifact byte limit exceeded') : null, chunk)
  } }), createWriteStream(archive, { flags: 'wx' }))
  if (received !== artifact.size_in_bytes || await hash(archive) !== expectedDigest) {
    throw new Error('Downloaded artifact ZIP fingerprint differs from the approved input')
  }
  const extracted = join(root, 'artifact')
  run(python, [join(import.meta.dirname, 'safe-extract.py'), archive, extracted])
  const manifest = JSON.parse(readFileSync(join(extracted, 'installer-identity.json'), 'utf8'))
  if (manifest.commit !== productSha || manifest.tree !== tree || manifest.platform !== (windows ? 'Windows' : 'macOS') ||
      manifest.architecture !== process.env.RUNNER_ARCH || manifest.product?.commit !== productSha ||
      manifest.product?.tree !== tree || manifest.product?.dirty !== false ||
      !/^[0-9a-f]{64}$/.test(manifest.product?.appAsarSha256 ?? '') ||
      typeof manifest.file !== 'string' || !(windows ? /^[^\\/:]+\.exe$/i : /^[^\\/:]+\.dmg$/i).test(manifest.file) ||
      await hash(join(extracted, manifest.file)) !== manifest.sha256) {
    throw new Error('Installer manifest, installer bytes or embedded source identity mismatch')
  }
  report.productTree = tree
  report.installer = manifest
  report.artifact = 'PASS'
  save()
  // Installer, product and real provider never receive the artifact-read credential.
  for (const key of ['GITHUB_TOKEN', 'GH_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN']) {
    delete process.env[key]
  }
  stage = 'provider'
  const providerRoot = join(root, 'provider')
  if (windows) {
    run('pwsh', ['-NoProfile', '-File', join(checkout, 'acceptance-provider/provision-windows.ps1'), '-Root', providerRoot])
  } else {
    run(python, [join(checkout, 'acceptance-provider/provision-macos.py'), '--root', providerRoot, '--source-sha', productSha])
  }
  const provider = JSON.parse(readFileSync(join(providerRoot, 'provider-ready.json'), 'utf8').replace(/^\uFEFF/, ''))
  if (provider.providerProvisioning !== 'PASS' || provider.modelWarmup !== 'PASS') { throw new Error('Real provider not warm') }
  report.provider = 'PASS_REAL_LOCAL_MODEL'
  report.providerReceipt = provider
  save()
  stage = 'installation'
  const workspace = join(root, 'installation-workspace')
  mkdirSync(workspace)
  symlinkSync(join(checkout, 'config'), join(workspace, 'config'), windows ? 'junction' : 'dir')
  const installedEvidence = join(workspace, 'dist')
  mkdirSync(installedEvidence)
  copyFileSync(join(extracted, manifest.file), join(installedEvidence, manifest.file))
  run(process.execPath, [join(checkout, 'config/scripts/install-desktop-candidate.mjs')], {
    cwd: workspace, env: { ...process.env, ORCA_BUILD_COMMIT: productSha, ORCA_BACKGROUND_LAUNCH: '1' }
  })
  const component = JSON.parse(readFileSync(join(installedEvidence, 'installed-component-results.json'), 'utf8'))
  const destination = join(temp, 'devcrew-installed-candidate')
  const applications = windows ? [] : readdirSync(destination).filter((file) => file.endsWith('.app'))
  if (!windows && applications.length !== 1) { throw new Error('Installed application is ambiguous') }
  const resources = windows ? join(destination, 'resources') : join(destination, applications[0], 'Contents', 'Resources')
  const installed = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
  if (component.installerEntry !== 'PASS' || installed.commit !== productSha || installed.tree !== tree ||
      installed.dirty !== false || installed.appAsarSha256 !== manifest.product.appAsarSha256 ||
      await hash(join(resources, 'app.asar')) !== installed.appAsarSha256) {
    throw new Error('Ordinary installed application differs from the approved installer product')
  }
  report.installation = 'PASS'
  report.installedSource = 'PASS'
  report.installedNativeComponent = component.installedNativeCustody
  report.components = component
  save()
  stage = 'nativeUiHelper'
  const nativeHelper = join(root, 'native-helper')
  mkdirSync(nativeHelper)
  cpSync(join(checkout, windows ? 'acceptance-win-ui' : 'acceptance-mac-ui'), nativeHelper, { recursive: true })
  run(process.execPath, [join(nativeHelper, 'build.mjs'), checkout])
  report.nativeUiHelper = 'PASS_COMPILED_ONLY'
  save()
  stage = 'normalUiAcceptance'
  const executables = windows
    ? readdirSync(destination).filter((file) => /\.exe$/i.test(file) && !/^uninstall/i.test(file))
    : [join(applications[0], 'Contents', 'MacOS', applications[0].slice(0, -4))]
  if (executables.length !== 1) { throw new Error('Installed executable is ambiguous') }
  const repoPath = join(root, 'normal-local-project')
  mkdirSync(repoPath)
  run('git', ['init', repoPath])
  writeFileSync(join(repoPath, 'README.md'), '# Installed UI acceptance\nA normal local repository registered through the native picker.\n')
  run('git', ['-C', repoPath, 'add', 'README.md'])
  run('git', ['-C', repoPath, '-c', 'user.name=Installed Acceptance', '-c', 'user.email=acceptance@invalid.local', 'commit', '-m', 'Establish the local acceptance project'])
  const { runAcceptance } = await import(pathToFileURL(join(checkout, 'acceptance-ui.mjs')).href)
  const { createNativeDialogs } = await import(pathToFileURL(join(nativeHelper, 'dialogs.mjs')).href)
  const ui = await runAcceptance({ executablePath: join(destination, executables[0]), repoPath,
    userDataDir: join(root, 'normal-product-user-data'), outDir: join(output, 'normal-ui'),
    sourceSha: productSha, providerKind: 'real-provider',
    uiFactory: (child, evidenceDir, identity) => createNativeDialogs(child, evidenceDir, identity),
    env: { ...provider.environment, PATH: `${provider.bin}${windows ? ';' : ':'}${process.env.PATH}`, CODEX_HOME: provider.codexHome },
    prompt: 'Reply with exactly OK. Do not use tools. /no_think',
    expectedResult: 'OK', exerciseRunningCancellation: true,
    stopProvider: async () => windows
      ? run('pwsh', ['-NoProfile', '-File', join(import.meta.dirname, 'stop-provider.ps1'), '-Root', providerRoot])
      : run(python, [join(checkout, 'acceptance-provider/provision-macos.py'), '--stop', providerRoot]) })
  report.normalUiAcceptance = ui.status
  report.ui = ui
  if (!uiSucceeded(ui.status)) { throw new Error('Normal installed UI acceptance did not pass') }
  report.status = ui.status
} catch (error) {
  report[stage] = stage === 'normalUiAcceptance' && report.ui?.status === 'FAIL' ? 'FAIL' : 'BLOCKED'
  report.status = report[stage]
  report.failures.push({ stage, error: String(error?.stack ?? error) })
  process.exitCode = 1
} finally {
  const admissions = join(root, 'normal-product-user-data', 'profiles', 'local-default', 'session-native-admission-evidence')
  if (existsSync(admissions)) {
    cpSync(admissions, join(output, 'main-admission-evidence'), { recursive: true })
  }
  const freshInstallation = join(root, 'installation-workspace', 'dist')
  for (const name of ['installed-component-results.json', 'installed-native-custody', 'installed-electron']) {
    if (existsSync(join(freshInstallation, name))) {
      cpSync(join(freshInstallation, name), join(output, `fresh-${name}`), { recursive: true })
    }
  }
  report.endedAt = new Date().toISOString()
  report.driverFinalization = { explicitOwnProcessExit: true, descendantExitClaimed: false }
  save()
  finishAcceptanceDriver({ root, productSha, harnessSha: report.harnessSha, status: report.status,
    artifact: report.artifact, installation: report.installation, normalUiAcceptance: report.normalUiAcceptance,
    additionalScenarios: report.ui?.additionalScenarios,
    descendantExitClaimed: false }, uiSucceeded(report.status) ? 0 : 1)
}
