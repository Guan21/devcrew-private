import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const names = readdirSync('dist').filter((name) => /\.(exe|dmg)$/.test(name))
if (names.length !== 1) {
  throw new Error(`Expected one installer, found ${names.length}`)
}
const file = names[0],
  digest = createHash('sha256')
for await (const chunk of createReadStream(join('dist', file))) {
  digest.update(chunk)
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
const commit = git('rev-parse', 'HEAD')
if (commit !== process.env.ORCA_BUILD_COMMIT) {
  throw new Error('Checkout differs from immutable workflow SHA')
}
let signature
let resources
if (process.platform === 'win32') {
  resources = join('dist', 'win-unpacked', 'resources')
  signature = JSON.parse(readFileSync('dist/signature-status.json', 'utf8').replace(/^\uFEFF/, ''))
} else {
  const applications = ['mac', 'mac-arm64', 'mac-universal'].flatMap((directory) => {
    const path = join('dist', directory)
    return existsSync(path)
      ? readdirSync(path)
          .filter((name) => name.endsWith('.app'))
          .map((name) => join(path, name))
      : []
  })
  if (applications.length !== 1) {
    throw new Error('Expected one packaged macOS application')
  }
  resources = join(applications[0], 'Contents', 'Resources')
  const inspect = (args) => {
    const observation = spawnSync('codesign', args, { encoding: 'utf8' })
    return {
      exit: observation.status,
      output: `${observation.stdout ?? ''}${observation.stderr ?? ''}`
    }
  }
  // codesign displays successful identity details on stderr.
  const result = spawnSync('codesign', ['--display', '--verbose=4', applications[0]], {
    encoding: 'utf8'
  })
  const details = `${result.stdout ?? ''}${result.stderr ?? ''}`
  signature = {
    application: applications[0],
    status: /Authority=Developer ID/.test(details)
      ? 'DeveloperID'
      : /Signature=adhoc/.test(details)
        ? 'AdHoc'
        : 'UnsignedOrUnverified',
    details,
    verification: inspect(['--verify', '--deep', '--strict', applications[0]]),
    diskImage: inspect(['--display', '--verbose=4', join('dist', file)]),
    notarization: 'NOT_RUN'
  }
  writeFileSync('dist/signature-status.json', `${JSON.stringify(signature, null, 2)}\n`)
}
const product = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
if (
  product.commit !== commit ||
  product.tree !== git('rev-parse', 'HEAD^{tree}') ||
  product.dirty !== false
) {
  throw new Error('Packaged product identity differs from candidate')
}
const packagedHash = createHash('sha256')
for await (const chunk of createReadStream(join(resources, 'app.asar'))) {
  packagedHash.update(chunk)
}
if (packagedHash.digest('hex') !== product.appAsarSha256) {
  throw new Error('Packaged application changed after source stamping')
}
writeFileSync(
  'dist/installer-identity.json',
  `${JSON.stringify(
    {
      commit,
      tree: git('rev-parse', 'HEAD^{tree}'),
      platform: process.env.RUNNER_OS,
      architecture: process.env.RUNNER_ARCH,
      file,
      bytes: statSync(join('dist', file)).size,
      sha256: digest.digest('hex'),
      signature,
      product,
      installationAcceptance: 'NOT_RUN',
      functionalAcceptance: 'NOT_RUN'
    },
    null,
    2
  )}\n`
)
