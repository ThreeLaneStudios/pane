#!/usr/bin/env python3
"""Write the scenarios for scripts/ci/test-copy-authorize.sh (#690, PR 1).

Usage: make_fixtures.py OUT_DIR

Each scenario is a directory under OUT_DIR holding:
  env.txt        KEY=VALUE lines the runner exports before calling the script
  events.ndjson  issue events, one JSON object per line (the shape
                 `gh api --paginate .../issues/N/events --jq '.[] | tojson'` gives)
  labels.ndjson  the PR's labels now, one JSON object per line
and OUT_DIR/manifest.txt has one line per scenario:
  name|want_exit|want_build|needle
want_exit is 0 (decided) or 2 (error); want_build is true or false; needle is
text the output must contain.

Ids come from the environment (kitteh-gate-config.sh is sourced by the
runner), so no id is written in this file.
"""
import json
import os
import sys

MATT = int(os.environ["KITTEH_MATT_ID"])
BRIT = int(os.environ["KITTEH_BRIT_ID"])
BOT = int(os.environ["KITTEH_BOT_ID"])
LABEL = "build-test-copy"
REPO_ID = "111"
FORK_ID = "222"

_next_id = [1000]


def ev(kind, name, actor, when, eid=None):
    if eid is None:
        _next_id[0] += 1
        eid = _next_id[0]
    return {
        "id": eid,
        "event": kind,
        "label": {"name": name},
        "actor": {"id": actor, "login": "someone"},
        "created_at": when,
    }


def other(kind, when):
    _next_id[0] += 1
    return {"id": _next_id[0], "event": kind, "actor": {"id": BRIT}, "created_at": when}


T1 = "2026-12-01T10:00:00Z"
T2 = "2026-12-01T11:00:00Z"
T3 = "2026-12-01T12:00:00Z"

HAS = [{"name": LABEL}]
NONE = []


def base_env(action, sender, label="", head=REPO_ID, base=REPO_ID):
    return {
        "TC_ACTION": action,
        "TC_LABEL": label,
        "TC_SENDER_ID": str(sender),
        "TC_HEAD_REPO_ID": head,
        "TC_BASE_REPO_ID": base,
    }


SCENARIOS = []


def case(name, want_exit, want_build, needle, env, events, labels, raw_events=None, raw_labels=None,
         drop=()):
    SCENARIOS.append((name, want_exit, want_build, needle, env, events, labels, raw_events, raw_labels, drop))


matt_added = [ev("labeled", LABEL, MATT, T1)]

# --- builds ---------------------------------------------------------------
case("labeled by Matt builds", 0, "true", "authorized",
     base_env("labeled", MATT, LABEL), matt_added, HAS)
case("push after Matt's label builds", 0, "true", "authorized",
     base_env("synchronize", MATT), matt_added, HAS)
case("push by someone else after Matt's label builds (pusher does not decide)", 0, "true", "authorized",
     base_env("synchronize", BRIT), matt_added, HAS)
case("re-added by Matt after a removal builds", 0, "true", "authorized",
     base_env("synchronize", BRIT),
     [ev("labeled", LABEL, MATT, T1), ev("unlabeled", LABEL, MATT, T2), ev("labeled", LABEL, MATT, T3)], HAS)
case("other labels and events are ignored", 0, "true", "authorized",
     base_env("synchronize", BRIT),
     [ev("labeled", LABEL, MATT, T1), ev("labeled", "test-copy-suggested", BOT, T2),
      ev("unlabeled", "kitteh-reviewed", BOT, T3), other("head_ref_force_pushed", T3)],
     HAS + [{"name": "test-copy-suggested"}])
case("events out of order are sorted by time", 0, "true", "authorized",
     base_env("synchronize", BRIT),
     [ev("labeled", LABEL, MATT, T3), ev("labeled", LABEL, BRIT, T1)], HAS)
case("same time is ordered by event id", 0, "true", "authorized",
     base_env("synchronize", BRIT),
     [ev("labeled", LABEL, MATT, T2, eid=5002), ev("labeled", LABEL, BRIT, T2, eid=5001)], HAS)

# --- no build -------------------------------------------------------------
case("labeled by someone else is not authorized", 0, "false", "not authorized",
     base_env("labeled", BRIT, LABEL), [ev("labeled", LABEL, BRIT, T1)], HAS)
case("labeled event from a non-Matt sender is refused even if history says Matt", 0, "false", "not authorized",
     base_env("labeled", BRIT, LABEL), matt_added, HAS)
case("newest label event by someone else is not authorized on a push", 0, "false", "not authorized",
     base_env("synchronize", MATT), [ev("labeled", LABEL, MATT, T1), ev("labeled", LABEL, BRIT, T2)], HAS)
case("bot re-label is not authorized", 0, "false", "not authorized",
     base_env("synchronize", MATT),
     [ev("labeled", LABEL, MATT, T1), ev("unlabeled", LABEL, MATT, T2), ev("labeled", LABEL, BOT, T3)], HAS)
case("label removed then push builds nothing", 0, "false", "not on the pull request",
     base_env("synchronize", MATT), [ev("labeled", LABEL, MATT, T1), ev("unlabeled", LABEL, MATT, T2)], NONE)
case("newest event is a removal even if the label list lags", 0, "false", "removal",
     base_env("synchronize", MATT), [ev("labeled", LABEL, MATT, T1), ev("unlabeled", LABEL, MATT, T2)], HAS)
case("label gone from the PR even if history says added builds nothing", 0, "false", "not on the pull request",
     base_env("synchronize", MATT), matt_added, NONE)
case("label never added builds nothing", 0, "false", "never added",
     base_env("synchronize", MATT), [], HAS)
case("push with no label builds nothing", 0, "false", "not on the pull request",
     base_env("synchronize", MATT), [], NONE)
case("fork pull request is not built", 0, "false", "forks are not built",
     base_env("labeled", MATT, LABEL, head=FORK_ID), matt_added, HAS)
case("fork pull request push is not built", 0, "false", "forks are not built",
     base_env("synchronize", MATT, head=FORK_ID), matt_added, HAS)
case("deleted head repository is not built", 0, "false", "forks are not built",
     base_env("synchronize", MATT, head=""), matt_added, HAS)
case("another label's event builds nothing", 0, "false", "not the build label",
     base_env("labeled", MATT, "test-copy-suggested"), matt_added, HAS + [{"name": "test-copy-suggested"}])
case("an unhandled event builds nothing", 0, "false", "not handled",
     base_env("opened", MATT), matt_added, HAS)

# --- errors (fail closed, exit 2) -----------------------------------------
case("malformed event line is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), None, HAS, raw_events="{not json\n")
case("event without an actor id is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), None, HAS,
     raw_events=json.dumps({"id": 9, "event": "labeled", "label": {"name": LABEL}, "actor": None,
                            "created_at": T1}) + "\n")
case("event without a time is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), None, HAS,
     raw_events=json.dumps({"id": 9, "event": "labeled", "label": {"name": LABEL},
                            "actor": {"id": MATT}}) + "\n")
case("event with a bad time is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), None, HAS,
     raw_events=json.dumps({"id": 9, "event": "labeled", "label": {"name": LABEL},
                            "actor": {"id": MATT}, "created_at": "yesterday"}) + "\n")
case("label without a name is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), matt_added, None, raw_labels=json.dumps({"color": "fff"}) + "\n")
case("missing events file is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), matt_added, HAS, drop=("events",))
case("missing labels file is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT), matt_added, HAS, drop=("labels",))
case("non-numeric sender id is an error", 2, "false", "cannot decide",
     base_env("synchronize", "matthewcarano"), matt_added, HAS)
case("empty maintainer id is an error", 2, "false", "cannot decide",
     dict(base_env("synchronize", MATT), KITTEH_MATT_ID=""), matt_added, HAS)
case("non-numeric base repo id is an error", 2, "false", "cannot decide",
     base_env("synchronize", MATT, base="x"), matt_added, HAS)


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    lines = []
    for i, (name, want_exit, want_build, needle, env, events, labels, raw_events, raw_labels, drop) in \
            enumerate(SCENARIOS):
        d = os.path.join(out, f"s{i:02d}")
        os.makedirs(d)
        with open(os.path.join(d, "env.txt"), "w") as f:
            for k, v in env.items():
                f.write(f"{k}={v}\n")
        if "events" not in drop:
            with open(os.path.join(d, "events.ndjson"), "w") as f:
                if raw_events is not None:
                    f.write(raw_events)
                else:
                    for e in events:
                        f.write(json.dumps(e) + "\n")
        if "labels" not in drop:
            with open(os.path.join(d, "labels.ndjson"), "w") as f:
                if raw_labels is not None:
                    f.write(raw_labels)
                else:
                    for lab in labels:
                        f.write(json.dumps(lab) + "\n")
        lines.append(f"s{i:02d}|{name}|{want_exit}|{want_build}|{needle}")
    with open(os.path.join(out, "manifest.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    print(f"{len(SCENARIOS)} scenarios written")


if __name__ == "__main__":
    main()
