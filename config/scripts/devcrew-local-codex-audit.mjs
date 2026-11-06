import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
const severities = ['critical', 'high', 'medium', 'low', 'info']
export const auditProperties = {
  findings: {
    type: 'array',
    maxItems: 10,
    items: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 200 },
        line: { type: 'integer', minimum: 1, maximum: 1000000 },
        severity: { type: 'string', enum: severities },
        message: { type: 'string', minLength: 1, maxLength: 500 }
      },
      required: ['path', 'line', 'severity', 'message'],
      additionalProperties: false
    }
  },
  limitations: {
    type: 'array',
    maxItems: 8,
    items: { type: 'string', minLength: 1, maxLength: 240 }
  }
}
function safeText(value, max) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
    !/(?:gh[pousr]_|github_pat_|sk-)[a-zA-Z0-9_-]{10,}/.test(value)
  )
}
export function validateAudit(value, scope = 'product') {
  const pathPattern =
    scope === 'worker'
      ? /^(?:config\/scripts\/devcrew-local-codex-[a-z0-9-]+(?:\.test)?\.mjs|docs\/reference\/devcrew-local-codex-worker\.md)$/
      : /^src\/[a-zA-Z0-9_./-]+\.(?:ts|tsx|mjs)$/
  if (
    !['product', 'worker'].includes(scope) ||
    !value ||
    Object.keys(value).sort().join(',') !== 'findings,limitations' ||
    !Array.isArray(value.findings) ||
    value.findings.length > 10 ||
    !Array.isArray(value.limitations) ||
    value.limitations.length > 8 ||
    !value.limitations.every((s) => safeText(s, 240)) ||
    !value.findings.every(
      (f) =>
        f &&
        Object.keys(f).sort().join(',') === 'line,message,path,severity' &&
        typeof f.path === 'string' &&
        f.path.length <= 200 &&
        pathPattern.test(f.path) &&
        f.path.split('/').every((p) => p && p !== '.' && p !== '..') &&
        Number.isSafeInteger(f.line) &&
        f.line >= 1 &&
        f.line <= 1000000 &&
        severities.includes(f.severity) &&
        safeText(f.message, 500)
    )
  ) {
    throw new Error('Audit result violates the bounded source-only contract for its scope')
  }
  return value
}
export function auditReceiptLines(report) {
  if (reportOutcome(report) === 'FAIL' || !report.codex?.audit) {
    return []
  }
  const scope = report.codex.auditScope ?? 'product'
  const audit = validateAudit(report.codex.audit, scope)
  return [
    ...(scope === 'worker' ? ['Audit scope: worker (read-only references only).'] : []),
    'Source audit: untrusted advisory findings, not security approval or release acceptance.',
    '```json',
    JSON.stringify(audit, null, 2).replaceAll('`', '\\u0060'),
    '```'
  ]
}
