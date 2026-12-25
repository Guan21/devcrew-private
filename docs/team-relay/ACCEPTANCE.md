# Team Relay local acceptance record

2026-12-26 JST. Windows x64, Node 24.21.0, Vitest 4.1.11. Base 47cec1c26. Only local development evidence is recorded here. No GitHub Actions, remote publication, production change, installed-client or enterprise acceptance.

| AC | Local result | Observed evidence and limits |
|---|---|---|
| 01 LAN | PASS regression | Direct ws security, controller, network, roster, collaboration, projections, desktop setup and journal suites. Tests include loopback and interface fixtures. No new physical LAN trial. |
| 02 VPN | PASS regression | team-route, IPC and LanVpnSetup enforce explicit adapter, reject ambiguous/same address and disallow mixed invite types. No new VPN infrastructure trial. |
| 03 Different networks | NOT RUN | No pair of authorized separate test networks and shared endpoint available. No service exposed beyond loopback. |
| 04 Same address | PASS local | Two independent controllers, same observed HTTPS source 127.0.0.1, distinct signing devices. No 100.64.0.1 assignment or ZPA claim. |
| 05 Outbound only | PASS local | The HTTPS relay was listening before hosting. No additional TCP server handles during connection. DCR1 has no IP/port fields for the host. No firewall or packet capture trial. |
| 06 Team permissions | PASS controller | One-time invitation, pending without snapshot, approval, member review denial, reviewer reauthentication and permission removal. Native dialog confirmation covered by IPC tests only. |
| 07 Protocol | PASS controller | Encrypted v5 carries task starts, owner, dependency, live activity, change impact, evidence-linked handoff and review request/completion. |
| 08 Before commit | PASS protocol | Two temporary profiles with no commits, explicit Codex activity and uncommitted path, rejection of added out-of-grant path. Activity supplied via the real controller command, no real external model invocation. |
| 09 Confidentiality | PASS scoped | Inspected URLs, headers, bodies and base64-decoded frames for unique team/task/path/device/secret markers. Existing pin, reflection, corruption and plaintext tests pass. No general cryptographic assurance inferred from marker tests. |
| 10 Recovery | PASS local | Closed HTTPS server and all connections, discarded store, restarted at same origin, compared all four events, projected snapshot and reviewer role. Pause / resume also matched. |
| 11 Ordering and replay | PASS local | Modified bodies, stale times, repeated nonces, stale generation, repeated frames and acknowledgements, gaps and 15 s real expiry tested. Secure channel replay tests preserved. A 70-frame encrypted run crossed the 32-frame queue cap and retained a policy denial. No large real project soak. |
| 12 Isolation | PASS scoped | Other team, wrong device, forged register, wrong direction, unapproved and retired sessions denied. Local key self-enrollment permits requesting transport but grants no Team data. |
| 13 Revocation | PASS local | Removed reviewer, published subsequent task, observed denied state with no snapshot or collaboration. Separate mailbox tests cover kick and queue purge. |
| 14 Pause | PASS local | Both sides paused, final disconnect allowed to settle, no more HTTPS requests over a 3 s observation window. Restored pairing behavior covered separately. |
| 15 Personal | PARTIAL | Windows hidden Electron production bundle in a local unpacked QA layout. Unreachable saved host showed retry and stopped sync after restart. Personal opened and an existing workspace marker was preserved. No installed editor, terminal or agent workload trial under sustained outage. |
| 16 Bounds | PASS local | Session, queue, payload, TTL, backpressure, rate-limit and recovery probes. See [resource measurements](PERFORMANCE.md). No sustained capacity commitment. |

### Reproduction and review

The targeted regression run covered 46 files, 387 passed, zero failed or skipped. After the last changes to generation checks and Personal wording the affected 4 files were rerun, 12 passed. Results overlap. The first run during implementation included 10 expected failures for the new route and UI. The original 70-frame test failed with Cannot send Team frame before adding the drain. Earlier failures were kept in local evidence.

```sh
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts --maxWorkers=1 --no-file-parallelism src/main/lan-team/ src/shared/lan-team src/shared/lan-collaboration src/main/offline-team src/main/team-observation-journal src/renderer/src/components/project-map/Lan src/renderer/src/components/project-map/use-lan-team src/renderer/src/components/project-map/ProjectMapViews src/renderer/src/app-shell/ProjectMapDesktopPage.integration src/preload/devcrew-desktop-profile src/preload/api/project-source-bridge
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts --maxWorkers=1 --no-file-parallelism src/main/lan-team/relay src/renderer/src/app-shell/ProjectMapDesktopPage.integration
```

Set ORCA_BACKGROUND_LAUNCH=1 before all runs. The integration suites use actual TLS on loopback, real signatures and the production Team controller. The temporary AES profile store in the controller test substitutes for OS key storage. The app preview used Electron safeStorage and a seeded disposable saved connection. The preview does not establish human approval, end-to-end desktop pairing or formal packaging. The development launch correctly had no Team handler. QA used the production build in a local Electron resources/app layout with the repository dependency tree, no app.isPackaged override, no visible window and no disabled sandbox.

An independent read-only review requested backpressure on history replay, propagation of poll errors and accurate first-poll state. The fixes passed re-review. Also bound session openings to server generation and mapped stale generations to 409 for automatic recovery. Typecheck uses the package scripts' tsconfig.node.json and tsconfig.tc.web.json. Invoking tsconfig.web.json directly produced TS6307 for cross-layer ContextHandoffExport dependencies outside its file list. Neither compiler checks nor runtime admission rules were weakened.

### Remaining gates

[Operations, enterprise trial and rollback](OPERATIONS.md) describes the separate approvals and procedures. No actual ZPA, enterprise Gateway/ELB/ECS, macOS or Linux desktop, sustained load, real model, or native approval clicks were exercised. No Owner acceptance has been recorded.
