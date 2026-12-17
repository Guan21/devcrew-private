# LAN Team in DevCrew Personal Desktop

Open **Project Map → Team** in a packaged Personal desktop on a trusted
private IPv4 network. The map starts in [Personal mode](personal-and-team-modes.md).
The LAN view is separate from local repositories, folder contents, remote
sessions and agent execution. Corporate and serve mode have no LAN Team entry.

## First connection

1. On one computer enter a team name and choose its local network address.
   When several addresses are available, select the Wi-Fi or Ethernet adapter
   shared with the other devices. A missing address requires a new selection.
   Check the IP in the native confirmation after selecting **Create team**. Leave
   DevCrew running on this computer while others use the shared Map.
2. Select **Create invite**, then **Copy invite**. Transfer the whole code to
   one intended recipient through a private channel. It contains a host public
   key, endpoint and one-time secret. A replacement invalidates the previous
   unused code. Invitations expire in five minutes.
3. On the other computer, optionally select **Scan LAN** and select the
   matching team. Enter a device name, paste the code and request access.
   Discovery alone cannot authorize a connection. A pasted invitation also
   works without multicast when direct connectivity is available.
4. Compare the device ID shown on the joining computer with the host's pending
   request. Approve only the expected device and choose its role. Requests
   expire after at most two minutes. Rejected or expired requests need a new
   invitation.

The host can approve up to 32 devices and change or revoke their roles. Host
and member devices have independent identities. A device name is a display
label, not proof of a person's identity.

## Switch between team projects

Each team has a separate shared project. Its membership and journal belong to
the team, independently of the local checkout. Changing the repo, folder or
worktree returns the map to Personal, drops drafts and retires old status
reads. It does not send local paths, select a team or end an approved
connection. To use another project:

Check the team ID when names match. Pause, resume and forget actions from
the desktop carry the displayed team ID. Main rejects a stale selection.

1. Choose **Pause network**, including after a failed reconnect. Pausing a
   host temporarily disconnects its members.
2. Choose **Save and switch** and confirm the team ID. The saved team stays
   offline. Create or join another team, or select a saved one by name and ID.
3. Confirm the selection, then choose **Reconnect** separately. Membership
   and permissions are checked again before shared history is visible.

This desktop profile holds up to four team pairings, one active at a time.
Parked pairings use the same protected local identity storage. Never share
that file. To remove a saved pairing, select it and use **Forget connection**.
When downgrading, first remove extra pairings if appropriate. Older clients
cannot open a profile containing a saved team list. Forgetting a hosted
team abandons access to that team's journal. Preserve the original profile
before changing versions.

Keep the host profile on a private local disk. On SQLite 3.51.3 and later,
new team journals use write-ahead logging (WAL) with full synchronization.
Existing journals retain their original mode. To back up a profile, close
all applications using it and preserve the entire directory, including any
remaining `-wal` and `-shm` files. Never share a live journal over a network
drive or copy the database file alone.

## Collaboration

| Role | Actions |
| --- | --- |
| Host | Manage participants, report progress and request reviews |
| Member | Report a task as started or completed |
| Tech lead | Report progress and request a review of an observed task |
| Reviewer | Complete another device's pending review |

The host stores one team-specific journal. All approved devices can read that
team's manual task and review observations, including earlier history.
Use short, non-sensitive task IDs. File contents, chats, credentials and
terminal access stay outside this channel. A manual report
does not establish that an agent ran a command or completed a task.

The host records the local host device, affected device, project, role and
time for LAN grants and removals. A reconnect with an unchanged role does
not repeat the grant. The encrypted roster and the SQLite audit use separate
storage. The audit identifies devices, not verified company accounts.

A lost connection clears the visible team projection. An approved client
tries to reconnect to its pinned host and rebuilds from the journal. A write
interrupted before its reply has an unknown outcome. Check the recovered
Map before submitting another update. If the reply is lost, a warning stays
visible on that project's page until dismissed or the team changes. A
reconnecting client waits for all pending pages before showing the Map.
Incomplete sequences, inconsistent actors or duplicate committed event IDs
are rejected. Preserve the journal if it cannot be opened. No automatic
repair is attempted. There is no offline write queue.

### Check device access on the host

In **Team** on the hosting computer, open **Members** to see the current
role and the last successful device authentication. This timestamp comes
from the host clock. A status poll does not refresh it. **Online** indicates
a current connection. A device can have an earlier authentication time
while offline. A blocked project grant cannot be restored by editing another
device or restarting a host with an old pairing.

Expand **Access history** for the latest 20 LAN role assignments and removals
issued by this host in the current team project. Entries include the affected
device, host device and local time. Removing a device leaves its history in
the host journal. Selecting a different team switches journals. Connected
members do not receive this history or other devices' authentication times.

These records cover LAN host decisions. Separate project administrator actions
remain in the underlying access audit. A project-managed role can only be
changed by its project authority. A saved host whose grant has been disabled,
revoked or downgraded must regain active tech-lead access before resuming.
The pairing file alone cannot recreate a missing host authorization.

## Share activity and check for overlap

Both devices and the host need live collaboration support. Older clients
can still use the existing journal and review operations. A host, tech lead
or member can share. Reviewers can see live updates and receive handoffs.

1. Start or select an existing LAN task. To share a local agent's state,
   open the local worktree's Harness report first. The step must have a
   dispatch and a matching live coordinator session. Imported receipts
   and plain terminal sessions cannot supply the status.
2. In **Team**, choose **Share activity**, a team task and a progress source.
   Manual mode needs at least one explicitly selected changed file. A live
   Codex or Claude step can share its status without paths. Folder and
   remote workspaces cannot publish local Git or Harness observations.
3. Choose up to eight eligible relative paths from the local Git cache.
   Check the exact paths, team ID and task in the native prompt. Names
   themselves can reveal private information. No file contents are sent.
4. Leave Team open. A device shares one task at a time. The renderer reads
   the chosen step and renews its observation every 15 seconds. An unchanged
   renewal does not trigger a team broadcast. Changes are device reports,
   never proof that code ran, tests passed or the shared task is complete.
5. **Potential file overlap** appears when different devices share the
   same exact relative path. Compare your repository and branches before
   merging. This check cannot detect line conflicts or track unselected files.

Select **Stop sharing** or leave Team to withdraw. A missing source, changed
workspace or lost grant stops renewal. The host expires missing renewals after
45 seconds and caps a grant at 30 minutes. Reconnecting requires a new grant.
Pausing the network or disconnecting clears temporary updates. Existing
enrollment and journal records have independent lifetimes.

### Review a file overlap

An overlap tells you that different devices reported the same relative
path. It identifies the reporting devices and their selected tasks. It does
not establish ownership, a dependency or a Git conflict.

On the host, choose **Acknowledge** or **Dismiss as false positive** and
confirm the warning, path and decision. Open **Reviewed overlaps** to
reopen it. Other compatible devices see the host's decision. Nothing here
locks a file or blocks a task.

The host checks that the warning, team, session, participants and revision
are still current. An ordinary status change keeps the decision. Stopping
and sharing again creates a new warning, even if the path is unchanged.
The host's **Overlap history** shows its most recent 20 decisions after
the live warning disappears or the host restarts. The local SQLite audit
keeps the warning ID, revisions, action, task IDs, operating device and
time. The shared file path and file contents are omitted. Use a non-sensitive
team task ID.

Clients negotiate live v2 support before exchanging review states. A peer
that only supports live v1 can still show its own read-only overlap hints.
The host's audit history never travels over the LAN.

## Assign or claim a task

Open **Project Map → Team → Task ownership** after reporting a task.
The owner is a paired device ID. A device label does not verify a person's
identity. Assignment leaves task progress, execution rights and the agent's
local workspace unchanged.

- On the host, choose **Assign or transfer**, select an existing task and
  an eligible device, and confirm the task, device and revision. The host
  can also **Unassign** a task.
- Members and tech leads can **Claim a task** that has no owner and
  **Release task** for their own device. They cannot take an assigned task
  or transfer it to another device. Reviewers can view assignments.
- The host stores up to 64 current assignments per project, one per task.
  Other live v4 devices receive the current assignments. Only the host
  sees **Ownership history**, with the latest 20 changes. Each change has
  a revision, time, task, previous and new owner, and operator for manual
  changes. Duplicate retries of the last identical request do not create
  another record.
- Going offline leaves valid assignments in place. Changing membership
  or a project-role grant retires affected assignments. Rejoining or
  restoring a role does not reclaim them. A disconnected device clears
  the shared view and sees current assignments after replay. If a reply
  is lost, check the latest assignment before trying again.
- Older live v1–v3 devices keep their previous features. They cannot see
  assignments or receive owner-specific reminders. Check client versions
  before relying on a reminder for a handoff.

### Prerequisite updates for my tasks

For example, if B-CLIENT depends on A-API and this device owns B-CLIENT,
the Team page highlights the latest A-API task or review report among the
last 48 team events. Expand **Update details** for the reporting device and
event ID. Reports must match the prerequisite's project and evidence.
This is the latest known report, which can predate the assignment. If no
recent report matches, check the dependency status and task history.

**Mark seen** applies to the current view on this device. A newer report
appears unread. Transferring the task moves the reminder to the new owner.
These reminders appear inside Team only. They do not inspect private work,
send OS notifications, acknowledge a file overlap or complete a task.

## Link team tasks

On the host, open **Project Map → Team → Task dependencies** after reporting
at least two team tasks. Choose **New dependency**. Select the dependent
task first and its prerequisite second. For example, if the client needs
the API, choose the client task first. Select **Link tasks** and check the
team, direction and revision in the native confirmation. To undo a link,
choose **Remove dependency** and confirm.

- All connected live v3 participants see the current links. The status
  follows each prerequisite's reported lifecycle. An unknown or pending
  prerequisite does not block work. Completing a prerequisite does not
  complete or schedule another task.
- Only the hosting device can change links. The host rejects missing tasks,
  self-links, duplicate edges, cycles and obsolete revisions or sessions.
  There can be up to 64 active links per project. A retry of the latest
  identical decision at the same revision is idempotent.
- **Dependency history** shows the host's latest 20 changes, including
  task IDs, revision, action, device and time. Use non-sensitive task IDs.
  The host saves changes and current links together in the project journal.
  These records contain no file contents or chat. They do not add a task,
  review, or execution event to the task counts.
- While disconnected the shared view clears. Links return with the task
  evidence after reconnecting. A client that negotiates live v1 or v2 keeps
  its previous features and cannot display these links. The absence of this
  section on an older device does not establish that a task has no dependencies.

## Hand off an existing task

Choose **New handoff**, the task, an online device, Codex or Claude Code and
a request to review, test or continue. Compare the device ID with the intended
recipient and check the native prompt. The host reads up to four existing
evidence IDs for the task. It forwards a temporary card to that device only.
The host can read the card. There is no offline delivery queue or read receipt.

The recipient can dismiss the card or **Copy for** the selected agent. Inspect
the data before pasting it. Copying never launches an agent or grants tool
access. Compatible IDs produce a manual Context v1 document. Other labels,
including spaces or non-ASCII task names, use a plain JSON summary. Each inbox
is limited to eight cards. A card expires after 15 minutes or when either
device disconnects. Clipboard copies can outlive the card.

## Lifecycle and network limits

- Switching to Personal keeps the connection active. **Pause network** retains
  enrollment and stops automatic reconnect. Use **Reconnect** to resume.
  **Forget connection** removes the saved association from that profile.
  On a host this abandons the team. Its journal stays on disk and a newly
  created team receives a different ID. A departing member should also ask
  the host to revoke their device.
- A new profile does not open a listener or create an identity automatically.
  After explicit signup the app can restore the saved binding on launch.
  Key material and pairing state use Electron safe storage. The team SQLite
  journal resides in the host's profile and is not encrypted by this feature.
- Discovery uses a short UDP multicast query on port 48473. The host responds
  with its name, identifier, public key and port. Connections use an encrypted
  WebSocket protocol bound to a selected local address and a host public key.
  The device proves possession of its registered Ed25519 key on each login.
  There is no shared blockchain, consensus service or public rendezvous.
- Both machines need a direct route on the same private IPv4 subnet. Guest
  isolation, blocked multicast, conflicting routes or changed addresses can
  interrupt setup. There is no automatic firewall configuration, internet
  relay, host migration or public-network fallback. The saved host address
  and port must remain reachable. If the address changes, restore that address
  before resuming the original team.
- The pairing protocol uses the repository's NaCl primitives with fresh
  client keys and separate ordered traffic keys. It has no independent
  security sign-off or guarantee of forward secrecy after host key loss.
  Enterprise identity, audit service delivery and release approval remain
  separate gates.
