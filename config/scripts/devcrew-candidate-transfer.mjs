import { createHash } from 'node:crypto'
import { TextDecoder } from 'node:util'

const PREFIX = 'DEVCREW_CANDIDATE_TRANSFER_V1\n'
const SHA = /^[0-9a-f]{40}$/
const HASH = /^[0-9a-f]{64}$/
const CHUNK_BYTES = 6000
const MAX_BYTES = 1024 * 1024
const IDENTITY_KEYS = ['taskId', 'parentSha', 'workerSha', 'tree', 'files', 'patchSha256']

function keysMatch(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(',')
  )
}

function identity(value) {
  if (
    !keysMatch(value, IDENTITY_KEYS) ||
    typeof value.taskId !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{2,63}$/.test(value.taskId) ||
    ![value.parentSha, value.workerSha, value.tree].every(
      (sha) => typeof sha === 'string' && SHA.test(sha)
    ) ||
    typeof value.patchSha256 !== 'string' ||
    !HASH.test(value.patchSha256) ||
    !Array.isArray(value.files) ||
    value.files.length < 1 ||
    value.files.length > 20 ||
    new Set(value.files).size !== value.files.length ||
    value.files.some(
      (path) =>
        typeof path !== 'string' ||
        path.length > 240 ||
        !/^src\/(?:main|preload|renderer|shared)\/[a-zA-Z0-9_./-]+\.tsx?$/.test(path) ||
        path.split('/').some((part) => !part || part === '.' || part === '..')
    ) ||
    JSON.stringify(value.files) !== JSON.stringify([...value.files].sort())
  ) {
    throw new Error('Invalid candidate transfer identity')
  }
  return Object.fromEntries(IDENTITY_KEYS.map((key) => [key, value[key]]))
}

function verifyPatch(patch, expected) {
  if (!Buffer.isBuffer(patch) || patch.length === 0 || patch.length > MAX_BYTES) {
    throw new Error('Patch exceeds transfer bounds')
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(patch)
  if (patch.includes(0) || /^(?:GIT binary patch|Binary files )/m.test(text)) {
    throw new Error('Only UTF-8 source patches are supported')
  }
  const paths = [...text.matchAll(/^diff --git a\/(\S+) b\/(\S+)\r?$/gm)].map((match) => {
    if (match[1] !== match[2]) {
      throw new Error('Renames are not supported')
    }
    return match[1]
  })
  if (
    !text.startsWith('diff --git ') ||
    paths.length !== [...text.matchAll(/^diff --git /gm)].length ||
    new Set(paths).size !== paths.length ||
    JSON.stringify(paths.sort()) !== JSON.stringify(expected.files) ||
    createHash('sha256').update(patch).digest('hex') !== expected.patchSha256
  ) {
    throw new Error('Patch scope or digest differs from the expected candidate')
  }
}

// The caller must approve the bytes and destination; encoding does not sanitize source.
export function encodeCandidateTransfer(patch, expectedIdentity) {
  const expected = identity(expectedIdentity)
  verifyPatch(patch, expected)
  const total = Math.ceil(patch.length / CHUNK_BYTES)
  return Array.from(
    { length: total },
    (_, index) =>
      PREFIX +
      JSON.stringify({
        identity: expected,
        bytes: patch.length,
        total,
        index,
        data: patch.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES).toString('base64')
      })
  )
}

export function decodeCandidateTransfer(parts, expectedIdentity) {
  const expected = identity(expectedIdentity)
  if (
    !Array.isArray(parts) ||
    parts.length < 1 ||
    parts.length > Math.ceil(MAX_BYTES / CHUNK_BYTES)
  ) {
    throw new Error('Invalid transfer part count')
  }
  const chunks = parts.map((part, index) => {
    if (typeof part !== 'string' || part.length > 16000 || !part.startsWith(PREFIX)) {
      throw new Error('Invalid transfer envelope')
    }
    const value = JSON.parse(part.slice(PREFIX.length))
    if (
      !keysMatch(value, ['identity', 'bytes', 'total', 'index', 'data']) ||
      JSON.stringify(identity(value.identity)) !== JSON.stringify(expected) ||
      value.index !== index ||
      value.total !== parts.length ||
      !Number.isInteger(value.bytes) ||
      value.bytes < 1 ||
      value.bytes > MAX_BYTES ||
      Math.ceil(value.bytes / CHUNK_BYTES) !== parts.length ||
      typeof value.data !== 'string' ||
      value.data.length > 8000 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)
    ) {
      throw new Error('Transfer part identity, order or bounds differ')
    }
    const bytes = Buffer.from(value.data, 'base64')
    if (
      bytes.toString('base64') !== value.data ||
      bytes.length !== Math.min(CHUNK_BYTES, value.bytes - index * CHUNK_BYTES)
    ) {
      throw new Error('Invalid transfer chunk bytes')
    }
    return { bytes, size: value.bytes }
  })
  const patch = Buffer.concat(chunks.map((chunk) => chunk.bytes))
  if (chunks.some((chunk) => chunk.size !== patch.length)) {
    throw new Error('Transfer byte counts disagree')
  }
  verifyPatch(patch, expected)
  return patch
}
