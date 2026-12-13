"""Read-only comparison of two AT-SPI enumeration paths in a disposable GTK fixture."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk
import confirm


def display():
    dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.QUESTION, text="Host a LAN team?")
    dialog.set_title("LAN team")
    dialog.format_secondary_text("Controlled fixture")
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    dialog.add_button("Confirm", Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    GLib.timeout_add_seconds(20, lambda: dialog.response(Gtk.ResponseType.CANCEL))
    dialog.run()
    dialog.destroy()


def inspect():
    confirm.Atspi.init()
    confirm.Atspi.set_timeout(3500, 10000)
    confirm.Atspi.get_desktop(0)
    electron = sys.argv[1:] == ["electron"]
    argv = [sys.executable, __file__, "fixture"]
    events = []
    seen = set()
    def heard(event, *_):
        try:
            node = event.source
            for _ in range(12):
                if not node:
                    break
                role = node.get_role_name()
                seen.add(role if role in ("dialog", "alert", "application", "frame", "push button") else "other")
                if role in ("alert", "dialog"):
                    if node not in events and len(events) < 16:
                        events.append(node)
                    break
                node = node.get_parent()
        except GLib.Error:
            pass
    listener = confirm.Atspi.EventListener.new(heard, None)
    for kind in ("window", "object:state-changed:showing", "object:state-changed:focused"):
        listener.register(kind)
    if electron:
        exe = Path(os.environ["RUNNER_TEMP"]) / "fixture/node_modules/electron/dist/electron"
        argv = [str(exe), "--ozone-platform=x11", str(Path(__file__).with_name("dialog-fixture.cjs"))]
    with subprocess.Popen(argv, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL) as proc:
        try:
            deadline = time.monotonic() + 10
            outcomes = set()
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    outcomes.add("EXIT")
                    break
                try:
                    text = ("Host a LAN team?", "Controlled fixture")
                    button = confirm.exact_button(proc.pid, text)
                    if button is not None:
                        outcomes.add("FOUND")
                        break
                    if confirm.exact_button(proc.pid, text, events) is not None:
                        outcomes.add("EVENT_FOUND")
                        break
                except confirm.Denied as e:
                    outcomes.add(e.args[0] if e.args[0] in confirm.REASONS else "UNAVAILABLE")
                except GLib.Error:
                    outcomes.add("GLIB_ERROR")
                time.sleep(0.2)
            try:
                direct = confirm.live_observation(proc.pid)
            except GLib.Error:
                direct = "DBUS_ERROR"
            native = confirm.native_title(proc.pid)
            names = []
            try:
                for app in confirm.children(confirm.Atspi.get_desktop(0)):
                    if app.get_process_id() == proc.pid:
                        for window in confirm.children(app):
                            value = window.get_name()
                            names.append(value if value in ("LAN team", "Question") else "OTHER")
            except (confirm.Denied, GLib.Error):
                names.append("INCOMPLETE")
            print(json.dumps({"fixture": "ELECTRON" if electron else "GTK3_ONLY",
                              "indexed": sorted(outcomes), "native": native, "names": names[:2],
                              "direct": direct, "events": sorted(seen)}))
            if electron and not native:
                sys.exit(1)
        finally:
            if proc.poll() is None:
                proc.terminate()


if __name__ == "__main__":
    if (os.getenv("RUNNER_ENVIRONMENT") != "github-hosted" or
            os.getenv("GITHUB_REPOSITORY") != "Guan21/devcrew-private" or
            os.getenv("GITHUB_ACTIONS") != "true" or os.geteuid() == 0 or
            not os.getenv("DISPLAY") or not os.getenv("DBUS_SESSION_BUS_ADDRESS")):
        sys.exit(2)
    if sys.argv[1:] == ["fixture"]:
        display()
    else:
        inspect()
