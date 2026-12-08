#!/usr/bin/env bash
# =============================================================================
# keyring-attempt self-test (#740 Piece 1)
# =============================================================================
# Proves, with no gnome-keyring daemon and no D-Bus session bus:
#   scripts/ci/keyring-attempt.sh check   fails, with the INFRASTRUCTURE FAULT
#       banner and an evidence file, when the recorded daemon is not running,
#       when org.freedesktop.secrets has no owner, or when the ReadAlias round
#       trip gets no answer, each on its own; and passes when all three hold.
#   scripts/ci/keyring-attempt.sh stop    says "already gone" (never "reaped")
#       for a daemon that died before stop ran, and still says "reaped" for one
#       it really stopped.
#   scripts/ci/run-journeys-isolated.sh   labels an attempt `keyring-lost` when
#       check fails before Playwright (Playwright is not run) or after a failed
#       journey, lets a passed journey's pass stand, and adds no attempt.
# The real-daemon proof (start, check passes, kill -9, check fails) needs the
# CI image and runs in the `smoke` job's keyring self-test step instead.
#
# A stand-in `dbus-send` and `pgrep` on PATH replace the bus and the process
# count, so this runs the same on a laptop and on a runner.
# Run: bash scripts/tests/keyring-attempt/run-tests.sh
# Optional overrides, to show the tests fail against an older script:
#   KEYRING_ATTEMPT_UNDER_TEST=/path/to/keyring-attempt.sh
#   RUNNER_UNDER_TEST=/path/to/run-journeys-isolated.sh
#   EVIDENCE_UNDER_TEST=/path/to/journeys-evidence.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
KA="${KEYRING_ATTEMPT_UNDER_TEST:-$REPO_ROOT/scripts/ci/keyring-attempt.sh}"
RUNNER="${RUNNER_UNDER_TEST:-$REPO_ROOT/scripts/ci/run-journeys-isolated.sh}"
EVIDENCE="${EVIDENCE_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-evidence.sh}"

BANNER="INFRASTRUCTURE FAULT, not an app or journey failure: the test machine's Secret Service (gnome-keyring-daemon PID"

WORK="$(mktemp -d)"
LIVE_PID=""
cleanup() {
  [ -n "$LIVE_PID" ] && kill "$LIVE_PID" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }
has()  { grep -qF -- "$2" <<<"$1"; }

echo "keyring-attempt self-test"
echo "  keyring-attempt: $KA"
echo "  runner:          $RUNNER"
echo ""

# --- stand-ins ---------------------------------------------------------------
# dbus-send: NameHasOwner answers $FAKE_OWNER (true|false); ReadAlias answers
# when $FAKE_READALIAS=ok and errors otherwise. Every call is logged.
BIN="$WORK/bin"
mkdir -p "$BIN"
cat > "$BIN/dbus-send" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_DBUS_LOG"
case "$*" in
  *NameHasOwner*)
    echo "method return time=0 sender=org.freedesktop.DBus -> destination=:1.9 serial=3 reply_serial=2"
    echo "   boolean ${FAKE_OWNER:-false}"
    exit 0 ;;
  *ReadAlias*)
    if [ "${FAKE_READALIAS:-fail}" = "ok" ]; then
      echo "method return time=0 sender=:1.8 -> destination=:1.9 serial=4 reply_serial=2"
      echo "   object path \"/org/freedesktop/secrets/collection/login\""
      exit 0
    fi
    echo "Error org.freedesktop.DBus.Error.NoReply: stand-in: no reply" >&2
    exit 1 ;;
esac
echo "stand-in dbus-send: unexpected call: $*" >&2
exit 1
STUB
# pgrep: no gnome-keyring-daemon anywhere (the real "found nothing" exit 1).
cat > "$BIN/pgrep" <<'STUB'
#!/usr/bin/env bash
exit 1
STUB
chmod +x "$BIN/dbus-send" "$BIN/pgrep"
export FAKE_DBUS_LOG="$WORK/dbus-calls.log"

dead_pid() { sleep 0 & local p=$!; wait "$p" 2>/dev/null; echo "$p"; }

# run_ka <pid-file> <owner> <readalias> <verb> [args...]: prints output, sets RC.
run_ka() {
  local pidf="$1" owner="$2" alias="$3"; shift 3
  : > "$FAKE_DBUS_LOG"
  OUT="$(PATH="$BIN:$PATH" KEYRING_ATTEMPT_PID_FILE="$pidf" FAKE_OWNER="$owner" FAKE_READALIAS="$alias" \
    bash "$KA" "$@" 2>&1)"
  RC=$?
}

# --- 1. check: the recorded daemon is not running ------------------------------
DEAD="$(dead_pid)"
echo "$DEAD" > "$WORK/dead.pid"
EV1="$WORK/ev1/keyring-evidence.txt"
run_ka "$WORK/dead.pid" true ok check "$EV1"
if [ "$RC" -ne 0 ] && has "$OUT" "${BANNER} ${DEAD}) is gone: " && has "$OUT" "is not running"; then
  ok "check: a dead daemon PID fails with the INFRASTRUCTURE FAULT banner naming the PID and 'is not running'"
else
  bad "check: a dead daemon PID fails with the INFRASTRUCTURE FAULT banner naming the PID and 'is not running' (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi
if [ -s "$EV1" ] && grep -qF "keyring-evidence" "$EV1" && grep -qF "PID ${DEAD}" "$EV1" \
   && grep -qF -- "--- processes" "$EV1" && grep -qF -- "--- kernel log" "$EV1" && grep -qF -- "--- daemon's own output" "$EV1"; then
  ok "check: writes the evidence file (header, PID, process list, kernel log, daemon output sections)"
else
  bad "check: writes the evidence file (header, PID, process list, kernel log, daemon output sections)"
  [ -f "$EV1" ] && sed 's/^/    /' "$EV1" | head -20
fi
if [ -f "$EV1" ] && grep -q 'foobar' "$EV1"; then
  bad "check: the evidence file never holds the keyring's unlock password"
else
  ok "check: the evidence file never holds the keyring's unlock password"
fi

# --- 2. stop: a daemon that died before stop is "already gone", not "reaped" --
run_ka "$WORK/dead.pid" true ok stop
if [ "$RC" -eq 0 ] && has "$OUT" "stop: daemon PID ${DEAD} was already gone before stop (it died during the attempt)" && ! has "$OUT" "reaped"; then
  ok "stop: a PID that was already dead prints 'already gone', never 'reaped', and exits 0"
else
  bad "stop: a PID that was already dead prints 'already gone', never 'reaped', and exits 0 (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi

# --- 3. check: a live PID passes the process stage; no owner fails on its own --
sleep 300 & LIVE_PID=$!
echo "$LIVE_PID" > "$WORK/live.pid"
EV3="$WORK/ev3/keyring-evidence.txt"
run_ka "$WORK/live.pid" false ok check "$EV3"
if [ "$RC" -ne 0 ] && has "$OUT" "${BANNER} ${LIVE_PID}) is gone: " && has "$OUT" "has no owner" && ! has "$OUT" "is not running"; then
  ok "check: a live PID passes the process stage, and no bus-name owner fails on its own"
else
  bad "check: a live PID passes the process stage, and no bus-name owner fails on its own (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi
if ! grep -q ReadAlias "$FAKE_DBUS_LOG"; then
  ok "check: with no owner it does not call ReadAlias (a call could D-Bus-activate a second daemon)"
else
  bad "check: with no owner it does not call ReadAlias (a call could D-Bus-activate a second daemon)"
fi

# --- 4. check: the round trip failing fails on its own ------------------------
EV4="$WORK/ev4/keyring-evidence.txt"
run_ka "$WORK/live.pid" true fail check "$EV4"
if [ "$RC" -ne 0 ] && has "$OUT" "${BANNER} ${LIVE_PID}) is gone: " && has "$OUT" "ReadAlias" \
   && ! has "$OUT" "is not running" && ! has "$OUT" "has no owner"; then
  ok "check: a ReadAlias round trip that gets no answer fails on its own"
else
  bad "check: a ReadAlias round trip that gets no answer fails on its own (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi
[ -s "$EV4" ] && ok "check: the round-trip failure also writes the evidence file" || bad "check: the round-trip failure also writes the evidence file"

# --- 5. check: all three hold, so it passes and writes nothing ----------------
EV5="$WORK/ev5/keyring-evidence.txt"
run_ka "$WORK/live.pid" true ok check "$EV5"
if [ "$RC" -eq 0 ] && ! has "$OUT" "INFRASTRUCTURE FAULT" && [ ! -e "$EV5" ]; then
  ok "check: passes (exit 0, no banner, no evidence file) when the PID is alive, the name is owned, and ReadAlias answers"
else
  bad "check: passes (exit 0, no banner, no evidence file) when the PID is alive, the name is owned, and ReadAlias answers (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi

# --- 6. check: no PID file at all is a fault too --------------------------------
run_ka "$WORK/missing.pid" true ok check "$WORK/ev6/keyring-evidence.txt"
if [ "$RC" -ne 0 ] && has "$OUT" "${BANNER} unknown) is gone: "; then
  ok "check: no PID file fails with the banner (PID unknown)"
else
  bad "check: no PID file fails with the banner (PID unknown) (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi

# --- 7. stop: a daemon it really stopped is still "reaped" ----------------------
run_ka "$WORK/live.pid" true ok stop
if [ "$RC" -eq 0 ] && has "$OUT" "reaped" && ! has "$OUT" "already gone" && ! kill -0 "$LIVE_PID" 2>/dev/null; then
  ok "stop: a live PID is killed and reported 'reaped', not 'already gone'"
  LIVE_PID=""
else
  bad "stop: a live PID is killed and reported 'reaped', not 'already gone' (exit $RC)"; sed 's/^/    /' <<<"$OUT"
fi

# --- 8. runner: keyring-lost label, no Playwright on a dead store, no extra attempt ---
# The real runner in a sandbox, with stand-ins for the app, Playwright, cargo,
# and keyring-attempt.sh. The keyring stand-in's `check` answers from a queue:
#   zzk-a  attempt 1: check before Playwright fails  -> keyring-lost, Playwright not run
#          attempt 2: before ok, journey fails, after fails -> keyring-lost, evidence kept
#   zzk-b  attempt 1: before ok, journey passes, after fails -> passed (the pass stands)
#   zzk-c  attempt 1: before ok, journey fails, after ok -> failed at its own step
#          attempt 2: passes
SB="$WORK/runner-sandbox"
mkdir -p "$SB/e2e/journeys" "$SB/scripts/ci" "$SB/src-tauri" "$SB/bin" "$SB/plan"
for n in zzk-a zzk-b zzk-c; do : > "$SB/e2e/journeys/$n.journey.ts"; done
echo '{"zzk-a":["openrouter-connected"],"zzk-b":["openrouter-connected"],"zzk-c":["openrouter-connected"]}' \
  > "$SB/e2e/journeys/seed-requirements.json"
: > "$SB/e2e/journeys/validate-seed-requirements.ts"
cp "$RUNNER" "$SB/scripts/ci/run-journeys-isolated.sh"
cp "$EVIDENCE" "$SB/scripts/ci/journeys-evidence.sh"
printf '%s\n' fail ok fail ok fail ok ok ok ok > "$SB/plan/checks"
printf '%s\n' fail:step-a2 pass fail:step-c1 pass > "$SB/plan/playwright"
cat > "$SB/scripts/ci/keyring-attempt.sh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$SANDBOX/plan/keyring-calls"
case "${1:-}" in
  start|stop) exit 0 ;;
  check)
    q="$SANDBOX/plan/checks"
    line="$(head -n 1 "$q")"; tail -n +2 "$q" > "$q.next"; mv "$q.next" "$q"
    [ "$line" = "ok" ] && exit 0
    mkdir -p "$(dirname "$2")" && echo "stand-in evidence" > "$2"
    echo "INFRASTRUCTURE FAULT, not an app or journey failure: stand-in" >&2
    exit 1 ;;
esac
exit 1
STUB
cat > "$SB/bin/cargo" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
cat > "$SB/bin/npx" <<'STUB'
#!/usr/bin/env bash
file="${@: -1}"; name="$(basename "$file" .journey.ts)"
echo "$name" >> "$SANDBOX/plan/playwright-calls"
q="$SANDBOX/plan/playwright"
line="$(head -n 1 "$q")"; tail -n +2 "$q" > "$q.next"; mv "$q.next" "$q"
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
cat > "$SB/bin/pane" <<'STUB'
#!/usr/bin/env bash
: > "$SOCKET_PATH"
exec sleep 300
STUB
chmod +x "$SB/scripts/ci/keyring-attempt.sh" "$SB/bin/cargo" "$SB/bin/npx" "$SB/bin/pane"
if [ -e /tmp/pane.pid ]; then
  bad "runner: /tmp/pane.pid exists; refusing to run the runner test over a real app's pid file"
else
  RUN_OUT="$(cd "$SB" && SANDBOX="$SB" PATH="$SB/bin:$PATH" PANE_BIN="$SB/bin/pane" SOCKET_PATH="$SB/pane.sock" \
    PANE_TEST_MODE=1 PANE_TEST_ROOT="$SB/test-root" PANE_TEST_DB="$SB/test-root/test.db" JOURNEY_MAX_ATTEMPTS=2 \
    bash scripts/ci/run-journeys-isolated.sh 2>&1)"
  RUN_RC=$?
  rm -f /tmp/pane.pid /tmp/pane-test-zzk-*-attempt*.log
  A="$SB/e2e/journeys-attempts"
  rec() { # <journey> <attempt> <field>
    node -e "try{const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(String(j[process.argv[2]]))}catch(e){}" "$A/$1/attempt$2.json" "$3"
  }
  [ "$RUN_RC" -eq 1 ] && ok "runner: exits 1 (zzk-a failed every attempt)" || { bad "runner: exits 1 (zzk-a failed every attempt) (exit $RUN_RC)"; tail -30 <<<"$RUN_OUT" | sed 's/^/    /'; }
  [ "$(rec zzk-a 1 outcome)/$(rec zzk-a 1 step)" = "failed/keyring-lost" ] \
    && ok "runner: a store gone before Playwright labels the attempt failed/keyring-lost" \
    || bad "runner: a store gone before Playwright labels the attempt failed/keyring-lost (got $(rec zzk-a 1 outcome)/$(rec zzk-a 1 step))"
  [ "$(head -n 1 "$SB/plan/playwright-calls" 2>/dev/null)" = "zzk-a" ] && [ "$(grep -c '^zzk-a$' "$SB/plan/playwright-calls" 2>/dev/null)" = "1" ] \
    && ok "runner: Playwright is not run on an attempt whose store was gone before it started" \
    || bad "runner: Playwright is not run on an attempt whose store was gone before it started"
  [ "$(rec zzk-a 2 outcome)/$(rec zzk-a 2 step)" = "failed/keyring-lost" ] \
    && ok "runner: a failed journey with a store gone after it labels the attempt failed/keyring-lost" \
    || bad "runner: a failed journey with a store gone after it labels the attempt failed/keyring-lost (got $(rec zzk-a 2 outcome)/$(rec zzk-a 2 step))"
  [ -f "$A/zzk-a/attempt2/failure.json" ] && [ -f "$A/zzk-a/attempt2/FAILED-step-a2.png" ] && [ -f "$A/zzk-a/attempt2/keyring-evidence.txt" ] \
    && ok "runner: the keyring-lost attempt keeps the journey's own failure.json and screenshot next to keyring-evidence.txt" \
    || bad "runner: the keyring-lost attempt keeps the journey's own failure.json and screenshot next to keyring-evidence.txt"
  [ ! -e "$A/zzk-a/attempt3.json" ] && has "$RUN_OUT" "zzk-a: failed after 2 attempt(s)" \
    && ok "runner: keyring-lost adds no attempt (still 2 of 2, still failed)" \
    || bad "runner: keyring-lost adds no attempt (still 2 of 2, still failed)"
  [ "$(rec zzk-b 1 outcome)" = "passed" ] && [ ! -e "$A/zzk-b/attempt2.json" ] && has "$RUN_OUT" "zzk-b: passed on attempt 1" \
    && ok "runner: a passed journey stays passed when the store is gone after it (warning only)" \
    || bad "runner: a passed journey stays passed when the store is gone after it (warning only)"
  [ "$(rec zzk-c 1 outcome)/$(rec zzk-c 1 step)" = "failed/step-c1" ] && [ "$(rec zzk-c 2 outcome)" = "passed" ] \
    && ok "runner: a failed journey with a healthy store keeps its own failing step, not keyring-lost" \
    || bad "runner: a failed journey with a healthy store keeps its own failing step, not keyring-lost (got $(rec zzk-c 1 outcome)/$(rec zzk-c 1 step))"
  want_checks="check e2e/journeys-attempts/zzk-a/attempt1/keyring-evidence.txt"
  if [ "$(grep -c '^check ' "$SB/plan/keyring-calls" 2>/dev/null)" = "9" ] && grep -qxF "$want_checks" "$SB/plan/keyring-calls" \
     && [ "$(grep -c '^stop$' "$SB/plan/keyring-calls")" = "5" ]; then
    ok "runner: check runs before and after Playwright with the attempt's evidence path, and stop runs once per attempt"
  else
    bad "runner: check runs before and after Playwright with the attempt's evidence path, and stop runs once per attempt"
    sed 's/^/    /' "$SB/plan/keyring-calls" 2>/dev/null
  fi
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
