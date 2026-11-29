# Isolated Windows session root custody

This N-API producer retains read/list handles to each DOS drive ancestor and the
workspace root. It refuses UNC paths, traversal, alternate streams, reparse
points, and filesystems other than NTFS. Handles deny write/delete sharing.
`inspect` compares retained and freshly opened `FILE_ID_INFO` for the whole chain;
any failed check closes the custody permanently. `canonicalPath` comes from the
retained root handle. Explicit `close` and the external finalizer release handles.

Physical directory custody does not establish logical Project ownership, confine
child file access, authenticate a Codex account, or guarantee revocation before a
child instruction. The Main source must separately own and recheck its exact
Project/workspace/session grant and retire the root on invalidation. Authority
must remain unavailable if this producer cannot acquire or verify the root.

`build.ps1` requires explicit compiler, SDK, Electron headers/import library,
delay-load hook, and a fresh output directory. It performs no download or runtime
compilation. Load only the explicitly selected compiled artifact in the isolated
Windows profile; absence is a refusal. This is not production packaging wiring.

Run `node native/session-project-root/smoke.cjs <addon> <fresh-evidence-dir>` on
Windows for real custody checks. It preserves fixtures/results for inspection.
TS adapter tests use an injected fake producer and prove only fail-closed adapter
lifecycle, separately from the real Windows smoke.
