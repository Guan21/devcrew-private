# Phase 2 explicit Change Impact contract candidate

This private review candidate advances the still-open scope in `Guan21/cc-orca#52` beyond
historical file overlap. It is deliberately an inert shared-domain contract, not a production
source, authorization decision, backend, UI activation, or completion claim.

## Covered contract

- Explicit task dependency, module, public API, shared type, schema, and package dependency facts.
- Exact Project/source/producer/authorization revision admission and allowlists of referenced
  Tasks, owners, impact kinds, and scope references.
- Monotonic fact replacement and explicit retraction.
- Evidence-backed owner routing plus deterministic soft warnings.
- Deterministic structured `DEPENDENCY_IMPACT` events and owner-routed Attention items.
- Authorized acknowledge, dismiss, and reopen decisions with a monotonic audit trail.
- Strict JSON decision journal replay/append for a future approved persistence adapter.
- Strict JSON fact ledger for cross-batch replacement, retraction, replay and recovery.
- `blocksWork` is always `false`; this contract cannot lock files or approve/deny execution.

## Fail-closed behavior

Unknown fields, changed source bindings, foreign Tasks/owners/kinds/scopes, self-impact, duplicate Tasks, stale fact
revisions, stale decision revisions, replayed decisions, wrong warning IDs, wrong authorization
revisions, and unauthorized actors are rejected. Explanations remain inert data.

## Not supplied by this candidate

The event and Attention projection is pure data and does not publish, persist, or route anything.
The decision journal is serializable domain state, not a durable database or retention policy.
The fact ledger models bounded recovery but does not grant storage authority or choose a backend.
The caller still needs a separately approved Main/backend producer that proves source identity,
Project/Task authority, owner identity, revision issuance, durable retraction, and audit retention.
No DevelopmentEvent v1 extension is made. Production IPC, durable persistence, realtime,
network, live Source, and security/native/E2E approval remain pending. Therefore original
fixed Phase 2 item 10 remains partial until the full #52 acceptance criteria are satisfied.

## Reproduction

The isolated review harness ran the new focused suites with 26/26 tests. The combined final
candidate plus this contract ran 14 files and 279/279 tests. Pinned TypeScript 7.0.2 Node and Web
scoped checks, Oxlint with warnings denied, and Oxfmt check passed. These are cloud-scoped results,
not native or release acceptance.

## Integrated offline review flow

`ExplicitImpactReviewSession` now composes fact admission, cross-batch ledger replay, decision
journals and Attention/event projection. A supplied storage adapter reads one bounded JSON
operation history and atomically compares the previous snapshot before saving. The current
grant is obtained again for each read and write; missing/revoked grants fail closed. Rejected
saves do not update the visible status. Previous decisions remain in the history after retraction.

`ProjectPulsePage` accepts an optional `impactReview` prop. Its panel shows the reason, owners,
tasks, scope and evidence, with acknowledge/dismiss/reopen actions and decision history. With no
prop, the existing page behavior remains unchanged. No app-level caller or live producer is
enabled by this review candidate. The host must supply a trusted grant provider, decision IDs
and timestamps, an authorized atomic durable adapter, and refresh notifications. The test adapter
holds serialized JSON in memory; it proves reconstruction, not disk/backend durability or realtime.

Five DOM integration cases exercise facts → Pulse → decisions → snapshot reload, rejected save,
revocation, reviewed-warning retraction, and foreign source/warning rejection. The combined review
matrix passes 15 files / 284 tests using the repository Button and Badge implementations; pinned
TS7 Node/Web scoped checks, changed-file lint and formatting pass. The isolated harness adds a
Button alias only to resolve that existing primitive. Native/full types/security/E2E and rendered
Electron screenshot review remain pending; the advertised Electron validation skill is unavailable
in this environment. All test processes use `ORCA_BACKGROUND_LAUNCH=1`.
