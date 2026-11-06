# DevCrew local Codex Worker

The GitHub connector creates bounded tasks on private Issue #20; the local Worker runs installed Codex in detached source worktrees, performs deterministic QA and optionally creates Draft PRs. Results return directly to GitHub. The Owner does not need to carry logs, commands or PR links between runs.

The bounded native Windows publication gate passed at Worker 111d62e78279a529b9599296f4bd5cb56310b668: [Issue #23](https://github.com/Guan21/devcrew-private/issues/23), [native evidence](https://github.com/Guan21/devcrew-private/issues/23#issuecomment-6550874847), [automatic receipt](https://github.com/Guan21/devcrew-private/issues/20#issuecomment-6550854444). Worker: 187 PASS / 0 SKIP. Source: 1065 PASS / 1 SKIP, plus Node/Web typechecks, scoped lint/format and scanner PASS. [Draft #24](https://github.com/Guan21/devcrew-private/pull/24) is an acceptance fixture and must never be merged.

Sustained operation, remote controls and user-logon startup are the next gate, [Issue #25](https://github.com/Guan21/devcrew-private/issues/25). Implementation and isolated tests are not proof that a scheduler entry is installed, that a watcher is alive, or that logon recovery works on Windows. The last accepted bounded watcher was stopped.

## Operational scope

Once the native gate passes, ordinary work is: ChatGPT selects a bounded goal and immutable source SHA, queues an Owner task, then reviews actual results/Drafts. The local parent executes one task at a time. Each task gets one Codex attempt; completed failures are retained and need a new task ID for a reviewed new attempt. The model cannot enlarge the publication allowlist or bypass deterministic QA.

Merge, deployment, Actions activation, live Source and release approval remain separate Owner decisions. This Worker does not implement automatic backlog decomposition, self-upgrades, arbitrary functional-repair certification or an unlimited retry loop.

Node 24, Git, authenticated private-repository gh, authenticated local Codex and frozen dependencies including esbuild are prerequisites. Use a clean, accessible, dedicated Worker worktree. Keep the original workspace/state/reports/ACLs and hook policy intact. No dependency or new shell process implementation is introduced: commands use the existing runProcess/spawnProcess and Windows shim resolver. Windows Git longpaths is process-local; global Git configuration is unchanged.

On Windows the command runner uses installed Corepack to generate standard pnpm shims in a fresh regular directory under ignored Worker metadata. Only child-process PATH receives that directory, so the original Husky hook can find pnpm in Task Scheduler's ordinary-user environment. The global PATH, Git hooks and dependency declarations are unchanged; failed preparation or linked metadata blocks commands.

## Starting and supervising

The existing checked bootstrap remains available:

```text
node config/scripts/devcrew-local-codex-bootstrap.mjs
```

It checks root/cleanliness, physical .omx absence, private repository access, Codex availability, focused Worker tests and scoped lint/format before detached launch. It waits for a matching shared lock PID. Direct diagnostic equivalents are:

```text
node config/scripts/devcrew-local-codex-worker.mjs --once --publish-status --publish-drafts --task-id UNIQUE-ID
node config/scripts/devcrew-local-codex-worker.mjs --watch --publish-status --publish-drafts
```

--once processes at most one pending task. --watch polls every 90 seconds and refreshes controls before each task. Idle polling and status delivery recover from temporary network failures without rerunning completed work. Authentication, native permission and ambiguous source/publication failures are never hidden as PASS.

For ordinary-user Windows logon supervision, local Codex follows the complete native takeover in Issue #25 and invokes the reviewed installer:

```text
node config/scripts/devcrew-local-codex-startup.mjs --install
```

The installer verifies the clean Worker, builds a SID-scoped Task Scheduler logon definition and registers a deterministic DevCrew-Local-Codex-* task. Its action uses the Windows subsystem wscript.exe with a fixed batch-mode launcher to start Node hidden and wait for the existing bootstrap with --foreground --expected-sha FULL-SHA. The launcher returns the bootstrap exit code to the scheduler; it does not introduce another executor. Script Host denial blocks startup without a fallback to a visible console. It uses InteractiveToken, LeastPrivilege, no stored password, no service and no administrator run level. It never replaces an existing task (/F is absent), preserves the UTF-16 XML under shared Git metadata and verifies critical identity/action fields by readback. A differing existing installation blocks and is preserved for explicit upgrade.

The supervisor waits for its Worker child instead of detaching and reporting successful startup while the child fails. The foreground bootstrap permits at most three additional one-minute delayed attempts after unexpected nonzero Worker exits; normal zero-exit stop and requested drain terminate supervision. Worker identity/state is checked again before each attempt, and incomplete claims continue to block new task execution. This restarts the existing process pipeline, not individual tasks.

Scheduler policy also requests three one-minute failure restarts, no default execution-time expiry, no battery termination and no overlapping instances. Microsoft's [scheduler protocol](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-tsch/2ff4aa5a-7bc4-449f-bbb1-27475645867f) describes retrying unmet start conditions or actions that fail to start; this is not a guarantee for crashes of an already running action. The native idle failure test at d71628b observed no scheduler retry after exit 1. Actual bootstrap recovery and later logon remain separate native acceptance gates. The registration mechanism follows Microsoft's [logon XML example](https://learn.microsoft.com/en-us/windows/win32/taskschd/logon-trigger-example--xml-) and [scheduler schema](https://learn.microsoft.com/en-us/windows/win32/taskschd/task-scheduler-schema).

Actual nonadmin registration, scheduler launch, environment/credential availability, no-focus/no-window behavior and later user logon must be checked on the execution host. Do not launch a visible test window or change machine security policy to force a PASS. A machine-off, logged-out, sleeping, disconnected or expired-auth host cannot be promised to process tasks. This is a user-session agent, not an always-on cloud service.

Startup pins the installed Worker SHA. Polls also recheck Worker HEAD, cleanliness and physical source-state isolation before new execution. Upgrading Worker code requires a separately validated immutable revision and explicit replacement of only the proven owned scheduler entry; the running agent never auto-pulls its own code.

## Shared execution journal and restart behavior

Shared state is under git rev-parse --git-common-dir / devcrew-local-codex, outside source. Linked worktrees therefore share task claims, final reports, outbox, control state and the active lock.

A task claim is exclusively created and file-fsynced before checkout, Codex or publication. Final reports use private temporary files, file fsync and atomic rename. A final shared report permits delivery retry only; execution is not repeated. Historical owner-authored result receipts also suppress replay when a new dedicated Worker worktree is used. Conflicting task payloads under the same queued ID block execution. Do not reuse IDs.

An unfinished claim with no matching complete report blocks all subsequent work, including unrelated tasks. A crash during commit/push/Draft may have produced a remote effect; no new attempt is started until a local observer reconciles actual process, source and remote phase. Preserve the claim, task worktree, reports and traces. Do not delete the marker, mark it PASS, force-push or replay the ID just to unblock the queue.

Lock recovery only accepts a UUID-bearing same-host owner whose PID probe specifically reports ESRCH. Live, remote, legacy or permission-denied owners remain unverifiable and block. An exited lock is archived rather than destroyed. Taking the lock does not establish that old children exited: unfinished claims still block new work. A crash during the short lock-transition guard also requires inspection. Shared metadata must remain private and owned; the Worker is not a defense against a hostile process running as the same OS user.

Local raw task logs/state remain under ignored .context/devcrew-local-codex; shared reports are Git metadata, never committed. Neither is uploaded in full. File fsync/rename is not a certification of every filesystem's power-loss durability.

## Remote pause, resume and stop

Only comments on private Issue #20 authored by Guan21 with OWNER association are accepted. Use a new comment with the exact prefix and exactly two fields:

```text
DEVCREW_LOCAL_CODEX_CONTROL_V1
{"action":"pause","workerSha":"REPLACE_WITH_ACTUAL_FULL_40_CHARACTER_WORKER_SHA"}
```

Actions are pause, resume or stop. The Worker SHA must match the running revision. Only a newer GitHub comment ID can change stored control state; editing/deleting an old command does not undo it. Never substitute a mutable branch name for the SHA.

- pause: finish the active task, then accept no new tasks; polling and status/outbox delivery continue. A newer resume restores work remotely.
- resume: restore ordinary task acceptance, without clearing an interrupted claim or bypassing a blocker.
- stop: finish the active task, report stopped and exit. Restart remains stopped until a newer control is observed on a later launch. A stopped process cannot read a remote resume until the execution host starts it again (on demand or at next logon).

Pause/stop are drain operations, not an emergency kill of an active child. SIGINT/SIGTERM handled by the Worker also drain. The foreground bootstrap requests drain through a session-token-bound local marker; it does not kill the Worker root while leaving task children unverified. An OS force-kill/logoff/power loss may still interrupt execution and require claim reconciliation.

## Health and delivery

One sanitized health comment per Worker SHA is updated on state transitions and at most every 15 minutes while unchanged. Local session state refreshes during long tasks every minute. Published fields are Worker SHA, state, current task ID and observation time; paths, raw output, source, credentials and hook trace are excluded. Health timestamps describe observations, not proof of future liveness. If a fresh heartbeat is unavailable, process state is unverifiable, not exited.

Completed results are written to the shared outbox before status delivery. Lost responses are reconciled against exact existing owner-authored receipt bodies. The outbox is processed even when the original task comment has been retired. An outage during delivery never authorizes repeating Codex, commit or push. Health create acknowledgements are tracked to avoid multiplying comments across state transitions; lost responses are reconciled on a fresh queue poll.

## Task contract and deterministic checks

Only exact DEVCREW_LOCAL_CODEX_TASK_V1 envelopes from Guan21/OWNER are accepted. QA tasks have exactly branch, goal, id, mode and sha. Branch must be an allowed fix/feature/review/chore ref; remote HEAD must equal the full SHA. main/company-work targets, traversal, unsupported modes and extra keys are rejected.

New tasks may additionally include workerSha, a full immutable Worker SHA. A mismatching running revision reports worker-mismatch and does not claim or execute the task. Use this binding for sustained-operation tasks: old pilot parsers reject the additional key, so they cannot accidentally execute a new-revision acceptance task. The original five-/seven-field tasks remain compatible; arbitrary extra fields remain rejected.

Publication adds exactly files and publish: mode repair, publish true, 1–20 distinct TS/TSX files under src/main, src/preload, src/renderer or src/shared. Workflow/config/secret paths are not permitted. Both a publishing task and --publish-drafts are required. No-change repairs create no empty commit or PR.

Every source task has a detached primary worktree. Codex receives goal via stdin, --ask-for-approval never, --json, a final result schema and read-only/workspace-write sandbox. CLI exit zero alone is insufficient: a completed turn, successful actual command event and completed structured result with exact pinned HEAD are required. Sandbox policy and authentication remain unchanged. The parent installs frozen dependencies with --ignore-scripts, runs affected tests at maxWorkers=2, Node/Web typechecks, scoped Oxlint/Oxfmt and corporate scanner. Later checks continue after earlier QA failures. Source edits in QA, changed HEAD, unsafe/deleted paths and post-check byte drift fail the task.

An Owner task can select `"typecheck": "isolated-ci"` with an exact `workerSha`. This is available for read-only QA and repairs with an explicit publication allowlist. The parent finishes local checks first, then runs both original typecheck commands in a dedicated read-only GitHub Actions workflow in the pinned private repository. The parent verifies the actual workflow run and job. A missing or failed run blocks publication. CI repair input comes from a separate Git index containing the authorized changes. The parent publishes a Draft only if its original hooks succeed and its Git tree equals the tree checked by CI. Task receipts include the run, source SHA and source tree.

Run a CI task with `--once --task-id <id> --allow-isolated-ci` while an operator monitors the repository through shutdown. Watch mode leaves CI tasks unclaimed. The repository must start with Actions off, all registered workflows disabled, and no other running jobs. The isolated job temporarily uses an allowlist of pinned actions, and the parent closes Actions after the run. Repair snapshot branches and workflow branches remain in the private repository for review. If the Worker or host exits during this window, the operator must close repository Actions and verify the workflow is disabled before restarting.

Dedicated CI is an opt-in alternative for watch mode. After the Owner authorizes source transfer, provision the private `Guan21/devcrew-checks-private` repository with exactly the reviewed dispatch workflow and install its numeric repository/workflow IDs and immutable workflow commit in shared `ci-repository.json`. The bootstrap validates this configuration before adding `--dedicated-ci`. Missing or invalid configuration blocks dedicated startup.

The dedicated runner wraps the validated product tree in a parentless snapshot with a single `source/` directory. It pushes only that snapshot and dispatches the fixed workflow with a unique request ID. The workflow checks the snapshot tree, uses Node 24.22.2 with a 6 GiB heap, and runs the original typechecks under `source/`. The parent verifies repository/workflow identity and both successful check steps. The product repository's Actions switch stays outside this execution path. A host interruption can leave a bounded cloud job to complete, while the task claim remains available for reconciliation.

## Local development with deferred full validation

An Owner can install `{"mode":"local-only"}` in shared `execution-policy.json`. The bootstrap then selects `--local-only` and omits CI and Draft-publication flags. The existing CI configuration remains inactive under this policy. Queue/status delivery continues through the GitHub API.

Each local task must use an exact Worker/source SHA, `"typecheck":"deferred"`, `"publish":false` and a bounded `files` allowlist. Repair scope must include a test file. The parent runs only the scoped tests (one worker), lint, format and the endpoint scanner. Full types and integration acceptance stay pending.

Successful local work produces `Result: LOCAL_READY`, `passed:false` and `validation:"pending"`. Repairs save an exclusive local patch and manifest under the trusted Worker's `.context/devcrew-local-artifacts/<task-id>/`, including parent SHA, exact Git tree, scoped fingerprint and patch digest. QA records an immutable scoped tree/fingerprint. Receipts publish these identifiers without uploading patch contents or local paths.

An explicit `after:{taskId:"...",result:"LOCAL_READY"}` releases only another deferred task after matching durable delivered evidence. Full `PASS` and `FAIL` dependencies do not match it. A modified or missing patch blocks a dependent task. This dependency controls task order; each task still checks out its declared base. Independent patches require later review/integration and full validation before publication.

Local-only mode admits no CI/full-check tasks and produces no commits, pushes or Draft PRs. Original failed reports remain terminal and immutable. Full-validation tasks keep their existing gates when the Owner later returns to the standard policy.

In CI tasks the child prompt assigns full compilation to parent CI and directs the child to focused tests. The parent also rejects execution evidence showing common full compilation commands. This evidence check detects a contract violation after the command and is not an operating-system process filter.

After dependency installation, the parent first runs an immutable HEAD probe through the installed native Codex sandbox with the task's read-only/workspace profile and per-task environment. Explicit profiles include managed requirements. This bounded preflight absorbs cold native ACL preparation before the model turn and must return the exact task SHA; it cannot format, commit or publish. The model still needs its own successful command evidence and runs commands sequentially while awaiting pending results. The preflight does not certify the model's later work or permit replay of a failed task.

Only the child receives external per-task OMX_ROOT/OMX_STATE_ROOT and cleared OMX_TEAM_STATE_ROOT. Physical .omx checks are independent of Git ignores. The accepted native run required installed OMX 0.21.43; older 0.12.5 ignored root overrides. Preserve owner-authored state. Some upstream hooks append .omx/ to shared info/exclude; inspect/restore only an addition proven to belong to the run, never hide existing source state or overwrite an Owner rule.

The parent uses the original Husky-only prepare path with Git-config writes redirected to task-local prepare.config. Existing core.hooksPath=.husky/_ must remain unchanged. HUSKY=0, custom startup, unsafe/existing generated wrappers and missing hook runtime block publication. Native Trace2 must bind exactly the configured pre-commit wrapper to its matching same-session/child zero exit. Validated whole tree/bytes, parent, status and physical OMX are rechecked after commit and before non-force push. Only the pinned private remote is allowed. The parent creates a Draft against the pinned source branch; the Codex child is prohibited from committing/publishing itself. Raw hook trace remains local.

## Native sustained-operation exit gate

The local takeover must validate the final immutable candidate, all focused native suites, typechecks/lint/format/scanner, two real sequential bounded tasks without Owner relaunch, repeated polling, owner pause/resume, negative replay/conflict/crash tests, actual scheduler launch and actual later logon recovery. Keep installed-logon acceptance pending until it is observed; do not force the Owner to log off during active work. Preserve the latest bounded publication evidence rather than treating it as proof of the new runtime.

Results go directly to Issue #20 and Issue #25. Healthy ordinary operation should remain running; bounded test watchers are stopped or drained before changing ownership. G2 integration #12, CI isolation #8, source authorization, installed-app native E2E and release gates remain open. No merge, deployment, Actions enablement, live Source or production-readiness claim is implied.

## Failure recovery and product audit contract (candidate; native acceptance required)

This extends the existing executor and journal, not its permissions or merge authority.
An hourly GitHub observer is not a Windows execution channel. Validate/adopt the immutable
candidate through the existing owned startup process before claiming this feature is live.
Never hot-patch a loaded Worker, force scheduler replacement, clear claims or replay failed IDs.

### Recovery inside a newly claimed task

The parent classifies only structured Codex terminal error events and process observations.
Raw output/paths remain local. Unknown evidence stays unknown. Up to three model attempts
share the original 70-minute budget, including 60-second and 300-second backoffs.
Only capacity, rate-limit and network failures with fully parsed evidence that no item/tool
started can retry. Any item event, unknown JSONL event, partial output, timeout, output cap,
spawn error, quota or authentication failure prevents retry. Before a retry, recheck source
HEAD/cleanliness, Worker HEAD/cleanliness and physical OMX fences. Same task/claim, same
sandbox/model/account and same parent QA/hooks/publication; never retry a terminal task ID.
Attempt transitions are written locally before another attempt; a crash still leaves an
incomplete shared claim that blocks execution until explicit reconciliation.

| Failure                                           | Automatic disposition                                                 |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| Capacity / rate-limit / network, before any tools | Bounded backoff, identity checks, at most two additional model calls  |
| Quota / authentication                            | Preserve failure, report category; no account/model/permission switch |
| Timeout / output cap / started tools / unknown    | Preserve evidence and report; no blind replay                         |
| Tests / typecheck / integrity / hooks             | Existing failure gate; never weaken checks or publish failed source   |
| Publication response lost                         | Existing shared outbox/body dedup; never repeat source repair         |

### Parent-only diagnostic tasks

New mode `diagnose` retains the ordinary envelope fields `id, branch, sha, mode, goal`,
requires exact `workerSha`, and adds `targetTaskId`. The branch is not fetched or executed;
`sha` must match the recorded failed target. The parent reads only the shared journal's
completed target report, validates claim/report/task/Worker identity and regular-file safety,
and returns sanitized categories/process fields. It does not invoke Codex, install packages,
read credentials, alter the target or mark it successful. A diagnostic PASS means only that
report inspection succeeded. Missing/ambiguous/incomplete targets fail closed.

Example (replace placeholders before publishing; not an executable queued task):

```json
{
  "id": "diagnose-product-failure-v1",
  "workerSha": "<validated-worker-sha>",
  "branch": "fix/116-g2-format-only-integration",
  "sha": "d1001c90481ae4dc877f8852512d91220a4b9dbf",
  "mode": "diagnose",
  "targetTaskId": "p1-g2-binding-retirement-audit-20261102-v1",
  "goal": "Classify the preserved failed report; do not replay its source task."
}
```

### Product review results

Owner/SHA-bound read-only `qa` tasks can opt into `resultFormat: "audit"`.
The schema then requires `status, headSha, findings, limitations`; legacy tasks keep
exactly `status, headSha`. Do not ask legacy tasks for unsupported summary fields.
At most ten findings carry source path, positive line number, enumerated severity and a
bounded one-line explanation; at most eight bounded limitations are allowed. No raw code,
logs, credentials or snippets. Reject traversal, unknown fields, control characters and
recognized token shapes. Paths must exist in the pinned worktree. These checks are not a
universal secret detector; keep the existing no-credential/no-other-worktree sandbox scope.
Successful task receipts publish the bounded JSON as untrusted advisory findings, never
security approval or release acceptance. Real successful command evidence and all existing
parent QA remain required. Findings never authorize commands, merge or live Source.

### Explicit Worker audit references (candidate; native adoption required)

Product audits remain source-only by default. A new immutable Worker-bound QA task
may add `auditScope: "worker"` together with `resultFormat: "audit"`. This permits
finding references only to `config/scripts/devcrew-local-codex-*.mjs` (including
test MJS files) and `docs/reference/devcrew-local-codex-worker.md`. Product sources,
unrelated configuration, absolute paths and traversal remain rejected in this scope.
Referenced files must exist in the pinned task worktree. This is a read-only result
contract; it grants no edit, publication, task creation, self-upgrade or execution
permission. The parent QA, successful command/HEAD evidence and text bounds remain.

Old Workers reject this extra envelope field. Validate/adopt the final immutable
candidate before queuing a fresh Worker-scope audit. Never replay the original
closure-audit failure or infer its exact local exception solely from a code mismatch.

### Durable authorized continuation (candidate; native adoption required)

Existing envelopes keep their behavior. New immutable Worker-bound tasks may opt
into `onFailure: "diagnose"`. On terminal FAIL the next permitted poll derives one
deterministic parent-only diagnostic ID from the original immutable payload. It
uses the existing shared claim/report/outbox pipeline and never reruns the failed
task or invokes a model for diagnosis. Pause/stop, incomplete claims, identity and
delivery gates run before continuation. Diagnostic failure is terminal; successful
inspection with no authorized follow-up reports `failure-needs-decision`, even
though the diagnostic itself passed. Unknown root causes remain unknown.

Owner-authored tasks may include `after: { "taskId": "prior-task", "result": "PASS" }`
(or `FAIL`). The referenced trusted task must exist on the same Worker revision.
Its durable claim/report must match the complete original task payload; when status
publication is enabled its result must already be delivered. A remote receipt alone
does not substitute for local durable evidence. Missing dependencies wait; mismatched
identity, cycles, chains over 32 nodes and conflicting diagnostic IDs block. Selecting
`--task-id` never bypasses a dependency. Nonmatching branches never execute.

This schedules only previously authorized bounded payloads. It does not generate
repair instructions from untrusted findings, grant permission to invent backlog
items, auto-merge or self-upgrade. A fresh evidence-based repair still requires an
explicit authorized envelope and the existing allowlist/QA/publication boundaries.
Diagnosis PASS means inspection only, not source repair or security approval.
New optional fields are rejected by old Workers: adopt the exact validated final
candidate before posting new envelopes. Old claims/failed IDs remain untouched.

### Investigating idle or stopped execution

Read the latest health timestamp, state, reason and last task before taking action.
The additive Reason field distinguishes an empty eligible queue, a previous failed task
with no follow-up, an Owner pause/stop, incomplete claims, Worker integrity/identity
blocking and result-delivery failure. The last completed task ID/PASS-or-FAIL persists
across idle polls for the same immutable Worker; raw exceptions never enter health.
These are gate observations, not proof of an underlying OS/provider root cause.

For task failure, inspect its preserved report and test diagnostics. For blocked gates,
reconcile the named gate locally without clearing claims or weakening checks. For a
stale heartbeat, process state is UNVERIFIABLE: use the native owned scheduler/bootstrap
and session evidence to distinguish a confirmed exit from lost connectivity. The cloud
cannot inspect Windows processes or infer sleep/crash from silence. A stopped process
cannot consume remote resume; native owned launch is required. Never kill an active or
unverified process or force logout/reboot as part of this investigation.

### Test failure evidence

Parent Vitest runs use the JSON reporter. Before reducing local output to its retained
tail, the transport extracts up to five failed test paths/titles and closed error types.
Paths must match explicitly requested test files; absolute roots, common token shapes and
URLs are removed from bounded titles. Assertion values, stack traces and raw output are
never published. Treat test titles as untrusted advisory data, never instructions; this
is not a universal secret detector.

Both failed-task receipts and parent-only diagnostic receipts include this optional
evidence. Legacy completed reports are read without changes or replay: retained FAIL
headers can provide partial test identity; missing/truncated detail is explicitly
unavailable, not a successful root-cause investigation. An old diagnostic PASS means only
that report inspection succeeded. It does not convert the original task to PASS.

Adopt this revision only after native validation and verified owned-session handover.
Then queue one new diagnose ID targeting the preserved failed repair, bound to the
actually adopted Worker SHA and original source SHA. Do not rerun the failed repair or
clear claims. If its old tail lacks the assertion, inspect retained local evidence and
the two allowed changed files in the native Codex session and post a sanitized finding.
Only an evidenced correction can justify a fresh bounded repair task. Cloud preparation
or this guide does not itself start that native session or upgrade the running Worker.

### Native exit evidence

Use the preserved current failure to prove parent-only diagnosis without model access.
Exercise transient-before-tool recovery and after-tool no-replay with deterministic fixtures;
then run a fresh source audit and capture its actual bounded findings/QA at the final SHA.
Preserve old claims, test full native transport, typechecks, lint/format/scanner and original
hooks; reconcile final startup/ownership/heartbeat and actual subsequent natural login.
Until these are evidenced, code/unit PASS is not sustained autonomous acceptance.
