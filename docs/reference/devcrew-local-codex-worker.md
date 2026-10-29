# DevCrew local Codex worker pilot (Private Issue #20)

This is an opt-in **local** automation bridge. ChatGPT's GitHub connection cannot directly execute Windows programs. Once the Owner starts this worker on their own PC, it polls only a designated Private GitHub issue for owner-authored, pinned tasks and invokes the existing Codex CLI in a **separate detached Git worktree**. No Windows service or GitHub Actions is installed.

## Bootstrap — one-time Owner participation

Prerequisites: Windows, Node 24, Git, authenticated `gh` with access to `Guan21/devcrew-private`, locally authenticated `codex.cmd`, and `corepack.cmd pnpm` matching the project's lockfile. Use an ordinary, non-admin Windows user; do not run in an environment with production secrets.

From a **clean** `E:\github\devcrew-private-work` worktree:

```powershell
git fetch origin
git switch chore/20-local-codex-worker-pilot
git pull --ff-only
corepack.cmd pnpm exec vitest run --config config/vitest.config.ts config/scripts/devcrew-local-codex-worker.test.mjs
corepack.cmd pnpm exec oxlint config/scripts/devcrew-local-codex-worker.mjs config/scripts/devcrew-local-codex-worker.test.mjs
corepack.cmd pnpm exec oxfmt --check config/scripts/devcrew-local-codex-worker.mjs config/scripts/devcrew-local-codex-worker.test.mjs

# First controlled delivery: perform the pinned, owner-authored read-only QA task once.
node config/scripts/devcrew-local-codex-worker.mjs --once --publish-status
```

After successful Owner inspection and permission review, optionally keep the **same process** active:

```powershell
node config/scripts/devcrew-local-codex-worker.mjs --watch --publish-status
```

Press Ctrl+C to stop. The 90-second polling loop exists only while the command runs. No scheduled tasks, services, autostart or permanent remote shell are created.

## Trusted task format

The worker considers only GitHub comments on [Private Issue #20](https://github.com/Guan21/devcrew-private/issues/20). The sender must be `Guan21` with GitHub `OWNER` association. The body must be exactly the following prefix plus a JSON object with only five recognized fields:

```text
DEVCREW_LOCAL_CODEX_TASK_V1
{"branch":"fix/116-g2c6-add-repo-prepublication-feature-off","goal":"Inspect and validate the G2 feature-off tests using offline fixtures. Do not modify files.","id":"g2-offline-qa-pilot","mode":"qa","sha":"2c03e814773c5c653dffe15b3298e26dfad6af8a"}
```

The branch must use an approved `fix/`, `feature/`, `review/` or `chore/` prefix, never `main` or `company-work`. The SHA must be a complete immutable 40-hex commit. A new task must have a new ID.

- `qa` invokes Codex with read-only sandbox (no source modification).
- `repair` invokes Codex with workspace-write sandbox, but no privilege escalation, commit, push, PR creation or deployment.
- The runner installs the existing frozen dependency graph, then performs deterministic changed-test Vitest, Node/Web typechecks, file-scoped Oxlint/Oxfmt, and the Corporate forbidden endpoint scan.
- New/modified worktree files are added to the validation set. Test evidence is recorded in ignored `.context/devcrew-local-codex/<task-id>.json`. The worktree is intentionally retained for inspection.
- When `--publish-status` is explicitly set, the worker posts **only** the task ID, pinned SHA, PASS/FAIL and failing step names as a private Issue comment. Raw logs, source diffs, tokens and paths outside the repo are never uploaded.

The first pilot does NOT auto-create GitHub PRs or apply changes back to the original worktree. Automated publishing and full repair retries require a separate reviewed extension.

## Hard boundaries

A GitHub issue task is not permission to override user/host isolation, run untrusted external services, enable Actions, consume corporate credentials or bypass approvals. Sandbox modes and OWNER comment checks reduce, but do not eliminate, prompt-injection, malicious dependency or account compromise risks. `pnpm install` can run dependency lifecycle scripts; use an isolated ordinary-user machine. The Codex model uses network/token resources even when file modifications are sandboxed; `pnpm` may need a cache/network.

No default-on live GitHub selected-PR Source, no background polling inside DevCrew, no automatic merge/release, and no real installed native QA are implied. Keep Private CI [#8](https://github.com/Guan21/devcrew-private/issues/8), G2 integration [#12](https://github.com/Guan21/devcrew-private/issues/12) and public #151/#153/#148 gates separate.

A passing local worker run is not a remote CI/security/production proof.
