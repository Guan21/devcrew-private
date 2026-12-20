"""Offline checks for WireGuard control port parsing and the product evidence contract."""
from io import BytesIO
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import patch, Mock

vm = runpy.run_path(str(Path(__file__).with_name("lan-vm.py")))
suite = vm["suite"]


def pipe(data):
    return SimpleNamespace(stdin=BytesIO(), stdout=BytesIO(data))


class GuestControl(unittest.TestCase):
    def test_diagnostic_categories_never_echo_guest_data(self):
        for data, expected in ((b'FAIL:VPN_MODULE\n', 'VPN_MODULE'),
                               (b'FAIL:VPN_PRIVATE_XX\n', 'VPN_UNEXPECTED')):
            with self.assertRaisesRegex(RuntimeError, '^' + expected + '$'):
                vm['connect_tunnel']([pipe(data), pipe(b'')])

    def test_only_distinct_canonical_peer_keys_are_forwarded(self):
        left, right = (letter * 43 + b"=\n" for letter in (b"A", b"B"))
        pair = [pipe(key + b"VPN_READY\n") for key in (left, right)]
        vm["connect_tunnel"](pair)
        self.assertEqual([p.stdin.getvalue() for p in pair], [right, left])
        for invalid in (b"", left, b"\n", b"BOOT:\n", b"A" * 44 + b"=\n", b"/" * 43 + b"!\n"):
            guests = [pipe(left), pipe(invalid)]
            with self.assertRaises(RuntimeError):
                vm["connect_tunnel"](guests)
            self.assertTrue(all(not p.stdin.getvalue() for p in guests))
        with self.assertRaises(RuntimeError):
            vm["connect_tunnel"]([pipe(left + b"VPN_READY\n"), pipe(right + b"FAIL:vpn\n")])

    def test_rejects_unknown_command_or_mismatched_guest_confirmation(self):
        for name, answer in [("PROOF", "VERIFIED"), ("DROP", "DROPPED"), ("RESTORE", "RESTORED")]:
            p = pipe(f"VPN_{answer}\n".encode())
            vm["tunnel_command"](p, name)
            self.assertEqual(p.stdin.getvalue(), f"VPN_{name}\n".encode())
            with self.assertRaises(RuntimeError):
                vm["tunnel_command"](pipe(b"VPN_ERROR\n"), name)
        p = pipe(b"")
        with self.assertRaises(RuntimeError):
            vm["tunnel_command"](p, "RESTORE\nDROP")
        self.assertFalse(p.stdin.getvalue())

    def test_route_is_visible_only_in_the_vpn_picker(self):
        check = suite["verify_vpn_adapter"]
        ip = "10.203.2.1"
        state = dict(mode="idle", addresses=["192.168.93.2"], vpnInterfaces={ip: "wg0"})
        with patch.dict(check.__globals__, act=lambda *a: state):
            check(None, ip)
            for bad in ({"vpnInterfaces": {}}, {"vpnInterfaces": {ip: "eth0"}},
                        {"addresses": [ip]}, {"snapshot": {}}, {"mode": "hosting"}):
                with patch.dict(state, bad), self.assertRaises(RuntimeError):
                    check(None, ip)

    def test_refuses_unbound_wrong_interface_and_lan_downgrade(self):
        check = suite["check_vpn_invite"]
        command = Mock(return_value={"mode": "idle", "error": "invalid"})
        with patch.dict(check.__globals__, command=command):
            check(None, "DCV1.sample", "192.168.93.2")
            self.assertEqual([c.kwargs["invite"] for c in command.call_args_list],
                             ["DCV1.sample", "DCV1.sample", "DCT1.sample"])
            self.assertEqual(command.call_args_list[1].kwargs["vpnAddress"], "192.168.93.2")
            for invalid in ({"mode": "joining"}, {"error": "denied", "snapshot": {}}):
                command.return_value = invalid
                with self.assertRaises(RuntimeError):
                    check(None, "DCV1.sample", "192.168.93.2")

    def test_device_loss_denies_publication_and_checks_the_original_replay(self):
        check = suite["check_tunnel_loss"]
        previous = dict(snapshot={"tasks": ["one", "two"]}, recentEvents=["start1", "start2"])
        host = dict(previous, members=[{"online": False}])
        lost = {"mode": "disconnected"}
        denied = {"error": "denied"}
        restored = dict(previous)
        def poll(proc, predicate, **_):
            if not predicate(host if proc == "A" else lost):
                raise RuntimeError()
        def agree(predicate):
            if not predicate(host):
                raise RuntimeError()
            return restored
        with patch.dict(check.__globals__, until=poll, act=Mock(return_value=host),
                        command=lambda _p, name, **_: denied if name == "publish" else lost):
            control, connected = Mock(), Mock()
            args = ("A", "B", Mock(), control, "team", connected, agree, previous)
            check(*args)
            self.assertEqual([c.args for c in control.call_args_list],
                             [("A", "PROOF"), ("B", "PROOF"), ("B", "DROP"), ("B", "RESTORE")])
            connected.assert_called_once_with("member")
            for data, bad in ((lost, {"collaboration": {}}), (lost, {"mode": "connected"}),
                              (denied, {"error": None}), (denied, {"snapshot": {}}),
                              (host, {"members": [{"online": True}]}), (host, {"snapshot": {}}),
                              (restored, {"recentEvents": []})):
                with patch.dict(data, bad), self.assertRaises(RuntimeError):
                    check(*args)


if __name__ == "__main__":
    unittest.main()
