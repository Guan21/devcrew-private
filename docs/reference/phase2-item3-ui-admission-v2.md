# Isolated UI admission v2 implementation

Owner authorization: [7277817024](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7277817024).
Design: [7276781060](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7276781060),
SHA256 `4dffff78ce49cbc5854921db95194cc5babe5717ab8caa77bbf8dde90172914c`.
Technical review: [7277241468](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7277241468).
Baseline: `9e38e6d5555c23ff63769e00f7c695e0057025fc`.

Item 3 remains **INCOMPLETE**; Phase 2 remains **3/12**. Implementation,
injected regression evidence, native acceptance and real execution acceptance
are separate claims.

## Implementation and verification sequence

1. Preserve the original worktrees and create a new checkout from the exact baseline.
2. Add failing tests for Main reservations, strict IPC, separate prepare/submit,
   atomic capability composition and lifecycle retirement under its writer lock.
3. Reuse the existing Run, Task, ordinary dispatch and terminal prompt domains.
   Extract transaction-neutral minting; keep ordinary RPC/CLI/Worker semantics.
4. Connect captured document/proof/operation and exact provider identities across
   awaits and actual writes. Test cancellation and late callbacks against a successor.
5. Run full Node/CLI/Web typechecks serially, affected regression suites and repository
   static gates. Record exact commands, exit codes and the final candidate externally.
6. Freeze a clean candidate, verify new-SHA guest inputs and run native acceptance
   within the approved startup scope. Owner's later explicit host-guard override
   applies only to the existing isolated 2048 MiB QA guest; see below. Post only new evidence to #25.

## Boundaries

The existing fixed Windows Personal/local/offline profile policy is unchanged.
The composition passes `allowSubmit: () => false`: this commit grants no real turn.
The runtime ports additionally require a Main-held verified launch for the exact
isolated child/home/login/zero-request environment. No such producer is installed
by this commit. Accordingly the shipped composition's prepare returns
`BLOCKED / ISOLATED_CHILD_PREFLIGHT_UNPROVEN` before any process, Run, Task,
dispatch, capability, model request or task input. These gates are deliberate;
the injected integration suite does not satisfy them or enable production.

The acceptance prompt is Main-owned, UTF-8 with no trailing newline:

> 只回复 OK，不调用任何工具或命令，不读取文件，不访问仓库或网络。

Prepare and submit accept only their scope selectors and operation reference.
The reference conveys no authority between documents. Main reserves distinct
handles/panes before spawn, matches winning origin/result/registered authority,
and retains the captured proof rather than rebinding callbacks to a later grant.
Ordinary captures cannot consume a reserved grant. Disposed handles retain only
denial tombstones, preventing stale continuations without retaining old operation graphs.

This Main composition uses reservation-only proof observation: ordinary Run captures
and broad same-root origins cannot acquire UI proof even before prepare. Main reads
have no legacy proof fallback. Private attempts must match the original operation's
exact committed Run/Task/dispatch, request and agent before consuming their one use.

Submit consumes once synchronously, atomically creates ordinary dispatch and mints
capability under the lifecycle writer lock, captures the post-mint generation,
and sends only the fixed prompt. It does not build the Worker preamble. Both actual
paste and Enter reuse the original AbortSignal and beforeWrite guard. Successful
write callbacks preserve partial input facts even if later authorization is lost.
Only independently stamped native hook evidence can prove turn start.

Retirement uses a Main-private frozen ticket and compares Run/Task/dispatch,
creator/generation, current binding, complete dispatch sets and Worker/federation
associations under the same write lock. Completed or replaced ownership exits
without business writes. Commit/rollback uncertainty retains both errors and
quarantines the operation without automatic retry. Revocation is synchronous;
pending cleanup belongs to the original operation even after window disposal.
Database retirement does not require the revoked grant or terminal liveness.
An exact owned process may receive one stop request; its actual verdict remains
`live`, `unverifiable` or `exited`. Unconfirmed resources prevent another prepare.

## Remaining acceptance

The initial 2026-11-30T15:09:29Z native host sample was 518 MiB available,
below 3072 MiB (guard exit 2). That historical failure remains unchanged.
Owner subsequently cancelled this host startup threshold for the same isolated
2048 MiB QA guest ([7306375111](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7306375111)).
Later execution may reuse that limited override without increasing guest RAM or
ending unrelated processes; an override is not a guard PASS.
No VM restore, optical replacement, guest build, Electron window or guest CDP was
performed in that preflight. The prior ISO/controller pin the old candidate;
their source and manifests cannot certify this candidate. New source/archive,
material hashes and immutable guest paths must match the final commit before use.
Guest window-only evidence also cannot bypass the fixed host profile guard.

Actual child CODEX_HOME, login and zero-extra-fee conditions remain BLOCKED until
independently proven without a model request. Real Codex turn, production enablement,
live Source, Worker/claims operations and publication remain outside this authorization.
Raw verification/native evidence is retained under
`E:/AgentData/Codex/task-work/phase2-item3-ui-admission-v2-20261130/`.

## Isolated Windows development build contract

The product build profiles remain `default` and `corporate`. Neither means that
native execution admission is enabled; `ORCA_BUILD_PROFILE=personal` is not a
supported profile. The original `personal` comparison was unreachable in normal
builds and must not be repaired by treating every default build as Personal.

For the approved Windows Personal offline development candidate, run:

```text
node config/scripts/run-isolated-native-electron-vite-build.mjs
```

This explicit entry delegates to the normal Electron Vite build runner. It refuses
non-Windows and non-default product profiles, and sets the versioned
`ORCA_ISOLATED_NATIVE_BUILD` input. The build resolver emits the matching compile
stamp only into Main. Ordinary builds emit `null`; Corporate and unknown profiles
cannot obtain the stamp. Runtime environment changes cannot replace the compiled
stamp. The shared contract is `src/shared/session-native-build-contract.ts`.

The stamp only retains the development composition branch. Main still requires
Windows, unpackaged execution, the exact isolated profile/Store/database, offline
unpaired runtime, eligible native Project/workspace, root custody and genuine fresh
confirmation. Packaged applications refuse even with a stamped bundle. No verified
launch producer is installed, and `allowSubmit: () => false` remains in force.
Retaining the branch does not prove that a guest reached
`ISOLATED_CHILD_PREFLIGHT_UNPROVEN`, or prove child home/login, a turn or UI facts.

Owner approval in issue #25 comment 7315130463 limits the QA guest adaptation to
the fixed `C:/dae9/profile`. The former host E: profile is no longer accepted by
this development composition. There is no runtime path override. The profile's
environment and userData must match this fixed spelling and canonical location.
The Store adaptation approved from #25 comment 7328361429 accepts only the normal
`C:/dae9/profile/profiles/local-default/orca-data.json`, using the existing pure
profile path APIs. Main requires the active index/profile IDs to be `local-default`,
the profile kind to be `local`, and the active directory/dataFile and actual Store
to match. Missing or inconsistent profile state, legacy root Store, other profiles,
aliases and traversal spellings refuse. The orchestration database remains at
`C:/dae9/profile/orchestration.db`; no Store is created, moved or copied by policy.

Each policy evaluation rechecks fixed spelling, canonical identity and Node
`lstatSync().isSymbolicLink()` at the profile root, `profiles`, `local-default` and
Store. This rejects Node-observable symlinks/junctions, canonical relocation and
filesystem errors; it is not proof of rejection of every Windows reparse tag.
The Project-root native full reparse-attribute rejection remains unchanged.
Profile/Store changes after attachment make availability refuse. Register the
Personal Project/workspace through normal product UI and obtain genuine human
native confirmation before measuring the missing-producer refusal. This approval
does not include an account bootstrap child, a permissive verifiedLaunch producer
or a real turn.

## Desktop RPC readiness and native composition

Window creation and RPC startup remain concurrent. The window attaches its document
and unavailable IPC handlers immediately; an absent DeviceRegistry never counts as
an empty registry and does not attempt native construction. The successful desktop
RPC startup boundary completes only the pending composition for that exact attached
window. It rechecks the original Store/runtime/RPC/profile identities, window
liveness and every existing policy guard before construction. A replaced or
destroyed window clears pending ownership; a construction attempt consumes it even
if a later constructor fails. Duplicate readiness cannot reinstall the composition.
Handlers read the current private source/operation objects after deferred installation,
and document and policy checks still apply on each request. Failed RPC startup does
not invoke completion. Serve mode receives no desktop completion callback.

This bounded wiring repair is under the existing Owner A7 scope (#25 comment
7277817024). It creates no authorization grant: fresh native confirmation remains
required, `allowSubmit` stays false, and no bootstrap or verified-launch producer
is installed. Unit lifecycle checks prove composition timing and refusal boundaries;
they do not prove guest native confirmation, child/account preflight or a real turn.
