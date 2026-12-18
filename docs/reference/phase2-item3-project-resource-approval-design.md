# Phase 2 item 3: Main consent and Windows launch resource binding

Status: **PROPOSED / requires named approvals**. No issuer, native adapter, persistence or production activation is implemented by this document. Item 3 remains INCOMPLETE; accepted Phase 2 progress stays **3/12**. The accompanying renderer change only explains existing unavailable reasons.

## Evidence and development baseline

Read on 2026-11-26: private #12 (56 comments, original freeze 6981151638 and latest 7165696115), #20 (234 comments; REST pagination 100/100/34), #25 (174 comments, last 7191761879), Draft #26 (OPEN/DRAFT, head ee83987784d7cab26ce9ddc1f2f143b9a73cf3a7), and unified feature/phase2-explicit-impact-contract-20261119 (15599392bde9ae8015bf5f857649b1e8c7cbfa8d). No successor receipt was found. Authoritative health 6685111503 is still idle/task none observed 2026-11-24T03:18:37.701Z: stale, not proof of current execution.

Implementation receipt: [7190235456](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7190235456). Source audit: [7191761879](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7191761879). Verified local baseline commit **57b1a293482a9a5fee802ed3d4d4bb05fd0b41ae**, parent **bb47c25174f954542f9f0a248013abf01199675c**, tree **0938954025b28a1fe9676547fdf89df841c0a2f5**. This commit is local-only; its published tree/blobs can be reviewed without a branch update. All source references below mean this exact commit, not current default branch.

| Source path at baseline                                           | Verified blob                            | Existing responsibility / limit                                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| src/main/ipc/repos/repo-folder-picker-handlers.ts                 | 902dc883e13f3fb131bd65220d82fd1957a587a6 | Native directory selection returns text; does not mint execution consent                                                 |
| src/main/ipc/repos/project-host-setup-handlers.ts                 | 3feb101324c3f2017fce01874add6dcbaf293468 | Editable Project/host setup metadata                                                                                     |
| src/main/run-project-assignment/bootstrap.ts                      | 2aa253996c7b2f5dcf850e70991ac8e5138e80aa | Fixed isolated Personal policy, authentic Main window and organizational confirmation; no authorization source installed |
| src/main/run-project-assignment/project-resource-authorization.ts | 3dafca354ad3a842e5dfe52a3920fb62a9211eda | Reusable private source/lease contract                                                                                   |
| src/main/run-project-assignment/native-launch-capability.ts       | a7af4459ace22373a11dd9b8565cd49d10022fb3 | One-use object token, 60-second ceiling, source subscription, generation/launch fencing, stat/realpath sanity checks     |
| src/main/run-project-assignment/native-run-launch-observation.ts  | a89b35de927cb284a7df25d2c1ba5b3e7ff50b63 | Capture/complete/discard, refuses adoption/remote/WSL, current runtime/PTY incarnation checks                            |
| src/main/run-project-assignment/native-run-admission.ts           | 7235734c65980bae0ff69b59ffcf277b0219e06f | Existing registry and unavailable execution identity; admission epoch is not ownership                                   |
| src/main/providers/local-pty-spawn.ts                             | 119b2064169515343fa04b8dfc0a657398e403ff | Actual local spawn winning shell plan and process incarnation                                                            |
| src/main/daemon/pty-subprocess/native-pty-spawn.ts                | e0332ba992180f3fc630ab37d1e98069109061bd | Actual daemon spawn and fallback effective cwd                                                                           |
| src/main/windows/windows-pty-job.ts                               | 169db375f3b0e88222a96172a0076ad972f03af2 | Exact tracked ConPTY Job query/termination; null is unverifiable                                                         |
| config/patches/node-pty@1.1.0.patch                               | 961e750da6b16a95ed5e2f6910edf0fc52f0319f | Suspended CreateProcessW → Job assignment → ResumeThread; permits native-shell breakaway, tolerates missing Job          |

For example, immutable [source contract blob](https://api.github.com/repos/Guan21/devcrew-private/git/blobs/3dafca354ad3a842e5dfe52a3920fb62a9211eda) and [whole baseline tree](https://api.github.com/repos/Guan21/devcrew-private/git/trees/0938954025b28a1fe9676547fdf89df841c0a2f5). Resolve any other path with `git show 57b1a293482a9a5fee802ed3d4d4bb05fd0b41ae:<path>` or its immutable blob above.

## Recommended scope and alternatives

Recommend a **session-only, one-launch, Windows local launch-origin authorization** first. It authorizes starting the selected Run launch at the confirmed physical Project folder; it does not attest all files touched by an arbitrary shell/agent, Task success, code correctness or enterprise identity. Even after this slice passes, trusted Task/Agent facts remain unavailable until operation-scoped producer evidence and any durable binding protocol are separately accepted.

Alternative A, inferred trust from existing registration/assignment/cwd strings, is rejected: it preserves no independent consent or physical resource custody and admits A→B→A/reparse races. Alternative B, durable unattended restart authorization, adds grant storage, protected installation identity, crash consistency, old-client handling and daemon recovery; defer it pending schema/security review. Alternative C, filesystem confinement for arbitrary agents, requires a separately designed Windows isolation/enforcement mechanism; Job objects and directory handles do not supply it. If frozen item 3 requires that stronger fact, this limited slice cannot close it.

## 1. Where user authorization comes from

Proposed user entry: an explicit **Authorize next local launch** action for a selected Project in the existing Personal-local settings flow. This is a separate meaning from Assign/Reassign Run. The existing declaration confirmation must retain its organizational meaning. No global folder-picker, Project row creation, GitHub consent or agent RPC silently grants permission.

Proposed Main component: a bounded `ProjectResourceAuthorizationSource` implementation composed in `run-project-assignment/bootstrap.ts` and passed to the existing `attachNativeRunAdmissions` source argument. A domain-specific proposed module `project-resource-consent.ts` owns confirmation state, not another capability/registry. It authenticates the exact current Main BrowserWindow/WebContents/main-frame/document/Session using the controller's existing pattern, refetches selected Project/setup/workspace metadata, and rejects Corporate/serve/paired/remote/SSH/WSL. Metadata chooses what to ask about; only the fresh Main-held user confirmation plus native resource acquisition authorizes it.

Main opens a single-folder native picker and shows a second explicit confirmation identifying Project, canonical physical folder, local host, one launch, 60-second deadline, and that this is launch-origin permission. After each await it rechecks document generation, policy, Project/setup identity, pending selection and native handle identities. Cancellation, navigation, catalog mutation or mismatch closes provisional handles and mints nothing. Folder workspace is an explicit discriminated workspace kind, not a fake Git checkout. Multiple mappings or Git root differing from selected workspace are denied pending separate scope choice. UI wording/wire proposal is subject to named Main/security review before adding the action.

Lease scope: exact Main profile/session, Project, workspace, native/local host, physical root identity, ownership epoch, and single launch intent. Use the existing gate's opaque object token; never expose it, launch secrets, handles or resource IDs to renderer/CLI. Proposed consent deadline is exactly issue monotonic time + 60,000ms, never extended on read or by repeated resolve. Existing source must return the same immutable expiresAt for a lease. At most one pending authorization per selected Project/workspace; replacement synchronously revokes the old one. Use existing gate capacity (256), not unbounded shadow storage.

Consumption: the existing prepare/consume/discard object path remains the sole JS capability gate. Proposed source keeps a separate internal lease state (pending → reserved for one launch → bound, or retired) so multiple prepare calls cannot redeem one user consent for several launches. This is implementation state inside the source, not a parallel user authorization protocol. Binding lifetime also ends at the original 60-second deadline in the first slice; continuing a process does not extend permission or factual validity. Expiry/revocation removes attestation eligibility; it does not kill user work.

## 2. Physical root and Windows replacement policy

Proposed initial support: Windows local fixed NTFS volume, ordinary directory chain, no reparse point in any component, no UNC/network drive, SUBST alias, device namespace supplied by caller, mount junction, symlink, cloud placeholder or unsupported file-ID query. Unsupported/ambiguous cases are unavailable, not silently resolved.

Proposed native adapter in the existing reviewed Windows native surface (exact packaging location **待确认**) acquires directory handles with `CreateFileW`, `OPEN_EXISTING`, `FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT`, directory read-attributes/list access. Inspect attributes/tag for **every** component from the volume root. Do not just test the final leaf: intermediate links can redirect a path. Pin the inspected ancestor chain while resolving descendants; use volume GUID form and handle-derived normalized final names. Identity is host session + volume identity + FILE_ID_128 from `GetFileInformationByHandleEx(FileIdInfo)`, not case-folded path equality, displayed drive letter, stat inode alone or final-path text.

Proposed conservative sharing: retain ancestor/root handles without write/delete sharing while permission is live, refuse sharing conflicts, and test actual Windows rename/reparse behavior. This can reduce compatibility and block legitimate directory metadata changes; it requires native/security approval and empirical testing. A list of stat checks before/after spawn cannot substitute for the pinned interval. Do not assert that holding a leaf pins its parents, or that disallowing delete alone prevents reparse mutation. The exact safe native traversal and supported access/share flags remain a **待确认 native feasibility gate**; if any component can be substituted in the interval, refuse proof. No ad hoc runtime Add-Type/PowerShell inspection or new dependency.

At native launch, validate all retained identities, use the pinned chain's canonical winning cwd in CreateProcessW, and reject an alternative/fallback cwd. A drive-mapping alias must never be re-resolved after validation. If node-pty/ConPTY cannot consume the reviewed canonical form safely, do not emit a binding. Root/ancestor handles are retained through the short lease and operation being attested, and always closed on retirement. Directory contents may still change and a shell may chdir/open absolute paths elsewhere: these handles establish root identity/launch origin only.

Microsoft references support the primitives, not correctness of this proposed composition: [directory handles](https://learn.microsoft.com/en-us/windows/win32/fileio/obtaining-a-handle-to-a-directory), [CreateFileW flags/sharing](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew), [file identity](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info), [handle-derived names](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getfinalpathnamebyhandlew). File IDs compare open objects on one computer; they are not a durable cross-restart authority or a content hash.

## 3. Ownership epoch and invalidation

Owner is the proposed Main source instance. It creates a random boot namespace on startup and a fresh unpredictable epoch for each explicitly confirmed Project/workspace/root binding. Maintain active epochs only in that source's memory; retained native handles are owned by the launch host. Do not reuse admission UUID, Store timestamp, SQLite row revision or catalog cache generation as ownership epoch.

| Event                                                       | Required ordering                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Project/root/setup/host/realm edit, deletion or A→B→A       | Retire epoch and emit source invalidation synchronously before mutation becomes observable; close handles after host binding is ineligible |
| Rebind/reconfirm                                            | Retire prior epoch first; new Main confirmation and handle acquisition produce a fresh epoch                                               |
| Window close/navigation/renderer replacement/Session change | Invalidate pending confirmation and launch eligibility before late callback can complete                                                   |
| PTY replacement/exit/disconnect, host unverifiable          | Existing registry invalidation retires launch/Run observation; source binding retires too; disconnect is unverifiable                      |
| App restart                                                 | New boot namespace; all old tokens/epochs/monotonic deadlines invalid, no restore from persisted rows                                      |
| Daemon survives Main restart                                | Existing work may remain live; old grant is unusable. Reattach is not a new trusted launch                                                 |

Every asynchronous native callback captures boot + ownership epoch + launch intent + source generation, then compares them to the still-current object and native receipt at publication. Old callbacks only release their own handles/slots; they cannot clear a replacement epoch or publish into it. Source.subscribe drives the existing gate and admission invalidation; revoke must become visible before queued responses can revive old state. Native handle release is idempotent and native identity is checked before any process action.

Initial recovery rule: fresh user confirmation plus a **new** launch after restart is legitimate reauthorization, not restoration of old execution proof. Resuming an existing live daemon/agent requires a future authenticated host challenge and retained-handle/incarnation proof (including boot/generation continuity); no such production protocol exists today. Unattended recovery stays unavailable. No persistent epoch or startup auto-grant is proposed in the first slice.

## 4. Actual launch/host/process binding

Reuse real local/daemon spawn and current runtime/PTY incarnation. Proposed host-private launch receipt is emitted from the native winning CreateProcessW path while process HANDLE is still retained, after Project resource check and successful Job assignment and before ResumeThread. It binds source boot/epoch, one-use launch intent, execution-host instance, root-handle identity, actual shell process handle/creation time, ConPTY identity, Job and winning cwd. A PID string alone is insufficient. Both inline local and daemon hosts need the same semantics; mixed/old host binaries report unsupported, never synthesize success.

Existing patch already uses suspended launch → Job assignment → resume. **Today it tolerates Job failure and permits native-shell breakaway** (patch lines 743–786); capability availability cannot be inferred from exports alone. An opted-in attested launch must deny attestation on missing Job or weaker policy. Do not globally change ordinary PTY availability or silently disable installer breakaway. Whether the approved slice requires a dedicated strict Job for the selected launch, and whether launch should abort versus proceed without attestation, are security/native decisions. Recommended first slice: preserve ordinary launch behavior, produce no attestation on failure; only an explicitly reviewed attested operation may require strict enforcement.

A Job proves tracked process membership and supports bounded tree lifecycle operations. It does not prove all descendants remain members under breakaway, directory access confinement, Task completion, Agent identity or Project ownership. [Microsoft Job semantics](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) require checking effective policy, not merely finding a Job.

The present `complete(actual)` gets runtime/provider metadata, not this handle-backed native receipt. The existing lease's `resourceId=dev:ino` validation is a sanity check, not this proof. **Do not populate the existing source from fake handle data to make the gate pass.** Review a minimal private native-receipt extension and lease identity representation; avoid changing public wire/schema. If daemon boundary is used, negotiate a capability and authenticate the actual local host channel; old peers lacking it yield unavailable. Client and execution host update independently. No renderer/RPC-supplied receipt is accepted.

Failure/cleanup: selection cancel and lease expiry close provisional handles; every spawn throw/fallback mismatch/failed registration consumes or discards pending intent, removes the matching epoch binding, and closes its handles. If a process already exists, use existing host disposal and exact ownership guard for test/failed-launch-owned cleanup; do not kill other user tasks to obtain proof. Process exit and resource-release callbacks retire before publishing exited; Job query null/transport loss yields unverifiable, never exited. Detach preserves existing process behavior but drops eligibility. Reconnect cannot resurrect retired proof. Closing the source unsubscribes and retires everything even if one cleanup throws.

Windows outside the narrow supported filesystem case, macOS, Linux, WSL, SSH, paired servers and Corporate execution are **NOT COVERED** by this proposed slice. Folder workspaces on supported local directories require explicit mapping/confirmation; no Git-only assumption.

## 5. Data, persistence and trust boundaries

| Input                                                                 | Permitted use                                                                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Main authenticated current document + actual native confirmation      | User intent for exact short-lived launch scope                                                               |
| Native host retained directory/process/Job handles                    | Physical object and launch-origin evidence within proven lifetime                                            |
| Project Catalog / Store / Run/Task rows                               | Lookup and integrity checks; never independent ownership                                                     |
| Renderer selectors, RPC requests, hook claims, terminal OSC/cwd, logs | Untrusted intent/observation; cannot mint or restore grant                                                   |
| Fixtures, injected source/host metadata                               | Component tests only, never real acceptance                                                                  |
| Committed Task completed state                                        | State transition only; requires independent task/dispatch/producer provenance before trusted execution facts |

No new persistent table/column, telemetry, export, external endpoint, DevelopmentEvent or parallel registry. Reuse `ProjectResourceAuthorizationSource`, `NativeLaunchCapabilityGate` and current admission registry. Proposed private in-memory records: ConsentLease (scope, immutable deadline, boot/epoch, state); NativeResourceLease (opaque pinned handles/IDs); LaunchReceipt (exact native launch/process/root identity). No handles or secrets in SQLite, renderer DTO, argv, terminal environment or logs.

For durable Task/Run evidence in a later slice, schema owner must choose atomic binding creation/retirement, versioned migration, WAL/transaction/crash consistency, rollback/older-client refusal, retention/deletion and data minimization. Existing user_declared assignment/audit schema remains separate. A root capability must never upgrade user_declared provenance. The implemented UI patch reuses the already optional `executionIdentity` DTO and fixed copy; no wire changes.

## 6. Decisions to approve by name

Reviewer names are **待确认**; no approval has been obtained here. cc-orca #140 review is COMMENTED, explicitly not schema/security/retention APPROVE; #142 reviews are empty at refresh. #138/#141 product direction is not that approval; item 11 Owner offline acceptance does not extend it.

| Decision                        | Required named owner / proposed answer                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 user intent and privilege    | Main + privacy/security: separate authorize-next-launch action, exact current document/session, local Personal only, 60s and revoke rules                      |
| S2 epoch custody / threat model | Main + security: source memory + boot namespace, all mutation/await fences, no authority against a malicious same-user arbitrary code process                  |
| S3 physical resource proof      | Native + security: supported NTFS/ancestor pinning/share flags, strict no-reparse policy, canonical cwd handling and measured replacement races                |
| S4 process and host receipt     | Native/Main + security: actual handle-backed receipt, Job/breakaway failure policy, negotiated authenticated daemon channel, cleanup and no PID-only authority |
| S5 fact vocabulary / Task scope | Schema/domain + security: launch-origin only; independent Task/Dispatch/Agent operation evidence needed before trusted execution, no new v1 event              |
| S6 durable recovery / retention | Schema + security: defer persistence; separately approve versioned durable protocol before unattended restore                                                  |
| S7 existing ledger activation   | Schema/retention + Main/security: original A1/A2 production gates remain open, unchanged by this design                                                        |

Directly authorized this round: source/approval inspection; concrete design; fixed unavailable explanation using existing DTO; regression/type/lint/format/security checks; local candidate and sanitized #25 receipt. Not directly authorized: production issuer/native/schema activation, live Source, installed Personal data access, frozen VM use or widening feature gates.

## 7. Repeatable verification and acceptance runbook

All commands run from the isolated candidate root, ordinary Windows account, E: scratch, `ORCA_BACKGROUND_LAUNCH=1`. Never rebuild node-pty into a borrowed shared node_modules or run GUI/native-focus tests on the user's desktop. New native code must be built before launching; no sandbox weakening.

Already executable narrow regression commands (not full item 3 proof):

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts src/renderer/src/components/run-project-assignment/run-assignment-model.test.ts src/renderer/src/components/run-project-assignment/run-assignment-controller.test.ts src/renderer/src/components/run-project-assignment/RunProjectAssignmentSection.test.tsx --maxWorkers=1 --no-file-parallelism
node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.tc.web.json --singleThreaded
node config/scripts/check-changed-code-quality.mjs 57b1a293482a9a5fee802ed3d4d4bb05fd0b41ae
```

Existing native/Electron prerequisites, **NOT RUN this round**, only on a separate approved Windows QA display/profile with correct Node/Electron native ABI:

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
$env:ORCA_TEST_ARTIFACTS='E:/AgentData/Codex/task-work/item3-approved-native-qa'
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts src/main/windows/windows-pty-job.win32.test.ts --maxWorkers=1 --no-file-parallelism
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts src/main/run-project-assignment/controller.electron.test.ts --maxWorkers=1 --no-file-parallelism
# Dedicated QA checkout and exact approved rebuilt package, not the user's app:
corepack pnpm run smoke:windows-pty-native-capability -- --exe=dist/win-unpacked/Orca.exe
```

The Job test and packaged smoke prove native process mechanics only. The Electron test uses fixture catalog/confirmation. None proves a real Project root grant. Installed EXE/package signature/hash and same-SHA source manifest must be recorded before any installed result. An unpacked-package smoke is not installer acceptance.

The following is the concrete future acceptance matrix; its producer and end-to-end harness are **not implemented**. No currently executable command proves these missing cases. After S1–S5 approval, extend the existing native/Electron/packaged harnesses rather than invent a generic attestation fixture. Each added case must get a pinned exact command/test name in the approval receipt before running:

| Gate                           | Actual action / required observation                                                                                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real PTY positive              | User confirms P/root A; actual pinned native spawn creates shell and benign local task in A; host receipt matches retained handles, winning cwd, Job, PTY incarnation; one consent admits one launch only                                                                                                                 |
| Physical replacement negatives | At each acquire/confirm/pre-spawn/pre-resume boundary try rename/swap ancestor or leaf, junction/symlink, alias and fallback B; OS blocks substitution or attestation is refused before publication; unrelated canary survives                                                                                            |
| Scope negatives                | Wrong P/workspace/host/realm/process, duplicated token, two concurrent launches and Task dispatched to other Project all refuse proof                                                                                                                                                                                     |
| Electron consent lifecycle     | In real sandboxed app: cancel, reload, navigate, close, switch P/root A→B→A while dialog/native callback pending; clear state precedes late results; old dialog cannot authorize                                                                                                                                          |
| Revocation                     | Explicit revoke/expiry, Project/root edit, PTY exit and host disconnect immediately remove eligibility; ordinary work preserved; reconnect does not revive old epoch                                                                                                                                                      |
| Installed product              | Install exact approved build in operator-approved disposable guest; verify build/native binaries and isolated profile; execute actual confirmation/launch/revoke through product, with hidden renderer CDP screenshots where possible                                                                                     |
| Legal restart                  | Same guest: confirm and launch, restart Main with daemon alive, then restart whole app/host; old epoch/token rejected; persisted user_declared association may reload only as declaration. Fresh confirmation + new launch works. Existing-process recovery remains unavailable until separately approved protocol exists |
| Task fact integrity            | Only after producer/schema approval: atomic final COMMIT, rollback, reopen/completion dedup, same Run cross-Task/Project isolation, retained producer incarnation and post-revocation rejection; never count status text as success                                                                                       |

Environment **待确认**: available operator-approved disposable Windows guest/isolated display (no frozen VM access), installed package/build provenance, reviewed electron skill/CDP workflow, native ABI and signed build toolchain, NTFS volume/EDR/share-mode compatibility, supported canonical cwd form, authentic daemon protocol feature negotiation and named reviewers. Do not weaken security/permissions or restart/control Workers to satisfy prerequisites.

This round real PTY / Electron product / native confirmation / installed app / legitimate restart recovery: **NOT EXERCISED**. Component markup tests are presentation evidence only.
