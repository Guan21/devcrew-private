# Offline Team event reconnect

The loopback host resumes a project's event stream from the last sequence
processed by that client. A missing `Last-Event-ID` starts at zero. A cursor
equal to the current sequence waits for the next event.

If an authorized cursor is ahead of the project's SQLite journal, the events
endpoint returns HTTP 409 before opening SSE. Discard the stale projection
and replay from zero, or reconnect to the Map endpoint for a fresh snapshot.
Direct journal pulls reject the cursor with `null`. Malformed HTTP cursors
still receive 400. Membership rejection takes precedence over checking the
project's latest sequence.

## Read-only Map subscription

A trusted local operator can supply an issued session's `mapApproval` to the
existing Main offline context entry. The approval is scoped to one project
and grants neither handoff import nor export. Keep the token and session in
Main. Startup does not automatically issue a session or open a journal.

The paired loopback client requests `/events` and reads the authorized
`X-DevCrew-Event-Cursor` response header. This distinguishes a caught-up or
empty journal from a pending replay. A resume also sends the last committed
event ID in `X-DevCrew-Resume-Event`. A different event at the same sequence
returns 409 even when the replacement journal has the same length. Clients
that send only a sequence retain their previous behavior. The event ID is a
continuity check, not a digest of the entire journal.

On transport loss Main clears the visible Map and retries up to three times
with backoff. A 409 resets the private graph and restarts at zero. The client
publishes only a complete, project-scoped projection. Authorization failure,
retirement, invalid frames or a missing cursor header end the subscription.
Reauthorization requires a fresh session. Older loopback hosts without this
header cannot provide the new subscription. No paired remote RPC changed.

Regression coverage includes SQLite, real loopback streams, interrupted
connections, replacement histories, multi-page replay and the existing
preload and React path with simulated Electron IPC. Installed desktop and
production multi-device synchronization remain unverified.

## Managed local projects

The Main operator establishes an organization, team and active actor/device
membership through `setTeamMember`. The first `setProjectRole` permanently
binds a project to that organization and team. Projects with legacy grants
or journal history cannot be claimed through this path. Existing unscoped
local projects retain their previous read and publish behavior.

| Project role | Allowed actions in addition to reading the project |
| --- | --- |
| member | Report task start and completion |
| reviewer | Complete a pending review requested by another actor |
| tech-lead | Report task start and completion and request a review for an observed task |
| admin | Read the project audit and manage other non-admin project roles within active team membership |

An operator provisions devices using Ed25519 public keys. Only a registered
device with a fresh challenge signature can open a scoped session. The signed
challenge binds the project, actor, client and a fresh nonce. The registry
keeps only a public key fingerprint, principal and registration version in
SQLite. Key rotation, membership changes and expiry fence old readers and
writers. A host restart requires fresh registration and authentication.
The legacy issuance API cannot grant a scoped session.

Main can pass `approvedTeam` to the packaged Personal desktop startup with
an operator-owned journal, principal, signing callback, project allowlist
and lifetime signal. The desktop authenticates each new selection. The
renderer receives a read-only projection. It never receives a signer or
session token. No profile, project path or repository ID establishes team
membership. Corporate and serve mode remain outside this integration.

For scoped observations the server assigns the event identity and a strictly
increasing project timestamp. Request deduplication still compares the original
observation. Review events use provider `team`, a project-unique review ID
and matching requested/completed status. Review transitions, events and
their audit records commit together. Admin reads on `/projects/{id}/audit`
return at most 100 rows after `Last-Event-ID`. Only identifiers, role,
action, event sequence and time are included. Main can read the separate
project role-change trail through `readAccessAudit`. Bootstrap changes are
marked as operator actions without inventing an authenticated human actor.

These interfaces require independent enrollment and a trusted operator.
The normal entry point does not provision identities, connect to an enterprise
audit service or expose a network listener beyond the local host.
