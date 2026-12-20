"""Run the existing LAN assertions on two distinct Linux kernels and an isolated virtual Ethernet link."""
import hashlib
import json
import os
import re
import runpy
import signal
import socket
import stat
import subprocess
import sys
from pathlib import Path

suite = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))
require = suite["require"]
command = suite["command"]
DESKTOP_MEMORY_MIB = 3584
VPN_STEPS = ("tunnelSetup", "adapterScope", "privateInvite", "tunnelTraffic",
             "adapterRemoved", "adapterRestored")

GUEST_ERRORS = set("""mounts node network account machineid dbus systembus desktop display keyring accessibility confirm probe
  QUEUE_ASSERTION QUEUE_NO_REPLY HANDOFF_DIGEST HANDOFF_REJECTED
  ENVIRONMENT INSTALLED_SOURCE PLAYWRIGHT LAUNCH WINDOW KEYRING PRELOAD ONBOARDING MAP LAN_TAB RENDERER_SANDBOX
  BEFORE_NATIVE_WINDOW AFTER_NATIVE_WINDOW WINDOW_DEADLINE APP_EXITED DISCOVERY_READY
  DIALOG_HANDSHAKE DIALOG_REPLY DIALOG_RESULT DIALOG_WAIT DIALOG_IO DIALOG_EOF DIALOG_FRAME DIALOG_IPC DIALOG_CLOSED
  DOM_READY OBSERVE_WINDOW WINDOW_IDENTITY WINDOW_SECURITY
  LAUNCH_BINDING DIALOG_EXECUTABLE DIALOG_PARENT DIALOG_WINDOW_OWNER DIALOG_NODE_OWNER
  DIALOG_TITLE DIALOG_LABELS DIALOG_BUTTON
  DIALOG_TREE_LIMIT DIALOG_WINDOW_COUNT DIALOG_DUPLICATE DIALOG_UNEXPECTED_CONTROL
  DIALOG_TREE_PENDING DIALOG_WINDOW_LIMIT DIALOG_DEPTH_LIMIT DIALOG_COUNT_LIMIT DIALOG_REGISTRY_LIMIT
  DIALOG_REGISTRY_COUNT_FAILED DIALOG_WINDOW_COUNT_FAILED DIALOG_TREE_COUNT_FAILED
  DIALOG_REGISTRY_NULL_CHILD DIALOG_WINDOW_NULL_CHILD DIALOG_TREE_NULL_CHILD
  DIALOG_EMPTY_CONTROL DIALOG_OTHER_ROLE DIALOG_BUTTON_ACTION
  DIALOG_NATIVE_UNREADABLE DIALOG_NATIVE_NOT_FOUND EARLY_BUSY EARLY_DENIED EARLY_INVALID EARLY_UNAVAILABLE
  IDLE ADAPTER_LABEL TASK_VIEW RESTART RESTART_QUIT RESTART_STATE INPUT STATUS COMMAND DIALOG_SOCKET DIALOG
  STATUS_HOST_TIMEOUT STATUS_HOST_BUSY STATUS_HOST_CLOSED STATUS_HOST_CALL
  STATUS_CLIENT_TIMEOUT STATUS_CLIENT_BUSY STATUS_CLIENT_CLOSED STATUS_CLIENT_CALL
  STATUS_CLIENT_BRIDGE STATUS_CLIENT_CRASH STATUS_CLIENT_NAVIGATED STATUS_CLIENT_CONTEXT STATUS_CLIENT_EXITED
  STATUS_HOST_BRIDGE STATUS_HOST_CRASH STATUS_HOST_NAVIGATED STATUS_HOST_CONTEXT STATUS_HOST_EXITED
  ADAPTER_SINGLE ADAPTER_ADDED ADAPTER_PICK ADAPTER_RESTORED
  TASK_HOST_STATE TASK_HOST_PANEL TASK_HOST_LIST TASK_HOST_ROWS
  TASK_CLIENT_STATE TASK_CLIENT_PANEL TASK_CLIENT_LIST TASK_CLIENT_ROWS
  MAP_ENTRY MAP_OPEN MAP_TABS MAP_PERSONAL_TAB MAP_PERSONAL_SELECTED MAP_PANEL
  MAP_ACCESS MAP_HANDOFF MODE_PERSONAL MODE_TEAM MAP_PREVIEW MAP_HISTORY MAP_ACTIVITY MAP_PROGRESS MAP_EVIDENCE MAP_BEFORE_PAUSE MAP_SUSPENDED MAP_RESUMED
  ACTION QUIT DIALOG_FAILED DIALOG_BAD_REQUEST DIALOG_PEER DIALOG_PROCESS DIALOG_PROFILE
  DIALOG_ACTION DIALOG_AMBIGUOUS DIALOG_MISMATCH DIALOG_UNAVAILABLE DIALOG_TIMEOUT
  DIALOG_REJECTED interface rootdisk address route vpn
  VPN_IP_TOOL VPN_WG_TOOL VPN_MODULE VPN_LINK VPN_CONFIG VPN_PUBLIC VPN_INPUT VPN_PEER
  VPN_UP VPN_ADDRESS VPN_ROUTE VPN_ROUTE_PROOF VPN_ROUTES VPN_DEFAULT VPN_UNEXPECTED""".split())


def check_message(raw):
    if raw.startswith(b"ERROR:"):
        raise RuntimeError(raw.decode("ascii").strip()[6:])
    return suite["checked_reply"](json.loads(raw))


def add_guest_diagnostics(report, error):
    if getattr(error, "renderer_exit", None):
        report["rendererExit"] = error.renderer_exit
    raw = getattr(error, "guest", {})
    clean = {}
    signature = raw.get("exitSignature")
    if signature in ("SIGILL", "SIGTRAP", "SIGBUS", "SIGSEGV", "SIGABRT", "SIGKILL", "EXIT", "OTHER"):
        clean["exitSignature"] = signature
    stage = raw.get("crashStage")
    if isinstance(stage, str) and stage in GUEST_ERRORS:
        clean["crashStage"] = stage
    for key, cap in (("elapsedSeconds", 3600), ("crashSeconds", 3600), ("oomKillDelta", 255)):
        value = raw.get(key)
        if type(value) is int and 0 <= value <= cap:
            clean[key] = value
    for key in ("minShmMiB", "minAvailableMiB"):
        value = raw.get(key)
        if type(value) is int and 0 <= value <= 4096 and (value & (value - 1)) == 0:
            clean[key] = value
    if clean:
        report["guest"] = clean


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def kvm_status():
    import fcntl

    try:
        fd = os.open("/dev/kvm", os.O_RDWR)
    except FileNotFoundError:
        return "NO_DEVICE"
    except PermissionError:
        return "NO_ACCESS"
    except OSError:
        return "OPEN_FAILED"
    try:
        if not stat.S_ISCHR(os.fstat(fd).st_mode):
            return "NOT_CHAR_DEVICE"
        # KVM_GET_API_VERSION on Linux x86_64. No VM is created.
        return "READY" if fcntl.ioctl(fd, 0xAE00) == 12 else "API_MISMATCH"
    except OSError:
        return "IOCTL_FAILED"
    finally:
        os.close(fd)


def select_accelerator(required):
    if not required:
        return ("kvm" if os.access("/dev/kvm", os.R_OK | os.W_OK) else "tcg"), None
    status = kvm_status()
    if status != "READY":
        return None, "KVM_" + status
    return "kvm", None


def guest_cpus(accel, desktop):
    # Keep the CPU model fixed while comparing two vCPUs against the one-vCPU desktop run.
    return 2


def guest_model(accel, desktop):
    if accel == "kvm":
        return "host"
    # Isolate the desktop renderer from TCG's variable maximum feature set.
    return "Nehalem" if desktop else "max"


def guest_acceleration(accel, desktop):
    # Compare TCG scheduling without changing guest CPU count, ISA or application options.
    if desktop and accel == "tcg" and os.getenv("QA_TCG_SINGLE") == "true":
        return "tcg,thread=single"
    return accel


def start(root, endpoint, n, accel, desktop):
    vm = [
        "/usr/bin/qemu-system-x86_64", "-no-user-config", "-nodefaults",
        "-machine", "q35", "-accel", guest_acceleration(accel, desktop), "-cpu", guest_model(accel, desktop),
        "-smp", str(guest_cpus(accel, desktop)), "-m", str(DESKTOP_MEMORY_MIB) if desktop else "1152", "-no-reboot",
        "-display", "none", "-monitor", "none", "-serial", "null",
        "-device", "virtio-serial-pci", "-chardev", "stdio,id=ctl,signal=off",
        "-device", "virtserialport,chardev=ctl,name=team.probe,nr=1",
        "-kernel", str(root / "vmlinuz"), "-initrd", str(root / "ramfs.cpio"),
        "-append", f"console=ttyS0,115200 quiet loglevel=0 panic=1 net.ifnames=0 vmnode={n} desktop={int(desktop)}",
        "-netdev", f"socket,id=link,fd={endpoint.fileno()}",
        "-device", f"virtio-net-pci,netdev=link,mac=52:54:00:12:34:0{n}",
        "-object", "rng-random,filename=/dev/urandom,id=rng",
        "-device", "virtio-rng-pci,rng=rng",
    ]
    if desktop:
        vm.extend(["-drive", f"file={root}/guest.raw,format=raw,if=virtio,snapshot=on"])
    with (root / f"qemu-{n}.log").open("xb") as err:
        return subprocess.Popen(vm, pass_fds=(endpoint.fileno(),), cwd=root,
                                env={"PATH": os.defpath, "TMPDIR": str(root)},
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err)


def boot_id(proc):
    for _ in range(128):
        line = proc.stdout.readline(4096).strip()
        require(line)
        if re.fullmatch(rb"BOOT:[0-9a-f-]{36}", line):
            return line
        if line.startswith(b"ERROR:"):
            check_message(line)
        if line in (b"FAIL:interface", b"FAIL:rootdisk", b"FAIL:address", b"FAIL:route", b"FAIL:node"):
            raise RuntimeError(line.decode("ascii").split(":")[1])
    raise RuntimeError("boot")


def tunnel_reply(proc):
    line = proc.stdout.readline(128)
    if line.startswith(b"FAIL:"):
        code = line[5:].strip().decode("ascii", "replace")
        raise RuntimeError(code if code in GUEST_ERRORS and code.startswith("VPN_") else "VPN_UNEXPECTED")
    return line


def connect_tunnel(processes):
    # Exchange public peer identifiers over the isolated control pipes.
    peers = [tunnel_reply(proc) for proc in processes]
    require(len(peers) == 2 and peers[0] != peers[1])
    require(all(re.fullmatch(rb"[A-Za-z0-9+/]{43}=\n", key) for key in peers))
    for proc, key in zip(processes, reversed(peers)):
        proc.stdin.write(key)
        proc.stdin.flush()
    for proc in processes:
        require(tunnel_reply(proc) == b"VPN_READY\n")


def tunnel_command(proc, operation):
    expected = {"PROOF": b"VPN_VERIFIED\n", "DROP": b"VPN_DROPPED\n", "RESTORE": b"VPN_RESTORED\n"}
    require(operation in expected)
    proc.stdin.write(f"VPN_{operation}\n".encode("ascii"))
    proc.stdin.flush()
    require(proc.stdout.readline(128) == expected[operation])


def main():
    _, ids = suite["guard"]()
    require(os.geteuid() != 0)
    root = Path(os.environ["RUNNER_TEMP"])
    desktop = os.getenv("VM_MODE") == "desktop"
    collaboration = os.getenv("VM_MODE") == "collaboration"
    vpn = os.getenv("VM_MODE") == "vpn"
    probe = sys.argv[1:] == ["--check-kvm"]
    required = probe or sys.argv[1:] == ["--require-kvm"]
    require(not sys.argv[1:] or (required and desktop))
    if required and os.getenv("QA_TCG_SINGLE") == "true":
        accel, error = None, "KVM_CONFLICTING_OPTIONS"
    else:
        accel, error = select_accelerator(required)
    if error:
        blocked = {**ids, "status": "BLOCKED", "errorCategory": error, "checks": {},
                   "accelerator": "NOT_RUN", "kvmRequired": True, "preflight": probe}
        with (root / "lan-vm.json").open("x", encoding="utf-8") as out:
            json.dump(blocked, out, indent=2)
        print(blocked["errorCategory"])
        return 1
    if probe:
        print("KVM_API_READY")
        return 0
    checks = dict.fromkeys(("boot", "ready", *suite["STEPS"]), "NOT_RUN")
    checks.update(dict.fromkeys(("roleChange", "revokedResume"), "NOT_RUN"))
    if desktop or collaboration or vpn:
        checks.update(dict.fromkeys(suite["ACCESS_STEPS"], "NOT_RUN"))
    if vpn:
        del checks["discovery"]
        checks.update(dict.fromkeys(VPN_STEPS, "NOT_RUN"))
    if not desktop:
        checks["inviteReplay"] = "NOT_RUN"
    report = {**ids, "status": "FAIL", "checks": checks, "errorCategory": "NONE",
              "accelerator": accel, "qemuAcceleration": guest_acceleration(accel, desktop), "cpuModel": guest_model(accel, desktop), "vcpusPerGuest": guest_cpus(accel, desktop), "distinctGuestKernels": False,
              "scope": {"network": "QEMU_SOCKETPAIR", "component": "LAN_CONTROLLER",
                        "physicalLAN": "NOT_RUN", "windows": "NOT_RUN",
                        "installedDesktop": "NOT_RUN", "nativeKeyStore": "NOT_RUN"}}
    sequential = desktop and accel == "tcg"
    if vpn:
        report["scope"].update(tunnel="WIREGUARD", prefixLength=32, discovery="INVITE_ONLY",
                               desktopConsent="NOT_RUN", externalGateway="NOT_RUN")
    if desktop:
        report.update(kvmRequired=required, memoryMiBPerGuest=DESKTOP_MEMORY_MIB,
                      bootOrder="SEQUENTIAL" if sequential else "PARALLEL")
    if collaboration:
        checks.update(dict.fromkeys(("fourTasks", *suite["OWNER_STEPS"], *suite["DEPENDENCY_STEPS"],
                                     *suite["SHARING_STEPS"],
                                     "crossGuestApi",
                                     "offlineOverlap", "handoffBytes", "manualHandoff", "taskCompletion",
                                     "overlapRestored", "staleSessions", "replayedEvidence"), "NOT_RUN"))
        report["scope"].update(agentExecution="EXTERNAL", fileChanges="OFFLINE_FIXTURE",
                               handoff="TEST_CHANNEL", queueApi="GUEST_ETHERNET",
                               activity="CONTROLLER_COMMANDS", targetedHandoff="LAN_CONTROLLER",
                               overlapDecisions="HOST_CONTROLLER", taskDependencies="HOST_CONTROLLER",
                               dependencyUi="NOT_RUN", taskOwnership="LAN_CONTROLLER", ownershipUi="NOT_RUN",
                               overlapUi="NOT_RUN", desktopConsent="NOT_RUN")
    stage = "boot"
    processes = []

    def step(next_stage, result="PASS"):
        nonlocal stage
        require(next_stage in checks and result in ("PASS", "NOT_RUN"))
        checks[stage] = result
        stage = next_stage

    signal.signal(signal.SIGALRM, suite["expired"])
    signal.signal(signal.SIGTERM, suite["expired"])
    signal.alarm(900 if desktop else 300)
    try:
        if desktop:
            report["scope"]["component"] = "LINUX_DEB"
            report["debSha256"] = digest(root / "desktop.deb")
            install = dict(s.split("=", 1) for s in (root / "desktop-install.txt").read_text().splitlines())
            require(install["DEB_SHA256"] == report["debSha256"] and
                    install["PRODUCT_SHA"] == ids["PRODUCT_SHA"] and
                    install["PRODUCT_TREE"] == ids["PRODUCT_TREE"])
            require(install["HELPER_MODE"] in ("4755", "755"))
            report["suidFallback"] = "PRESENT" if install["HELPER_MODE"] == "4755" else "UNAVAILABLE"
            report["rendererIsolation"] = "NOT_RUN"
            report["checks"]["map"] = report["checks"]["restart"] = "NOT_RUN"
            checks["adapterTransition"] = checks["reviewPreview"] = checks["reviewCompletion"] = "NOT_RUN"
            checks.update(dict.fromkeys(("projectPark", "projectIsolation", "projectSelect"), "NOT_RUN"))
            checks["accessDisplay"] = checks["revokedAccessDisplay"] = "NOT_RUN"
            checks["desktopHandoff"] = checks["handoffDisplay"] = checks["handoffCleared"] = "NOT_RUN"
            checks["modeReturn"] = checks["mapSuspended"] = checks["mapAfterReconnect"] = "NOT_RUN"
        report["kernelSha256"] = digest(root / "vmlinuz")
        report["ramfsSha256"] = digest(root / "ramfs.cpio")
        left, right = socket.socketpair()
        boot = []
        with left, right:
            for i, endpoint in enumerate((left, right), 1):
                processes.append(start(root, endpoint, i, accel, desktop))
                if desktop:
                    processes[-1].desktop_side = "HOST" if i == 1 else "CLIENT"
                # Avoid two simultaneous kernel boots under software emulation.
                if sequential:
                    boot.append(boot_id(processes[-1]))
        if not boot:
            boot = [boot_id(proc) for proc in processes]
        require(boot[0] != boot[1])
        report["distinctGuestKernels"] = True
        if vpn:
            step("tunnelSetup")
            connect_tunnel(processes)
        step("ready")
        for proc in processes:
            if desktop:
                require(suite["desktop_reply"](proc, "ready") == {"ready": True})
                continue
            line = proc.stdout.readline(2048).strip()
            if line.startswith(b"FAIL:node"):
                raise RuntimeError("node")
            require(check_message(line) == {"ready": True})
        if desktop:
            report["scope"].update(installedDesktop="PASS_ENTRY_ONLY", nativeKeyStore="AVAILABLE")
            report["rendererIsolation"] = "PASS"
            step("adapterTransition")
            require(command(processes[0], "adapterTransition") == {"selected": True})
        step("isolation")
        report["appsStopped"] = 0
        report["guestsPoweredOff"] = 0

        def shutdown(proc):
            marker = proc.stdout.readline(256).strip()
            if desktop and marker != b"HALTED":
                suite["wire_failure"](proc, "halted", "PROBE" if b"ERROR:probe" in marker else "HALT")
            require(marker == b"HALTED")
            report["appsStopped"] += 1
            require(proc.wait(timeout=40) == 0)
            report["guestsPoweredOff"] += 1

        def restart(host, client):
            step("map")
            for proc in (host, client):
                require(command(proc, "map") == {"visible": True})
            step("modeReturn")
            require(command(client, "modeReturn") == {"restored": True})
            step("restart")
            require(command(client, "restart") == {"restarted": True})

        suite["exercise"](*processes, step, guest_shutdown=shutdown,
                          desktop_restart=restart if desktop else None, extended=True,
                          collaboration=report["scope"] if collaboration else None,
                          vpn=tunnel_command if vpn else None)
        if desktop:
            report["scope"].update(installedDesktop="PASS_VM_PAIR", nativeKeyStore="PASS")
        checks[stage] = "PASS"
    except BaseException as error:
        checks[stage] = "FAIL"
        if desktop:
            add_guest_diagnostics(report, error)
            if isinstance(error, TimeoutError) and hasattr(error, "poll"):
                report["poll"] = error.poll
        reason = error.args[0] if error.args and isinstance(error.args[0], str) else ""
        if len(error.args) == 2 and error.args[1] in ("NO_BUS", "NO_REGISTRY", "NO_MAIN", "MAIN_EMPTY", "MAIN_WINDOWS", "MAIN_DIALOG"):
            report["liveObservation"] = error.args[1]
        if (reason in ("TASK_HOST_PANEL", "TASK_CLIENT_PANEL") and len(error.args) == 2
                and error.args[1] in ("MAP_CLOSED", "MAP_DIALOG", "MAP_INACTIVE", "MAP_TAB_UNKNOWN",
                                      "MAP_HIDDEN", "MAP_VISIBLE_LATE", "MAP_INSPECTION_FAILED")):
            report["panelObservation"] = error.args[1]
        if (reason == "DISCOVERY_READY" and len(error.args) == 2 and error.args[1] in (
                "MAP_CLOSED", "MAP_DIALOG", "MAP_INACTIVE", "MAP_TAB_UNKNOWN", "MAP_HIDDEN",
                "MAP_INSPECTION_FAILED", "SETUP_BUSY", "SETUP_ALERT", "SETUP_ABSENT", "SETUP_VISIBLE_LATE",
                "RENDERER_CRASH", "RENDERER_CONTEXT", "RENDERER_NAVIGATED", "RENDERER_CLOSED")):
            report["discoveryObservation"] = error.args[1]
        if (reason == "DIALOG_IPC" and len(error.args) == 2
                and error.args[1] in ("CRASH", "CLOSED", "BRIDGE", "CONTEXT", "NAVIGATED", "TIMEOUT", "CALL")):
            report["rendererObservation"] = error.args[1]
        if desktop and reason in suite["WIRE_ERRORS"] and hasattr(error, "wire"):
            report["wire"] = error.wire
            report["errorCategory"] = reason
        else:
            report["errorCategory"] = reason if reason in GUEST_ERRORS else stage
        report["errorClass"] = type(error).__name__ if type(error).__name__ in (
            "RuntimeError", "TimeoutError", "TimeoutExpired", "BrokenPipeError", "JSONDecodeError"
        ) else "OTHER"
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        clean = True
        for proc in processes:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=5)
                proc.stdin.close()
                proc.stdout.close()
            except Exception:
                clean = False
        checks["cleanup"] = "PASS" if clean else "FAIL"
        if not clean and report["errorCategory"] == "NONE":
            report["errorCategory"] = "cleanup"
        if report["errorCategory"] == "NONE":
            if vpn:
                report["status"] = "PASS" if all(v == "PASS" for v in checks.values()) else "FAIL"
            else:
                report["status"] = "PASS" if checks["discovery"] == "PASS" and report.get("suidFallback") != "UNAVAILABLE" else "PASS_WITH_GAPS"
        with (root / "lan-vm.json").open("x", encoding="utf-8") as out:
            json.dump(report, out, indent=2)
    return int(report["status"] == "FAIL")


if __name__ == "__main__":
    sys.exit(main())
