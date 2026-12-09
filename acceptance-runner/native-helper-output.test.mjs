import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runNativeHelperProcess } from '../acceptance-mac-ui/native-helper-process.mjs'

const scratch = join(tmpdir(), 'native-helper-output-tests')
mkdirSync(scratch, { recursive: true })
const stderrBytes = 2 * 1024 * 1024
const script = `
  const fs = require('node:fs');
  fs.writeSync(2, 'START\\n');
  for (let n = 0; n < ${stderrBytes / 8192}; n++) fs.writeSync(2, Buffer.alloc(8192, 120));
  fs.writeSync(2, '\\nEND\\n');
  fs.writeSync(1, JSON.stringify({ selected: true }));
  process.exitCode = Number(process.argv[1] || 0);
`

test('large native diagnostics reach disk without killing successful JSON stdout', () => {
  const directory = mkdtempSync(join(scratch, 'success-'))
  const stderrPath = join(directory, '0001-choose.stderr.log')
  const result = runNativeHelperProcess(process.execPath, ['-e', script], { timeout: 15000, stderrPath })
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout), { selected: true })
  const full = readFileSync(stderrPath)
  assert.equal(full.length, stderrBytes + 11)
  assert.equal(full.subarray(0, 6).toString(), 'START\n')
  assert.equal(full.subarray(-5).toString(), '\nEND\n')
  assert.equal(result.stderrBytes, full.length)
  assert.equal(result.stderrTruncated, true)
  assert(Buffer.byteLength(result.stderr) <= 16384)
  assert(result.stderr.endsWith('\nEND\n'))
  assert(JSON.stringify(result).length < 20000)
})

test('failed command retains its exit and bounded tail; exclusive evidence refuses overwrite', () => {
  const directory = mkdtempSync(join(scratch, 'failure-'))
  const stderrPath = join(directory, '0002-choose.stderr.log')
  const result = runNativeHelperProcess(process.execPath, ['-e', script, '7'], { timeout: 15000, stderrPath })
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 7)
  assert.equal(result.stderrBytes, stderrBytes + 11)
  assert(Buffer.byteLength(result.stderr) <= 16384)
  assert(result.stderr.endsWith('\nEND\n'))
  const original = readFileSync(stderrPath)
  assert.throws(() => runNativeHelperProcess(process.execPath, ['-e', 'process.exit(0)'], { timeout: 15000, stderrPath }), { code: 'EEXIST' })
  assert.deepEqual(readFileSync(stderrPath), original)
})

test('transport preserves command timeout and diagnostics written before termination', () => {
  const directory = mkdtempSync(join(scratch, 'timeout-'))
  const stderrPath = join(directory, '0003-match.stderr.log')
  const result = runNativeHelperProcess(process.execPath, ['-e', `
    require('node:fs').writeSync(2, 'before-timeout');
    setInterval(() => {}, 1000);
  `], { timeout: 1000, stderrPath })
  assert.equal(result.error?.code, 'ETIMEDOUT')
  assert.equal(result.status, null)
  assert.equal(result.stderr, 'before-timeout')
  assert.equal(readFileSync(stderrPath, 'utf8'), 'before-timeout')
  assert.equal(result.stderrTruncated, false)
})
