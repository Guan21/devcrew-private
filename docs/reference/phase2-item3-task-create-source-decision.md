# Item 3: decision needed for one Project-scoped Task creation receipt

Status: **PROPOSED / NOT APPROVED / NOT IMPLEMENTED**. Production Source stays off.
Baseline: `c9c4ba4ff43fa694a49b71810a08967173c42cd2`. Item 3 remains INCOMPLETE;
Phase 2 accounting stays 3/12. This document is a review request, not source authority.

## The smallest useful fact

Select one existing operation: `orchestration.taskCreate`. Its factual result can be
limited to **Main committed a new logical Task record for an independently authorized
Project operation**. It says nothing about execution location, started work, successful
code/tests, or authenticated Agent identity. No existing Task is retrospectively adopted.

This is narrower than native execution provenance. It does not need a native launch,
filesystem-root lease, suspended-process admission, PTY teardown, or a general Agent
runtime. It also cannot by itself satisfy the frozen trusted native Run/Task/Agent item.

## Sources actually present

All paths below are under `src/main/` at the baseline. The follow-up changes only this
document; no source, schema, runtime privilege or test injection is installed.

| Candidate source / operation                                                                    | Actual fact                                                                        | Who proves Project ownership                                      | Read scope / current authority                                                    | Conclusion                                                                                |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `runtime/rpc/methods/orchestration/messaging/message-methods.ts:145-175` taskCreate             | Main resolves current Run consumer, obtains runtime creator metadata, creates Task | Nobody in this operation currently supplies Project authorization | Existing internal orchestration operation; no Project-scoped Task read grant      | **Minimal missing connection selected**, not an approved Project source                   |
| `runtime/orchestration/db/tasks/task-store.ts:12-25,54-85`                                      | Stored Task ID, Run membership, creator bookkeeping and initial DB status          | Input/INSERT has no Project or read scope                         | Database record only; no Project enumeration right                                | Reuse the writer after the authority decision; do not infer ownership from creator fields |
| `runtime/rpc/methods/orchestration/runs/run-scope.ts:20-35,83-104`                              | Caller/Run consumer fencing                                                        | Caller authority is not Project authority                         | `consumer_generation` fences consumers; it is not a Project ownership epoch       | Reuse Run fencing, never promote it into a Project grant                                  |
| `run-project-assignment/local-run-records.ts:83-111`                                            | Committed Run existence and user-declared organization                             | Existing declaration is explicitly `user_declared`                | Run record only; Task data unavailable                                            | Existing useful consumer stays; not a positive Task source                                |
| `runtime/rpc/methods/orchestration/runs/dispatch-methods.ts:83-130`                             | Runtime assignee/pane/incarnation and Dispatch bookkeeping                         | No Project grant is acquired                                      | Per-Dispatch custody is not native Project execution proof                        | Excluded from the first operation; dispatched is not started                              |
| `github/project-source-main-catalog.ts:12-15`, `project-source-main-producer.ts:20`             | Main-owned current selection and lifecycle                                         | Selection is expressly a selector                                 | No registration/credential/read authority                                         | Cannot issue a Task grant                                                                 |
| `github/project-source-main-repository-registration.ts:105`, `project-source-grant-registry.ts` | Registered GitHub repository identity; separately scoped PR grant                  | GitHub binding proves a different fact                            | Repository registration is not read permission; PR consent cannot authorize Tasks | Excluded; no live Source and no permission transfer                                       |
| `run-project-assignment/project-resource-authorization.ts:4,30-44`                              | Existing native resource-lease contract                                            | No production issuer installed                                    | Optional native launch prerequisite only                                          | Excluded from logical Task creation; do not build the broader native platform             |
| `runtime/orchestration/db/tasks/native-task-commit-reader.ts`                                   | Optional committed Task status journal                                             | Explicitly missing independent ownership epoch                    | No Project permission; ordinary DB open does not install journal                  | Not a substitute and not activated                                                        |

## Exact authority decision still missing

The Main/source permission owner must decide whether to approve **creating one new
logical Task record and reading its receipt for Project P**, independently of Run
organization. Existing Lane A product approval already exists; this is a different,
specific privilege, not a repeat vote on Lane A or permission to enable production.

The smallest proposed issuer is an approved Personal-local Main action. A separate,
purpose-bound confirmation is one proposed UX option subject to Owner policy, not an
already required extra popup. It would identify the Project, exact Task-create operation,
allowed receipt fields and current reader. Main must validate the actual registered
document/window/frame/Session and approved Project access. The pending request or
confirmation result alone is not an independently authorized Project capability.

The decision must identify:

1. **Issuer and authenticated authority:** which Main component may authorize this
   purpose, and which approved Personal Project access policy it enforces. A Project
   picker, catalog match, declared Run, path, pane, account name, CLI `from`, existing
   PR grant or renderer-provided Project ID cannot supply that policy.
2. **Claim and field allowlist:** only operation ID, generated Task ID, exact Run ID
   and incarnation, Project ID, provenance identifying Main logical creation, and a
   committed marker. No spec/title/result/dependencies, creator/provider identity,
   launch token, count, or enumeration of sibling Tasks. DB status is not execution.
3. **Reader and retirement:** only the approved current Main reader/document/session
   for the exact receipt. No inherited authority for the rest of the Run, other
   Projects, other workspaces/hosts, CLI, Workers or Agent providers. Switch, revoke,
   Project removal, Run replacement and document/session retirement stop reads.
4. **Persistence and retention:** approve the minimal receipt/authorization linkage,
   exact schema/migration/erasure policy and outer transaction boundary. A receipt
   may persist as a historical fact; read permission does not persist across restart.
   Existing 14-day assignment audit retention is not automatically a new receipt policy.

There is no approved issuer implementing these decisions in the inspected code.
Do not add an interface that pretends these inputs already have trusted provenance.

## Minimal implementation after that decision

Keep the existing internal taskCreate behavior for callers with no Project operation
authorization; it contributes no Project-scoped receipt. Do not widen generic RPC or
accept a caller-supplied `projectId` as authority.

For the new authorized case, resolve purpose-bound Main authorization immediately
before the existing Task writer. Bind it to this operation, the newly generated Task,
exact Run incarnation and approved reader. Persist Task plus receipt linkage in one
outermost SQLite transaction, revalidating before commit. Reuse existing transaction
conventions; nested savepoint release is not a commit receipt. If commit or the linkage
fails, no partial authorized receipt may become visible. Preserve ordinary Task behavior
and any rollback evidence; do not replay a failed operation under a fresh ID.

Only after final COMMIT may a separate read connection deliver the allowlisted receipt
to the existing Local Run records consumer. Read the exact operation/Task, not all
Tasks with the same `run_id`. Revalidate current Project access, reader, revision and
incarnation before delivery; revocation wins over an in-flight response. Project/session
reload must clear the snapshot and require fresh authority. No startup backfill or
restoration from renderer/Store snapshots. Missing authority remains unavailable,
distinguished from empty data, revoked scope and read errors.

Run organization stays `user_declared`; the new fact would be explicitly **logical Task
record creation**, never native execution. Agent/execution identity stays unavailable.
Do not emit task.started/completed or an EXECUTED_BY graph edge from this receipt.
Whether an existing event schema can represent this fact is a separate schema check;
the first consumer can remain the independent records panel without emitting events.

## Evidence required before calling this a working chain

- Real approved Main action and Project access source; separately identify any injected
  catalog, eligibility, confirmation, policy or identity input. A positive fixture is not
  the missing issuer or actual Agent work.
- Real Task writer + receipt transaction; independent connection excludes uncommitted
  state. Exercise successful commit, rollback, linkage failure and reload. Preserve a
  genuine COMMIT/crash failure as unproved unless safely exercised.
- One exact authorized receipt through Main/preload/actual consumer. Wrong Project,
  sibling Task, other host/workspace, revoked/expired/stale scope and old session must
  disclose no receipt. Concurrent switch/revoke clears prior state and late responses.
- Production Source stays off until its separate activation decision. Named/Owner
  reviews follow the applicable private Personal policy; no signatures are invented.
  Full Phase 2 types/integration/security/E2E and same-SHA install/core/uninstall remain
  independent release gates, not automatic prerequisites for writing this bounded code.

## Precise current stop

Actual writer and consumer exist. **The approved issuer, Project access policy and
receipt persistence/read lifetime above do not.** No permitted runtime wiring can
derive those rights from the current records. Therefore this revision adds no runtime
source, schema, grant, event, IPC or Task read. Previously verified code and failures
remain intact; unchanged tests/native probes are not replayed to manufacture progress.

Sources: [frozen item 3](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-6981151638),
[#134](https://github.com/Guan21/cc-orca/issues/134), [#136](https://github.com/Guan21/cc-orca/issues/136),
[#138](https://github.com/Guan21/cc-orca/issues/138), and
[latest runtime correction](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7251508996).
