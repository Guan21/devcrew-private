# DevCrew release quality gates

**Release status remains NO-GO.** The Windows [session recovery check](https://github.com/Guan21/cc-orca/issues/125#issuecomment-6228347508)
is open. Evidence for the same reviewed candidate on all required platforms and
independent human security and QA sign-offs is incomplete. A successful packaging
job establishes only the checks it ran. The [Windows VM matrix](https://github.com/Guan21/cc-orca/issues/119)
and the [release decision](https://github.com/Guan21/cc-orca/issues/148) each require
their own evidence.

Use this standard for each proposed release candidate (RC). Issue numbers below
refer to the original [release quality requirement](https://github.com/Guan21/cc-orca/issues/123)
and its [acceptance update](https://github.com/Guan21/cc-orca/issues/123#issuecomment-6210668521).

## Record the decision

Keep one row per check, platform, architecture and profile in a private,
append-only release record. Use a new run ID for every attempt. Include the
UTC start and end, product commit and tree, build and harness commits, artifact
SHA-256, app version, OS build, installation mode, test owner, named human
reviewer, expected and observed results, status, evidence locator and digest,
and any blocking issue. Preserve failed attempts when retesting. The independent
security and native QA reviewer assignments are pending. Record their names and
signatures in the private record before a release decision.

| Status        | Required observation                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| PASS          | The pinned candidate met the stated expectation and the evidence is reviewable.                                 |
| FAIL          | An executed check contradicted the expectation. Preserve the failing case and retest the fix.                   |
| BLOCKED       | A prerequisite, permission, environment, capture or required reviewer is missing. Record the blocker and owner. |
| NOT EXERCISED | The check did not run. Map `NOT_RUN` and skipped scenarios here.                                                |
| N/A           | A signed support decision excludes this case. Record who approved the exclusion and why.                        |

**Decision rule.** Stop distribution on any integrity failure. Every applicable
row must pass for the same reviewed RC. A required failure, blocker, skipped
scenario, missing hash, unexplained artifact difference or absent signature
keeps the decision at **NO-GO**. A summary such as `PASS_WITH_GAPS` requires
review of each omitted case. Obtain named independent technical, security and
native QA approvals and record product owner GO or NO-GO last. Product consent,
machine checks and AI review cannot grant privileged IPC or network access.
This checklist grants no permission to publish or deploy.

## Five required gates

The coverage column describes controls available in this tree. Verify which
jobs actually ran on the candidate. An existing workflow file alone proves
neither enforcement in a fork nor a successful run.

| Gate and owner                                                 | Evidence required for PASS                                                                                                                                                                                                                                                                                      | Coverage and failure disposition                                                                                                                                                                                                                                         |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Source integrity · release engineering                      | Record signed input provenance, exact reviewed commit and tree, clean source, profile, lockfile digest, toolchain and native dependencies. Isolate test output and confirm the archive excludes mutable evidence.                                                                                               | **Existing/enforced** for pinned packaging identity and exclusions. **Manual/evidence-only** for signed lineage. Reject dirty or mismatched inputs.                                                                                                                      |
| 2. Build verification · build maintainer                       | On that SHA record Node, CLI and Web type checks, lint, static analysis, tests with failure and skip counts, Corporate forbidden-endpoint scan, and a package job for each target. Record the first failed stage and job reference.                                                                             | **Existing/enforced** in the applicable build and test jobs. A failure stops the candidate. An omitted job needs equivalent evidence or remains blocked.                                                                                                                 |
| 3. Artifact integrity · packaging and security                 | Verify raw ASAR bytes, header bounds, contiguous offsets, physical length, whole-file and block hashes, root JSON and main entry. Verify unpacked resources separately. Compare installer, packaged and installed executable and ASAR digests, source stamp, profile, signatures and reproducible build inputs. | **Existing/enforced** for ASAR checks. **Manual/evidence-only** for complete installed identity, reproducibility and signing review. Reject damaged archives, unexpected bytes, missing resources or invalid production signatures.                                      |
| 4. Installed runtime · native QA                               | Install on a clean native target without a development checkout. Exercise first and second ordinary launches, renderer hydration, native modules, graceful quit, restart, applicable upgrade and uninstall. Check retained profile data and unexpected remnants.                                                | **Manual/evidence-only** for the full lifecycle. **Missing** automated proof of diagnostic-free continuity under [#125](https://github.com/Guan21/cc-orca/issues/125). A restored tab alone cannot pass recovery.                                                        |
| 5. Functional acceptance · product QA and independent security | Run both real user journeys below, negative cases, Project Map, Change Impact, session recovery, consent, Corporate policy and independently observed egress. Record screenshots or other approved evidence for each UI assertion.                                                                              | **Manual/evidence-only** for native scenarios. **Missing** integrated proof of both journeys and independent sign-off under [#148](https://github.com/Guan21/cc-orca/issues/148). A fabricated fact, unauthorized request or stale cross-project display fails the gate. |

### Existing controls

- [Packaging configuration](../../config/electron-builder.config.cjs) excludes
  `acceptance/` and `.omx/` and runs the [raw ASAR verifier](../../config/scripts/verify-packaged-asar-integrity.cjs)
  twice in `afterPack`. Keep the [producer fault injection](../../config/scripts/verify-packaged-asar-producer.test.mjs)
  and [integrity regressions](../../config/scripts/verify-packaged-asar-integrity.test.mjs).
  The [incident report](../issue-121-asar-integrity.md) explains why both checks matter.
- The [PR workflow](../../.github/workflows/pr.yml) defines the Corporate
  endpoint scan and the `package_windows` job's unpacked ASAR, PTY and CLI
  checks. Verify `pnpm run check:corporate-forbidden-endpoints` and applicable
  runtime egress tests separately. A static scan cannot observe requests.
- [Installer identity](../../config/scripts/record-installer-identity.mjs),
  [ordinary installer entry](../../config/scripts/install-desktop-candidate.mjs)
  and [installed Electron checks](../../config/scripts/check-installed-electron.mjs)
  support dedicated component runs. Record the checks that actually executed.
  An instrumented hidden renderer does not establish clean ordinary startup,
  terminal continuity or a real user journey.

### Platform matrix

Use the same reviewed product SHA across targets. Record a separate installer
digest and result for every OS, architecture and supported profile. Reuse a
verified matching package when only the harness changes. Keep Personal and
Corporate evidence separate. See [Corporate installers](./corporate-installers.md)
for the signing requirements.

| Target                    | Required native evidence                                                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64               | Real NSIS, Authenticode checks on shipped binaries, installer and uninstaller, clean install and upgrade. Record WIN-01 through WIN-11 from [#119](https://github.com/Guan21/cc-orca/issues/119) individually, including the recovery protocol below. |
| macOS Intel x64           | Install the Intel DMG on a supported Intel target. Check the copied bundle, native architecture, framework links, Developer ID, hardened runtime, notarization, stapling and Gatekeeper. Run gates 4 and 5.                                           |
| macOS Apple silicon arm64 | Repeat the DMG, signing and runtime checks natively on Apple silicon with the arm64 package. Cross-compilation or an Intel result cannot establish this row.                                                                                          |

Unsigned Windows builds and ad-hoc Mac signatures are limited to test evidence.
If an architecture is excluded, attach the explicit signed support limitation.
An unavailable runner alone leaves that target blocked.

### Installed evidence and recovery

Before guest execution freeze a signed or otherwise immutable launch manifest
with the exact installer, payload, tester entrypoint, every wrapper and probe,
dependency tree, runtime versions and expected hashes. Append the installed
hashes before first launch. Record which entrypoints actually executed and the
separate wrapper, probe, shutdown and cleanup outcomes. Use an isolated display
for native interaction. Keep ordinary production launches free of debug ports,
inspector attachment, E2E profile overrides and injected state. Keep diagnostic
attempts separate and retain the normal sandbox and background launch policy.

For [#125](https://github.com/Guan21/cc-orca/issues/125#issuecomment-6228347508),
record host and guest capacity. On an adequately resourced supported Windows
installation run three normal quit and relaunch cycles. Record a test-only
marker, shell PID and creation time, working directory and historical output.
Confirm Main exited, capture the restored tab and old output before any new
input, then verify the same shell, marker and a working follow-up command.
Daemon fallback or lost state fails. Missing nondiagnostic observation blocks
the check. Retain constrained-machine results within their support scope.

### Functional and security proof

1. **Project Intelligence.** After the approvals in [#151](https://github.com/Guan21/cc-orca/issues/151)
   and [#152](https://github.com/Guan21/cc-orca/issues/152), exercise
   [#153](https://github.com/Guan21/cc-orca/issues/153) with one authorized,
   manually selected PR. Verify project and repository identity, head SHA,
   observed checks, provenance, freshness, consent, denial, revocation, stale
   updates, project switching and restart. Keep live Source disabled without approval.
2. **Review Intelligence.** Bind a [real independent review](https://github.com/Guan21/cc-orca/issues/15)
   to that PR and head. Trace evidence into the [Review Package](https://github.com/Guan21/cc-orca/issues/53)
   and Queue. Verify a human decision, reason, actor and time survive reload and
   restart. Reject stale heads and self-approval. Keep missing checks unverified.
3. **Desktop regressions.** Exercise Map and Back, keyboard navigation, layout,
   Pulse, Queue, terminals, files and diffs across folders, worktrees and
   authorized hosts. Check unavailable, empty and denied states without demo
   facts. For WIN-08 use a separately authorized snapshot to verify one relevant
   overlap and per-task evidence. Record missing coverage explicitly.
4. **Corporate security.** Preserve deny-by-default policy. Compare independent
   network observations with product telemetry on cold start, navigation,
   Settings, idle and provider actions. Record request attempts, denials and
   confirmed transfers separately. Distinguish renderer coverage from OS and
   child-process coverage. A disconnected network cannot prove enforcement.

Keep private diagnostics, credentials, identities, paths, captures and endpoints
out of public artifacts. Publish only approved summaries and evidence references.
A blocked screenshot cannot pass a visual assertion. Retrospective hashes and
later script changes qualify the original evidence only, as documented in the
[#126 reconciliation](../acceptance/issue-126/harness-reconciliation.md).

## Open decisions and follow-up

The [post-fix Windows report](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6128074762)
found that startup and Map navigation worked while demo evidence, recovery and
Settings egress failed. The [Settings retest](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6146366755)
covered that surface only. The [later candidate](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6226955810)
showed truthful unavailable states and diagnostic recovery on a separate VM.
Retain [#124](https://github.com/Guan21/cc-orca/issues/124) for source truth,
[#125](https://github.com/Guan21/cc-orca/issues/125) for ordinary recovery,
[#119](https://github.com/Guan21/cc-orca/issues/119) for Windows QA and
[#123](https://github.com/Guan21/cc-orca/issues/123) for review of this standard.
Release engineering must reconcile these records against the final RC before
requesting the owner's decision.
