"""Local checks for the VM controller driver. No network or guest process required."""
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch, Mock
from uuid import UUID, uuid4

suite = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))
OWNER, MEMBER = "a" * 24, "b" * 24
TEAM = str(uuid4())
REFS = ["start-b"]


class GuestTopology(unittest.TestCase):
    def test_kvm_api_preflight_closes_device_and_reports_only_categories(self):
        probe = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))["kvm_status"]
        ioctl = Mock()
        with patch.dict("sys.modules", {"fcntl": Mock(ioctl=ioctl)}), \
                patch("os.open", return_value=7) as opened, patch("os.close") as close, \
                patch("os.fstat") as fstat:
            for error, status in ((FileNotFoundError(), "NO_DEVICE"), (PermissionError(), "NO_ACCESS"),
                                  (OSError("private"), "OPEN_FAILED")):
                opened.side_effect = error
                self.assertEqual(probe(), status)
            close.assert_not_called()
            opened.side_effect = None
            fstat.return_value.st_mode = 0o100644
            self.assertEqual(probe(), "NOT_CHAR_DEVICE")
            ioctl.assert_not_called()
            fstat.return_value.st_mode = 0o20660
            ioctl.side_effect = [OSError("private"), 11, 12]
            for status in ("IOCTL_FAILED", "API_MISMATCH", "READY"):
                self.assertEqual(probe(), status)
                ioctl.assert_called_with(7, 0xAE00)
            self.assertEqual(close.call_count, 4)
            close.assert_called_with(7)

    def test_required_kvm_never_falls_back_after_probe(self):
        vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
        select = vm["select_accelerator"]
        with patch("os.access", return_value=False), \
                patch.dict(select.__globals__, {"kvm_status": Mock(side_effect=["READY", "NO_ACCESS"])}):
            self.assertEqual(select(False), ("tcg", None))
            self.assertEqual(select(True), ("kvm", None))
            self.assertEqual(select(True), (None, "KVM_NO_ACCESS"))
        with patch("os.access", return_value=True):
            self.assertEqual(select(False), ("kvm", None))

    def test_preflight_and_device_loss_stop_before_install_reads_and_launch(self):
        vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
        main = vm["main"]
        probe = Mock(side_effect=["READY", "NO_DEVICE", "NO_ACCESS"])
        with patch.dict("os.environ", {"VM_MODE":"desktop", "RUNNER_TEMP":".", "QA_TCG_SINGLE":"false"}), \
                patch("os.geteuid", create=True, return_value=1001), patch("sys.argv", ["vm", "--check-kvm"]) as args, \
                patch.dict(vm["suite"], guard=lambda: (None, {})), patch("builtins.print"), \
                patch.dict(main.__globals__, kvm_status=probe), patch.object(Path, "open") as opened, \
                patch("json.dump") as write, patch("subprocess.Popen") as launch:
            self.assertEqual(main(), 0)
            opened.assert_not_called()
            for flag, expected in [("--check-kvm", "KVM_NO_DEVICE"), ("--require-kvm", "KVM_NO_ACCESS"),
                                   ("--require-kvm", "KVM_CONFLICTING_OPTIONS")]:
                args[1] = flag
                with patch.dict("os.environ", QA_TCG_SINGLE="true" if expected.endswith("OPTIONS") else "false"):
                    self.assertEqual(main(), 1)
                opened.assert_called_once_with("x", encoding="utf-8")
                opened.reset_mock()
                self.assertEqual(write.call_args.args[0], {"status":"BLOCKED", "errorCategory":expected,
                    "checks":{}, "accelerator":"NOT_RUN", "kvmRequired":True, "preflight":flag == "--check-kvm"})
            launch.assert_not_called()

    def test_scheduling_experiment_preserves_two_guest_cpus_and_the_default(self):
        vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
        acceleration = vm["guest_acceleration"]
        with patch.dict("os.environ", {"QA_TCG_SINGLE": "true"}):
            self.assertEqual(acceleration("tcg", True), "tcg,thread=single")
            self.assertEqual(acceleration("tcg", False), "tcg")
            self.assertEqual(acceleration("kvm", True), "kvm")
            self.assertEqual(vm["guest_cpus"]("tcg", True), 2)
            self.assertEqual(vm["guest_model"]("tcg", True), "Nehalem")
        with patch.dict("os.environ", {"QA_TCG_SINGLE": "false"}):
            self.assertEqual(acceleration("tcg", True), "tcg")

    def test_guest_model_and_diagnostics(self):
        vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
        model = vm["guest_model"]
        self.assertEqual(model("tcg", True), "Nehalem")
        self.assertEqual(model("kvm", True), "host")
        self.assertEqual(model("tcg", False), "max")
        for value in ("SIGILL", "SIGTRAP", "SIGBUS", "private", 23):
            error = RuntimeError("probe")
            error.guest = {"exitSignature": value}
            report = {}
            vm["add_guest_diagnostics"](report, error)
            self.assertEqual(report.get("guest", {}).get("exitSignature"),
                             value if value in ("SIGILL", "SIGTRAP", "SIGBUS") else None)

    def test_two_cpus_per_guest_in_the_desktop_comparison(self):
        cpus = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))["guest_cpus"]
        self.assertEqual(cpus("tcg", True), 2)
        self.assertEqual(cpus("kvm", True), 2)
        self.assertEqual(cpus("tcg", False), 2)


class PollChecks(unittest.TestCase):
    def test_bounded_timeout_does_not_leak_labels_or_project_ids(self):
        from types import SimpleNamespace
        poll = suite["until"]
        clock = SimpleNamespace(monotonic=Mock(side_effect=[0, 0, 12]), sleep=lambda _: None)
        with patch.dict(poll.__globals__, {"time": clock, "command": lambda *a, **kw: {
                "mode":"reconnecting", "error":"network", "role":"private", "teamId":"private"}}):
            with self.assertRaises(TimeoutError) as raised:
                poll(SimpleNamespace(desktop_side="CLIENT"), lambda s: False, connection=True)
        self.assertEqual(raised.exception.poll, {"side":"CLIENT", "samples":1, "mode":"reconnecting", "error":"network"})

class AccessChecks(unittest.TestCase):
    def row(self, seq, role):
        return {"sequence": seq, "recordedAt": 1000 + seq,
                "deviceId": MEMBER, "operatorId": OWNER, "role": role}

    def state(self, entries):
        return {"mode": "hosting", "role": "host", "deviceId": OWNER, "snapshot": {"projectId": "q"},
                "accessHistory": {"entries": entries, "hasMore": False, "projectId": "q"}}

    def test_rejects_even_nested_client_metadata_and_disconnected_history(self):
        for leaked in ({"accessHistory": {}}, {"members": [{"lastSeenAt": 123}]},
                       {"snapshot": {"accessHistory": None}}):
            with self.assertRaises(RuntimeError):
                suite["checked_reply"]({"mode": "connected", **leaked})
        self.assertFalse(suite["cleared"]({"mode": "idle", "accessHistory": {}}))

    def test_reconnect_preserves_grants_and_revocation_keeps_the_full_history(self):
        history = suite["access_history"]
        old = self.row(4, "member")
        role = self.row(8, "reviewer")
        revoked = self.row(12, None)
        def check(entries, roles, prior=None):
            return history(self.state(entries), "q", OWNER, MEMBER, roles, prior)
        granted = check([old], ["member"])
        updated = check([role, old], ["reviewer", "member"], granted)
        self.assertEqual(check(updated, ["reviewer", "member"], updated), updated)
        expected = [revoked, role, old]
        self.assertEqual(check(expected, [None, "reviewer", "member"], updated), expected)
        for bad in ([role, old, old], [old, role], [role, dict(old, recordedAt=50)],
                    [dict(role, sequence=4), old], [dict(role, recordedAt=True), old],
                    [dict(role, operatorId=MEMBER), old], [dict(role, deviceId=OWNER), old],
                    [dict(role, unrelated="unexpected"), old]):
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):
                check(bad, ["reviewer", "member"], updated)
        for patch in ({"projectId": "foreign"}, {"hasMore": True}, {"secret": True}):
            state = self.state([])
            state["accessHistory"].update(patch)
            with self.assertRaises(RuntimeError):
                history(state, "q", OWNER, MEMBER, [])

    def test_member_requires_positive_authentication_time_and_exact_identity(self):
        member = {"id":MEMBER, "name":suite["DEVICE"], "role":"reviewer", "online":True, "lastSeenAt":1000}
        check = suite["authenticated_member"]
        self.assertTrue(check({"members":[member]}, MEMBER, "reviewer"))
        for patch in ({"id":OWNER}, {"name":"unknown"}, {"role":"member"}, {"online":False},
                      {"lastSeenAt":None}, {"lastSeenAt":0}, {"lastSeenAt":True}, {"extra":1}):
            self.assertFalse(check({"members":[dict(member, **patch)]}, MEMBER, "reviewer"))


class DesktopTransportChecks(unittest.TestCase):
    @staticmethod
    def frames(value, seq=1):
        import base64, hashlib, json
        raw = json.dumps(value, ensure_ascii=False).encode()
        digest = hashlib.sha256(raw).hexdigest()
        return [f"DC1 {seq} {i} {len(raw)} {digest} ".encode() + base64.b64encode(raw[n:n+288]) + b"\n"
                for i, n in enumerate(range(0, len(raw), 288))]

    @staticmethod
    def proc(frames):
        import io
        from types import SimpleNamespace
        return SimpleNamespace(desktop_side="CLIENT", stdout=io.BytesIO(b"".join(frames)), stdin=io.BytesIO())

    def test_large_utf8_and_restart(self):
        state = {"data": "任"*1600}
        frames = self.frames(state)
        proc = self.proc(frames+self.frames({"restarted":True}, 2))
        self.assertEqual(suite["desktop_reply"](proc,"status"),state)
        self.assertEqual(suite["desktop_reply"](proc,"restart"),{"restarted":True})
        self.assertEqual(proc.stdin.getvalue().count(b"ACK "),len(frames)-1)

    def test_reject_bad_frames_without_raw_data(self):
        frames = self.frames({"data":"private"*600})
        for lines, reason in (
                ([b"private\n"], "NOISE"), ([b"ERROR:probe\n"], "PROBE"),
                ([frames[0][:100]+b"ERROR:probe\n"], "PROBE"),
                ([frames[0][:-1]], "TRUNCATED"), ([b"x"*513], "OVERSIZE"),
                ([frames[0],frames[2]], "ORDER"), ([frames[0],frames[0]], "ORDER"),
                ([frames[0]], "EOF"), ([frames[0].replace(b" 1 0 ", b" 9 0 ")], "ORDER"),
                ([frames[0][:-5]+b"AAAA\n",*frames[1:]], "DIGEST")):
            with self.assertRaises(RuntimeError) as caught:
                suite["desktop_reply"](self.proc(lines),"publish")
            self.assertEqual(caught.exception.args,("WIRE_"+reason,))
            self.assertEqual(caught.exception.wire, {"side":"CLIENT","command":"publish"})
            self.assertNotIn("private",str(caught.exception))

    def test_diagnostic_categories_and_control_channel(self):
        import base64, hashlib
        def malformed(data):
            return (f"DC1 1 0 {len(data)} {hashlib.sha256(data).hexdigest()} ".encode() +
                    base64.b64encode(data) + b"\n")
        for frame, reason in (
                (malformed(b"{"), "JSON"), (malformed(b"[]"), "JSON"),
                (malformed(b"\xff"), "JSON"), (malformed(b"{}").replace(b" 2 ", b" 3 "), "SIZE"),
                (malformed(b"{}").replace(b" 2 ", b" 999999 "), "SIZE"),
                (malformed(b"{}").replace(b"e30=", b"A==="), "ENCODING")):
            with self.assertRaises(RuntimeError) as ex:
                suite["command"](self.proc([frame]), "private")
            self.assertEqual(ex.exception.args, ("WIRE_"+reason,))
            self.assertEqual(ex.exception.wire["command"], "other")
        old = self.proc([b'{"mode":"idle"}\n'])
        del old.desktop_side
        self.assertEqual(suite["command"](old, "status"), {"mode":"idle"})

    def test_blocked_replies_retain_observations(self):
        message = {"blocked":"DISCOVERY_READY","rendererExit":"oom","guest":{"oomKillDelta":1}}
        with self.assertRaises(RuntimeError) as caught:
            suite["desktop_reply"](self.proc(self.frames(message)), "ready")
        self.assertEqual(caught.exception.renderer_exit, "oom")
        self.assertEqual(caught.exception.guest, {"oomKillDelta":1})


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


class ReportChecks(unittest.TestCase):
    def verify(self, fault=None):
        sessions = {proc: str(uuid4()) for proc in (OWNER, MEMBER)}
        snapshot = {"projectId": "project", "tasks": [{"taskId": "A-API"}, {"taskId": "B-CLIENT"}]}
        steps, rows, packets = [], [], []

        def command(proc, kind, **fields):
            if kind == "report":
                self.assertEqual(fields.pop("teamId"), TEAM)
                self.assertEqual(fields.pop("sessionId"), sessions[proc])
                self.assertEqual(fields["taskId"], "A-API" if proc == OWNER else "B-CLIENT")
                self.assertEqual(UUID(fields["eventId"]).version, 4)
                self.assertRegex(fields["observedAt"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
                item = dict(fields, deviceId=proc)
                if item not in rows or fault == "duplicate":
                    rows.insert(0, item)
                packets.append(item)
                return {}
            self.assertEqual(kind, "status")
            reports = [dict(row) for row in rows]
            if reports and proc == MEMBER:
                if fault in ("observedAt", "eventId", "deviceId", "producer", "taskId", "eventType"):
                    reports[0][fault] = "invalid"
                if fault == "extra":
                    reports[0]["raw"] = "unexpected"
                if fault == "order":
                    reports.reverse()
                if fault == "lost" and steps[-1] == "reportRestored":
                    reports.pop()
            return {"teamId": TEAM, "deviceId": proc,
                    "snapshot": {} if rows and fault == "mutated" else snapshot,
                    "collaboration": {"reports": reports, "sessionId": sessions[proc],
                                      "peers": [MEMBER if proc == OWNER else OWNER]}}

        def wait(proc, predicate):
            state = command(proc, "status")
            suite["require"](predicate(state))
            return state

        with patch.dict(suite["act"].__globals__, {"command": command, "until": wait}), \
                patch("time.sleep") as sleep:
            reports = suite["send_reports"](OWNER, MEMBER, steps.append, TEAM, OWNER, MEMBER, snapshot)
            self.assertEqual(len(reports), 17)
            self.assertEqual(len({item["eventType"] for item in rows}), 17)
            self.assertEqual(len({item["eventId"] for item in rows}), 17)
            self.assertEqual({item["producer"] for item in rows}, {"ci", "claude", "codex", "human"})
            self.assertEqual([item["deviceId"] for item in packets], [OWNER, MEMBER] * 9)
            self.assertEqual(packets[-1], packets[-3])
            self.assertEqual(sleep.call_count, 3)
            sessions.update({proc: str(uuid4()) for proc in sessions})
            steps.append("reportRestored")
            suite["check_reports"](OWNER, MEMBER, reports, snapshot)
            self.assertEqual(steps, list(suite["REPORT_STEPS"]))

    def test_both_guests_share_the_same_ordered_reports(self):
        self.verify()

    def test_rejects_corruption_duplicates_and_replay_loss(self):
        for fault in ("eventId", "taskId", "deviceId", "producer", "eventType", "observedAt",
                      "mutated", "extra", "duplicate", "order", "lost"):
            with self.subTest(fault=fault), self.assertRaises(RuntimeError):
                self.verify(fault)


class OwnershipChecks(unittest.TestCase):
    def verify(self, fault=None):
        sessions = {proc: str(uuid4()) for proc in (OWNER, MEMBER)}
        snapshot = {"projectId": "project", "tasks": [{"taskId": "B-CLIENT", "lifecycle": "started"}]}
        events, steps = [], []
        task = "B-CLIENT"
        activity, impacts = [], []
        share_id = None

        def append(action, target, actor):
            previous = events[0]["deviceId"] if events else None
            events.insert(0, dict(revision=len(events)+1, taskId=task, deviceId=target,
                                  previousDeviceId=previous, operatorId=actor, action=action,
                                  recordedAt=100+len(events)))

        def status(proc):
            current = events[0]["deviceId"] if events else None
            links = [dict(taskId=task, deviceId=current, revision=len(events))] if current else []
            if proc == MEMBER and fault == "missing" and current:
                links = []
            if fault == "sticky" and len(events) == 4:
                links = [dict(taskId=task, deviceId=MEMBER, revision=4)]
            view = {"revision": len(events), "assignments": links}
            if fault == "bool" and len(events) == 1:
                view["revision"] = True
            state = {"mode": "hosting" if proc == OWNER else "connected", "teamId": TEAM,
                     "deviceId": proc, "role": "host" if proc == OWNER else "member",
                     "snapshot": {} if fault == "mutated" and current else snapshot,
                     "collaboration": {"sessionId": sessions[proc], "ownership": view, "overlaps": [],
                                       "activity": list(activity), "impacts": [dict(row) for row in impacts],
                                       "dependencies": {"links": [{"taskId": task, "dependsOn": "A-API"}]},
                                       "peers": [MEMBER if proc == OWNER else OWNER]}}
            if proc == MEMBER and impacts:
                warnings = state["collaboration"]["impacts"]
                if fault == "no-delivery":
                    warnings.clear()
                elif fault == "duplicate":
                    warnings[1]["id"] = warnings[0]["id"]
                elif fault == "other-id":
                    warnings[1]["id"] = str(uuid4())
                elif fault in ("ownerId", "path", "sourceTaskId", "basis", "kind", "taskId"):
                    warnings[0][fault] = "unexpected"
                elif fault == "revision":
                    warnings[0]["revision"] = False
                warnings.reverse()
            if proc == OWNER or fault == "leak":
                rows = [dict(row) for row in events]
                if rows and fault in ("previous", "actor", "extra", "timestamp"):
                    key = {"previous": "previousDeviceId", "actor": "operatorId",
                           "extra": "path", "timestamp": "recordedAt"}[fault]
                    rows[0][key] = "unexpected"
                state["ownerHistory"] = {"projectId": "project", "entries": rows, "hasMore": False}
            return state

        def send(proc, kind, **fields):
            nonlocal share_id
            if kind == "status":
                return status(proc)
            if kind in ("share", "unshare"):
                self.assertEqual((proc, fields["teamId"], fields["sessionId"]), (OWNER, TEAM, sessions[OWNER]))
                self.assertEqual(len(events), 1)
                if kind == "share":
                    share_id = fields["shareId"]
                    self.assertEqual(UUID(share_id).version, 4)
                    self.assertEqual(fields["taskId"], "A-API")
                    kinds = {"api/auth.ts": "api", "src/user.types.ts": "type",
                             "db/migrations/001.sql": "schema", "package.json": "package"}
                    self.assertCountEqual(fields["paths"], kinds)
                    activity.append(dict(taskId="A-API", agent="manual", phase="working",
                                         paths=fields["paths"], deviceId=OWNER))
                    impacts.extend(dict(id=str(uuid4()), path=path, kind=category, basis="dependency",
                                        sourceTaskId="A-API", taskId=task, ownerId=MEMBER,
                                        status="open", revision=0) for path, category in kinds.items())
                else:
                    self.assertEqual(fields["shareId"], share_id)
                    activity.clear()
                    if fault != "retained":
                        impacts.clear()
                return status(proc)
            self.assertEqual(kind, "setOwner")
            self.assertEqual(fields["teamId"], TEAM)
            self.assertEqual(fields["taskId"], task)
            if fields["sessionId"] != sessions[proc]:
                return {"error": "conflict" if fault == "session" else "denied"}
            self.assertEqual(fields["revision"], len(events))
            target = fields["deviceId"]
            if proc == MEMBER and len(events) in (2, 6):
                self.assertEqual(target, MEMBER)
                return {"error": "busy" if fault == ("reviewer" if len(events) == 6 else "takeover") else "denied"}
            action, actor, device = {
                0: ("claim", MEMBER, MEMBER), 1: ("transfer", OWNER, OWNER),
                2: ("transfer", OWNER, MEMBER), 3: ("release", MEMBER, None),
                4: ("claim", MEMBER, MEMBER), 6: ("assign", OWNER, OWNER)
            }[len(events)]
            self.assertEqual((proc, target), (actor, device))
            append(action, target, proc)
            return status(proc)

        def wait(proc, predicate):
            state = status(proc)
            suite["require"](predicate(state))
            return state

        with patch.dict(suite["act"].__globals__, {"command": send, "until": wait}):
            args = (OWNER, MEMBER, steps.append, TEAM, OWNER, MEMBER, snapshot)
            before = suite["claim_and_transfer"](*args)
            self.assertEqual(len(events), 5)
            sessions[MEMBER] = str(uuid4())
            append("retire", None, MEMBER if fault == "false-retirement" else None)
            expected = suite["check_owner_retirement"](*args, before)
            previous = suite["pair_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER)[0]
            sessions.update({proc: str(uuid4()) for proc in sessions})
            if fault == "rewritten":
                events[-1]["recordedAt"] += 1
            if fault == "lost":
                events.clear()
            suite["restore_owner"](*args, expected, previous)
        self.assertEqual(steps, list(suite["OWNER_STEPS"]))
        self.assertEqual(len(events), 7)

    def test_assignment_role_retirement_and_reconnect(self):
        self.verify()

    def test_rejects_bad_owner_evidence(self):
        for fault in ("missing", "sticky", "bool", "mutated", "leak", "previous", "actor", "extra",
                      "timestamp", "session", "reviewer", "takeover", "false-retirement", "rewritten", "lost"):
            with self.subTest(fault=fault), self.assertRaises(RuntimeError):
                self.verify(fault)

    def test_rejects_misdirected_incomplete_and_stale_impacts(self):
        for fault in ("no-delivery", "other-id", "duplicate", "ownerId", "taskId", "path",
                      "sourceTaskId", "basis", "kind", "revision", "retained"):
            with self.subTest(fault=fault), self.assertRaises(RuntimeError):
                self.verify(fault)

    def test_owner_history_never_enters_a_member_or_disconnected_view(self):
        for state in ({"mode": "connected", "ownerHistory": {}},
                      {"mode": "disconnected", "collaboration": {"ownerHistory": {}}}):
            with self.assertRaises(RuntimeError):
                suite["checked_reply"](state)
        self.assertFalse(suite["cleared"]({"mode": "disconnected", "ownerHistory": {}}))


class DependencyChecks(unittest.TestCase):
    def run_checks(self, bad=None):
        sessions = {proc: str(uuid4()) for proc in (OWNER, MEMBER)}
        project = "lan-project"
        edge = {"taskId": "B-CLIENT", "dependsOn": "A-API"}
        audit = []
        steps = []
        snapshot = {"projectId": project, "tasks": [{"taskId": task} for task in edge.values()]}

        def status(proc):
            view = {"revision": len(audit), "links": [edge] if len(audit) == 1 else []}
            if proc == MEMBER and audit and bad == "peer":
                view["links"] = []
            if proc == MEMBER and bad == "sticky" and len(audit) == 2:
                view["links"] = [edge]
            state = {"mode": "hosting" if proc == OWNER else "connected", "teamId": TEAM,
                     "role": "host" if proc == OWNER else "member", "deviceId": proc,
                     "snapshot": {} if bad == "mutated" and audit else snapshot,
                     "collaboration": {"sessionId": sessions[proc], "dependencies": view,
                                       "peers": [MEMBER if proc == OWNER else OWNER]}}
            if proc == OWNER or bad == "leak":
                state["dependencyHistory"] = {"projectId": project, "entries": list(audit), "hasMore": False}
            return state

        def send(proc, kind, **fields):
            if kind == "status":
                return status(proc)
            self.assertEqual(kind, "setDependency")
            self.assertEqual(fields["teamId"], TEAM)
            if proc != OWNER:
                return {"error": "busy" if bad == "role" else "denied"}
            if fields["sessionId"] != sessions[proc]:
                return {"error": "conflict" if bad == "session" else "denied"}
            if fields["action"] == "link" and fields["dependsOn"] == edge["taskId"]:
                return {"error": "denied" if bad == "cycle" else "conflict"}
            if fields["action"] == "unlink" and fields["revision"] == 0:
                return {"error": "denied" if bad == "stale" else "conflict"}
            if fields["action"] == "link" and audit and bad != "duplicate":
                return status(proc)
            row = dict(edge, revision=len(audit)+1, recordedAt=100+len(audit),
                       operatorId=MEMBER if bad == "operator" else OWNER, action=fields["action"])
            if bad == "extra":
                row["path"] = "private.ts"
            audit.insert(0, row)
            return status(proc)

        def wait(proc, predicate):
            state = status(proc)
            suite["require"](predicate(state))
            return state

        with patch.dict(suite["act"].__globals__, {"command": send, "until": wait}):
            expected = suite["link_dependency"](OWNER, MEMBER, steps.append, TEAM, OWNER, MEMBER, snapshot)
            previous = suite["pair_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER)
            sessions.update({proc: str(uuid4()) for proc in sessions})
            if bad == "restart":
                audit.clear()
            if bad == "rewritten":
                audit[0] = dict(audit[0], recordedAt=123)
            suite["restore_dependency"](OWNER, MEMBER, steps.append, TEAM, OWNER, MEMBER,
                                        snapshot, expected, previous[0])
        self.assertEqual(steps, list(suite["DEPENDENCY_STEPS"]))
        self.assertEqual([row["action"] for row in audit], ["unlink", "link"])

    def test_host_only_links_survive_reconnect_and_can_be_removed(self):
        self.run_checks()

    def test_rejects_false_dependency_evidence(self):
        for issue in ("role", "peer", "leak", "mutated", "duplicate", "operator", "extra",
                      "stale", "cycle", "restart", "rewritten", "session", "sticky"):
            with self.subTest(issue=issue), self.assertRaises(RuntimeError):
                self.run_checks(issue)

    def test_history_must_be_private_and_retired(self):
        for state in ({"mode": "connected", "dependencyHistory": {}},
                      {"mode": "disconnected", "collaboration": {"dependencyHistory": {}}}):
            with self.assertRaises(RuntimeError):
                suite["checked_reply"](state)
        self.assertFalse(suite["cleared"]({"mode": "disconnected", "dependencyHistory": {}}))


class CollaborationChecks(unittest.TestCase):
    def reset_pair(self, bad=None):
        self.live = {side: {"teamId": TEAM, "sessionId": str(uuid4())} for side in (OWNER, MEMBER)}
        self.activity = {}
        self.project = "lan-project"
        self.warning = {"id":str(uuid4()), "path":"src/queue.ts", "revision":0, "status":"open",
                        "participants":[{"taskId":"A-API","deviceId":OWNER},
                                        {"taskId":"B-CLIENT","deviceId":MEMBER}]}
        self.audit = []
        self.inbox = {OWNER: [], MEMBER: []}
        self.calls = []
        self.bad = bad
        self.steps = []

    def status(self, side):
        other = MEMBER if side == OWNER else OWNER
        rows = list(self.activity.values())
        if self.bad == "phase" and side == OWNER:
            rows = [{**row, "phase": "running"} for row in rows]
        overlap = dict(self.warning)
        if self.bad == "participants":
            overlap["participants"] = overlap["participants"][:1]
        if self.bad == "drift" and side == MEMBER:
            overlap["id"] = str(uuid4())
        visible = len(rows) == 2 or (self.bad == "sticky" and bool(self.audit))
        state = {"mode":"hosting" if side == OWNER else "connected",
                 "role":"host" if side == OWNER else "member",
                 "deviceId": side, "teamId": TEAM, "collaboration": {
                     "sessionId": self.live[side]["sessionId"], "peers": [other],
                     "activity": rows, "inbox": list(self.inbox[side]),
                     "overlaps": [overlap] if visible else []}}
        if side == OWNER or self.bad == "audit_leak":
            state["overlapHistory"] = {"projectId":self.project, "entries":list(self.audit), "hasMore":False}
        return state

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
            if self.bad == "reset" and kind == "sync":
                self.warning["id"] = str(uuid4())
        elif kind == "decideOverlap":
            self.assertEqual(fields["warningId"], self.warning["id"])
            self.assertEqual(fields["path"], self.warning["path"])
            if side != OWNER:
                return {"error": "busy" if self.bad == "busy" else "denied"}
            if fields["revision"] != self.warning["revision"]:
                return {"error": "denied" if self.bad == "stale_denied" else "conflict"}
            revision = fields["revision"] + 1
            decision = fields["decision"]
            self.warning.update(revision=revision, status="open" if decision == "reopened" else decision,
                                operatorId=OWNER, recordedAt=100+revision)
            entry = dict(warningId=fields["warningId"], sequence=revision, revision=revision,
                         decision=decision, operatorId=OWNER, recordedAt=100+revision,
                         taskIds=["A-API","B-CLIENT"])
            if self.bad == "audit_path":
                entry["path"] = "src/queue.ts"
            if self.bad == "audit_order":
                entry["sequence"] = 1
            if self.bad == "audit_actor":
                entry["operatorId"] = MEMBER
            if self.bad == "audit_tasks":
                entry["taskIds"] = ["A-API"]
            self.audit.insert(0, entry)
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
            history = checks(OWNER, MEMBER, self.steps.append, TEAM, OWNER, MEMBER, REFS, self.project)
            # The non-host decision is rejected locally. Count every member write sent to the host.
            writes = [kind for side, kind, _ in self.calls if side == MEMBER and kind != "decideOverlap"]
            self.assertEqual(writes, ["share", "sync", "handoff", "unshare"])
            self.assertLessEqual(4 + len(writes), 8)
            self.assertEqual([row["decision"] for row in history], ["reopened","dismissed","acknowledged"])
            before = suite["pair_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER)
            for side, row in self.live.items():
                if self.bad != "old_session" or side != MEMBER:
                    row["sessionId"] = str(uuid4())
            suite["check_stale_sessions"](OWNER, MEMBER, TEAM, OWNER, MEMBER, before, REFS)
            if self.bad == "restart_loss":
                self.audit.clear()
            suite["restored_overlap"](OWNER, MEMBER, self.project, history)

    def test_activity_and_session_controls(self):
        self.reset_pair()
        self.run_checks()
        self.assertEqual(self.steps, list(suite["ACTIVITY_STEPS"]))
        self.assertEqual(self.activity, {})
        self.assertFalse(any(self.inbox.values()))
        decisions = [(side, data["revision"], data["decision"])
                     for side, kind, data in self.calls if kind == "decideOverlap"]
        self.assertEqual(decisions, [(MEMBER, 0, "acknowledged"), (OWNER, 0, "acknowledged"),
                                     (OWNER, 0, "dismissed"), (OWNER, 1, "dismissed"), (OWNER, 2, "reopened")])
        for kind in ("handoff", "dismissHandoff"):
            old, fresh = [fields for _, k, fields in self.calls if k == kind][-2:]
            self.assertNotEqual(old.pop("sessionId"), fresh.pop("sessionId"))
            self.assertEqual(old, fresh)

    def test_rejects_warning_drift_and_false_decision_evidence(self):
        for issue in ("participants", "drift", "reset", "busy", "stale_denied", "sticky",
                      "audit_actor", "audit_tasks", "audit_path", "audit_leak", "audit_order", "restart_loss"):
            with self.subTest(issue=issue), self.assertRaises(RuntimeError):
                self.reset_pair(issue)
                self.run_checks()

    def test_warning_history_is_host_only(self):
        for state in ({"mode":"connected","overlapHistory":{}},
                      {"mode":"disconnected","collaboration":{"overlapHistory":{}}}):
            with self.assertRaises(RuntimeError):
                suite["checked_reply"](state)

    def test_disconnect_clears_collaboration(self):
        self.assertFalse(suite["cleared"]({"mode": "disconnected", "collaboration": {}}))

    def test_invalid_collaboration_states_fail_closed(self):
        for issue in ("path", "phase", "refs", "leak", "network", "old_session", "false_dismiss"):
            with self.subTest(issue=issue), self.assertRaises(RuntimeError):
                self.reset_pair(issue)
                self.run_checks()


if __name__ == "__main__":
    unittest.main()
