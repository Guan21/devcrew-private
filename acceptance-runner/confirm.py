#!/usr/bin/python3
"""Native LAN confirmations for the disposable two-guest desktop exercise only."""
import base64
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import signal
import socket
import stat
import struct
import subprocess
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib, Gio

SOCKET = Path("/tmp/devcrew-confirm.sock")
PROBE = Path("/opt/probe")
NODE = PROBE / "node"
DRIVER = PROBE / "desktop-guest.mjs"
EXE = Path("/opt/DevCrew/orca-ide")
PROFILE = Path("/home/qa/devcrew-vm-profile")
BOOT = Path("/proc/sys/kernel/random/boot_id")
TEAM = "Isolated team"
SECOND = "Second team"
HOST = "192.168.93.1"
UID = 1000
UUID4 = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
ACTIONS = {
    "1": ("host", "invite", "approve", "task.started", "role", "review.requested",
          "stop", "park", "secondHost", "select", "resume", "task.completed", "handoff", "remove"),
    "2": ("discover", "join", "task.started", "review.requested", "review.completed",
          "forbidden", "blocked", "resume"),
}
REASONS = {"BAD_REQUEST", "PEER", "PROCESS", "PROFILE", "ACTION", "AMBIGUOUS",
           "TREE_PENDING", "WINDOW_LIMIT", "DEPTH_LIMIT", "COUNT_LIMIT", "REGISTRY_LIMIT",
           "TREE_LIMIT", "WINDOW_COUNT", "DUPLICATE", "UNEXPECTED_CONTROL", "EMPTY_CONTROL",
           "OTHER_ROLE", "BUTTON_ACTION", "NATIVE_UNREADABLE", "NATIVE_NOT_FOUND",
           "EXECUTABLE", "PARENT", "WINDOW_OWNER", "NODE_OWNER", "TITLE", "LABELS", "BUTTON",
           "MISMATCH", "UNAVAILABLE", "TIMEOUT", "REJECTED", "CONFIRMED"}
INCOMPLETE = {layer + suffix for layer in ("REGISTRY", "WINDOW", "TREE")
              for suffix in ("_COUNT_FAILED", "_NULL_CHILD")}
REASONS.update(INCOMPLETE)
OBSERVATIONS = {"NO_BUS", "NO_REGISTRY", "NO_MAIN", "MAIN_EMPTY", "MAIN_WINDOWS", "MAIN_DIALOG"}


def live_observation(pid):
    """Compare the cached enumeration to one live, read-only bus query."""
    options = (Gio.DBusCallFlags.NONE, 750, None)
    observation = "NO_BUS"
    try:
        session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        address, = session.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
                                     None, GLib.VariantType.new("(s)"), *options).unpack()
        flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
        bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
        observation = "NO_REGISTRY"

        def query(name, path, method, signature):
            return bus.call_sync(name, path, "org.a11y.atspi.Accessible", method,
                                 None, GLib.VariantType.new(signature), *options).unpack()[0]

        apps = query("org.a11y.atspi.Registry", "/org/a11y/atspi/accessible/root",
                     "GetChildren", "(a(so))")
        observation = "NO_MAIN"
        for name, path in apps[:64]:
            owner, = bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                                   "GetConnectionUnixProcessID", GLib.Variant("(s)", (name,)),
                                   GLib.VariantType.new("(u)"), *options).unpack()
            if owner == pid:
                windows = query(name, path, "GetChildren", "(a(so))")
                observation = "MAIN_WINDOWS" if windows else "MAIN_EMPTY"
                for peer, window in windows[:64]:
                    if peer == name and query(name, window, "GetRoleName", "(s)") in ("alert", "dialog"):
                        return "MAIN_DIALOG"
    except GLib.Error:
        pass
    return observation


class Denied(Exception):
    pass


def check(condition, reason):
    if not condition:
        raise Denied(reason)


def unique(pairs):
    obj = dict(pairs)
    check(len(obj) == len(pairs), "BAD_REQUEST")
    return obj


def read_json(path, uid, reason):
    check(path.resolve(strict=True) == path, reason)
    info = path.stat()
    check(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_size < 16384, reason)
    return json.loads(path.read_bytes(), object_pairs_hook=unique)


def guard():
    side = os.environ["VMNODE"]
    check(sys.platform == "linux" and os.getuid() == os.geteuid() == UID and
          pwd.getpwuid(UID).pw_name == "qa" and side in ACTIONS, "PROCESS")
    expected = {"HOME": "/home/qa", "DISPLAY": ":99", "XDG_RUNTIME_DIR": "/run/user/1000",
                "EXE": str(EXE), "VMIP": "192.168.93." + side, "ORCA_BACKGROUND_LAUNCH": "1",
                "BOOT_ID": BOOT.read_text().strip()}
    check(all(os.getenv(k) == value for k, value in expected.items()), "PROCESS")
    check(Path(__file__).resolve() == PROBE / "confirm.py" and os.getenv("DBUS_SESSION_BUS_ADDRESS"),
          "PROCESS")
    for path in (EXE, DRIVER, NODE, Path(__file__)):
        info = path.stat()
        check(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not (info.st_mode & 0o022),
              "PROCESS")
    check(EXE.resolve(strict=True) == EXE and DRIVER.resolve(strict=True) == DRIVER, "PROCESS")
    resources = EXE.parent / "resources"
    identity = read_json(resources / "source-identity.json", 0, "PROCESS")
    check(identity["dirty"] is False, "PROCESS")
    for key, var in (("commit", "PRODUCT_SHA"), ("tree", "PRODUCT_TREE")):
        check(re.fullmatch("[0-9a-f]{40}", identity[key]) and
              (not os.getenv(var) or os.getenv(var) == identity[key]), "PROCESS")
    with (resources / "app.asar").open("rb") as archive:
        digest = hashlib.sha256()
        for part in iter(lambda: archive.read(1024 * 1024), b""):
            digest.update(part)
    check(digest.hexdigest() == identity["appAsarSha256"], "PROCESS")
    return side


def process(pid, binary, reason):
    proc = Path("/proc") / str(pid)
    check(proc.stat().st_uid == UID and (proc / "exe").resolve(strict=True) == binary.resolve(strict=True),
          reason)
    fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
    argv = (proc / "cmdline").read_bytes().decode().rstrip("\0").split("\0")
    return int(fields[1]), int(fields[19]), argv


def verify(pid, peer):
    _, peer_start, argv = process(peer, NODE, "PEER")
    check(len(argv) == 2 and Path(argv[0]).resolve(strict=True) == NODE.resolve(strict=True)
          and argv[1] == str(DRIVER), "PEER")
    parent, start, _ = process(pid, EXE, "EXECUTABLE")
    check(parent == peer and start >= peer_start and os.getpgid(pid) == pid, "PARENT")
    for folder in (PROFILE, PROFILE / "profiles" / "local-default"):
        check(folder.is_dir() and folder.resolve() == folder and folder.stat().st_uid == UID, "PROFILE")
    index = read_json(PROFILE / "orca-profile-index.json", UID, "PROFILE")
    check(index["schemaVersion"] == 1 and index["activeProfileId"] == "local-default" and
          len(index["profiles"]) == 1, "PROFILE")
    profile = index["profiles"][0]
    check(profile["id"] == "local-default" and profile["name"] == "Personal" and
          profile["kind"] == "local" and not profile.get("cloud"), "PROFILE")
    return peer_start, start


def join_prompt(action):
    check(set(action) in ({"type", "deviceName", "invite"}, {"type", "deviceName", "invite", "found"})
          and action["deviceName"] == "Test client", "ACTION")
    code = action["invite"]
    check(re.fullmatch(r"DCT1\.[A-Za-z0-9_-]{32,1024}", code), "ACTION")
    data = json.loads(base64.urlsafe_b64decode(code[5:] + "==="), object_pairs_hook=unique)
    check(set(data) == {"offer", "secret", "expiresAt"} and
          re.fullmatch("[0-9a-f]{48}", data["secret"]) and type(data["expiresAt"]) is int
          and data["expiresAt"] > time.time() * 1000, "ACTION")
    offer = data["offer"]
    check(set(offer) == {"name", "address", "port", "teamId", "hostKey"} and
          offer == action.get("found", offer) and offer["name"] == TEAM and offer["address"] == HOST and
          type(offer["port"]) is int and 1024 <= offer["port"] <= 65535 and
          re.fullmatch(UUID4, offer["teamId"]) and
          re.fullmatch(r"[A-Za-z0-9+/]{43}=", offer["hostKey"]), "ACTION")
    return ("Join this LAN team?",
            f"Team: {TEAM}\nHost: {HOST}:{offer['port']}\nHost key prefix: {offer['hostKey'][:12]}\n"
            "Save this connection in this profile and reconnect on startup.")


def prompt(side, action, member):
    kind = action["type"]
    key = "secondHost" if kind == "host" and action.get("name") == SECOND else kind
    if kind == "publish":
        key = action["action"]
        if action.get("taskId") in ("blocked", "forbidden") and key == "task.started":
            key = action["taskId"]
    check(key in ACTIONS[side], "ACTION")
    if kind == "publish":
        allowed = {("1", "task.started"): "one", ("1", "review.requested"): "one",
                   ("1", "task.completed"): "two", ("2", "task.started"): "two",
                   ("2", "review.requested"): "one", ("2", "review.completed"): "one",
                   ("2", "blocked"): "blocked", ("2", "forbidden"): "forbidden"}
        check((side, key) in allowed and action["taskId"] == allowed[side, key] and
              (key not in ("blocked", "forbidden") or action["action"] == "task.started"), "ACTION")
        detail = f"Task: {action['taskId']}\nAction: {action['action']}"
        if key == "review.completed":
            check(set(action) == {"type", "action", "taskId", "reviewId"} and
                  re.fullmatch(UUID4, action["reviewId"]), "ACTION")
            detail += "\nReview: " + action["reviewId"]
        else:
            check(set(action) == {"type", "action", "taskId"}, "ACTION")
        text = ("Share this manual task update?", detail + "\nNo files will be shared.")
    elif kind == "host":
        name = SECOND if key == "secondHost" else TEAM
        check(action == {"type": kind, "name": name, "address": HOST}, "ACTION")
        text = ("Host a LAN team?", f"Team: {name}\nListen on {HOST}. "
                "Save this team in this profile and resume it on startup.")
    elif kind in ("park", "select"):
        check(set(action) == {"type", "teamId"} and isinstance(action["teamId"], str)
              and re.fullmatch(UUID4, action["teamId"]), "ACTION")
        prefix = f"Team ID: {action['teamId']}\n"
        if kind == "park":
            text = ("Save this paused team for later?",
                    prefix + "Keep the pairing on this device. No team will be active.")
        else:
            text = ("Select this saved team?",
                    prefix + "Networking will stay paused until you reconnect.")
    elif kind == "handoff":
        check(set(action) == {"type", "teamId", "sessionId", "recipientId", "taskId", "targetAgent", "intent"}
              and side == "1" and isinstance(member, str) and re.fullmatch("[0-9a-f]{24}", member)
              and action["recipientId"] == member and action["taskId"] == "two"
              and action["targetAgent"] == "codex" and action["intent"] == "test"
              and all(isinstance(action[k], str) and re.fullmatch(UUID4, action[k])
                      for k in ("teamId", "sessionId")), "ACTION")
        text = ("Send a task handoff through the LAN host?",
                f"Team ID: {action['teamId']}\nRecipient device: {member}\nTask: two\nTarget: codex \u00b7 test\n"
                "Include up to 4 team evidence IDs. No files or conversation will be sent. "
                "This cannot start an agent.")
    elif kind == "join":
        text = join_prompt(action)
    elif kind in ("approve", "role", "remove"):
        device = action["id"]
        check(re.fullmatch("[0-9a-f]{24}", device) and member in (None, device), "ACTION")
        expected = {"type": kind, "id": device}
        if kind == "approve":
            expected["role"] = "member"
            text = ("Approve this device?", f"Device: {device}\nRole: member")
        elif kind == "role":
            expected["role"] = "reviewer"
            text = ("Change this team role?", f"Device: {device}\nNew role: reviewer")
        else:
            text = ("Remove this team member?", f"Device: {device}")
        check(action == expected, "ACTION")
    else:
        check(action == {"type": kind}, "ACTION")
        text = {
            "discover": ("Find LAN teams?", "Send a discovery request on the local network."),
            "invite": ("Create an invitation?",
                       "Show a private invitation that allows another device to request access."),
            "stop": ("Pause LAN networking?", "Keep the saved team connection in this profile."),
            "resume": ("Resume LAN networking?", "Reconnect to the team saved in this profile."),
        }[kind]
    return key, text


def children(node, limit="TREE_LIMIT"):
    layer = limit.removesuffix("_LIMIT")
    count = node.get_child_count()
    if count < 0 and hasattr(node, "clear_cache_single"):
        node.clear_cache_single()
    check(count >= 0, layer + "_COUNT_FAILED")
    check(count <= 64, limit)
    for i in range(count):
        child = node.get_child_at_index(i)
        if child is None and hasattr(node, "clear_cache_single"):
            node.clear_cache_single()
        check(child is not None, layer + "_NULL_CHILD")
        yield child


def showing(node):
    states = node.get_state_set()
    return states.contains(Atspi.StateType.SHOWING) and states.contains(Atspi.StateType.VISIBLE)


def drain_events():
    context = GLib.MainContext.default()
    for _ in range(64):
        if not context.pending():
            break
        context.iteration(False)


def native_title(pid):
    def query(*args):
        return subprocess.check_output(
            ["/usr/bin/xdotool", *args], stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            text=True, timeout=2).splitlines()

    try:
        windows = query("search", "--onlyvisible", "--all", "--pid", str(pid), "--name", "^LAN team$")
        return (len(windows) == 1 and windows[0].isdigit() and
                query("getwindowpid", windows[0]) == [str(pid)] and
                query("getwindowname", windows[0]) == ["LAN team"])
    except (OSError, subprocess.SubprocessError):
        return False


def matches_title(pid, name):
    # GTK 3 can expose the message type instead of the X11 window title.
    return name == "LAN team" or (name == "Question" and native_title(pid))


def listen(events):
    def heard(event, *_):
        if len(events) <= 64 and event.source not in events:
            events.append(event.source)

    listener = Atspi.EventListener.new(heard, None)
    for kind in ("window", "object:state-changed:showing", "object:state-changed:focused"):
        check(listener.register(kind), "UNAVAILABLE")
    return listener


def dialog_sources(events):
    for node in tuple(events):
        for _ in range(12):
            if not node:
                break
            if node.get_role_name() in ("alert", "dialog"):
                yield node
                break
            node = node.get_parent()


def exact_button(pid, text, events=()):
    drain_events()
    check(len(events) <= 64, "WINDOW_LIMIT")
    dialogs = []
    for app in children(Atspi.get_desktop(0), "REGISTRY_LIMIT"):
        if app.get_process_id() != pid:
            continue
        for window in children(app, "WINDOW_LIMIT"):
            if window.get_role_name() in ("alert", "dialog") and showing(window):
                check(window.get_process_id() == pid, "WINDOW_OWNER")
                dialogs.append(window)
    for window in dialog_sources(events):
        if (window.get_process_id() == pid and window.get_role_name() in ("alert", "dialog")
                and showing(window) and window not in dialogs):
            check(native_title(pid), "TITLE")
            dialogs.append(window)
    if not dialogs:
        return None
    check(len(dialogs) == 1, "WINDOW_COUNT")
    dialog = dialogs[0]
    check(matches_title(pid, dialog.get_name()), "TITLE")
    labels, buttons = [], {}
    pending = [(dialog, 0)]
    total = 0
    while pending:
        node, depth = pending.pop()
        total += 1
        check(total <= 80, "COUNT_LIMIT")
        check(depth < 12, "DEPTH_LIMIT")
        check(node.get_process_id() == pid, "NODE_OWNER")
        role = node.get_role_name()
        if not showing(node):
            continue
        if role in ("label", "static"):
            label = node.get_name()
            if label:
                labels.append(label)
        elif role == "push button":
            name = node.get_name()
            # GTK may expose the window decoration alongside the two action buttons.
            check(name, "EMPTY_CONTROL")
            check(name in ("Cancel", "Confirm", "Close"), "UNEXPECTED_CONTROL")
            check(name not in buttons, "DUPLICATE")
            buttons[name] = node
            continue
        elif node != dialog:
            check(role in ("filler", "panel", "image", "icon", "separator", "section",
                           "grouping", "redundant object", "title bar"), "OTHER_ROLE")
        pending.extend((child, depth + 1) for child in children(node))
    check(sorted(labels) in (sorted(text), sorted((*text, "LAN team"))), "LABELS")
    check(set(buttons) - {"Close"} == {"Cancel", "Confirm"}, "BUTTON")
    button = buttons["Confirm"]
    states = button.get_state_set()
    check(states.contains(Atspi.StateType.ENABLED) and states.contains(Atspi.StateType.SENSITIVE)
          and button.get_n_actions() == 1 and button.get_action_name(0) == "click", "BUTTON_ACTION")
    return button


def receive(conn):
    data = bytearray()
    while b"\n" not in data:
        part = conn.recv(4096)
        check(part and len(data) + len(part) <= 4096, "BAD_REQUEST")
        data.extend(part)
    check(data.index(b"\n") == len(data) - 1, "BAD_REQUEST")
    msg = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    check(isinstance(msg, dict) and set(msg) == {"pid", "exe", "action", "launch"} and
          type(msg["pid"]) is int and msg["pid"] > 1 and msg["exe"] == str(EXE) and
          isinstance(msg["action"], dict), "BAD_REQUEST")
    # The pinned parent retains the original arguments even if Chromium changes its process title.
    check(msg["launch"] == [str(EXE), "--inspect=0", "--remote-debugging-port=0",
                            "--user-data-dir=" + str(PROFILE), "--lang=en-US",
                            "--ozone-platform=x11", "--password-store=gnome-libsecret"], "PROCESS")
    return msg["pid"], msg["action"]


def serve_request(conn, side, used, member, events):
    peer, uid, _ = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    check(uid == UID and peer > 1, "PEER")
    conn.settimeout(3)
    pid, action = receive(conn)
    handle = os.pidfd_open(pid)
    try:
        return confirm_owned(conn, side, used, member, pid, peer, action, handle, events)
    finally:
        os.close(handle)


def confirm_owned(conn, side, used, member, pid, peer, action, handle, events=()):
    pins = verify(pid, peer)
    key, text = prompt(side, action, member)
    # Permit exactly A -> new B -> paused A. Never approve a repeat against another team.
    if key == "secondHost":
        check("park" in used, "ACTION")
    elif key == "stop" and "secondHost" in used:
        key = "secondStop"
    elif key == "park":
        check("stop" in used, "ACTION")
        if "secondStop" in used:
            check(("firstTeam", action["teamId"]) not in used, "ACTION")
            key = "secondPark"
    elif key == "select":
        check("secondPark" in used and ("firstTeam", action["teamId"]) in used, "ACTION")
    elif key == "resume" and side == "1":
        check("select" in used, "ACTION")
    elif key == "handoff":
        check({"approve", "role", "select", "resume", "task.completed", ("firstTeam", action["teamId"])}
              <= used and "remove" not in used, "ACTION")
    check(key not in used, "ACTION")
    deadline = time.monotonic() + 24
    while time.monotonic() < deadline:
        check(verify(pid, peer) == pins, "PROCESS")
        try:
            button = exact_button(pid, text, events)
            if button is not None:
                check(verify(pid, peer) == pins, "PROCESS")
                check(exact_button(pid, text, events) == button, "AMBIGUOUS")
        except Denied as error:
            transient = error.args[0] in INCOMPLETE or error.args[0] in (
                "EMPTY_CONTROL", "BUTTON", "LABELS", "BUTTON_ACTION")
            if not transient or time.monotonic() + 0.4 >= deadline:
                raise Denied(error.args[0], live_observation(pid)) from error
            time.sleep(0.2)
            continue
        if button is not None:
            check(verify(pid, peer) == pins, "PROCESS")
            check(not select.select([handle], [], [], 0)[0], "PROCESS")
            check(not select.select([conn], [], [], 0)[0], "PEER")
            check(time.monotonic() < deadline, "TIMEOUT")
            used.add(key)
            check(button.do_action(0), "REJECTED")
            if key == "park":
                used.add(("firstTeam", action["teamId"]))
            return action.get("id", member)
        time.sleep(0.12)
    raise Denied("NATIVE_UNREADABLE" if native_title(pid) else "NATIVE_NOT_FOUND", live_observation(pid))


def expired(*_):
    raise Denied("TIMEOUT")


def serve():
    side = guard()
    os.umask(0o177)
    signal.signal(signal.SIGALRM, expired)
    Atspi.init()
    Atspi.set_timeout(3500, 10000)
    Atspi.get_desktop(0)
    events = []
    listener = listen(events)
    used = set()
    member = None
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        server.bind(str(SOCKET))
        info = SOCKET.lstat()
        check(stat.S_ISSOCK(info.st_mode) and info.st_uid == UID and
              stat.S_IMODE(info.st_mode) == 0o600, "PROCESS")
        try:
            server.listen(1)
            # Process GTK registration changes while the desktop launches.
            server.settimeout(0.25)
            for _ in range(32):
                deadline = time.monotonic() + 600
                while True:
                    drain_events()
                    try:
                        conn, _ = server.accept()
                        break
                    except socket.timeout:
                        check(time.monotonic() < deadline, "TIMEOUT")
                with conn:
                    signal.alarm(28)
                    observation = None
                    try:
                        events.clear()
                        conn.sendall(b"READY\n")
                        member = serve_request(conn, side, used, member, events)
                        result = "CONFIRMED"
                    except Denied as error:
                        result = error.args[0]
                        if len(error.args) == 2 and error.args[1] in OBSERVATIONS:
                            observation = error.args[1]
                    except (KeyError, TypeError, ValueError, UnicodeError):
                        result = "BAD_REQUEST"
                    except Exception:
                        result = "UNAVAILABLE"
                    finally:
                        signal.alarm(0)
                        events.clear()
                    check(result in REASONS, "UNAVAILABLE")
                    conn.settimeout(1)
                    conn.sendall((json.dumps({"ok": result == "CONFIRMED", "reason": result, "live": observation}) +
                                  "\n").encode("ascii"))
                    if result != "CONFIRMED":
                        return
        finally:
            if SOCKET.lstat().st_ino == info.st_ino:
                SOCKET.unlink()


if __name__ == "__main__":
    try:
        serve()
    except Exception:
        sys.exit(1)
