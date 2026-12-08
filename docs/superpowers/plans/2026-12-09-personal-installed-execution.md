# Personal installed execution implementation plan

**Goal:** Ordinary Windows and macOS Personal installations expose local Project → Run → Task → Codex execution and immutable attempt results through the normal Project Map.

**Architecture:** Main derives the active local-default profile from existing profile storage and checks the live store, database, window/document and local execution host. The existing 60-second native Project grant and structured attempt ledger remain authoritative. A separate Personal launch issuer uses the selected native Codex account and normal configured provider; the fixed offline QA issuer remains development-only. User task text is frozen and confirmed in Main before preparation. Product execution starts only on Submit.

**Alternatives:** Removing packaged checks leaves fixed paths, QA assets and Windows-only custody broken. Replacing the structured chain with a generic terminal loses exact attempt/provider binding. Reusing the structured chain with explicit Personal policy preserves existing lifecycle and result guarantees and is the selected approach.

## Tasks and ownership

- [ ] Parent: add packaged Personal profile policy and regression coverage; reuse it in assignment/bootstrap and session Main, with coherent app/store/profile/database paths and paired/remote/Corporate denial.
- [ ] Native lane: add a Personal launch issuer using Main-selected account home, standard command resolution, same-transport home acknowledgement and process identity; keep QA launch unchanged.
- [ ] UI lane: add bounded task input, Main prompt confirmation and immutable per-operation prompt; preserve QA defaults and result/reopen/revoke behavior.
- [ ] Build lane: package a Windows/macOS N-API root producer, retain Windows handle custody, add POSIX ancestor-fd identity checking, and normal build integration.
- [ ] Parent: serial targeted regressions, Node/CLI/Web typechecks, lint/format/static checks; review integrated diff and immutable final SHA.
- [ ] Parent: refresh Actions isolation, push a dedicated candidate without force, dispatch only the pinned manual installer workflow for Windows x64, macOS Intel and Apple silicon; retain failed runs.
- [ ] Parent: verify artifact source identity, hashes and signing; attempt isolated installed acceptance only where platform/environment prerequisites permit it. Record NOT_RUN or BLOCKED independently of build results.
- [ ] Parent: report final source SHA and platform artifacts/results to Issue #25 in Chinese, preserving historical Worker evidence and live Source denial.

## Verification contract

Controlled regression covers prompt tampering, profile/path/account mismatch, Corporate/paired/remote denial, cancelled confirmation, revoke during awaits, immutable results, cancellation, failure and late terminal rejection. These tests cannot attest a model or installed application. Real Electron and normal installed UI acceptance are separate evidence classes. Native root validation must run on each build platform. No Worker replay/control, claims mutation, deployment or live Source enablement occurs.

The Owner explicitly authorized implementation and Actions spending; no additional approval checkpoint is introduced by this plan.
