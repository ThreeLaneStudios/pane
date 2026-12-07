#!/usr/bin/env bash
# =============================================================================
# test-copy-authorize.sh -- may this event build a test copy? (#690, PR 1)
# =============================================================================
# Called by .github/workflows/test-copy.yml. Decides from data, never from who
# pushed. Builds only when all hold:
#   1. the event is `labeled` (with the build-test-copy label) or `synchronize`;
#   2. the head repo is the base repo (fork PRs are not built);
#   3. on a `labeled` event, the sender is the maintainer;
#   4. build-test-copy is on the PR now;
#   5. the newest build-test-copy event in the PR's issue events is a
#      `labeled` by the maintainer (numeric id).
# On a push the sender is ignored: the maintainer's label is what authorizes
# the rebuild.
#
# Input (environment):
#   TC_ACTION         github.event.action
#   TC_LABEL          github.event.label.name (empty on a push)
#   TC_SENDER_ID      github.event.sender.id
#   TC_HEAD_REPO_ID   github.event.pull_request.head.repo.id (empty if deleted)
#   TC_BASE_REPO_ID   github.event.pull_request.base.repo.id
#   KITTEH_MATT_ID    from scripts/ci-guards/kitteh-gate-config.sh (base copy)
#   TC_EVENTS_FILE    issue events, one JSON object per line
#   TC_LABELS_FILE    the PR's labels now, one JSON object per line
#
# Output (stdout): exactly one `build=true` or `build=false` line, then a
# `reason=...` line. The reason holds no label text or other PR-controlled
# string.
# Exit: 0 decided; 2 cannot decide (bad or missing input), with build=false.
# Fails closed: anything unexpected is an error, never a build.
#
# Tests: scripts/tests/test-copy/run-tests.sh
# =============================================================================
set -uo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  echo "build=false"
  echo "reason=cannot decide: python3 is missing"
  exit 2
fi

exec python3 -I - <<'PYEOF'
import json
import os
import re
import sys
from datetime import datetime

LABEL = "build-test-copy"
DIGITS = re.compile(r"^[0-9]+$")


class Undecidable(Exception):
    pass


def say(build, reason):
    print("build=true" if build else "build=false")
    print(f"reason={reason}")


def env_id(name, allow_empty=False):
    value = os.environ.get(name)
    if value is None:
        raise Undecidable(f"{name} is not set")
    if value == "" and allow_empty:
        return None
    if not DIGITS.match(value):
        raise Undecidable(f"{name} is not a number")
    return int(value)


def read_ndjson(var):
    path = os.environ.get(var, "")
    if not path:
        raise Undecidable(f"{var} is not set")
    try:
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
    except OSError as e:
        raise Undecidable(f"cannot read {var}: {e.strerror}")
    items = []
    for n, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            raise Undecidable(f"{var} line {n} is not JSON")
        if not isinstance(obj, dict):
            raise Undecidable(f"{var} line {n} is not an object")
        items.append(obj)
    return items


def need(obj, keys, what):
    cur = obj
    for k in keys:
        if not isinstance(cur, dict) or cur.get(k) is None:
            raise Undecidable(f"missing {what}")
        cur = cur[k]
    return cur


def need_int(obj, keys, what):
    value = need(obj, keys, what)
    if isinstance(value, bool) or not isinstance(value, int):
        raise Undecidable(f"{what} is not a number")
    return value


def need_time(obj, keys, what):
    value = need(obj, keys, what)
    if not isinstance(value, str):
        raise Undecidable(f"{what} is not a time")
    try:
        when = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Undecidable(f"{what} is not a time")
    if when.tzinfo is None:
        raise Undecidable(f"{what} has no time zone")
    return when


def decide():
    action = os.environ.get("TC_ACTION", "")
    label = os.environ.get("TC_LABEL", "")
    sender = env_id("TC_SENDER_ID")
    matt = env_id("KITTEH_MATT_ID")
    base_repo = env_id("TC_BASE_REPO_ID")
    head_repo = env_id("TC_HEAD_REPO_ID", allow_empty=True)
    events = read_ndjson("TC_EVENTS_FILE")
    names_now = {need(lab, ["name"], "label name") for lab in read_ndjson("TC_LABELS_FILE")}

    if action not in ("labeled", "synchronize"):
        return False, "this event is not handled by the test copy build; nothing to build"
    if action == "labeled" and label != LABEL:
        return False, f"the added label is not the build label ({LABEL}); nothing to build"
    if head_repo is None or head_repo != base_repo:
        return False, "forks are not built; copy the branch into the repo first"
    if action == "labeled" and sender != matt:
        return False, f"not authorized: {LABEL} was added by id {sender}, not the maintainer"
    if LABEL not in names_now:
        return False, f"{LABEL} is not on the pull request now; nothing to build"

    history = []
    for e in events:
        kind = need(e, ["event"], "issue event type")
        if kind not in ("labeled", "unlabeled"):
            continue
        if need(e, ["label", "name"], "label event label name") != LABEL:
            continue
        history.append((
            need_time(e, ["created_at"], "label event created_at"),
            need_int(e, ["id"], "label event id"),
            kind,
            need_int(e, ["actor", "id"], "label event actor id"),
        ))
    if not history:
        return False, f"{LABEL} was never added; nothing to build"
    history.sort()
    _, _, kind, actor = history[-1]
    if kind != "labeled":
        return False, f"the newest {LABEL} event is a removal; nothing to build"
    if actor != matt:
        return False, f"not authorized: the newest {LABEL} label was added by id {actor}, not the maintainer"
    return True, f"authorized: {LABEL} was added by the maintainer and is on the pull request"


try:
    build, reason = decide()
except Undecidable as err:
    say(False, f"cannot decide: {err}")
    sys.exit(2)
say(build, reason)
sys.exit(0)
PYEOF
