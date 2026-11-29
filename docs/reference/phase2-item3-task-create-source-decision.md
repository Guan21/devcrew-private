# Item 3: decision needed for one Project-scoped Task creation receipt

Status: **production privilege NOT APPROVED / NOT IMPLEMENTED**. A default-off,
unmounted implementation with explicitly injected test authority is now implemented.
It does not issue production permission. The 9531afc8 characterization remains intact.
Production Source stays off.
Baseline: `c9c4ba4ff43fa694a49b71810a08967173c42cd2`. Item 3 remains INCOMPLETE;
Phase 2 accounting stays 3/12. This document is a review request, not source authority.

## Frozen item 3: acceptance accounting and pending decision

Rechecked on 2026-11-29: [private #12 frozen twelve-item definition](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-6981151638)
calls item 3 **Trusted native Run/Task/Agent facts binding (#138/#134/#136)**.
[#47](https://github.com/Guan21/cc-orca/issues/47) keeps DevCrew a control plane;
[#51](https://github.com/Guan21/cc-orca/issues/51) requires meaningful factual state and
supporting evidence, while [#52](https://github.com/Guan21/cc-orca/issues/52) forbids
promoting overlap into execution/dependency facts. These epics do not redefine the
frozen twelve items: shared backend/realtime, impact acknowledgement and full release
acceptance remain separately counted items 6-10 and 12.

| Required fact or applicable condition   | Producer, Project binding and UI meaning                                                   | Current evidence and remaining gate                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run organization                        | User action; explicit Run→Project declaration; `user_declared`                             | Proven only within existing isolated Main/SQLite/consumer tests. Lane A product direction approved; production security/schema activation still pending. Never execution ownership.                                  |
| Trusted native Run/Task→Project binding | Independent approved execution-host/Main producer; exact Project/host/ownership epoch      | **Unfinished / source decision required.** Neither Run declaration nor Task→Run database relation establishes it. No approved production issuer found.                                                               |
| One logical Task creation               | Actual Task handler/writer plus atomic exact-operation linkage; `main_logical_task_create` | **Proven in isolation only**, explicitly `injected_test_policy`. Does not satisfy native execution, Agent or successful outcome.                                                                                     |
| Agent and execution facts               | Approved actual identity/execution source scoped to the Project                            | **Unfinished / source decision required**; UI remains unavailable. No Agent/provider derived from catalog, path, coordinator or supplied test data.                                                                  |
| Correct consumer and revocation         | Main document/session/Run lifecycle plus scoped exact reader and existing panel            | In-process real handler/SQLite/React linkage proven with injected window/policy/confirmation. Real user intent, IPC/preload, process restart and installed consumer **not proven**.                                  |
| Persistence and failure handling        | Real file SQLite outer commit and independent connection                                   | Atomic visibility/rollback and simulated response-loss tests only. The continuation adds rollback-failure retirement; an unresolved transaction is preserved and explicitly not successful cleanup/crash durability. |

The narrow production decision ready for Owner and named reviewers is:

1. **Personal Project policy / Main issuer:** approve or reject the local profile owner,
   in the current registered desktop document, explicitly creating **one new logical
   Task for selected Project P** and reading only its eight receipt fields. Only the
   selected eligible Run is included. Main checks approved Project access separately
   from its catalog/declaration, freezes parameters and confirms this exact action.
   Current confirmation and policy are test injection, not accepted human proof.
2. **Main/security composition:** approve or amend the exact frame/document/Session,
   versioned policy and one-use operation fences, 60-second consume window and at most
   five-minute read window; switching, revocation, reload or policy change retires the
   grant and clears the consumer. No grant resumes after restart. No Corporate, remote,
   CLI, Worker or Agent access is inherited. Dedicated IPC/preload remains unmounted
   until this decision; no production Source is enabled by approval of development.
3. **SQLite/privacy:** approve or amend the isolated version-1 schema before production
   migration, its minimal linkage columns listed below, expiry/manual deletion and
   Project/Task deletion rules. Delete receipt linkage, preserve the original Task under
   existing storage policy; no physical erasure promise for WAL/backups or copies.
   Downgrade must leave the source off; old writers receive no receipt authority.
   Unresolved rollback means this session is disabled and cleanup remains unresolved,
   not a justification to retry, kill other processes or claim retention succeeded.

These decisions do **not** approve execution/Agent facts, prove Task success or change
item 3's scope. Full item 3 still needs a selected, independently verified and authorized
native fact producer. Owner must choose that minimal real source, or explicitly accept
a changed completion boundary; approval of the logical receipt alone cannot close it.

## Current isolated implementation and six review decisions

The Owner's current instruction permits developing the default-off isolated path with
clearly marked injected authorization. This is development authorization, **not** the
Personal Project access policy or independent Main/security/schema/privacy approval.
No new applicable production approval was found in refreshed #12/#20/#25. Earlier
source/approval analysis below describes the baseline and remains binding for production.

| Question                     | Existing approved boundary                                                                                             | Implemented isolated path / technical recommendation                                                                                                                                                                                                                                                                                     | Production decision still missing                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User intent                  | #138 Lane A and #141 decisions cover organizational assignment only                                                    | Explicit test API mounts `TaskCreateReceiptControls` inside the real `LocalRunRecordsPanel`: choose Project/Run, enter spec, press **Create logical Task and read receipt**. `prepare` freezes exact parameters before a separate Main confirmation callback. No confirm boolean is accepted from renderer                               | Approve this distinct user action and Personal Project access/intent assurance; native confirmation is still a proposal, not established user proof       |
| Trusted entry and issuer     | Existing `RunAssignmentController.records` verifies current Main window/frame/document/Session and current declaration | `IsolatedTaskReceiptSession` reuses that eligibility check, plus **independent injected_test_policy**, policy version and its own lifecycle retirement. One current isolated owner per DB retires/notifies the old owner before cleanup                                                                                                  | Name the accountable Main/source owner, approve policy and actual desktop/Main IPC composition; catalog/Run/PTY/path/PR grant are never Task issuers      |
| Exact privilege and consumer | Current records endpoint exposes no Task data                                                                          | Main session issues one operation UUID; exact Project, Run/incarnation/revision/consumer, policy, session and document epoch bind the one new generated Task. Only independent exact-operation read returns the eight-field receipt. The actual panel accepts only explicitly supplied test API and labels its authorization             | Approve the field allowlist and reader privilege; no new preload/IPC/RPC or production caller is installed                                                |
| Atomicity                    | Existing ordinary Task behavior remains unchanged                                                                      | Session owns synchronous outer `BEGIN IMMEDIATE`, real `orchestration.taskCreate` handler/Task writer, receipt insertion and final `COMMIT`. Nested transaction/savepoint rejects before writes. A successful duplicate only re-reads; failed/unknown operation never calls writer again                                                 | Review the proposed schema/version/migration and crash/COMMIT ambiguity policy before real profile installation                                           |
| Retirement and history       | Existing declaration lifecycle does not itself grant Task reads                                                        | Session retires on navigation/reload/failure/destruction; revoke/invalidation/switch clears grants and UI. Policy/revision/incarnation/consumer/runtime DB/frame/Session changes reject reads. A replacement owner notifies and retires old owner, clears old-session links; grants never restart. Logical Tasks survive receipt cleanup | Approve real event subscriptions, policy revocation and restart/deletion lifecycle for installed Personal                                                 |
| Storage/privacy              | Lane A's 14-day audit decision is not receipt retention approval                                                       | Explicit isolated installer adds version-1 receipt schema/table only in test DBs; no core user_version/migration change. Pending spec is cleared at consumption or 60-second expiry. Linkage expires at most five minutes after transaction timestamp and is removed on revoke/dispose/owner replacement; no Task content is copied      | SQLite/privacy signoff for installation, compatibility, retention/manual deletion/Project removal, WAL/backups and downgrade; no physical erasure promise |

Implemented source: `src/main/run-project-assignment/task-receipt-session.ts` owns the
one-use operation and synchronous transaction; `task-receipt-operation-scope.ts`
captures policy/Run/document eligibility; `task-receipt-storage.ts` owns isolated schema,
explicit linkage fields and the separate read-only connection. Its imports are only
the unmounted session and tests, not startup/bootstrap or ordinary DB construction.
The default constructor path (`enabled` absent/false or missing test policy) installs
nothing. The optional UI API is a component prop, absent from `window.api`, preload,
RPC schema, application startup and production `ProjectMapDesktopPage` callers.

Exact receipt fields remain: `version`, `operationId`, `taskId`, `runId`,
`runIncarnation`, `projectId`, `provenance: main_logical_task_create`, `committed: true`.
The outer result is **always labeled `authorization: injected_test_policy`** on success.
No content, count, status, creator, path, execution or Agent claims are added. The panel
keeps Run organization user_declared and Agent/execution unavailable. It never lists
Tasks for a Run or adopts a historical Task. Unknown or extra response fields are rejected.

Internal linkage columns: operation ID (primary key), unique generated Task ID (foreign
key with Task-delete cascade), Project ID, Run ID/incarnation, declaration revision,
current Run/consumer snapshot, policy version, opaque session nonce, document epoch,
transaction timestamp and expiry. No bearer grant, raw spec/title/result or provider
identity is stored there. Ordinary Task storage still contains its original spec under
the existing orchestration behavior; deleting receipt linkage does not erase that Task.

The isolated owner is tracked by canonical database file identity within this Main
process, including multiple writer handles. This is not cross-process coordination;
concurrent installed instances require independent review. Receipt expiry is bounded
by five minutes from its transaction timestamp, conservatively before COMMIT; neither
duplicate read nor confirmation delay extends a prepared operation's deadline.

The isolated session is deliberately not a general platform: one operation per scope
until explicitly retired; no dispatch, PTY creation/teardown, execution grant, Source
attachment, DevelopmentEvent or background Task enumeration. The actual handler's
existing caller/Run fence is also enforced, using injected local runtime eligibility in
tests. This prototype does not solve the production human-intent or access-policy gap.

Validation uses actual handler, file SQLite Task writer, independent reader and the
actual panel via an **injected in-process API**. Window/catalog/locality/policy/clock and
confirmation are synthetic test inputs. Tests cover atomic visibility, rollback and
injected pre-COMMIT failure, nested/savepoint denial, duplicates without rewrite,
read failure after COMMIT without replay, cross-scope/lifecycle/expiry and real panel
consumption/revocation. A simulated pre-COMMIT failure is not a real disk-full/crash
durability experiment. No native user confirmation, socket/IPC transport, hidden
Electron renderer, production source or installed-app acceptance is claimed.

## The smallest useful fact

Select one existing operation: `orchestration.taskCreate`. Its factual result can be
limited to **Main committed a new logical Task record for an independently authorized
Project operation**. It says nothing about execution location, started work, successful
code/tests, or authenticated Agent identity. No existing Task is retrospectively adopted.

This is narrower than native execution provenance. It does not need a native launch,
filesystem-root lease, suspended-process admission, PTY teardown, or a general Agent
runtime. It also cannot by itself satisfy the frozen trusted native Run/Task/Agent item.

## Sources actually present

All paths below are under `src/main/` at the original baseline. No production source,
receipt schema migration or runtime privilege is installed. The isolated continuation
above now exercises positive **test-injected** authorization, never production authority.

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

## Concrete review proposal: one desktop action, one receipt

This section specifies a candidate production decision, **not an approved policy**.
The newly authorized isolated implementation above prepares code and tests without
installing a production issuer, schema migration or IPC. Owner can approve or amend
this bounded proposal at its reviewed SHA.

### Actual entry points and alternatives

The existing executable entry is `src/cli/specs/orchestration.ts:131-134` ->
`src/cli/handlers/orchestration/task-handlers.ts:19-37` -> `mutation-request.ts:13-25` ->
`src/cli/runtime/client.ts:84-136` / `transport.ts:194-202` -> Main
`runtime/rpc/dispatcher.ts:87-110` / `dispatcher-unary-method-invocation.ts:51-100` ->
`messaging/message-methods.ts:145-180` -> `db/tasks/task-store.ts:createTask`.
No non-test renderer/preload taskCreate caller was found. The CLI request receipt and
`OrchestrationMutationExecutor` deduplication authenticate an orchestration request,
not a Project read. The executor records completion separately after invoking the
handler; that generic receipt is not the proposed atomic Project receipt.

Actual Main user interaction is `startup/main-window-controller.ts:156` ->
`run-project-assignment/bootstrap.ts:attachRunProjectAssignment` ->
`RunAssignmentController.select/mutate`. The native dialog explicitly confirms an
organizational declaration. It has no Task operation or Task field consent. Its
60-second selection is neither a Project access policy nor a Task grant.

Considered alternatives: extending that organizational consent would silently widen
its meaning; adding a Project flag to the generic CLI would accept a caller assertion.
Reject both. Propose a **separate Create logical Task and read receipt action** in the
existing Personal desktop Run/Project section, hosted by the same Main window bootstrap.
It calls the existing `createTask` writer through a narrow Main-owned operation service,
not a synthetic CLI terminal and not Worker dispatch. Existing CLI/RPC stays unchanged.

### Exact missing policy and accountable decision

Repository Owner @Guan21 must appoint the Main/source security decision owner and
SQLite/privacy reviewer (the existing records do not name approved holders). The
Main/source owner must explicitly decide whether the Personal profile owner, acting
through the registered local desktop document, may authorize this one logical create
and minimal receipt for a Project in that profile. This accepts a defined local-app
intent assurance, not enterprise authentication or verified human presence. Catalog
membership still only resolves the selected object; **only the approved policy decision
and its Main enforcement could make this privilege valid**. A native confirmation
alone cannot establish that policy.

Proposed scope: isolated Personal development profile first; installed Personal access
requires its separate profile approval. Corporate, paired, browser/popout, subframe,
CLI/service/Agent, SSH/WSL/remote and ambiguous profile contexts are denied. Resolve
the Project in the coherent Main catalog; require one eligible local Project and one
current nonlegacy local Run. Reuse `inspectAssignmentRun` as an eligibility/freshness
check, never execution proof. Its existing live-coordinator dependency is preserved;
the new operation creates no PTY and requires no teardown repair. Folder workspaces
remain valid organizational selectors where existing eligibility permits them; no path
or git-worktree ownership claim is added. Do not broaden eligibility in this slice.

### Issue, consume, read and retire

Proposed Main action uses the controller's exact current window/WebContents/main
frame/document/actual Session checks. Reuse its lifecycle machinery, with a separate
purpose and separate state. After resolving approved Project access, show a Main-owned
confirmation describing Project P, exact Run, creation-only meaning and allowed fields.
Unlike Lane A's first-assignment UX, this is a **new proposed** confirmation rule.

Main alone generates an operation UUID and one-use grant, bound to policy decision
version, profile/runtime session nonce, Project ID, Run ID + incarnation, current Run
identity/revision, catalog/selection generation and exact reader document generation.
Create must consume it within 60 seconds; never accept renderer `confirmed`, grant
contents, Project ID or Task ID as proof. Main generates the new Task ID using the
existing writer during the operation; bind that returned ID before COMMIT. No existing
Task, sibling Task, entire Run, creator identity, Dispatch or subsequent execution is
authorized. Renderer IDs only select a pending Main-owned operation. Do not add an
unrestricted Task lookup or list endpoint.

After COMMIT, allow exact operation/Task receipt reads for **five minutes from commit**,
only in the issuing document/session and while approved Project access remains current.
Use a separate read-only connection. Recheck policy, Project, Run incarnation/revision,
document and grant both before reading and at delivery. A stored row is not a read
grant. Clear the in-memory grant before sending invalidation on revoke, Project/Run
switch (including A->B->A), catalog mutation/removal, Run replacement/takeover, policy
disable, expiry, navigation/reload, renderer failure, Session/window/runtime replacement.
Late responses cannot restore cleared state. Read errors remain error/unavailable,
never empty success. Old session/revision/operation handles cannot be reauthorized by
reselecting the same IDs; require a new explicit operation for a genuinely new Task.
Unknown failed create is inspected by its original operation, never silently retried
or assigned a fresh ID. Expiry/revocation never deletes or replays the logical Task.

### Fields, persistence and transaction owner

Proposed wire receipt allowlist: `version: 1`, `operationId`, `taskId`, `runId`,
`runIncarnation`, `projectId`, `provenance: main_logical_task_create`, `committed: true`.
No spec/title/result/dependencies, creator/Agent/provider, status/count, path, terminal,
launch token or evidence content. A receipt proves one logical record committed;
`dispatched` remains unrelated to `started`. No DevelopmentEvent v1 change or graph edge.

Proposed optional, separately versioned SQLite side table (not installed): operation
ID primary key; unique new Task ID referencing `tasks`; Run ID/incarnation; Project ID;
policy decision version; grant ID and opaque issuing-session nonce; document generation;
commit timestamp and receipt expiry. These internal link fields are not exposed. No
secret bearer grant or permission survives restart. Unknown/newer schema denies receipt
work; ordinary taskCreate remains usable without this table. Migration, compatible
older-writer behavior and deletion must be reviewed before installation, never backfill.

The narrow Main operation owns `BEGIN IMMEDIATE`, synchronously revalidates its grant,
calls the existing Task writer, inserts the linkage, revalidates, and issues outer
`COMMIT`. Failures before COMMIT roll back both writes when SQLite accepts rollback;
rollback failure disables the session and preserves the unresolved transaction, without
claiming cleanup. If already inside a transaction,
reject the authorized operation before writes; do not publish on savepoint RELEASE or
add an after-return callback. Existing unprivileged nested Task writes remain unchanged.
COMMIT failure/ambiguous connection loss yields no successful receipt; independent
post-COMMIT read must find the exact row before delivery. Crash durability is a distinct
acceptance test. Do not wrap the generic async mutation executor in a long transaction.

Proposed receipt retention is **five minutes**, then Main maintenance deletes only the
receipt linkage; on startup clear prior-session linkages before any receipt access.
Revoke/Project deletion/manual receipt clear also remove linkage and retire grants;
Task deletion cascades linkage deletion. Do not mutate Task records or Lane A audit
history. This new retention proposal requires SQLite/privacy approval; Lane A's 14 days
is not inherited. WAL/checkpoint/backup handling and older-writer operation after table
installation need explicit review; no secure physical erasure promise is made.

### 9531afc8 baseline consumer and coverage limit (historical)

After approval, extend the bounded records DTO and
`preload/api/run-project-assignment-bridge.ts`, then reuse
`ProjectMapDesktopPage` -> `LocalRunRecordsPanel`. The panel currently explicitly
rejects Task data; updating its validator, invalidation handling and truthful label is
required before any receipt is delivered. Keep Agent/execution unavailable and Run
association `user_declared`. Existing records reads cannot become a per-Run Task feed.

`task-create-records-boundary.test.ts` now invokes the real schema/handler, real Task
writer, actual file SQLite with an independent observer, actual `LocalRunRecordsReader`
and `RunAssignmentController.records`. It covers commit, outer rollback, savepoint
release/rollback, wrong Project/Run/incarnation, revision ABA, revoke, reload, Session
replacement, reader reopen, delivery invalidation and expired organizational selection.
Only ordinary Task creation is positively exercised. Window, runtime eligibility,
confirmation and catalog inputs are injected; there is no Task grant, receipt table,
installed UI, authenticated user action, IPC transport or positive receipt acceptance.
At that baseline, the five-minute Task lease and atomic receipt path were not implemented.
The current isolated implementation above supersedes that development limitation;
positive production permission remains absent. The original suite remains negative
boundary evidence, not a substitute for the missing issuer or frozen item 3 completion.

## Precise production stop

Actual writer and consumer exist. **The approved issuer, Project access policy and
receipt persistence/read lifetime above do not.** No permitted runtime wiring can
derive those rights from the current records. The isolated implementation is ready for
review and testing but cannot be installed as production authority. No production
source, migration, event, IPC or Task read is activated. Existing no-authority behavior,
prior candidates and failures remain intact; native probes are not replayed to manufacture
progress. Frozen item 3 remains INCOMPLETE and accounting stays 3/12.

Sources: [frozen item 3](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-6981151638),
[#134](https://github.com/Guan21/cc-orca/issues/134), [#136](https://github.com/Guan21/cc-orca/issues/136),
[#138](https://github.com/Guan21/cc-orca/issues/138), and
[latest runtime correction](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7251508996).
