import { describe, expect, it } from 'vitest'
import { classifyCodexFailure, failureReceiptLines } from './devcrew-local-codex-failure.mjs'
import { publishReport } from './devcrew-local-codex-runtime.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('sanitized failure receipts', () => {
  it.each([
    ['You’ve hit your usage limit', 'quota'],
    ['Selected model is at capacity', 'capacity'],
    ['rate limit exceeded', 'rate-limit'],
    ['Authentication failed', 'authentication'],
    ['error sending request', 'network'],
    ['something unrecognized', 'unknown']
  ])('classifies terminal error %s', (message, kind) => {
    expect(
      classifyCodexFailure(JSON.stringify({ type: 'turn.failed', error: { message } }), {})
    ).toBe(kind)
  })
  it('does not classify model prose or command output as provider errors', () => {
    const output = JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', aggregated_output: 'Selected model is at capacity' }
    })
    expect(classifyCodexFailure(`${output}\npartial`, {})).toBe('unknown')
    expect(
      classifyCodexFailure(JSON.stringify({ type: 'error', message: 'quota exceeded' }), {
        timedOut: true
      })
    ).toBe('timeout')
    expect(classifyCodexFailure('', { outputTruncated: true })).toBe('output-limit')
    expect(classifyCodexFailure('', { spawnErrorCode: 'ENOENT' })).toBe('spawn')
  })
  it.each([
    'quota',
    'capacity',
    'rate-limit',
    'authentication',
    'network',
    'timeout',
    'output-limit',
    'spawn'
  ])(
    'preserves retained full-output classification %s despite a shortened or conflicting tail',
    (failureKind) => {
      expect(classifyCodexFailure('retained tail without provider details', { failureKind })).toBe(
        failureKind
      )
      const output = JSON.stringify({ type: 'error', message: 'Authentication failed' })
      expect(classifyCodexFailure(output, { failureKind })).toBe(failureKind)
    }
  )
  it.each([
    [{ timedOut: true, outputTruncated: true, spawnErrorCode: 'ENOENT' }, 'timeout'],
    [{ outputTruncated: true, spawnErrorCode: 'ENOENT' }, 'output-limit'],
    [{ spawnErrorCode: 'ENOENT' }, 'spawn']
  ])('prioritizes physical process evidence over retained category: %j', (process, expected) => {
    expect(classifyCodexFailure('', { failureKind: 'quota', ...process })).toBe(expected)
  })
  it.each(['unknown', 'unsupported', 'quota\nmalicious', null, 1, undefined])(
    'falls back to legacy output for unknown or invalid retained category %j',
    (failureKind) => {
      const output = JSON.stringify({ type: 'turn.failed', error: { message: 'quota exceeded' } })
      expect(classifyCodexFailure(output, { failureKind })).toBe('quota')
      expect(classifyCodexFailure('partial', { failureKind })).toBe('unknown')
    }
  )
  it('rejects untrusted classifications/metadata and keeps old receipt bodies stable', () => {
    expect(failureReceiptLines([{ passed: false, output: 'secret', process: {} }])).toEqual([])
    expect(
      failureReceiptLines([{ passed: false, process: { failureKind: 'secret\nmalicious' } }])
    ).toEqual([])
    expect(
      failureReceiptLines([
        {
          passed: false,
          process: {
            failureKind: 'quota',
            exitCode: 'secret',
            timedOut: null,
            elapsedMs: Number.NaN
          }
        }
      ]).join('\n')
    ).not.toContain('secret')
  })
  it('publishes diagnostic enums without local error output and does not repeat delivery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'worker-failure-'))
    try {
      const report = {
        id: 'test-failure',
        sha: 'a'.repeat(40),
        passed: false,
        published: false,
        steps: [
          {
            name: 'codex',
            passed: false,
            output: 'PRIVATE TOKEN',
            process: {
              failureKind: 'capacity',
              exitCode: 1,
              timedOut: false,
              outputTruncated: false,
              elapsedMs: 25,
              spawnErrorCode: null
            }
          }
        ]
      }
      let posts = 0
      let body
      const command = async (_name, args, _cwd, input) => {
        if (args.includes('POST')) {
          posts++
          body = JSON.parse(input).body
          return ''
        }
        return '[[]]'
      }
      await publishReport(report, join(root, 'report.json'), command)
      await publishReport(report, join(root, 'report.json'), command)
      expect(posts).toBe(1)
      expect(body).toContain('Failure classification: capacity')
      expect(body).toContain('exit=1')
      expect(body).not.toContain('PRIVATE TOKEN')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
