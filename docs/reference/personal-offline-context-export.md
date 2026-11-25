# Personal offline task Context export

Owner-authorized local pilot, 2026-11-25. The Owner explicitly accepted the local
C1 source without requiring PR #144 to merge and delegated the offline input
choice. This is direct Owner authorization, not an independent Main/IPC or
security review. It does not authorize live Source, Corporate, network access,
Worker controls, remote refs, Actions, or deployment.

In an installed Personal desktop, **View → Export Offline Task Context...** opens
a native file picker. Select a JSON array of DevelopmentEvent v1 records for one
registered local Project containing one to eight Tasks. Main limits the file to
1 MiB, rejects redirected/nonlocal paths and mixed Projects, reads a stable file
handle, pins its SHA-256, validates the graph and matches the Project against the
Main catalog and local host setup. Folder projects are supported only with the
same explicit registered local setup; folder IDs alone grant nothing.

The native task chooser and exact JSON preview require explicit consent. The
grant lasts only for this operation, at most fifteen minutes. Main revokes on
navigation, renderer loss, window closure, catalog mutation, replacement export,
or **View → Revoke Context Export**. There is no new renderer-supplied authority
or generic RPC route. Development and Corporate documents are refused by Main;
paired, remote, SSH and WSL project mappings are refused.

Imported activity remains manual/unverified. Project State stays unavailable.
The candidate includes only the selected Task's cited files and evidence refs;
it never claims Task completion or native execution. Synthetic QA input must be
identified as such in acceptance evidence; it is not a production source.

The save picker is followed by a destination confirmation warning that workspace
exports may enter Git or be shared. Existing files are not overwritten. Main
checks the parent directory identity around confirmation and immediately before
publication. Bounded temporary-file write, fsync, final grant/path validation and
hard-link publication execute synchronously; cleanup removes staging files.
The path checks are defense in depth, not a platform-wide guarantee against a
privileged local actor racing filesystem name resolution. Do not broaden this
pilot to adversarial shared directories or remote filesystems without review.

Unit tests exercise consent ordering, cancellation, expiry, revocation, scope,
Corporate and remote denial, and changed destination cleanup. Installed QA must
use the normal menu, native file dialogs, exact candidate package hashes, and
separate PASS/FAIL/BLOCKED results. Unit results do not replace installed QA.
