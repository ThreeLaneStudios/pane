#!/usr/bin/env python3
"""Pin the MATT_ONLY_LABELS array in .github/workflows/label-gate.yml (#690, PR 1).

Usage:
  test_label_gate.py WORKFLOW            check the file; exit 1 listing every failure
  test_label_gate.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                         file and require the check to reject each

label-gate strips a listed label added by anyone but the maintainer. So
`build-test-copy` and `human-tested` must be listed (only the maintainer adds
them), and `test-copy-suggested` must never be listed: Kitteh's app adds that
one, and label-gate would strip it.
"""
import re
import sys

import yaml

EXPECTED = ["kitteh-reviewed", "skill-sync-checked", "build-test-copy", "human-tested"]
NEVER = ["test-copy-suggested"]
ARRAY = re.compile(r"MATT_ONLY_LABELS=\(\s*(.*?)\s*\)", re.S)


def labels_in(doc):
    jobs = (doc or {}).get("jobs") or {}
    runs = []
    for job in jobs.values():
        for step in (job or {}).get("steps") or []:
            run = step.get("run") if isinstance(step, dict) else None
            if isinstance(run, str) and "MATT_ONLY_LABELS=(" in run:
                runs.append(run)
    if len(runs) != 1:
        return None, f"expected exactly one run block defining MATT_ONLY_LABELS, found {len(runs)}"
    m = ARRAY.search(runs[0])
    if not m:
        return None, "MATT_ONLY_LABELS=( ... ) not found"
    items = []
    for line in m.group(1).splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        q = re.fullmatch(r'"([^"]*)"', line)
        if not q:
            return None, f"array entry is not one double-quoted name per line: {line!r}"
        items.append(q.group(1))
    return items, None


def check(doc, text):
    errs = []
    items, err = labels_in(doc)
    if err:
        return [err]
    if items != EXPECTED:
        errs.append(f"MATT_ONLY_LABELS must be exactly {EXPECTED}, got {items}")
    for name in NEVER:
        if name in items:
            errs.append(f"{name} must not be in MATT_ONLY_LABELS (Kitteh's app adds it)")
        if name in text:
            errs.append(f"{name} must not appear anywhere in label-gate.yml")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutate_text(text):
    def sub(name, old, new):
        if old not in text:
            raise SystemExit(f"mutant '{name}' needs {old!r}, which is not in the file")
        yield name, text.replace(old, new, 1)

    yield from sub("test-copy-suggested added", '"human-tested"\n',
                   '"human-tested"\n            "test-copy-suggested"\n')
    yield from sub("build-test-copy dropped", '            "build-test-copy"\n', "")
    yield from sub("human-tested dropped", '            "human-tested"\n', "")
    yield from sub("kitteh-reviewed dropped", '            "kitteh-reviewed"\n', "")
    yield from sub("label renamed", '"build-test-copy"', '"build-test-copies"')
    yield from sub("second array defined", "      - name: Check label permissions\n",
                   "      - name: Shadow\n        run: |\n          MATT_ONLY_LABELS=(\n"
                   "            \"x\"\n          )\n      - name: Check label permissions\n")


def main():
    args = sys.argv[1:]
    mutants = bool(args and args[0] == "--mutants")
    if mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_label_gate.py [--mutants] WORKFLOW")
    try:
        doc, text = load(args[0])
    except OSError as e:
        print(f"FAIL: cannot read {args[0]}: {e.strerror}")
        return 1
    errs = check(doc, text)
    if not mutants:
        for e in errs:
            print(f"FAIL: {e}")
        if errs:
            return 1
        print("label-gate.yml: MATT_ONLY_LABELS is exactly the pinned list")
        return 0
    if errs:
        print("the unmutated file already fails:")
        for e in errs:
            print(f"  FAIL: {e}")
        return 1
    missed = 0
    n = 0
    for name, mtext in mutate_text(text):
        n += 1
        try:
            merrs = check(yaml.safe_load(mtext), mtext)
        except yaml.YAMLError:
            merrs = ["unparseable"]
        if merrs:
            print(f"mutant caught: {name} -> {merrs[0]}")
        else:
            print(f"MUTANT MISSED: {name}")
            missed += 1
    print(f"{n - missed}/{n} mutants caught")
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
