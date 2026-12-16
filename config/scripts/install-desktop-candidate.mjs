import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Installation checks require a disposable GitHub-hosted runner')
}
const destination = join(process.env.RUNNER_TEMP, 'devcrew-installed-candidate')
if (existsSync(destination)) {
  throw new Error('Installation destination must be fresh')
}
mkdirSync(destination)
const result = {
  installerEntry: 'NOT_RUN',
  installedSource: 'NOT_RUN',
  installedNativeCustody: 'NOT_RUN',
  applicationLaunch: 'NOT_RUN',
  authorizationAndExecution: 'NOT_RUN',
  reopenCancelRevokeAndLateResult: 'NOT_RUN'
}
const run = (command, args) =>
  execFileSync(command, args, {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
  })
let resources
let executable
try {
  const extension = process.platform === 'win32' ? '.exe' : '.dmg'
  const names = readdirSync('dist').filter((name) => name.endsWith(extension))
  if (names.length !== 1) {
    throw new Error('Expected one installer')
  }
  if (process.platform === 'win32') {
    run(join(process.cwd(), 'dist', names[0]), ['/S', `/D=${destination}`])
    resources = join(destination, 'resources')
    const executables = readdirSync(destination).filter(
      (name) => name.endsWith('.exe') && !/^uninstall/i.test(name)
    )
    if (executables.length !== 1) {
      throw new Error('Expected one installed product executable')
    }
    executable = join(destination, executables[0])
  } else if (process.platform === 'darwin') {
    const mount = join(process.env.RUNNER_TEMP, 'devcrew-install-disk')
    mkdirSync(mount)
    run('hdiutil', [
      'attach',
      '-nobrowse',
      '-readonly',
      '-mountpoint',
      mount,
      join('dist', names[0])
    ])
    try {
      const applications = readdirSync(mount).filter((name) => name.endsWith('.app'))
      if (applications.length !== 1) {
        throw new Error('Expected one application in disk image')
      }
      const application = join(destination, applications[0])
      cpSync(join(mount, applications[0]), application, { recursive: true, verbatimSymlinks: true })
      if (process.env.DEVCREW_INTERNAL_BETA === '1') {
        const readBundleId = (bundle) =>
          execFileSync(
            '/usr/libexec/PlistBuddy',
            ['-c', 'Print :CFBundleIdentifier', join(bundle, 'Contents', 'Info.plist')],
            { encoding: 'utf8' }
          ).trim()
        if (
          readBundleId(application) !== 'dev.devcrew.beta' ||
          readBundleId(join(application, 'Contents', 'Resources', 'Orca Computer Use.app')) !==
            'dev.devcrew.beta.computer-use'
        ) {
          throw new Error('Installed Beta bundle identity mismatch')
        }
      }
      const framework = realpathSync.native(
        join(
          application,
          'Contents',
          'Frameworks',
          'Electron Framework.framework',
          'Electron Framework'
        )
      )
      const frameworkPath = relative(application, framework)
      if (frameworkPath.startsWith('..') || isAbsolute(frameworkPath)) {
        throw new Error('Installed Electron framework escaped its application bundle')
      }
      result.frameworkWithinInstalledBundle = 'PASS'
      resources = join(application, 'Contents', 'Resources')
      executable = join(application, 'Contents', 'MacOS', applications[0].slice(0, -4))
    } finally {
      run('hdiutil', ['detach', mount])
    }
  } else {
    throw new Error('Unsupported installation platform')
  }
  result.installerEntry = 'PASS'
  const identity = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
  if (identity.commit !== process.env.ORCA_BUILD_COMMIT || identity.dirty !== false) {
    throw new Error('Installed source identity mismatch')
  }
  const installedHash = createHash('sha256')
  for await (const chunk of createReadStream(join(resources, 'app.asar'))) {
    installedHash.update(chunk)
  }
  if (installedHash.digest('hex') !== identity.appAsarSha256) {
    throw new Error('Installed application bytes differ from the packaged identity')
  }
  result.installedSource = 'PASS'
  result.product = identity
  run(process.execPath, [
    'config/scripts/smoke-session-project-root.mjs',
    join(resources, 'session-native', 'session-project-root.node'),
    join(process.cwd(), 'dist', 'installed-native-custody')
  ])
  result.installedNativeCustody = 'PASS'
  run(process.execPath, ['config/scripts/check-installed-electron.mjs', executable])
  result.applicationLaunch = 'PASS_COMPONENT_CHECKS'
} catch (error) {
  result.error = String(error)
  throw error
} finally {
  writeFileSync('dist/installed-component-results.json', `${JSON.stringify(result, null, 2)}\n`)
}
