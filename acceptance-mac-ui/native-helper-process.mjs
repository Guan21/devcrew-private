import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

export function runNativeHelperProcess(binary, args, { timeout, stderrPath }) {
  const stderrFd = openSync(stderrPath, 'wx+', 0o600)
  try {
    const result = spawnSync(binary, args, {
      encoding: 'utf8', timeout, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', stderrFd]
    })
    const stderrBytes = fstatSync(stderrFd).size
    const tail = Buffer.alloc(Math.min(stderrBytes, 16384))
    const tailBytes = readSync(stderrFd, tail, 0, tail.length, stderrBytes - tail.length)
    return {
      ...result, stderr: tail.subarray(0, tailBytes).toString('utf8'), stderrPath,
      stderrBytes, stderrTruncated: stderrBytes > tailBytes
    }
  } finally {
    closeSync(stderrFd)
  }
}
