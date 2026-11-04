# Bounded local Worker maintenance

This queue lane removes prompt forwarding for two **implemented fixed operations** after native adoption. It is not a remote shell, an interactive Codex bridge, a profiler, or permission to self-upgrade. The existing running scheduler polls Issue #20; no new service or credentials are introduced.

Only `Guan21` / `OWNER` comments with the exact prefix below are accepted. Every field is required; additional fields (including commands, goals, paths, budgets, after, publish and onFailure) are rejected. `workerSha` must be the actual newly validated/adopted immutable Worker, never the old87c parser. `targetWorkerSha` identifies the preserved failed execution and may differ from the newly adopted Worker. `sha` must match that target report's source.

```text
DEVCREW_LOCAL_CODEX_MAINTENANCE_V1
{"id":"unique-maintenance-id","operation":"inspect-failure","sha":"<target source full SHA>","workerSha":"<actually adopted full SHA>","targetTaskId":"<preserved failed task ID>","targetWorkerSha":"<actual failed execution Worker SHA>"}
```

## Operations

- `inspect-failure`: inspect a matching delivered durable FAIL report. Return only existing bounded failure metadata/test classifications, never raw report output. No command/model/test execution.
- `node-typecheck-capture`: only for a delivered FAIL with a recorded `typecheck-node` timeout. Verify clean Worker and byte-identical frozen lockfile, create a fresh detached source worktree, reuse current frozen dependencies by junction/symlink, and execute only `node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.node.json`. No install or model. Fixed15-minute deadline,1MiB per stream cap, existing hidden process transport/barrier. Separate raw streams, timing and OS available/total memory samples stay local. No original worktree/cache mutation. This is NOT native CPU/stack/paging profiling or a reproduction of the historical timeout.

The transport currently cannot certify native descendant termination in its returned result. Therefore every semantic capture creates a persistent `maintenance-reconciliation` hold, even on exit0. Natural root/stream completion is never called full-tree termination verification. No further task can execute under that hold, including after resume; native identity/evidence reconciliation is required, with no automatic state-clearing API. A crash before the terminal report leaves the existing incomplete claim barrier. Errors before capture return a bounded FAIL; raw errors/paths are not published.

## Ordering and recovery

Stop/pause, Worker cleanliness/identity, incomplete claims and outbox delivery retain priority. Eligible maintenance runs before development continuation selection, so `failure-needs-decision` does not itself prevent authorized inspection. Maintenance has no dependency fields and cannot declare the original failure resolved or release PASS-dependent development work. A new ID cannot repeat a completed operation against the same target execution. Shared exclusive claim, durable result, running heartbeat and deduplicated outbox are reused. Delivery retries publish a result; they never repeat execution.

A maintenance PASS means inspection/capture completed. It is not source QA, product safety approval, an audit replay, a fix or full autonomous closure. Closed operations deliberately do not perform compiler downgrades, policy changes, process cleanup, arbitrary repairs or adoption. Real native profiling still needs a reviewed implementation/capability; this initial lane does not replace that workorder with a plain check.

## First adoption and acceptance

Cloud tests use isolated Linux fixtures/stubbed transport. Do not treat them as Windows acceptance. Independently review the final immutable diff, run all native bootstrap suites/types/lint/format/scanner, retain original hooks, and adopt through the existing controlled takeover. Do not send these new envelopes to87c or upgrade the running Worker from a queue task. A one-time native adoption remains necessary because the current installation cannot understand this protocol.

At the actual adopted SHA demonstrate a real Owner-bound `inspect-failure` through polling, STARTED/running health and exactly one terminal receipt; unchanged target FAIL/claim/hash; successful delivery retry without replay; wrongSHA/reusedID/extra-field rejection; pause/stop and incomplete-claim priority. Capture acceptance additionally requires honest termination-hold evidence and original cache preservation. Keep Issue #25 OPEN until its other gates, natural logon and controlled loop acceptance have actual evidence. No forced logout/reboot, merge, deploy, Actions or live Source.
