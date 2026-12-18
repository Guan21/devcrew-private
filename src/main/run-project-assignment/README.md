# Local candidate activation

This candidate is disabled by default. It supports only the Windows disposable profile
`E:/AgentData/Codex/task-work/devcrew-item3-20261126/userData`, for both development
and packaged Personal candidates. It does not read or migrate an installed product profile.
Corporate, missing build stamp, serve, paired devices, relay connection, SSH, WSL, unknown
runtime identity, and incoherent profile paths are denied. A development origin is never
an IPC authorization exemption.

Prepare an isolated profile through the existing disposable-home launch workflow before
launching. Do not copy credentials, runtime pointers, or production profile files into it.
Create `run-assignment-candidate.json` inside that profile containing exactly:

```json
{ "schemaVersion": 1, "enabled": true }
```

The Main build must stamp `__ORCA_BUILD_PROFILE__` as `default`; the environment build
profile fallback does not authorize this feature. The existing development launch setting
`ORCA_DEV_USER_DATA_PATH` may select the profile, but activation separately verifies the
canonical Electron, AppEnvironment, cached persistence root, actual Store data file, and
actual SQLite main database file. Directory aliases pointing to another profile are denied.

For a packaged candidate, use the existing `ORCA_E2E_USER_DATA_DIR` override set to the
candidate profile and `ORCA_E2E_HOME_DIR` set to a disposable sibling home, together with
the launcher that establishes Node `homedir()` before Electron imports. Set `HOME` and
`USERPROFILE` to that disposable home through that launcher. Startup refuses a mismatch.
This configuration is a profile selector, not feature authority. `--user-data-dir` alone
does not satisfy the catalog/SQLite coherence checks. Always set `ORCA_BACKGROUND_LAUNCH=1`.
No installed product profile was accessed. The hidden Electron test launches a disposable
controller/SQLite fixture; it does not launch the product bootstrap or settings interface.

Only Run IDs (at most 100), eligible Project IDs/labels, and one selected Run's assignment
state reach the existing options/select renderer APIs. Those APIs do not include objectives,
tasks, messages, or artifacts. The separate optional `run-assignment:records` read takes
exact Project and Run IDs under the same disabled-by-default candidate policy and strict
current-document/session checks. It requires a current session-confirmed declaration,
matching assignment revision/incarnation in an independent read-only SQLite transaction,
and confirms only that the declared Run record exists. It does not query Tasks or
Dispatches. Task IDs, status, counts, spec, title, result, tokens, evidence and Agent
identity are not read or returned. A Run declaration is not Task read authority,
including when Task or Dispatch bookkeeping mentions the same workspace or host.
Run eligibility requires an existing nonlegacy `this_database` row and exact current Main
terminal handle, PTY incarnation, pane, native runtime and local workspace host. Project
eligibility requires one unambiguous ready local native setup and one coherent repository.
These checks restrict organizational declarations; they do not attest a repository root,
provider identity, or Trusted Execution. Missing identities are unavailable.

Project Map may display these records in a separate local-records panel, not its trusted
ProjectStateSnapshot, activity graph or metrics. Task records are explicitly unavailable
because independent Task Project authority is missing, never reported as an empty Run.
Task-to-Run membership and status remain internal database observations, not Project
access rights. Dispatched is not proof of started; completed is not proof of success.
Agent and execution identities remain unavailable. This read does not install a journal,
activate a production Source, perform background polling, or invoke PTY spawn/close.

The panel clears before each manual read/scope switch, on Main assignment/catalog
invalidation, and after 15 seconds. Late responses are generation-fenced. It is a bounded
snapshot, not a realtime subscription to other database writers. Reload/new Main sessions
require the existing declaration reconfirmation. Initial disabled/unknown candidate policy
hides the panel; authorized Run read loading, unavailable, revoked and error states are
distinct. Production enablement and its exact read-privilege/privacy review remain separate.

Every select replaces the previous 60-second document-bound token. Main native confirmation
is required for unknown history, reassign, revoke and scoped history clear. Only a proven
known-empty first assignment may omit confirmation. Confirmation is followed by rechecks of
frame, exact document URL, Session, lifecycle epoch, selection generation, catalog events,
Run incarnation, coordinator identity and assignment revision. Restarted declarations show
`needs_reconfirmation`. No assignment is sent to Workers, CLI, RPC, Source, or execution.

Audit retention runs at activation and hourly while this window exists; the timer is
disposed with the window. It performs local SQLite maintenance, not Source polling. An idle
running window can retain an expired audit record for up to one additional hour before
physical cleanup. Project deletion purges matching audit references and revokes compact
current state without resetting revision; startup reconciles deletions made while disabled.
Failures latch the feature off. Compact state survives audit cleanup and scoped manual clear.

Focused tests exercise mocked document/dialog boundaries, real SQLite, and a hidden,
sandboxed Electron controller/preload/IPC fixture across two processes. Its catalog,
Run eligibility and confirmation result are injected. Production restart eligibility
recovery and settings display/revocation remain NOT EXERCISED: persisted Run handles
must still resolve to a current live native coordinator, possibly after legitimate rebinding.
These tests do not establish genuine native dialog interaction, installed app acceptance,
or independent security approval. Native-focus acceptance requires an isolated display.
