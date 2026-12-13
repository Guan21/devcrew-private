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
