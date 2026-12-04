# Native Run admission prerequisite

Goal: connect existing verified native caller identity to successful Run admission,
without claiming Project/root ownership or trusted Task/Agent execution.

The independent review found host-owned terminal launch authority, but no authorized
DevCrew Project/root producer. Reusing catalog/path/manual association as authority
is rejected. Implement a volatile, bounded Main registry under the existing fixed
Personal candidate gate. Record only after the existing Run transaction commits and
the original caller verifier succeeds. Compare current authority and binding on every
read. A random admission epoch is a local freshness token, never an ownership epoch.
No admission survives restart; no recovery checks or permissions are relaxed.

- [ ] Add regression tests for opt-in, genuine RPC/SQLite lifecycle integration,
      absent/foreign native authority, expiry, duplicate admission, rebind, replacement,
      exit/token retirement, disposal, failure cleanup and delayed consumer results.
- [ ] Add registry and post-commit hooks to native runCreate/runUse. Keep optional
      observation failure isolated from committed Run behavior. Do not persist credentials.
- [ ] Wire the existing gated Main assignment controller to an unavailable-only
      execution identity diagnostic. Confirmation must bind revision AND Run identity
      AND Run incarnation; stale confirmation requires reconfirmation.
- [ ] Run focused tests, affected typechecks, changed-file quality/format and scanner.
      Retain red/failure logs on E:. Do not repeat unrelated unchanged acceptance suites.
- [ ] Commit locally using Lore trailers; publish sanitized evidence and full blob
      manifest to #25. Do not update remote references or create a PR.

Trusted Project/Run/Task/Agent identity stays unavailable. Native Windows product UI,
native dialogs, installed app and restart recovery are NOT EXERCISED: no electron
skill or authorized isolated display is available; do not launch visible windows or
access the frozen VM. Named schema/retention and Main/privacy/security approvals
remain independent gates. No schema changes are planned in this increment.

Hook follow-up: the original full-file lint caught the controller's 300-line limit.
Move its private dependency and selection type contracts to
`assignment-controller-contracts.ts`, preserving runtime behavior and existing
regression coverage. Do not disable or raise the rule. Recheck affected tests/types.
