import type { CommandSpec } from '../command-spec'

export const HARNESS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['harness', 'create'],
    summary: 'Draft a local implementation, test and review workflow. No model calls.',
    usage:
      'orca harness create --goal <text> --acceptance <text> --agent <codex|claude> [--reviewer <codex|claude>] [--constraints <text>] [--json]',
    allowedFlags: ['goal', 'acceptance', 'agent', 'reviewer', 'constraints'],
    notes: ['Default output is an importable JSON document. --json wraps the document in result.']
  },
  {
    path: ['harness', 'plan'],
    summary: 'Validate a local JSON, YAML or fenced Markdown workflow and preview its task order',
    usage:
      'orca harness plan --file <path> [--run <run-id> --worktree identity:<key> [--max-parallel <1-4>]] [--json]',
    allowedFlags: ['file', 'run', 'worktree', 'max-parallel'],
    notes: ['Review every instruction before staging tasks. Planning has no runtime effects.']
  },
  {
    path: ['harness', 'supervise'],
    destructive: true,
    summary: 'Stage and launch workers on one explicitly approved local worktree',
    usage:
      'orca harness supervise --file <path> --run <run-id> --worktree identity:<key> [--max-parallel <1-4>] --approve <execution-digest> [--json]',
    allowedFlags: ['file', 'run', 'worktree', 'max-parallel', 'approve'],
    notes: [
      'Use the executionDigest from a targeted plan and a dedicated empty Run. Workers may modify files and use provider credits. Supervision pauses on uncertainty without killing running workers.'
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
