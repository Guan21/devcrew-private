# Phase2 unified offline candidate — 2026-11-18

## Immutable inputs and original-byte verification

Base lineage: published Pulse e83e3a7a59b0a23d0661bb43c46c81da95b323ac, then offline Context candidate14cd5387e4e335964b3470c725bc4f0634351f45 and accessor fixe0f1da037f526a992efe3fc159abbea62e4194e7. This candidate adds the actual retained six-path delta to e0f1da, plus one cross-module test and this note. Context and native six-path scopes do not overlap. No PR was merged.

Original local source was delivered in private #25 parts6979614839/6979615343/6979615857/6979616399. The independently recorded expected task/parent/Worker/tree/path/digest identity was used, rather than trusting received metadata. Decoder source was verified as blobbef6b39bb266be70d03be8d87fc7c52288c143b6 from transfer-tool commit5932294a84d9c993620808fcee9f567b205eff51.

Cloud reconstructed exactly21,737bytes; SHA256 fa2d59c5bebe2fda0323e50a5629ab651e7ca0539806f7e8c7551286c286026b. All six base blobs matched pinned e83e3a7 before git apply --check. Applied files match all recorded candidate blobs. Creating the full tree from base0c088da5f782903e531fc05109e9e31b33a6ad12 and those exact six blobs yields e96e94c901031a70ee1f33cbc57a2b4d1e49dd0b, identical to the native candidate. The exact candidate is preserved at ed8b65e0303d788385a639d27bc88088008811e2 on fix/phase2-retained-reviewed-20261118, soleparente83e3a7.

| Retained path                                                    | Exact candidate blob                     |
| ---------------------------------------------------------------- | ---------------------------------------- |
| src/shared/development-event-schema.ts                           | 23172da4427e4b4b1af9022b9e9fa215e7e4d2d4 |
| src/shared/development-event-schema.test.ts                      | aaf0a1e3d93b5aa07450d75456267b3a9a14376d |
| src/shared/activity-graph/development-event-to-activity-graph.ts | 083a8fc253eca49660a3420c96a7e72110a514f0 |
| src/shared/activity-graph/activity-graph.test.ts                 | 49dd8f378e91481270fec483290480bfc7f702d6 |
| src/shared/change-impact/detect-change-impact.ts                 | 149651ac8d0e38b8f73b208dad97e2291dd53e8a |
| src/shared/change-impact/change-impact.test.ts                   | 79519ddeb4b81f1e7b1eb897c0d47aa9c09d5fd1 |

Cloud inspected the complete diff: calendar-date validation preserves supported representation, metadata-cycle detection rejects cycles while preserving repeated noncyclic references, projection rejects URIError atomically, and Change Impact filters unencodable identities/evidence without replacing Unicode or mutating inputs. Existing assertions are preserved. This is bounded source review, not security approval. Existing support for timezone-less timestamps and runtime Unicode API requirements still require broader integration/runtime acceptance.

## New integration coverage

development-event-pipeline.test.ts exercises actual parser, projector, graph reducer and detector without production mocks. Seven tests cover valid Unicode/evidence attribution through JSON, cross-project identity separation, replay/order stability, normalized relative paths, high/low malformed identity rejection without partial graph updates, and invalid-date/cyclic-metadata rejection before new graph evidence. The six retained files above are unchanged by this added coverage.

The old native phase2-pipeline-integration-tests-20261118-v1 remains FAIL. Operator evidence6979646844 establishes that its child could not locate the parent artifact, returned blocked/empty headSha, and failed requireCodexEvidence after CLI completion. No new test or manifest was produced there. Full original execution JSONL/numeric process flags remain unavailable. The new cloud test uses now-transferred, independently verified source; it is not a replay of that task or a reinterpretation of its failure as PASS.

## Actual cloud verification

- Exact retained candidate's three focused suites independently pass166/166 with Vitest4.1.11 and zod4.5.4, Node24.22.3, one worker; standalone scoped TS7.0.2 strict ES2024 noEmit also passes.
- Combined final source:10unique test files,251/251PASS = retained166 + Context48 + new pipeline7 + Pulse30. Early exploratory selection also included a duplicate Context harness; final command below explicitly excludes it and counts only unique source suites.
- Scoped Node and Web checks pass using TS7.0.2 and the actual @electron-toolkit/tsconfig2.0.0 node/web bases, noEmit, existing inherited options. Node covers23shared files; Web includes those plus8Pulse files and real Badge/cn. This is not either full repository tsconfig.
- Root Oxlint1.80.0 deny-warnings and Oxfmt0.65.0 checks pass for shared and Pulse scope. Initial new-test lint caught missing braces; corrected before final tests.
- Final harness versions are explicitly pinned: React/ReactDOM19.2.8, TestingLibrary16.3.2, happy-dom20.8.8, Vitest4.1.11, zod4.5.4, i18next25.8.18, react-i18next16.5.4, toolkit2.0.0, root lint/format versions above. The schema dependency is the declared range minimum, not a claim that the complete pnpm lockfile was installed. Dependency setup initially resolved compatible ranges; final versions were repinned before final verification.
- Pulse uses real Badge/cn; translation/useTranslation remain isolated substitutes. No installed UI, localization runtime, network/backend, live Source, privileged exporter or real team data was exercised.

Final focused command from isolated harness:

```sh
ORCA_BACKGROUND_LAUNCH=1 node node_modules/vitest/vitest.mjs run src/shared/development-event-schema.test.ts src/shared/activity-graph/activity-graph.test.ts src/shared/change-impact/change-impact.test.ts src/shared/change-impact/development-event-pipeline.test.ts src/shared/shared-project-context src/renderer/src/components/project-pulse/ProjectPulsePage.test.tsx src/renderer/src/components/project-pulse/project-pulse-projection.test.ts --maxWorkers=1 --no-file-parallelism --exclude 'context-integration/**' --exclude 'context-audit/**'
node ../pulse-typecheck-tools/node_modules/typescript/bin/tsc --noEmit -p tsconfig.unified.node.json
node ../pulse-typecheck-tools/node_modules/typescript/bin/tsc --noEmit -p tsconfig.unified.web.json
node node_modules/oxlint/bin/oxlint --deny-warnings src/shared src/renderer/src/components/project-pulse
node node_modules/oxfmt/bin/oxfmt --check src/shared src/renderer/src/components/project-pulse
```

Scoped Node config extends toolkit node with noEmit and include src/shared/**/_.ts. Web extends toolkit web with noEmit/react-jsx; includes all shared files, Pulse TS/TSX and real Badge/cn; @/_ maps to src/renderer/src/* and @/i18n/i18n maps to the typed isolated localization substitute. No compiler weakening beyond the inherited toolkit options is introduced.

## Remaining gates

Full final-SHA Node/CLI/Web types, complete integration, native Windows/installed E2E, named security/authorized-source and full-team #47/#51/#52 gates remain unaccepted. Native Context tests previously hit EPERM creating a temporary runner directory before collection (zero tests); do not repeat the old task, change ACL/sandbox or claim final native validation until an approved isolated writable execution prerequisite is established. Existing Worker5e remains unchanged.

Actions effective permissions/isolation and zero-incremental-cost conditions are not established; no Actions/PR event is requested. No auto merge, deploy, live Source, force push, claim clearing, unknown-process action or Worker upgrade. A unified offline candidate and test counts are not a Phase2 completion percentage or release approval.
