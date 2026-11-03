import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditProperties, validateAudit } from './devcrew-local-codex-audit.mjs'

export function requireExternalOmxState(worktree) {
  if (lstatSync(join(worktree, '.omx'), { throwIfNoEntry: false })) {
    throw new Error('OMX state must stay outside the source worktree')
  }
}

export function createCodexContext(home, id, audit = false) {
  const runtime = join(home, 'runtime', id)
  mkdirSync(runtime, { recursive: true })
  const schema = join(runtime, 'result-schema.json')
  writeFileSync(
    schema,
    JSON.stringify({
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['completed', 'blocked'] },
        headSha: { type: 'string' },
        ...(audit ? auditProperties : {})
      },
      required: ['status', 'headSha', ...(audit ? ['findings', 'limitations'] : [])],
      additionalProperties: false
    })
  )
  return {
    schema,
    env: { OMX_ROOT: runtime, OMX_STATE_ROOT: runtime, OMX_TEAM_STATE_ROOT: undefined }
  }
}

export function requireCodexEvidence(output, sha, audit = false, auditScope = 'product') {
  let events
  try {
    events = output
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  } catch {
    throw new Error('Codex did not return valid JSONL execution evidence')
  }
  if (
    events.some(
      (event) =>
        !event || typeof event !== 'object' || ['error', 'turn.failed'].includes(event.type)
    )
  ) {
    throw new Error('Codex returned failed execution evidence')
  }
  const completed = events.filter((event) => event.type === 'item.completed')
  const commands = completed.filter(
    (event) =>
      event.item?.type === 'command_execution' &&
      event.item.status === 'completed' &&
      event.item.exit_code === 0
  )
  const message = completed.findLast((event) => event.item?.type === 'agent_message')
  let result
  try {
    result = JSON.parse(message?.item?.text ?? '')
  } catch {
    throw new Error('Codex result is absent or does not match the required schema')
  }
  if (
    !events.some((event) => event.type === 'turn.completed') ||
    commands.length === 0 ||
    result.status !== 'completed' ||
    result.headSha !== sha ||
    Object.keys(result).sort().join(',') !==
      (audit ? 'findings,headSha,limitations,status' : 'headSha,status')
  ) {
    throw new Error('Codex inspection remains unverified despite CLI completion')
  }
  return {
    successfulCommands: commands.length,
    headSha: result.headSha,
    ...(audit
      ? {
          audit: validateAudit(
            { findings: result.findings, limitations: result.limitations },
            auditScope
          ),
          ...(auditScope === 'worker' ? { auditScope } : {})
        }
      : {})
  }
}
