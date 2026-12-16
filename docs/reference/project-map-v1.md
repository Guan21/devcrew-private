# DevCrew Project Map UI — Phase 2 / #51-B

Tracking: #112 (parent #51), canonical roadmap #47. Domain foundations: #70 / PR #98, #51-A / PR #109, #52-A / PR #111.

## Desktop presentation

On supported local desktops, the map opens in [Personal mode](personal-and-team-modes.md).
Select **Team** to view the separate [LAN team journal](lan-team.md).
The source availability below describes the personal task snapshot.

Project Map is available from the desktop sidebar beside Activity and Review. It reuses top-level views, active-view persistence and Back conventions. The terminal workbench stays mounted while the map is open. The page is keyed by execution host and project, including folder workspaces, so selection cannot cross a project or SSH-host switch.

## Reading recent changes and indirect dependencies

In **Personal → Activity**, expand **Observed task changes** to see up to 48
local observations in the current Harness run. These are observations of
Codex and Claude worker state while the desktop was watching. Repeated
identical polls do not create entries. Missing transitions are not inferred.
The list resets when the run, execution or workflow changes and is cleared
when the window reloads. Imported reports and LAN activity cannot populate it.

In **Architecture**, select a file to see which other files import it
indirectly. Each chain reads from the importing file toward the selection.
Select a chain to explore its first file. The view follows resolved relative
imports only, up to six edges, with a maximum of 16 visible paths. Cycles
are bounded and each indirect importer gets one shortest path. Partial scans
and unresolved imports limit coverage. This view does not identify task
owners or establish API breakage.

## Exploring a workspace

Open **Project Map → Personal** with a local worktree or folder selected. The workspace view uses the existing desktop file APIs. It does not need an agent session, a provider account or a project snapshot.

- **Architecture** opens on the most imported file in the analyzed set. Search for a path or a declaration, then choose a file. The arrows point from importer to imported file. Click a neighbor to follow the edge. The declaration list includes line numbers. **File activity** and **Related tasks** filter by exact workspace-relative path. Clear the filter to see the whole project again.
- **Activity** shows available cached Git changes and the latest observation for each recorded task. An observation can include run status, agent identifiers, file changes, tests and reviews. The Git cache alone does not attribute a change to an agent.
- **Progress** shows the workspace status and linked work items separately from task completion. The denominator is the number of recorded tasks in the selected scope, including unknown states. This ratio cannot establish overall project completion.
- **Task evidence** opens the existing task detail, including review and change-impact evidence where authorized. Selecting a task in Activity or Progress opens its detail here.

In **Team**, Activity, Progress and Task evidence use only the LAN journal. The team view has no local architecture reader. Local file paths, declarations, Git cache and linked work items are never added to the journal. No new wire messages are needed.

### Analyze Git changes

In **Personal → Architecture**, choose **Analyze Git changes** when the active
local worktree has cached changes and the scan has found JS or TS files.
The map matches paths exactly against the last scan. It shows changed files,
then direct and indirect importers across the whole selection. Select an
importer chain to inspect its first file. Cycles and shared dependencies
count once. Other changed files are starting points, so they do not count
as additional importers. The map follows up to six edges and lists up to
16 shortest chains, one per importer.

Each analysis creates a temporary set of local `file.changed` observations.
The timestamp records when you analyzed the cache. A staged entry takes
precedence over another edit to the same file. Untracked files and copies
are treated as additions, with their original status retained. Renames use
the new path. Excluded paths can include deletions, unresolved conflicts,
submodules and files outside the scan. The count covers only known paths.
Refresh Git status and rescan after editing files. A changed cache, HEAD
or scan invalidates the displayed result. No author, task, test outcome or
API breakage is inferred. The observations stay in the Personal view.

### Scan scope and limits

The worker uses the existing TypeScript parser on saved JavaScript and TypeScript files including JSX and TSX. It resolves literal relative imports, re-exports, dynamic imports and CommonJS require calls against the analyzed files. These are syntactic links. Aliases, package resolution, runtime calls and inferred service relationships are outside this view. Unresolved relative imports remain visible. The scan executes no workspace code and uploads no sources.

The existing Quick Open listing is bounded to 20,001 entries. The scanner skips hidden paths, symlinks, generated directories, declarations and minified files. It attempts up to 600 candidate files, with a 384 KiB per-file limit, 12 MiB total input budget and a 60 second timeout. Coverage is relative to the returned listing. For partial scans, enter a path fragment and select **Rescan** to prioritize matching paths. The query never becomes a filesystem path. Changes on disk need a rescan. Switching workspace or leaving Personal discards the in-memory analysis. SSH, paired runtimes and UNC paths do not fall back to local reads.

Where **Project execution** is available below the map, **Draft architecture analysis** fills the Codex task field with a read-only analysis request. Clear an existing custom draft before using the template. The same workspace selection, binding, account and execution confirmations as [personal execution](personal-project-execution.md) apply. Drafting alone makes no model call. AI output does not populate the dependency graph or task state.

`ProjectMapPage` accepts a read-only `ProjectStateSnapshot`, optional existing historical `ChangeImpactSignal[]`, loading/error state and optional expected `projectId`. A snapshot for a different expected project or containing foreign-project tasks is rejected. The caller remains responsible for authorization: matching IDs alone does not establish access rights.

- Overview uses the engine summary: total, started, completed, unknown, tasks with failed runs, tasks with failed tests and tasks with pending review observations. The last three count **tasks**, not individual observations or business risk.
- Task list shows lifecycle, associated run count, requested/completed reviews, test observations and latest supported observation time. Detail shows run IDs/status/agent IDs and run evidence, changed files, passed/failed/skipped tests, requested/completed reviews and supporting evidence IDs.
- Unknown lifecycle, no supported run/test/review/evidence observation and unavailable source are distinct. Started/completed follow the latest supported lifecycle observation. Started does not establish current online presence.
- Project Map composes the independently validated #52-B `ChangeImpactSection` **once** in the task detail pane when supported overlap candidates exist; the previous inline markup is removed. It shows historical `potential_file_overlap` candidates, affected paths and each participant's **independent CHANGED-edge evidence**. A candidate is not a verified conflict, dependency or active-work assertion.
- Unknown owner, blockers, modules, dependencies and next action stay unavailable. `started` is an event observation, not proof of live agent activity.
- Project mismatch candidates are excluded; selection keys scope project and task. Selection survives snapshot refresh when the task remains present; otherwise it falls back to the first task. Desktop view changes remount selection; task selection is not persisted to disk. Evidence IDs are inert references, not commands or automatically fetched URLs.
- Loading/error/empty/unavailable states. When no snapshot is supplied, the page clearly states that no authorized project-state source is connected, rather than showing fabricated demo activity.

## Personal task snapshot availability

The normal desktop launch supplies no approved event replay or team stream to the Personal snapshot reader. Project Pulse and Review Queue demo defaults cannot supply live project truth.

`OfflineProjectMapPage` can accept a Main-approved snapshot and invalidates it on retirement. An empty snapshot contains no observed tasks. Unavailable means there is no connected authorized source. Neither a local scan nor a Git cache entry establishes task authority. Loading and error states hide prior task details.

The next source adapter must specify:

1. Mapping desktop project/workspace and execution-host identity to event `projectId`, including folder and SSH workspaces.
2. Authorization before ingestion, replay, snapshot delivery and evidence lookup.
3. Project-switch invalidation and rejection of late responses from the previous project/host.
4. Loading/failure/unavailable/empty states, and storage/subscription/reconnect/freshness only when implemented and tested separately.

No DevelopmentEvent, Activity Graph or Project State Engine contract changes are needed. The new active-view value is accepted by desktop persistence and the UI schema; older UI RPC peers omit unsupported optional values via existing `tolerateUnknownValues` behavior. #52-B reusable presentation is composed in the separate #117 integration slice after #115's domain/presentation review, preserving project authorization/scope checks; it does not establish dependency, verified conflict or concurrency. Do not claim a live source or audited dismiss/ack from a rendered static component.

## Testing and review

Component tests cover overview values, detailed/missing observations, loading/error/empty/unavailable, native keyboard selection, snapshot refresh, stale/mixed-project rejection and foreign overlap rejection. Navigation tests cover sidebar action, Back, restoration, mounted Agent Sessions and project/host selection reset. Existing Pulse/Review and persistence tests are regression gates.

Run focused Vitest, TypeScript, changed-code quality, localization, forbidden-endpoint scan, Corporate build and fresh PR CI before marking ready. Rendered checks must use background/headless CDP without desktop activation. Report native test-wrapper failures or unavailable Electron validation separately: renderer tests cannot prove native runtime behavior.

Do **not** claim a connected live Project Map, complete #51, or close #112 from this presentation-only draft.
