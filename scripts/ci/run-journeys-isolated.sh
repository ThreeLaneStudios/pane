#!/usr/bin/env bash
# =============================================================================
# run-journeys-isolated.sh — #470 Coverage PR 1 fix pass 1 (Matt's item 2:
# "every journey starts clean" — the general fix)
# =============================================================================
# Single shared implementation of "run every e2e/journeys/*.journey.ts file,
# giving each one — and each retry of it — a freshly started Pane process
# and a freshly seeded fixture." Per "One Function Per Operation"
# (AGENTS.md): e2e-linux.yml's `smoke` job and journeys.yml's `publish` and
# `bump-journeys` jobs all call THIS script instead of each rolling its own
# seed/start/run loop.
#
# What this REPLACES: all three callers used to seed once, start one Pane
# process, and run `npx playwright test --project=journeys` ONCE for the
# whole job — one process shared by every journey file, and by Playwright's
# own `retries: 1` re-entering a failed journey. Reed's diagnosis of PR #493
# (docs/audits/2026-11-29-diagnosis-493-occlusion.md) traced the actual
# cascade: connect-anthropic's `enter-api-key` step left the New Provider
# modal open on its first failure; the retry re-entered the same still-open
# modal; connect-venice then opened right after in the same process and hit
# the same leftover modal on its own first attempt. The modal-closing fix is
# only a fix for THIS case (Matt was explicit) — the general fix is this
# script: nothing here lets one journey, or one failed attempt, hand
# anything to the next.
#
# What this does NOT own: the virtual display (Xvfb) and the mock Ollama
# endpoint are long-lived test INFRASTRUCTURE, not app state under test —
# both are started once by the caller, before this script runs, and stay up
# for the whole job. The only two things that get a fresh instance per
# attempt, inside the loop below, are the Pane process itself and the
# seeded fixture database it reads at launch. See docs/spec/testing.md
# §25.13 rule 13 for the rule this enforces.
#
# Retries are handled HERE, not by Playwright's own `retries` config (see
# e2e/playwright.config.ts's own comment on the `journeys` project for why
# that config key is gone) — Playwright's built-in retry re-enters the SAME
# test file against whatever app process is already running, which is the
# root of the #493 cascade. $JOURNEY_MAX_ATTEMPTS below (default 2 — one
# try plus one retry, the same total Matt's old `retries: 1` gave each
# journey) is restarted-fresh every time instead.
#
# Requires, set by the caller before invoking this script:
#   PANE_TEST_MODE=1, PANE_TEST_ROOT, PANE_TEST_DB  — same three env vars
#     every seed/launch step already required; this script wipes and
#     reseeds PANE_TEST_ROOT (and therefore PANE_TEST_DB, which lives under
#     it) before every attempt.
#   DISPLAY       — an already-running Xvfb (or real) display.
# Optional:
#   GDK_SCALE, PANE_TEST_OLLAMA_BASE_URL — forwarded to the seed step / Pane
#     process exactly as before this script existed.
#   PANE_BIN (default ./src-tauri/target/debug/pane)
#   SOCKET_PATH (default /tmp/tauri-playwright.sock)
#   JOURNEY_MAX_ATTEMPTS (default 2)
#
# Must be run from the repo root (same cwd every caller already uses for
# `npx playwright test --config=e2e/playwright.config.ts`).
#
# Exit code is informational only, matching the step this replaces in every
# caller ("a failing journey is a per-page degrade, not a whole-build
# abort" — §25.13 "When a journey fails"): the real per-journey pass/fail
# signal downstream is manifest.json/failure.json under
# e2e/journeys-output/, read by the generate/collect steps exactly as
# before. A caller that wants this script's own summary can still check its
# exit code; none of them treat it as fatal.

PANE_BIN="${PANE_BIN:-./src-tauri/target/debug/pane}"
SOCKET_PATH="${SOCKET_PATH:-/tmp/tauri-playwright.sock}"
JOURNEY_MAX_ATTEMPTS="${JOURNEY_MAX_ATTEMPTS:-2}"

for required in PANE_TEST_MODE PANE_TEST_ROOT PANE_TEST_DB; do
  if [ -z "${!required:-}" ]; then
    echo "❌ run-journeys-isolated.sh: \$${required} must be set before this script runs"
    exit 1
  fi
done

# #470 seed hardening (§25.13 rule 16, direction 2): a journey name in
# e2e/journeys/seed-requirements.json with no matching journey file fails
# the WHOLE RUN, by name, before a single journey starts — a typo'd key
# would otherwise silently never match anything (every real journey looks
# itself up by its own correct name) and validate nothing. This is a hard
# failure, unlike this script's own exit code further down (which is
# informational only, per this file's header) — a bad seed-requirements.json
# is a bug in THIS PR's own plumbing, not a per-journey app degrade.
if ! node e2e/journeys/validate-seed-requirements.ts; then
  echo "❌ run-journeys-isolated.sh: seed-requirements.json failed validation (see above) — aborting before any journey runs"
  exit 1
fi

stop_pane() {
  if [ -f /tmp/pane.pid ]; then
    kill "$(cat /tmp/pane.pid)" 2>/dev/null || true
    rm -f /tmp/pane.pid
  fi
  rm -f "$SOCKET_PATH"
}

# #598 teardown fix (Matt's diagnosis, 2026-12-03): this attempt's keyring
# must outlive the app, not the seed. The prior push called
# `keyring-attempt.sh stop` right after the seed write and BEFORE the app
# ever launched (keyring start -> seed -> keyring stop -> app launch) --
# so by the time Pane actually started, there was no Secret Service daemon
# left at all. Before this PR an auto-started daemon covered that gap;
# Ruling 1 correctly turned auto-start off, which means the gap is now
# real: the app's OpenRouter credential read fails silently, the provider
# dropdown never renders, and generate-an-image's own
# `wait_for_selector('[data-testid="image-gen-provider-select"]')` times
# out at _frame.ts:321 -- a missing-selector failure, not the #595
# locked-collection error, because the read never reaches Secret Service
# at all. Correct order: keyring start -> seed -> app launch -> app
# close -> keyring stop.
#
# `keyring_pending_stop` tracks whether THIS attempt has a keyring up
# that still needs reaping. It is set the moment `start` is attempted,
# not only when `start` reports success -- a `start` that fails AFTER
# spawning (the pre-flight owner/Prompt checks failing on an
# already-running daemon) still leaves a real process behind that `stop`
# must reap, exactly as
# the pre-#598-teardown-fix code already handled by calling `stop`
# unconditionally once `start` had been attempted. `keyring_stop_if_needed`
# is idempotent (guarded by the flag, cleared once it runs) so it is safe
# to call from more than one place -- every explicit call site below, AND
# the EXIT/INT/TERM traps as the structural backstop.
#
# Every path out of an attempt that will NOT launch the app this attempt
# (start refused, or the seed write failed) tears down immediately,
# before `continue` -- the app was never going to run, so there is
# nothing to wait for. Every path that DOES launch the app (socket never
# came up, or a completed Playwright run either way) tears down only
# after `stop_pane` has already been called for that attempt -- i.e.
# only once the app is confirmed closed. This is why the fix is
# structural rather than a line at the end of the happy path: a journey
# that fails, times out, or has this whole script
# interrupted/killed mid-attempt must still reap its own keyring, or the
# NEXT attempt's pre-flight (`start`'s own before-spawn daemon_count()
# check) and the orphan guard both correctly refuse to run against the
# leaked one -- trading one bug for a worse one.
keyring_pending_stop=0

keyring_stop_if_needed() {
  if [ "$keyring_pending_stop" -eq 1 ]; then
    KEYRING_DAEMON_LOG="${keyring_daemon_log:-}" KEYRING_DBUS_PROFILE="${keyring_dbus_profile:-}" \
      bash scripts/ci/keyring-attempt.sh stop
    keyring_pending_stop=0
  fi
}

# EXIT fires on every way this script's own process ends -- normal
# completion of the loop below, `exit 1` from the seed-requirements
# validation failure above, or this script being killed by a signal that
# isn't itself trapped. It is the backstop for the explicit
# `keyring_stop_if_needed` calls inside the loop, not a replacement for
# them (a trap that only fires when nothing else would is still
# load-bearing, not decorative) -- this script has no `set -e` and
# no ERR trap of its own (every failure inside the loop is handled by an
# explicit `if`, matching this file's own "exit code is informational
# only" header comment), so there is no competing trap to compose with
# here, unlike keyring-attempt.sh's own ERR trap, which lives in that
# script's own subprocess and fires independently.
#
# INT/TERM: a plain `trap ... EXIT` does NOT fire for an
# untrapped signal -- bash terminates immediately on SIGINT/SIGTERM with
# no handler, which is exactly the "interrupted" failure path this fix is
# required to cover (a cancelled workflow run, or a job hitting its own
# timeout-minutes, delivers one of these to this script's process tree).
# Each handler tears down this attempt's keyring, un-traps itself, and
# re-sends the same signal to this process so bash's own default
# disposition still applies afterwards -- the script still ends up killed
# by the signal it was killed by, it just reaps its keyring first.
#
# #1411: the stand-in MCP server below is stopped at the same three points.
mock_mcp_pid=""
mock_mcp_stop() {
  if [ -n "$mock_mcp_pid" ]; then
    kill "$mock_mcp_pid" 2>/dev/null || true
    mock_mcp_pid=""
  fi
}
trap 'keyring_stop_if_needed; mock_mcp_stop' EXIT
trap 'keyring_stop_if_needed; mock_mcp_stop; trap - INT; kill -INT $$' INT
trap 'keyring_stop_if_needed; mock_mcp_stop; trap - TERM; kill -TERM $$' TERM

# #1411 (§25.13 rule 43): the service the `connections` walkthrough connects to.
# One per run, not per attempt: it holds no state. It prints its address once it
# is listening, so reading that line is the readiness check. A server that does
# not start is reported and leaves the address unset; `connections` then fails by
# name, and every other walkthrough still runs.
unset PANE_TEST_MCP_BASE_URL
coproc MOCK_MCP { exec node e2e/journeys/mock-mcp.mjs 2>/tmp/mock-mcp.log; }
mock_mcp_pid=$!
mock_mcp_line=""
read -r -t 10 mock_mcp_line <&"${MOCK_MCP[0]}" || true
if [[ "$mock_mcp_line" =~ ^MOCK_MCP_BASE_URL=(http://127\.0\.0\.1:[0-9]+)$ ]]; then
  export PANE_TEST_MCP_BASE_URL="${BASH_REMATCH[1]}"
  echo "✅ stand-in MCP server listening on ${PANE_TEST_MCP_BASE_URL}"
else
  echo "❌ the stand-in MCP server did not start (see /tmp/mock-mcp.log); the connections walkthrough will fail"
  cat /tmp/mock-mcp.log 2>/dev/null || true
fi

# #637 PR 1: keep a failed attempt's evidence (screenshots, failure.json) in
# e2e/journeys-attempts/ before the next attempt's cleanup deletes the live
# copies. Evidence only: it never changes which attempt counts as a pass.
# shellcheck source=scripts/ci/journeys-evidence.sh
source "$(dirname "${BASH_SOURCE[0]}")/journeys-evidence.sh"

overall_exit=0

for journey_file in e2e/journeys/*.journey.ts; do
  name=$(basename "$journey_file" .journey.ts)
  journey_ok=0

  # #637 PR 1: start this journey's kept-evidence folder empty, so records from
  # an earlier run of this script in the same job cannot be mistaken for this run's.
  rm -rf "e2e/journeys-attempts/${name}"

  for attempt in $(seq 1 "$JOURNEY_MAX_ATTEMPTS"); do
    echo "=== ${name}: attempt ${attempt}/${JOURNEY_MAX_ATTEMPTS} — fresh app, fresh seed ==="

    # #470 Coverage PR 2 fix 4: clear any FAILED-*.png this journey left
    # behind on a PRIOR attempt, before THIS attempt starts — same place
    # and the same generality as the fresh-seed/fresh-app work below, not
    # a `_runner.ts`-only fix. `_runner.ts`'s own per-run clear
    # (`fs.rmSync(failure.json, ...)` at the top of `runJourney`) only
    # ever runs once a fresh Pane process is already up for THIS attempt
    # — it has no reach into files a DIFFERENT, already-finished attempt
    # left on disk, and it never touches the FAILED-<step>.png image
    # itself at all, only failure.json. Without this, a journey that
    # fails attempt 1 (writing e.g. FAILED-name-your-agent.png) and then
    # PASSES on attempt 2 would leave that stale FAILED image sitting
    # next to the passing attempt's own manifest/images — exactly the
    # artifact a downstream Discord/PR-comment step could attach to the
    # wrong message (flagged, not fixed, by coverage PR 1's own round 2
    # review as a pre-existing artifact-hygiene nit). `rm -f` on a glob
    # that matches nothing (the common case — most attempts don't fail)
    # is a silent no-op, not an error.
    rm -f "e2e/journeys-output/${name}"/FAILED-*.png
    # #637: also clear the live failure.json. An attempt that exits early
    # (keyring, seed, app launch) never runs the app, so nothing else would
    # remove the previous attempt's file.
    rm -f "e2e/journeys-output/${name}/failure.json"

    # Fresh seed: wipe and reseed PANE_TEST_ROOT/PANE_TEST_DB before every
    # single attempt — never inherited from a different journey, and never
    # from an earlier attempt at this same journey (§25.13 rule 13).
    rm -rf "$PANE_TEST_ROOT"
    mkdir -p "$PANE_TEST_ROOT"

    # #470 seed hardening (Piece 2): resolve THIS journey's own declared
    # capabilities from seed-requirements.json (validated up front, above)
    # and hand them to the Rust seed step as capability NAMES only — the
    # seed step itself never learns this journey's name (see
    # seed_journey_fixture.rs's own module doc comment). Empty for every
    # journey that declares nothing extra — the common case — which keeps
    # Lumen/openrouter unseeded for those journeys (the actual Piece 2 fix:
    # the New Provider picker and the agents list go back to showing what
    # a real new user would see).
    seed_requirements=$(node -e "
      const fs = require('node:fs');
      const req = JSON.parse(fs.readFileSync('e2e/journeys/seed-requirements.json', 'utf8'));
      process.stdout.write((req['${name}'] || []).join(','));
    ")
    export PANE_JOURNEY_SEED_REQUIREMENTS="$seed_requirements"

    # #470 seed hardening (Piece 1), #598 rework: only the journeys that
    # actually declare a capability needing the keychain (today, any
    # non-empty seed_requirements -- see seed-requirements.json's own
    # only entry, "openrouter-connected") get a keyring at all for this
    # attempt. Scoped tightly to the one seed call that might write to
    # it -- not the whole attempt (the app launch/playwright run below
    # never touches Secret Service) -- so the daemon this attempt owns
    # exists for the shortest window that's actually needed.
    #
    # #595 traced cause (run 46526241789): a job-wide daemon's unlocked
    # state, once lost mid-job, never recovered on its own. #595's first
    # fix (a shared re-unlock RPC against whatever daemon was already
    # running) turned out itself incomplete: a real completed CI run
    # (job 144416079785) showed that RPC returning an empty `unlocked`
    # array and a non-null Prompt -- Secret Service's `Unlock()` has no
    # password argument, so a second daemon with no cached secret
    # degrades straight to asking for one, which headless CI can't answer.
    #
    # #598 rework (docs/audits/2026-12-03-scope-598-prompt-free-
    # keyring.md, the authority on this mechanism): this attempt gets its
    # OWN fresh daemon, created-and-unlocked atomically by
    # `gnome-keyring-daemon --unlock` run when no daemon exists yet (the
    # one documented non-interactive case of that flag), then killed and
    # confirmed reaped right after -- nothing shared with any other
    # attempt or journey, nothing left running for the next one to
    # collide with. `scripts/ci/keyring-attempt.sh start` also runs
    # Matt's pre-flight check (ownership + unlocked) before returning, so
    # a Prompt-degradation-class failure fails HERE, named, instead of
    # being discovered indirectly several steps later.
    # Bundled, related fix (not one of Matt's three named rulings, but
    # the same "no silent exit" theme, flagged in the handoff report
    # before this push): a refused/failed `keyring-attempt.sh start`
    # used to have NO effect on this loop at all -- its own exit code was
    # never checked, so the seed write below ran anyway, against
    # whatever Secret Service state actually existed (this is exactly
    # how a real CI run reproduced the #595 error live: the refusal
    # printed its own named ❌ reason and this loop proceeded past it
    # silently). `keyring_ready` makes that failure visible to the retry
    # loop instead of swallowed. `keyring_pending_stop` is set the moment
    # `start` is attempted, not only once it reports success -- `start`'s
    # own PID_FILE is written right after the daemon spawns, before its
    # pre-flight checks run, so a `start` that fails AFTER spawning still
    # leaves a real process behind that `keyring_stop_if_needed` must
    # reap (see the "#598 teardown fix" block right below); a `start`
    # that refused BEFORE spawning has no PID_FILE and `stop` is a
    # documented no-op in that case either way.
    keyring_ready=1
    # #740: whether this attempt has its own keyring, so the `check` calls
    # below run exactly for the attempts `start` ran for, and the path its
    # evidence goes to if the key store is found gone (uploaded with the
    # rest of this attempt's evidence, pane-journey-attempt-evidence).
    keyring_used=0
    keyring_evidence="e2e/journeys-attempts/${name}/attempt${attempt}/keyring-evidence.txt"
    # #740: this attempt's own daemon log and body-free message profile.
    # Every keyring-attempt.sh call for the attempt (start, both checks, and
    # stop) gets the SAME two paths; before, only `start` did, so the evidence
    # read the default log, which was empty.
    keyring_daemon_log="/tmp/keyring-daemon-${name}-attempt${attempt}.log"
    keyring_dbus_profile="/tmp/dbus-profile-${name}-attempt${attempt}.txt"
    if [ -n "$seed_requirements" ]; then
      keyring_used=1
      keyring_pending_stop=1
      if ! KEYRING_DAEMON_LOG="$keyring_daemon_log" KEYRING_DBUS_PROFILE="$keyring_dbus_profile" bash scripts/ci/keyring-attempt.sh start; then
        keyring_ready=0
      fi
    fi

    # #598 teardown fix: do NOT stop the keyring here any more -- this used
    # to run right after the seed write and before the app ever launched,
    # which is the exact bug (see the header comment above `stop_pane`).
    # `start` failing is still torn down immediately, right below, because
    # that path never reaches the app launch either.
    if [ "$keyring_ready" -ne 1 ]; then
      keyring_stop_if_needed
      echo "⚠️  ${name}: scripts/ci/keyring-attempt.sh start failed on attempt ${attempt} (see its own ❌ message above for the named reason) -- skipping the seed write this attempt rather than running it against an unconfirmed keyring, counting this as a failed attempt, trying again if attempts remain"
      journeys_save_attempt_evidence "$name" "$attempt" failed keyring-start
      continue
    fi

    # #1325 (§25.13 rule 44): `empty-app`, alone, means this walkthrough starts
    # from a new install: the seed step is skipped, and only the seed step.
    seed_ok=0
    if [ "$seed_requirements" = "empty-app" ]; then
      echo "=== ${name}: empty app, so nothing is seeded ==="
      seed_ok=1
    elif (cd src-tauri && cargo test --lib seed_journey_fixture -- --ignored --nocapture); then
      seed_ok=1
    fi

    if [ "$seed_ok" -ne 1 ]; then
      # Seeding failed -- this attempt will not launch the app either, so
      # there is nothing left for the keyring to stay up for. Tear down
      # now rather than deferring to the app-close point below, which
      # this attempt will never reach.
      keyring_stop_if_needed
      echo "⚠️  ${name}: seeding failed on attempt ${attempt} — counting this as a failed attempt, trying again if attempts remain"
      journeys_save_attempt_evidence "$name" "$attempt" failed seed
      continue
    fi

    # Fresh app: a brand-new Pane process, every attempt — never the
    # process a different journey, or an earlier attempt at this journey,
    # left running (and, per the #493 diagnosis, left a dialog open in).
    stop_pane
    "$PANE_BIN" > "/tmp/pane-test-${name}-attempt${attempt}.log" 2>&1 &
    echo $! > /tmp/pane.pid
    socket_ready=0
    for i in $(seq 1 90); do
      if [ -e "$SOCKET_PATH" ]; then
        socket_ready=1
        echo "✅ ${name}: test socket ready after ${i}s (attempt ${attempt})"
        break
      fi
      sleep 1
    done
    if [ "$socket_ready" -ne 1 ]; then
      echo "⚠️  ${name}: test socket not found after 90s (attempt ${attempt})"
      tail -150 "/tmp/pane-test-${name}-attempt${attempt}.log" || true
      # The app never came up, but it WAS launched with this attempt's
      # keyring already in place -- correct per the fixed ordering. Reap
      # it now that `stop_pane` has forced the app closed, same as the
      # successful-launch path below.
      stop_pane
      keyring_stop_if_needed
      journeys_save_attempt_evidence "$name" "$attempt" failed app-launch
      continue
    fi

    # #740 (§25.13 rule 39): the key store must still be there before the
    # journey's first step. In CI the per-attempt daemon was seen to die a
    # few seconds in and stay gone, and the journey then failed as if the
    # app were broken. A store already gone here means no journey step
    # could prove anything, so Playwright is not run: the attempt is
    # recorded failed with step `keyring-lost` and still counts against
    # $JOURNEY_MAX_ATTEMPTS. No retry, no wait, no extra attempt.
    if [ "$keyring_used" -eq 1 ] && ! KEYRING_DAEMON_LOG="$keyring_daemon_log" KEYRING_DBUS_PROFILE="$keyring_dbus_profile" bash scripts/ci/keyring-attempt.sh check "$keyring_evidence"; then
      echo "⚠️  ${name}: the test machine's key store was gone before the journey started (attempt ${attempt}) -- Playwright not run, attempt recorded failed as keyring-lost (an infrastructure fault, see the banner above and ${keyring_evidence}), trying again if attempts remain"
      stop_pane
      keyring_stop_if_needed
      journeys_save_attempt_evidence "$name" "$attempt" failed keyring-lost after-run
      continue
    fi

    npx playwright test --config=e2e/playwright.config.ts --project=journeys "$journey_file"
    test_exit=$?
    # #740: and again right after the journey, before anything is torn
    # down. Only labels the attempt; it never changes pass or fail.
    keyring_after_ok=1
    if [ "$keyring_used" -eq 1 ] && ! KEYRING_DAEMON_LOG="$keyring_daemon_log" KEYRING_DBUS_PROFILE="$keyring_dbus_profile" bash scripts/ci/keyring-attempt.sh check "$keyring_evidence"; then
      keyring_after_ok=0
    fi
    # #598 teardown fix: the app has just been asked to close (`stop_pane`)
    # -- only NOW does this attempt's keyring come down, whether the
    # journey above passed or failed. Keyring start -> seed -> app launch
    # -> app close -> keyring stop, the ordering Matt's diagnosis required.
    stop_pane
    keyring_stop_if_needed
    echo "Playwright exit code for ${name} attempt ${attempt}: ${test_exit} (informational — see manifest.json/failure.json below for the real signal)"

    if [ -f "e2e/journeys-output/${name}/manifest.json" ]; then
      if [ "$keyring_after_ok" -ne 1 ]; then
        echo "⚠️  ${name}: the key store was gone after attempt ${attempt} finished, but the journey passed -- the pass stands; warning only (see ${keyring_evidence})"
      fi
      journeys_save_attempt_evidence "$name" "$attempt" passed
      echo "✅ ${name}: passed on attempt ${attempt}"
      journey_ok=1
      break
    fi
    if [ "$keyring_after_ok" -ne 1 ]; then
      # #740: failed AND the key store is gone: label it, keep the journey's
      # own screenshot and failure.json, still a failed attempt.
      journeys_save_attempt_evidence "$name" "$attempt" failed keyring-lost after-run
      echo "⚠️  ${name}: attempt ${attempt} did not produce manifest.json, and the test machine's key store was gone after it -- recorded failed as keyring-lost (an infrastructure fault, see the banner above and ${keyring_evidence}); still a failed attempt"
      continue
    fi
    journeys_save_attempt_evidence "$name" "$attempt" failed
    echo "⚠️  ${name}: attempt ${attempt} did not produce manifest.json"
  done

  if [ "$journey_ok" -ne 1 ]; then
    echo "❌ ${name}: failed after ${JOURNEY_MAX_ATTEMPTS} attempt(s)"
    overall_exit=1
  fi
done

exit "$overall_exit"
