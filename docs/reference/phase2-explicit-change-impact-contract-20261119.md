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
No DevelopmentEvent v1 extension is made. There is no renderer, IPC, persistence, realtime,
network, live Source, acknowledgement UI, or security/native/E2E approval. Therefore original
fixed Phase 2 item 10 remains partial until the full #52 acceptance criteria are satisfied.

## Reproduction

The isolated review harness ran the new focused suites with 26/26 tests. The combined final
candidate plus this contract ran 14 files and 279/279 tests. Pinned TypeScript 7.0.2 Node and Web
scoped checks, Oxlint with warnings denied, and Oxfmt check passed. These are cloud-scoped results,
not native or release acceptance.
