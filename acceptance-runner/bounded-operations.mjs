import { setTimeout as delay } from 'node:timers/promises'

export function finishAcceptanceDriver(summary, exitCode) {
  process.stdout.write(`${JSON.stringify(summary)}\n`, () => process.exit(exitCode))
}

export async function withinDeadline(operation, milliseconds, label) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${milliseconds}ms`)), milliseconds)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

// A nonresponsive Main or renderer must not prevent measuring the full graceful interval.
export async function observeGracefulQuit({ requestQuit, readExit, probeRenderer, observation,
  clock = () => performance.now(), pause = delay }) {
  const start = clock()
  const deadline = start + 45000
  observation.gracefulDeadlineMs = 45000
  observation.quitRequest = 'PENDING'
  void Promise.resolve().then(requestQuit).then(
    () => { observation.quitRequest = 'ACKNOWLEDGED' },
    (error) => { observation.quitRequest = 'ERROR'; observation.quitRequestError = String(error) }
  )
  let exited = readExit()
  while (!exited.exited && clock() < deadline) {
    const budget = Math.min(500, Math.max(1, deadline - clock()))
    try {
      await withinDeadline(probeRenderer, budget, 'Renderer quit confirmation probe')
    } catch (error) {
      observation.rendererProbeErrors = [...(observation.rendererProbeErrors ?? []).slice(-4), String(error)]
    }
    exited = readExit()
    if (!exited.exited && clock() < deadline) await pause(Math.min(200, deadline - clock()))
  }
  observation.gracefulElapsedMs = Math.floor(clock() - start)
  observation.mainExit = readExit()
  return observation.mainExit
}
