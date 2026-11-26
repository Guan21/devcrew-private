# Windows resource binding experiment, 2026-11-26

Item 3 remains incomplete; Phase 2 remains **3/12**. Production authorization and execution facts remain unavailable. This report records native observations and a safe prerequisite increment, not named security approval.

## Baseline and authority

The experiment starts from local `ecdac8612b38be82e151c92ce3aeaa6187fd5f11`, parent `57b1a293482a9a5fee802ed3d4d4bb05fd0b41ae`, tree `34ce612364185a4bc18e2c1b5cb2618afe514da5`. No descendant ref existed at initial inspection. Other local item 3 worktrees were retained. Orca listed the preceding design session as done and this task as working; this inventory is not proof about unknown executors.

Read #12 and all comment pages, #20's 234 comments across three pages, #25's 176 comments across two pages, Draft #26 and the unified remote ref. Edited authoritative health `6685111503` says idle/no-ready-task, but its observation is `2026-11-24T03:18:37.701Z`; it is stale, not current liveness proof. Latest #12 acceptance is items 1, 2 and 11, totaling 3/12. Draft #26 remains open/draft/unmerged at `ee83987784d7cab26ce9ddc1f2f143b9a73cf3a7`; unified ref remains `15599392bde9ae8015bf5f857649b1e8c7cbfa8d`.

Design receipt #25/7192424056 and six-contract review #25/7192676580 were read. Refreshed cc-orca #140 reviews remain COMMENTED, explicitly not schema/security/retention APPROVE; #142 reviews are empty. No named S1-S7 approval or approved native/daemon protocol was supplied. No production source was installed.

## Reproduction and provenance

Run from this isolated checkout, using existing dependencies, ordinary user and no policy changes:

```powershell
$env:ORCA_BACKGROUND_LAUNCH = '1'
& .\tests\tools\windows-resource-binding-probe\run-probe.ps1
```

The script creates a fresh directory under `E:\AgentData\Codex\task-work\phase2-native-20261126`, refuses reuse, builds a standalone native executable, and retains manifest, compile log, native log, child reports, relative marker files and node-pty JSONL. It never rebuilds shared node-pty. Evidence root for the complete measurement run is `run-final-01`; earlier `run-01` through `run-04` and binary revisions remain preserved. Review subsequently added scoped process cleanup on thrown prerequisites and a forced-failure scenario. Final-source evidence belongs in the issue receipt.

Environment: Windows 10 build **19045.6466**, NTFS on E:, medium integrity token `S-1-16-8192`; MSVC **14.44.35207**, Windows SDK **10.0.26100.0**; Node **24.21.0 / ABI 137**. Compile arguments: `/std:c++17 /EHsc /W4 /WX /MT`, x64, `kernel32.lib`. No new dependencies, administrator action or security-policy changes.

Native probe source blob for `run-final-01`: `cbf279d503abcbc1ee98043b7e82255887d2d988`; source SHA256 `08312b92ecfe8d96b5fda091f9ae8264cc0f67430831a1081f20dfdca0afd68d`. Binary SHA256 `4a1bc39d2a90361e0a6c839ca2005f36660e0d72f4eb6bd02899dca2076183da`. The manifest records dirty-source status explicitly rather than calling the parent a build of this probe. The final commit receipt pins these source bytes.

Existing node-pty is **1.1.0**, pnpm patch hash `b_ca009529c56be347c57e4091322d392b`; loaded Node addon and ConPTY DLL paths/hashes are captured separately. `run-final-01` addon `conpty.node` SHA256 is `59b2f9780bd6629a3b1d21f353a783ab2339aca29459e473f04fc256a2ee7de4`. Binary-to-current-patch reproducible-build equivalence is **not proven**: the dependency was reused, not rebuilt. Source patch blob is `961e750da6b16a95ed5e2f6910edf0fc52f0319f`.

## Native observations

Directory opens use `OPEN_EXISTING`, `FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT` (`0x02200000`), noninheritable handles. Share 3 means READ|WRITE; share 7 adds DELETE. Access 128 means READ_ATTRIBUTES; access 129 adds LIST_DIRECTORY. Only test-owned directories are opened; ancestors outside the isolated subtree are not pinned.

| Scenario                                                                     | Actual observation                                                                                                                                                                                             |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select child, strongly pin parent, replace child before acquiring its handle | Replacement succeeds; acquired child has a different file ID. Parent pin does not make child selection/acquisition atomic.                                                                                     |
| Access 0 or 128, share 3                                                     | Leaf rename succeeds. Metadata handles without DELETE sharing do not establish the proposed pin.                                                                                                               |
| Access 129, share 3                                                          | Leaf and ancestor rename return error 32 in the measured samples.                                                                                                                                              |
| Share 7, access 0/128/129                                                    | Leaf rename succeeds. Ancestor rename with live descendant handles returns error 5 in these samples; do not generalize the cause.                                                                              |
| Leaf-only metadata pin, ancestor rename                                      | Error 5; this is an observation, not proof of general ancestor protection.                                                                                                                                     |
| Concurrent rename, access 128/share 3                                        | 200/200 attempts succeed.                                                                                                                                                                                      |
| Concurrent rename, access 129/share 3                                        | 0/200 succeed, 200 sharing violations. A bounded sample is not exhaustive race proof.                                                                                                                          |
| Case, `child\..`, extended path aliases                                      | Same volume/file ID in this NTFS case-insensitive sample. Other aliases/filesystems are not covered.                                                                                                           |
| Junction opened with OPEN_REPARSE_POINT                                      | Reparse tag `0xA0000003`, distinct junction identity. Following it yields target identity.                                                                                                                     |
| Junction ancestor plus OPEN_REPARSE_POINT on child                           | Ancestor junction is traversed; child looks like an ordinary directory. A leaf-only reparse check is insufficient.                                                                                             |
| Ordinary-user symlink creation                                               | Error 1314, privilege not held. Symlink substitution remains **not proven**; no policy/privilege was changed.                                                                                                  |
| Strong pins, replacement before CreateProcess and before ResumeThread        | Both ancestor/leaf swaps rejected with error 32; child path query and relative marker match pinned leaf in these samples.                                                                                      |
| Weak pins, leaf swap before CreateProcess                                    | Retained handle points to old A, child path query and relative file creation resolve new B.                                                                                                                    |
| Weak pins, leaf swap after CreateProcess while primary thread suspended      | Swap succeeds; child path query and relative marker resolve B after resume, retained handle remains A. This is not a query of the kernel's entire cwd state or a complete interval proof.                      |
| CreateProcess with missing cwd                                               | Error 267; no process is returned.                                                                                                                                                                             |
| Actual node-pty, weak pin then pre-spawn replacement                         | Child report and relative marker are in replacement B while retained A handle remains open. Child and Node driver exit 0.                                                                                      |
| Actual node-pty, access 129/share 3                                          | Replacement rejected; child query/relative marker match pinned A. Child and driver exit 0.                                                                                                                     |
| Actual node-pty harness fallback                                             | Missing requested cwd returns error 267; harness retries at fallback B and exits 0. Pinned A is unrelated to winning B. This exercises real PTY mechanics, not the full product fallback entry.                |
| Suspended creation, Job assignment, resume                                   | Separate success path assigns before resume and exits 0. No child user code runs before the explicit ResumeThread in this harness.                                                                             |
| Job handle without JOB_OBJECT_ASSIGN_PROCESS                                 | Assignment returns error 5; refused test launch is terminated through the exact handle without resume.                                                                                                         |
| Breakaway disabled/enabled                                                   | Child CreateProcess with CREATE_BREAKAWAY_FROM_JOB returns error 5 when disabled; enabled child exits 0. Job membership alone cannot establish descendant containment.                                         |
| Owned failure cleanup plus unrelated canary                                  | Exact returned process handles terminate owned suspended targets; waits signal; unrelated test canary remains live after successful/failed Job scenarios. Canary is then closed using its own returned handle. |

Native source inspection confirms the existing node-pty patch uses suspended creation, attempts Job assignment, tolerates Job failure, then resumes. It permits breakaway for native shells and intentionally omits kill-on-close for ordinary PTYs. This experiment does not change that product policy. Test-only Jobs may use kill-on-close to bound test resources.

Earlier node-pty driver attempts in `run-03` produced child reports but hit the original 5-second parent wait and exited via owned cleanup 92. These are retained **FAIL/timeout observations**, not converted into passes. The driver was corrected to record exit and release its native runtime; `run-04` and final experiment observe exit 0. All native observations are separate from fixture test counts.

Review-hardened `run-final-02` additionally proves forced prerequisite failure unwinds the suspended target (signaled, exit 93) while its unrelated canary stays live. However, its node-pty fallback driver exits **3221226356 / 0xC0000374**, after primary cwd error 267 and before fallback child/report completion. `run-final-03`, with one extra stage record, reaches `spawn-returned`, records the loaded addon/DLL and observes three driver exit-0 cases. This intermittent failure's cause is **unproven**, not fixed or waived; fallback reliability remains a blocker. The native observation collector's outer exit 0 is not an aggregate PASS. In node-pty exit JSON, `cwd` is the requested path; the child's report and relative marker supply the observed path, including a different fallback path.

## Six-contract disposition and safe product increment

1. **One consent / one intent:** existing source gains optional synchronous atomic `reserve(request, opaqueIntent)`. The gate asks it once per prepare and blocks reentrant prepare. Across gates, the source owns the atomic spend. Failed/discarded/revoked attempts never release the consent for retry. Tests use an explicit synthetic one-use source; no production issuer or complete pending/reserved/committed source state machine is claimed. A resolver without reserve remains an observation prerequisite, never controlled-launch authority.
2. **Revoke versus final ResumeThread:** **not proven / blocked**. JavaScript gate/observer cannot serialize native final recheck and ResumeThread against revoke. Old callback/new epoch replacement, source invalidation and async completion fences are tested, but actual pre-creation/post-creation/post-Job/pre-resume/post-resume revoke barriers need the approved host protocol and native producer. No fixture is labeled that proof.
3. **Resource and launch association:** actual measurements above refute metadata-only pinning and path-only inference. Strong pin samples are useful feasibility evidence, not full launch-origin proof, confinement, Task completion, Agent identity, or all-file-access proof. Physical ancestor replacement/reparse mutation at every interval and full absolute ancestor chain remain unproven.
4. **Result vocabulary:** existing capture/complete boolean remains observation-only. Ordinary PTY launch success can coexist with unavailable proof; no controlled attested entry point is introduced. Refused test-native starts are explicitly separate from ordinary unverified and ambiguous outcomes. Named Main/security owners still must choose abort versus explicit ordinary-start alternative before adding that product entry point.
5. **60 seconds:** start opportunity and observation binding expire at the same immutable monotonic deadline. A bounded timer now removes expired state and calls the existing consumer invalidation path without another fingerprint read. Pending completion at expiry, renewal/old timer, disposal, clock rollback, thrown scheduling/callback clocks and failed timer creation are covered. Suspend/restart cannot renew a lease; real app timer suspension/UI transition is not exercised.
6. **Daemon:** no wire opcode, capability negotiation, handle duplication, daemon channel or restore mechanism is added. Existing host invalidation remains fail-closed. Authenticated/versioned native receipt protocol and live disconnect/restart/downgrade proof remain required. Old/unknown hosts and reattachment cannot mint trusted execution facts.

Implementation reuses the current gate, source, observer and invalidation registry. Deadline scheduling has a small dedicated module to respect the 300-line gate limit; unchanged lease validation moves into its existing authorization module. No new registry, dependency, public DTO, persistent grant, table or feature gate is added.

## Evidence categories and remaining gate

| Category                                            | Status                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| Ordinary Windows/NTFS native API experiment         | Actually executed; bounded observations and failures retained                   |
| Real standalone node-pty mechanics                  | Actually executed; three successful final driver cases, no production authority |
| Component/source/registry fixtures                  | Exact tests/type/lint/format/security results recorded in final issue receipt   |
| Real sandboxed Electron product confirmation/revoke | **NOT EXERCISED**                                                               |
| Installed app                                       | **NOT EXERCISED**                                                               |
| Legitimate restart recovery                         | **NOT EXERCISED**                                                               |
| Complete execution facts / item 3 acceptance        | **unavailable / incomplete**                                                    |

Next critical gate: named Main/native/security decisions on strong handle access/share policy, no-reparse traversal and receipt provenance, final revoke/resume ordering, failure/ordinary-start vocabulary, and authenticated daemon lifetime. Schema/retention and Task/producer evidence remain separate. After approval, validate actual product + isolated installed build and legal restart; never infer those from this native helper.

No remote ref, PR, Actions, merge, deploy, live Source, Worker control/replay/upgrade, claim or historical FAIL report was changed.
