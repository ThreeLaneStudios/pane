#!/usr/bin/env bash
# =============================================================================
# Screen test workflow tests (pane #1240)
# =============================================================================
# Three parts:
#   1. scripts/ci/visual-needed.sh: which changed paths may skip the screen
#      test. The default is to run it.
#   2. The "decide" step of .github/workflows/visual-smoke-check.yml, run for
#      real in a throwaway git repo (rename out of src/, unreadable diff).
#   3. The shape of that workflow and of gate-4d-comment.yml, parsed as YAML
#      (needs PyYAML). The final job's step is run for every combination of
#      results. The check is shown to fail on mutated copies.
#
# Run: bash scripts/tests/visual-regression/run-tests.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
SUT="${VISUAL_NEEDED_UNDER_TEST:-$REPO_ROOT/scripts/ci/visual-needed.sh}"
WORKFLOWS="$REPO_ROOT/.github/workflows"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

# ---------------------------------------------------------------------------
echo "which paths need the screen test"
# decides LABEL true|false PATH...
decides() {
  local label="$1" want="$2" out rc
  shift 2
  out="$(printf '%s\n' "$@" | CHANGED_FILES_ERROR="" bash "$SUT" 2>&1)"
  rc=$?
  if [ "$rc" -eq 0 ] && [ "$(grep -c "^run=" <<<"$out")" = 1 ] && grep -qx "run=$want" <<<"$out"; then
    ok "$label"
  else
    bad "$label (exit $rc): $out"
  fi
}

for p in src/app.css src/routes/+page.svelte src/lib/components/A.svelte src/lib/services/a.ts \
         src/lib/utils/a.ts src/lib/types.ts static/fonts/a.woff2 tests/e2e/c65-sidebar-overlay-visual.spec.ts \
         tests/e2e/tauri-mock.ts playwright.config.ts vite.config.ts svelte.config.js tsconfig.json \
         package.json pnpm-lock.yaml pnpm-workspace.yaml .github/workflows/visual-smoke-check.yml \
         scripts/ci/visual-needed.sh scripts/tests/visual-regression/run-tests.sh \
         brand-new-file.xyz newdir/a.rs newdir/README.md .gitignore LICENSE; do
  decides "runs for $p" true "$p"
done
for p in src-tauri/src/lib.rs src-gateway/src/main.rs docs/spec/testing.md recipes/a.yml .claude/settings.json \
         README.md CHANGELOG.md scripts/ci/journeys-needed.sh scripts/tests/c65-baselines/run-tests.sh \
         .github/workflows/e2e-linux.yml .github/workflows/regen-home-screenshots.yml .github/dependabot.yml; do
  decides "skips for $p" false "$p"
done
decides "skips when every path is safe" false docs/a.md src-tauri/Cargo.toml README.md
decides "one unsafe path among safe ones runs" true docs/a.md src/app.css README.md
decides "an unsafe path listed first runs" true src/app.css docs/a.md
decides "a quoted (unusual) path runs" true '"docs/\303\251.md"'
decides "a look-alike folder runs" true docs-new/a.txt

out="$(CHANGED_FILES_ERROR="" bash "$SUT" </dev/null 2>&1)"
grep -qx "run=true" <<<"$out" && ok "an empty list runs" || bad "an empty list: $out"
out="$(printf 'docs/a.md\n' | CHANGED_FILES_ERROR="git diff failed" bash "$SUT" 2>&1)"
grep -qx "run=true" <<<"$out" && ok "a failed diff runs" || bad "a failed diff: $out"
out="$(printf 'docs/a.md\nsrc/app.css' | CHANGED_FILES_ERROR="" bash "$SUT" 2>&1)"
grep -qx "run=true" <<<"$out" && ok "a last line with no newline is read" || bad "no trailing newline: $out"

# ---------------------------------------------------------------------------
echo "the decide step"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid

STEP="$WORK/decide.sh"
if ! python3 - "$WORKFLOWS/visual-smoke-check.yml" >"$STEP" <<'PY'
import sys
import yaml

doc = yaml.safe_load(open(sys.argv[1]))
steps = [s for s in doc["jobs"]["visual-changes"]["steps"] if s.get("id") == "decide"]
print(steps[0]["run"])
PY
then
  bad "the workflow has a visual-changes decide step"
else
  R="$WORK/repo"
  git init -q -b main "$R"
  mkdir -p "$R/src" "$R/docs" "$R/scripts/ci"
  cp "$SUT" "$R/scripts/ci/visual-needed.sh"
  seq 1 50 >"$R/src/a.css"
  git -C "$R" add -A && git -C "$R" commit -qm base
  BASE="$(git -C "$R" rev-parse HEAD)"
  git -C "$R" mv src/a.css docs/a.css && git -C "$R" commit -qm move
  MOVED="$(git -C "$R" rev-parse HEAD)"
  echo x >"$R/docs/b.md" && git -C "$R" add -A && git -C "$R" commit -qm docs
  DOCS="$(git -C "$R" rev-parse HEAD)"
  step() { # LABEL true|false BASE HEAD
    local out rc
    : >"$WORK/output"
    out="$(cd "$R" && BASE_SHA="$3" HEAD_SHA="$4" RUNNER_TEMP="$WORK" GITHUB_OUTPUT="$WORK/output" bash -e "$STEP" 2>&1)"
    rc=$?
    if [ "$rc" -eq 0 ] && grep -qx "run=$2" "$WORK/output"; then ok "$1"; else bad "$1 (exit $rc): $out"; fi
  }
  step "a rename out of src/ runs" true "$BASE" "$MOVED"
  step "a docs-only change skips" false "$MOVED" "$DOCS"
  step "an unreadable base runs" true 0000000000000000000000000000000000000001 "$DOCS"
  step "no change at all runs" true "$DOCS" "$DOCS"
fi

# ---------------------------------------------------------------------------
echo "workflow shape"
if python3 - "$WORKFLOWS" <<'PY'
import copy
import glob
import itertools
import os
import subprocess
import sys

import yaml

DIR = sys.argv[1]
SCREEN = "visual-smoke-check.yml"
COMMENT = "gate-4d-comment.yml"
FINAL = "sidebar-overlay-visual-regression"
COMMAND = ("npx playwright test c65-sidebar-overlay-visual.spec.ts --project=webkit "
           "--shard=${{ matrix.shard }}/${{ strategy.job-total }} --reporter=list,html")
RESULTS = ("success", "failure", "cancelled", "skipped")


def triggers(doc):
    return doc.get("on", doc.get(True)) or {}


def final_passes(step, changes, run, shards):
    values = {"${{ needs.visual-changes.result }}": changes,
              "${{ needs.visual-changes.outputs.run }}": run,
              "${{ needs.visual-shard.result }}": shards}
    env = {k: values.get(v, v) for k, v in (step.get("env") or {}).items()}
    env["PATH"] = os.environ["PATH"]
    return subprocess.run(["bash", "-e", "-c", str(step.get("run"))], env=env,
                          capture_output=True).returncode == 0


def check(screen, comment, others):
    errs = []
    on = triggers(screen)
    if set(on) != {"pull_request"}:
        return ["the screen workflow must be triggered by pull_request only"]
    pr = on["pull_request"] or {}
    if pr.get("types") != ["opened", "synchronize", "reopened"]:
        errs.append("types must be opened, synchronize, reopened (not edited)")
    if set(pr) != {"branches", "types"} or pr.get("branches") != ["main"]:
        errs.append("the trigger must be branches [main] with no paths filter")
    if screen.get("permissions") != {"contents": "read"}:
        errs.append("permissions must be contents: read")
    conc = screen.get("concurrency") or {}
    if conc.get("group") != "visual-regression-${{ github.event.pull_request.number }}":
        errs.append("concurrency must be per pull request")
    if conc.get("cancel-in-progress") is not True:
        errs.append("an older run must be cancelled")

    jobs = screen.get("jobs") or {}
    if set(jobs) != {"visual-changes", "visual-shard", FINAL}:
        return errs + [f"exactly three jobs: visual-changes, visual-shard, {FINAL}"]
    changes, shard, final = jobs["visual-changes"], jobs["visual-shard"], jobs[FINAL]
    for name, job in jobs.items():
        if "continue-on-error" in job or any("continue-on-error" in s for s in job["steps"]):
            errs.append(f"{name}: continue-on-error")
        if "name" in job:
            errs.append(f"{name}: a name would change the check name")

    if "if" in changes or "needs" in changes or any("if" in s for s in changes["steps"]):
        errs.append("visual-changes must always run")
    if changes.get("outputs") != {"run": "${{ steps.decide.outputs.run }}"}:
        errs.append("visual-changes must output run")
    if (changes["steps"][0].get("with") or {}).get("fetch-depth") != 0:
        errs.append("visual-changes needs full history")

    if shard.get("runs-on") != "macos-latest":
        errs.append("shards must run on macos-latest")
    if shard.get("needs") not in ("visual-changes", ["visual-changes"]):
        errs.append("shards must need visual-changes")
    if shard.get("if") != "needs.visual-changes.outputs.run == 'true'":
        errs.append("shards must run exactly when run == 'true'")
    strategy = shard.get("strategy") or {}
    if strategy.get("fail-fast") is not False:
        errs.append("fail-fast must be false")
    if strategy.get("matrix") != {"shard": [1, 2, 3, 4]}:
        errs.append("the matrix must be shards 1 to 4")
    if shard.get("timeout-minutes") != 30:
        errs.append("shards must time out at 30 minutes")
    runs = [str(s.get("run", "")).strip() for s in shard["steps"]]
    if [r for r in runs if "playwright test" in r] != [COMMAND]:
        errs.append("the shard count must match the matrix and nothing else may change the test run")
    for need in ("npm install -g pnpm@10.29.2", "pnpm install --frozen-lockfile",
                 "npx playwright install --with-deps webkit"):
        if need not in runs:
            errs.append(f"shards do not run: {need}")
    if not any((s.get("with") or {}).get("node-version") == "22" for s in shard["steps"]):
        errs.append("shards must use Node 22")
    if any("if" in s for s in shard["steps"][:-1]):
        errs.append("no setup or test step may be conditional")
    up = shard["steps"][-1]
    if not str(up.get("uses", "")).startswith("actions/upload-artifact@") or up.get("if") != "always()":
        errs.append("the report must always be uploaded")
    elif (up.get("with") or {}).get("name") != "c65-sidebar-overlay-visual-report-${{ matrix.shard }}":
        errs.append("each shard needs its own artifact name")

    if final.get("if") != "always()":
        errs.append("the final job must have if: always()")
    if sorted(final.get("needs") or []) != ["visual-changes", "visual-shard"]:
        errs.append("the final job must need both jobs")
    if final.get("runs-on") != "ubuntu-latest" or "strategy" in final:
        errs.append("the final job must be one ubuntu job")
    if len(final["steps"]) != 1 or "if" in final["steps"][0] or "${{" in str(final["steps"][0].get("run")):
        errs.append("the final job must be one unconditional step that takes results through env")
    else:
        for c, r, s in itertools.product(RESULTS, ("true", "false", ""), RESULTS):
            want = c == "success" and ((r, s) in (("true", "success"), ("false", "skipped")))
            if final_passes(final["steps"][0], c, r, s) != want:
                errs.append(f"the final job is wrong for changes={c} run={r!r} shards={s}")
                break

    for path, doc in others.items():
        if FINAL in (doc.get("jobs") or {}):
            errs.append(f"{path} also reports {FINAL}")

    if comment is None:
        return errs + [f"{COMMENT} is missing"]
    cpr = triggers(comment).get("pull_request") or {}
    if set(triggers(comment)) != {"pull_request"} or cpr != {
            "branches": ["main"], "types": ["opened", "synchronize", "reopened", "edited"]}:
        errs.append("the Gate 4d comment must still run on opened, synchronize, reopened, edited")
    cjobs = comment.get("jobs") or {}
    if set(cjobs) != {"visual-smoke-check"}:
        errs.append("the Gate 4d file must hold only visual-smoke-check")
    elif cjobs["visual-smoke-check"].get("permissions") != {"contents": "read", "pull-requests": "write"}:
        errs.append("the Gate 4d job's permissions changed")
    if "concurrency" in comment:
        errs.append("the Gate 4d comment must not be cancelled")
    return errs


docs = {os.path.basename(p): yaml.safe_load(open(p)) for p in glob.glob(f"{DIR}/*.yml")}
screen, comment = docs.pop(SCREEN), docs.pop(COMMENT, None)
errs = check(screen, comment, docs)
for e in errs:
    print(f"  FAIL: {e}")
if errs:
    sys.exit(1)
print("  PASS: the workflows have the required shape")


def on(d):
    return triggers(d)["pull_request"]


def shard(d):
    return d["jobs"]["visual-shard"]


def final(d):
    return d["jobs"][FINAL]


def run_step(d):
    return next(s for s in shard(d)["steps"] if "playwright test" in str(s.get("run")))


def final_script(d, text):
    final(d)["steps"][0]["run"] = text


MUTANTS = {
    "always() removed": lambda d: final(d).pop("if"),
    "fail-fast true": lambda d: shard(d)["strategy"].update({"fail-fast": True}),
    "fail-fast unset": lambda d: shard(d)["strategy"].pop("fail-fast"),
    "three shards, four in --shard": lambda d: shard(d)["strategy"]["matrix"].update(shard=[1, 2, 3]),
    "a typed shard count": lambda d: run_step(d).update(run=COMMAND.replace("${{ strategy.job-total }}", "5")),
    "a retries flag": lambda d: run_step(d).update(run=COMMAND + " --retries=3"),
    "more workers": lambda d: run_step(d).update(run=COMMAND + " --workers=2"),
    "edited back": lambda d: on(d)["types"].append("edited"),
    "a paths filter": lambda d: on(d).update(paths=["src/**"]),
    "a paths-ignore filter": lambda d: on(d).update({"paths-ignore": ["docs/**"]}),
    "no cancel": lambda d: d.pop("concurrency"),
    "a longer timeout": lambda d: shard(d).update({"timeout-minutes": 60}),
    "one artifact name": lambda d: shard(d)["steps"][-1]["with"].update(name="report"),
    "a forgiving shard": lambda d: shard(d).update({"continue-on-error": True}),
    "the final job ignores the shards": lambda d: final(d).update(needs=["visual-changes"]),
    "the final job always passes": lambda d: final_script(d, "true"),
    "a skipped shard passes": lambda d: final_script(d, '[ "$SHARD_RESULT" != failure ]'),
    "a failed visual-changes passes": lambda d: final_script(
        d, '[ "$SHARD_RESULT" = success ] || [ "$SHARD_RESULT" = skipped ]'),
    "another check name": lambda d: d["jobs"].update(other=d["jobs"].pop(FINAL)),
}
failed = False
for label, mutate in MUTANTS.items():
    m = copy.deepcopy(screen)
    mutate(m)
    if check(m, comment, docs):
        print(f"  PASS: the shape check rejects {label}")
    else:
        print(f"  FAIL: the shape check accepts {label}")
        failed = True
sys.exit(1 if failed else 0)
PY
then ok "workflow shape and its mutants"; else bad "workflow shape"; fi

echo "visual-regression tests: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
