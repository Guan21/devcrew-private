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
uses actual native dialogs and the installed executable. It exercises running
cancellation and receives a provider outage callback which verifies the exact
retained Ollama PID/start time/image before stopping only that process.

Every run writes separate artifact/install/provider/native/UI statuses initialized
to NOT_RUN. Failure preserves remaining dependent NOT_RUN stages; normal UI test
failures remain FAIL. Late-result acceptance stays explicit in the renderer
report. Diagnostic artifacts upload with `always()`, omitting the multi-gigabyte
download/model payloads while retaining command logs, identity receipts, native
trees/screenshots, renderer screenshots/HTML, and test results. Source scripts
remain tied to the immutable harness commit.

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
