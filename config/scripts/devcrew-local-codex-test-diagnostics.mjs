const missing = () => ({ evidence: 'unavailable', failures: [] })
const checks = [
  'null expectation',
  'equality expectation',
  'containment expectation',
  'throw expectation'
]

function assertionCheck(message) {
  if (/to be null\b|toBeNull\b/.test(message)) {
    return 'null expectation'
  }
  if (/to (?:deeply |strictly )?equal\b|toEqual\b|toStrictEqual\b|to be\b|toBe\b/.test(message)) {
    return 'equality expectation'
  }
  if (/to (?:include|contain)\b|toContain\b/.test(message)) {
    return 'containment expectation'
  }
  if (/to throw\b|toThrow\b/.test(message)) {
    return 'throw expectation'
  }
  return 'unavailable'
}

function stripAnsi(value) {
  return value
    .split(String.fromCharCode(27))
    .map((part) => part.replace(/^\[[0-9;]*m/, ''))
    .join('')
}

function safeText(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  return Array.from(stripAnsi(value), (char) =>
    char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char
  )
    .join('')
    .replace(
      /https?:\/\/\S+|[A-Za-z]:[\\/]\S+|\/(?:Users|home|tmp|private|workspace)\/\S+/gi,
      '[redacted]'
    )
    .replace(/(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]+|[A-Za-z0-9_=-]{32,}/g, '[redacted]')
    .slice(0, 160)
}

function sourcePath(value) {
  return typeof value === 'string' &&
    /^(?:src|config)\/[A-Za-z0-9_./-]+\.(?:test|spec)\.(?:ts|tsx|mjs)$/.test(value) &&
    !value.split('/').includes('..')
    ? value
    : null
}

export function normalizeTestDiagnostics(value) {
  if (
    !value ||
    !['structured', 'legacy-tail'].includes(value.evidence) ||
    !Array.isArray(value.failures)
  ) {
    return missing()
  }
  const failures = value.failures.slice(0, 5).flatMap((f) => {
    const path = sourcePath(f?.path)
    const test = safeText(f?.test)
    if (!path || !test) {
      return []
    }
    return [
      {
        path,
        test,
        assertion: ['AssertionError', 'TypeError', 'ReferenceError', 'Error'].includes(f.assertion)
          ? f.assertion
          : 'unavailable',
        check: checks.includes(f.check) ? f.check : 'unavailable'
      }
    ]
  })
  return failures.length ? { evidence: value.evidence, failures } : missing()
}

export function extractTestDiagnostics(output, paths = []) {
  if (typeof output !== 'string' || output.length > 5 * 1024 * 1024) {
    return missing()
  }
  try {
    const report = JSON.parse(output)
    if (!Array.isArray(report.testResults)) {
      return missing()
    }
    const failures = []
    for (const suite of report.testResults) {
      const name = String(suite.name ?? '').replaceAll('\\', '/')
      const path = paths.find((p) => sourcePath(p) && (name === p || name.endsWith(`/${p}`)))
      for (const test of suite.assertionResults ?? []) {
        if (test.status !== 'failed') {
          continue
        }
        const messages = (test.failureMessages ?? []).join('\n')
        failures.push({
          path,
          test: test.fullName ?? test.title,
          assertion: messages.match(/\b(AssertionError|TypeError|ReferenceError|Error)\b/)?.[1],
          check: assertionCheck(messages)
        })
      }
    }
    return normalizeTestDiagnostics({ evidence: 'structured', failures })
  } catch {
    const failures = []
    const plain = stripAnsi(output)
    for (const match of plain.matchAll(
      /(?:^|\n)\s*FAIL\s+((?:src|config)\/[^\s]+)\s+>\s+([^\n]+)/g
    )) {
      failures.push({ path: match[1], test: match[2] })
    }
    return normalizeTestDiagnostics({ evidence: 'legacy-tail', failures })
  }
}

export function testDiagnosticReceiptLines(steps) {
  return steps
    .filter((s) => s.name === 'vitest' && s.passed === false)
    .flatMap((s) => {
      const evidence = normalizeTestDiagnostics(s.testDiagnostics)
      return [
        `Test diagnostics (untrusted advisory): ${JSON.stringify(evidence)}`,
        ...(evidence.evidence === 'unavailable'
          ? [
              'Test failure details unavailable; local retained report inspection required. No automatic replay.'
            ]
          : [])
      ]
    })
}
