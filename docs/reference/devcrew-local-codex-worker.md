# DevCrew local Codex execution bridge (Private Issue #20)

The GitHub connector prepares pinned tasks; a worker started on the execution host invokes the installed Codex CLI, checks its result and posts a compact status to Private Issue #20. The connector cannot start programs on the Owner's PC. Once this worker is running, the Owner does not need to copy task logs or PR links between conversations.

## One-time local Codex bootstrap

Give the local Codex session this complete task once:

> Use E:\\github\\devcrew-private-work as the primary repository. Preserve any unrelated local work. Fetch Private PR #21 and use its chore/20-local-codex-worker-pilot branch in a clean dedicated worktree; do not alter PR #22 or company-work. Read AGENTS.md and this document. Restore the frozen dependencies if needed, then run node config/scripts/devcrew-local-codex-bootstrap.mjs. The bootstrap checks worker tests/lint/format and starts a hidden local worker with status reporting and explicitly scoped Draft publication enabled. Wait for the queued g2-post-format-20261031 task result on Private Issue #20. If a local bootstrap problem is repairable within PR #21, diagnose and fix it, run the checks, commit/push only that branch and retry with a fresh task ID when needed. Write the actual outcome directly to Issue #20; do not ask the Owner to carry logs or links back. Do not merge, enable Actions/live Source, deploy or bypass host permissions. If login or OS permission truly requires the Owner, record the exact remaining step and stop there.

Prerequisites: Node 24, Git, authenticated gh for the private repository, authenticated Codex CLI, and frozen project dependencies including esbuild. Ordinary local execution privileges are sufficient; the bootstrap does not install a service, scheduled task or autostart entry.

On Windows, worker Git commands set `core.longpaths=true` for that invocation only so deeply nested task worktrees can be checked out. No repository or global Git configuration is changed.

The bootstrap runs the repository's focused worker tests, Oxlint and Oxfmt, verifies a clean worktree, and starts the watcher through the existing spawnProcess implementation. It waits for the child to acknowledge ownership of the worker lock. The worker remains active while that local Node process is running; reboot or stopping the process ends polling. Its PID and log stay under ignored .context/devcrew-local-codex/. A stale lock is deliberately not stolen: inspect local process/worktree state before removing it.

Manual foreground equivalents, for diagnosis:

```text
node config/scripts/devcrew-local-codex-worker.mjs --once --publish-status --task-id g2-post-format-20261031
node config/scripts/devcrew-local-codex-worker.mjs --watch --publish-status --publish-drafts
```

## Task and execution contract

Only owner-authored comments on Private Issue #20 with the exact DEVCREW_LOCAL_CODEX_TASK_V1 prefix are considered. The original five-field task remains valid:

```json
{
  "branch": "fix/116-g2-format-only-integration",
  "goal": "Inspect the offline G2 security boundary without modifying files.",
  "id": "g2-post-format-20261031",
  "mode": "qa",
  "sha": "d1001c90481ae4dc877f8852512d91220a4b9dbf"
}
```

Branch names must be approved feature/fix/review/chore refs and the SHA must match the remote branch exactly. ID reuse or editing a completed task is refused. A global repository lock prevents two workers from running tasks concurrently. Every task gets a detached worktree, which is the Codex primary directory. No source checkout is switched in the Owner's working tree.

Codex receives the goal via stdin with global approval policy never and the requested read-only/workspace-write sandbox. This is not a general permission bypass. The wrapper uses the repository's existing runProcess/spawnProcess and Windows shim resolver, bundled in memory with the existing esbuild dependency. It does not use shell:true or add another child-process implementation.

The parent installs frozen dependencies with prefer-offline and ignore-scripts (no dependency lifecycle/native rebuild), then runs affected tests with maxWorkers=2, the Node and config/tsconfig.tc.web.json Web typechecks, changed-code Oxlint/Oxfmt and the corporate scanner. Missing native prerequisites produce a real failed check. Later checks, including the scanner, still run after a test/lint failure. QA source edits, changed HEAD, deleted/unsafe validation paths or source drift during checks fail the task.

## Explicit Draft publication

For a repair to publish, both conditions are required:

- Start the worker with --publish-drafts.
- The owner task has mode repair, publish true and an exact files allowlist (1–20 distinct TS/TSX paths under src/main, src/preload, src/renderer or src/shared).

These are exactly two additional task keys; other schemas are rejected. Workflow/config/secret paths and traversal are refused. Example:

```json
{
  "branch": "fix/116-g2-format-only-integration",
  "files": ["src/shared/github/selected-pr-graphql-projection.ts"],
  "goal": "Repair the explicitly described offline regression without weakening tests.",
  "id": "example-repair-unique-id",
  "mode": "repair",
  "publish": true,
  "sha": "d1001c90481ae4dc877f8852512d91220a4b9dbf"
}
```

The example is not a queued task and does not authorize changing that file now. Codex itself is told not to commit or push. The parent checks staged and unstaged paths, all offline checks, regular files confined to the worktree, the exact private GitHub remote, the pinned base and validated source bytes. It commits only allowlisted paths using original hooks. Hook/tree/content drift prevents pushing. It pushes a new fix/local-codex-<task-id> branch without force and creates a Draft targeted at the pinned source branch. No-change repairs create no empty commit or PR. Draft publication is not a code/security approval or merge gate.

The worker does not implement unlimited repair retries. A completed failed task is retained; a reviewed new attempt requires a new task ID. A crash or partial publication is retained for inspection rather than silently overwritten.

## Automatic result delivery

Reports retain local check output under ignored .context. Only task ID, pinned SHA, PASS/FAIL, failed step names and an optional validated private Draft URL are posted. Raw logs, source diffs, local paths and credentials are not uploaded. Atomic report writes separate execution from delivery: a failed GitHub status POST is retried on later polls without rerunning Codex/tests; matching already-posted bodies avoid duplicates after a lost response.

A failed task returns a nonzero --once exit. Missing reports, failed setup and unobserved native/Windows behavior must never be called PASS. The execution host owns the observed result; loss of contact is not proof that a process exited.

## Validation and remaining gates

2026-10-31 changes address the old shell:true path, generic spawn failure output, wrong Web config, default test parallelism, failed-task exit handling, replay/delivery loss and worktree scope ambiguity. New contract tests cover execution, failure, replay, source drift, Draft boundaries and the bootstrap; a real Linux Node child verifies literal argv/stdin through the reused transport. Existing Windows command-line/shim tests are also exercised on Linux; Windows-only cases remain skipped and require the actual local pilot.

Observed focused verification on Linux/Node 24.22.1: 4 test files, 99 PASS / 19 Windows-only SKIP (118 total); Vitest 4.1.11, Oxlint 1.80.0 and Oxfmt 0.65.0. Oxlint and scoped Oxfmt PASS. The test harness used the fetched source files and an isolated Vitest configuration, not the full repository setup; no full-project typecheck or native Windows pilot was performed here.

These are focused bridge checks, not a full repository integration run. G2 PR #22 already records its own exact-content offline QA. The new post-format task is queued on its d1001c9 head; no local execution is claimed until an actual worker report arrives.

Keep integration #12, private CI isolation #8, source authorization #151, native E2E #153 and V1/release #148 separate. No GitHub Actions enablement, live Source, merge, deploy or production-readiness claim is implied.
