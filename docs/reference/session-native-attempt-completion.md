# Native Task attempt completion

The isolated Main composition retains `allowSubmit: () => false`. This change
does not authorize model execution, install a provider, or enable a new launch path.

`session-native-execution.ts` captures completion observation only after its
existing Main-private native hook start checks. The captured identity contains
the Project/workspace/Run/Task/dispatch (attempt), grant and authorization epoch,
authorization session, Agent process incarnation, prompt generation, and Main
request ID. Its currentness callback reuses native fingerprint checks, including
current grant, physical root, document, launch identity and current dispatch.

`SessionNativeCompletionSource` is a Main-only adapter port, not an IPC/RPC API.
`bind` must return a provider session/thread/turn only after an actual Main-owned
transport has verified that exact request's started turn. It must not associate
the first later Stop event with the request, trust reporter-supplied Main IDs, use
cached/restored state, or attach a different structured session. Each completion
is checked against every captured identity field and that already-bound turn.
The source's observed timestamp must follow its own started timestamp; Main's
receipt timestamp is stored separately. Oversize results are rejected, not silently
truncated. No raw launch or authentication tokens are stored.

## Current PTY protocol gap

Current Codex PTY hooks expose a provider `session_id` and a generic Stop reply
preview. They do not preserve a verified Main request -> provider thread/turn
association. Stop/done can also reflect aggregate subagent status. Therefore the
actual isolated composition supplies **no positive completion source**. It writes
no terminal snapshot from these hooks and reads `NOT_PROVEN` with
`PROVIDER_TURN_BINDING_UNAVAILABLE`. `turn_started` still proves only start, and
Main request ID is never renamed as provider turn ID.

A future adapter must supply this missing protocol association from the same
actual child/transport, then persist the completion before general lifecycle
settlement retires that dispatch. Source clock/provenance and ordering require
real-provider acceptance. The controlled test source does not establish them.

## Persistence and reads

The small optional `session_native_attempt_results` SQLite table is local to the
isolated feature. Generic Worker reports, `tasks.result`, remote observation
facets, global schema versions and remote wire messages are unchanged.
The existing lifecycle transaction runner checks live authorization again inside
the write transaction, along with dispatch/task identity, latest attempt,
capability revocation and worker retirement. Failed/cancelled/retired dispatches
cannot receive new snapshots. An identical event is idempotent and retains the
first Main receipt time; conflicting terminal states or content cannot replace it.
SQLite rejects updates. Dispatch deletion cascades its snapshot as part of normal
Task deletion/reset; retries do not delete or rewrite historical snapshots.

The read-only `isolated-native:read-attempt` channel accepts only Project,
workspace and attempt selectors. It retains existing policy/document checks and
requires a current authorization for that Project/workspace. Historical snapshots
remain readable under a later valid authorization for the same scope. Read does
not require the historical attempt to still be current or live and grants no
execution authority. The UI selects an explicit attempt and rejects mismatched
or late responses after selection, scope or authorization invalidation.

Component/SQLite/UI tests cover these contracts using controlled sources. They
are not real Agent, model, installed Electron or same-attempt acceptance evidence.
