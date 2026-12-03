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

overall_exit=0

for journey_file in e2e/journeys/*.journey.ts; do
  name=$(basename "$journey_file" .journey.ts)
  journey_ok=0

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
    # loop instead of swallowed. `stop` is still called unconditionally
    # on the same condition as before -- `start`'s own PID_FILE is
    # written right after the daemon spawns, before its pre-flight
    # checks run, so a `start` that fails AFTER spawning still needs
    # `stop` to clean up; a `start` that refused BEFORE spawning has no
    # PID_FILE and `stop` is a documented no-op in that case either way.
    keyring_ready=1
    if [ -n "$seed_requirements" ]; then
      if ! bash scripts/ci/keyring-attempt.sh start; then
        keyring_ready=0
      fi
    fi

    seed_ok=0
    if [ "$keyring_ready" -eq 1 ]; then
      if (cd src-tauri && cargo test --lib seed_journey_fixture -- --ignored --nocapture); then
        seed_ok=1
      fi
    fi

    if [ -n "$seed_requirements" ]; then
      bash scripts/ci/keyring-attempt.sh stop
    fi

    if [ "$keyring_ready" -ne 1 ]; then
      echo "⚠️  ${name}: scripts/ci/keyring-attempt.sh start failed on attempt ${attempt} (see its own ❌ message above for the named reason) -- skipping the seed write this attempt rather than running it against an unconfirmed keyring, counting this as a failed attempt, trying again if attempts remain"
      continue
    fi

    if [ "$seed_ok" -ne 1 ]; then
      echo "⚠️  ${name}: seeding failed on attempt ${attempt} — counting this as a failed attempt, trying again if attempts remain"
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
      stop_pane
      continue
    fi

    npx playwright test --config=e2e/playwright.config.ts --project=journeys "$journey_file"
    test_exit=$?
    stop_pane
    echo "Playwright exit code for ${name} attempt ${attempt}: ${test_exit} (informational — see manifest.json/failure.json below for the real signal)"

    if [ -f "e2e/journeys-output/${name}/manifest.json" ]; then
      echo "✅ ${name}: passed on attempt ${attempt}"
      journey_ok=1
      break
    fi
    echo "⚠️  ${name}: attempt ${attempt} did not produce manifest.json"
  done

  if [ "$journey_ok" -ne 1 ]; then
    echo "❌ ${name}: failed after ${JOURNEY_MAX_ATTEMPTS} attempt(s)"
    overall_exit=1
  fi
done

exit "$overall_exit"
