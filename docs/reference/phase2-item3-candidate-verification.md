# Phase 2 item 3 local candidate evidence

This is an isolated Windows Personal candidate, disabled by default. It implements
an organizational `user_declared` Run/Project association and an unwired committed
Task-status observation prerequisite. It does not complete frozen item 3.

The parent is `15599392bde9ae8015bf5f857649b1e8c7cbfa8d`. A1 #140 remains
Draft/unmerged at `359d351bab3a4673f0ed69e61de2805c76d09a5b`; A2 #142 remains
Draft/unmerged at `7964c681d4f08948c5c303a28e54897dca0ab644`. Those reviews and
historical checks are not approval or validation of this new tree.

## Implementation and narrow repairs

- Assignment storage separates durable current state, ever-associated classification,
  revision and Run incarnation from the expiring 14-day audit. Retention/manual clear
  preserve classification and CAS. Migration, failed COMMIT, two-connection conflict,
  replay, deleted/recreated Run, Project purge and reopening have SQLite coverage.
- Main composes a dedicated isolated-profile gate, exact document/frame/Session
  authority, current native coordinator eligibility, bounded selections and native
  confirmation with after-await revalidation. Corporate/remote/SSH/WSL/paired
  requests remain denied. Dedicated preload and General settings use redacted DTOs.
- Task capture participates in the actual writer transaction; an independent read-only
  connection sees only final COMMIT. Rollback, duplicates, recompletion and overflow
  are covered. Trusted execution always returns `missing_independent_owner_epoch`.
- Removed event-name union loops in the assignment controller and pre-existing Impact
  delivery where Electron's overloads rejected them. Identical literal subscriptions
  and matching cleanup preserve retirement behavior without type suppression.
- Typed test receipts and event values replace invalid mock types. The activation
  fixture is Windows-only, matching its fixed Windows profile and production policy.
- Reused the existing renderer include/JSX/alias repair from the preserved item 11
  candidate for the Node composite project. The existing Impact UI uses a readonly
  action tuple annotation. Web explicitly lists the 39 existing cross-layer imports
  identified by TS6307; compiler options and exclusions are unchanged. No tests were
  removed and no dependencies were added.

## Verification receipt

All tests/app fixtures use `ORCA_BACKGROUND_LAUNCH=1`. Validation uses Node 24.21.0,
the existing dependency tree, one test worker and no file parallelism. Compiler/static
steps run sequentially with `GOMAXPROCS=1`, `GOMEMLIMIT=1024MiB`, `GOGC=50`.
Raw evidence stays under `E:/AgentData/Codex/task-work/devcrew-item3-20261126/`.

| Check                                                                 | Current result                                           | Evidence                                        |
| --------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| Combined database/Main/preload/UI/migration/window/Impact regressions | PASS: 55 files, 421 tests; no skipped tests              | `resume-tests.json`, `resume-tests.log`         |
| Guarded-table source boundary                                         | PASS: 1 file, 5 tests, 5.21 seconds                      | `resume-source-boundary.json`, `.log`           |
| Node and CLI full typechecks                                          | PASS: exit 0 each                                        | `resume-checks-status.json`                     |
| Web full typecheck                                                    | PASS: corrected file list, exit 0                        | `resume-typecheck-web-final-status.json`        |
| Changed-code native/type-aware/React Doctor                           | PASS: 0 new findings across 40 source files in each scan | `resume-code-quality.log`                       |
| Corporate forbidden endpoints                                         | PASS: 12,427 files, 0 new violations                     | `resume-forbidden-endpoints.log`                |
| Formatting and diff whitespace                                        | PASS: all 46 candidate files                             | `oxfmt --check` and `git diff --cached --check` |

The combined run includes real hidden Electron processes with sandbox,
contextIsolation and webSecurity enabled and nodeIntegration disabled. It verifies
preload/IPC assignment, same-URL reload denial of an old token, process exit, a second
process reading persisted state, reconfirmation classification and revocation.
Catalog, Run eligibility and confirmation are injected fixtures. This is an engine
integration PASS, not a native-dialog or installed-product PASS.

The exact combined command is `node node_modules/vitest/vitest.mjs run --config
config/vitest.config.ts` followed by: `src/main/runtime/orchestration/db`,
`src/main/runtime/orchestration/orchestration-all-start-versions-migration.test.ts`,
`src/main/runtime/orchestration/orchestration-version-skew-migration.test.ts`,
`src/main/runtime/orchestration/orchestration-legacy-storage-db.test.ts`,
`src/main/runtime/orchestration/orchestration-run-list-compatibility.test.ts`,
`src/main/runtime/orchestration/r1-identity-migration.test.ts`,
`src/main/run-project-assignment`,
`src/renderer/src/components/run-project-assignment`,
`src/preload/api/run-project-assignment-bridge.test.ts`,
`src/preload/corporate-preload-api-filter.test.ts`,
`src/renderer/src/components/project-pulse/ImpactReviewDelivery.test.tsx`,
`src/main/window/createMainWindow.test.ts`, and
`src/main/github/explicit-impact-review-delivery.test.ts`, with
`--exclude '**/dispatch-row-writer-boundary.test.ts' --maxWorkers=1
--no-file-parallelism --reporter=default --reporter=json
--outputFile=E:/AgentData/Codex/task-work/devcrew-item3-20261126/resume-tests.json`.
`ORCA_TEST_ARTIFACTS` points to the disposable `resume-electron-fixtures` directory
outside the source tree. The boundary suite runs separately with `--testTimeout=120000`;
its assertions and source are unchanged. Exact serial commands and exit codes are
recorded by `resume-checks.ps1` and `resume-checks-status.json` in the evidence directory.
The final Web rerun has a separate status receipt; the serial script's initial exit 1
is retained because its original Web file-list check failed.

```text
node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.node.json --singleThreaded
node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.web.json --singleThreaded
node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.cli.json --singleThreaded
node config/scripts/check-changed-code-quality.mjs 15599392bde9ae8015bf5f857649b1e8c7cbfa8d
node config/scripts/corporate-forbidden-endpoint-scanner.mjs
```

## Preserved failures and remaining gates

Original combined Electron shutdown failure and default 30-second boundary timeout
remain in `combined-tests.*` and `timeout-isolated-tests.*`. The stable-WebContents
destruction fix has a regression and a passing real-engine rerun. The earlier 120-second
boundary run passed in about 74 seconds; the fresh run above passed in about 5 seconds.
Original Node/Web compiler errors remain in `typecheck-node-first.log`,
`typecheck-node-final.log`, `resume-node-before.log` and `typecheck-web.log`.
The first resumed Web check's 39 TS6307 errors remain in `resume-typecheck-web.log`.
Original `code-quality.log` retains 26 findings in abandoned generated Electron bundles;
those test-owned fixtures were archived outside the source tree, not suppressed.

- **NOT EXERCISED:** production bootstrap/settings interaction, genuine user-native
  confirmation and packaged/installed-product acceptance. The required `$electron`
  skill was unavailable; native-focus tests require an isolated display and must not
  reveal windows on the user's desktop. No frozen VM was accessed.
- **NOT EXERCISED:** production restart eligibility recovery and UI display/revocation.
  Persisted Run handles must resolve to a live current-runtime coordinator, possibly
  through legitimate rebinding; the two-process fixture supplies that eligibility.
- **BLOCKED:** trusted Run/Task/Agent Project facts lack an independent execution-host
  root/realm/ownership-epoch producer. Manual association, catalog paths, Run rows and
  committed local Task status cannot supply that authority.
- **Outstanding:** named independent schema/retention and Main/privacy/security review.
  AI source review found no remaining blocking defect in its examined scope; it is
  not that approval. macOS/Linux product acceptance is outside this Windows candidate.

No live Source, execution control, Worker replay/claim change, remote wire extension,
merge, deployment, security-policy change or sandbox reduction is part of this tree.
The unified remote branch and preserved item 11 candidate remain unchanged. Any cloud
handoff must identify the exact parent/tree/path/blob list and must not update remote
refs or create a PR without the separate Actions-isolation gate. Frozen item 3 remains
incomplete; the accepted-item accounting remains 3/12.
