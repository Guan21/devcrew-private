# Separate acceptance harness branch

This CI-only harness is kept separate from the product branch and installer bytes.
To prepare a harness branch, put this directory at `acceptance-runner`,
the native helper at `acceptance-win-ui`, provider provisioning at
`acceptance-provider`, and renderer harness at root `acceptance-ui.mjs`. Replace
only that branch's registered `.github/workflows/devcrew-desktop-installers.yml`
with this directory's YAML. Keep the final product branch and SHA unchanged.

Dispatch with `product_sha`, `product_run`, `artifact_id`, and `artifact_digest`.
All are required and there is no mutable-ref default. The harness commit is
recorded separately. Permissions are contents/actions read; only the three
already allowed action SHA pins are used. There is no push/schedule trigger,
product rebuild, deployment, worker control, login, credential import, or Main
dialog/store fixture.

The Node driver reads exact GitHub artifact/run/commit metadata, validates the
approved ZIP digest, downloads through the signed HTTPS redirect without
forwarding the repository token, bounds ZIP extraction, and verifies source
SHA/tree plus installer hash and embedded ASAR hash. It then discards artifact
credentials from inherited process environment before normal NSIS installation
or provider/app execution. The existing install script checks the actual
installed source/native components. This is component evidence only.

The native helper is compiled under RUNNER_TEMP using existing node-gyp. Public
pinned Codex/Ollama/model bytes are provisioned by the separate provider script,
with real model warmup. Normal product UI receives a normal scratch repository,
an empty user-data directory, and the runner's fresh system-default Codex home.
Account rows, settings, grants and results are not seeded. The renderer harness
uses actual native dialogs and the installed executable. It attempts running
cancellation and receives a provider outage callback which verifies the exact
retained Ollama PID/start time/image before stopping only that process.

Every run writes separate artifact/install/provider/native/UI statuses initialized
to NOT_RUN. Failure preserves remaining dependent NOT_RUN stages; normal UI test
failures remain FAIL. Late-result acceptance stays explicit in the renderer
report. Only `public-summary.json` is eligible for artifact upload, including
on failure. It contains validated identities, digests, fixed stage names and
status codes. Command logs, screenshots, HTML, provider configuration and
raw admission evidence stay in the disposable runner's temporary directory.
The summary cannot reconstruct the raw event timeline. A missing summary
fails the upload. A successful exit requires consistent package and stage
evidence, including distinct operations with owned child exits.

## Scenario evidence and exit status

The renderer awaits Submit until settlement. The cancellation probe snapshots
the isolated profile's admission directory before Prepare and waits up to 15
seconds for a fresh Main `OBSERVING` receipt. Only the normal Cancel / revoke
button changes product state. The probe then checks the cleared UI and waits
up to five seconds for explicit revocation and owned child exit for the same
operation, authorization, attempt, provider turn and child. This is local
diagnostic evidence in a disposable profile. It cannot prove all descendants
exited or that a late completed result was rejected.

The outage probe checks the rendered state line for the provider recovery
timeout. Revocation, unrelated saved history, expiry and quarantine cannot
substitute for that outcome. It waits up to five seconds for the matching
Main failure reason and owned child exit before revoking the UI grant.
Remaining descendants still need independent evidence.

Stage and scenario statuses agree. A missed requested cancellation stays
`NOT_RUN` and blocks the overall check. A blocked probe or failure exits
nonzero. `PASS_WITH_GAPS` exits zero only for the exercised scope and
preserves unrequested or uninstrumented checks such as late result isolation.
It cannot establish release acceptance.

On 2026-12-13 an offline inspection of Windows runs 48701155171, 48702828565,
48717813994, 48721055699 and 48725101028 found the same discrepancy. The old
stage said PASS while the scenario said NOT_RUN. Each archive contained
the matching Main transitions. Historical results remain unchanged. No new
installed run was performed. The last archive pairs product `70e98bb82` with
harness `c572f7a26`.

Windows run `48429591035` saved its final FAIL report and exact Main exit at
23:25 UTC, but lingering automation resources kept its driver alive until the
workflow was cancelled at 23:42 UTC. The driver now explicitly exits its own
process after synchronously saving evidence and flushing the compact stdout
summary. The exit code follows the recorded outcome; this does not prove any
descendant exited. Main/native/provider exit evidence remains separate. A real
Node child regression keeps an interval alive to verify that both success and
failure exit codes finish without waiting for abandoned automation handles.

Historical authoring baseline (before the retained CI attempts): native helper compilation, hosted interactive desktop behavior,
actual artifact metadata/download, installer execution, provider provisioning,
and all installed UI flows. No download, GUI launch, or runner dispatch occurred
while preparing these files.
