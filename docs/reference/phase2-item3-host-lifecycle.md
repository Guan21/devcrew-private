# Phase 2 item 3: host lifecycle invalidation

This candidate extends `02c8783` without claiming trusted Project/root execution ownership. The original default-off, isolated Windows Personal gate remains unchanged. Corporate, serve, paired, SSH, remote and WSL remain excluded. No schema, renderer/preload API, RPC response or persistence format changes.

## Actual authority boundary

- `src/main/ipc/repos/repo-folder-picker-handlers.ts`: native directory selection returns paths, not a Main-held Project/resource authorization capability.
- `src/main/ipc/repos/repo-creation-handlers.ts` / `local-repo-registration.ts`: `repos:add` accepts a renderer-supplied path and registers a mutable Repo. Git validation and registration do not independently authorize Project ownership.
- `src/main/ipc/repos/project-host-setup-handlers.ts` and `src/main/persistence/tracking-repos/project-host-operations.ts`: host setups and provider identity are editable state, not authorization receipts.
- `src/main/ipc/filesystem-allowed-roots.ts` / `registered-worktree-roots-cache.ts`: allowed roots derive from registered rows and Git inventory. Their cache revision is not an ownership epoch.
- `src/main/runtime/orca-runtime-create-terminal.ts`, `orca-runtime-register-pty.ts`, `orca-runtime-get-orchestration-dispatch-authority.ts`, `orca-runtime-verify-orchestration-compatibility-caller.ts`: the host does own launch secret, PTY incarnation, realm and hook verification. This proves process admission, not Project/root authorization.

The missing producer is a Main-owned authorization transaction linking a specific Project to an independently confirmed root resource identity. Native picker/confirmation must issue and retain a revocable capability; host launch must consume that capability, bind the actual resource and realm, and retire its ownership epoch on authorization or lifecycle change. No such relationship currently exists. This candidate does not fabricate one from a fixed profile, path comparison, name, ordinary Project/Run/Task row, or manual declaration.

## Implemented producer prerequisite

The existing bounded volatile native admission registry now stores its private PTY key and exposes only a Main-internal invalidation operation. It does not retain the launch secret or add sensitive fields to renderer responses.

Host launch retirement synchronously deletes observations before clearing launch fields, including a retirement without a remaining PTY record. `recordPtyWorktree` deletes observations before workspace, pane, incarnation, host/realm or connected-state changes. Lost-contact events invalidate immediately without asserting exit; fresh admission is refused while an existing liveness verdict is unverifiable or exited. Later live evidence does not recover the deleted observation.

Controller inventory and floating-terminal liveness can disconnect records without using `recordPtyWorktree`. Their common disconnected-record cleanup now invalidates every disconnected PTY, including retained records and records with a leaf; direct record deletion also invalidates. Existing stale-incarnation exit guards still run before retirement, so a predecessor exit does not retire a successor.

Main store and catalog mutations invalidate all current observations before the next consumer read, even if edited fields are restored before that read. This is conservative invalidation, not a claim that those stores grant authority. The controller's existing selection/confirmation fingerprint then refuses stale asynchronous writes. Repeated events cannot restore observations; only a new verified, committed Run RPC admission can issue a new short-lived admission epoch. Disposal/replacement retains the existing no-backfill/no-restart-recovery behavior.

User declarations stay `user_declared`. `nativeRunExecutionIdentity()` remains unavailable (`missing_native_admission` or `missing_authorized_project_root`); Task/Agent execution ownership remains unavailable (`missing_independent_owner_epoch`). There is no positive Project/root/ownership validator to certify or recover after restart.

## Verification scope

Tests exercise real runtime PTY registration/resolution/retirement, inventory sweep, Run RPC, SQLite commit/rollback and Main controller methods. PTY registration metadata, provider inventory, launch/hook attestation, Electron objects and policy/config are fixtures. No real process is spawned by these checks. A fixture PTY exit is not native PTY acceptance.

The affected suite selection covers 10 files, including admission, bootstrap, controller/SQLite, runs RPC, compatibility authority, folder workspace identity, inventory/liveness, exit reconciliation and disconnected-record pruning. Red evidence retains the original seven transient-restore failures, missing invalidation export, lost-contact re-admission failure, corrected inventory transient-restore failure, and an earlier inventory fixture shape error. Lint's four missing-brace findings are retained separately and corrected without rule changes.

Real native host/PTY, Electron UI/native confirmation, installed app and legal restart recovery: NOT EXERCISED. The electron skill and an authorized isolated display/host authorization source are unavailable; no user-desktop test window or frozen VM was used. No positive trusted Project/root/realm/ownership identity, cross-Task/cross-Project ownership proof, or installed-product acceptance is claimed.

Named schema/retention and Main/privacy/security review remain independent gates. AI review is not named approval. Item 3 remains incomplete; frozen Phase 2 accounting remains 3/12. Worker failures, claims, original candidates and item 11 candidates are preserved. No Worker task/control, remote ref/PR, Actions, merge/deploy or live Source operation is part of this candidate.
