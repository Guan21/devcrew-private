# Harness Studio · Windows acceptance for #49

## Candidate results · 2026-12-31 JST

The historical checks below describe different builds. Record the commit and archive digest with each new result. The Windows release number alone does not identify a candidate.

| Check                              | Result                       | Evidence and limits                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| r7.4 personal, three Codex workers | PASS                         | Build `89ee41a53`. The original order fixture had a stale-result branch. Implement removed one line. Test ran `node --test --test-reporter=tap orders.test.mjs` once, returned zero and passed AC1–AC4. Its full output matched the runtime digest. Review checked a separate set of inputs. The coordinator reported success with three distinct dispatches and model turns.         |
| r7.4 negative control              | PASS for scheduling          | On a fresh copy, the AC3 defect produced one failure and three passes, with exit code 1. The candidate stayed unchanged. The runtime recorded a failed test task and never dispatched Review. Separate GUI confirmation is outstanding.                                                                                                                                               |
| r7.4 recovery                      | PASS for dispatch continuity | After a worker wait expired, the original Test worker finished. A history read failed during recovery. Rechecking the same binding and six checkpoint files allowed a new, manually approved connection to dispatch only Review. All three workers later completed. The last supervisor had already timed out. The worker link and pause control still need interactive verification. |
| r7.5 read recovery                 | PASS in isolated tests       | Build `299cad8c3`. Windows named-pipe tests exercised a dropped reply, a prolonged interruption, changed runtime, generation drift and partial history. Only the single dropped reply recovered. No live Run was used to induce the transport failure.                                                                                                                                |
| Studio approval invalidation       | PASS in isolated tests       | The packaged CLI refused changes to PBI bytes, manifest, target identity, requested model, AC mapping, rule version and Run generation before entering the executor. Native confirmation was outside this test.                                                                                                                                                                       |
| Session drafts                     | PASS for synthetic inputs    | Five synthetic excerpts produced reviewable seven-stage drafts after editing the test plan. The checks used scripted selection of suggestions. Human edit counts, preparation time and model-assisted review remain unverified.                                                                                                                                                       |

The three-worker exercise used the authenticated v1 connection. It does not certify the seven-stage Studio path, a terminal-free start, corporate desktop execution or human acceptance. Keep those outcomes separate from test success.

## H01 baseline · 2026-12-28 JST

Windows 10 x64 build 19045. These checks identify the starting installation. The installation predates the Studio changes.

| Check                         | Result  | Evidence or missing condition                                                                                                                                                                                                               |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed Beta                | PASS    | Windows uninstall inventory and installed `app.asar/package.json` agree on DevCrew Beta `1.4.197-beta.6`.                                                                                                                                   |
| Product source                | PASS    | Installed `resources/source-identity.json` records `dirty=false`, commit `47cec1c26c7a2233ba5e6a2bb5de02ab76398443` and tree `704f956e71cde0ac2796b4c888ff9913c2164563`. Both match the development base.                                   |
| Package integrity             | PASS    | `Get-FileHash -Algorithm SHA256` on installed `resources/app.asar` matched the recorded `0f1b9ff0b73c57b9eae708e9677bce0dda1eb392d3436e8b8da2348d452944af`.                                                                                 |
| CLI selection in this shell   | FAIL    | `Get-Command orca.exe` selected the separate Orca 1.4.324 installation (SHA-256 prefix `6043ceab`). The Beta bundle's `resources/bin/orca.exe` has prefix `09a2af87`. Recheck in the dedicated Beta terminal before using a copied command. |
| Packaged personal coordinator | NOT_RUN | No dedicated authenticated Beta coordinator, empty Run or approved test target was established. No existing terminal was rebound.                                                                                                           |
| Corporate desktop             | NOT_RUN | No separate corporate candidate identified in the Windows installed-app inventory. Simulated corporate IPC access is denied. Never substitute a personal account.                                                                           |
| Model reachability            | NOT_RUN | Codex and Claude commands resolve locally. Provider access and charges were not tested.                                                                                                                                                     |
| Native import regression      | NOT_RUN | The disappearance was reported in #49. Reproduce on an isolated desktop with the original package and again on the candidate.                                                                                                               |

### H01 follow-up · package and terminal checks

The installed package identifies itself as DevCrew Beta 1.4.197-beta.6. Its CLI metadata has `devcrewInternalBeta=true` and `orcaBuildProfile=default`. The terminal used for this check reports Orca 1.4.322 and selects the separate Orca 1.4.324 launcher. Its profile is different from the Beta profile. [Runtime discovery](../src/cli/runtime/metadata.ts) gives an inherited `ORCA_USER_DATA_PATH` priority over the launcher's default. Calling the Beta executable by absolute path fixes offline planning only. Never copy another terminal's identity or repoint its runtime to obtain a binding.

| Probe                     | Result                       | Evidence                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bundled CLI               | PASS                         | The actual Windows Beta CLI created and planned a synthetic three-step workflow. It also accepted Studio's corrected seven-step v1 workflow, returning the same order and SHA-256 as the desktop planner. The complete rehearsal envelope was rejected with exit 1. No Run was needed.                                                                                                  |
| Personal coordination     | BLOCKED                      | Both desktop products were running. The current shell belongs to the other profile. No dedicated authenticated Beta terminal, registered secondary target or empty Run was available to this check. No existing coordinator was replaced.                                                                                                                                               |
| Corporate profile         | PASS for build checks only   | The separate corporate Main build used the same product source tree. The generated profile, build contract and IPC suite passed 26 tests, including the denial path. Corporate installation and provider use remain unverified.                                                                                                                                                         |
| Provider authentication   | PASS for local status only   | Codex 0.177.3 and Claude 2.1.278 reported logged-in status in the current CLI profile. No model requests, alternate credentials or identity transfers were used. This leaves actual Beta and corporate inference unverified.                                                                                                                                                            |
| Installed import          | FAIL on Beta 6               | The hidden packaged app lost the draft in 10 of 10 empty-list refreshes. Each trial loaded a synthetic JSON file, checked its exact source, then dispatched the list-change event. The first launch was blocked by a startup tip, which was dismissed in the disposable profile on the next trial.                                                                                      |
| Development import        | PASS for hidden renderer     | The [repeat test](../tests/e2e/harness-import-refresh.spec.ts) checked that the old toolbar detached, then verified the retained source and preview on every cycle. All 10 succeeded. The first test version incorrectly expected the import tab on reopen. The revised test checks the previous draft via Edit. Neither group tested a native file picker or actual window activation. |
| Independent order fixture | PASS for test discrimination | In a dedicated Git sample, the same four tests failed only AC3 on `88248780ff17` and all passed after removing the stale-results return on `1f86d41e9968`. Both candidates and both TAP reports are preserved locally. No worker ran these checks.                                                                                                                                      |

The [offline interop test](../config/scripts/harness-studio-preflight.test.ts) is opt-in. Set `DEVCREW_HARNESS_TEST_CLI` to the absolute packaged launcher, `DEVCREW_HARNESS_TEST_CLI_SHA256` to its independently recorded hash, and optionally `DEVCREW_HARNESS_TEST_PROFILE` to the expected desktop profile. It verifies the package's recorded archive digest and writes synthetic files and an evidence record beneath the temporary directory. A matching profile path does not establish execution authority.

For an actual start, open a new coordinator in the intended approved installation on an isolated desktop. Check the CLI, product profile, live terminal identity, existing binding and empty Run before using the dedicated secondary worktree. Record native confirmation, task and dispatch IDs, actual provider evidence and test results. If a prerequisite is missing, keep Studio in rehearsal mode.

### H01 routing retest · 2026-12-28 JST

| Check                                         | Result                     | Observed outcome                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed CLI with inherited terminal profile | FAIL on the original setup | The Orca launcher and the absolute Beta launcher both reached the same Orca 1.4.324 runtime in the original shell.                                                                                                                                                                                                                             |
| Separate status probe                         | PASS                       | A child with the Beta launcher and its own profile reached the local 1.4.197-beta.6 desktop with a distinct runtime ID. The parent retained its original identity and PATH.                                                                                                                                                                    |
| New terminal created by packaged Beta         | PASS                       | Two disposable hidden profiles independently resolved the Beta CLI, correct profile and same live runtime as their respective parent desktop. The ordinary terminal had a terminal handle and no agent launch evidence.                                                                                                                        |
| Candidate CLI on the wrong desktop            | PASS                       | The candidate rejected the cross-version Run query with `harness_runtime_mismatch`. Live Harness status returned a paused report with that runtime code. No checkpoint was created. Offline planning retained the reviewed seven-stage digest.                                                                                                 |
| Candidate CLI on the intended desktop         | PASS                       | Inside a fresh Beta terminal, `orchestration run-current` returned exit 0 with no bound Run. The locally compiled CLI used matching Beta package metadata. The installed CLI was left untouched.                                                                                                                                               |
| Dedicated agent terminal                      | LOGIN REQUIRED             | In a disposable profile, the installed Beta created a secondary local worktree and issued an agent terminal using the built-in Codex launcher without a prompt. The screen indicated login was required. The test app was closed. No credentials were transferred, no Run was created and no model inference or worker dispatch was requested. |

The new CLI checks the selected desktop version before sending Harness or coordinator Run requests. It checks for a runtime change across requests within that invocation. Offline planning and saved receipt inspection remain available. This check does not identify the intended profile among multiple same-version desktops or authorize execution. Existing local identity, Run binding, worktree and native confirmation checks remain required.

For a repeatable read-only check, add `DEVCREW_HARNESS_TEST_VERSION` with the exact expected desktop version to the packaged CLI preflight environment above. Set `DEVCREW_HARNESS_TEST_PROFILE` to the intended absolute profile, preserving any custom location. Run the following from the development worktree after the intended desktop has started.

```powershell
$env:ORCA_BACKGROUND_LAUNCH = '1'
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts config/scripts/harness-studio-preflight.test.ts --maxWorkers=1 --no-file-parallelism
```

Check `isolatedStatus` and `profileMatch` separately in the resulting evidence. A successful status probe from the separate client does not turn the invoking terminal into a Beta coordinator. For a real trial, start a fresh agent from the intended Beta desktop and sign in using an approved identity. Leave existing Orca sessions in place.

### Execution boundary

The [existing connection flow](site/content/docs/cli/harness.mdx#connect-a-local-coordinator) needs the current packaged personal main frame, its owning session and a matching authenticated local agent terminal. The terminal must connect using the reviewed workflow and checkpoint. The panel alone cannot bootstrap a new coordinator.

- [Main IPC](../src/main/harness/ipc.ts) and [document verification](../src/main/github/project-source-window-document.ts) reject development and corporate control. Native confirmation defaults to cancel.
- [Pulse authorization](../src/main/runtime/rpc/methods/orchestration/harness-pulse.ts) rechecks the local launch, pane, current coordinator and Run generation. Remote attachments and active Worker terminals are ineligible.
- [Coordinator binding](../src/cli/harness/coordinator-binding.ts) requires a non-legacy local Run, no open decision gates and a registered secondary local worktree. Never infer authority from a path, a folder workspace, an environment variable or a remote connection.

At the base commit, returning from a file picker can trigger a [focus refresh](../src/renderer/src/components/automations/use-automations-page-refresh.ts). The [empty list loading branch](../src/renderer/src/components/automations/AutomationsPageSurface.tsx) replaces the toolbar hosting the dialog with a skeleton. Check for draft loss while the refresh is pending and after it resolves.

### Automated checks

Node 24.21.0, Vitest 4.1.11. PASS for 92 control, IPC, binding and supervision tests and 4 runtime pulse tests. The fixtures simulate approval, revocation, pause, disconnect, stale ownership and recovery. No native dialogs, real provider calls or Worker dispatches occurred.

```powershell
$env:ORCA_BACKGROUND_LAUNCH = '1'
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts src/main/harness/ipc.test.ts src/main/harness/control.test.ts src/cli/harness/coordinator-binding.test.ts src/cli/harness/supervise.test.ts --maxWorkers=1 --no-file-parallelism
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts src/main/runtime/rpc/methods/orchestration/harness-pulse.test.ts --maxWorkers=1 --no-file-parallelism
```

## Studio candidate · historical verification on 2026-12-28

The branch starts at `47cec1c26`. The installed Beta described above has no Studio code. Use a separate profile and the dedicated development worktree for this candidate.

| Scope   | Implementation and checks                                                                                                                                                                                                                                                                                              | Remaining evidence                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| H02     | The empty-list regression lost the import while the focus refresh was pending. The dialog now survives replacement of the toolbar. Both list states cover file selection, cancellation, an invalid file, PBI hints, mock save and reopen. The sidebar and Automations entries access the same personal template store. | Native dialog and installed focus trials, compatibility with actual user templates.                                            |
| H03–H04 | Confirm the built-in PBI-042, locate the AC3 finding, supply the empty-state test and review again. Export the plan and findings to keep the input and differences. Opening the file repeats validation and does not recover approvals. The rule suite covers six faults and two positive examples.                    | Independent timed trial and false-positive measurements. The built-in workflow text and rule messages are in Chinese.          |
| H05     | The legacy handoff checks receipts against the workflow. A missing or stalled update withdraws prior controls. Manual test records are exported separately and scoped to the current dispatch.                                                                                                                         | Studio cannot launch a bound run. No real success, deliberate failure, cancellation, reconnect or resume trial.                |
| H06     | The canvas supports dependency edits, serial splits, undo and layout persistence. Layout stays separate from the manifest. The run view is read-only and shows unverified states without a bound run.                                                                                                                  | Installed interaction and verified live status for the locked version.                                                         |
| H07     | See the separate trial checklist below.                                                                                                                                                                                                                                                                                | Trial and release acceptance remain open.                                                                                      |
| H08     | Five synthetic excerpts exercise the local rule extractor. Users select suggestions before creating a draft. The original text stays out of the resulting workflow.                                                                                                                                                    | No provider, live transcript access or user timing trial. No claim about the human two-edit threshold or a 30% time reduction. |

### Candidate verification · 2026-12-28 JST

- PASS for 275 tests in 25 files in the combined Vitest run. This total includes the 96 boundary fixtures above.
- PASS for changed-code quality across 49 JavaScript and TypeScript files, including type-aware analysis and React Doctor. The six locale catalogs, runtime English catalog and extraction checks passed after correcting Japanese terminology.
- PASS for the Electron build and hidden Playwright run in a temporary Windows profile. The first attempt timed out on an English locator in a Japanese profile. The English rerun passed. The final Chinese run opened the sidebar, located the AC3 test, blocked stale export, rechecked the correction, opened rehearsal and imported a second PBI through a file input. CDP screenshots were captured while windows were hidden. File injection does not exercise the native Windows dialog.
- NOT_RUN for a new installed candidate, visible-window focus transfers, live model calls, real dispatch, enterprise package or independent usability study. The existing installation was left in place.

### Reuse and data boundaries

- Exporting a rehearsal writes a plain-text file to the chosen destination. It contains the reviewed input, workflow, findings and recorded differences. Remove sensitive data before sharing. Recheck the draft after reopening.
- Saving reusable steps stores only the v1 workflow in the existing personal store after confirmation. Instructions remain part of that workflow. Remove any pasted PBI or sensitive data from custom instructions first. Load a compatible template and choose **Use with a new PBI** to create a new mapping. Old templates have no inferred coverage.
- Local layout coordinates persist on this device. The PBI and the test plan are separate from the saved personal template. Leave the page only after exporting changes you want to keep.

## H05 · Starting a reviewed version

Use the [reviewed Studio connection](site/content/docs/cli/harness.mdx#connect-the-reviewed-studio-version) with a packaged personal desktop and an authenticated local coordinator. Keep the rehearsal export and the execution manifest in separate files. Use the binding returned by [preflight](../src/cli/harness/studio-preflight.ts) for the current Run, generation, worktree and model. A saved manifest or an imported report cannot authorize a start. Changed inputs require another review and fresh approval. Keep rehearsal available when a required capability is missing.

When a coordinator reports an unavailable runtime, inspect the error reason, gap and runtime code. A null runtime ID on a local CLI error does not prove that the app restarted or that a worker exited. Inspect the original Run, live workers and checkpoint before reconnecting. Never recreate a Run or repeat a dispatch to compensate for an absent reply.

A terminal-free coordinator would need separate approval and design. A preliminary engineering estimate is 2–3 days for a trust and lifecycle design, 5–8 days for startup, revocation and binding, and 3–5 days for failure and installation tests. This estimate excludes model access, corporate approvals and signing. No new launch service or permission was added here.

## H07 Windows trial · remaining release checks

Record candidate commit, package hash, profile, Windows version, scenario, expected and observed results, timestamps, sanitized evidence and PASS / FAIL / NOT_RUN separately per environment. Preserve failures. Keep hidden Electron checks separate from installed desktop results. Run native focus and file-picker checks only on an isolated display.

### Rehearsal

- [ ] With an empty Automations list, repeat open, choose file, return, save and reopen ten times. Require zero lost drafts. Also test a populated list, cancellation, switching windows, malformed files and an ordinary PBI.md.
- [ ] Open both entries and read the two previous templates. Disable Team and model access. Use PBI-042 to locate AC3, correct its test plan, compare revisions and export. Confirm zero project writes and zero starts.
- [ ] Reuse the template with a second PBI without editing JSON. Verify that no prior input, approval or report carries over. Check canvas edits, undo, saved layout and unchanged workflow digest after dragging.
- [ ] Observe three uninvolved users. At least two must find a template and finish their first rehearsal within three minutes. Record elapsed time, edits, missed checks, false positives and desired Session reuse separately from execution.

### Execution

- [ ] In an approved sample project, verify that the reviewed input, rules, model, workflow, Run and target are still bound. Stop on a conflicting PBI file or an unverified binding. Keep rehearsal available.
- [ ] Cancel native approval and verify zero starts. Separately test success, an intentionally failing test, pause/resume and connection loss. Require fresh approval for resume and no automatic duplicate dispatch. Check manual design approval before development.
- [ ] Record Run, task, dispatch and candidate IDs, test commands, exit codes, AC evidence and independent human decisions. Keep planned, executed, passed and accepted separate. Missing evidence stays unverified.
- [ ] Record corporate behavior independently. Do not infer a corporate result from a personal package, or GUI-only startup from an authenticated terminal connection.

### Rollback

Return to **Automations → Harness** for existing v1 templates and the original coordinator path. Preserve Studio exports independently. Do not import review metadata as a v1 manifest. If scheduling has started, request a pause and verify outstanding work before switching builds. Preserve checkpoints, claims, failure receipts and user data. A disconnect or closed panel does not establish that work stopped.
