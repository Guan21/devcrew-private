# DevCrew local Codex execution bridge (Private Issue #20)

The GitHub connector prepares pinned tasks; a worker started on the execution host invokes the installed Codex CLI, checks its result and posts a compact status to Private Issue #20. The connector cannot start programs on the Owner's PC. Once this worker is running, the Owner does not need to copy task logs or PR links between conversations.

Current acceptance: the bounded read-only Windows pipeline passed at d54a235d7 on 2026-11-01 (Issue #20, comment 6549830781). Native tools worked without new UAC/setup. The next active task is the [bounded publication acceptance in Issue #23](https://github.com/Guan21/devcrew-private/issues/23); its real repair/push/Draft outcome is pending. The watcher was stopped after the previous bounded run.

## One-time local Codex bootstrap

Give the local Codex session this complete task once:

> Execute the complete local takeover task in private Issue #23 using the latest PR #21 Worker head and its one-file format fixture. Run and verify the real Worker publication path, post actual results directly to #20/#23, and handle repairable Worker issues in that same session. Preserve original work/reports/policy. Do not manually publish the fixture to simulate success, merge, deploy or enable Actions/live Source. Do not repeat UAC setup when actual native tools already work.

Prerequisites: Node 24, Git, authenticated gh for the private repository, authenticated Codex CLI, and frozen project dependencies including esbuild. Ordinary local execution privileges are sufficient; the bootstrap does not install a service, scheduled task or autostart entry.

On Windows, worker Git commands set `core.longpaths=true` for that invocation only so deeply nested task worktrees can be checked out. No repository or global Git configuration is changed.

The bootstrap runs the repository's focused worker tests, Oxlint and Oxfmt, verifies a clean worktree, and starts the watcher through the existing spawnProcess implementation. It waits for the child to acknowledge ownership of a lock under the repository's shared Git directory (resolved using git rev-parse --git-common-dir). Linked worktrees therefore use the same lock. The lock/PID marker is Git metadata; local session files and logs stay under ignored .context/devcrew-local-codex/. Reboot or stopping the process ends polling. A stale lock is deliberately not stolen: inspect local process/worktree state before removing it.

Manual foreground equivalents, for diagnosis:

```text
node config/scripts/devcrew-local-codex-worker.mjs --once --publish-status --publish-drafts --task-id g2-format-autodraft-20261101-v1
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

CLI exit zero is not successful inspection. The worker requests JSONL events plus a final status/headSha schema. Admission requires a completed turn, at least one successful command execution, and a completed structured result with the exact pinned HEAD. Absent tools, blocked results, wrong HEAD, malformed output or error/failed events fail the codex-evidence step. This establishes execution evidence, not independent security approval of the model's conclusions. See the [official non-interactive-mode documentation](https://learn.chatgpt.com/docs/non-interactive-mode).

Only the Codex child receives per-task OMX_ROOT and OMX_STATE_ROOT overrides targeting .context/devcrew-local-codex/runtime/<task-id>, outside the source worktree; the inherited OMX_TEAM_STATE_ROOT is cleared. Authentication, CODEX_HOME and sandbox selection are unchanged. The upstream [OMX path resolver](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/src/utils/paths.ts) supports these root overrides, but compatibility with the installed OMX version/hooks is not established by unit tests. Bootstrap and both task integrity gates reject a physical .omx path independently of Git status, including files and dangling links. No worker ignore rule, cleanup of existing state or file-integrity exemption is added.

The native Recovery run found that installed OMX 0.12.5 ignored these overrides; local tooling was updated to 0.21.43, and actual hook/Codex execution placed state outside source. That version also automatically appends .omx/ to the shared Git info/exclude. This can hide state from git status, so the physical-path fence is mandatory even when Git reports a clean tree. Preserve any generated source state for diagnosis. Inspect local excludes after a bounded run and remove only a rule proven to have been added by that run; do not remove owner-authored rules or delete existing .omx state. The observed Recovery side effect was backed up and removed, restoring visibility of the original workspace's pre-existing state.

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

Historical recovery-edit verification on Linux/Node 24.22.1: 4 test files, 113 PASS / 20 Windows-only SKIP (133 total); Vitest 4.1.11, Oxlint 1.80.0 and Oxfmt 0.65.0. Oxlint and scoped Oxfmt PASS. The test harness used the fetched source files and an isolated Vitest configuration, not the full repository setup; no fresh full-project typecheck or native Windows pilot was performed here for the recovery edits.

These are focused bridge checks, not a full repository integration run. G2 PR #22 already records its own exact-content offline QA. The earlier d1001c9 source tasks failed at setup/admission as recorded below. Their receipts remain failures. Later d54a235d7 Windows recovery and the fresh 2026-11-01 read-only revalidation passed; those results do not certify subsequent publication edits.

Keep integration #12, private CI isolation #8, source authorization #151, native E2E #153 and V1/release #148 separate. No GitHub Actions enablement, live Source, merge, deploy or production-readiness claim is implied.

## Historical recovery after the observed Windows sandbox block

The Windows pilot at 4b9c070 recorded 148 passing Worker tests, typechecks, lint/format and scanner checks. Its actual source task remained BLOCKED/FAIL: elevated sandbox initialization reported orchestrator_helper_launch_canceled / ShellExecuteExW 1223, and .omx/ was generated in the QA worktree. Checkout, Codex invocation and automatic result delivery were observed; target-source deterministic QA was not exercised. The watcher was stopped and exit verified in Issue #20. Do not relabel that run PASS.

The original Owner gate was interactive native Windows sandbox initialization; it is not an active gate after the successful 2026-11-01 tool probe. If native tooling fails again, use the local interactive setup flow. Open the installed Codex locally and complete the setup shown there, approving the administrator/UAC request if permitted. Keep the ordinary Codex session and its requested sandbox policy; do not run the whole Worker elevated, switch to danger-full-access, or silently downgrade the sandbox. The installed 0.163.0 CLI was observed not to expose sandbox setup; do not prescribe that newer command. If machine policy blocks provisioning, an administrator must resolve it. This action cannot be granted through the GitHub task queue or a chat reply. See the [official Windows sandbox troubleshooting guide](https://learn.chatgpt.com/docs/windows/windows-sandbox).

The following is an archived recovery task, not a current execution instruction. Its IDs have completed and must never be replayed. Use Issue #23 for the active continuation:

> Fetch the latest PR #21 head and run from a clean dedicated primary worktree, preserving existing work and failed reports. Follow this Recovery section. First verify an ordinary sandboxed read-only command works interactively. Then run the focused bridge checks, verify the new shared lock and per-task OMX state isolation without ignoring .omx/, and post a new exact-schema owner QA task to Issue #20 with ID g2-sandbox-recovery-20261031-v1, branch fix/116-g2-format-only-integration, SHA d1001c90481ae4dc877f8852512d91220a4b9dbf, and a goal to inspect the pinned HEAD/inventory and report the structured completed/blocked outcome. Do not reuse either failed ID or launch older queue entries. Run bootstrap, inspect the matching new automatic receipt here directly, and diagnose repairable PR #21 problems in this session. Post actual verification and the Worker SHA to Issue #20. Stop again if OS permission is still blocked. No merge, Actions/Source activation, deployment or sandbox bypass.

This archived task is not executable. Source PR #22 remains unchanged. Current publication acceptance uses a new ID and separate fixture branch as described below.

## Bounded automatic publication acceptance (Issue #23)

The current task is g2-format-autodraft-20261101-v1: mode repair, publish true, one allowlisted path src/shared/github/selected-pr-graphql-projection.ts. Its fixture branch review/20-auto-draft-acceptance-20261101 is pinned at 965dbb1b354798f8be7ce2eda7f42897853c062c, a child of accepted source d1001c9. Only historical formatting was restored; Babel AST/comments are equal and Oxfmt reproduces the accepted file exactly. This fixture must never be merged.

Codex must make the actual repair and the parent must perform the actual commit/push/Draft creation. The expected output branch is fix/local-codex-g2-format-autodraft-20261101-v1, targeted only at the fixture branch. The repair commit must have the seed as parent, change exactly one file, and restore the entire Git tree to aef49d6ed90ecdecb4b569575570d2fea35f24b5. Full criteria and the single local takeover task are in [Issue #23](https://github.com/Guan21/devcrew-private/issues/23). Queueing alone is not execution.

Publication now prepares the original Husky wrappers because frozen install intentionally skips prepare. It accepts only the reviewed Husky-only prepare script and existing core.hooksPath=.husky/_. Custom/disabled hooks or unsafe runtime directories fail closed; the Worker does not replace user hook policy. A host husky/init.sh startup file or ambiguous startup location blocks publication rather than running or overriding custom policy. Generated .husky/_ must be fresh: existing files, hardlinks and symlinks are not overwritten. The normal prepare script is run with its Git configuration writes redirected to a task-local GIT_CONFIG file, leaving shared repository configuration unchanged. Generated original hook wrappers stay in their normal .husky/_ location; no source .omx ignore/exemption is introduced.

The commit gets a private, bounded native Git Trace2 file. Publication requires the configured .husky/_/pre-commit entry and a matching child_start/child_exit with code zero (Git session and child ID matched), in addition to the unchanged checked tree/bytes and post-commit physical OMX fence. Startup policy and core.hooksPath are rechecked around commit. Hook execution failure, missing evidence, hook/source drift or ignored source .omx prevents push. The trace records Git hook-entry execution; it is not a certification of arbitrary user hook internals. Raw trace stays local. This uses [Git's existing Trace2 interface](https://git-scm.com/docs/api-trace2/2.22.1), available before the repository's Git 2.25 baseline.

Latest focused publication verification on Linux/Node 24.22.1: 5 files, 133 PASS / 20 Windows-only SKIP (153 total), scoped Oxlint/Oxfmt and syntax PASS. Real local Git commits/hooks exercised success, failure, source drift, ignored OMX, missing runtime and shared-config preservation; Corepack/Husky installation and remote GitHub writes were controlled test adapters. No fresh Windows publication or authenticated push/Draft PASS is claimed for these changes. The previous Windows 168-test/read-only PASS remains historical evidence for d54a235d7.
