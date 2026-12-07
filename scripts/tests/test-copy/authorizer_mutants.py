#!/usr/bin/env python3
"""Write mutated copies of scripts/ci/test-copy-authorize.sh (#690, PR 1).

Usage: authorizer_mutants.py AUTHORIZER OUT_DIR

Each mutant breaks exactly one rule. run-tests.sh runs every scenario against
each copy and requires at least one scenario to fail, which shows the
scenarios can catch that rule being lost. Writes OUT_DIR/mutants.txt with one
`file|name` line per mutant. Exits 1 if a substitution no longer matches the
script (the mutant list must follow the code, not silently skip).
"""
import os
import sys

MUTANTS = [
    ("an unhandled event builds",
     'if action not in ("labeled", "synchronize"):', "if False:"),
    ("another label's event builds",
     "if action == \"labeled\" and label != LABEL:", "if False:"),
    ("forks are built",
     "if head_repo is None or head_repo != base_repo:", "if False:"),
    ("a non-maintainer sender on a label event builds",
     "if action == \"labeled\" and sender != matt:", "if False:"),
    ("the label need not be on the pull request now",
     "if LABEL not in names_now:", "if False:"),
    ("other labels' events count",
     'if need(e, ["label", "name"], "label event label name") != LABEL:', "if False:"),
    ("history is not sorted",
     "history.sort()", "pass"),
    ("the oldest event decides",
     "history[-1]", "history[0]"),
    ("a removal is ignored",
     'if kind != "labeled":', "if False:"),
    ("the pusher decides, not the label's actor",
     "if actor != matt:", "if sender != matt:"),
    ("an error builds",
     'say(False, f"cannot decide: {err}")', 'say(True, f"cannot decide: {err}")'),
    ("an error exits 0",
     "sys.exit(2)", "sys.exit(0)"),
]


def main():
    src, out = sys.argv[1], sys.argv[2]
    with open(src) as f:
        text = f.read()
    os.makedirs(out, exist_ok=True)
    lines = []
    for i, (name, old, new) in enumerate(MUTANTS):
        if old not in text:
            print(f"mutant '{name}' needs {old!r}, which is not in {src}")
            return 1
        path = os.path.join(out, f"m{i:02d}.sh")
        with open(path, "w") as f:
            f.write(text.replace(old, new, 1))
        lines.append(f"{path}|{name}")
    with open(os.path.join(out, "mutants.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
