# Team Relay REST v1

The desktop uses one explicitly confirmed, canonical HTTPS origin, up to 200 characters. Examples include https://relay.example.com and https://127.0.0.1:8443. No credentials, paths, query, fragments, trailing slash, implicit redirect or port zero. Configure a gateway with a root mapping. DCR1 carries the Team UUID, name, pinned box key, host Ed25519 SPKI, endpoint, single-use enrollment secret and expiry. Send it privately. The member enters the same origin separately. The relay never needs the invitation.

## Request proof

All operations use POST, including reads. Session identifiers stay out of URLs. Each request has Content-Type application/json, a Content-Length in bytes and no Origin. Sign UTF-8 JSON.stringify of the following array using the existing Ed25519 device key.

```js
['devcrew.team.relay.v1', endpoint, operation, timeString, nonce, sha256Hex(rawBody)]
```

* endpoint is the exact approved origin, operation is the final path segment, digest is lowercase hex.
* x-team-device is the canonical base64 DER SPKI. x-team-time is decimal Unix milliseconds as a 13-character string. x-team-nonce is a fresh lowercase UUIDv4. x-team-signature is base64 of the detached signature.
* Clock tolerance ±15 seconds. Cache at most 20,000 device + nonce pairs until their timestamps can no longer pass. Do not reserialize the body or rewrite the signed origin.
* The PoC checks possession of the signing key. The allow(device, host, team) callback can further restrict the device on admission and subsequent calls. Enterprise deployments must enforce approved key enrollment. The Team roster remains the authority on reading and writing project data.

## Resources

Prefix every operation with `/relay/v1/`. All successful responses are HTTP 200 JSON, with Cache-Control no-store. Team, session and id are UUIDv4. Host and device are Ed25519 SPKIs. A session belongs to exactly one signing device. The routing namespace is the pair (host, team). The id is always the member session, including on host sends.

| Operation | Exact body | Result and semantics |
|---|---|---|
| challenge | {} | {epoch}. Fetch the current random server generation before opening a session. |
| register | {team, host, epoch} | {session}. Only the host signer may open its namespace. Replaces the prior host and all peers in that namespace. |
| connect | {team, host, epoch} | {session}. Attaches a new member transport to an online host. Replaces only this signer's prior connection in that room. Team admission still pending. |
| messages | {session} | {peers, frames}. Renews a 30 s lease. Host sees all current {id,device} pairs. Member sees an empty peer list. Receives only unacknowledged inbound {id,seq,data} frames. |
| send | {session,id,seq,data} | {}. Canonical base64 of one binary Team handshake or encrypted frame. Each direction starts at 1 and increments by 1. No member-to-member addressing. |
| ack | {session,id,seq} | {}. Idempotent cumulative receipt through the observed sequence. An ack confirms transport intake only. |
| disconnect | {session} or {session,id} | {}. Retires the session or lets its host retire one member. Removes both queues. |

A repeated pending seq with identical bytes succeeds once. Conflicting or already acknowledged repeats fail. A gap retires the member. Expired frames retire the whole peer session so the next message cannot skip a gap. New connections start a fresh E2EE handshake and journal projection. A lost business response remains outcome_unknown. Never retry an uncertain command automatically.

| HTTP | Client interpretation |
|---|---|
| 400 / 413 | Invalid request or oversized body |
| 401 / 403 | Authentication failed / access denied |
| 404 | Unknown route or host offline on connect |
| 409 / 410 | Old server generation or invalid sequence / retired session, resynchronize |
| 429 | Capacity or rate limit, Retry-After in seconds |
| Other errors | Relay unavailable. DNS, TLS and socket failures indicate an unreachable endpoint. |

Errors return {}. Clients use fixed diagnostics, ignore raw error text and reject oversized responses. Requests time out after 5 s, best effort terminal disconnect after 1.5 s. Idle poll intervals double from 50 ms up to 1 s. Reconnect backs off to 10 s, honoring bounded Retry-After. Only an explicitly refused, rate-limited transport send can repeat the same ciphertext with the same sequence, at most three retries with a new request proof. No WebSocket upgrade, account relay, remote shell, file transfer or agent execution API.
