# Phase2 offline Shared Project Context integration candidate

## Accessor boundary follow-up — 2026-11-18

Native advisory receipt [6979093356](https://github.com/Guan21/devcrew-private/issues/20#issuecomment-6979093356) inspected exact initial source14cd5387e4e335964b3470c725bc4f0634351f45 and reported throwing untrusted properties in the preview builder. It also found no callers outside this namespace in its bounded src TS/TSX/MJS search. Native runtime verification remains incomplete: the first Vitest suite failed before collection because temporary ssr-directory creation returned EPERM; zero tests executed and the second suite was not run. Native lint exit0 was reported; the format result was truncated and remains unavailable. LOCAL_READY does not change these limits.

Cloud independently reproduced all13 new preview accessor cases as failures on the initial candidate: throwing scope fields, source/content getters, list/text accessors and prototype traps; changing source/content references were reread instead of captured. The preview now catches synchronous input exceptions without exposing raw errors or partial documents, and captures source/content once. This does not isolate arbitrary executable getter code, enforce its runtime budget or establish caller authorization.

The same inspection found the C1 parser's initial prototype check outside its serialization catch. A separate proxy-trap regression failed before the fix, with a throwing-serializer control passing. The initial check is now inside the existing exception boundary, returning invalid_contract. No field, size, provenance, expiry or scope rule was relaxed.

Final isolated cloud result: four focused files48/48PASS (original33 plus15 accessor cases); scoped TypeScript7.0.2 strict noEmit, root lint and formatting checks pass for all six TS files. These results do not prove a Windows test pass or resolve EPERM. No native test replay is requested until its precise safe temporary-directory execution prerequisite is established. The immutable initial native receipt remains associated only with14cd5387. Full repository types/native/security/E2E and named Main approval remain pending.

Prepared 2026-11-18. This branch adds only the pure #143 C1 and #145 C2-preview slice to the private Pulse review baseline e83e3a7a59b0a23d0661bb43c46c81da95b323ac. It is an unmerged offline candidate, not an activated desktop export or full team Phase2 acceptance.

## Reproducible source provenance

| Imported files                                                                                         | Immutable original                                               |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| context-v1.ts, context-v1.test.ts, shared-project-context-v1.md, shared-project-context-v1.schema.json | Guan21/cc-orca PR144 at cd773c70b1146569706ba5795919f3358388bfb2 |
| manual-export-preview.ts, manual-export-preview.test.ts, shared-project-context-c2-export-plan.md      | Guan21/cc-orca PR146 at 8451f2e0cbf4f2e69af4895c55fc44dda1f16656 |

Original PRs were observed OPEN/unmerged and draft=false on 2026-11-18. Imported prose referring to Draft records historical approval boundaries; this private candidate does not merge, approve or alter those PRs. Exact original runtime blob69bc8d5b26b2f04447ab7319d99044c53e4ed444, parser tests0da069fd163a541c7c9804660857468390877a65, preview17f249e229ef6eec06d23e8d4aa772b15c440657, preview testscd5f6e67e0334e296dca5298d97e27f028214434 and schemaa3bbe4878c9b58f5a495b14673e751ec00a996eb were fetched at those pins.

The exact proposed scope-snapshot patch from private review commit12ff93f989bf458551ece0814623b87c3a0c67ff applies cleanly to the imported two preview files. Functional change: capture caller-selected scope once and recheck actual parsed project/task/kind/target against it before returning JSON. Added regressions cover candidate project/task/provider drift and selection snapshot. All seven imported files then received root Oxfmt normalization. No other semantic change is intended.

## Scope and validation

- Versioned project-context/handoff parsing, detached JSON validation, size/expiry/path/field limits, manual_unverified claims and source unavailable.
- Pure allowlisted preview serializer with scope/generation checks. No filesystem, network, telemetry, IPC, UI route, source producer, canonical store or Agent write-back was added.
- Caller-controlled selections are not access grants. Allowed free text can contain secrets or hostile instructions. Named Main/security approval and separately reviewed destination/auth/redaction/write handling remain mandatory before real export.
- No existing private module imports this new namespace; source is not mounted. No Run/Project attestation or current Project Map facts are fabricated.
- The native retained schema/graph/Change Impact six paths are untouched, and their e96e94c candidate transfer remains pending. This branch does not include or substitute those unavailable bytes.

Actual isolated cloud results on Node24.22.3 / Vitest4.1.11, one worker, ORCA_BACKGROUND_LAUNCH=1: both imported parser and fixed preview suites pass33/33. No original assertions were removed. Scoped TypeScript7.0.2 strict noEmit, ES2023, module preserve/bundler resolution, skipLibCheck passes for all four TS files. Root Oxlint1.80.0 deny-warnings and Oxfmt0.65.0 checks pass. This is not the full repository typecheck, native desktop QA, Main approval, privacy/security approval or E2E acceptance. The existing harness setup is present but these pure modules use no production mocks or aliased application imports.

Commands from the isolated test directory:

```sh
ORCA_BACKGROUND_LAUNCH=1 node node_modules/vitest/vitest.mjs run context-integration/src/shared/shared-project-context/context-v1.test.ts context-integration/src/shared/shared-project-context/manual-export-preview.test.ts
node ../pulse-typecheck-tools/node_modules/typescript/bin/tsc --noEmit --target ES2023 --module preserve --moduleResolution bundler --strict --skipLibCheck context-integration/src/shared/shared-project-context/context-v1.ts context-integration/src/shared/shared-project-context/context-v1.test.ts context-integration/src/shared/shared-project-context/manual-export-preview.ts context-integration/src/shared/shared-project-context/manual-export-preview.test.ts
node node_modules/oxlint/bin/oxlint --deny-warnings context-integration/src/shared/shared-project-context
node node_modules/oxfmt/bin/oxfmt --check context-integration/src/shared/shared-project-context context-integration/docs/reference
```

This candidate advances an independent offline bridge only. Full #47/#51/#52 team scope, backend/team permissions/authorized-source and final unified types/integration/native/E2E/security gates are unchanged. No Actions, PR event, merge, deployment, live Source, extra spending, Worker upgrade/control or claim changes are authorized by this note.
