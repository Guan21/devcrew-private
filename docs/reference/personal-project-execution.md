# Personal local Project execution

Ordinary Personal Windows x64 and macOS Intel/Apple silicon packages include a Main-owned local execution entry in Project Map. Corporate, paired, relay-connected, SSH, WSL and remote execution remain outside this entry.

1. Configure Codex in the existing account/settings interface. Install a Codex version that supports App Server `initialize.codexHome` and effective `config/read`; older or unverifiable versions are refused.
2. Create/select a local Project and its local workspace using the normal project interface. Windows Projects must use the native host runtime.
3. Open Project Map, choose a workspace, and enter a Codex task.
4. Bind the Project scope using the native confirmation. The grant lasts 60 seconds and allows one prepared task. Prepare execution opens a second native confirmation containing the actual task, project path and selected account/home, including provider billing disclosure.
5. Execute the prepared task. This entry uses a read-only ephemeral Codex thread. It preserves the actual request/thread/turn binding and saves an immutable result for that exact attempt.
6. After reopening, bind the same Project/workspace, choose Read history, select a saved attempt, then Read result. Historical records are labeled saved structured execution and expose Project, Run, Task and Agent identities.
7. Cancel/revoke retires the grant, pending operation and observation. Editing the task or workspace also retires the previous grant. Window/document/profile/account changes and expiry cannot revive it. A new task requires a fresh grant.

The selected native Codex account remains owned by the existing Main account service. This feature neither logs in automatically nor claims a plan entitlement or zero cost. A managed selection whose trusted home is unavailable never falls back to another account. The QA fixed-directory/offline-model composition remains a separate development path.

Main verifies the normal user-data root, local-default profile store and runtime database. A packaged native producer owns the project root: Windows retains NTFS ancestor handles; macOS retains ancestor descriptors and revalidates device/inode identities. Descriptor validation is not a filesystem sandbox and POSIX cannot prevent rename between separate system calls.

On a fresh installation, Main uses the existing bounded persistence barrier to make its initialized local profile durable before retrying pending execution/assignment installation. Admission still requires the real profile data file and unchanged Store, profile, runtime and window identities. A failed persistence barrier remains denied for that Store lifetime; it is not retried by weakening file checks.

Before starting a thread, Main reads the effective file-backed Codex configuration, disables hooks/plugins/notify and each configured MCP server, and checks configuration observations before request/result boundaries. Unknown, cloud-managed and unobservable configuration layers are refused. Codex reloads configuration during thread creation; its current protocol has no atomic expected-configuration-version contract. Changes by another local process in that final reload interval are a remaining isolation limitation.

Execution-created structured Runs are associated through immutable attempt snapshots. They do not acquire a PTY coordinator or generic Worker/native admission. The separate ordinary Run declaration panel continues to apply its existing eligibility checks.

Build, native component tests, installation, real Electron rendering and actual provider execution are separate evidence classes. A successful build or installed native smoke does not prove native authorization, execution, reopen, cancel/revoke, failure cleanup or real late-result isolation through the installed UI. Consult the exact-SHA delivery report in Issue #25 for those results.
