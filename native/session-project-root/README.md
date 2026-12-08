# Local session root custody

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
Windows profile; absence is a refusal. This remains the historical explicit build entry.

Normal Windows and macOS packaging now builds with
`node config/scripts/build-session-project-root.mjs` using the existing node-gyp
toolchain and the installed Electron version's headers. The target-specific addon
is copied to `resources/session-native/session-project-root.node`, outside ASAR.
The packaging hook builds the exact target architecture and verifies its exports
when the host can execute that architecture. No runtime compilation occurs.
Set `ORCA_SESSION_ROOT_BUILD_DIR` to an absolute short scratch directory (for
example `E:/sr`) when MSBuild encounters long intermediate paths. Each build
retains a fresh compiler directory there and copies only the finished addon into
the normal target-specific `.build` output.

The macOS producer owns descriptors for `/`, every ancestor, and the root. It
opens components with `openat(O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC)` and compares
held and freshly traversed device/inode identities. Symlink ancestry, traversal,
and noncanonical filesystem spelling are refused. Case is preserved. POSIX
descriptors do not prevent rename: Main must revalidate at every authorization,
dispatch, and result boundary; invalidation permanently closes custody. This
is a directory-identity check, not a child filesystem sandbox or an atomic
rename lock. Real macOS acceptance must retain that limitation explicitly.

Run `node native/session-project-root/smoke.cjs <addon> <fresh-evidence-dir>` on
Windows for real custody checks. It preserves fixtures/results for inspection.
TS adapter tests use an injected fake producer and prove only fail-closed adapter
lifecycle, separately from the real Windows smoke.
Use `smoke-posix.cjs` with the same arguments on macOS; it tests replacement
invalidation rather than Windows rename denial. Both scripts preserve fixtures.
The platform dispatcher is
`node config/scripts/smoke-session-project-root.mjs <addon> <fresh-evidence-dir>`.
Windows smoke verifies rename/delete denial, close and reacquisition, junction
and path alias rejection. A symbolic-link privilege refusal is recorded as
`NOT_RUN`; it does not replace the mandatory junction checks.
