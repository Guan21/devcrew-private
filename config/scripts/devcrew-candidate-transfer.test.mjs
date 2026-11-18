import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { decodeCandidateTransfer, encodeCandidateTransfer } from './devcrew-candidate-transfer.mjs'

const path = 'src/shared/example.ts'
const patch = Buffer.from(
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${'日本語😀'.repeat(1500)}\n`
)
const expected = {
  taskId: 'candidate-transfer-example-v1',
  parentSha: '1'.repeat(40),
  workerSha: '2'.repeat(40),
  tree: '3'.repeat(40),
  files: [path],
  patchSha256: createHash('sha256').update(patch).digest('hex')
}
const encoded = () => encodeCandidateTransfer(patch, expected)
const mutate = (part, change) => {
  const end = part.indexOf('\n') + 1
  const value = JSON.parse(part.slice(end))
  change(value)
  return part.slice(0, end) + JSON.stringify(value)
}

test('restores exact UTF-8 bytes across bounded chunks without changing inputs', () => {
  const parts = encoded()
  const before = structuredClone(parts)
  assert.ok(parts.length > 1)
  assert.ok(parts.every((part) => part.length < 16000))
  assert.deepEqual(decodeCandidateTransfer(parts, expected), patch)
  assert.deepEqual(parts, before)
})

for (const field of ['taskId', 'parentSha', 'workerSha', 'tree', 'patchSha256']) {
  test(`rejects an unexpected ${field}`, () => {
    const parts = encoded()
    const other = {
      ...expected,
      [field]: field === 'taskId' ? 'different-task' : '4'.repeat(field === 'patchSha256' ? 64 : 40)
    }
    assert.throws(() => decodeCandidateTransfer(parts, other))
  })
}

test('rejects missing, duplicated and reordered chunks', () => {
  const parts = encoded()
  assert.throws(() => decodeCandidateTransfer(parts.slice(1), expected))
  assert.throws(() => decodeCandidateTransfer([parts[0], ...parts], expected))
  assert.throws(() => decodeCandidateTransfer(parts.toReversed(), expected))
})

test('rejects corrupt bytes and inconsistent byte counts', () => {
  const parts = encoded()
  for (const change of [
    (v) => {
      v.data = `AAAA${v.data.slice(4)}`
    },
    (v) => {
      v.bytes -= 1
    }
  ]) {
    assert.throws(() =>
      decodeCandidateTransfer([mutate(parts[0], change), ...parts.slice(1)], expected)
    )
  }
})

test('rejects invalid base64, unknown fields and oversized envelopes', () => {
  const parts = encoded()
  for (const change of [
    (v) => {
      v.data = '!!!!'
    },
    (v) => {
      v.extra = true
    },
    (v) => {
      v.data = 'A'.repeat(16000)
    }
  ]) {
    assert.throws(() =>
      decodeCandidateTransfer([mutate(parts[0], change), ...parts.slice(1)], expected)
    )
  }
})

test('rejects unexpected paths, duplicate paths and invalid UTF-8', () => {
  assert.throws(() =>
    encodeCandidateTransfer(patch, { ...expected, files: ['src/shared/other.ts'] })
  )
  assert.throws(() => encodeCandidateTransfer(patch, { ...expected, files: [path, path] }))
  const invalid = Buffer.from([0xff])
  assert.throws(() =>
    encodeCandidateTransfer(invalid, {
      ...expected,
      patchSha256: createHash('sha256').update(invalid).digest('hex')
    })
  )
})

test('rejects duplicate diff headers and oversized patches', () => {
  const duplicate = Buffer.concat([patch, patch])
  assert.throws(() =>
    encodeCandidateTransfer(duplicate, {
      ...expected,
      patchSha256: createHash('sha256').update(duplicate).digest('hex')
    })
  )
  assert.throws(() => encodeCandidateTransfer(Buffer.alloc(1024 * 1024 + 1), expected))
})

test('rejects coercible identities and unsupported diff headers', () => {
  assert.throws(() => encodeCandidateTransfer(patch, { ...expected, tree: [expected.tree] }))
  const altered = Buffer.concat([patch, Buffer.from('diff --git "a/extra path" "b/extra path"\n')])
  assert.throws(() =>
    encodeCandidateTransfer(altered, {
      ...expected,
      patchSha256: createHash('sha256').update(altered).digest('hex')
    })
  )
})
