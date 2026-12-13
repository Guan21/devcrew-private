"""Read-only comparison of two AT-SPI enumeration paths in a disposable GTK fixture."""
import json
import os
import subprocess
import sys
import time

print("Fixture stage: imports", flush=True)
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
    print("Fixture stage: accessibility", flush=True)
    confirm.Atspi.init()
    confirm.Atspi.set_timeout(3500, 10000)
    confirm.Atspi.get_desktop(0)
    events = []
    listener = confirm.listen(events)
    print("Fixture stage: listener", flush=True)
    with subprocess.Popen([sys.executable, __file__, "fixture"], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL) as proc:
        try:
            deadline = time.monotonic() + 10
            outcomes = set()
            while time.monotonic() < deadline:
                try:
                    button = confirm.exact_button(proc.pid, ("Host a LAN team?", "Controlled fixture"), events)
                    if button is not None:
                        outcomes.add("FOUND")
                        break
                except confirm.Denied as e:
                    outcomes.add(e.args[0] if e.args[0] in confirm.REASONS else "UNAVAILABLE")
                except GLib.Error:
                    outcomes.add("GLIB_ERROR")
                time.sleep(0.2)
            print("Fixture stage: observation", flush=True)
            try:
                direct = confirm.live_observation(proc.pid)
            except GLib.Error:
                direct = "DBUS_ERROR"
            native = confirm.native_title(proc.pid)
            names = []
            for app in confirm.children(confirm.Atspi.get_desktop(0)):
                if app.get_process_id() == proc.pid:
                    for window in confirm.children(app):
                        value = window.get_name()
                        names.append(value if value in ("LAN team", "Question") else "OTHER")
            print(json.dumps({"fixture": "GTK3_ONLY", "indexed": sorted(outcomes),
                              "native": native, "names": names[:2], "direct": direct, "event": bool(events)}))
            if "FOUND" not in outcomes or not native:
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
