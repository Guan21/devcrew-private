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

## Collaboration

| Role | Actions |
| --- | --- |
| Host | Manage participants, report progress and request reviews |
| Member | Report a task as started or completed |
| Tech lead | Report progress and request a review of an observed task |
| Reviewer | Complete another device's pending review |

The host stores one team-specific journal. All approved devices can read that
team's manual task and review observations, including earlier history.
Use short, non-sensitive task IDs. Files, chats, repository contents,
credentials and terminal access are outside this channel. A manual report
does not establish that an agent ran a command or completed a task.

A lost connection clears the visible team projection. An approved client
tries to reconnect to its pinned host and rebuilds from the journal. A write
interrupted before its reply has an unknown outcome. Check the recovered
Map before submitting another update. There is no offline write queue.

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
