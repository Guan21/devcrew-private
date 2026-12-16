"""Local checks for the VM controller driver. No network or guest process required."""
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

suite = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))
OWNER, MEMBER = "a" * 24, "b" * 24
TEAM = str(uuid4())
REFS = ["start-b"]


class GuestTopology(unittest.TestCase):
    def test_serializes_only_software_desktop_guests(self):
        cpus = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))["guest_cpus"]
        self.assertEqual(cpus("tcg", True), 1)
        self.assertEqual(cpus("kvm", True), 2)
        self.assertEqual(cpus("tcg", False), 2)


class ExitChecks(unittest.TestCase):
    def test_startup_and_command_keep_only_bounded_exit_observations(self):
        import json
        vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
        raw = {"blocked":"DOM_READY", "rendererExit":"registration-timeout",
               "guest":{"elapsedSeconds":27, "crashSeconds":20, "crashStage":"INPUT",
                        "oomKillDelta":3, "minShmMiB":0, "minAvailableMiB":64, "secret":"hidden"}}
        with self.assertRaises(RuntimeError) as exc:
            vm["check_message"](json.dumps(raw).encode())
        report = {}
        vm["add_guest_diagnostics"](report, exc.exception)
        self.assertEqual(report, {"rendererExit":"registration-timeout", "guest":{
            "elapsedSeconds":27, "crashSeconds":20, "crashStage":"INPUT",
            "oomKillDelta":3, "minShmMiB":0, "minAvailableMiB":64}})
        raw["guest"] = {"elapsedSeconds":99999, "crashStage":["private"], "oomKillDelta":True,
                        "minShmMiB":-1, "minAvailableMiB":41, "crashSeconds":"hidden"}
        raw["rendererExit"] = "hidden"
        with self.assertRaises(RuntimeError) as exc:
            vm["check_message"](json.dumps(raw).encode())
        report = {}
        vm["add_guest_diagnostics"](report, exc.exception)
        self.assertEqual(report, {})

    def test_preserves_only_a_fixed_exit_reason_on_discovery_crash(self):
        import io
        import json
        from types import SimpleNamespace
        for reason in ("oom", "private", None, ["killed"]):
            data = {"blocked": "DISCOVERY_READY", "observation": "RENDERER_CRASH", "rendererExit": reason}
            proc = SimpleNamespace(stdin=io.BytesIO(), stdout=io.BytesIO((json.dumps(data)+"\n").encode()))
            with self.assertRaises(RuntimeError) as error:
                suite["command"](proc, "discover")
            self.assertEqual(error.exception.args, ("DISCOVERY_READY", "RENDERER_CRASH"))
            self.assertEqual(getattr(error.exception, "renderer_exit", None), "oom" if reason == "oom" else None)


class CollaborationChecks(unittest.TestCase):
    def reset_pair(self, bad=None):
        self.live = {side: {"teamId": TEAM, "sessionId": str(uuid4())} for side in (OWNER, MEMBER)}
        self.activity = {}
        self.inbox = {OWNER: [], MEMBER: []}
        self.calls = []
        self.bad = bad
        self.steps = []

    def status(self, side):
        other = MEMBER if side == OWNER else OWNER
        rows = list(self.activity.values())
        if self.bad == "phase" and side == OWNER:
            rows = [{**row, "phase": "running"} for row in rows]
        return {"deviceId": side, "teamId": TEAM, "collaboration": {
            "sessionId": self.live[side]["sessionId"], "peers": [other],
            "activity": rows, "inbox": list(self.inbox[side])}}

    def command(self, side, kind, **fields):
        if kind == "status":
            return self.status(side)
        self.calls.append((side, kind, fields))
        if self.bad == "false_dismiss" and kind == "dismissHandoff" and side == MEMBER:
            self.inbox[side].clear()
            return {"error": "denied"}
        if fields["sessionId"] != self.live[side]["sessionId"]:
            return {"error": "network" if self.bad == "network" else "denied"}
        self.assertEqual(fields["teamId"], TEAM)
        if kind in ("share", "sync"):
            self.assertEqual(UUID(fields["shareId"]).version, 4)
            self.activity[side] = {k: fields[k] for k in ("taskId", "agent", "phase", "paths")}
            self.activity[side]["deviceId"] = side
            if self.bad == "path" and side == MEMBER:
                self.activity[side]["paths"] = ["src/other.ts"]
        elif kind == "unshare":
            del self.activity[side]
        elif kind == "handoff":
            target = fields["recipientId"]
            self.assertNotEqual(target, side)
            item = {k: fields[k] for k in ("taskId", "targetAgent", "intent")}
            item.update(id=str(uuid4()), deviceId=side, createdAt=1,
                        refs=["foreign" if self.bad == "refs" else "start-b"])
            self.inbox[target].append(item)
            if self.bad == "leak":
                self.inbox[side].append(item)
        elif kind == "dismissHandoff":
            self.assertEqual(self.inbox[side][0]["id"], fields["handoffId"])
            self.inbox[side].clear()
        else:
            self.fail(kind)
        return self.status(side)

    def until(self, side, check):
        current = self.status(side)
        suite["require"](check(current))
        return current

    def run_checks(self):
        checks = suite["share_updates"]
        with patch.dict(checks.__globals__, {"command": self.command, "until": self.until}):
            checks(OWNER, MEMBER, self.steps.append, TEAM, OWNER, MEMBER, REFS)
            # Two starts, one completion and a denied review also consume this member's write budget.
            self.assertLessEqual(4 + sum(side == MEMBER for side, _, _ in self.calls), 8)
            before = suite["pair_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER)
            for side, row in self.live.items():
                if self.bad != "old_session" or side != MEMBER:
                    row["sessionId"] = str(uuid4())
            suite["check_stale_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER, before, REFS)

    def test_activity_and_session_controls(self):
        self.reset_pair()
        self.run_checks()
        self.assertEqual(self.steps, list(suite["SHARING_STEPS"]))
        self.assertEqual(self.activity, {})
        self.assertFalse(any(self.inbox.values()))
        for kind in ("handoff", "dismissHandoff"):
            old, fresh = [fields for _, k, fields in self.calls if k == kind][-2:]
            self.assertNotEqual(old.pop("sessionId"), fresh.pop("sessionId"))
            self.assertEqual(old, fresh)

    def test_disconnect_clears_collaboration(self):
        self.assertFalse(suite["cleared"]({"mode": "disconnected", "collaboration": {}}))

    def test_invalid_collaboration_states_fail_closed(self):
        for issue in ("path", "phase", "refs", "leak", "network", "old_session", "false_dismiss"):
            with self.subTest(issue=issue), self.assertRaises(RuntimeError):
                self.reset_pair(issue)
                self.run_checks()


if __name__ == "__main__":
    unittest.main()
