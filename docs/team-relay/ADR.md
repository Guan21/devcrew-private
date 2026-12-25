# ADR 001 — A Team frame transport over outbound HTTPS

2026-12-26 · local experiment · based on develop / v1.4.197-beta.6 47cec1c26, containing VPN 00cc67a22. No changes in src/main/lan-team or src/shared/lan-team.ts between those revisions. Previous controller loopback and VPN evidence does not establish Relay or ZPA acceptance.

## Current architecture and gaps

Project Map → useLanTeam → lan-team/ipc.ts (explicit native confirmation, expiring share grants) → controller → team-route and vpn-binding → host/client ws → secure-socket → host-session, roster, journal, collaboration. LAN advertises locally. VPN binds verified distinct IPv4 peers and forbids same-IP routes. Both require a reachable listener. An address shared by two ZPA adapters supplies neither identity nor routing.

cloud/apps/relay/src/app.ts handles placement and administration. relay-server.ts uses WebSocket upgrades, relay-token-verifier.ts uses account host-control JWT and splice-forwarder.ts bridges connected sockets. The runtime relay-http-client exchanges account tokens. None provides a Team REST mailbox. Enabling corporate-build-profile's disabled cloud-relay or serve surfaces would expose unrelated capabilities. Keep those gates closed. Reuse Team device keys, the existing E2EE handshake, encrypted sequence numbers, invitation, challenge, roster, SQLite, role checks, event projection and live v5. No new execution, storage of business data on Relay, or new business event.

## Decision and impact

Introduce a narrow duplex binary frame boundary below secure-socket. Direct WS retains its interface checks and protocol negotiation. A new DCR1 invite pins team, host box key, host signing key and explicitly matched authorized HTTPS origin. No discovery, host IP fallback, redirects or automatic enrollment. Host and member initiate outbound requests. Native confirmation names the endpoint. Store only the approved route inside the protected Team profile. Pause ends polling and retries. Preserve existing saved direct pairings. Back up the encrypted profile before opting in because older strict readers cannot parse new route variants.

Use a standalone bounded process with signed requests, ephemeral sessions scoped to team and hosting device, short-lived ciphertext queues, ordered delivery and cumulative acknowledgements. Bind the authenticated sender to the inner device proof. No user-provided destinations or tunneling. Close/revoke removes queued frames, a lost outcome never auto-replays a business command. Reconnect by fresh keys, roster challenge and journal projection. Preserve existing session-scoped semantics for transient activity.

## Implementation and verification plan

1. Baseline direct regressions, add rejection tests for mixed routes and proof boundaries.
2. Standalone TLS PoC and constrained mailbox tests. No AWS, proxy, Zscaler or production changes.
3. Integrate transport, consent, diagnostics and connection setup only. No unrelated refactoring.
4. Exercise actual TLS and journal sessions, hostile input, pause, reconnect, local resource bounds. Independently review the diff and rerun affected checks.
5. Separate authorized enterprise network, installed client and real ZPA trials. No remote publication or workflows.
