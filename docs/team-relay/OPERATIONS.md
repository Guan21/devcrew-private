# Team Relay operator and trial guide

## Local PoC

Use Node 24 and a checkout containing this extension. Beta.6 does not contain DCR1. No additional npm packages are required by the standalone relay. Automated tests use an existing test-only certificate inside an isolated Node process. Never install that key or trust that certificate on a workstation.

For an interactive trial, obtain an approved local TLS certificate with an IP SAN for 127.0.0.1, trusted by the client Node runtime. Keep its private key outside the repository. Run from the checkout root.

```sh
node config/team-relay/start.mts /path/to/key.pem /path/to/cert.pem 8443
```

The CLI binds only 127.0.0.1. It accepts self-enrolled signing keys for the local lab. Use only in an isolated test environment. Use separate profiles for two clients. Neither a shared key nor disabling certificate validation is supported. For a self-contained test without installing trust or opening desktop windows, set ORCA_BACKGROUND_LAUNCH=1 and run the following after installing the repository's locked dependencies.

```sh
node node_modules/vitest/vitest.mjs run --config config/vitest.config.ts --maxWorkers=1 --no-file-parallelism src/main/lan-team/relay
node config/team-relay/bench.mts
```

1. Open **Project Map → Team → Relay**. If another team is selected, use **Pause network → Save and switch** to keep it. Create a separate trial team. This version does not convert an existing LAN or VPN team's journal in place.
2. On the host type **https://127.0.0.1:8443**, supply a team name, confirm the exact origin, then check authentication and the first successful poll. Generate a private single-use DCR1 invitation.
3. On the member enter the approved origin independently, a device name and the invitation. Check the host key prefix over a trusted second channel. Verify the member device ID on the host before approving the least privileged role. An invitation lasts 5 minutes and the approval wait is bounded by 2 minutes and the remaining invitation lifetime.
4. Start a test task. Share a selected activity and a non-sensitive permitted path. Verify appearance before any commit. An activity grant is limited to the approved scope and 30 minutes. Project progress, dependencies, ownership, impacts, review and handoff follow existing Team rules. File contents, terminals, conversations and credentials are outside this contract. A handoff cannot start an agent.
5. Interrupt the lab relay and observe retry. Check Personal separately. Restart the relay and compare the journal and role. Pause on each client, verify quiet polling, reconnect, revoke a member and verify it cannot see later tasks. A poll confirms mailbox intake only. Check the Team journal before repeating an operation with an unknown outcome.

On authentication failure verify enrollment and clock alignment. On access denial check the administrator policy and host approval. On host offline verify that the host registered with the exact same origin and team. On expiration request a fresh invite. On unreachable or unavailable verify that the endpoint, TLS trust and approved outbound policy are correct. On sync failure reconnect. Use Pause then Reconnect on the host. Never paste secrets, invitations or signed requests into diagnostics.

## Enterprise design, pending separate approval

The local service has no production listener, cloud provisioning, proxy integration or HA store. Do not expose the lab CLI. No changes to Claude Code Proxy, existing ZPA policies, AWS or other live resources are required for development.

* Obtain Owner and network/security owner approval for an isolated test origin, tenant policy, test identities, TLS certificate, logging and resource budgets. Validate reachability via the approved egress route. A network requiring proxy authentication or a private trust configuration unsupported by Node must remain blocked until an approved integration is available.
* Candidate path is an approved REST API Gateway → ELB → dedicated ECS service → short-lived store. Configure an exact root mapping for the seven POSTs in [API.md](API.md). Preserve bytes, content type, length, proofs, response status and Retry-After. Disable body transformation, shared caching, redirects and replaying writes. Validate end-to-end request, response, header and timeout budgets with maximum-size frames before admitting clients.
* Deploy a separate private adapter that validates the configured public origin, enforces tenant/device enrollment and key revocation on every applicable request and restricts inbound traffic to approved upstreams. Do not grant the service any terminal, repository, execution or arbitrary outbound proxy permissions. Shared API keys cannot identify users or devices.
* Replace process maps with bounded, atomic, tenant-scoped operations before horizontal scale. Use one generation per shared store, rotate it when losing replay state. Atomically check and insert nonces, enforce one active host and one member session per key per team, order and deduplicate frames, atomically expire leases, cap queues and purge on revoke. Enforce expiry on read as well as garbage collection. Redis or DynamoDB are candidates requiring separate design and validation. Sticky routing alone cannot provide these guarantees.
* Keep access logs free of request bodies, proof headers, raw identifiers, secrets and paths. Use aggregate counts, queue depth, age, latency and response codes. Establish operational limits and alerts, retention and incident handling before any shared trial. Validate stale permissions, service replacement, clock drift, rate limiting, queue pressure and failover with a separate test tenant.
* Stage 5 must use two authorized endpoints on different networks, with no direct route or host listener. Separately record whether both ZPA adapters show 100.64.0.1. Record build hashes, sanitized endpoint policy, sign-in, approval, precommit events, pause, outage/recovery and revocation. Capture aggregate egress evidence and confirm Personal remains usable. A localhost or VM result is insufficient for ZPA acceptance.

## Rollback

Pause both clients first. Keep the encrypted profile and Team databases together in a protected backup. Switch to the saved direct team or Personal. Stop the isolated service and allow transient messages to expire. Do not restore a stale roster or copy keys between profiles. Use the extension-capable client to explicitly forget any trial Relay routes, including parked ones, only with the profile owner's consent before downgrading. Earlier strict schema readers cannot open profiles containing Relay routes. Verify direct pairings, current authorizations, local history and pause state on a protected copy before returning to the older build. Do not delete a profile or move a workspace.
