# DevCrew work modes

One engineer can run several agents and finish a project independently.
When engineers work together, each keeps the same personal workspace and
chooses which task updates to share. Team membership grants no authority
to run an agent on another member's computer.

## Where to start

Open **Project Map** in a supported local Personal desktop. It starts in
**Personal**. Select **Team** to coordinate with other engineers on a
trusted LAN. Both modes use the current desktop profile. The selector
changes the view, keeping account, repository and execution permissions
under their existing controls.

| | Personal | Team |
|---|---|---|
| Primary user | One engineer working with their agents | Several engineers, each responsible for their own agents |
| First action | Add a project or open the active workspace | Create a team or request membership with an invite |
| Work shown | Local project map, available run records and individually authorized actions | Team journal, optional live activity and directed task handoffs |
| Who makes decisions | The engineer approves local work and evaluates results | The host manages device roles. Each engineer approves their own publications |
| When the host is unavailable | Personal work remains available subject to its own requirements | The shared view clears. An approved device can reconnect to its pinned host |

The desktop's Personal and Corporate build profiles remain separate.
Corporate, serve mode and SSH project contexts do not gain a LAN entry.
Where the LAN capability is absent the existing project map remains
available without a mode selector.

## Check a Harness run in Personal

Watch the local coordinator in the Harness dialog. Once the desktop can
validate an execution report, choose **Open target in Project Map** to
switch to the matching local checkout. You can also select the target
worktree in the same window and open **Project Map → Personal**. The coordinator can run in
a different checkout.

- **Activity** shows the last observed tasks, agents and review decisions.
- **Progress** counts finished workers and shows the number of repair rounds.
  A request for repairs may remain open even if every worker has finished.
- **View Harness evidence** opens **Task evidence** with the run, task,
  dispatch and available review message IDs and the execution digest.

In **Task evidence**, expand **Agent events** to inspect the first observation
of a running or successful Claude or Codex dispatch. The desktop records
`agent.started` when it first sees the worker running and `agent.completed`
when it observes success. Timestamps are observation times. A worker first
seen after completion has only a completion event. A gap in contact does
not create a failure. A completed worker does not complete the project task
or certify its tests.

For a workflow with repair rounds, a validated reviewer message adds a
`review.completed` event. The event shows the verdict (**Repair requested**
or **Review passed**) and the message ID alongside the task and dispatch.
An initial repair request and a later pass remain separate. Finishing a
review step without a recorded verdict adds no review event.

The window retains up to 48 of these DevelopmentEvent v1 records for the
current execution on each retained target. Repeated polls and reconnection
to the same dispatch reuse its recorded observations. Changing the run,
workflow, parallelism or execution digest starts a separate history. These
events use a local execution scope, with the dispatch ID as the session ID.
They are not published to the Team journal or included in saved reports.

Check the snapshot time. Closing the dialog stops observation. The window
keeps one snapshot per target for up to 12 recently observed local
worktrees. Reloading the window clears them. Save a report in Harness for
longer retention. Opening a saved report cannot replace a coordinator
observation.

The map does not start work, verify tests, infer who edited a file or mark
the project accepted. File-filtered views omit Harness snapshots. Team
can share an approved step's status and explicitly selected relative paths
while the Team page is open. Full Harness snapshots, source files and
execution controls stay local. See [sharing and handoffs](lan-team.md#share-activity-and-check-for-overlap).

## Two workflows

**Working independently.** Open a workspace and use separate agent sessions
for implementation, tests and review. Return to Personal to examine the
available records. No LAN team, team account or coordinator is required.
Agent execution still requires the relevant local configuration and approvals.
An unavailable source stays unavailable.

**Working with teammates.** Alice works on the API in her workspace. Bob
works on the client in his. They agree on the non-sensitive task ID
`api-42`. Alice manually reports progress. A host or tech lead requests
review. Bob, with the reviewer role, completes the review. The two engineers
share code separately through their regular source-control workflow.
The task record alone cannot attest that an agent ran, that a test passed
or that a pull request was approved.

## Switching and privacy

- Moving keyboard focus to Team leaves Personal active. Click or press
  Enter or Space to switch. Entering Team reads status. Scanning, joining,
  hosting, changing membership and publishing each retain native confirmation.
- The ordinary terminal workbench stays mounted across map visits. Leaving
  the native execution panel retires its temporary operation and grant.
  Return to Personal and request fresh authorization when needed.
- Returning to Personal drops the Team view, unsent drafts and invitation
  text, stops page polling and ignores late responses. A view change cannot
  undo an operation already sent to Main.
- Previously approved networking can continue in the background and resume
  on launch. Use **Pause network** in Team to suspend it. **Forget connection**
  removes the local binding. The host must revoke a device to remove its access.
- Reopening the map or changing the selected project or execution host starts
  a fresh view. The team belongs to the profile. Selecting a repository never
  links it to the team or shares its files.
- Agent prompts, transcripts, credentials, file contents, terminal access
  and local execution grants stay outside LAN updates. A task ID and device
  name are visible to others. Keep both free of private details.

## Architecture and next steps

Keep model calls, builds and tests on each engineer's chosen execution host.
The team host verifies devices, checks roles, orders accepted events and
serves a shared journal. Each client renders its own map. One host going
offline interrupts shared updates. See the [LAN operating guide](lan-team.md)
and [personal execution boundaries](personal-project-execution.md).

The following are product directions for later work.

1. **Personal first.** Group the engineer's own agents by goal and show
   pending decisions, failed checks and evidence behind a result. Start
   with an end-to-end solo task that requires no team setup.
2. **Engineer-led collaboration.** Add named human ownership separately
   from device identity. Preview any proposed handoff, require a recipient
   and scope, and let the recipient choose their own execution environment.
   Keep automatic assignment and remote execution disabled by default.
3. **Measured scaling.** Measure host CPU, memory, journal growth, sync delay
   and reconnect traffic with 5, 10, 20 and 32 devices. Decide on incremental
   replay, backup and host transfer from measurements and recovery requirements.
   The current device limit is a policy bound, not a tested capacity.

## Verification

Check that a fresh profile can work alone, focus does not join or scan,
and only explicit entry starts Team status polling. Exercise a return with
an unfinished invitation, a late response, a project change and an SSH
switch. Confirm the ordinary terminal remains mounted, personal data never
appears in Team and shared snapshots disappear from Personal.

Record installed UI, two-device collaboration and release evidence separately.
The [release quality gates](release-quality-gates.md) still apply.
