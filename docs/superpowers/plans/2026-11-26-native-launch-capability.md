# Native launch capability integration plan

Goal: connect a Main-only independent authorization source interface to the existing native admission registry and actual background host launch without fabricating a production issuer or execution facts.

Boundary: directory picker, mutable Project/setup/allowed-root rows and best-effort CLI trust markers cannot authorize ownership. No source implementation is installed by production bootstrap. The existing fixed Personal-local gate is unchanged; trusted execution facts stay unavailable. No schema, renderer/RPC parameter, new dependency or persistent grant.

1. Write failing tests for an opaque single-use launch capability using real temporary filesystem resources and an explicitly fixture-only authorization source. Verify Project/root/resource/realm/host/epoch/expiry/current binding, revocation, forgery/replay, adoption and cleanup.
2. Implement the source contract and capability state as part of the existing registry attachment, with source subscription routed into the existing invalidate operation. Revalidate physical resource identity and current source lease before and after asynchronous launch. No source means no filesystem probing or signing.
3. Wire prepare/consume/discard into the real background createTerminal path. Capture after host workspace/runtime resolution, bind only to a native dispatch authority after registration, discard in finally. Renderer-backed desktop creation and unknown preexisting PTY adoption cannot mint proof.
4. Associate the validated private launch binding with the Run admission fingerprint. Expired/revoked/replaced launch bindings must invalidate old Run observations; do not expose authorization material or promote user declarations/Task rows.
5. Exercise actual runtime launch and Run RPC component methods with provider/hook/source fixtures; preserve failure evidence. Run affected Node types, lint, format and scanner. Real PTY/Electron/install/restart remain NOT EXERCISED unless their independent conditions exist.
6. Commit a local candidate, verify commit/parent/tree/manifest/clean state, refresh #25 and publish one deduplicated sanitized receipt. Preserve all existing candidates, Worker records and the unified remote ref.

Integration refinement: cover both actual spawn wrappers as well as the background completion after launch attestation. Keep the existing 300-line limit: protect the background preparation-failure cleanup with a regression, then remove its redundant catch/rethrow and use the existing outer finally for stable-pane release. This preserves error propagation and single release while allowing the small domain-specific observation adapter.
