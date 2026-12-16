"""Local transport-free tests. A missing child must never authorize a click."""
import ast
import re
import runpy
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock


def guard(real_prompt=False):
    code = ast.parse(Path(__file__).with_name("confirm.py").read_text(encoding="utf8"))
    code.body = [node for node in code.body if isinstance(node, ast.ClassDef) or (
        isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") in ("INCOMPLETE", "ACTIONS", "TEAM", "SECOND", "HOST", "UUID4")) or (
        real_prompt and isinstance(node, ast.FunctionDef) and node.name == "prompt") or (
        isinstance(node, ast.FunctionDef) and node.name in
        {"check", "children", "confirm_owned", "showing", "exact_button", "drain_events",
         "matches_title", "dialog_sources", "listen"})]
    env = {"re": re, "live_observation": lambda pid: "MAIN_DIALOG", "time": SimpleNamespace(monotonic=lambda: 1, sleep=lambda _: None),
           "select": SimpleNamespace(select=lambda *_: ([], [], [])),
           "verify": lambda *_: (1, 2), "prompt": lambda *_: ("host", ("message", "detail"))}
    exec(compile(code, "confirm.py", "exec"), env)
    return env


class DialogChecks(unittest.TestCase):
    def test_handoff_is_bound_to_resumed_team_and_approved_recipient_once(self):
        g = guard(True)
        team = "37acfea3-2922-492c-8067-d72cf5a22aac"
        session = "c6121aea-1cdf-4e3b-baea-5565336c760d"
        device = "a" * 24
        request = dict(type="handoff", teamId=team, sessionId=session, recipientId=device,
                       taskId="two", targetAgent="codex", intent="test")
        title = "Send a task handoff through the LAN host?"
        details = (f"Team ID: {team}\nRecipient device: {device}\nTask: two\nTarget: codex \u00b7 test\n"
                   "Include up to 4 team evidence IDs. No files or conversation will be sent. "
                   "This cannot start an agent.")
        self.assertEqual(g["prompt"]("1", request, device), ("handoff", (title, details)))
        for side, member, change in (
            ("2", device, {}), ("1", None, {}), ("1", device, {"extra": True}),
            ("1", device, {"recipientId": "b" * 24}), ("1", device, {"intent": "review"}),
            ("1", device, {"targetAgent": "claude"}), ("1", device, {"taskId": "one"}),
            ("1", device, {"teamId": "invalid"}), ("1", device, {"sessionId": ""})
        ):
            with self.assertRaises(g["Denied"]):
                g["prompt"](side, dict(request, **change), member)
        click = Mock()
        g["exact_button"] = Mock(return_value=click)
        used = {"approve", "role", "select", "resume", "task.completed", ("firstTeam", team)}

        def confirm(keys):
            return g["confirm_owned"](None, "1", keys, device, 1, 2, request, None)

        for invalid in [used - {k} for k in used] + [used | {"remove"}]:
            with self.assertRaises(g["Denied"]):
                confirm(invalid)
        click.do_action.assert_not_called()
        self.assertEqual(confirm(used), device)
        with self.assertRaises(g["Denied"]):
            confirm(used)
        click.do_action.assert_called_once_with(0)

    def test_switch_prompts_are_host_only_and_exact(self):
        g = guard(True)
        team = "37acfea3-2922-492c-8067-d72cf5a22aac"
        for action, title, detail in (
            ("park", "Save this paused team for later?",
             "Keep the pairing on this device. No team will be active."),
            ("select", "Select this saved team?",
             "Networking will stay paused until you reconnect."),
        ):
            request = {"type": action, "teamId": team}
            self.assertEqual(g["prompt"]("1", request, None),
                             (action, (title, f"Team ID: {team}\n{detail}")))
            for side, invalid in (("2", request), ("1", dict(request, extra=True)),
                                  ("1", dict(request, teamId="other"))):
                with self.assertRaises(g["Denied"]):
                    g["prompt"](side, invalid, None)
        second = {"type": "host", "name": "Second team", "address": g["HOST"]}
        self.assertEqual(g["prompt"]("1", second, None)[0], "secondHost")
        for invalid in (dict(second, name="third"), dict(second, address="127.0.0.1")):
            with self.assertRaises(g["Denied"]):
                g["prompt"]("1", invalid, None)

    def test_switch_approvals_cannot_be_replayed_or_redirected(self):
        g = guard(True)
        a = "37acfea3-2922-492c-8067-d72cf5a22aac"
        b = "c6121aea-1cdf-4e3b-baea-5565336c760d"
        used = set()
        click = Mock()
        g["exact_button"] = Mock(return_value=click)

        def approve(kind, **fields):
            g["confirm_owned"](None, "1", used, None, 1, 2, {"type": kind, **fields}, None)

        with self.assertRaises(g["Denied"]):
            approve("park", teamId=a)
        approve("host", name="Isolated team", address=g["HOST"])
        approve("stop")
        approve("park", teamId=a)
        with self.assertRaises(g["Denied"]):
            approve("park", teamId=a)
        approve("host", name="Second team", address=g["HOST"])
        approve("stop")
        with self.assertRaises(g["Denied"]):
            approve("park", teamId=a)
        approve("park", teamId=b)
        with self.assertRaises(g["Denied"]):
            approve("select", teamId=b)
        approve("select", teamId=a)
        with self.assertRaises(g["Denied"]):
            approve("select", teamId=a)
        self.assertEqual(click.do_action.call_count, 7)

    def test_second_project_requires_empty_new_state_and_paused_selection(self):
        exercise = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))["switch_project"]
        a = "37acfea3-2922-492c-8067-d72cf5a22aac"
        b = "c6121aea-1cdf-4e3b-baea-5565336c760d"
        key = "lan-" + "1" * 24 + "-"
        parked = {"teamId": a, "name": "Isolated team", "hosting": True}
        other = {"teamId": b, "name": "Second team", "hosting": True}
        responses = [
            dict(mode="idle", projects=[parked]),
            dict(mode="hosting", teamId=b, role="host", deviceId="a"*24, members=[], pending=[], reviews=[],
                 accessHistory={"projectId": key+b, "entries": [], "hasMore": False},
                 snapshot={"projectId": key + b, "tasks": []}),
            dict(mode="disconnected", teamId=b, pausedTeamId=b),
            dict(mode="idle", projects=[parked, other]),
            dict(mode="disconnected", teamId=a, pausedTeamId=a, name="Isolated team"),
            dict(mode="disconnected", teamId=a, pausedTeamId=a, name="Isolated team"),
            dict(mode="reconnecting"),
        ]

        def run(rows):
            act = Mock(side_effect=rows)
            exercise.__globals__["act"] = act
            exercise.__globals__["command"] = act
            exercise("host", "client", Mock(), "192.168.93.1", a, key + a)
            self.assertEqual([call.args[1] for call in act.call_args_list],
                             ["park", "host", "stop", "park", "select", "status", "status"])

        run(responses)
        for index, change in [(0, {"snapshot": {}}), (1, {"members": ["leaked"]}),
                              (1, {"snapshot": {"projectId": key + a, "tasks": []}}),
                              (1, {"teamId": a}), (4, {"teamId": b}),
                              (1, {"accessHistory": {"projectId": key+a, "entries": [], "hasMore": False}}),
                              (1, {"accessHistory": {"projectId": key+b, "entries": [{}], "hasMore": False}}),
                              (4, {"accessHistory": {}}),
                              (5, {"mode": "hosting"}), (6, {"snapshot": {}})]:
            changed = responses.copy()
            changed[index] = {**changed[index], **change}
            with self.assertRaises(RuntimeError):
                run(changed)

    def test_reviewer_negative_case_cannot_approve_other_work(self):
        g = guard(True)
        action = {"type": "publish", "action": "task.started", "taskId": "forbidden"}
        self.assertEqual(g["prompt"]("2", action, None)[0], "forbidden")
        self.assertEqual(g["prompt"]("2", {"type":"resume"}, None)[0], "resume")
        with self.assertRaises(g["Denied"]):
            g["prompt"]("1", action, None)
        with self.assertRaises(g["Denied"]):
            g["prompt"]("2", {**action, "action":"task.completed"}, None)
        with self.assertRaises(g["Denied"]):
            g["confirm_owned"](None, "2", {"forbidden"}, None, 1, 2, action, None)

    def test_listener_does_not_reenter_bus_during_event_delivery(self):
        g = guard()
        listener = Mock()
        g["Atspi"] = SimpleNamespace(EventListener=listener)
        events = []
        g["listen"](events)
        callback = listener.new.call_args.args[0]
        source = Mock()
        callback(SimpleNamespace(source=source))
        self.assertEqual(source.mock_calls, [])
        self.assertEqual(events, [source])
        source.get_role_name.return_value = "push button"
        dialog = source.get_parent.return_value
        dialog.get_role_name.return_value = "alert"
        self.assertEqual(list(g["dialog_sources"](events)), [dialog])

    def test_timeout_observes_both_window_and_live_registry_without_acting(self):
        for present in (False, True):
            g = guard()
            g["native_title"] = lambda _: present
            g["time"].monotonic = Mock(side_effect=[0, 25])
            used = set()
            with self.assertRaises(g["Denied"]) as result:
                g["confirm_owned"](None, "1", used, None, 1, 2, {}, None)
            self.assertEqual(result.exception.args, ("NATIVE_UNREADABLE" if present else
                                                     "NATIVE_NOT_FOUND", "MAIN_DIALOG"))
            self.assertEqual(used, set())

    def test_window_event_must_be_owned_visible_and_unambiguous(self):
        g = guard()
        g["drain_events"] = lambda: None
        g["native_title"] = lambda _: True
        g["Atspi"] = SimpleNamespace(get_desktop=lambda _: "desktop")
        g["children"] = lambda *_: []
        g["showing"] = lambda node: node.visible
        def window(pid, visible):
            return SimpleNamespace(get_process_id=lambda: pid, visible=visible,
                                   get_role_name=lambda: "dialog", get_name=lambda: "unknown")
        owned = window(91, True)
        find = g["exact_button"]
        self.assertIsNone(find(91, (), [window(92, True), window(91, False)]))
        with self.assertRaisesRegex(g["Denied"], "TITLE"):
            find(91, (), [owned, owned])
        with self.assertRaisesRegex(g["Denied"], "WINDOW_COUNT"):
            find(91, (), [owned, window(91, True)])
        g["native_title"] = lambda _: False
        with self.assertRaisesRegex(g["Denied"], "TITLE"):
            find(91, (), [owned])
        with self.assertRaisesRegex(g["Denied"], "WINDOW_LIMIT"):
            find(91, (), [owned] * 65)

    def test_gtk_question_role_still_requires_exact_native_title(self):
        g = guard()
        g["native_title"] = Mock(return_value=False)
        match = g["matches_title"]
        self.assertFalse(match(92, "Question"))
        g["native_title"].return_value = True
        self.assertTrue(match(92, "Question"))
        self.assertFalse(match(92, "unexpected"))

    def test_read_failures_have_layer_and_cause(self):
        g = guard()
        for layer in ("REGISTRY", "WINDOW", "TREE"):
            with self.subTest(layer=layer):
                node = SimpleNamespace(get_child_count=lambda: -1)
                with self.assertRaisesRegex(g["Denied"], "^" + layer + "_COUNT_FAILED$"):
                    list(g["children"](node, layer + "_LIMIT"))
                node.get_child_count = lambda: 1
                node.get_child_at_index = lambda _: None
                with self.assertRaisesRegex(g["Denied"], "^" + layer + "_NULL_CHILD$"):
                    list(g["children"](node, layer + "_LIMIT"))

    def test_partial_recheck_restarts_both_reads(self):
        g = guard()
        first, second = Mock(), Mock()
        g["exact_button"] = Mock(side_effect=[first, g["Denied"]("WINDOW_NULL_CHILD"), second, second])
        used = set()
        g["confirm_owned"](None, "1", used, None, 1, 2, {}, None)
        self.assertEqual(g["exact_button"].call_count, 4)
        first.do_action.assert_not_called()
        second.do_action.assert_called_once_with(0)
        self.assertEqual(used, {"host"})

    def test_replacement_is_never_clicked(self):
        g = guard()
        first, second = Mock(), Mock()
        g["exact_button"] = Mock(side_effect=[first, second])
        with self.assertRaisesRegex(g["Denied"], "AMBIGUOUS"):
            g["confirm_owned"](None, "1", set(), None, 1, 2, {}, None)
        first.do_action.assert_not_called()
        second.do_action.assert_not_called()

    def test_oversized_tree_stays_denied(self):
        g = guard()
        with self.assertRaisesRegex(g["Denied"], "^TREE_LIMIT$"):
            list(g["children"](SimpleNamespace(get_child_count=lambda: 65)))

    def test_null_slot_invalidates_the_snapshot_before_a_complete_new_read(self):
        g = guard()
        valid = object()
        node = Mock()
        node.get_child_count.return_value = 1
        node.get_child_at_index.side_effect = [None, valid]
        with self.assertRaisesRegex(g["Denied"], "WINDOW_NULL_CHILD"):
            list(g["children"](node, "WINDOW_LIMIT"))
        node.clear_cache_single.assert_called_once_with()
        self.assertEqual(list(g["children"](node, "WINDOW_LIMIT")), [valid])


if __name__ == "__main__":
    unittest.main()
