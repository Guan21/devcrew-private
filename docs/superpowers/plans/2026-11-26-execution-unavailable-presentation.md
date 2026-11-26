# Execution unavailable explanation implementation plan

**Goal:** Show the existing Main-provided missing execution prerequisite in the isolated Run assignment UI, without granting authority.

**Architecture:** Reuse `RunExecutionIdentity` and the existing selection generation fencing. Copy only the two existing unavailable reasons into the presentation model; ignore unknown or future availability values. Render fixed product copy with existing typography tokens. No Main, IPC, schema, registry or capability changes.

- [ ] Add model and rendered-markup regressions for the two reasons, unknown input, and clearing before stale responses.
- [ ] Observe the new tests fail against the existing renderer, then preserve the bounded unavailable identity and render its explanation.
- [ ] Run the three affected renderer suites, Web typecheck, changed-code lint, format and endpoint scanner. Do not repeat unchanged native capability suites.
- [ ] Record the approval design separately, exact local candidate identities and validation limitations; publish one deduplicated Issue #25 receipt and read it back.

Main authorization and native resource binding remain proposed and unimplemented pending named schema/security decisions. Real PTY, Electron, installed app and restart recovery require separate legal environments; component markup is not those acceptance layers.
