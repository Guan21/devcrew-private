# DevCrew Private GitHub Actions restoration — source audit and hard gate

**Scope:** `Guan21/devcrew-private`, independent private repository. This is a source-level preparation document, **not** authorization to enable GitHub Actions, deploy infrastructure, merge a PR, or activate Project Source.

Tracker: [Private #8](https://github.com/Guan21/devcrew-private/issues/8). Migration: [Private #1](https://github.com/Guan21/devcrew-private/issues/1).

## Snapshot checked 2026-10-29

- Repository Actions globally **disabled**: Owner's last reported read-only GitHub API result was `{"enabled":false}`; this must be checked again immediately before any state change. The connector cannot independently read this administration endpoint.
- Source files: **63** `.github/workflows/*.yml|*.yaml` at `main`, **64** at `company-work`; the single `company-work`-only file is `corporate-vm-egress.yml`. This branch is based on `company-work`.
- The `main` workflow definitions were read individually through the GitHub connector for this inventory. Filename/event declarations and basic static token/secret references were inspected; job graph, transitive third-party behavior, remote status and effective access **have not** been exhaustively validated.
- GitHub Private repo rulesets read returned HTTP 403 with an upgrade/plan notice. Branch protection read returned 403 due to integration permissions. Do **not** assume branch protection or required status checks are enforceable here.

### Verified representative high-risk workflow families

| Source workflow(s) | Observed risk indicators | Required action before enabling |
| --- | --- | --- |
| `cloud-*.yml` | Many `workflow_dispatch`/`workflow_run`/`schedule`; `id-token: write`; production/staging environments | Disable/unlink cloud jobs, reusable jobs and dependent triggers; independently check cloud federation bindings and credentials |
| `daily-mac-build.yml`, `hourly-mac-build.yml` | `schedule` plus signing/release credentials | Disable schedules, release/signing and any transitive dispatch |
| `pr.yml` | `pull_request`; large test/build matrix and reusable workflows | Limit costs and scope before permitting any private CI |
| `pr-test-loc.yml` | `pull_request`; `pull-requests: write` | Keep off until explicit PR-write audit |
| `track-community-prs.yaml` | `pull_request_target` and secret references | Keep off; separately review trust boundary |
| `release-cut.yml`, `release-policy.yml` | Dispatch/release and `contents: write` | Keep off to prevent publication/tag/release mutation |
| `cloud-requeue-relay-staging-c4-recovery.yml` | `workflow_run`; `actions: write` | Keep off; avoid runs that dispatch/cancel other runs |
| `issue-os-labeler.yaml` | `issues`; `issues: write` | Keep off until deliberately approved |

This table is **not** an exhaustive safe/unsafe classification. A workflow with no matching risky string can still install scripts, call reusable jobs, access network services, create artifacts or incur costs.

## Local inventory (offline, read-only)

```powershell
cd E:\github\devcrew-private-work
git fetch origin
# Switch only in a CLEAN worktree. Or create a separate git worktree for the CI PR.
git switch chore/private-ci-workflow-inventory-gate
node config/scripts/audit-private-actions-workflows.mjs --json > private-actions-inventory.json
corepack.cmd pnpm exec vitest run --config config/vitest.config.ts config/scripts/audit-private-actions-workflows.test.mjs
corepack.cmd pnpm exec oxlint config/scripts/audit-private-actions-workflows.mjs config/scripts/audit-private-actions-workflows.test.mjs
corepack.cmd pnpm exec oxfmt --check config/scripts/audit-private-actions-workflows.mjs config/scripts/audit-private-actions-workflows.test.mjs
```

Do not commit or publish the local `private-actions-inventory.json` without review. The scanner reports only event names, permission *scopes* and **boolean** secret-use flags, never credential values; nevertheless inspect locally first. The script has **no authority over Actions settings**.

## GitHub server-side read-only checks (Owner)

```powershell
gh api repos/Guan21/devcrew-private/actions/permissions --jq '{enabled, allowed_actions}'
gh api --paginate repos/Guan21/devcrew-private/actions/workflows --jq '.workflows[] | {id,name,path,state}'
gh api repos/Guan21/devcrew-private/actions/permissions/workflow --jq '{default_workflow_permissions,can_approve_pull_request_reviews}'
```

Save redacted responses privately. A workflow's source filename is not proof of its server-side `state`. **No action to enable/disable a workflow or the repository is authorized by this document.** Check remote credentials, OIDC trust policies, runners, environments, branch controls and spending settings separately.

## Staged restoration decision (all initially UNAPPROVED)

1. **Inventory + owner review:** compare current default branch and active development branch; map every workflow event, reachable reusable job, secret/ID-token usage and third-party action, and distinguish source findings from server-side effective state.
2. **Isolation before turning on repository Actions:** verify non-approved workflows are disabled at the workflow level or removed from the active default-branch execution path. Be careful that GitHub's disabled repository and workflow states behave differently; first verify with read-only API and a reversible approach. Never assume read-only default `GITHUB_TOKEN` blocks OIDC, deploy or external side effects.
3. **Minimum smoke proposal:** only manually approved, non-deploy PR/static-check jobs with explicit `contents: read`, no `id-token: write`, no secrets, no self-hosted runners, no deployment environment, no periodic triggers or auto-release; pin/check third-party actions, set concurrency and timeout, and estimate private minutes before any run.
4. **Separate Owner approval:** only after all prerequisites are evidenced, explicitly authorize exact workflow paths/SHA, controlled Actions setting transition and first limited run. Record the exact run SHA and outcome. Any permission/plan blocker keeps the CI gate CLOSED.
5. **Expand carefully:** only after the limited smoke and token/egress/cost review; then add targeted TypeScript, lint and offline fixtures. Real GitHub Selected-PR Source and native E2E are different, later security gates.

## Non-goals and status

- This document and the offline scanner do not test actual GitHub workflow enable states, secrets, cloud IAM trust, effective billing, security of third-party actions, or native Windows/macOS execution.
- CI **NOT RESTORED**; production/real Source **OFF**; public #151 security gate **OPEN**; #153 native QA **NOT EXERCISED**; #148 V1 **NO-GO**.
- Keep all inherited workflows disabled and this change as a Draft until explicit Owner authorization and successful local checks.
