import { isHarnessPlacement } from '../../shared/harness/preview'
import type { HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { pinCoordinator } from './coordinator-binding'
import { readBoundedFile } from './plan'
import { MAX_STUDIO_BYTES, studioPreflight, StudioPreflightError } from './studio-preflight'
import { Pause } from './worker-proof'

const hints = {
  invalid_rehearsal: 'Reopen the Studio export, resolve blocking issues and review it again.',
  invalid_binding: 'Verify the dedicated Run and registered secondary worktree.',
  invalid_models: 'Name a specific model for each agent in the workflow.',
  unsafe_worktree: 'Use a verified local secondary worktree without redirected directories.',
  pbi_missing: 'PBI.md is missing from the target worktree. Nothing was written.',
  pbi_unverifiable: 'Cannot verify the exact bytes of PBI.md. Nothing was written.',
  pbi_mismatch: 'PBI.md differs from the reviewed input. The existing file was left intact.',
  binding_changed: 'The reviewed input, workflow, target or model changed. Review again.'
}

export async function preflightCommand({ flags, client, cwd }: HandlerContext) {
  const run = getRequiredStringFlag(flags, 'run')
  const worktree = getRequiredStringFlag(flags, 'worktree')
  const file = getRequiredStringFlag(flags, 'file')
  const from = process.env.ORCA_TERMINAL_HANDLE
  if (
    !from ||
    process.env.ORCA_CLI_CWD ||
    client.isRemote ||
    !isHarnessPlacement(run, worktree, '1')
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use the current local coordinator, its dedicated empty Run and a registered local secondary worktree.'
    )
  }
  const models = {
    codex: getOptionalStringFlag(flags, 'codex-model'),
    claude: getOptionalStringFlag(flags, 'claude-model')
  }
  const expectedDigest = getOptionalStringFlag(flags, 'expected-digest')
  if (flags.has('expected-digest') && !expectedDigest?.match(/^[a-f0-9]{64}$/)) {
    throw new RuntimeClientError('invalid_argument', 'Provide the complete prior binding digest.')
  }
  try {
    const binding = await pinCoordinator(client, { run, worktree }, from, () => 0)
    const empty = new Map()
    async function observe() {
      await binding.taskRows(empty)
      await binding.checkHistory(empty)
      await binding.check()
    }
    const inspect = (expected?: string) =>
      studioPreflight({
        rehearsal: readBoundedFile(cwd, file, MAX_STUDIO_BYTES),
        run,
        worktree,
        pinned: { ...binding.pinned, path: binding.path },
        runtimeId: binding.runtimeId,
        models,
        expectedDigest: expected
      })
    await observe()
    const first = inspect(expectedDigest)
    await observe()
    return inspect(first.bindingDigest)
  } catch (error) {
    if (error instanceof StudioPreflightError) {
      throw new RuntimeClientError('harness_preflight_failed', hints[error.code], {
        reason: error.code
      })
    }
    if (error instanceof RuntimeClientError) {
      throw error
    }
    if (error instanceof Pause) {
      throw new RuntimeClientError(
        'harness_preflight_failed',
        'The local Run, worktree or empty task history could not be verified.',
        { reason: error.message }
      )
    }
    throw new RuntimeClientError(
      'harness_preflight_failed',
      'Cannot verify the Studio export and local binding. No work was started.'
    )
  }
}
