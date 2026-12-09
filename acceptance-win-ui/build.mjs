import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1') {
  throw new Error('Build this test helper only on the explicitly enabled disposable Windows runner')
}
const productCheckout = resolve(process.argv[2] ?? '.')
const productRequire = createRequire(join(productCheckout, 'package.json'))
const rebuildRequire = createRequire(productRequire.resolve('@electron/rebuild'))
const gyp = rebuildRequire.resolve('node-gyp/bin/node-gyp.js')
execFileSync(process.execPath, [gyp, 'rebuild', `--directory=${import.meta.dirname}`,
  `--target=${process.versions.node}`, `--arch=${process.arch}`], {
  stdio: 'inherit', windowsHide: true
})
