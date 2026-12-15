import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isAbsolute } from 'node:path'

export async function runProcess(program, args, { env, cwd, timeoutMs }) {
  if (
    process.platform !== 'win32' ||
    process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
    process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
    !isAbsolute(program) ||
    !isAbsolute(cwd) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1
  ) {
    throw new Error('Expected a bounded disposable Windows process')
  }
  const wrapper = fileURLToPath(
    new URL('../../p/out/shared/child-process/run-process.js', import.meta.url)
  )
  const run = createRequire(import.meta.url)(wrapper).runProcess
  const result = await run({ program, args, cwd, env, timeoutMs, maxOutputBytes: 512 * 1024 })
  if (result.timedOut || result.outputTruncated || result.signal) {
    throw new Error('Process did not finish safely')
  }
  return { stdout: result.stdout, stderr: result.stderr, exitCode: result.code }
}
