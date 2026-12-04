# Phase 2 item 3: private native launch capability prerequisite

This candidate extends `bb47c25174f954542f9f0a248013abf01199675c`. It adds a Main-private authorization source contract and a volatile, single-use launch observation to the existing native Run admission attachment. It does **not** supply the missing production authorization source or complete item 3. Phase 2 remains 3/12.

## Authority boundary

`ProjectResourceAuthorizationSource` is an internal dependency supplied by a future independently reviewed Main authorization producer. Its optional `resolveLaunchRequest` maps a requested workspace to an explicitly authorized Project/root request; `resolve` must independently validate the exact current Project, workspace, canonical physical directory identity, native realm, local host, ownership epoch and monotonic deadline. A mutable Project row, renderer path, folder picker result, CLI trust file, Run association or Task completion is not an implementation of this contract.

Production `bootstrap.ts` installs **no source**. Its fixed isolated Windows Personal-local policy remains unchanged. Without a source the launch observer returns before resource resolution, filesystem probing or capability creation. Corporate, ordinary profiles, serve, paired/remote, SSH and WSL gain no authority. No capability, grant, raw resource path, launch secret or ownership epoch is added to renderer APIs, RPC arguments, environments or persistent storage.

The gate uses an opaque object identity, a snapshot of the source lease and real directory `dev:ino` identity. It accepts only the exact root as cwd. Monotonic leases are bounded to 60 seconds; pending tokens and bindings have bounded capacity. It validates again after launch, never renews a lease implicitly, and refuses forgery, copying, replay, adoption, replacement, expiry or source exceptions. An old token is not reusable after a failed consume. Source/global invalidation clears all binding state; scoped PTY invalidation also fences all pending launches while preserving unrelated completed bindings. Disposing or replacing the attachment cannot revive old tokens.

The private binding is a **prerequisite observation**, not a trusted execution fact. Checking directory identity before and after launch does not independently attest the operating system process's working directory through every possible filesystem race. A production source still requires reviewed native Project/resource consent, host-owned resource/process attestation, revocation semantics and named security/privacy decisions. This candidate deliberately leaves `nativeRunExecutionIdentity` and Task/Agent execution facts `unavailable` even for a source fixture that satisfies the interface.

## Product integration

- Both `spawnPtyFromRuntimeController` and `runPtyIpcSpawn` capture before asynchronous spawn/adoption, finish only after successful commit/registration, and discard in `finally`. Materialized, reservation and adopted early returns do not mint proof. The IPC begin phase is covered by the same cleanup.
- Completion uses the actual PTY ID/incarnation, current connected host record, canonical dispatch handle, native realm, host and cwd. A lost host is `unverifiable`, never inferred `exited`. A mismatch removes the opportunity to consume; ordinary launch behavior continues.
- The runtime controller internally returns an explicit `isReattach` flag. Its early returns conservatively report reattachment. This field is Main-internal; capability material is never transported. Background `createTerminal` requires explicit fresh-spawn evidence and binds only after its real launch token is installed and its asynchronous work completes. Older/incomplete controllers yield unavailable proof.
- Direct runtime-controller launches without registered launch attestation cannot consume successfully. The outer creation path can complete its separately captured observation after real registration. This is not a bypass for missing hook evidence.
- The existing host retirement, PTY identity/liveness, inventory, Main Project/catalog and attachment disposal hooks invalidate the same registry and gate. Source subscription invalidation also clears Run admission immediately. Admission fingerprints include the private launch fingerprint so lease loss, replacement or expiry invalidates previously bound Run observations.

No persistent grant, recovery/backfill mechanism, schema, dependency or user-facing control is added. Folder workspaces are not assumed to be git worktrees: a source must explicitly authorize their identity too; absent or ambiguous mapping stays unavailable.

## Verification interpretation

The gate tests use real temporary filesystem directories with explicitly synthetic authorization leases and terminal metadata. Registry tests run real runtime registration, Run RPC and SQLite components with source/hook evidence fixtures. Background creation tests execute the real `createTerminal` method with a fixture PTY controller. Spawn-wrapper tests use the existing registered-handler harness and fixture receipts/providers. None of these is real PTY or installed-product acceptance.

Final commands/results, failures and exact commit/parent/tree/path/blob identities belong in the local evidence receipt and Issue #25. Earlier historical 116-test results certify the parent candidate only and are not added to this candidate's totals. Only affected checks are run.

| Acceptance                                                           | Status for this candidate                                         |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Focused Node/runtime/RPC/SQLite and gate components                  | See exact final local receipt                                     |
| Real native PTY creation/adoption and independent root authorization | NOT EXERCISED; no approved source/attestation producer            |
| Electron UI/native confirmation                                      | NOT EXERCISED; no available electron skill/legal isolated display |
| Installed product                                                    | NOT EXERCISED; no frozen VM access                                |
| Legitimate restart recovery                                          | NOT EXERCISED; no persistent grant/recovery mechanism             |
| Trusted Task/Agent execution identity                                | BLOCKED / unavailable                                             |

Named Main/privacy/security and separate schema/retention review obligations remain open. AI review is not named approval. Existing Worker failure records, claims, candidate worktrees and item 11 evidence remain untouched. No remote ref, PR, Actions, merge, deployment or live Source change is part of this candidate.
