import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditReceiptLines, validateAudit } from './devcrew-local-codex-audit.mjs'
import { requireCodexEvidence } from './devcrew-local-codex-execution.mjs'
import { parseTrustedTask, runTask } from './devcrew-local-codex-worker.mjs'

const sha = 'a'.repeat(40)
const workerPath = 'config/scripts/devcrew-local-codex-watch.mjs'
const audit = (path) => ({
  findings: [{ path, line: 264, severity: 'medium', message: 'Failure has no follow-up routing.' }],
  limitations: ['Read-only advisory; no native acceptance.']
})
const envelope = (extra = {}) => ({
  user: { login: 'Guan21' },
  author_association: 'OWNER',
  body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify({
    id: 'bounded-worker-review',
    branch: 'fix/worker-review',
    sha,
    workerSha: sha,
    mode: 'qa',
    resultFormat: 'audit',
    auditScope: 'worker',
    goal: 'Inspect only the pinned Worker execution pipeline.',
    ...extra
  })}`
})
const evidence = (value) =>
  [
    {
      type: 'item.completed',
      item: { type: 'command_execution', status: 'completed', exit_code: 0 }
    },
    {
      type: 'item.completed',
      item: {
        type: 'agent_message',
        text: JSON.stringify({
          status: 'completed',
          headSha: sha,
          ...value
        })
      }
    },
    { type: 'turn.completed' }
  ]
    .map(JSON.stringify)
    .join('\n')

describe('explicit read-only Worker audit scope', () => {
  it('accepts a trusted immutable Worker audit envelope', () => {
    expect(parseTrustedTask(envelope()).auditScope).toBe('worker')
  })
  it.each([
    { mode: 'repair' },
    { resultFormat: undefined },
    { workerSha: undefined },
    { auditScope: 'all' },
    { auditScope: null }
  ])('rejects unsupported scope or missing audit binding: %j', (extra) => {
    expect(() => parseTrustedTask(envelope(extra))).toThrow()
  })
  it.each([workerPath, 'docs/reference/devcrew-local-codex-worker.md'])(
    'accepts only explicit Worker references: %s',
    (path) => {
      expect(validateAudit(audit(path), 'worker')).toEqual(audit(path))
      expect(() => validateAudit(audit(path))).toThrow()
    }
  )
  it.each([
    'src/main/example.ts',
    'config/scripts/unrelated.mjs',
    'config/scripts/devcrew-local-codex-../secret.mjs',
    'config/scripts/devcrew-local-codex-audit.mjs/../secret.mjs',
    'config/scripts/devcrew-local-codex-startup.vbs',
    'docs/reference/unrelated.md',
    '.github/workflows/run.yml',
    '/tmp/devcrew-local-codex-watch.mjs',
    'config\\scripts\\devcrew-local-codex-watch.mjs'
  ])('refuses out-of-scope and noncanonical reference %s', (path) => {
    expect(() => validateAudit(audit(path), 'worker')).toThrow()
  })
  it('keeps product audits source-only and rejects unknown validator scope', () => {
    expect(validateAudit(audit('src/main/example.ts'))).toBeTruthy()
    expect(() => validateAudit(audit(workerPath), 'all')).toThrow()
  })
  it('passes Worker evidence through the actual evidence and receipt validators', () => {
    const output = evidence(audit(workerPath))
    expect(() => requireCodexEvidence(output, sha, true)).toThrow()
    const result = requireCodexEvidence(output, sha, true, 'worker')
    expect(result.auditScope).toBe('worker')
    expect(auditReceiptLines({ passed: true, codex: result }).join('\n')).toContain(workerPath)
    expect(auditReceiptLines({ passed: false, codex: result })).toEqual([])
    expect(() => requireCodexEvidence(output, 'b'.repeat(40), true, 'worker')).toThrow()
  })
  it.each([true, false])(
    'enforces Worker scope in the task runner and requires cited files (%s)',
    async (present) => {
      const root = mkdtempSync(join(tmpdir(), 'worker-audit-scope-'))
      const task = parseTrustedTask(envelope())
      const tree = join(root, '.context/devcrew-local-codex/worktrees', task.id)
      const calls = []
      try {
        const result = await runTask(
          root,
          task,
          { workerSha: sha, publish: false },
          async (bin, args) => {
            calls.push([bin, args])
            if (bin === 'git' && args[0] === 'worktree') {
              mkdirSync(join(tree, 'config/scripts'), { recursive: true })
              if (present) {
                writeFileSync(join(tree, workerPath), 'export const observed = true\n')
              }
            }
            if (bin === 'git' && args.includes('rev-parse')) {
              return sha
            }
            if (bin === 'git' && args.includes('diff') && args.includes('--diff-filter=ACMR')) {
              return `${workerPath}\0`
            }
            if (bin === 'codex' && args[0] === 'sandbox') {
              return sha
            }
            if (bin === 'codex') {
              return evidence(audit(workerPath))
            }
            return ''
          }
        )
        expect(result.passed).toBe(present)
        expect(calls.some(([, args]) => args.includes('config/tsconfig.tc.web.json'))).toBe(present)
        if (present) {
          expect(result.codex.auditScope).toBe('worker')
        }
        expect(calls.some(([bin]) => bin === 'gh')).toBe(false)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
