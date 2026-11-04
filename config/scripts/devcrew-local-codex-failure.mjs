const kinds = new Set([
  'quota',
  'capacity',
  'rate-limit',
  'authentication',
  'network',
  'timeout',
  'output-limit',
  'spawn',
  'unknown'
])

export function retryableBeforeTools(stdout, process) {
  if (!['capacity', 'rate-limit', 'network'].includes(classifyCodexFailure(stdout, process))) {
    return false
  }
  try {
    const events = stdout
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
    return (
      events.some((e) => ['error', 'turn.failed'].includes(e?.type)) &&
      events.every(
        (e) => e && ['thread.started', 'turn.started', 'error', 'turn.failed'].includes(e.type)
      )
    )
  } catch {
    return false
  }
}

export function classifyCodexFailure(stdout, process) {
  if (process.timedOut === true) {
    return 'timeout'
  }
  if (process.outputTruncated === true) {
    return 'output-limit'
  }
  if (process.spawnErrorCode) {
    return 'spawn'
  }
  if (process.failureKind !== 'unknown' && kinds.has(process.failureKind)) {
    return process.failureKind
  }
  const messages = []
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line)
      const message =
        event.type === 'error'
          ? event.message
          : event.type === 'turn.failed'
            ? event.error?.message
            : null
      if (typeof message === 'string') {
        messages.push(message)
      }
    } catch {
      /* Partial or non-JSON output is not diagnostic evidence. */
    }
  }
  const text = messages.join('\n')
  if (/hit your usage limit|quota exceeded|insufficient_quota/i.test(text)) {
    return 'quota'
  }
  if (/selected model is at capacity|model.*at capacity/i.test(text)) {
    return 'capacity'
  }
  if (/rate limit exceeded|too many requests/i.test(text)) {
    return 'rate-limit'
  }
  if (/authentication failed|invalid api key|unauthorized|token.*expired/i.test(text)) {
    return 'authentication'
  }
  if (/connection reset|connection refused|error sending request|dns.*failed/i.test(text)) {
    return 'network'
  }
  return 'unknown'
}

export function failureReceiptLines(steps) {
  return steps.flatMap((step) => {
    const p = step.process
    if (step.passed || !p || !kinds.has(p.failureKind)) {
      return []
    }
    const integer = (value) =>
      Number.isSafeInteger(value) && Math.abs(value) <= 1e12 ? String(value) : 'unknown'
    const boolean = (value) => (typeof value === 'boolean' ? String(value) : 'unknown')
    return [
      `Failure classification: ${p.failureKind}`,
      `Process: exit=${integer(p.exitCode)}; timedOut=${boolean(p.timedOut)}; outputTruncated=${boolean(p.outputTruncated)}; elapsedMs=${integer(p.elapsedMs)}`,
      'Recovery: diagnosis only; no task replay or permission change authorized.'
    ]
  })
}
