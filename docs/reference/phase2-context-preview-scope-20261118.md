# Context preview scope snapshot review — 2026-11-18

This is an offline proposed patch for public `Guan21/cc-orca` PR146 at exact head `8451f2e0cbf4f2e69af4895c55fc44dda1f16656`, not a port or activation in DevCrew's current private product candidate. Its C1 parent is PR144 head `cd773c70b1146569706ba5795919f3358388bfb2`. Both were independently fetched OPEN/unmerged (currently not Draft); older issue descriptions calling them Draft are stale.

## Reproduction and change

`buildManualContextExportPreview` accepts unknown caller-owned objects. A getter for candidate.projectId can return project-a during the initial selection comparison, then project-b during construction. The C1 parser validates the resulting document's shape but does not bind it to the original selection. The original function returns success for the foreign project. A synthetic regression failed with expected false / received true while all 15 existing preview tests passed.

The proposed patch captures selected project/task/kind/provider/generation once, and compares the actual C1-parsed snapshot against that captured scope before generating the JSON result. Regressions cover changing project, task and target provider plus single-read selection snapshot. It does not establish authorization, sanitize arbitrary secrets in free text, add a Main caller, grant provenance, export a file or change existing privileged approval requirements.

## Exact source and verification

Before changes, copied C1 runtime Git blob matched `69bc8d5b26b2f04447ab7319d99044c53e4ed444`; copied C2 preview matched `17f249e229ef6eec06d23e8d4aa772b15c440657`. Original tests were fetched from the same PR146 immutable head. No private native schema/graph/Change Impact paths were edited.

After the patch, all 19 preview tests pass in the isolated Vitest4.1.11 harness, Node24.22.3, one worker, ORCA_BACKGROUND_LAUNCH=1. Runtime and preview are exact fetched source plus the supplied diff; the harness has an existing setup file but these pure modules have no aliased imports or production mocks. Scoped TypeScript7.0.2 noEmit/strict/ES2023/module-preserve/bundler-resolution/skipLibCheck passes for runtime, preview and tests. Root scoped Oxlint1.80.0 deny-warnings and Oxfmt0.65.0 pass for changed files. Test formatting also normalizes existing test formatting.

Reproduction commands (from the existing isolated test environment):

```sh
ORCA_BACKGROUND_LAUNCH=1 node node_modules/vitest/vitest.mjs run context-audit/manual-export-preview.test.ts
node ../pulse-typecheck-tools/node_modules/typescript/bin/tsc --noEmit --target ES2023 --module preserve --moduleResolution bundler --strict --skipLibCheck context-audit/context-v1.ts context-audit/manual-export-preview.ts context-audit/manual-export-preview.test.ts
node node_modules/oxlint/bin/oxlint --deny-warnings context-audit/manual-export-preview.ts context-audit/manual-export-preview.test.ts
node node_modules/oxfmt/bin/oxfmt --check context-audit/manual-export-preview.ts context-audit/manual-export-preview.test.ts
```

The sibling .patch targets only the two preview files at PR146's exact head and must be reviewed there. It is not applied automatically. No public PR was changed, no PR event or CI was requested, and there is no merge, network/file exporter, IPC, live Source or native validation claim. Accessor inputs are an in-process untrusted-object boundary; actual application reachability is unproven. Full types/privacy/native/security/E2E and named Main review remain separate gates.

This independent Phase2 bridge preparation does not resolve the local unified candidate transfer or the original #47/#51/#52 full-team roadmap.
