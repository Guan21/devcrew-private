# Phase 2 item 3: minimal facts and declared organization

Baseline: `10a94275715f6436d5d7cae57af6018e6c6f0d17` (parent `c20e60a23e31b70420a0a4944f0ce45a92c39978`). Item 3 INCOMPLETE; accounting stays 3/12.

## Follow-up: Task read authority correction

The following original increment is historical scope, not continuing permission to
enumerate Tasks. At candidate `54754e84b6d52835621a2cb22036ab40fbbb2103`, the
Project-scoped reader returned all Task IDs/statuses for a declared Run. That query
cannot establish which Tasks this Project may read. A label saying ownership is
unverified does not supply that permission.

The follow-up removes Task enumeration and its payload/rendering. The same fenced
read now establishes only committed Run record existence with a `user_declared`
organizational association. Task data is explicitly unavailable for
`missing_task_project_authority`, including empty Runs; no Task IDs, status or counts
are disclosed. No new authority interface, schema, event or production source is added.

The actual writers `runtime/orchestration/db/runs/run-create.ts:createRun` and
`db/tasks/task-store.ts:createTask` record Run identity/membership, not independently
attested Project ownership. `db/dispatch-context/dispatch-context-store.ts` records
assignee/pane/process and inherits Task Run membership. TaskRow has no Project scope;
Dispatch host/workspace routing is not one. `nativeRunExecutionIdentity` still reports
missing native admission or authorized Project root; `NativeTaskCommitReader` explicitly
reports `missing_independent_owner_epoch`. None authorizes this Project to read all
Tasks in a Run or authenticates an Agent provider/person.

Minimum remaining functional gap: an approved operation-scoped producer supplying
correct Project/read scope and its lifetime, independently of a Run declaration,
plus real product consumption of its truthful Run/Task/Agent claims. Identity fields
without such a source remain unavailable. This does not require a general Agent
runtime or complete PTY governance. Main/security review of exact data access and
source approval remains distinct from full Phase 2 release/installer acceptance.

## Requirement reconciliation

[Canonical #47](https://github.com/Guan21/cc-orca/issues/47) defines a control plane, not an Agent runtime. [#51](https://github.com/Guan21/cc-orca/issues/51) consumes compressed task/run/agent state; its full backend/realtime criteria are larger than this item. [#52](https://github.com/Guan21/cc-orca/issues/52) impact/acknowledgement is a separate frozen item. [Frozen item 3](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-6981151638) still says trusted native Run/Task/Agent binding. No new Owner acceptance of a smaller completion scope is inferred here.

[#134](https://github.com/Guan21/cc-orca/issues/134) explicitly distinguishes a recorded status from task.started or successful execution; [#136](https://github.com/Guan21/cc-orca/issues/136) establishes that Task→Run is stored but independent Run→Project provenance is absent. [#138](https://github.com/Guan21/cc-orca/issues/138) separates Lane A user-declared organization from Lane B attested execution. [First-ever/unknown-history decisions](https://github.com/Guan21/cc-orca/issues/141#issuecomment-6194549616), [unknown confirmation](https://github.com/Guan21/cc-orca/issues/141#issuecomment-6194652515) and [isolated development profile](https://github.com/Guan21/cc-orca/issues/141#issuecomment-6194909655) remain applicable. GitHub-first V1 is a separate observed-facts lane, not proof of native Task/Agent identity.

## Historical capability audit (superseded by the follow-up above)

All existing implementation references below are at the baseline SHA above. Prior evidence is attributed, not certification of this increment.

| User-visible capability / fact                     | Original source                             | Existing implementation                                                            | Existing real evidence                                                                                                    | Gap                                                 | This increment                                                                                                           |
| -------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Associate/reassign/revoke a Run with a Project     | #138 Lane A; #141 decisions                 | `run-project-assignment/controller.ts`, assignment ledger/schema, Settings section | Earlier real SQLite CAS/reopen tests; hidden controller IPC tests with injected catalog/consent, not installed acceptance | No Project Map read consumer                        | Reuse ledger, exact Main document/session and isolated profile; add scoped read only                                     |
| Persist/expire declaration, reject old incarnation | #138 storage; #139/#141 retention           | compact state revision/incarnation, 14-day audit, restart reconfirmation           | Ledger two-connection/reopen evidence; controller restart evidence                                                        | Consumer cannot inspect current committed records   | Independent read-only SQLite snapshot; same revision/incarnation; no new schema                                          |
| Task belongs to Run                                | #134; #136                                  | `db/tasks/task-store.ts:createTask`, `tasks.run_id`                                | Real orchestration DB writer and foreign-Run tests                                                                        | No bounded redacted consumer                        | Read Task IDs + recorded status for one Run, max100; no spec/result/evidence payload                                     |
| Dispatched / started / completed                   | #134 semantic rules; #47 Evaluation         | `task-status-transition.ts` and current `TaskRow.status`                           | DB state/transaction evidence only                                                                                        | State could be mistaken for verified execution      | Label recorded status only; dispatched is not started, completed is not success; Task→Project execution stays unverified |
| Agent identity/provider                            | #47/#51; #134 assertions                    | runtime/dispatch bookkeeping; no independent scoped Agent identity producer        | Actual process/dispatch observations have narrower meaning                                                                | No authoritative Agent identity for these Task rows | Agent identity unavailable; no provider guessed from handles, account, exit or titles                                    |
| Project switch/revoke/old document isolation       | #51; #138/#141                              | Main lifecycle/catalog/run fences; renderer generations                            | Controller/ledger regression evidence                                                                                     | No records-specific fencing                         | Project+Run scoped response; clear before refresh/switch; no background Source; reject late responses                    |
| Project Map consumes actual local records          | #51 compressed state; #138 no fake activity | desktop supplies no trusted snapshot; Project Map supports injected snapshots only | Fixture UI and separate source-disabled evidence                                                                          | Actual records never reach this consumer            | Separate local-records panel; retain trusted source unavailable, no DevelopmentEvents, graph edges or metrics            |

## Historical A: original implementation and validation

1. A typed bounded read DTO, explicitly `user_declared` Project association and committed local database state, not an execution fact.
2. A separate Main reader and dedicated read IPC under the existing default-off disposable-profile policy and exact document/frame/session checks. Existing options/select payloads do not gain Task data. No installed Personal profile read, production issuer or schema activation is added.
3. Project Map consumer with explicit empty/unavailable/revoked/error/loading states, stale-response and Project isolation; no trusted-state snapshot injection.
4. Actual SQLite writers/read-only connection/reopen/rollback tests, Main auth and preload tests, renderer consumption tests, hidden sandboxed Electron linkage. Controlled local records and injected consent/catalog are disclosed; they do not prove native Agent work.

## B: independent activation/release gates and remaining original functional gap

The new read privilege and existing A1 storage/retention need named Main/security/schema review before production enablement; source-off/profile checks stay unchanged. Full Phase 2 types, integration, security, team realtime/E2E and same-SHA installer/core/uninstall are independent release work. They are not all redefined as code prerequisites for this panel.

The original trusted binding still lacks one approved, operation-scoped source that independently associates Run/Task execution and Agent identity with the correct Project. A database status and a declared Run association cannot fill it. Thus this increment is a useful truthful consumer, not full item 3 acceptance. The exact next source decision should specify the smallest fact and trust level; it must not silently require a general execution platform.

S1/S2 exact Main document/session and stale lifecycle are directly relevant to this read and reused. S3 physical-root custody, S4 native receipt/revoke-before-ResumeThread and daemon epoch are relevant only to a later chosen attested-execution producer, not this read-only database path. S5 status/identity vocabulary applies now; no event schema changes. S6 durable attested-fact outbox/recovery is not implemented or required for a current committed-row snapshot. S7 assignment activation remains a separate production approval, not inferred from this development evidence.

## C: excluded extensions / known native defect

The [10a942757 receipt](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7250347016) proves native close failure can leave a live Worker/terminal after the shell exits. Host containment and later empty Job do not prove recovery. The unfinished `phase2-item3-native-close-20261129` worktree/scratch, original failure logs and historical 0xC0000374 UNKNOWN are preserved.

This reader invokes neither spawn nor kill/close: Main authorizes an existing local Run, then reads existing tables through a read-only connection. Therefore generic native close protocols, all PTY failure recovery, crash-root-cause investigation and a general Agent execution runtime are outside this increment. A future actual producer using failed PTY launch/teardown must separately resolve the relevant failure path before claiming it safe.

## Execution plan

- Add failing tests for committed-only reads, wrong Project/Run, revocation, incarnation/revision mismatch, bounds/privacy and database reopen.
- Implement read DTO/reader, controller policy and dedicated bridge; leave default-off policy unchanged.
- Add consumer and tests for Project switch, late responses, recorded-state semantics and unavailable identity.
- Run only affected checks serially; build and exercise actual hidden Electron Main→preload→renderer using controlled real SQLite records; pin exact SHA and all input hashes.
- Record resource-blocked full Node types if memory remains below prior compiler demand. Publish one deduplicated #25 receipt and exact readback.
