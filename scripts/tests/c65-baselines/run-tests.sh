#!/usr/bin/env bash
# =============================================================================
# Home screenshot regeneration tests (pane #1074)
# =============================================================================
# Three parts:
#   1. check-report: scripts/ci/c65-baselines.sh reads a Playwright JSON report
#      and accepts only 6 passed, 0 skipped, 0 failed, 0 flaky.
#   2. commit: run in throwaway git repos with a throwaway bare remote. Each
#      refusal row names text the output must contain and requires that no
#      commit was made and the remote did not move.
#   3. The shape of .github/workflows/regen-home-screenshots.yml, parsed as
#      YAML (needs PyYAML). Its two "refuse this ref" steps are run for real.
#      The check is shown to fail on mutated copies of the workflow.
#
# Run: bash scripts/tests/c65-baselines/run-tests.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
SUT="${C65_UNDER_TEST:-$REPO_ROOT/scripts/ci/c65-baselines.sh}"
WORKFLOW="$REPO_ROOT/.github/workflows/regen-home-screenshots.yml"
SNAPS="tests/e2e/c65-sidebar-overlay-visual.spec.ts-snapshots"
NAMES=()
for band in narrow medium wide; do
  for state in rest hover; do NAMES+=("c65-$band-$state-webkit-darwin.png"); done
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid

# expect LABEL WANT(ok|refuse) TEXT -- COMMAND...
expect() {
  local label="$1" want="$2" text="$3" out rc
  shift 4
  out="$("$@" 2>&1)"
  rc=$?
  if [ "$want" = ok ] && [ "$rc" -ne 0 ]; then bad "$label (exit $rc): $out"; return 1; fi
  if [ "$want" = refuse ] && [ "$rc" -eq 0 ]; then bad "$label (accepted): $out"; return 1; fi
  case "$out" in
    *"$text"*) ok "$label" ;;
    *) bad "$label (no \"$text\" in: $out)"; return 1 ;;
  esac
}

# ---------------------------------------------------------------------------
echo "check-report"
report() { # FILE EXPECTED SKIPPED UNEXPECTED FLAKY [ERRORS]
  printf '{"stats":{"expected":%s,"skipped":%s,"unexpected":%s,"flaky":%s},"errors":%s}\n' \
    "$2" "$3" "$4" "$5" "${6:-[]}" >"$1"
}
row() { # LABEL WANT TEXT report-args...
  local label="$1" want="$2" text="$3"
  shift 3
  report "$WORK/report.json" "$@"
  expect "$label" "$want" "$text" -- bash "$SUT" check-report "$WORK/report.json"
}
row "6 passed"          ok     "6 passed"                 6 0 0 0
row "one skipped"       refuse "5 passed, 1 skipped"      5 1 0 0
row "all six skipped"   refuse "0 passed, 6 skipped"      0 6 0 0
row "6 passed, 1 skip"  refuse "6 passed, 1 skipped"      6 1 0 0
row "one failed"        refuse "1 failed"                 5 0 1 0
row "one flaky"         refuse "1 flaky"                  5 0 0 1
row "only 5 passed"     refuse "5 passed"                 5 0 0 0
row "7 passed"          refuse "7 passed"                 7 0 0 0
row "a run error"       refuse "1 run error"              6 0 0 0 '[{"message":"boom"}]'
echo 'not json' >"$WORK/report.json"
expect "unreadable report" refuse "cannot read the report" -- bash "$SUT" check-report "$WORK/report.json"
expect "missing report" refuse "cannot read the report" -- bash "$SUT" check-report "$WORK/absent.json"

# ---------------------------------------------------------------------------
echo "commit"
N=0
png() { printf '\211PNG\r\n\032\n%s' "$2" >"$1"; }
# Fresh remote, checkout (branch "topic" with old pictures), and artifact folder.
fixture() {
  N=$((N + 1))
  D="$WORK/f$N"
  REMOTE="$D/remote.git" R="$D/checkout" ART="$D/artifact"
  mkdir -p "$ART"
  git init -q --bare "$REMOTE"
  git init -q -b topic "$R"
  mkdir -p "$R/$SNAPS"
  local n
  for n in "${NAMES[@]}"; do png "$R/$SNAPS/$n" "old $n"; png "$ART/$n" "new $n"; done
  echo app >"$R/app.txt"
  git -C "$R" add -A
  git -C "$R" commit -qm base
  git -C "$R" remote add origin "$REMOTE"
  git -C "$R" push -q origin topic
  BASE="$(git -C "$R" rev-parse HEAD)"
}
run_commit() { (cd "$R" && bash "$SUT" commit "$ART" "${1:-refs/heads/topic}"); }
remote_head() { git -C "$REMOTE" rev-parse refs/heads/topic; }
refuses() { # LABEL TEXT [REF]
  expect "$1" refuse "$2" -- run_commit "${3:-}" || return
  if [ "$(git -C "$R" rev-parse HEAD)" = "$BASE" ] && [ "$(remote_head)" = "$BASE" ]; then
    ok "$1: nothing committed or pushed"
  else
    bad "$1: something was committed or pushed"
  fi
}

fixture
if expect "six new pictures" ok "pushed" -- run_commit; then
  got="$(git -C "$REMOTE" diff --name-only "$BASE" refs/heads/topic | sort)"
  want="$(printf "$SNAPS/%s\n" "${NAMES[@]}" | sort)"
  [ "$got" = "$want" ] && ok "exactly the six paths were pushed" || bad "pushed paths: $got"
  [ "$(git -C "$REMOTE" rev-list --count "$BASE..topic")" = 1 ] && ok "one commit" || bad "not one commit"
  meta="$(git -C "$REMOTE" log -1 --format='%an|%cn|%s' topic)"
  case "$meta" in
    "github-actions[bot]|github-actions[bot]|"*"#1074"*) ok "bot author and #1074 in the message" ;;
    *) bad "commit: $meta" ;;
  esac
fi

fixture
for n in "${NAMES[@]}"; do cp "$R/$SNAPS/$n" "$ART/$n"; done
if expect "unchanged pictures" ok "nothing changed" -- run_commit; then
  [ "$(remote_head)" = "$BASE" ] && ok "unchanged pictures make no commit" || bad "a commit was made"
fi

fixture; png "$ART/extra.png" x;                 refuses "an extra file" "exactly the six"
fixture; echo x >"$ART/.hidden";                 refuses "a hidden extra file" "exactly the six"
fixture; rm "$ART/${NAMES[0]}";                  refuses "a missing file" "missing"
fixture; rm "$ART/${NAMES[0]}"; png "$ART/other.png" x; refuses "a renamed file" "missing"
fixture; echo plain >"$ART/${NAMES[1]}";         refuses "a non-PNG" "not a PNG"
fixture; : >"$ART/${NAMES[1]}";                  refuses "an empty file" "not a PNG"
fixture; png "$D/target.png" x; ln -sf "$D/target.png" "$ART/${NAMES[2]}"; refuses "a symlink" "not a regular file"
fixture; rm "$ART/${NAMES[3]}"; mkdir "$ART/${NAMES[3]}"; refuses "a folder" "not a regular file"
fixture; echo changed >"$R/app.txt";             refuses "a changed path outside the six" "outside the six"
fixture; echo x >"$R/$SNAPS/c65-new.png";        refuses "a new file beside the six" "outside the six"
fixture
png "$D/outside.png" untouched; ln -sf "$D/outside.png" "$R/$SNAPS/${NAMES[0]}"
refuses "a destination that is a symlink" "symlink" &&
  cmp -s "$D/outside.png" <(printf '\211PNG\r\n\032\nuntouched') && ok "the symlink target is untouched" || bad "the symlink target was written"

for ref in refs/heads/main refs/heads/prod refs/heads/dependabot/x refs/tags/v1.0.0 refs/pull/1/merge topic refs/heads/; do
  fixture
  refuses "ref $ref" "refusing" "$ref"
done

fixture
git clone -q "$REMOTE" "$D/other" -b topic
echo moved >"$D/other/app.txt"
git -C "$D/other" commit -qam moved
git -C "$D/other" push -q origin topic
MOVED="$(remote_head)"
if expect "the branch moved" refuse "push was refused" -- run_commit; then
  [ "$(remote_head)" = "$MOVED" ] && ok "the moved branch was not overwritten" || bad "the branch was overwritten"
fi

# ---------------------------------------------------------------------------
echo "workflow shape"
if python3 - "$WORKFLOW" "${NAMES[@]}" <<'PY'
import copy
import os
import subprocess
import sys

import yaml

PATH, NAMES = sys.argv[1], sys.argv[2:]
SNAPS = "tests/e2e/c65-sidebar-overlay-visual.spec.ts-snapshots"


def runs(job):
    return "\n".join(str(s.get("run", "")) for s in job["steps"])


def check(doc, text):
    errs = []
    if doc.get("on", doc.get(True)) not in ("workflow_dispatch", ["workflow_dispatch"], {"workflow_dispatch": None}):
        errs.append("the only trigger must be workflow_dispatch, with no inputs")
    if "pull_request_target" in text:
        errs.append("pull_request_target")
    if doc.get("permissions") != {"contents": "read"}:
        errs.append("top-level permissions must be exactly contents: read")
    if "github.ref" not in str((doc.get("concurrency") or {}).get("group")):
        errs.append("concurrency must be per ref")
    for bad in ("secrets.", "github.token", "GITHUB_TOKEN", "--force", "claude", "anthropic"):
        if bad in str(doc):
            errs.append(f"the workflow uses {bad}")
    jobs = doc.get("jobs") or {}
    if set(jobs) != {"render", "commit"}:
        return errs + ["exactly two jobs: render and commit"]
    render, commit = jobs["render"], jobs["commit"]
    if render.get("permissions") != {"contents": "read"}:
        errs.append("render must have exactly contents: read")
    if commit.get("permissions") != {"contents": "write"}:
        errs.append("commit must have exactly contents: write")
    if commit.get("needs") != "render" or "if" in commit:
        errs.append("commit must need render and have no if")
    if render.get("runs-on") != "macos-latest":
        errs.append("render must run on macos-latest")
    for name, job in jobs.items():
        if "timeout-minutes" not in job:
            errs.append(f"{name} has no timeout")
        for s in job["steps"]:
            if "continue-on-error" in s or "if" in s:
                errs.append(f"{name}: a step sets if or continue-on-error")
            if "${{" in str(s.get("run", "")):
                errs.append(f"{name}: an expression is pasted into a run block")
            if "cache" in str(s.get("uses", "")) or "cache" in (s.get("with") or {}):
                errs.append(f"{name}: a cache is used")
        first = job["steps"][0]
        if first.get("env") != {"REF": "${{ github.ref }}"} or "uses" in first:
            errs.append(f"{name}: the first step must refuse the ref")
            continue
        for ref, allowed in [("refs/heads/chore/1074-x", True), ("refs/heads/main", False),
                             ("refs/heads/prod", False), ("refs/heads/dependabot/x", False),
                             ("refs/tags/v1.0.0", False), ("refs/pull/1/merge", False)]:
            rc = subprocess.run(["bash", "-e", "-c", str(first.get("run"))],
                                env={"PATH": os.environ["PATH"], "REF": ref},
                                capture_output=True).returncode
            if (rc == 0) != allowed:
                errs.append(f"{name}: the first step {'refuses' if allowed else 'accepts'} {ref}")

    checkout = lambda job: [s for s in job["steps"] if str(s.get("uses", "")).startswith("actions/checkout@")]
    if len(checkout(render)) != 1 or (checkout(render)[0].get("with") or {}).get("persist-credentials") is not False:
        errs.append("render must check out with persist-credentials: false")
    if len(checkout(commit)) != 1 or (checkout(commit)[0].get("with") or {}).get("ref") != "${{ github.sha }}":
        errs.append("commit must check out ${{ github.sha }}")
    for s in commit["steps"]:
        use = str(s.get("uses", ""))
        if use and (use.split("@")[0] not in ("actions/checkout", "actions/download-artifact")
                    or len(use.split("@")[1]) != 40):
            errs.append(f"commit: action not allowed or not pinned to a SHA: {use}")
    for word in ("npm", "npx", "pnpm", "node", "yarn", "cargo", "playwright", "pip"):
        if word in runs(commit).split():
            errs.append(f"commit runs {word}")
    called = [str(s["run"]).strip() for s in commit["steps"][1:] if "run" in s]
    if called != ['bash scripts/ci/c65-baselines.sh commit "$RUNNER_TEMP/baselines" "$REF"']:
        errs.append("commit must run only the commit script after the ref check")

    r = runs(render)
    for need in ('--grep "sidebar overlay visual"', "--project=webkit", "--update-snapshots=all",
                 'bash scripts/ci/c65-baselines.sh check-report "$PLAYWRIGHT_JSON_OUTPUT_NAME"',
                 "npm install -g pnpm@10.29.2", "pnpm install --frozen-lockfile",
                 "npx playwright install --with-deps webkit"):
        if need not in r:
            errs.append(f"render does not run: {need}")
    up = [s for s in render["steps"] if str(s.get("uses", "")).startswith("actions/upload-artifact@")]
    if len(up) != 1:
        errs.append("render must upload one artifact")
    else:
        w = up[0].get("with") or {}
        if sorted(str(w.get("path")).split()) != sorted(f"{SNAPS}/{n}" for n in NAMES):
            errs.append("the artifact must be exactly the six PNG paths")
        if render["steps"].index(up[0]) != len(render["steps"]) - 1 or "check-report" not in str(render["steps"][-2].get("run")):
            errs.append("check-report must run right before the upload")
    return errs


try:
    text = open(PATH).read()
    doc = yaml.safe_load(text)
except OSError as e:
    sys.exit(f"  FAIL: cannot read the workflow: {e}")

errs = check(doc, text)
for e in errs:
    print(f"  FAIL: {e}")
if errs:
    sys.exit(1)
print("  PASS: the workflow has the required shape")


def on(d, v):
    d.pop(True, None)
    d["on"] = v


MUTANTS = {
    "a push trigger": lambda d: on(d, {"workflow_dispatch": None, "push": None}),
    "a branch input": lambda d: on(d, {"workflow_dispatch": {"inputs": {"branch": {}}}}),
    "top-level write": lambda d: d.update(permissions={"contents": "write"}),
    "render can write": lambda d: d["jobs"]["render"].update(permissions={"contents": "write"}),
    "render keeps credentials": lambda d: d["jobs"]["render"]["steps"][1]["with"].update({"persist-credentials": True}),
    "commit installs": lambda d: d["jobs"]["commit"]["steps"].insert(2, {"run": "pnpm install"}),
    "render has no ref check": lambda d: d["jobs"]["render"]["steps"].pop(0),
    "commit accepts main": lambda d: d["jobs"]["commit"]["steps"][0].update(run="true"),
    "a secret": lambda d: d["jobs"]["commit"].update(env={"T": "${{ secrets.X }}"}),
    "an unpinned write-job action": lambda d: d["jobs"]["commit"]["steps"][1].update(uses="actions/checkout@v4"),
    "a seventh upload": lambda d: d["jobs"]["render"]["steps"][-1]["with"].update(path="tests/e2e"),
    "no report check": lambda d: d["jobs"]["render"]["steps"].pop(-2),
}
failed = False
for label, mutate in MUTANTS.items():
    m = copy.deepcopy(doc)
    mutate(m)
    if check(m, yaml.safe_dump(m)):
        print(f"  PASS: the shape check rejects {label}")
    else:
        print(f"  FAIL: the shape check accepts {label}")
        failed = True
sys.exit(1 if failed else 0)
PY
then ok "workflow shape and its mutants"; else bad "workflow shape"; fi

echo "c65-baselines tests: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
