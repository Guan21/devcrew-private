const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

function writePackagedSourceIdentity(
  resources,
  { projectDir = process.cwd(), expectedCommit = process.env.ORCA_BUILD_COMMIT } = {}
) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: projectDir, encoding: 'utf8', windowsHide: true }).trim()
  const commit = git('rev-parse', 'HEAD'),
    tree = git('rev-parse', 'HEAD^{tree}')
  const dirty =
    git(
      'status',
      '--porcelain',
      '--untracked-files=no',
      '--',
      'src',
      'native',
      'config',
      'package.json',
      'pnpm-lock.yaml'
    ) !== ''
  if (expectedCommit && (commit !== expectedCommit || dirty)) {
    throw new Error('Packaged product source differs from immutable candidate')
  }
  const identity = {
    commit,
    tree,
    dirty,
    appAsarSha256: createHash('sha256')
      .update(readFileSync(join(resources, 'app.asar')))
      .digest('hex')
  }
  writeFileSync(join(resources, 'source-identity.json'), `${JSON.stringify(identity, null, 2)}\n`)
  return identity
}
module.exports = { writePackagedSourceIdentity }
