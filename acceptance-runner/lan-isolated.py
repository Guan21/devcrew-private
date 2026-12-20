"""Two-controller test on a disposable internal Docker bridge. No secrets in reports."""
import base64
import hashlib
import ipaddress
import json
import os
import platform
import re
import secrets
import select
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

STEPS = ("isolation", "hosting", "discovery", "approval", "liveTasks", "roleDenial",
         "review", "reconnect", "revocation", "shutdown", "cleanup")
DOCKER = ("/usr/bin/docker", "--host=unix:///var/run/docker.sock")
PRIVATE = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ACTIVITY_STEPS = ("sharedActivity", "overlapDetected", "overlapDenied", "overlapAcknowledged",
                  "activitySync", "overlapDecisions", "targetedHandoff", "withdrawActivity")
REPORT_STEPS = ("reportDelivery", "reportRetry", "reportRestored")
SHARING_STEPS = ACTIVITY_STEPS + REPORT_STEPS
REPORT_TYPES = ("TASK_STARTED", "TASK_STATUS_CHANGED", "PLAN_CHANGED", "SCOPE_CHANGED",
                "FILES_CHANGED", "PUBLIC_CONTRACT_CHANGED", "IMPLEMENTATION_COMPLETED",
                "REVIEW_REQUESTED", "REVIEW_FINDING_CREATED", "REVIEW_FINDING_RESOLVED",
                "TEST_RESULT", "SECURITY_CHECK_RESULT", "DEPENDENCY_IMPACT",
                "HUMAN_DECISION_REQUIRED", "HANDOFF_CREATED", "HANDOFF_ACCEPTED", "PR_READY")
DEPENDENCY_STEPS = ("dependencyDenied", "dependencyLinked", "dependencyRetry", "dependencyConflict",
                    "dependencyRestored", "dependencyStaleSession", "dependencyRemoved")
OWNER_STEPS = ("ownerClaim", "impactOwnerDelivery", "impactWithdrawal",
               "ownerTransfer", "ownerTakeoverDenied", "ownerRelease",
               "ownerRetired", "ownerReviewerDenied", "ownerAssigned", "ownerRestored",
               "ownerStaleSession")
OWNER_TASK = "B-CLIENT"
DEPENDENCY_EDGE = {"taskId": "B-CLIENT", "dependsOn": "A-API"}
TEAM = "Isolated team"
SECOND = "Second team"
DEVICE = "Test client"


def require(ok):
    if not ok:
        raise RuntimeError()


def guard():
    required = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                "GITHUB_REPOSITORY": "Guan21/devcrew-private", "RUNNER_OS": "Linux"}
    require(all(os.getenv(k) == v for k, v in required.items()))
    require(sys.platform == "linux" and platform.freedesktop_os_release().get("ID") == "ubuntu")
    ids = {k: os.environ[k] for k in ("PRODUCT_SHA", "PRODUCT_TREE", "GITHUB_SHA", "GITHUB_RUN_ID")}
    for key, value in ids.items():
        require(re.fullmatch(r"[1-9][0-9]{0,19}" if key == "GITHUB_RUN_ID" else r"[0-9a-f]{40}", value))
    temp = Path(os.environ["RUNNER_TEMP"])
    require(temp.is_absolute() and temp.is_dir())
    return temp / "lan-isolated.json", ids


def docker(*args):
    command = subprocess.run([*DOCKER, *args], shell=False, env={"PATH": os.defpath},
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=5, check=True)
    return command.stdout.strip()


def launch(name, network, sha):
    return subprocess.Popen(
        [*DOCKER, "run", "--interactive", "--name", name, "--network", network,
         "--pull=never", "--cap-drop=ALL", "--security-opt=no-new-privileges",
         "--user", "1000:1000", "--read-only", "--tmpfs",
         "/tmp:rw,noexec,nosuid,nodev,mode=1777", "--env", "HOME=/tmp",
         "--log-driver=none", "--pids-limit=64", "--memory=512m", "--cpus=1",
         "devcrew-lan-probe:" + sha],
        shell=False, env={"PATH": os.defpath}, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


WIRE_COMMANDS = frozenset("""
    boot ready quit halted status host invite discover join approve publish role remove stop resume
    park select restart adapterTransition map modeReturn previewReview mapSuspended handoff
    showHandoff handoffCleared checkAccess
""".split())
WIRE_ERRORS = frozenset("WIRE_"+name for name in """
    EOF OVERSIZE PROBE TRUNCATED NOISE ORDER SIZE DIGEST ENCODING JSON WRITE HALT
""".split())


def wire_failure(proc, kind, reason):
    error = RuntimeError("WIRE_"+reason)
    side = "HOST" if proc.desktop_side == "HOST" else "CLIENT"
    error.wire = {"side": side, "command": kind if kind in WIRE_COMMANDS else "other"}
    raise error


def desktop_reply(proc, kind):
    sequence = getattr(proc, "reply_sequence", 0) + 1
    payload = bytearray()
    index = 0
    while True:
        line = proc.stdout.readline(513)
        if not line:
            wire_failure(proc, kind, "EOF")
        if len(line) > 512:
            wire_failure(proc, kind, "OVERSIZE")
        if b"ERROR:probe" in line:
            wire_failure(proc, kind, "PROBE")
        if not line.endswith(b"\n"):
            wire_failure(proc, kind, "TRUNCATED")
        match = re.fullmatch(rb"DC1 (\d{1,5}) (\d{1,3}) (\d{1,6}) ([0-9a-f]{64}) ([A-Za-z0-9+/=]{1,384})\n", line)
        if not match:
            wire_failure(proc, kind, "NOISE")
        seq, part, length, digest, data = match.groups()
        if int(seq) != sequence or int(part) != index:
            wire_failure(proc, kind, "ORDER")
        if index == 0:
            size, expected = int(length), digest
        if int(length) != size or not 0 < size <= 256*1024:
            wire_failure(proc, kind, "SIZE")
        if digest != expected:
            wire_failure(proc, kind, "DIGEST")
        try:
            piece = base64.b64decode(data, validate=True)
        except ValueError:
            wire_failure(proc, kind, "ENCODING")
        if len(piece) != min(size-len(payload), 288):
            wire_failure(proc, kind, "SIZE")
        payload.extend(piece)
        if len(payload) == size:
            break
        try:
            proc.stdin.write(f"ACK {sequence} {index}\n".encode())
            proc.stdin.flush()
        except OSError:
            wire_failure(proc, kind, "WRITE")
        index += 1
    if hashlib.sha256(payload).hexdigest().encode() != expected:
        wire_failure(proc, kind, "DIGEST")
    try:
        state = json.loads(payload.decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError):
        wire_failure(proc, kind, "JSON")
    if not isinstance(state, dict):
        wire_failure(proc, kind, "JSON")
    proc.reply_sequence = sequence
    return checked_reply(state)


def command(proc, kind, **fields):
    try:
        proc.stdin.write(json.dumps(dict(type=kind, **fields)).encode() + b"\n")
        proc.stdin.flush()
    except OSError:
        if getattr(proc, "desktop_side", None):
            wire_failure(proc, kind, "WRITE")
        raise
    if getattr(proc, "desktop_side", None):
        return desktop_reply(proc, kind)
    if kind == "queue" and not select.select([proc.stdout], [], [], 35)[0]:
        raise RuntimeError("QUEUE_NO_REPLY")
    line = proc.stdout.readline(256 * 1024)
    require(line.endswith(b"\n"))
    state = json.loads(line)
    return checked_reply(state)


def contains_access(value):
    if isinstance(value, dict):
        return ("accessHistory" in value or "lastSeenAt" in value or "overlapHistory" in value
                or "dependencyHistory" in value or "ownerHistory" in value
                or any(contains_access(child) for child in value.values()))
    return isinstance(value, list) and any(contains_access(item) for item in value)


def checked_reply(state):
    require(isinstance(state, dict))
    if "blocked" in state:
        error = RuntimeError(state["blocked"], state.get("observation"))
        reason = state.get("rendererExit")
        if reason in ("clean-exit", "abnormal-exit", "killed", "crashed", "oom", "launch-failed",
                      "integrity-failure", "memory-eviction", "other", "unobserved",
                      "not-registered", "observer-unavailable", "registration-timeout",
                      "read-timeout", "read-unavailable"):
            error.renderer_exit = reason
        guest = state.get("guest")
        if isinstance(guest, dict):
            error.guest = guest
        raise error
    if state.get("mode") != "hosting" or state.get("role") != "host":
        require(not contains_access(state))
    return state


def act(proc, kind, **fields):
    state = command(proc, kind, **fields)
    require("error" not in state)
    return state


def until(proc, predicate, connection=False, timeout=12):
    deadline = time.monotonic() + timeout
    side = getattr(proc, "desktop_side", None)
    fields = {"view": "connection"} if side and connection else {}
    samples, state = 0, {}
    while time.monotonic() < deadline:
        state = command(proc, "status", **fields)
        samples += 1
        if predicate(state):
            return state
        time.sleep(0.1)
    timeout = TimeoutError()
    if side in ("CLIENT", "HOST"):
        timeout.poll = {"side":side, "samples":min(samples, 255)}
        for key, allowed in (
            ("mode", ("idle","hosting","joining","connected","reconnecting","disconnected")),
            ("role", ("host","member","reviewer","tech-lead")),
            ("error", ("invalid","network","denied","busy","unavailable","storage","expired","conflict"))
        ):
            if state.get(key) in allowed:
                timeout.poll[key] = state[key]
    raise timeout


def address(proc):
    state = act(proc, "status")
    require(state["mode"] == "idle" and len(state["addresses"]) == 1)
    value = state["addresses"][0]
    require(isinstance(value, str) and any(ipaddress.IPv4Address(value) in net for net in PRIVATE))
    return value


def cleared(state):
    return not any(k in state for k in (
        "snapshot", "role", "reviews", "members", "pending", "recentEvents", "collaboration", "accessHistory",
        "overlapHistory", "dependencyHistory", "ownerHistory"))


ACCESS_STEPS = ("accessGranted", "accessChanged", "accessRestored", "accessRevoked")


def timestamp(value):
    return type(value) is int and 0 < value < 8640000000000000


def authenticated_member(state, device, role):
    rows = state.get("members")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return False
    seen = rows[0].get("lastSeenAt")
    return (timestamp(seen) and rows[0].get("online") is True and
            rows == [{"id": device, "name": DEVICE, "role": role, "online": True, "lastSeenAt": seen}])


def access_history(state, project, owner, device, roles, prior=None):
    require(state.get("mode") == "hosting" and state.get("role") == "host"
            and state.get("deviceId") == owner and state["snapshot"]["projectId"] == project)
    data = state.get("accessHistory")
    require(isinstance(data, dict) and set(data) == {"projectId", "entries", "hasMore"}
            and data["projectId"] == project and data["hasMore"] is False)
    rows = data["entries"]
    require(isinstance(rows, list) and len(rows) == len(roles))
    for i, (row, role) in enumerate(zip(rows, roles)):
        require(isinstance(row, dict) and type(row.get("sequence")) is int and row["sequence"] > 0
                and timestamp(row.get("recordedAt")))
        require(row == {"deviceId": device, "operatorId": owner, "role": role,
                        "sequence": row["sequence"], "recordedAt": row["recordedAt"]})
        require(i == 0 or rows[i-1]["sequence"] > row["sequence"])
    if prior:
        require(rows[-len(prior):] == prior)
    return rows


def tasks(state):
    return {task["taskId"]: task for task in state.get("snapshot", {}).get("tasks", [])}


def assert_refused(client):
    # The first idle read consumes the unpaired client's terminal error.
    state = until(client, lambda s: s["mode"] == "idle")
    require(state.get("error") == "denied" and cleared(state))


def reject_and_replay(host, client, device, code, **binding):
    rejected = act(host, "reject", id=device)
    require(rejected["pending"] == [] and rejected["members"] == [])
    assert_refused(client)
    replay = act(client, "join", deviceName=DEVICE, invite=code, **binding)
    require(replay["mode"] == "joining" and replay["deviceId"] == device and cleared(replay))
    assert_refused(client)
    empty = act(host, "status")
    require(empty["pending"] == [] and empty["members"] == [])
    fresh = act(host, "invite")["invitation"]
    require(fresh and fresh != code)
    retry = act(client, "join", deviceName=DEVICE, invite=fresh, **binding)
    require(retry["mode"] == "joining" and retry["deviceId"] == device and cleared(retry))


def switch_project(host, client, step, address, team_id, project):
    first = {"teamId": team_id, "name": TEAM, "hosting": True}
    parked = act(host, "park", teamId=team_id)
    require(parked["mode"] == "idle" and cleared(parked) and parked["projects"] == [first])
    step("projectIsolation")
    other = act(host, "host", name=SECOND, address=address)
    require(other["mode"] == "hosting" and other["role"] == "host")
    require(other["members"] == other["pending"] == other["reviews"] == [])
    fresh = other["snapshot"]
    prefix = project.removesuffix(team_id)
    second_id = fresh["projectId"].removeprefix(prefix)
    require(re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", second_id))
    require(other["teamId"] == second_id)
    require(second_id != team_id and fresh["tasks"] == [])
    access_history(other, fresh["projectId"], other["deviceId"], None, [])
    paused = act(host, "stop")
    require(paused["mode"] == "disconnected" and cleared(paused) and paused["pausedTeamId"] == second_id)
    other_saved = act(host, "park", teamId=second_id)
    second = {"teamId": second_id, "name": SECOND, "hosting": True}
    require(other_saved["mode"] == "idle" and cleared(other_saved) and other_saved["projects"] == [first, second])
    step("projectSelect")
    selected = act(host, "select", teamId=team_id)
    for state in (selected, act(host, "status")):
        require(state["mode"] == "disconnected" and cleared(state) and state["name"] == TEAM)
        require(state["teamId"] == state["pausedTeamId"] == team_id and "projects" not in state)
    waiting = command(client, "status")
    require(waiting["mode"] == "reconnecting" and cleared(waiting))


def pair_sessions(host, client, team, owner, member):
    def scope(proc, device, peer):
        state = until(proc, lambda s: s.get("collaboration", {}).get("peers") == [peer])
        require(state["teamId"] == team and state["deviceId"] == device)
        session = state["collaboration"]["sessionId"]
        require(isinstance(session, str) and session)
        return {"teamId": team, "sessionId": session}

    return scope(host, owner, member), scope(client, member, owner)


def received_handoff(proc, sender, refs, task_id="B-CLIENT"):
    state = until(proc, lambda s: bool(s.get("collaboration", {}).get("inbox")))
    inbox = state["collaboration"]["inbox"]
    require(len(inbox) == 1)
    item = inbox[0]
    require(item["deviceId"] == sender and item["taskId"] == task_id)
    require(item["targetAgent"] == "codex" and item["intent"] == "test")
    require(refs and item["refs"] == refs and item["createdAt"] > 0 and item["id"])
    return item["id"]


def overlap_history(state, project):
    data = state.get("overlapHistory")
    require(state.get("mode") == "hosting" and state.get("role") == "host"
            and isinstance(data, dict) and set(data) == {"projectId", "entries", "hasMore"}
            and data["projectId"] == project and data["hasMore"] is False
            and isinstance(data["entries"], list))
    return data["entries"]


def restored_overlap(host, client, project, expected):
    for proc in (host, client):
        state = until(proc, lambda s: s.get("collaboration", {}).get("overlaps") == [])
        if proc == host:
            require(overlap_history(state, project) == expected)
        else:
            require(not contains_access(state))


def share_updates(host, client, step, team, owner, member, refs, project):
    step("sharedActivity")
    left, right = pair_sessions(host, client, team, owner, member)
    first = dict(left, shareId=str(uuid4()))
    second = dict(right, shareId=str(uuid4()))
    a = dict(taskId="A-API", agent="codex", phase="running", paths=["src/queue.ts"])
    b = dict(taskId="B-CLIENT", agent="claude", phase="running", paths=["src/queue.ts"])

    def visible(*expected):
        def matches(state):
            rows = state.get("collaboration", {}).get("activity")
            return rows is not None and len(rows) == len(expected) and all(row in rows for row in expected)
        for proc in (host, client):
            until(proc, matches)

    visible()
    act(host, "share", **first, **a)
    act(client, "share", **second, **b)
    visible(dict(a, deviceId=owner), dict(b, deviceId=member))
    step("overlapDetected")
    live = until(host, lambda s: len(s.get("collaboration", {}).get("overlaps", [])) == 1)
    warning = live["collaboration"]["overlaps"][0]
    require(isinstance(warning, dict) and isinstance(warning.get("id"), str)
            and re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", warning["id"]))
    participants = warning.get("participants")
    require(isinstance(participants, list) and len(participants) == 2
            and {"taskId": a["taskId"], "deviceId": owner} in participants
            and {"taskId": b["taskId"], "deviceId": member} in participants)
    packet = {"warningId": warning["id"], "path": a["paths"][0]}
    expected = {"id": warning["id"], "path": packet["path"], "participants": participants,
                "revision": 0, "status": "open"}
    audit = []

    def check():
        for proc in (host, client):
            state = until(proc, lambda s: s.get("collaboration", {}).get("overlaps") == [expected])
            require(type(state["collaboration"]["overlaps"][0]["revision"]) is int)
            if proc == host:
                require(overlap_history(state, project) == audit)
            else:
                require(not contains_access(state))

    def decide(action):
        previous = expected["revision"]
        state = act(host, "decideOverlap", **left, **packet, revision=previous, decision=action)
        entries = overlap_history(state, project)
        require(len(entries) == previous + 1)
        row = entries[0]
        require(isinstance(row, dict) and timestamp(row.get("recordedAt"))
                and type(row.get("sequence")) is int and type(row.get("revision")) is int
                and row["sequence"] > (audit[0]["sequence"] if audit else 0))
        audit.insert(0, {"sequence": row["sequence"], "revision": previous + 1, "decision": action,
                         "operatorId": owner, "warningId": warning["id"], "recordedAt": row["recordedAt"],
                         "taskIds": [a["taskId"], b["taskId"]]})
        require(entries == audit)
        expected.update(revision=previous + 1, status="open" if action == "reopened" else action,
                        operatorId=owner, recordedAt=row["recordedAt"])
        check()

    check()
    step("overlapDenied")
    attempt = command(client, "decideOverlap", **right, **packet, revision=0, decision="acknowledged")
    require(attempt.get("error") == "denied")
    check()
    step("overlapAcknowledged")
    decide("acknowledged")
    step("activitySync")
    b["phase"] = "succeeded"
    act(client, "sync", **second, **b)
    visible(dict(a, deviceId=owner), dict(b, deviceId=member))
    check()
    step("overlapDecisions")
    stale = command(host, "decideOverlap", **left, **packet, revision=0, decision="dismissed")
    require(stale.get("error") == "conflict")
    check()
    decide("dismissed")
    decide("reopened")
    step("targetedHandoff")
    act(client, "handoff", **right, taskId="B-CLIENT", recipientId=owner, targetAgent="codex", intent="test")
    handoff_id = received_handoff(host, member, refs)
    require(act(client, "status")["collaboration"]["inbox"] == [])
    act(host, "dismissHandoff", **left, handoffId=handoff_id)
    until(host, lambda s: s.get("collaboration", {}).get("inbox") == [])
    step("withdrawActivity")
    act(client, "unshare", **second)
    visible(dict(a, deviceId=owner))
    restored_overlap(host, client, project, audit)
    act(host, "unshare", **first)
    visible()
    return audit


def check_stale_sessions(host, client, team, owner, member, previous, refs):
    left, right = pair_sessions(host, client, team, owner, member)
    require(previous[0] != left and previous[1] != right)
    for proc in (host, client):
        view = act(proc, "status")["collaboration"]
        require(view["inbox"] == view["activity"] == [])
    packet = dict(taskId="B-CLIENT", recipientId=member, targetAgent="codex", intent="test")
    require(command(host, "handoff", **previous[0], **packet).get("error") == "denied")
    require(act(client, "status")["collaboration"]["inbox"] == [])
    act(host, "handoff", **left, **packet)
    handoff_id = received_handoff(client, owner, refs)
    stale = command(client, "dismissHandoff", **previous[1], handoffId=handoff_id)
    require(stale.get("error") == "denied" and received_handoff(client, owner, refs) == handoff_id)
    act(client, "dismissHandoff", **right, handoffId=handoff_id)
    until(client, lambda s: s.get("collaboration", {}).get("inbox") == [])


def check_owners(host, client, snapshot, audit):
    current = audit[0]["deviceId"] if audit else None
    assignments = [dict(taskId=OWNER_TASK, deviceId=current, revision=len(audit))] if current else []
    expected = {"revision": len(audit), "assignments": assignments}
    for proc in (host, client):
        state = until(proc, lambda s: s.get("collaboration", {}).get("ownership") == expected)
        view = state["collaboration"]["ownership"]
        require(type(view["revision"]) is int and state.get("snapshot") == snapshot)
        require(all(type(row["revision"]) is int for row in view["assignments"]))
        if proc == host:
            history = state.get("ownerHistory")
            require(history == {"projectId": snapshot["projectId"], "entries": audit, "hasMore": False})
            require(history["hasMore"] is False and all(type(row["revision"]) is int
                    and timestamp(row["recordedAt"]) for row in history["entries"]))
        else:
            require(not contains_access(state))


def observe_owner(host, client, snapshot, prior, action, actor, target):
    state = until(host, lambda s: s.get("collaboration", {}).get("ownership", {}).get("revision") == len(prior)+1)
    rows = state.get("ownerHistory", {}).get("entries")
    require(isinstance(rows, list) and len(rows) == len(prior)+1 and isinstance(rows[0], dict))
    row = dict(revision=len(prior)+1, action=action, operatorId=actor, deviceId=target, taskId=OWNER_TASK,
               previousDeviceId=prior[0]["deviceId"] if prior else None, recordedAt=rows[0].get("recordedAt"))
    require(timestamp(row["recordedAt"]) and rows == [row, *prior])
    check_owners(host, client, snapshot, rows)
    return [row, *prior]


def check_owner_impacts(host, client, step, left, owner, member, snapshot):
    step("impactOwnerDelivery")
    paths = {"api/auth.ts": "api", "src/user.types.ts": "type",
             "db/migrations/001.sql": "schema", "package.json": "package"}
    share = dict(left, shareId=str(uuid4()))
    activity = dict(taskId=DEPENDENCY_EDGE["dependsOn"], agent="manual",
                    phase="working", paths=list(paths))
    act(host, "share", **share, **activity)
    expected = {}
    for proc in (host, client):
        state = until(proc, lambda s: len(s.get("collaboration", {}).get("impacts", [])) == len(paths))
        view = state["collaboration"]
        require(state["snapshot"] == snapshot and view["activity"] == [dict(activity, deviceId=owner)])
        require(view["overlaps"] == [] and view["dependencies"]["links"] == [DEPENDENCY_EDGE])
        require(view["ownership"]["assignments"] == [dict(taskId=OWNER_TASK, deviceId=member, revision=1)])
        actual = {}
        for row in view["impacts"]:
            path = row.get("path")
            warning = row.get("id")
            require(path in paths and type(row.get("revision")) is int and isinstance(warning, str)
                    and re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", warning))
            require(row == dict(id=warning, path=path, kind=paths[path], basis="dependency",
                                sourceTaskId=activity["taskId"], taskId=OWNER_TASK, ownerId=member,
                                status="open", revision=0))
            actual[path] = warning
        require(len(set(actual.values())) == len(paths))
        if proc == host:
            expected = actual
        else:
            require(actual == expected)

    step("impactWithdrawal")
    act(host, "unshare", **share)
    for proc in (host, client):
        state = until(proc, lambda s: s.get("collaboration", {}).get("impacts") == []
                      and s["collaboration"].get("activity") == [])
        require(state["snapshot"] == snapshot)


def claim_and_transfer(host, client, step, team, owner, member, snapshot):
    step("ownerClaim")
    left, right = pair_sessions(host, client, team, owner, member)
    check_owners(host, client, snapshot, [])
    act(client, "setOwner", **right, taskId=OWNER_TASK, deviceId=member, revision=0)
    audit = observe_owner(host, client, snapshot, [], "claim", member, member)
    check_owner_impacts(host, client, step, left, owner, member, snapshot)
    step("ownerTransfer")
    act(host, "setOwner", **left, taskId=OWNER_TASK, deviceId=owner, revision=1)
    audit = observe_owner(host, client, snapshot, audit, "transfer", owner, owner)
    step("ownerTakeoverDenied")
    denied = command(client, "setOwner", **right, taskId=OWNER_TASK, deviceId=member, revision=2)
    require(denied.get("error") == "denied")
    check_owners(host, client, snapshot, audit)
    step("ownerRelease")
    act(host, "setOwner", **left, taskId=OWNER_TASK, deviceId=member, revision=2)
    audit = observe_owner(host, client, snapshot, audit, "transfer", owner, member)
    act(client, "setOwner", **right, taskId=OWNER_TASK, deviceId=None, revision=3)
    audit = observe_owner(host, client, snapshot, audit, "release", member, None)
    act(client, "setOwner", **right, taskId=OWNER_TASK, deviceId=member, revision=4)
    return observe_owner(host, client, snapshot, audit, "claim", member, member)


def check_reports(host, client, expected, snapshot):
    for proc in (host, client):
        state = until(proc, lambda s: s.get("collaboration", {}).get("reports") == expected)
        require(state.get("snapshot") == snapshot)


def send_reports(host, client, step, team, owner, member, snapshot):
    step("reportDelivery")
    left, right = pair_sessions(host, client, team, owner, member)
    senders = ((host, left, owner, "A-API"), (client, right, member, OWNER_TASK))
    producers = ("human", "codex", "claude", "ci")
    reports = []
    check_reports(host, client, reports, snapshot)
    for index, event in enumerate(REPORT_TYPES):
        # Leave headroom under the session's eight writes per second, including prior ownership changes.
        if index % 8 == 0:
            time.sleep(1.05)
        proc, scope, device, task = senders[index % 2]
        packet = dict(eventId=str(uuid4()), taskId=task, eventType=event,
                      producer=producers[index % len(producers)],
                      observedAt=datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
        act(proc, "report", **scope, **packet)
        reports.insert(0, dict(packet, deviceId=device))
    check_reports(host, client, reports, snapshot)
    step("reportRetry")
    retry = dict(reports[1])
    require(retry.pop("deviceId") == member)
    act(client, "report", **right, **retry)
    check_reports(host, client, reports, snapshot)
    return reports


def check_owner_retirement(host, client, step, team, owner, member, snapshot, audit):
    step("ownerRetired")
    left, right = pair_sessions(host, client, team, owner, member)
    audit = observe_owner(host, client, snapshot, audit, "retire", None, None)
    step("ownerReviewerDenied")
    denied = command(client, "setOwner", **right, taskId=OWNER_TASK, deviceId=member, revision=6)
    require(denied.get("error") == "denied")
    check_owners(host, client, snapshot, audit)
    step("ownerAssigned")
    act(host, "setOwner", **left, taskId=OWNER_TASK, deviceId=owner, revision=6)
    return observe_owner(host, client, snapshot, audit, "assign", owner, owner)


def restore_owner(host, client, step, team, owner, member, snapshot, audit, previous):
    step("ownerRestored")
    left, _ = pair_sessions(host, client, team, owner, member)
    require(left != previous)
    check_owners(host, client, snapshot, audit)
    step("ownerStaleSession")
    stale = command(host, "setOwner", **previous, taskId=OWNER_TASK, deviceId=None, revision=len(audit))
    require(stale.get("error") == "denied")
    check_owners(host, client, snapshot, audit)


def check_dependencies(host, client, snapshot, audit):
    expected = {"revision": len(audit), "links": [DEPENDENCY_EDGE] if len(audit) == 1 else []}
    for proc in (host, client):
        state = until(proc, lambda s: s.get("collaboration", {}).get("dependencies") == expected)
        require(type(state["collaboration"]["dependencies"]["revision"]) is int
                and state.get("snapshot") == snapshot)
        if proc == host:
            require(state.get("dependencyHistory") == {"projectId": snapshot["projectId"],
                                                       "entries": audit, "hasMore": False})
        else:
            require(not contains_access(state))


def dependency_change(host, scope, owner, action, prior):
    state = act(host, "setDependency", **scope, **DEPENDENCY_EDGE, action=action, revision=len(prior))
    rows = state.get("dependencyHistory", {}).get("entries")
    require(isinstance(rows, list) and len(rows) == len(prior) + 1)
    row = rows[0]
    require(isinstance(row, dict) and timestamp(row.get("recordedAt")) and type(row.get("revision")) is int)
    expected = [dict(DEPENDENCY_EDGE, revision=len(prior)+1, recordedAt=row["recordedAt"],
                     operatorId=owner, action=action), *prior]
    require(rows == expected)
    return expected


def link_dependency(host, client, step, team, owner, member, snapshot):
    step("dependencyDenied")
    left, right = pair_sessions(host, client, team, owner, member)
    check_dependencies(host, client, snapshot, [])
    packet = dict(DEPENDENCY_EDGE, action="link", revision=0)
    require(command(client, "setDependency", **right, **packet).get("error") == "denied")
    check_dependencies(host, client, snapshot, [])
    step("dependencyLinked")
    audit = dependency_change(host, left, owner, "link", [])
    check_dependencies(host, client, snapshot, audit)
    step("dependencyRetry")
    act(host, "setDependency", **left, **packet)
    check_dependencies(host, client, snapshot, audit)
    step("dependencyConflict")
    stale = command(host, "setDependency", **left, **DEPENDENCY_EDGE, action="unlink", revision=0)
    require(stale.get("error") == "conflict")
    cycle = command(host, "setDependency", **left, taskId="A-API", dependsOn="B-CLIENT",
                    action="link", revision=1)
    require(cycle.get("error") == "conflict")
    check_dependencies(host, client, snapshot, audit)
    return audit


def restore_dependency(host, client, step, team, owner, member, snapshot, audit, previous):
    step("dependencyRestored")
    left, _ = pair_sessions(host, client, team, owner, member)
    require(left != previous)
    check_dependencies(host, client, snapshot, audit)
    step("dependencyStaleSession")
    stale = command(host, "setDependency", **previous, **DEPENDENCY_EDGE, action="unlink", revision=1)
    require(stale.get("error") == "denied")
    check_dependencies(host, client, snapshot, audit)
    step("dependencyRemoved")
    removed = dependency_change(host, left, owner, "unlink", audit)
    check_dependencies(host, client, snapshot, removed)


def queue_pair(host, client, step, agree, observation, team, owner, member):
    step("fourTasks")
    act(host, "publish", action="task.started", taskId="A-UNIT")
    act(client, "publish", action="task.started", taskId="B-INTEGRATION")
    four = agree(lambda s: set(tasks(s)) == {"A-API", "A-UNIT", "B-CLIENT", "B-INTEGRATION"})
    require(all(not t["runs"] and not t["changedFiles"] for t in tasks(four).values()))
    dependency = link_dependency(host, client, step, team, owner, member, four["snapshot"])
    audit = share_updates(host, client, step, team, owner, member, tasks(four)["B-CLIENT"]["evidenceRefs"],
                         four["snapshot"]["projectId"])
    step("crossGuestApi")
    require(command(host, "queue", step="serve") == {"listening": True})
    require(command(client, "queue", step="fetch") ==
            {"summary": {"total": 4, "open": 4, "review": 0, "done": 0}})
    step("offlineOverlap")
    packet = command(host, "queue", step="export")
    require(set(packet) == {"json", "pin"} and len(packet["json"]) < 4096)
    require(hashlib.sha256(packet["json"].encode()).hexdigest() == packet["pin"]["sha256"])
    # A separate lab channel simulates manual file transfer, never LAN auto-sharing.
    step("handoffBytes")
    data = packet["json"]
    require(data.isascii() and data.replace("\n", "").isprintable())
    for offset in range(0, len(data), 192):
        chunk = data[offset:offset + 192]
        reply = command(client, "queue", step="chunk", offset=offset, data=chunk)
        require(reply == {"received": offset + len(chunk)})
    step("manualHandoff")
    reply = command(client, "queue", step="import", pin=packet["pin"])
    require(reply.get("validated") is True and type(reply.get("waited")) is bool)
    observation["receiverWaitedForClock"] = reply["waited"]
    step("taskCompletion")
    for proc, task in ((host, "A-API"), (host, "A-UNIT"), (client, "B-INTEGRATION")):
        act(proc, "publish", action="task.completed", taskId=task)
    agree(lambda s: s["snapshot"]["summary"]["completed"] == 3)
    return audit, dependency


def verify_vpn_adapter(proc, ip):
    state = act(proc, "status")
    require(state["mode"] == "idle" and cleared(state))
    require(state.get("vpnInterfaces") == {ip: "wg0"} and ip not in state["addresses"])


def check_vpn_invite(client, code, underlay):
    for invalid in ({"invite": code},
                    {"invite": code, "vpnAddress": underlay},
                    {"invite": "DCT1." + code[5:]}):
        refused = command(client, "join", deviceName=DEVICE, **invalid)
        require(refused.get("error") in ("network", "invalid", "denied") and cleared(refused))


def check_tunnel_loss(host, client, step, vpn, team, connected, agree, previous):
    step("tunnelTraffic")
    for proc in (host, client):
        vpn(proc, "PROOF")
    step("adapterRemoved")
    vpn(client, "DROP")
    until(client, lambda s: s["mode"] in ("disconnected", "reconnecting") and cleared(s))
    rejected = command(client, "publish", action="task.started", taskId="offline")
    require(rejected.get("error") in ("denied", "network") and cleared(rejected))
    # Removing a source address can lose the TCP close. Allow two host heartbeats.
    until(host, lambda s: len(s.get("members", [])) == 1 and s["members"][0]["online"] is False,
          timeout=30)
    require(act(host, "status")["snapshot"] == previous["snapshot"])
    step("adapterRestored")
    vpn(client, "RESTORE")
    if command(client, "status")["mode"] == "disconnected":
        act(client, "resume", teamId=team)
    connected("member")
    restored = agree(lambda s: s["snapshot"] == previous["snapshot"])
    require(restored["recentEvents"] == previous["recentEvents"])


def exercise(host, client, step, guest_shutdown=None, desktop_restart=None, extended=False,
             collaboration=None, vpn=None):
    local = address(host)
    remote = address(client)
    require(local != remote)
    binding = {}
    if vpn:
        step("adapterScope")
        local = "10.203.1.1"
        binding = {"vpnAddress": "10.203.2.1"}
        verify_vpn_adapter(host, local)
        verify_vpn_adapter(client, binding["vpnAddress"])
        refused = command(host, "host", name=TEAM, address=local)
        require(refused.get("error") == "network" and cleared(refused))
    step("hosting")
    initial = act(host, "host", name=TEAM, address=local, **({"vpn": True} if vpn else {}))
    require(initial["mode"] == "hosting" and initial["role"] == "host")
    require(re.fullmatch("[0-9a-f]{24}", initial["deviceId"]))
    code = act(host, "invite")["invitation"]
    require(re.fullmatch(("DCV1" if vpn else "DCT1") + r"\.[A-Za-z0-9_-]{32,1024}", code))
    offer = json.loads(base64.urlsafe_b64decode(code[5:] + "==="))["offer"]
    require(set(offer) == {"address", "teamId", "name", "hostKey", "port"} | ({"vpn"} if vpn else set()))
    if vpn:
        require(offer["vpn"] is True and initial.get("vpn") is True)
    require(offer["address"] == local and offer["name"] == TEAM)
    fingerprint = hashlib.sha256(offer["hostKey"].encode()).hexdigest()[:24]
    project = f"lan-{fingerprint}-{offer['teamId']}"
    require(initial["snapshot"]["projectId"] == project and initial["snapshot"]["tasks"] == [])

    check_access = bool(desktop_restart or collaboration or vpn)
    owner = initial["deviceId"]
    if check_access:
        access_history(initial, project, owner, None, [])
    if vpn:
        step("privateInvite")
        check_vpn_invite(client, code, remote)
        found = []
    else:
        step("discovery")
        discovery = command(client, "discover")
        found = discovery.get("discovered", [])
        require(discovery["mode"] == "idle" and cleared(discovery) and "invitation" not in discovery)
        require(found == [] or found == [offer])
        require(discovery.get("error") in (None, "network", "unavailable"))
    replay = extended and desktop_restart is None
    step("inviteReplay" if replay else "approval", "PASS" if found or vpn else "NOT_RUN")
    joining = act(client, "join", deviceName=DEVICE, invite=code,
                  **({"found": found[0]} if found else binding))
    require(joining["mode"] == "joining" and cleared(joining))
    device = joining["deviceId"]
    require(re.fullmatch("[0-9a-f]{24}", device) and device != initial["deviceId"])
    pending = until(host, lambda s: bool(s.get("pending")))
    require(pending["pending"] == [{"id": device, "name": DEVICE}] and pending["members"] == [])
    if replay:
        reject_and_replay(host, client, device, code, **binding)
        step("approval")
        pending = until(host, lambda s: bool(s.get("pending")))
        require(pending["pending"] == [{"id": device, "name": DEVICE}] and pending["members"] == [])
    require(cleared(act(client, "status")))
    act(host, "approve", id=device, role="member")

    def connected(role):
        current = until(client, lambda s: s["mode"] == "connected" and s.get("role") == role, connection=True)
        require(current["deviceId"] == device and current["snapshot"]["projectId"] == project)
        require("error" not in current)
        def matching(state):
            if not check_access and state.get("members") == [
                    {"id": device, "name": DEVICE, "role": role, "online": True}]:
                return True
            return authenticated_member(state, device, role)

        state = until(host, matching, connection=True)
        if vpn:
            require(current.get("vpn") is True and state.get("vpn") is True)
        return state["members"][0].get("lastSeenAt")

    def agree(check):
        left = until(host, lambda s: s["mode"] == "hosting" and check(s))
        require(left["snapshot"]["projectId"] == project)
        right = until(client, lambda s: s["mode"] == "connected"
                      and s.get("snapshot") == left["snapshot"])
        require(right["deviceId"] == device and right["reviews"] == left["reviews"])
        require(not contains_access(right))
        if desktop_restart:
            require(left["recentEvents"] == right["recentEvents"])
            for event in right["recentEvents"]:
                require(event["projectId"] == project)
                task_id = event["taskId"]
                require(event["eventId"] in tasks(right)[task_id]["evidenceRefs"])
                by_member = event["action"] == "review.completed" or (
                    event["action"] == "task.started" and task_id == "two")
                require(event["deviceId"] == (device if by_member else initial["deviceId"]))
        return right

    seen = connected("member")
    if check_access:
        step("accessGranted")
        grants = access_history(act(host, "status"), project, owner, device, ["member"])
    primary, secondary = ("A-API", "B-CLIENT") if collaboration else ("one", "two")
    step("liveTasks")
    act(host, "publish", action="task.started", taskId=primary)
    agree(lambda s: tasks(s).get(primary, {}).get("lifecycle") == "started")
    act(client, "publish", action="task.started", taskId=secondary)
    live = agree(lambda s: set(tasks(s)) == {primary, secondary}
                 and tasks(s)[secondary]["lifecycle"] == "started")
    if vpn:
        check_tunnel_loss(host, client, step, vpn, offer["teamId"], connected, agree, live)
    if collaboration:
        decisions, dependency = queue_pair(host, client, step, agree, collaboration, offer["teamId"], owner, device)
        # Start outside the per-session publication window used for sharing and task completion.
        time.sleep(1.05)
        owner_snapshot = act(host, "status")["snapshot"]
        ownership = claim_and_transfer(host, client, step, offer["teamId"], owner, device, owner_snapshot)
        reports = send_reports(host, client, step, offer["teamId"], owner, device, owner_snapshot)
    step("roleDenial")
    denied = command(client, "publish", action="review.requested", taskId=primary)
    require(denied.get("error") == "denied" and denied["mode"] == "connected")
    require(act(host, "status")["reviews"] == [])
    step("roleChange" if extended else "review")
    act(host, "role", id=device, role="reviewer")
    role_seen = connected("reviewer")
    if collaboration:
        ownership = check_owner_retirement(host, client, step, offer["teamId"], owner, device,
                                           owner_snapshot, ownership)
    if check_access:
        step("accessChanged")
        require(role_seen > seen)
        roles = ["reviewer", "member"]
        grants = access_history(act(host, "status"), project, owner, device, roles, grants)
    if extended:
        prior = act(host, "status")["snapshot"]
        invalid = command(client, "publish", action="task.started", taskId="forbidden")
        require(invalid.get("error") == "denied" and invalid["mode"] == "connected")
        require(act(host, "status")["snapshot"] == prior)
        step("review")
    act(host, "publish", action="review.requested", taskId=primary)
    review = agree(lambda s: len(s["reviews"]) == 1)["reviews"][0]
    require(review["taskId"] == primary)
    if desktop_restart:
        step("reviewPreview")
        require(command(client, "previewReview") == {"previewed": True})
        require(agree(lambda s: s["reviews"] == [review])["reviews"] == [review])
        step("reviewCompletion")
    act(client, "publish", action="review.completed", **review)

    def completed(s):
        return not s["reviews"] and tasks(s).get(primary, {}).get("reviews", {}).get("completed") == 1

    before = agree(completed)["snapshot"]
    if collaboration:
        previous = pair_sessions(host, client, offer["teamId"], initial["deviceId"], device)
    if desktop_restart:
        desktop_restart(host, client)
        restarted_seen = connected("reviewer")
        require(restarted_seen > role_seen)
        role_seen = restarted_seen
        access_history(act(host, "status"), project, owner, device, roles, grants)
        require(agree(completed)["snapshot"] == before)
    step("projectPark" if desktop_restart else "reconnect")
    stopped = act(host, "stop")
    require(stopped["mode"] == "disconnected" and cleared(stopped))
    until(client, lambda s: s["mode"] == "reconnecting" and cleared(s))
    if desktop_restart:
        require(stopped["pausedTeamId"] == offer["teamId"])
        switch_project(host, client, step, local, offer["teamId"], project)
        step("mapSuspended")
        require(command(client, "mapSuspended") == {"cleared": True})
        step("reconnect")
    resumed = act(host, "resume")
    require(resumed["mode"] == "hosting" and resumed["deviceId"] == initial["deviceId"])
    restored_seen = connected("reviewer")
    if check_access:
        step("accessRestored")
        require(restored_seen > role_seen)
        access_history(act(host, "status"), project, owner, device, roles, grants)
    final_replay = agree(completed)
    require(final_replay["snapshot"] == before)
    if collaboration:
        step("reportRestored")
        check_reports(host, client, reports, before)
        restore_owner(host, client, step, offer["teamId"], owner, device, before, ownership, previous[0])
        step("overlapRestored")
        restored_overlap(host, client, project, decisions)
        restore_dependency(host, client, step, offer["teamId"], owner, device, before, dependency, previous[0])
        step("staleSessions")
        check_stale_sessions(host, client, offer["teamId"], initial["deviceId"], device,
                             previous, tasks(final_replay)[secondary]["evidenceRefs"])
    act(host, "publish", action="task.completed", taskId=secondary)
    final = agree(lambda s: tasks(s).get(secondary, {}).get("lifecycle") == "completed")
    if collaboration:
        step("replayedEvidence")
        require(final["snapshot"]["summary"]["completed"] == 4)
        require(len(final["recentEvents"]) == 10)
        require(final["recentEvents"] == act(host, "status")["recentEvents"])
        for row in final["recentEvents"]:
            by_b = row["action"] == "review.completed" or (
                row["taskId"].startswith("B-") and not (
                    row["taskId"] == secondary and row["action"] == "task.completed"))
            require(row["deviceId"] == (device if by_b else initial["deviceId"]))
            require(row["eventId"] in tasks(final)[row["taskId"]]["evidenceRefs"])
    if desktop_restart:
        step("mapAfterReconnect")
        for proc in (host, client):
            require(command(proc, "map", completed=True) == {"visible": True})
        step("accessDisplay")
        require(command(host, "checkAccess", revoked=False) == {"visible": True})
        step("desktopHandoff")
        sender, _ = pair_sessions(host, client, offer["teamId"], initial["deviceId"], device)
        refs = tasks(final)["two"]["evidenceRefs"]
        require(len(refs) == 2 and len(set(refs)) == 2)
        act(host, "handoff", **sender, recipientId=device, taskId="two", targetAgent="codex", intent="test")
        received_handoff(client, initial["deviceId"], refs, "two")
        require(act(host, "status")["collaboration"]["inbox"] == [])
        step("handoffDisplay")
        require(command(client, "showHandoff", refs=refs) == {"visible": True})
    step("revocation")
    removed = act(host, "remove", id=device)
    require(removed["members"] == [] and removed["pending"] == [])
    until(client, lambda s: s["mode"] == "disconnected" and s.get("error") == "denied" and cleared(s))
    rejected = command(client, "publish", action="task.started", taskId="blocked")
    require(rejected.get("error") == "denied" and cleared(rejected))
    current = act(host, "status")
    require(current["snapshot"] == final["snapshot"] and current["members"] == [])
    if check_access:
        step("accessRevoked")
        revoked_roles = [None, *roles]
        after = access_history(current, project, owner, device, revoked_roles, grants)
    if desktop_restart:
        step("revokedAccessDisplay")
        require(command(host, "checkAccess", revoked=True) == {"visible": True})
        step("handoffCleared")
        require(command(client, "handoffCleared", refs=refs) == {"visible": False})
    if extended:
        step("revokedResume")
        retry = act(client, "resume")
        require(retry["mode"] == "reconnecting" and retry["deviceId"] == device and cleared(retry))
        until(client, lambda s: s["mode"] == "disconnected" and s.get("error") == "denied" and cleared(s))
        current = act(host, "status")
        require(current["members"] == [] and current["pending"] == [] and current["snapshot"] == final["snapshot"])
        if check_access:
            access_history(current, project, owner, device, revoked_roles, after)
    step("shutdown")
    for proc in (client, host):
        require(command(proc, "quit") == {"stopped": True})
        if guest_shutdown:
            guest_shutdown(proc)
        else:
            proc.stdin.close()
            require(proc.wait(timeout=4) == 0)


def expired(*_):
    raise TimeoutError()


def main():
    path, ids = guard()
    checks = dict.fromkeys(STEPS, "NOT_RUN")
    report = {**ids, "status": "FAIL", "errorCategory": "NONE", "checks": checks,
              "scope": {"network": "INTERNAL_DOCKER_TWO_CONTAINERS",
                        "component": "LAN_CONTROLLER", "physicalLAN": "NOT_RUN",
                        "installedDesktop": "NOT_RUN", "nativeKeyStore": "NOT_RUN",
                        "providerExecution": "NOT_RUN"}}
    stage = "isolation"

    def step(next_stage, result="PASS"):
        nonlocal stage
        require(next_stage in checks and result in ("NOT_RUN", "PASS"))
        checks[stage] = result
        stage = next_stage

    network = "devcrew-probe-" + secrets.token_hex(16)
    processes = {}
    signal.signal(signal.SIGTERM, expired)
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(88)
    try:
        docker("network", "create", "--internal", "--driver", "bridge", network)
        require(docker("network", "inspect", "--format", "{{.Internal}}", network) == b"true")
        for side in ("host", "client"):
            name = network + "-" + side
            processes[name] = launch(name, network, ids["GITHUB_SHA"])
        exercise(*processes.values(), step)
        checks[stage] = "PASS"
    except BaseException:
        checks[stage] = "FAIL"
        report["errorCategory"] = stage
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        clean = True
        for name, proc in processes.items():
            try:
                docker("rm", "--force", name)
            except Exception:
                clean = False
            try:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=1)
                proc.stdin.close()
                proc.stdout.close()
            except Exception:
                clean = False
        try:
            docker("network", "rm", network)
        except Exception:
            clean = False
        checks["cleanup"] = "PASS" if clean else "FAIL"
        if not clean and report["errorCategory"] == "NONE":
            report["errorCategory"] = "cleanup"
        if report["errorCategory"] == "NONE":
            report["status"] = "PASS" if checks["discovery"] == "PASS" else "PASS_WITH_GAPS"
        with path.open("x", encoding="utf-8") as out:
            json.dump(report, out, indent=2)
    return int(report["status"] == "FAIL")


if __name__ == "__main__":
    try:
        result = main()
    except BaseException:
        result = 1
    sys.exit(result)
