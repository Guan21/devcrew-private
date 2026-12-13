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

The local regression uses two database connections and a loopback HTTP host.
It covers an empty journal, a cursor ahead of a populated journal, live
delivery from the current end, replay, revocation and restart. It does not
detect replacement by a different history of equal or greater length.
Production multi-device synchronization remains unverified.
