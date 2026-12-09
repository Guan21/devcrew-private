#!/usr/bin/env python3
"""Real local-model provisioning for disposable hosted macOS acceptance only."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import pwd
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
import urllib.request


CODEX_ARCHIVES = {
    "arm64": ("aarch64", 99551880, "61c4d9a92521bdb42b0c1d9f87c673f6da628a06de5945cbdd9a0010632f6d10"),
    "x86_64": ("x86_64", 108640069, "562a1aea0e5686283a467687d268ae33705f02fd4d40f1bc4110a415c5c1c7b1"),
}
OLLAMA_ARCHIVE = (191122583, "f6eb3742fafa6ed9bfe337ddcb8047a4fc369bb75f4eb4097761624e19c012ac")
CONFIG = '''model = "qwen3:0.6b-q4_K_M"
model_provider = "acceptance_local_ollama"
model_context_window = 6144
web_search = "disabled"
approval_policy = "never"
sandbox_mode = "read-only"
notify = []

[features]
shell_tool = false
hooks = false
plugins = false
plugin_hooks = false
apps = false
multi_agent = false
multi_agent_v2 = false

[model_providers.acceptance_local_ollama]
name = "Local Ollama (installed UI acceptance)"
base_url = "http://127.0.0.1:11434/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
'''


def write_json(path, value):
    Path(path).write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def hosted_guard():
    if (os.environ.get("GITHUB_ACTIONS") != "true" or
            os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            os.environ.get("RUNNER_OS") != "macOS" or sys.platform != "darwin"):
        raise RuntimeError("Only disposable GitHub-hosted macOS runners are supported")
    if not os.environ.get("RUNNER_TEMP"):
        raise RuntimeError("RUNNER_TEMP is required")


def checked_root(value):
    temporary = Path(os.environ["RUNNER_TEMP"]).resolve()
    root = Path(value).resolve()
    if root == temporary or not root.is_relative_to(temporary):
        raise RuntimeError("Provider root must be a child of RUNNER_TEMP")
    return root


def download(root, url, target, expected_size, expected_sha):
    if not (url.startswith("https://github.com/") or url.startswith("https://registry.ollama.ai/")):
        raise RuntimeError("Unexpected asset origin")
    target.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    size = 0
    with urllib.request.urlopen(url, timeout=120) as response, target.open("xb") as output:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > expected_size:
                raise RuntimeError("Asset exceeds pinned length")
            digest.update(chunk)
            output.write(chunk)
    actual = digest.hexdigest()
    receipt = {"url": url, "file": str(target), "bytes": size, "sha256": actual}
    with (root / "download-fingerprints.jsonl").open("a", encoding="utf-8") as output:
        output.write(json.dumps(receipt) + "\n")
    if size != expected_size or actual != expected_sha:
        raise RuntimeError("Asset fingerprint mismatch: " + str(target))


def extract_checked(archive, destination):
    destination.mkdir()
    links = []
    expanded = 0
    count = 0
    with tarfile.open(archive, "r:gz") as source:
        for member in source:
            count += 1
            path = PurePosixPath(member.name)
            if count > 20000 or path.is_absolute() or ".." in path.parts or "\\" in member.name:
                raise RuntimeError("Unsafe archive entry")
            target = destination.joinpath(*path.parts)
            if not target.resolve().is_relative_to(destination):
                raise RuntimeError("Archive entry escapes extraction root")
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                expanded += member.size
                if expanded > 3 * 1024 ** 3:
                    raise RuntimeError("Archive expansion exceeds bound")
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(member) as contents, target.open("xb") as output:
                    shutil.copyfileobj(contents, output)
                target.chmod(0o755 if member.mode & 0o111 else 0o644)
            elif member.issym():
                links.append((target, member.linkname))
            else:
                raise RuntimeError("Unsupported archive member type")
    for target, link in links:
        if PurePosixPath(link).is_absolute() or "\\" in link:
            raise RuntimeError("Unsafe archive symlink")
        resolved = (target.parent / link).resolve()
        if not resolved.is_relative_to(destination) or not target.parent.resolve().is_relative_to(destination):
            raise RuntimeError("Archive symlink escapes extraction root")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(link)


class ProcBsdInfo(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint32) for name in (
        "flags", "status", "xstatus", "pid", "ppid", "uid", "gid", "ruid", "rgid", "svuid", "svgid", "reserved"
    )] + [("comm", ctypes.c_char * 16), ("name", ctypes.c_char * 32)] + [
        (name, ctypes.c_uint32) for name in ("nfiles", "pgid", "jobc", "tdev", "tpgid")
    ] + [("nice", ctypes.c_int32), ("startSec", ctypes.c_uint64), ("startUsec", ctypes.c_uint64)]


def process_identity(pid):
    lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    lib.proc_pidinfo.restype = ctypes.c_int
    lib.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    lib.proc_pidpath.restype = ctypes.c_int
    info = ProcBsdInfo()
    length = lib.proc_pidinfo(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info))
    if length == 0:
        if ctypes.get_errno() in (3, 0):  # ESRCH; zero with no data also requires a separate absence observation.
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return None
        raise RuntimeError("Process identity unavailable")
    if length != ctypes.sizeof(info) or info.pid != pid:
        raise RuntimeError("Unexpected proc_bsdinfo shape")
    path = ctypes.create_string_buffer(4096)
    if lib.proc_pidpath(pid, path, len(path)) <= 0:
        if info.status == 5:
            return {"pid": pid, "startSec": info.startSec, "startUsec": info.startUsec, "status": info.status, "exitedZombie": True}
        raise RuntimeError("Process executable identity unavailable")
    return {"pid": pid, "startSec": info.startSec, "startUsec": info.startUsec,
            "status": info.status, "exitedZombie": info.status == 5,
            "executable": os.fsdecode(path.value)}


def same_identity(actual, retained):
    return (actual is not None and all(actual.get(key) == retained.get(key)
            for key in ("pid", "startSec", "startUsec", "executable")))


def stop_provider(root):
    retained = json.loads((root / "server-identity.json").read_text())
    executable = Path(retained["executable"]).resolve()
    if not executable.is_relative_to(root):
        raise RuntimeError("Retained executable is outside provider root")
    signals = []
    for sig, seconds in ((signal.SIGTERM, 10), (signal.SIGKILL, 5)):
        actual = process_identity(retained["pid"])
        if actual is None or (actual.get("startSec"), actual.get("startUsec")) != (retained["startSec"], retained["startUsec"]) or actual.get("exitedZombie"):
            break
        if not same_identity(actual, retained):
            raise RuntimeError("Retained PID has changed executable; refuse to signal")
        os.kill(retained["pid"], sig)
        signals.append(sig.name)
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            actual = process_identity(retained["pid"])
            if actual is None or actual.get("exitedZombie") or (actual["startSec"], actual["startUsec"]) != (retained["startSec"], retained["startUsec"]):
                result = {"status": "PASS", "originalServerExited": True, "signals": signals,
                          "retainedIdentity": retained, "finalObservation": actual,
                          "descendantExitProof": "NOT_CLAIMED"}
                write_json(root / "provider-stop.json", result)
                print(json.dumps(result))
                return
            time.sleep(0.1)
    actual = process_identity(retained["pid"])
    exited = actual is None or actual.get("exitedZombie", False) or (actual["startSec"], actual["startUsec"]) != (retained["startSec"], retained["startUsec"])
    result = {"status": "PASS" if exited else "BLOCKED", "originalServerExited": bool(exited),
              "signals": signals, "retainedIdentity": retained, "finalObservation": actual,
              "descendantExitProof": "NOT_CLAIMED"}
    write_json(root / "provider-stop.json", result)
    print(json.dumps(result))
    if not exited:
        raise RuntimeError("Exact provider server exit remains unverified")


def signature_receipt(executable):
    verify = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--verbose=2", str(executable)],
                            capture_output=True, text=True, timeout=30)
    details = subprocess.run(["/usr/bin/codesign", "-d", "--verbose=4", str(executable)],
                             capture_output=True, text=True, timeout=30)
    detail = details.stdout + details.stderr
    return {"file": str(executable), "sha256": hashlib.sha256(executable.read_bytes()).hexdigest(),
            "verificationExit": verify.returncode, "verificationOutput": verify.stdout + verify.stderr,
            "detailsExit": details.returncode, "detailsOutput": detail,
            "verifiedDeveloperId": verify.returncode == 0 and "Authority=Developer ID Application:" in detail}


def request_json(path, body=None, timeout=5):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request("http://127.0.0.1:11434" + path, data=data,
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def provision(root, source_sha):
    if root.exists():
        raise RuntimeError("Refuse to overwrite an earlier provider attempt")
    actual_home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    if Path.home().resolve() != actual_home:
        raise RuntimeError("HOME differs from actual hosted account home")
    home = actual_home / ".codex"
    if home.exists() or home.is_symlink():
        raise RuntimeError("Refuse to reuse or inspect existing Codex home/credentials")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 11434))
    machine = platform.machine()
    if machine not in CODEX_ARCHIVES:
        raise RuntimeError("Unsupported hosted architecture")
    target, codex_size, codex_sha = CODEX_ARCHIVES[machine]
    pins = json.loads((Path(__file__).with_name("provider-pins.json")).read_text(encoding="utf-8-sig"))
    root.mkdir()
    downloads = root / "downloads"
    downloads.mkdir()
    codex_archive = downloads / "codex.tar.gz"
    download(root, f"https://github.com/openai/codex/releases/download/rust-v0.163.0/codex-{target}-apple-darwin.tar.gz", codex_archive, codex_size, codex_sha)
    codex_extracted = root / "codex-extracted"
    extract_checked(codex_archive, codex_extracted)
    candidates = [path for path in codex_extracted.rglob("*") if path.name in ("codex", f"codex-{target}-apple-darwin") and path.is_file() and not path.is_symlink()]
    if len(candidates) != 1:
        raise RuntimeError("Ambiguous Codex executable in official archive")
    binary = root / "bin"
    binary.mkdir()
    codex = binary / "codex"
    shutil.copy2(candidates[0], codex)
    codex.chmod(0o755)
    ollama_archive = downloads / "ollama-darwin.tgz"
    download(root, "https://github.com/ollama/ollama/releases/download/v0.40.21/ollama-darwin.tgz", ollama_archive, *OLLAMA_ARCHIVE)
    engine = root / "engine"
    extract_checked(ollama_archive, engine)
    engines = [path for path in engine.rglob("ollama") if path.is_file() and not path.is_symlink()]
    if len(engines) != 1:
        raise RuntimeError("Ambiguous Ollama executable in official archive")
    ollama = engines[0].resolve()
    signatures = [signature_receipt(codex), signature_receipt(ollama)]
    write_json(root / "codesign-receipts.json", signatures)
    models = root / "models"
    manifest = models / "manifests/registry.ollama.ai/library/qwen3/0.6b-q4_K_M"
    download(root, pins["model"]["url"], manifest, pins["model"]["bytes"], pins["model"]["sha256"])
    for blob in pins["model"]["blobs"]:
        digest = blob["sha256"]
        download(root, "https://registry.ollama.ai/v2/library/qwen3/blobs/sha256:" + digest,
                 models / ("blobs/sha256-" + digest), blob["bytes"], digest)
    home.mkdir()
    (home / "config.toml").write_text(CONFIG, encoding="utf-8")
    environment = dict(os.environ, OLLAMA_HOST="127.0.0.1:11434", OLLAMA_NO_CLOUD="1",
                       OLLAMA_MODELS=str(models), OLLAMA_KEEP_ALIVE="30m", OLLAMA_LOAD_TIMEOUT="10m",
                       OLLAMA_NUM_PARALLEL="1", OLLAMA_MAX_LOADED_MODELS="1", OLLAMA_CONTEXT_LENGTH="6144")
    with (root / "ollama.stdout.log").open("wb") as stdout, (root / "ollama.stderr.log").open("wb") as stderr:
        server = subprocess.Popen([str(ollama), "serve"], env=environment, stdin=subprocess.DEVNULL,
                                  stdout=stdout, stderr=stderr, start_new_session=True)
    identity = process_identity(server.pid)
    if identity is None or Path(identity["executable"]).resolve() != ollama:
        raise RuntimeError("Actual server identity cannot be proven")
    write_json(root / "server-identity.json", identity)
    for attempt in range(120):
        if server.poll() is not None:
            raise RuntimeError("Ollama exited before readiness")
        try:
            version = request_json("/api/version")
            if version.get("version") != "0.40.21":
                raise RuntimeError("Unexpected Ollama version")
            break
        except (OSError, ValueError):
            time.sleep(0.5)
    else:
        raise RuntimeError("Ollama readiness timed out")
    listeners = subprocess.run(["/usr/sbin/lsof", "-nP", "-a", "-p", str(server.pid), "-iTCP:11434", "-sTCP:LISTEN", "-Fpn"], capture_output=True, text=True, timeout=15)
    write_json(root / "listener-proof.json", {"exit": listeners.returncode, "stdout": listeners.stdout, "stderr": listeners.stderr})
    names = [line[1:] for line in listeners.stdout.splitlines() if line.startswith("n")]
    if listeners.returncode != 0 or not names or any(name != "127.0.0.1:11434" for name in names):
        raise RuntimeError("Loopback-only listener ownership unavailable")
    warm = request_json("/api/generate", {"model": pins["model"]["name"], "prompt": "Reply READY. /no_think",
                       "stream": False, "think": False, "keep_alive": "30m",
                       "options": {"num_predict": 16, "num_ctx": 6144, "temperature": 0}}, timeout=600)
    write_json(root / "warm-real-model.json", warm)
    if warm.get("done") is not True or warm.get("eval_count", 0) < 1:
        raise RuntimeError("Real model warmup did not finish with generated tokens")
    if not same_identity(process_identity(server.pid), identity):
        raise RuntimeError("Provider process identity changed during warmup")
    receipt = {"schemaVersion": 1, "providerProvisioning": "PASS", "modelWarmup": "PASS",
               "nativeInstalledAcceptance": "NOT_RUN", "root": str(root), "bin": str(binary),
               "codexHome": str(home), "models": str(models), "ollamaPid": server.pid,
               "codexVersionExpected": "0.163.0", "codexArchiveSha256": codex_sha,
               "ollamaVersion": version["version"], "model": pins["model"]["name"],
               "manifestSha256": pins["model"]["sha256"], "architecture": machine,
               "productSource": source_sha, "historicalBaseline": pins["productBaseline"],
               "accountSetup": "Normal actual system-default ~/.codex only; no managed account metadata or credentials",
               "serverIdentity": identity, "environment": {"PATH": str(binary) + os.pathsep + os.environ.get("PATH", ""),
               "CODEX_HOME": str(home), "ORCA_BACKGROUND_LAUNCH": "1"}}
    write_json(root / "provider-ready.json", receipt)
    print(json.dumps(receipt))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root", nargs="?")
    parser.add_argument("--root", dest="root_option")
    parser.add_argument("--source-sha")
    parser.add_argument("--stop", metavar="PROVIDER_ROOT")
    args = parser.parse_args()
    hosted_guard()
    if args.stop:
        stop_provider(checked_root(args.stop))
        return
    if args.source_sha and not re.fullmatch(r"[0-9a-f]{40}", args.source_sha):
        raise RuntimeError("Product source must be a full immutable SHA")
    default = Path(os.environ["RUNNER_TEMP"]) / ("devcrew-acceptance-provider-" + os.environ.get("GITHUB_RUN_ID", "run") + "-" + os.environ.get("GITHUB_RUN_ATTEMPT", "1") + "-" + platform.machine())
    root = checked_root(args.root_option or args.root or default)
    try:
        provision(root, args.source_sha)
    except Exception as error:
        if root.exists():
            write_json(root / "provider-failure.json", {"status": "BLOCKED", "error": str(error), "nativeInstalledAcceptance": "NOT_RUN"})
        raise


if __name__ == "__main__":
    main()
