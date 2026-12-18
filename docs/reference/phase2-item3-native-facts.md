# Phase 2 item 3: native fact prerequisite candidate

This candidate is default-off and unwired. Normal database construction installs no
native Task journal, and no IPC, Source, Worker, remote transport or renderer path
consumes it. Installing the optional schema is an explicit local prerequisite action.

## What the candidate can truthfully observe

`native-task-commit-schema.ts` installs an `AFTER UPDATE OF status` trigger. It records
only changed Task status values, Task ID, Run ID and a database observation timestamp.
It stores neither task text, result text, terminal identity nor inferred Project identity.
Creation and result-only updates are outside this journal's scope. Its first observation
does not imply that earlier history is known; installation does not backfill history.

The journal insert participates in the status writer's actual SQLite transaction.
`NativeTaskCommitReader` owns an independent read-only connection to the existing
file-backed database. A snapshot sees only committed rows: releasing an inner
`update_task_status` savepoint does not expose a row before the outer COMMIT. Outer
rollback and `ROLLBACK TO` discard the journal rows together with their Task writes.
Each snapshot has one SQLite read transaction, so its gap check and rows agree.

Rows are observations of `local_committed_task_status`. A transition to `completed`
does not establish that an agent executed a task or that its claimed result is true.
Unchanged status, duplicate completion and result-only correction create no row;
reopening and recompletion create separate transition rows with distinct sequence IDs.
Readers page explicitly with `afterSequence` and a limit of 1–100.

Storage stops after 1,024 retained observations. Further committed transitions increment
a durable dropped counter. Any dropped row yields `unavailable: journal_gap` for all
snapshots, including cursors after the retained prefix. The candidate has no compaction,
repair, reset or deletion API; it never silently certifies a truncated history. A normal
database without the opt-in schema yields `unavailable: not_installed`. Snapshots also
check for missing state/capture trigger and an unsupported schema version.
Reinstallation refuses incomplete or unsupported storage rather than resetting it.
The schema marker is local to this optional journal; it does not change `user_version`.
The guarantees assume the app-owned database schema is intact; this is not protection against arbitrary
local database modification. There is no delivery, acknowledgement or exactly-once
publication claim across independent readers or database replacement.

## Why trusted Run/Task/Agent facts remain unavailable

The inspected production Run creator is
`src/main/runtime/rpc/methods/orchestration/runs/runs.ts` →
`src/main/runtime/orchestration/db/runs/run-create.ts`. It resolves caller terminal/pane
evidence, then persists objective, coordinator handle/pane and consumer generation.
`RunRow` has no independently attested Project, owner, execution host, realm or root
epoch. `run-scope.ts` proves current coordinator consumption of a Run; it does not
prove Run ownership by a Project. `runs/run-binding.ts` deliberately permits rebinding
and changes consumer generation. A Run row cannot attest itself.

The catalog's `Project.sourceRepoIds`, `ProjectHostSetup.projectId`, `hostId`, `repoId`,
path and optional `runtimeOwnerEnvironmentId` describe catalog/setup placement.
`runtime-project-host-setup-controller.ts` and
`persistence/tracking-repos/project-host-setup-update.ts` create or update those
associations. Independent setup paths can change; repo-backed setup paths require
reimport. None issues a Run-bound root epoch and none is consumed by Run creation.
`local-project-runtime-resolution.ts` resolves native/WSL preferences from that catalog;
`shared/execution-host.ts` distinguishes local, SSH and paired runtime addresses. Host
selection and matching paths/names do not mint ownership proof. Folder workspaces need
the same proof as git worktrees. Local observation cannot establish remote execution.

Automation workspace provenance has a reservation-token producer in
`automations/workspace-provenance.ts`, but it attests a separate AutomationRun flow,
not an orchestration Run. Reusing its strings as an orchestration attestation would
cross that authority boundary. Existing user-declared Run/Project assignment storage
also remains a declaration, including after a real reassignment or revocation.

The missing producer must be owned by the execution host and independently bind the
orchestration Run to authoritative Project ownership, host/realm, workspace/root identity
and a revocable epoch at creation/admission time. Consumption must revalidate current
ownership and epoch and reject stale, changed, revoked, cross-Project, foreign-home and
legacy evidence. No existing producer inspected supplies that complete proof. This
candidate therefore provides no positive constructor or caller-supplied binding seam:
`trustedExecutionFacts()` always returns `unavailable: missing_independent_owner_epoch`.

## Verification scope

The focused `native-task-commit-reader.test.ts` suite uses actual file-backed SQLite and
the production `createRun`, `createTask`, `updateTaskStatus`, `bindRun` and assignment
ledger methods. It covers independent-connection COMMIT visibility, outer rollback,
nested rollback with outer COMMIT, no-op/result-only duplicate handling, recompletion,
reopening a reader, bounded overflow, genuine Run rebinding/unbinding and Project
assignment/change/revoke denial, plus legacy/foreign-home denial. This is a database
prerequisite test, not installed-product acceptance or proof of trusted native execution.
