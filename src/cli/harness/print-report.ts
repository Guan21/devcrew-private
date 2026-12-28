import { createHash } from 'node:crypto'
import {
  MAX_RECEIPT_BYTES,
  reportFromCheckpoint,
  reportFromReceipt,
  reportMarkdown
} from '../../shared/harness/report'
import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { executionTarget, readBoundedFile, type HarnessPlan } from './plan'
import type { VerifiedReport } from './repair'
import { supervise } from './supervise'

function invalid(reason: string): never {
  throw new RuntimeClientError('invalid_argument', reason)
}
function projectReceipt({ message, filesModified, dispatchId }: VerifiedReport, details: boolean) {
  if (!filesModified.every((file: unknown) => typeof file === 'string')) {
    invalid('Invalid worker file list.')
  }
  return {
    dispatchId,
    messageId: message.id,
    modifiedFileCount: filesModified.length,
    summarySha256: createHash('sha256').update(message.body).digest('hex'),
    ...(details ? { workerSummary: message.body, reportedFiles: filesModified } : {})
  }
}

export async function printExecutionReport(context: HandlerContext, plan: HarnessPlan) {
  const { flags, json, cwd } = context
  const details = flags.has('evidence')
  if (details && (flags.get('evidence') !== 'details' || !json || flags.has('receipt'))) {
    invalid('Use --evidence details only with --json and a live checkpoint.')
  }
  if (flags.has('receipt')) {
    if (
      [
        'run',
        'worktree',
        'max-parallel',
        'checkpoint',
        'pause-after',
        'studio',
        'expected-digest',
        'codex-model'
      ].some((k) => flags.has(k))
    ) {
      invalid('Choose either a saved receipt or a live checkpoint.')
    }
    const file = getRequiredStringFlag(flags, 'receipt')
    let report
    try {
      report = reportFromReceipt(plan, readBoundedFile(cwd, file, MAX_RECEIPT_BYTES))
    } catch {
      invalid('Expected a matching Harness JSON result up to 256 KiB.')
    }
    console.log(
      json ? JSON.stringify({ ok: true, result: report }, null, 2) : reportMarkdown(report)
    )
    return
  }
  const target = executionTarget(context, plan)
  const from = process.env.ORCA_TERMINAL_HANDLE
  if (!target.checkpoint || !from || process.env.ORCA_CLI_CWD || context.client.isRemote) {
    invalid('Use a bound local coordinator and repeat the original checkpoint options.')
  }
  const receipts: ReturnType<typeof projectReceipt>[] = []
  const status = await supervise(
    context,
    plan,
    target,
    from,
    async () => invalid('Report generation cannot stage work.'),
    'status',
    undefined,
    (verified) => {
      receipts.push(projectReceipt(verified, details))
    }
  )
  const report = reportFromCheckpoint(plan, status)
  if (receipts.length !== report.completed) {
    invalid('Missing worker evidence.')
  }
  if (json) {
    const { studioDigest } = status
    const modelEvidence = status.modelEvidence?.map(({ test, ...model }) => ({
      ...model,
      ...(test && {
        test: {
          exitCode: test.exitCode,
          passed: test.passed,
          failed: test.failed,
          outputSha256: test.outputSha256,
          ...(details && { command: test.command })
        }
      })
    }))
    console.log(
      JSON.stringify(
        { ok: true, result: { ...report, receipts, studioDigest, modelEvidence } },
        null,
        2
      )
    )
    return
  }
  const lines = receipts.map(
    (r) => `| ${r.dispatchId} | ${r.messageId} | ${r.modifiedFileCount} | ${r.summarySha256} |`
  )
  console.log(
    [
      reportMarkdown(report),
      ...(status.studioDigest || status.modelEvidence?.length
        ? [
            ...(status.studioDigest ? [`Studio binding SHA-256: ${status.studioDigest}`] : []),
            ...(status.modelEvidence ?? []).map(
              (e) =>
                `- ${e.id} · ${e.dispatchId} · ${e.model} · ${e.outputTokens} output tokens · turn SHA-256 ${e.turnDigest}`
            ),
            ''
          ]
        : []),
      '## Rechecked worker receipts',
      '',
      '| Dispatch | Message | Reported files | Summary SHA-256 |',
      '| --- | --- | --- | --- |',
      ...lines,
      ''
    ].join('\n')
  )
}
