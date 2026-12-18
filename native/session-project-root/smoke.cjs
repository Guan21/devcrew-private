const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const addon = require(path.resolve(process.argv[2]))
const evidence = path.resolve(process.argv[3])
fs.mkdirSync(evidence, { recursive: true })
const fixture = fs.mkdtempSync(path.join(evidence, 'custody-'))
const parent = path.join(fixture, 'parent')
const root = path.join(parent, 'root')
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
  check('real NTFS ancestor custody acquired and independently rechecked', () => {
    custody = addon.acquire(root)
    assert(custody)
    assert(addon.inspect(custody))
    assert.equal(addon.canonicalPath(custody).toLowerCase(), root.toLowerCase())
  })
  check('leaf rename refused while custody held', () => {
    assert.throws(
      () => fs.renameSync(root, `${root}-moved`),
      (error) => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
    )
    assert(addon.inspect(custody))
  })
  check('ancestor rename refused while custody held', () => {
    assert.throws(
      () => fs.renameSync(parent, `${parent}-moved`),
      (error) => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
    )
    assert(addon.inspect(custody))
  })
  check('leaf deletion refused while custody held', () => {
    assert.throws(
      () => fs.rmdirSync(root),
      (error) => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
    )
    assert(addon.inspect(custody))
  })
  check('closed custody never verifies and releases root rename', () => {
    addon.close(custody)
    assert.equal(addon.inspect(custody), null)
    fs.renameSync(root, `${root}-moved`)
    fs.renameSync(`${root}-moved`, root)
    assert.equal(addon.inspect(custody), null)
  })
  check('junction root and descendant through junction refused', () => {
    const junction = path.join(fixture, 'junction')
    fs.symlinkSync(parent, junction, 'junction')
    assert.equal(addon.acquire(junction), null)
    assert.equal(addon.acquire(path.join(junction, 'root')), null)
  })
  check('relative traversal UNC and alternate streams refused', () => {
    for (const value of [
      'relative',
      `${root}\\..`,
      '\\\\localhost\\C$\\',
      `${root}:stream`,
      `\\\\?\\${root}`,
      `${root}\0hidden`
    ]) {
      assert.equal(addon.acquire(value), null)
    }
  })
  const symlink = path.join(fixture, 'symbolic-root')
  try {
    fs.symlinkSync(root, symlink, 'dir')
    check('symbolic root refused', () => assert.equal(addon.acquire(symlink), null))
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) {
      throw error
    }
    checks.push({ name: 'symbolic root refused', status: 'NOT_RUN', reason: error.code })
  }
  check('fresh acquisition succeeds after release', () => {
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
