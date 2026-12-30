#!/usr/bin/env python3
"""Build the Discord line for a newly opened issue (#1402).

Usage: build.py PAYLOAD_PATH

Reads the event file (GITHUB_EVENT_PATH), so no title or login ever passes
through a shell. An `issues` event takes the issue from that file and stays
quiet for the two team authors. A hand start reads the issue named by
`issue_number` through `gh api` and sends it whoever wrote it.

Writes `send=true` (and the payload file) or `send=false` to GITHUB_OUTPUT.
An error prints `::error::`, writes neither, and exits 2. The body of the
issue is never read into the message, and the title is never logged.

Team ids come from scripts/ci-guards/kitteh-gate-config.sh: KITTEH_MATT_ID
and KITTEH_BRIT_ID.
"""
import json
import os
import re
import subprocess
import sys
import unicodedata

TITLE_LIMIT = 100
SUPPRESS_EMBEDS = 4


class AlertError(Exception):
    pass


def clean(text):
    """One line of at most TITLE_LIMIT characters that cannot ping, link, or format."""
    # Categories C*: control, hidden format (bidi, zero width), and lone surrogates.
    kept = (" " if c.isspace() else c for c in text
            if c.isspace() or not unicodedata.category(c).startswith("C"))
    line = " ".join("".join(kept).split())
    if len(line) > TITLE_LIMIT:
        line = line[:TITLE_LIMIT - 1].rstrip() + "\u2026"
    line = re.sub(r"([\\*_~`|\[\]()<>#])", r"\\\1", line)
    # A zero width space breaks mentions and bare links.
    line = line.replace("@", "@\u200b").replace("://", ":\u200b//")
    return re.sub(r"(\.[A-Za-z]{2,})/", "\\1\u200b/", line)


def env(name, pattern):
    value = os.environ.get(name, "")
    # fullmatch with ASCII classes: other scripts' digits are refused.
    if not re.fullmatch(pattern, value):
        raise AlertError(f"missing or bad setting: {name}")
    return value


def field(obj, key, kind):
    value = obj.get(key) if isinstance(obj, dict) else None
    # bool is a subclass of int, so compare the exact type.
    if type(value) is not kind:
        raise AlertError(f"the issue data has no usable '{key}'")
    return value


def read_issue(repo, number):
    result = subprocess.run(["gh", "api", f"repos/{repo}/issues/{number}"],
                            capture_output=True, text=True, timeout=60)
    if result.returncode != 0:
        why = (result.stderr.strip().splitlines() or ["no detail"])[0]
        raise AlertError(f"issue {number} could not be read: {why}")
    issue = json.loads(result.stdout)
    if field(issue, "number", int) != int(number):
        raise AlertError("the API returned a different issue")
    return issue


def build(repo, team_ids):
    """Return the payload to send, or None to stay quiet."""
    name = os.environ.get("GITHUB_EVENT_NAME", "")
    with open(env("GITHUB_EVENT_PATH", r".+"), encoding="utf-8") as f:
        event = json.load(f)
    if name == "issues":
        issue = field(event, "issue", dict)
    elif name == "workflow_dispatch":
        number = field(field(event, "inputs", dict), "issue_number", str)
        if not re.fullmatch(r"[0-9]+", number):
            raise AlertError("issue_number must be digits only")
        issue = read_issue(repo, number)
    else:
        raise AlertError("this runs only for an opened issue or a hand start")

    number = field(issue, "number", int)
    user = field(issue, "user", dict)
    author = field(user, "id", int)
    if name == "issues" and author in team_ids:
        print(f"[issue-alert] issue {number}: opened by a team account, nothing to send")
        return None
    title = clean(field(issue, "title", str)) or "(no title)"
    login = clean(field(user, "login", str))
    print(f"[issue-alert] issue {number}: sending")
    return {
        "content": f"New issue from {login}: {title} https://github.com/{repo}/issues/{number}",
        "allowed_mentions": {"parse": []},
        "flags": SUPPRESS_EMBEDS,
    }


def main():
    if len(sys.argv) != 2:
        print("::error::usage: build.py PAYLOAD_PATH")
        return 2
    try:
        output = env("GITHUB_OUTPUT", r".+")
        repo = env("GITHUB_REPOSITORY", r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
        team_ids = {int(env(n, r"[0-9]+")) for n in ("KITTEH_MATT_ID", "KITTEH_BRIT_ID")}
        payload = build(repo, team_ids)
        if payload is not None:
            with open(sys.argv[1], "w", encoding="utf-8") as f:
                json.dump(payload, f)
        with open(output, "a", encoding="utf-8") as f:
            f.write(f"send={'false' if payload is None else 'true'}\n")
    except (AlertError, OSError, ValueError, subprocess.TimeoutExpired) as exc:
        print(f"::error::[issue-alert] {exc}")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
