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

## Inert structured transport owner

`session-native-structured-transport.ts` reuses the persistent Main App Server
connection, fresh `thread/start`, and `turn/start` primitives. It is deliberately
uninstalled. It requires both a current Main authorization callback and a
Main-private `acceptsConnection` attestation gate. No production positive launch
issuer is added. The caller must prove the acquired child's identity, creation
and acquisition generation, home custody, and isolated offline launch facts;
passing a controlled test callback proves none of those runtime facts.

The owner freezes one attempt and launch, consumes its start once, and guards
provider writes. The owner opts into the connection's Main-private launch admission
and cancellation signal: pre-spawn, initialize, initialized and subsequent stdin
writes recheck admission, and cancellation closes the actual startup child.
Ordinary connection callers retain their existing policy. Only a named `turn/start` response binds completion. Notifications
alone cannot create a binding. It buffers bounded early completed message items
and terminal receipts, requires matching thread/turn identities and explicit
`completed` or `failed` status, and rejects malformed, conflicting or oversized
results. Failed turns without assistant text require the exact turn error text.
Codex's actual returned thread ID supplies both provider session and thread IDs;
Main request IDs are never substituted for a provider turn ID. Timestamps record
Main write/receipt observations, not a provider remote clock.

Revocation invalidates bindings before asynchronous cleanup. `close()` false or
rejection stays `unverifiable`; `exited` means the existing connection's root exit
proof, not whole-process-tree or installed-product acceptance. Native descendant
cleanup acceptance remains unrun. The PTY-native capture, ledger and execution
fingerprint do not yet accept this structured authority. Source existence does
not authorize production Submit, online execution, environment enablement, or
prove same-attempt native/UI completion.
