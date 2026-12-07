#!/usr/bin/env bash
# =============================================================================
# storage-paths tests
# =============================================================================
# Part of #690. Checks scripts/ci-guards/storage-paths.sh, the list of files
# that change how Pane stores data: every listed path exists, the array has
# the exact shape scripts/kitteh-plan.py (pane-tester-panel) parses, there are
# no duplicates, and the list equals the pinned copy below, so changing the
# list means changing this test in the same PR.
#
# Run: bash scripts/tests/storage-paths/run-tests.sh
# Optional: STORAGE_PATHS_FILE=/path/to/other.sh to check another file (used
# to show each check can fail).
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
FILE="${STORAGE_PATHS_FILE:-$REPO_ROOT/scripts/ci-guards/storage-paths.sh}"

if [ ! -f "$FILE" ]; then
  echo "FAIL: $FILE does not exist"
  exit 1
fi

python3 -I - "$FILE" "$REPO_ROOT" <<'PYEOF'
import os
import re
import sys

path, repo = sys.argv[1], sys.argv[2]

# The pinned list. Changing storage-paths.sh means changing this list in the
# same PR; an accidental edit fails here.
EXPECTED = [
    "src-tauri/src/migrations.rs$",
    "src-tauri/src/database.rs$",
    "src-tauri/src/backup.rs$",
    "src-tauri/src/import.rs$",
    "src-tauri/src/notes.rs$",
    "src-tauri/src/projects.rs$",
    "src-tauri/src/agents.rs$",
    "src-tauri/src/system_files.rs$",
    "src-tauri/src/sync/keystore.rs$",
    "src-tauri/src/sync/keystore_migration.rs$",
    "src-tauri/src/ai/credential_migration.rs$",
]

fails = []
text = open(path).read()

# The same regex scripts/kitteh-plan.py uses for CORE_PATHS.
block = re.search(r"STORAGE_PATHS=\(\s*\n(.*?)\n\s*\)", text, re.S)
got = []
if not block:
    fails.append("STORAGE_PATHS array not found by the kitteh-plan.py regex")
else:
    body = block.group(1)
    if "#" in body:
        fails.append("the array must hold no comments")
    lines = [l for l in body.split("\n")]
    for l in lines:
        if not re.fullmatch(r'\s*"[^"\s]+"\s*', l):
            fails.append(f"malformed array line: {l!r}")
    got = re.findall(r'"([^"]+)"', body)
    if not got:
        fails.append("the array is empty")
    if len(text.split("STORAGE_PATHS=(")) != 2:
        fails.append("the opening line must appear exactly once in the file")

dupes = sorted({p for p in got if got.count(p) > 1})
if dupes:
    fails.append(f"duplicate entries: {dupes}")

for p in got:
    if not p.endswith("$"):
        fails.append(f"entry must end with $ (one whole file): {p}")
        continue
    if not os.path.isfile(os.path.join(repo, p[:-1])):
        fails.append(f"listed path does not exist: {p[:-1]}")

if got != EXPECTED:
    fails.append(f"list differs from the pinned list:\n  got  {got}\n  want {EXPECTED}")

if fails:
    for f in fails:
        print("FAIL:", f)
    sys.exit(1)
print(f"PASS: {len(got)} entries, all exist, well formed, no duplicates, equal to the pinned list")
PYEOF
