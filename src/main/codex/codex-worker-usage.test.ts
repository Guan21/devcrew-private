import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import { CodexWorkerUsage, codexWorkerUsage, trackCodexWorkerUsage } from './codex-worker-usage'
import { CodexStructuredSessionAdapter } from './codex-structured-session-adapter'
import type { CodexAppServerConnectionHandlers } from './codex-app-server-connection'
import { openCodexThread } from './codex-structured-thread-open'

const threadId = 'thread-fresh'
const turnId = 'turn-1'
const dispatch = 'ctx_1'
const model = 'gpt-test'
const safeThread = {
  thread: { id: threadId },
  model,
  modelProvider: 'openai',
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
  sandbox: { type: 'workspaceWrite', networkAccess: false }
}
const started = { threadId, turn: { id: turnId, status: 'inProgress' } }
const total = { threadId, turnId, tokenUsage: { total: { outputTokens: 123 } } }
const completed = { threadId, turn: { id: turnId, status: 'completed', error: null } }

function accepted(turn = turnId) {
  return {
    dispatchState: 'accepted',
    providerItemId: agentJournalItemKey({ provider: 'codex', threadId, turnId: turn, ordinal: 0 })
  } as AgentJournalSubmission
}

function worker() {
  const usage = new CodexWorkerUsage(dispatch, model)
  usage.open(threadId, model, 'openai')
  usage.observe('turn/started', started)
  return usage
}

describe('structured Worker usage', () => {
  it('pins thread/start and turn/start and accepts only native app-server usage events', async () => {
    const sessionId = 'studio-worker'
    const requests: unknown[] = []
    let notify: CodexAppServerConnectionHandlers['onNotification']
    const adapter = new CodexStructuredSessionAdapter({
      resolveLaunch: async () => ({
        command: 'codex',
        args: ['app-server'],
        cwd: '/qa',
        codexHome: null,
        resumeThreadId: null
      }),
      readProcessStartTime: async () => 1000,
      captureTurnProcesses: async () => null,
      openConnection: async (_launch, handlers) => {
        notify = handlers?.onNotification
        return {
          pid: 123,
          closed: false,
          close: async () => true,
          notify: () => {},
          respond: () => {},
          respondWithError: () => {},
          request: async (method: string, params: unknown) => {
            requests.push({ method, params })
            return method === 'thread/start' ? safeThread : { turn: { id: turnId } }
          }
        } as never
      }
    })
    trackCodexWorkerUsage(sessionId, dispatch, model)
    await adapter.acquire({
      identity: {
        sessionId,
        workspaceId: 'qa',
        hostId: 'local',
        agent: 'codex',
        providerHandle: { kind: 'codex', threadId }
      },
      fence: 7,
      spawnToken: 'fixture',
      options: { model }
    })
    await expect(
      adapter.setOption({ sessionId, key: 'approvalPolicy', value: 'never', fence: 7 })
    ).rejects.toThrow('locked')
    const result = await adapter.dispatch({
      sessionId,
      clientMessageId: 'preamble',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Synthetic task' }]
      },
      fence: 7
    })
    expect(result.state).toBe('accepted')
    expect(requests).toMatchObject([
      { method: 'thread/start', params: { model, approvalsReviewer: 'user' } },
      { method: 'turn/start', params: { model } }
    ])
    const usage = codexWorkerUsage(sessionId)!
    usage.accept(dispatch, accepted())
    notify!('turn/started', started)
    notify!('thread/tokenUsage/updated', total)
    notify!('turn/completed', completed)
    expect(usage.receipt(dispatch)).toMatchObject({ model, turnId, outputTokens: 123 })
  })
  it.each([
    { approvalPolicy: 'never' },
    { approvalsReviewer: 'auto_review' },
    { sandbox: { type: 'dangerFullAccess' } },
    { sandbox: { type: 'externalSandbox' } },
    { sandbox: undefined },
    { sandbox: { type: 'workspaceWrite', networkAccess: true } }
  ])('refuses unsafe or missing effective provider permissions %j', async (overrides) => {
    const connection = { request: async () => ({ ...safeThread, ...overrides }) }
    await expect(
      openCodexThread(connection, { cwd: '/qa', resumeThreadId: null }, 1000, model)
    ).rejects.toThrow('restricted sandbox')
  })
  it('refuses unexpected launch flags before the app-server child can be started', async () => {
    const sessionId = 'studio-unsafe'
    let spawned = false
    const adapter = new CodexStructuredSessionAdapter({
      resolveLaunch: async () => ({
        command: 'codex',
        args: ['--dangerously-bypass-approvals-and-sandbox', 'app-server'],
        cwd: '/qa',
        codexHome: null,
        resumeThreadId: null
      }),
      openConnection: async () => {
        spawned = true
        throw new Error('unexpected spawn')
      }
    })
    trackCodexWorkerUsage(sessionId, dispatch, model)
    await expect(
      adapter.acquire({
        identity: {
          sessionId,
          workspaceId: 'qa',
          hostId: 'local',
          agent: 'codex',
          providerHandle: { kind: 'codex', threadId }
        },
        fence: 7,
        spawnToken: 'fixture',
        options: { model }
      })
    ).rejects.toThrow()
    expect(spawned).toBe(false)
  })
  it('requires a confirmed fresh model, accepted preamble turn, positive usage and completed turn', () => {
    const usage = worker()
    usage.observe('thread/tokenUsage/updated', total)
    expect(usage.receipt(dispatch)).toBeUndefined()
    usage.observe('turn/completed', completed)
    expect(usage.receipt(dispatch)).toBeUndefined()
    usage.accept(dispatch, accepted())
    expect(usage.receipt('ctx_other')).toBeUndefined()
    expect(usage.receipt(dispatch)).toEqual({
      dispatchId: dispatch,
      agent: 'codex',
      source: 'codex_app_server',
      model,
      turnId,
      outputTokens: 123
    })
    usage.observe('model/rerouted', { threadId, turnId, fromModel: model, toModel: 'other' })
    expect(usage.receipt(dispatch)).toBeUndefined()
  })
  it.each([
    ['other', 'openai'],
    [model, 'custom'],
    [model, undefined]
  ])('refuses model %s / provider %s drift', (name, provider) => {
    expect(() => new CodexWorkerUsage(dispatch, model).open(threadId, name, provider)).toThrow(
      'did not confirm'
    )
  })
  it.each([
    ['wrong thread', { ...total, threadId: 'another' }],
    ['wrong turn', { ...total, turnId: 'another' }],
    ['no output', { ...total, tokenUsage: { total: { outputTokens: 0 } } }],
    ['fractional count', { ...total, tokenUsage: { total: { outputTokens: 1.5 } } }],
    ['Worker prose', { ...total, tokenUsage: undefined, text: 'model=gpt-test; output=123' }]
  ])('ignores %s', (_, event) => {
    const usage = worker()
    usage.accept(dispatch, accepted())
    usage.observe('thread/tokenUsage/updated', event)
    usage.observe('turn/completed', completed)
    expect(usage.receipt(dispatch)).toBeUndefined()
  })
  it.each(['interrupted', 'failed'])('denies a %s turn even with usage', (status) => {
    const usage = worker()
    usage.accept(dispatch, accepted())
    usage.observe('thread/tokenUsage/updated', total)
    usage.observe('turn/completed', { threadId, turn: { id: turnId, status } })
    expect(usage.receipt(dispatch)).toBeUndefined()
  })
  it.each([accepted('another'), { ...accepted(), recovered: true as const }])(
    'refuses preamble drift',
    (row) => {
      const usage = worker()
      usage.accept(dispatch, row)
      usage.observe('thread/tokenUsage/updated', total)
      usage.observe('turn/completed', completed)
      expect(usage.receipt(dispatch)).toBeUndefined()
    }
  )
})

const testCommand = 'node --test --test-reporter=tap orders.test.mjs'
const tap =
  'TAP version 13\nok 1 - AC1\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\n'
const item = {
  type: 'commandExecution',
  id: 'c1',
  cwd: process.cwd(),
  command: testCommand,
  status: 'completed',
  exitCode: 0,
  aggregatedOutput: tap
}
function passive(items: unknown[], sourceTurn = turnId) {
  const usage = new CodexWorkerUsage(dispatch, undefined)
  usage.open(threadId, model, 'openai', process.cwd())
  usage.accept(dispatch, accepted())
  usage.observe('turn/started', started)
  for (const value of items) {
    usage.observe('item/completed', { threadId, turnId: sourceTurn, item: value })
  }
  usage.observe('thread/tokenUsage/updated', total)
  usage.observe('turn/completed', completed)
  return usage.receipt(dispatch)
}
it('binds a fresh unpinned model and standalone Node TAP result to the accepted dispatch', () => {
  const proof = passive([
    {
      ...item,
      command: `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "${
        testCommand
      }"`
    }
  ])
  expect(proof).toMatchObject({
    model,
    dispatchId: dispatch,
    outputTokens: 123,
    test: {
      command: testCommand,
      exitCode: 0,
      passed: 1,
      failed: 0,
      outputSha256: expect.stringMatching(/^[a-f0-9]{64}$/)
    }
  })
  expect(JSON.stringify(proof)).not.toContain('AC1')
})
const pwsh = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"'
const singleQuoted = { ...item, command: `${pwsh} -Command '${testCommand}'` }
it('recognizes the single-quoted PowerShell command emitted by Codex on Windows', () => {
  const windows = { ...singleQuoted, aggregatedOutput: tap.replaceAll('\n', '\r\n') }
  expect(passive([windows])?.test).toEqual(passive([{ ...windows, command: testCommand }])?.test)
  expect(
    passive([{ ...item, command: `${pwsh} -NoProfile -Command '${testCommand}'` }])?.test
  ).toMatchObject({ command: testCommand, passed: 1, failed: 0, exitCode: 0 })
})
it('rejects conflicting evidence and non-standalone PowerShell command strings', () => {
  expect(passive([item, singleQuoted])?.test).toBeUndefined()
  expect(passive([singleQuoted], 'another')?.test).toBeUndefined()
  for (const command of [
    `${pwsh} -Command '${testCommand}"`,
    `${pwsh} -Command "${testCommand}'`,
    `${pwsh} -Command '${testCommand}; echo other'`,
    `${singleQuoted.command} | Out-String`,
    `${singleQuoted.command} 'extra'`,
    `${pwsh} -Command '${testCommand}\nwhoami'`,
    `${pwsh} -Command 'node --test --test-reporter=tap ../orders.test.mjs'`
  ]) {
    expect(passive([{ ...item, command }])?.test).toBeUndefined()
  }
})
it('keeps nonzero TAP outcome separate from model success', () => {
  expect(
    passive([
      {
        ...singleQuoted,
        status: 'failed',
        exitCode: 1,
        aggregatedOutput: tap
          .replace('ok 1', 'not ok 1')
          .replace('pass 1', 'pass 0')
          .replace('fail 0', 'fail 1')
      }
    ])?.test
  ).toMatchObject({ exitCode: 1, passed: 0, failed: 1 })
})
it('rejects mixed identities, wrapped shell actions, duplicate commands, and incomplete output', () => {
  for (const inputs of [
    [item, item],
    [{ ...item, cwd: 'elsewhere' }],
    [{ ...item, command: `${testCommand}; echo fake` }],
    [{ ...item, aggregatedOutput: 'ok' }],
    [{ ...item, exitCode: null }]
  ]) {
    expect(passive(inputs)?.test).toBeUndefined()
  }
  expect(passive([item], 'another')?.test).toBeUndefined()
})
