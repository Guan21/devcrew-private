# Native Run admission prerequisite (Personal local, default off)

This increment does not complete frozen Phase 2 item 3. It wires a limited host
admission observation into the actual Run RPC lifecycle. Full Run/Task/Agent execution
identity is still `unavailable`; manually assigned Project identity is `user_declared`.

## Producer and consumer

The existing `run-project-assignment/bootstrap.ts` policy is the only production
activation point. It still requires the fixed isolated Windows profile
`E:/AgentData/Codex/task-work/devcrew-item3-20261126/userData`, explicit candidate
configuration, the Personal build stamp, coherent store/database paths, and no
serve/paired/relay environment. No new configuration, IPC channel or remote wire
method is introduced. Existing public Run receipts remain unchanged.

After `orchestration.runCreate` or `orchestration.runUse` commits its existing SQLite
transaction, the optional observer calls the existing
`verifyOrchestrationCompatibilityCaller(evidence)` without a hook-attestation bypass.
It compares that result with `getOrchestrationDispatchAuthority(handle)` and requires
a current native PTY, launch-token hash, process incarnation, exact coordinator pane,
current runtime and local host/workspace session. Missing or invalid evidence leaves
the Run usable under its existing rules, but produces no admission observation.
Observer errors cannot turn a committed Run into an RPC failure.

Main stores a random admission epoch plus a fingerprint of that binding, for at most
60 seconds and at most 100 Runs. Neither reads nor duplicate current `runUse` calls
extend its expiry. An explicit subsequently verified admission can replace an expired
observation. No launch secret, objective, result or Project name is stored by this
registry. Fingerprints contain authority hashes and workspace identifiers only in
process memory; they are never sent to the renderer. There is no SQLite migration,
persisted identity, audit-history expansion, timer or external publication.

Every consumer read compares current host authority and current Run binding, including
consumer generation. A missing/changed/expired observation is removed. Replacement
Runs on a pane evict older observations. PTY exit or launch-authority retirement makes
the authority absent or changes its hash/incarnation; the next read fails closed.
Disabling the gate clears observations when evaluated; window attachment disposal
clears all immediately. Replacement Main attachments have empty registries. There is
no restart backfill or substitution of a retained Run row for host authority.

The existing authorized assignment selection/mutation path consumes the epoch as
part of its private Run fingerprint, so expiry or rebinding invalidates delayed native
confirmation results. Confirmation state now binds the revision, Run fingerprint and
Run incarnation; a new binding requires reconfirmation. Revoke, history clearing and
controller disposal discard confirmation. This does not grant execution authority.
The existing preload selection/view carries an optional unavailable-only diagnostic:
`missing_native_admission` or `missing_authorized_project_root`.

## Trust boundary and missing producer

The admission epoch is a process-local freshness token, **not** an ownership epoch.
The mutable Run consumer generation is used only to reject stale observations.
Neither can attest DevCrew Project ownership, an authorized root or Task/Agent work.
Catalog placement, directories, names, manual assignments and Task `completed` rows
are not consulted to construct trusted execution facts. Existing Task commit observer
and its `missing_independent_owner_epoch` result remain unchanged and unwired.

The missing production authority must bind an independently authorized Project and
resource/root identity to the execution host/realm at launch/admission, mint and revoke
ownership epochs, and provide legal recovery proof. Its natural integration points
are the verified caller at `runs/runs.ts` and host-owned launch/retirement at
`orca-runtime-get-orchestration-dispatch-authority.ts` /
`orca-runtime-on-pty-exit.ts`. No existing catalog or ordinary orchestration row supplies
that authority. This increment provides no positive Project/root attestation API.

The registry assumes the app/runtime and its SQLite database are intact. It does not
defend against arbitrary local code or database tampering. Unobserved transient
authority changes are not a durable ownership history. Restored receipt-only terminals
with no current launch hash remain unavailable; the existing legal recovery verifier
is unchanged. A real restart recovery PASS must await a separately demonstrated path.

## Validation boundaries

`native-run-admission.test.ts` executes the real Run RPC handlers, SQLite transactions,
existing caller verifier, assignment ledger and controller. Terminal dispatch authority,
hook commitment, workspace host and BrowserWindow events are explicit fixtures. Its
exit test removes an authority fixture; it does not launch or stop a real PTY. It covers
opt-in/no backfill, local-only authority, token/process/runtime/workspace/pane changes,
TTL, bounded retention, duplicate admission, RPC rebind/replacement, rollback, observer
exception isolation and delayed confirmation invalidation. Additional controller tests
cover the regression where unchanged revision retained an obsolete confirmation.

Wrong Project/root/ownership epoch cannot receive a positive result because this
candidate has no such producer or positive output. These are unavailable cases, not
claims that a complete ownership validator has passed. Task journal commit/rollback
behavior is unchanged and its previously passed suite is not repeated in this round.

Windows Node checks are distinct from Electron/product/installed-app acceptance.
Product startup/settings, real native confirmation, actual PTY admission/exit and legal
restart recovery are NOT EXERCISED. The required electron skill and authorized isolated
display are unavailable; no test window is shown on the user's desktop and the frozen
VM is not accessed. There is no installed-app or release acceptance claim.

Named schema/retention and Main/privacy/security reviews remain open at the final
candidate. The new volatile Main authority cache and optional preload diagnostic need
independent Main/privacy/security review; AI source review is not approval. Existing
schema/retention gates remain; this increment adds no schema. Phase 2 accounting remains
3/12, and item 3 remains incomplete. All earlier FAIL receipts/claims are preserved.
