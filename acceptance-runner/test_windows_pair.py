"""Offline rejection and receipt tests. No Docker or network access."""
import io
import json
import runpy
import unittest
from pathlib import Path
from types import SimpleNamespace

suite = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))


def replies(*states):
    return SimpleNamespace(stdin=io.BytesIO(), stdout=io.BytesIO(
        b"".join(json.dumps(row).encode() + b"\n" for row in states)))


class WindowsPairTests(unittest.TestCase):
    def test_interface_verdict_never_substitutes_another_address(self):
        w = runpy.run_path(str(Path(__file__).with_name("lan-windows.py")))
        expected = "192.168.93.23"
        def classify(addresses, adapter):
            return w["verdict"]({"addresses": addresses, "adapter": adapter}, expected)
        self.assertEqual(classify([expected], "AVAILABLE"), "MATCH")
        self.assertEqual(classify([], "VIRTUAL"), "FILTERED")
        self.assertEqual(classify(["192.168.93.24"], "AVAILABLE"), "MISMATCH")
        self.assertEqual(classify([expected, "192.168.93.25"], "AVAILABLE"), "MISMATCH")
        self.assertNotEqual(classify([expected], "VIRTUAL"), "MATCH")
        with self.assertRaises(RuntimeError):
            classify([], "untrusted free text")

    def test_rejection_requires_positive_denial_without_stale_data(self):
        valid = {"mode": "idle", "error": "denied", "addresses": []}
        suite["assert_refused"](replies({"mode": "joining"}, valid))
        for invalid in ({"mode": "idle"}, {**valid, "error": "network"},
                        {**valid, "snapshot": {}}, {**valid, "members": []}):
            with self.assertRaises(RuntimeError):
                suite["assert_refused"](replies(invalid))

    def test_invite_replay_is_same_device_and_cannot_be_pending(self):
        device = "a" * 24
        joined = {"mode": "joining", "deviceId": device}
        refused = {"mode": "idle", "error": "denied"}
        pending = {"pending": [{"id": device, "name": suite["DEVICE"]}], "members": []}
        empty = {"pending": [], "members": []}
        for new_join, after in [(joined, empty), ({**joined,"deviceId": "b"*24}, empty),
                                (joined, pending)]:
            host = replies(empty, after, {"invitation": "new"})
            client = replies(refused, new_join, refused, joined)
            call = lambda: suite["reject_and_replay"](host, client, device, "old")
            if new_join != joined or after != empty:
                with self.assertRaises(RuntimeError):
                    call()
            else:
                call()
                self.assertEqual([json.loads(raw)["invite"] for raw in
                                  client.stdin.getvalue().splitlines() if "invite" in json.loads(raw)],
                                 ["old", "new"])

    def test_network_must_be_private_and_unpublished(self):
        w = runpy.run_path(str(Path(__file__).with_name("lan-windows.py")))
        net = {"Driver": "private", "Internal": True,
               "IPAM": {"Config": [{"Subnet": w["SUBNET"]}]}}
        w["check_network"](net)
        for invalid in ({**net, "Driver":"nat"}, {**net, "Internal":False},
                        {**net, "IPAM":{"Config":[]}}):
            with self.assertRaises(RuntimeError):
                w["check_network"](invalid)
        for record in ({"ready":False}, {"ready":True, "extra":1}, {"ready":1}):
            with self.assertRaises(RuntimeError):
                w["ready"](replies(record))


if __name__ == "__main__":
    unittest.main()
