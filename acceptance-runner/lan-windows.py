"""Windows Server controller pair. No installer or desktop acceptance is claimed."""
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import subprocess
import sys
import threading
import time

suite = runpy.run_path(str(Path(__file__).with_name("lan-isolated.py")))
require = suite["require"]
SUBNET = "192.168.93.0/24"
BASE = "mcr.microsoft.com/windows/servercore:ltsc2022"
STEPS = ("engine", "image", "network", "containers", "ready", "isolation", "hosting",
         "discovery", "inviteReplay", "approval", "liveTasks", "roleDenial", "roleChange",
         "review", "reconnect", "revocation", "revokedResume", "shutdown", "cleanup")


def guard():
    require(sys.platform == "win32" and sys.getwindowsversion().build == 20348)
    require(all(os.getenv(k) == v for k, v in {
        "GITHUB_REPOSITORY": "Guan21/devcrew-private", "GITHUB_ACTIONS": "true",
        "GITHUB_EVENT_NAME": "workflow_dispatch", "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Windows", "ORCA_BACKGROUND_LAUNCH": "1"}.items()))
    ids = {key: os.environ[key] for key in ("PRODUCT_SHA", "PRODUCT_TREE", "GITHUB_SHA", "GITHUB_RUN_ID")}
    require(all(re.fullmatch(r"[1-9]\d{0,19}" if key == "GITHUB_RUN_ID" else r"[a-f0-9]{40}", value)
                for key, value in ids.items()))
    root = Path(os.environ["RUNNER_TEMP"])
    require(root.is_absolute() and root.is_dir())
    return root, ids


def check_network(net):
    require(net["Driver"] == "private" and net["Internal"] is True)
    require([item.get("Subnet") for item in net["IPAM"]["Config"]] == [SUBNET])


def ready(proc):
    line = proc.stdout.readline(256)
    require(line.endswith(b"\n"))
    data = json.loads(line)
    require(isinstance(data, dict) and set(data) == {"ready"} and data["ready"] is True)


def verdict(state, expected):
    adapter = state["adapter"]
    require(adapter in ("VIRTUAL", "MISSING", "UNSUITABLE", "AVAILABLE"))
    if state["addresses"] == [expected] and adapter == "AVAILABLE":
        return "MATCH"
    if state["addresses"]:
        return "MISMATCH"
    return "FILTERED" if adapter == "VIRTUAL" else "NO_ADDRESS_" + adapter


def inspect_adapter(proc, expected):
    deadline = time.monotonic() + 8
    while True:
        state = suite["act"](proc, "interface", expected=expected)
        require(state["mode"] == "idle" and state["identity"] is False)
        result = verdict(state, expected)
        if result == "MATCH" or time.monotonic() >= deadline:
            return result
        time.sleep(0.4)


def check_filtered(proc, expected):
    refusal = suite["command"](proc, "host", name=suite["TEAM"], address=expected)
    require(refusal.get("error") == "network" and refusal["mode"] == "idle")
    scan = suite["act"](proc, "discover")
    require(scan["addresses"] == [] and scan["discovered"] == [])
    state = suite["act"](proc, "interface", expected=expected)
    require(state["mode"] == "idle" and not state["identity"] and verdict(state, expected) == "FILTERED")


def main():
    root, ids = guard()
    checks = dict.fromkeys(STEPS, "NOT_RUN")
    report = {**ids, "checks": checks, "status": "FAIL", "errorCategory": "NONE",
              "scope": {"component": "WINDOWS_LAN_CONTROLLER", "network": "WINDOWS_PRIVATE_CONTAINERS",
                        "installedDesktop": "NOT_RUN", "physicalLAN": "NOT_RUN",
                        "nativeKeyStore": "NOT_RUN", "separateKernels": False},
              "controllersStopped": 0}
    stage = "engine"
    name = "dc-" + secrets.token_hex(12)
    network = None
    processes = {}
    docker = [shutil.which("docker.exe"), "--host=npipe:////./pipe/docker_engine"]
    options = dict(shell=False, creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.PIPE,
                   stderr=subprocess.PIPE)

    def run(*args, timeout=35):
        result = subprocess.run([*docker, *args], timeout=timeout, stdin=subprocess.DEVNULL, **options)
        if result.returncode:
            message = result.stderr.lower()
            report["dockerFailure"] = next((label for token, label in (
                (b"not supported", "UNSUPPORTED"), (b"not found", "NOT_FOUND"),
                (b"access is denied", "ACCESS"), (b"invalid", "INVALID"),
                (b"failed to create", "CREATE"), (b"not running", "STOPPED"),
                (b"not implemented", "UNIMPLEMENTED"), (b"no such", "MISSING"))
                if token in message), "OTHER")
            raise RuntimeError()
        return result.stdout.decode("utf-8").strip()

    def step(next_stage, result="PASS"):
        nonlocal stage
        require(next_stage in checks and result in ("PASS", "NOT_RUN"))
        checks[stage] = result
        stage = next_stage

    def expired():
        for proc in list(processes.values()):
            if proc.poll() is None:
                proc.kill()

    timer = threading.Timer(175, expired)
    try:
        require(docker[0] and run("version", "--format", "{{.Server.Os}}") == "windows")
        step("image")
        image = json.loads(run("image", "inspect", BASE))[0]
        require(image["Os"] == "windows" and image["Architecture"] == "amd64")
        require(re.fullmatch("sha256:[0-9a-f]{64}", image["Id"]))
        report["baseImage"] = image["Id"]
        inputs = root / "pair"
        require({p.name for p in inputs.iterdir()} == {"node.exe", "probe.cjs"})
        for file in inputs.iterdir():
            require(file.is_file() and not file.is_symlink())
            with file.open("rb") as handle:
                report[file.stem + "Sha256"] = hashlib.file_digest(handle, "sha256").hexdigest()
        (inputs / "Dockerfile").write_text(
            f"FROM {BASE}\nCOPY node.exe probe.cjs C:/qa/\nUSER ContainerUser\n", encoding="ascii")
        run("build", "--pull=false", "--isolation=process", "-t", name, str(inputs), timeout=120)
        step("network")
        network = run("network", "create", "--driver", "private", "--internal", "--subnet", SUBNET, name)
        require(re.fullmatch("[a-f0-9]{64}", network))
        check_network(json.loads(run("network", "inspect", network))[0])
        step("containers")
        timer.start()
        for side in ("host", "client"):
            proc = subprocess.Popen(
                [*docker, "run", "--interactive", "--pull=never", "--log-driver=none",
                 "--user", "ContainerUser", "--isolation=process", "--name", name+"-"+side,
                 "--network", name, "--env", "ORCA_BACKGROUND_LAUNCH=1",
                 name, r"C:\qa\node.exe", r"C:\qa\probe.cjs"],
                stdin=subprocess.PIPE, **options)
            processes[name+"-"+side] = proc
        step("ready")
        addresses = []
        for container, proc in processes.items():
            ready(proc)
            info = json.loads(run("inspect", container))[0]
            require(info["Config"]["User"] == "ContainerUser" and not info["Mounts"])
            require(not info["HostConfig"]["PortBindings"] and not info["HostConfig"]["PublishAllPorts"])
            links = info["NetworkSettings"]["Networks"]
            require(list(links) == [name] and links[name]["NetworkID"] == network)
            address = links[name]["IPAddress"]
            require(ipaddress.ip_address(address) in ipaddress.ip_network(SUBNET))
            addresses.append(address)
        step("isolation")
        require(len(set(addresses)) == 2)
        pair = list(zip(processes.values(), addresses, strict=True))
        report["adapters"] = [inspect_adapter(proc, address) for proc, address in pair]
        if report["adapters"] == ["FILTERED", "FILTERED"]:
            report["bridgeDenial"] = "FAIL"
            for proc, address in pair:
                check_filtered(proc, address)
            report["bridgeDenial"] = "PASS"
            for proc, _ in pair:
                require(suite["command"](proc, "quit") == {"stopped": True})
                proc.stdin.close()
                require(proc.wait(timeout=15) == 0)
                report["controllersStopped"] += 1
        require(report["adapters"] == ["MATCH", "MATCH"])
        suite["exercise"](*processes.values(), step, extended=True)
        report["controllersStopped"] = 2
        checks[stage] = "PASS"
    except Exception as error:
        checks[stage] = "FAIL"
        report["errorCategory"] = stage
        report["errorClass"] = type(error).__name__ if type(error) in (
            RuntimeError, TimeoutError, ValueError, KeyError, json.JSONDecodeError,
            subprocess.TimeoutExpired, FileNotFoundError) else "OTHER"
    finally:
        timer.cancel()
        clean = True
        for container, proc in processes.items():
            try:
                if proc.poll() not in (None, 0):
                    report["controllerExit"] = "NONZERO"
                    if proc.returncode == 125:
                        report["controllerExit"] = "DOCKER_LAUNCH_FAILED"
                run("rm", "--force", container)
                proc.wait(timeout=12)
            except Exception:
                clean = False
        if network and re.fullmatch("[a-f0-9]{64}", network):
            try:
                run("network", "rm", network)
            except Exception:
                clean = False
        checks["cleanup"] = "PASS" if clean else "FAIL"
        if not clean and report["errorCategory"] == "NONE":
            report["errorCategory"] = "cleanup"
        if report["errorCategory"] == "NONE":
            require(all(checks[key] == "PASS" for key in STEPS if key != "discovery"))
            report["status"] = "PASS" if checks["discovery"] == "PASS" else "PASS_WITH_GAPS"
        with (root / "windows-pair.json").open("x", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2)
    return int(report["status"] == "FAIL")


if __name__ == "__main__":
    sys.exit(main())
