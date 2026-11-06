export function workerPrompt(task) {
  return [
    'Follow AGENTS.md. This detached worktree is your primary working directory.',
    'Do not read/edit another worktree or production credentials. Keep apps hidden.',
    'Never commit, push, merge, deploy, enable Actions or activate live GitHub Source.',
    `Mode: ${task.mode}; pinned SHA: ${task.sha}.`,
    task.mode === 'qa'
      ? 'Read-only inspection. Do not edit files or run write-requiring tests.'
      : 'Repair only the task scope. Do not weaken tests or change checker configuration.',
    task.files ? `Allowed edits: ${task.files.join(', ')}` : '',
    task.resultFormat === 'audit'
      ? 'Return findings (path, line, severity, message) and limitations in the required audit schema. No raw snippets, secrets or credentials. Findings are advisory, never approval.'
      : '',
    task.auditScope === 'worker'
      ? 'Worker audit references: only config/scripts/devcrew-local-codex-*.mjs (including .test.mjs) and docs/reference/devcrew-local-codex-worker.md. No product-source findings or unrelated config references.'
      : task.resultFormat === 'audit'
        ? 'Product audit references: only src/ TS, TSX or MJS source paths.'
        : '',
    task.typecheck === 'deferred'
      ? 'The parent runs scoped local checks and saves a local patch with full validation pending.'
      : 'The parent worker runs deterministic checks and handles permitted publication.',
    task.typecheck === 'isolated-ci'
      ? 'Full Node/Web typechecks and builds belong to parent CI. Do not run tsc, tsgo, typecheck, tc, build, or wrapper scripts that invoke them on this host. Use direct node_modules/vitest/vitest.mjs with explicit focused test files and --maxWorkers=1; avoid package wrappers that start full checks.'
      : task.typecheck === 'deferred'
        ? 'Local-only development: full Node/Web typechecks and builds are deferred. Do not run tsc, tsgo, typecheck, tc, build, or package test wrappers. Use direct node_modules/vitest/vitest.mjs with explicit focused test files and --maxWorkers=1. The result is a local artifact awaiting full validation.'
        : '',
    'Use your command tool to read git HEAD and inspect this worktree inventory.',
    'Run one command at a time and wait for its actual completion, including any required wait-tool calls, before starting another command.',
    'Return status completed with the observed headSha only after successful inspection; otherwise return blocked with an empty headSha.',
    `Goal: ${task.goal}`
  ].join('\n\n')
}
