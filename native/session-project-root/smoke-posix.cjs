const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const addon = require(path.resolve(process.argv[2]))
const evidence = path.resolve(process.argv[3])
fs.mkdirSync(evidence, { recursive: true })
const fixture = fs.realpathSync(fs.mkdtempSync(path.join(evidence, 'custody-')))
const parent = path.join(fixture, 'parent')
const root = path.join(parent, 'CaseSensitiveRoot')
fs.mkdirSync(root, { recursive: true })
const checks = []
function check(name, run) {
  try {
    run()
    checks.push({ name, status: 'PASS' })
  } catch (error) {
    checks.push({ name, status: 'FAIL', reason: String(error) })
    throw error
  }
}
let custody
try {
  check('real ancestor descriptors acquired with preserved canonical spelling', () => {
    custody = addon.acquire(root)
    assert(custody)
    assert(addon.inspect(custody))
    assert.equal(addon.canonicalPath(custody), root)
  })
  check('leaf replacement permanently invalidates retained identity', () => {
    fs.renameSync(root, `${root}-moved`)
    fs.mkdirSync(root)
    assert.equal(addon.inspect(custody), null)
    fs.rmdirSync(root)
    fs.renameSync(`${root}-moved`, root)
    assert.equal(addon.inspect(custody), null)
    custody = addon.acquire(root)
    assert(custody)
  })
  check('ancestor replacement permanently invalidates retained identity', () => {
    fs.renameSync(parent, `${parent}-moved`)
    fs.mkdirSync(root, { recursive: true })
    assert.equal(addon.inspect(custody), null)
    fs.rmdirSync(root)
    fs.rmdirSync(parent)
    fs.renameSync(`${parent}-moved`, parent)
    assert.equal(addon.inspect(custody), null)
    custody = addon.acquire(root)
    assert(custody)
  })
  check('symlink root and symlink ancestor refused', () => {
    const link = path.join(fixture, 'link')
    fs.symlinkSync(parent, link)
    assert.equal(addon.acquire(link), null)
    assert.equal(addon.acquire(path.join(link, 'CaseSensitiveRoot')), null)
  })
  check('relative traversal and embedded nul refused', () => {
    for (const value of [
      'relative',
      `${root}/..`,
      `${root}/.`,
      `${root}\0hidden`,
      `${root}//child`
    ]) {
      assert.equal(addon.acquire(value), null)
    }
  })
  check('explicit close is irreversible and fresh acquisition succeeds', () => {
    addon.close(custody)
    assert.equal(addon.inspect(custody), null)
    const fresh = addon.acquire(root)
    assert(fresh)
    assert(addon.inspect(fresh))
    addon.close(fresh)
  })
} finally {
  if (custody) {
    addon.close(custody)
  }
  fs.writeFileSync(
    path.join(evidence, 'native-custody-results.json'),
    JSON.stringify(
      {
        node: process.versions,
        platform: process.platform,
        arch: process.arch,
        fixture,
        checks
      },
      null,
      2
    )
  )
}
console.log(JSON.stringify(checks))
