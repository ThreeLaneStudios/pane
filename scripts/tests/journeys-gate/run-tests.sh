#!/usr/bin/env bash
# =============================================================================
# journeys-gate self-test (#637 PR 1)
# =============================================================================
# Proves two scripts with fixture trees, no app and no network:
#   scripts/ci/journeys-evidence.sh  keeps a failed attempt's evidence
#   scripts/ci/journeys-gate.sh      labels passed / FLAKED / FAILED and sets
#                                    the exit code
# Run: bash scripts/tests/journeys-gate/run-tests.sh
# Optional overrides, used to show the tests fail against a stub or a mutant:
#   GATE_UNDER_TEST=/path/to/gate.sh  EVIDENCE_UNDER_TEST=/path/to/evidence.sh
#   RUNNER_UNDER_TEST=/path/to/run-journeys-isolated.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

# Mutant mode: bash scripts/tests/journeys-gate/run-tests.sh --mutants
# Breaks one rule at a time in a copy of the gate or the runner and requires
# this suite to fail for every one.
if [ "${1:-}" = "--mutants" ]; then
  MWORK="$(mktemp -d)"
  trap 'rm -rf "$MWORK"' EXIT
  killed=0; survived=0; unrelated=0
  # Control: the unmutated scripts, copied and run through the same override
  # path as a mutant, must pass the whole suite, or the mutant run is invalid.
  cp "$REPO_ROOT/scripts/ci/journeys-gate.sh" "$MWORK/control-gate.sh"
  cp "$REPO_ROOT/scripts/ci/run-journeys-isolated.sh" "$MWORK/control-runner.sh"
  if ! cout="$(GATE_UNDER_TEST="$MWORK/control-gate.sh" RUNNER_UNDER_TEST="$MWORK/control-runner.sh" bash "$0" 2>&1)"; then
    echo "INVALID MUTANT RUN: the unmutated scripts fail the suite through the override path:"
    echo "$cout" | grep 'FAIL' | sed 's/^/    /'
    exit 2
  fi
  echo "control: the unmutated scripts pass the whole suite through the override path"
  printf '%-34s %-10s %s\n' "mutant" "result" "killed by case"
  mutate() { # <name> <GATE|RUNNER> <expected-case regex> <sed-expression>
    local name="$1" kind="$2" want="$3" expr="$4" src copy="$MWORK/$1.sh" out fails
    if [ "$kind" = "GATE" ]; then src="$REPO_ROOT/scripts/ci/journeys-gate.sh"; else src="$REPO_ROOT/scripts/ci/run-journeys-isolated.sh"; fi
    sed -E "$expr" "$src" > "$copy"
    if cmp -s "$src" "$copy"; then printf '%-34s %-10s %s\n' "$name" "NOT-APPLIED" "-"; survived=$((survived + 1)); return; fi
    out="$(env "${kind}_UNDER_TEST=$copy" bash "$0" 2>&1)"
    if [ $? -eq 0 ]; then
      printf '%-34s %-10s %s\n' "$name" "SURVIVED" "-"; survived=$((survived + 1)); return
    fi
    fails="$(grep -E '^  FAIL: ' <<<"$out" | sed 's/^  FAIL: //')"
    if grep -qE -- "$want" <<<"$fails"; then
      printf '%-34s %-10s %s\n' "$name" "killed" "$(grep -E -- "$want" <<<"$fails" | head -1)"; killed=$((killed + 1))
    else
      printf '%-34s %-10s %s\n' "$name" "UNRELATED" "wanted /$want/, failing: $(head -3 <<<"$fails" | tr '\n' ';')"; unrelated=$((unrelated + 1))
    fi
  }
  mutate "strict-ignores-flaked"          GATE   'FLAKED strict: exit 1|strict FLAKED' 's/if \[ "\$flaked" -ne 0 \] \&\& \[ "\$STRICT" = "1" \]; then/if false; then/'
  mutate "strict-ignores-missing-record"  GATE   'strict, passed journeys with NO attempt records|strict, retried journey whose attempt 1 record is missing|unreadable attempt record' 's/if \[ "\$unverified" -ne 0 \] \&\& \[ "\$STRICT" = "1" \]; then/if false; then/'
  mutate "missing-record-read-as-passed"  GATE   'strict, retried journey whose attempt 1 record is missing|strict, passed journeys with NO attempt records' 's/elif \[ "\$first_try_recorded" -ne 1 \]; then/elif false; then/'
  mutate "failed-journey-not-fatal"       GATE   'FAILED with failure.json: exit 1' 's/^if \[ "\$failed" -ne 0 \]; then$/if false; then/'
  mutate "zero-journeys-passes"           GATE   'zero journey files' 's/if \[ "\$total" -eq 0 \]; then/if false; then/'
  mutate "verdict-drops-the-step"         GATE   'verdict output: FAILED names the journey' "s/broke at step '\\$\{step\}'/broke/"
  mutate "flaked-not-labelled"            GATE   'FLAKED|step summary table' 's/if \[ -n "\$first_fail_attempt" \]; then/if false; then/'
  mutate "runner-never-saves-a-pass"      RUNNER 'runner: alpha attempt 2 recorded as passed|runner: beta recorded' 's/^( *)journeys_save_attempt_evidence "\$name" "\$attempt" passed$/\1:/'
  mutate "runner-never-saves-a-failure"   RUNNER 'runner: alpha attempt 1 recorded as failed' 's/^( *)journeys_save_attempt_evidence "\$name" "\$attempt" failed$/\1:/'
  mutate "runner-seed-failure-unnamed"    RUNNER 'runner: gamma attempt 2 \(seed failure\)' 's/failed seed$/failed/'
  mutate "runner-keeps-stale-failure-json" RUNNER 'runner: alpha.s live failure.json was cleared|live failure.json is cleared' 's/^( *)rm -f "e2e\/journeys-output\/\$\{name\}\/failure\.json"$/\1:/'
  echo "journeys-gate mutants: $killed killed by the intended case, $unrelated killed by an unrelated case, $survived survived"
  [ "$survived" -eq 0 ] && [ "$unrelated" -eq 0 ]
  exit $?
fi
GATE="${GATE_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-gate.sh}"
EVIDENCE="${EVIDENCE_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-evidence.sh}"
RUNNER="${RUNNER_UNDER_TEST:-$REPO_ROOT/scripts/ci/run-journeys-isolated.sh}"
FIX="$SCRIPT_DIR/fixtures"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "journeys-gate self-test"
echo "  gate:     $GATE"
echo "  evidence: $EVIDENCE"
echo ""

# --- fixture helpers ---------------------------------------------------------
# new_tree <case>: fresh dirs, two journeys named alpha and beta.
new_tree() {
  T="$WORK/$1"
  rm -rf "$T"
  mkdir -p "$T/journeys" "$T/output" "$T/attempts"
  : > "$T/journeys/alpha.journey.ts"
  : > "$T/journeys/beta.journey.ts"
  : > "$T/summary.md"
  : > "$T/gh-output.txt"
}
# pass_journey <name>: leave the files a passing attempt leaves behind.
pass_journey() {
  mkdir -p "$T/output/$1"
  cp "$FIX/manifest.json" "$T/output/$1/manifest.json"
}
# fail_live <name>: leave the files a failing attempt leaves behind.
fail_live() {
  mkdir -p "$T/output/$1"
  cp "$FIX/failure.json" "$T/output/$1/failure.json"
  cp "$FIX/FAILED-open-image-generation.png" "$T/output/$1/"
}
# save <name> <attempt> <outcome>: call the evidence function the way the runner does.
save() {
  (
    export JOURNEYS_OUTPUT_DIR="$T/output" JOURNEYS_ATTEMPTS_DIR="$T/attempts"
    # shellcheck disable=SC1090
    source "$EVIDENCE"
    journeys_save_attempt_evidence "$1" "$2" "$3"
  )
}
# run_gate <strict 0|1>: sets GATE_OUT and GATE_RC.
run_gate() {
  GATE_OUT="$(
    JOURNEYS_DIR="$T/journeys" JOURNEYS_OUTPUT_DIR="$T/output" \
    JOURNEYS_ATTEMPTS_DIR="$T/attempts" JOURNEYS_STRICT="$1" \
    GITHUB_STEP_SUMMARY="$T/summary.md" GITHUB_OUTPUT="$T/gh-output.txt" bash "$GATE" 2>&1
  )"
  GATE_RC=$?
}
expect() { # <label> <want_rc> <needle|-> <absent_needle|->
  local label="$1" want="$2" needle="$3" absent="$4" good=1
  [ "$GATE_RC" -eq "$want" ] || { good=0; echo "    exit $GATE_RC, wanted $want"; }
  if [ "$needle" != "-" ] && ! grep -qF -- "$needle" <<<"$GATE_OUT"; then
    good=0; echo "    output missing: $needle"
  fi
  if [ "$absent" != "-" ] && grep -qF -- "$absent" <<<"$GATE_OUT"; then
    good=0; echo "    output has: $absent"
  fi
  if [ "$good" -eq 1 ]; then ok "$label"; else bad "$label"; fi
}

# --- gate: all passed first try ----------------------------------------------
new_tree g1; pass_journey alpha; pass_journey beta
save alpha 1 passed; save beta 1 passed
run_gate 0
expect "all passed first try: exit 0" 0 "all 2 journeys passed" "::warning"
run_gate 1
expect "all passed first try, strict: exit 0" 0 "-" "::warning"

# --- gate: FLAKED, non-strict ---------------------------------------------------
new_tree g2; fail_live alpha; save alpha 1 failed; rm -rf "$T/output/alpha"
pass_journey alpha; save alpha 2 passed; pass_journey beta; save beta 1 passed
run_gate 0
expect "FLAKED non-strict: exit 0" 0 "FLAKED" "-"
expect "FLAKED warning names journey, step, attempt" 0 \
  "::warning title=Journey flaked::alpha step 'open-image-generation' failed on attempt 1 and passed on attempt 2. A retry is not a fix." "-"

# --- gate: FLAKED, strict --------------------------------------------------------
run_gate 1
expect "FLAKED strict: exit 1" 1 "FLAKED" "-"

# --- gate: FAILED with failure.json ----------------------------------------------
new_tree g3; fail_live alpha; save alpha 1 failed; save alpha 2 failed
pass_journey beta; save beta 1 passed
run_gate 0
expect "FAILED with failure.json: exit 1, names the step" 1 "alpha: step 'open-image-generation' failed" "-"

# --- gate: FAILED with no failure.json ----------------------------------------------
new_tree g4; save alpha 1 failed; save alpha 2 failed
pass_journey beta; save beta 1 passed
run_gate 0
expect "FAILED without failure.json: exit 1, says never started" 1 "never started" "-"

# --- gate: FAILED outranks FLAKED in the same run ---------------------------------------
new_tree g5; fail_live alpha; save alpha 1 failed; save alpha 2 failed
fail_live beta; save beta 1 failed; rm -rf "$T/output/beta"; pass_journey beta; save beta 2 passed
run_gate 0
expect "FAILED plus FLAKED in one run: exit 1, both reported" 1 "FLAKED" "-"
expect "FAILED plus FLAKED: failed journey named" 1 "alpha: step" "-"

# --- gate: summary table ------------------------------------------------------------------
new_tree g6; fail_live alpha; save alpha 1 failed; rm -rf "$T/output/alpha"
pass_journey alpha; save alpha 2 passed; pass_journey beta; save beta 1 passed
run_gate 0
if grep -q '| alpha | FLAKED' "$T/summary.md" && grep -q '| beta | passed' "$T/summary.md"; then
  ok "step summary table lists each journey with its label"
else
  bad "step summary table lists each journey with its label"
fi

# --- gate: zero journeys is a failure, not a pass (Kitteh finding 4) -------------------------------
new_tree g7; rm -f "$T/journeys"/*.journey.ts
run_gate 0
expect "zero journey files: exit 1, says no journeys found" 1 "no journey files found" "all 0 journeys passed"


# --- gate, strict mode (#637 PR 2): fail closed when a record is missing ------------------
# Without an attempt record the gate cannot tell a first-try pass from a pass
# on a retry, so strict mode must not call it a pass.
new_tree s1; pass_journey alpha; pass_journey beta
run_gate 1
expect "strict, passed journeys with NO attempt records: exit 1" 1 "no attempt record" "all 2 journeys passed"
run_gate 0
expect "non-strict, no attempt records: unchanged, exit 0" 0 "-" "no attempt record"

new_tree s2; pass_journey alpha; pass_journey beta
save alpha 2 passed; save beta 1 passed
run_gate 1
expect "strict, retried journey whose attempt 1 record is missing: exit 1, names alpha" 1 "alpha: no attempt record" "-"

new_tree s3; pass_journey alpha; pass_journey beta
save alpha 1 passed; save beta 1 passed
echo 'not json' > "$T/attempts/beta/attempt1.json"
run_gate 1
expect "strict, an unreadable attempt record: exit 1, names beta" 1 "beta: no attempt record" "-"

new_tree s4; pass_journey alpha; pass_journey beta
save alpha 1 passed; save beta 1 passed
run_gate 1
expect "strict, every journey has a first-try record: exit 0" 0 "All 2 journeys passed on the first try" "-"
if grep -qx 'verdict=All 2 journeys passed on the first try.' "$T/gh-output.txt"; then
  ok "verdict output: all passed on the first try"
else
  bad "verdict output: all passed on the first try"
fi

new_tree s5; fail_live alpha; save alpha 1 failed; save alpha 2 failed
pass_journey beta; save beta 1 passed
run_gate 1
if grep -qx "verdict=FAILED: alpha broke at step 'open-image-generation' on both attempts." "$T/gh-output.txt"; then
  ok "verdict output: FAILED names the journey, the step, and both attempts"
else
  bad "verdict output: FAILED names the journey, the step, and both attempts"; cat "$T/gh-output.txt"
fi
[ "$(wc -l < "$T/gh-output.txt")" -eq 1 ] && ok "verdict output is one line" || bad "verdict output is one line"

new_tree s6; fail_live alpha; save alpha 1 failed; rm -rf "$T/output/alpha"
pass_journey alpha; save alpha 2 passed; pass_journey beta; save beta 1 passed
run_gate 1
if grep -qx "verdict=FLAKED: alpha failed step 'open-image-generation' on attempt 1 and passed on attempt 2. A retry is not a fix." "$T/gh-output.txt" && [ "$GATE_RC" -eq 1 ]; then
  ok "strict FLAKED: red, and the verdict says the retry is not a fix"
else
  bad "strict FLAKED: red, and the verdict says the retry is not a fix"; cat "$T/gh-output.txt"
fi

# --- runner: its calls to journeys_save_attempt_evidence, run for real (#637 PR 2) -----------
# Runs the real runner in a sandbox with stand-ins for the app, Playwright, and
# cargo, then reads what it left on disk. Three journeys over five attempts:
#   alpha  attempt 1 fails at 'open-image-generation', attempt 2 passes
#   beta   passes on attempt 1
#   gamma  attempt 1 fails at 'first-step', attempt 2 fails in the seed step
SB="$WORK/runner-sandbox"
rm -rf "$SB"; mkdir -p "$SB/e2e/journeys" "$SB/scripts/ci" "$SB/src-tauri" "$SB/bin" "$SB/plan"
for n in zzr-alpha zzr-beta zzr-gamma; do : > "$SB/e2e/journeys/$n.journey.ts"; done
echo '{}' > "$SB/e2e/journeys/seed-requirements.json"
: > "$SB/e2e/journeys/validate-seed-requirements.ts"
cp "$RUNNER" "$SB/scripts/ci/run-journeys-isolated.sh"
cp "$EVIDENCE" "$SB/scripts/ci/journeys-evidence.sh"
# One line per attempt, in the order the runner makes them.
cat > "$SB/plan/queue" <<'PLAN'
fail:open-image-generation
pass
pass
fail:first-step
seed-fail
PLAN
# cargo stand-in: the seed step. Takes the next planned line for this attempt.
cat > "$SB/bin/cargo" <<'STUB'
#!/usr/bin/env bash
q="$SANDBOX/plan/queue"
line="$(head -n 1 "$q")"; tail -n +2 "$q" > "$q.next"; mv "$q.next" "$q"
echo "$line" > "$SANDBOX/plan/current"
[ "$line" != "seed-fail" ]
STUB
# npx stand-in: the Playwright run. Writes what the real journey would write.
cat > "$SB/bin/npx" <<'STUB'
#!/usr/bin/env bash
file="${@: -1}"; name="$(basename "$file" .journey.ts)"
line="$(cat "$SANDBOX/plan/current")"
out="e2e/journeys-output/$name"; mkdir -p "$out"
case "$line" in
  pass) echo '{}' > "$out/manifest.json" ;;
  fail:*) step="${line#fail:}"
          printf '{"step":"%s"}\n' "$step" > "$out/failure.json"
          printf 'png' > "$out/FAILED-$step.png"
          rm -f "$out/manifest.json" ;;
esac
exit 0
STUB
# app stand-in: creates the socket the runner waits for, then idles.
cat > "$SB/bin/pane" <<'STUB'
#!/usr/bin/env bash
: > "$SOCKET_PATH"
exec sleep 300
STUB
chmod +x "$SB/bin/cargo" "$SB/bin/npx" "$SB/bin/pane"
if [ -e /tmp/pane.pid ]; then
  bad "runner: /tmp/pane.pid exists; refusing to run the runner test over a real app's pid file"
else
  RUN_OUT="$(cd "$SB" && SANDBOX="$SB" PATH="$SB/bin:$PATH" PANE_BIN="$SB/bin/pane" SOCKET_PATH="$SB/pane.sock" \
    PANE_TEST_MODE=1 PANE_TEST_ROOT="$SB/test-root" PANE_TEST_DB="$SB/test-root/test.db" \
    bash scripts/ci/run-journeys-isolated.sh 2>&1)"
  RUN_RC=$?
  rm -f /tmp/pane.pid /tmp/pane-test-zzr-*-attempt*.log
  A="$SB/e2e/journeys-attempts"
  rec() { # <journey> <attempt> <field>
    node -e "try{const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(String(j[process.argv[2]]))}catch(e){}" "$A/$1/attempt$2.json" "$3"
  }
  [ "$RUN_RC" -eq 1 ] && ok "runner: exits 1 because one journey failed every attempt" || { bad "runner: exits 1 because one journey failed every attempt (exit $RUN_RC)"; echo "$RUN_OUT" | tail -20; }
  [ "$(rec zzr-alpha 1 outcome)/$(rec zzr-alpha 1 step)" = "failed/open-image-generation" ] \
    && ok "runner: alpha attempt 1 recorded as failed at its step" || bad "runner: alpha attempt 1 recorded as failed at its step"
  [ -f "$A/zzr-alpha/attempt1/FAILED-open-image-generation.png" ] && [ -f "$A/zzr-alpha/attempt1/failure.json" ] \
    && ok "runner: alpha attempt 1 screenshot and failure.json kept" || bad "runner: alpha attempt 1 screenshot and failure.json kept"
  [ "$(rec zzr-alpha 2 outcome)" = "passed" ] && ok "runner: alpha attempt 2 recorded as passed" || bad "runner: alpha attempt 2 recorded as passed"
  [ ! -e "$SB/e2e/journeys-output/zzr-alpha/failure.json" ] && ok "runner: alpha's live failure.json was cleared for the passing attempt" || bad "runner: alpha's live failure.json was cleared for the passing attempt"
  [ "$(rec zzr-beta 1 outcome)" = "passed" ] && [ ! -e "$A/zzr-beta/attempt2.json" ] \
    && ok "runner: beta recorded one passing attempt and no second" || bad "runner: beta recorded one passing attempt and no second"
  [ "$(rec zzr-gamma 1 step)" = "first-step" ] && [ "$(rec zzr-gamma 2 step)" = "seed" ] && [ "$(rec zzr-gamma 2 outcome)" = "failed" ] \
    && ok "runner: gamma attempt 2 (seed failure) recorded its own step, not attempt 1's" || bad "runner: gamma attempt 2 (seed failure) recorded its own step, not attempt 1's"
  [ ! -e "$A/zzr-gamma/attempt2/failure.json" ] && ok "runner: the seed-failure attempt copied no stale failure.json" || bad "runner: the seed-failure attempt copied no stale failure.json"
  # The same tree through the real gate, strict: alpha is FLAKED, gamma FAILED.
  GATE_RUN="$(cd "$SB" && JOURNEYS_STRICT=1 bash "$GATE" 2>&1)"; GATE_RUN_RC=$?
  if [ "$GATE_RUN_RC" -eq 1 ] && grep -qF "zzr-alpha: FLAKED" <<<"$GATE_RUN" && grep -qF "zzr-gamma: no manifest.json" <<<"$GATE_RUN" \
     && grep -qF "zzr-beta: passed" <<<"$GATE_RUN"; then
    ok "runner output through the gate: alpha FLAKED, gamma FAILED, beta passed"
  else
    bad "runner output through the gate: alpha FLAKED, gamma FAILED, beta passed"; echo "$GATE_RUN" | sed 's/^/    /'
  fi
fi

# --- gate: the script is not a no-op --------------------------------------------------------
if [ ! -s "$GATE" ] || ! grep -q "FLAKED" "$GATE"; then
  bad "gate script is a real implementation (not a no-op)"
else
  ok "gate script is a real implementation (not a no-op)"
fi

# --- evidence: attempt 1's files survive the live cleanup ------------------------------------
new_tree e1; fail_live alpha
save alpha 1 failed
rm -f "$T/output/alpha"/FAILED-*.png "$T/output/alpha/failure.json"
A="$T/attempts/alpha/attempt1"
[ -f "$A/FAILED-open-image-generation.png" ] && ok "evidence: attempt 1 screenshot kept after live cleanup" \
  || bad "evidence: attempt 1 screenshot kept after live cleanup"
[ -f "$A/failure.json" ] && ok "evidence: attempt 1 failure.json kept after live cleanup" \
  || bad "evidence: attempt 1 failure.json kept after live cleanup"
if [ -f "$T/attempts/alpha/attempt1.json" ] \
   && grep -q '"outcome": *"failed"' "$T/attempts/alpha/attempt1.json" \
   && grep -q 'open-image-generation' "$T/attempts/alpha/attempt1.json"; then
  ok "evidence: attempt1.json records outcome and failing step"
else
  bad "evidence: attempt1.json records outcome and failing step"
fi

# --- evidence: a passed attempt writes a record and no screenshot --------------------------------
new_tree e2; pass_journey alpha
save alpha 1 passed
if [ -f "$T/attempts/alpha/attempt1.json" ] && grep -q '"outcome": *"passed"' "$T/attempts/alpha/attempt1.json" \
   && [ ! -e "$T/attempts/alpha/attempt1/failure.json" ]; then
  ok "evidence: passed attempt records outcome, copies nothing"
else
  bad "evidence: passed attempt records outcome, copies nothing"
fi

# --- evidence: a failure with nothing on disk still leaves a record --------------------------------
new_tree e3
save alpha 1 failed
if [ -f "$T/attempts/alpha/attempt1.json" ] && grep -q '"outcome": *"failed"' "$T/attempts/alpha/attempt1.json"; then
  ok "evidence: failed attempt with no files still leaves a record"
else
  bad "evidence: failed attempt with no files still leaves a record"
fi

# --- evidence: attempts do not overwrite each other ------------------------------------------------------
new_tree e4; fail_live alpha; save alpha 1 failed
rm -rf "$T/output/alpha"; fail_live alpha
sed -i 's/open-image-generation/second-step/' "$T/output/alpha/failure.json"
save alpha 2 failed
if grep -q 'open-image-generation' "$T/attempts/alpha/attempt1/failure.json" \
   && grep -q 'second-step' "$T/attempts/alpha/attempt2/failure.json"; then
  ok "evidence: attempt 1 and attempt 2 are kept separately"
else
  bad "evidence: attempt 1 and attempt 2 are kept separately"
fi

# --- evidence: an early-exit attempt never inherits an earlier attempt's failure.json (Kitteh finding 3) ---
# Attempt 1 fails in Playwright at a named step and leaves failure.json live.
# Attempt 2 exits early (seed) and never runs the app. Its record must say
# 'seed', and nothing from attempt 1 may be copied into attempt2/.
new_tree e5; fail_live alpha
save alpha 1 failed
save_early() { # <name> <attempt> <step>
  (
    export JOURNEYS_OUTPUT_DIR="$T/output" JOURNEYS_ATTEMPTS_DIR="$T/attempts"
    # shellcheck disable=SC1090
    source "$EVIDENCE"
    journeys_save_attempt_evidence "$1" "$2" failed "$3"
  )
}
save_early alpha 2 seed
if grep -q '"step": *"seed"' "$T/attempts/alpha/attempt2.json"; then
  ok "evidence: early-exit attempt records its own step (seed), not attempt 1's"
else
  bad "evidence: early-exit attempt records its own step (seed), not attempt 1's"
fi
if [ ! -e "$T/attempts/alpha/attempt2/failure.json" ] && [ ! -e "$T/attempts/alpha/attempt2/FAILED-open-image-generation.png" ]; then
  ok "evidence: early-exit attempt copies no stale failure.json or screenshot"
else
  bad "evidence: early-exit attempt copies no stale failure.json or screenshot"
fi
if grep -q 'open-image-generation' "$T/attempts/alpha/attempt1/failure.json"; then
  ok "evidence: attempt 1 evidence untouched by the early-exit attempt"
else
  bad "evidence: attempt 1 evidence untouched by the early-exit attempt"
fi

# --- runner: clears the live failure.json at the start of each attempt -------------------------------
if grep -qE 'rm -f "e2e/journeys-output/\$\{name\}/failure\.json"' "$REPO_ROOT/scripts/ci/run-journeys-isolated.sh"; then
  ok "runner: live failure.json is cleared at the start of each attempt"
else
  bad "runner: live failure.json is cleared at the start of each attempt"
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
