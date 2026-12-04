# Host lifecycle invalidation implementation plan

Goal: retire volatile native Run observations at the execution host's actual lifecycle transitions, including transitions reversed before a consumer next reads.

Architecture: reuse the committed Run RPC observer and Main candidate gate. Add an in-process host lifecycle invalidation source at PTY registration/retirement; subscribe only while the gated registry is attached. Invalidate all observations synchronously on Project store/catalog mutations. No ownership authority, persistence, IPC, or recovery identity is invented.

Independent authorization is absent: native folder picker returns a path; repos:add accepts a renderer path; Project host setup and allowed roots derive from mutable Repo rows. Those cannot sign Project/root ownership. Task/Agent execution facts remain unavailable.

- [ ] Add failing regressions through real runtime lifecycle methods, actual Run RPC and SQLite; PTY/hook evidence stays explicitly fixture-based.
- [ ] Wire host retirement and identity/disconnection changes to scoped invalidation. Preserve stale-incarnation exit guards and unrelated PTYs/runtimes.
- [ ] Wire Main catalog/store mutation invalidation and disposal; test restored fields, repeated events and delayed confirmations cannot recover old observations.
- [ ] Run only affected component suites, Node types, changed-file lint/format and corporate scanner; retain red and final evidence on E:.
- [ ] Commit one local candidate with Lore trailers; verify parent/tree/path/blob and source worktree states. Transfer immutable blobs/trees only and write a sanitized #25 receipt.

No ref/PR/Actions/Worker changes. Real PTY, Electron, installed app and restart recovery require separate conditions; do not claim fixtures as those checks.
