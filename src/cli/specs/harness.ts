import type { CommandSpec } from '../command-spec'

const targeted = ['file', 'run', 'worktree', 'max-parallel', 'checkpoint', 'pause-after']
const studioFlags = ['studio', 'expected-digest', 'codex-model']
const studio =
  '[--studio <rehearsal.json> --expected-digest <binding-digest> --codex-model <model-id>]'
const recovery =
  '--file <path> --run <run-id> --worktree identity:<key> --checkpoint <dir> [--max-parallel <1-4>] [--pause-after <starts>]'

export const HARNESS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['harness', 'create'],
    summary: 'Draft a local implementation, test and review workflow. No model calls.',
    usage:
      'orca harness create --goal <text> --acceptance <text> --agent <codex|claude> [--reviewer <codex|claude>] [--constraints <text>] [--max-starts <1-3>] [--max-minutes <1-60>] [--estimate-limit-cents <n> [--codex-start-cents <n>] [--claude-start-cents <n>]] [--json]',
    allowedFlags: [
      'goal',
      'acceptance',
      'agent',
      'reviewer',
      'constraints',
      'max-starts',
      'max-minutes',
      'estimate-limit-cents',
      'codex-start-cents',
      'claude-start-cents'
    ],
    notes: [
      'Default output is an importable JSON document. --json wraps the document in result.',
      'Limits apply per approval and require a checkpoint. Supply an estimate in USD cents for each selected provider. Actual provider charges may exceed estimates.'
    ]
  },
  {
    path: ['harness', 'plan'],
    summary: 'Validate a local JSON, YAML or fenced Markdown workflow and preview its task order',
    usage:
      'orca harness plan --file <path> [--run <run-id> --worktree identity:<key> [--max-parallel <1-4>] [--checkpoint <new-dir> [--pause-after <starts>]]] [--json]',
    allowedFlags: targeted,
    notes: ['Review every instruction before staging tasks. Planning has no runtime effects.']
  },
  {
    path: ['harness', 'preflight'],
    summary:
      'Compare a reviewed Studio export with the current local Run, PBI.md and requested models',
    usage:
      'orca harness preflight --file <rehearsal.json> --run <run-id> --worktree identity:<key> [--codex-model <id>] [--claude-model <id>] [--expected-digest <prior-binding>] [--json]',
    allowedFlags: ['file', 'run', 'worktree', 'codex-model', 'claude-model', 'expected-digest'],
    notes: [
      'Read-only. Requires a dedicated empty Run. Specify a model for each agent used. No file is written and no execution approval is issued.'
    ]
  },
  {
    path: ['harness', 'supervise'],
    destructive: true,
    summary: 'Stage and launch workers on one explicitly approved local worktree',
    usage:
      'orca harness supervise --file <path> --run <run-id> --worktree identity:<key> [--max-parallel <1-4>] [--checkpoint <new-dir> [--pause-after <starts>]] --approve <execution-digest> [--json]',
    allowedFlags: [...targeted, 'approve'],
    notes: [
      'Use the executionDigest from a targeted plan and a dedicated empty Run. Workers may modify files and use provider credits. Supervision pauses on uncertainty without killing running workers.'
    ]
  },
  {
    path: ['harness', 'connect'],
    destructive: true,
    summary: 'Wait for local desktop approval on this bound coordinator and stream task progress',
    usage: `orca harness connect --file <path> --run <run-id> --worktree identity:<key> --checkpoint <dir> --digest <manifest-digest> [--max-parallel <1-4>] ${studio} [--json]`,
    allowedFlags: [
      'file',
      'run',
      'worktree',
      'checkpoint',
      'digest',
      'max-parallel',
      ...studioFlags
    ],
    notes: [
      'Keep this coordinator open. Each start or resume needs desktop confirmation. Pausing stops new dispatches only.',
      'Studio requires a separate reviewed export, its exact preflight binding and a matching v1 file. One structured Codex start per approval. Repeat the same flags for recovery.'
    ]
  },
  {
    path: ['harness', 'status'],
    summary: 'Check a local checkpoint against the current Run without scheduling work',
    usage: `orca harness status ${recovery} ${studio} [--json]`,
    allowedFlags: [...targeted, ...studioFlags]
  },
  {
    path: ['harness', 'report'],
    summary: 'Export a read-only workflow report from a checkpoint or saved JSON result',
    usage: `orca harness report ${recovery} ${studio} [--evidence details --json] [--json] | orca harness report --file <path> --receipt <result.json> [--json]`,
    allowedFlags: [...targeted, 'receipt', 'evidence', ...studioFlags],
    notes: [
      'Prints Markdown by default. Imported results are unverified. Detailed JSON includes potentially sensitive worker text and reported filenames from a live checkpoint.'
    ]
  },
  {
    path: ['harness', 'resume'],
    destructive: true,
    summary: 'Continue verified unfinished work with a new approval from harness status',
    usage: `orca harness resume ${recovery} --approve <resume-digest> [--json]`,
    allowedFlags: [...targeted, 'approve'],
    notes: [
      'Repeat the original options. Resume lifts the initial pause and can launch paid workers.'
    ]
  },
  {
    path: ['harness', 'apply'],
    destructive: true,
    summary: 'Stage reviewed tasks in the current empty local Run without starting workers',
    usage: 'orca harness apply --file <path> --run <run-id> --approve <digest> [--json]',
    allowedFlags: ['file', 'run', 'approve'],
    notes: [
      'Use a dedicated local coordinator. Task creation is sequential. Inspect partial results before recovery.'
    ]
  }
]
