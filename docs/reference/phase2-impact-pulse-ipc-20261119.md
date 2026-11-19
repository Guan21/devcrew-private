# Main Impact review delivery to Pulse

Baseline: `a61d5fe45b09834a2d541304b6c6f0b8baf49440`, fetched from
`origin/feature/phase2-explicit-impact-contract-20261119` on 2026-11-19.
Development branch: `fix/phase2-impact-pulse-ipc-20261119`.

## Implementation plan

1. Reuse the Main producer, durable Review Session, and approved window/document verifier.
   Deliver only bounded, versioned display fields from that session. Renderer input is
   an opaque subscription correlation ID and an expected project filter. Neither confers authority.
2. Bind one delivery owner to the Main-approved window, document, project and grant.
   Retirement is terminal and happens before clear. Recreate the host for a new grant.
3. Preload installs the listener before subscription, validates every message, rejects
   reordered/foreign events and tears down before notifying clear. Navigation invalidates it.
4. Pulse mounts a read-only subscription scoped to selected execution host/project.
   Preserve the existing offline decision panel and its audit behavior.
5. Run focused Main/preload/DOM integration, affected offline regressions, available
   typechecks and changed-file lint/format. Commit once and hand off reviewable code
   without PR events, Actions, source activation or Worker changes.

## Delivery boundary

The host factory is an explicit composition seam requiring an approved private path,
trusted Main grant/facts callbacks, and synchronous before-mutation invalidation.
It is inert unless explicitly enabled. Production `MainProjectSourceBootstrap`
remains disabled: credential/custody acceptance and live host ownership are still pending.
The IPC exposes no decisions, storage bytes, evidence references or credential data.
Main rejects a mismatched project filter before issuing a state message. Terminal window or
document retirement cancels pending producer reads before sending clear. New
grant/project/document bindings require disposing the old host and creating a new one.
Remote execution authorities remain owned by their execution host; renderer selection
only filters and remounts the view. No Git-only workspace assumption is introduced.
The desktop adapter resolves canonical Project identity through the existing Project /
Host Setup projection, requiring a unique repository-and-host match. Folder navigation
also remounts the view, but subscribes to no source: Main explicitly rejects folder UUIDs
without an authoritative Project mapping. Linked-task context is not that authority.

## Verification

Windows Node 24.21.0, existing matching-lockfile dependencies; no install or model/Worker
task was launched. All test commands use `ORCA_BACKGROUND_LAUNCH=1` and
`node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts --maxWorkers=1`.

- 7 files / 57 tests PASS: review store, window/document verification, project source
  preload bridge, Impact preload subscription, Pulse delivery DOM, offline review panel
  and Pulse page. The initial 8-file run also exposed the old Main DOM test's JSX transform
  failure; its single render expression now uses equivalent `createElement` syntax with
  unchanged assertions.
- Final linked selection: 4 files / 40 tests PASS: Main delivery (23), real durable
  session through IPC substitute / preload / Pulse (9), original durable Pulse flow (4),
  desktop project/host/folder scope adapter (4). Together, 11 files / 97 unique tests.
- The linked test uses actual producer, durable file adapter, Main window/document
  verifier, host composition, preload subscription and React DOM. Electron transport,
  BrowserWindow and frame objects are substitutes. The renderer unit tests substitute
  the subscription. No Electron process or installed application was launched.
- The wire is read-only. Offline acknowledge/dismiss/reopen and durable audit reload
  remain covered; no new decision IPC is installed.

The first standard Node typecheck exposed new Electron event overload/frame errors,
which were fixed, plus renderer alias resolution errors in existing Main-side TSX
integration imports. Supplemental Node verification uses the identical full Node scope
with only `@/*` and `@renderer/*` paths added in a temporary config, then removes it.
The repository typecheck configuration is unchanged. The first scratch-located config
could not resolve `electron-vite/node`; moving the temporary config beside the original
restored the same dependency resolution. Raw diagnostics remain local on E:.

On session continuation, the combined 11-file selection passed all 97 tests and the full
Web typecheck exited 0 after removing the unused test import. The additional native-plugin
lint exposed a duplicate contract import in the Main delivery test; merging those imports
preserved all assertions, and its 23 tests passed again. Raw logs remain local.
The supplemental full Node check also exited 0; its temporary alias-only config was
removed. Root, native-plugin, React Doctor and type-aware Oxlint checks passed for all
16 changed code files, as did Oxfmt. No repository check configuration or assertion changed.

The first commit hook invoked pnpm 12's automatic dependency installation because the
shared dependency directory reported a different workspace structure. That verified,
commit-owned installer was stopped; the commit failed. The temporary external pnpm
launcher then used `verify-deps-before-run=warn` to retain the warning without another
installation, and the unchanged Husky/lint-staged checks passed. Dependency manifests
and the repository lockfile did not change. Shared dependency metadata/shims were not
snapshotted, so byte-for-byte preservation of that directory is not claimed.

Final type/lint/format results are included in the Issue #25 handoff. Native Electron,
installed-app E2E, live Source credentials/custody, approved production host/path wiring,
and cross-client/shared-backend operation remain NOT EXERCISED / unavailable here.
No Actions, merge, deployment, Worker controls, replay, claim mutation or source
activation are part of this change.
