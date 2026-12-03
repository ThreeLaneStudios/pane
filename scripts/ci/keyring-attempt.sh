#!/usr/bin/env bash
# =============================================================================
# keyring-attempt.sh — #598 rework: ONE shared implementation of "give this
# journey attempt its own fresh, unlocked keyring, then tear it down and
# confirm it's gone" — called by every site that needs a credential during
# a single attempt, instead of a job-wide standing daemon.
#
# Why this replaces scripts/ci/keyring-unlock.sh (deleted) and the three
# job-level bootstraps (e2e-linux.yml's `smoke`, journeys.yml's `publish`
# and `bump-journeys`): that design's direct Secret Service `Unlock()` RPC,
# against a daemon that was ALREADY running, returned an empty `unlocked`
# array and a non-null Prompt object path on a real completed CI run
# (job 144416079785) — Secret Service's `Unlock()` has no password
# argument, so it can only succeed silently if the daemon answering it
# already has a cached secret for that collection; a second daemon (this
# repo's own, or a D-Bus-activated one — see the job-start diagnostic this
# script's callers print) has no such cache, and a Prompt is exactly what
# unattended CI cannot answer.
#
# Reed's key distinction (docs/audits/2026-12-03-scope-598-prompt-free-
# keyring.md, the authority on this mechanism): `gnome-keyring-daemon
# --unlock`, run when NO daemon exists yet, creates the keyring and
# unlocks it atomically, in one step, with no RPC to a possibly-wrong
# existing listener — the one documented case where `--unlock` really is
# non-interactive (`gnome-keyring-daemon(1)`: "unlock the login keyring or
# create it if it does not exist"). The same command run against an
# already-running daemon with no cached password is the exact failure
# above. This script never does the latter: every `start` call first
# confirms ZERO daemons are running, so the daemon it spawns is always a
# brand-new one being created, never an existing one being re-asked.
#
# "Nothing shared, nothing left running" is achieved by SEQUENCING, not
# namespacing: no private D-Bus session, no app-code awareness of multiple
# buses — just the ambient systemd user session bus every ubuntu-latest
# runner already provides, used by exactly one daemon at a time, enforced
# by `start`'s own before/after pgrep checks and `stop`'s reap confirmation.
#
# Usage:
#   bash scripts/ci/keyring-attempt.sh start   # spawn a fresh daemon for
#                                               # THIS attempt; preflight-
#                                               # checks it before returning
#   bash scripts/ci/keyring-attempt.sh stop    # kill it, confirm reaped
#
# Call `start` immediately before, and `stop` immediately after, the one
# operation in an attempt that actually needs a credential (today, only
# the keychain-writing seed call inside run-journeys-isolated.sh, and the
# forced-lock job's own two phases) — never for the whole attempt/job.
# Only `generate-an-image` declares a capability needing this
# (seed-requirements.json), with JOURNEY_MAX_ATTEMPTS=2, so this is at most
# 2 start/stop cycles per job that runs the full suite, plus 2 more inside
# the forced-lock job's own two phases — sub-second total overhead.
#
# `-f` (full command line), not `-x` (exact `comm`): `gnome-keyring-daemon`
# is 20 characters, Linux truncates `comm` to 15 (`TASK_COMM_LEN`), so
# `pgrep -x gnome-keyring-daemon` matches nothing, ever (the exact #595
# round-2 defect, carried forward correctly here from the start).
#
# Requires: gnome-keyring-daemon, dbus-send, pgrep — already present/
# installed on every GitHub-hosted ubuntu-latest runner this is called on
# (gnome-keyring via scripts/ci/apt-install.sh, called by every caller
# before this script; dbus-send/pgrep are base-image tools). No new
# runtime dependency.
# =============================================================================
set -euo pipefail
# Matt's ruling 3 (#598 follow-up): "every CI script... prints the line it
# died on. No silent exits." This script has already died silently twice
# (daemon_count() on a clean runner, fixed in 28aa4df; the identical
# pattern a second time in the forced-lock job's own inline Phase 2) --
# both times the only visible symptom was nothing between one echo and
# GitHub's generic wrapper failure line. This trap is the general,
# systemic fix: it fires on ANY future unguarded command failure in this
# script (not just the two already-found instances), prints the exact
# line number and command, and only then lets errexit terminate the
# script -- so the next silent death, if there ever is one, isn't silent.
trap 'echo "❌ keyring-attempt.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

SERVICE_DEST="org.freedesktop.secrets"
SERVICE_PATH="/org/freedesktop/secrets"
SERVICE_IFACE="org.freedesktop.Secret.Service"
COLLECTION_PATH="/org/freedesktop/secrets/aliases/default"
PID_FILE="${KEYRING_ATTEMPT_PID_FILE:-/tmp/keyring-attempt-daemon.pid}"

daemon_count() {
  # `|| true` is load-bearing, not decoration -- diagnosed against a real
  # failed run (#598 CI run 47164739416 attempt 1, job 144461597691):
  # under this script's own `set -euo pipefail`, `pgrep`'s documented
  # exit status of 1 when it finds NO matching process -- i.e. the
  # correct, expected count==0 reading on a clean runner, confirmed by
  # that same job's job-start diagnostic step printing "0" for this exact
  # pgrep -- becomes, under pipefail, the exit status of the whole
  # `pgrep | wc -l | tr -d ' '` pipeline (wc/tr both succeed, so pipefail
  # surfaces pgrep's own nonzero code). `before_count="$(daemon_count)"`
  # is a bare assignment, not inside an if/&&/||/!-guarded context, so
  # errexit kills the script on that assignment BEFORE the explicit
  # `[ "$before_count" -ne 0 ]` refusal check below ever runs -- silently,
  # with none of this script's own named error messages printed (matches
  # the observed log exactly: nothing between the "bootstrap" echo and
  # the generic `must` wrapper's failure line). This is a shell-plumbing
  # bug in how the count is computed, not a defect in the refusal check
  # itself: the check's own logic (refuse when count != 0, pass when
  # count == 0) is correct and unchanged by this fix. `|| true` only
  # stops "found nothing" from being mistaken for "this function failed"
  # -- the printed count is unaffected, so every numeric comparison below
  # (`-ne 0`, `-eq 1`, `-eq 0`) still sees the real value in all cases,
  # including the genuinely-bad-state case this guard exists to catch.
  pgrep -f gnome-keyring-daemon 2>/dev/null | wc -l | tr -d ' ' || true
}

start() {
  # Refuse to spawn a second daemon on top of one that's still there --
  # "nothing shared" depends on this being true BEFORE every spawn, not
  # just asserted after. A nonzero count here means either the previous
  # attempt's `stop` never ran (a bug in the caller) or something outside
  # this script's control (e.g. D-Bus service activation of
  # org.freedesktop.secrets -- see the job-start diagnostic) already put
  # one there. Either way, spawning on top of it would recreate the exact
  # #595/#598 pathology (a second daemon that can answer Unlock() with no
  # cached password), so this is a hard failure, named, not a warning.
  before_count="$(daemon_count)"
  if [ "$before_count" -ne 0 ]; then
    echo "❌ keyring-attempt.sh start: ${before_count} gnome-keyring-daemon process(es) already running before this attempt tried to spawn its own -- refusing to spawn a second one. Either the previous attempt's \`stop\` didn't run, or something outside this script started one (D-Bus activation of ${SERVICE_DEST} is the leading unconfirmed hypothesis -- see docs/audits/2026-12-03-scope-598-prompt-free-keyring.md §1)." >&2
      ps -eo pid,ppid,etimes,cmd 2>/dev/null | grep -i gnome-keyring | grep -v grep >&2 || true
    exit 1
  fi

  # The fix itself: --unlock on a daemon being newly created is the one
  # documented non-interactive case. The login password ('foobar') is
  # arbitrary and never reused anywhere -- only that the collection ends
  # up unlocked matters.
  gnome-keyring-daemon --components=secrets --daemonize --unlock <<< 'foobar' >/dev/null

  after_count="$(daemon_count)"
  if [ "$after_count" -ne 1 ]; then
    echo "❌ keyring-attempt.sh start: expected exactly 1 gnome-keyring-daemon process immediately after spawning one, found ${after_count}." >&2
    ps -eo pid,ppid,etimes,cmd 2>/dev/null | grep -i gnome-keyring | grep -v grep >&2 || true
    exit 1
  fi
  pgrep -f gnome-keyring-daemon > "$PID_FILE"

  # --- Matt's pre-flight check: before this attempt's first real step,
  # name the reason now rather than discovering a Prompt three rounds
  # later. Two independent assertions, either one failing is a hard
  # failure with a readable cause:
  #
  # 1. The Secret Service bus name is owned by the daemon THIS call just
  #    started -- not some other process. This is the check that would
  #    have caught the #598 Prompt degradation immediately: a different
  #    owner means a different daemon (one with no cached password) is
  #    the one that will actually answer any later Unlock()/write.
  owner_reply="$(dbus-send --session --print-reply \
    --dest=org.freedesktop.DBus /org/freedesktop/DBus \
    org.freedesktop.DBus.GetConnectionUnixProcessID \
    "string:${SERVICE_DEST}" 2>&1)" || {
    echo "❌ keyring-attempt.sh start: could not query the owner of ${SERVICE_DEST} on the session bus -- the daemon this call just started does not appear to own that name at all:" >&2
    printf '%s\n' "$owner_reply" >&2
    exit 1
  }
  owner_pid="$(printf '%s' "$owner_reply" | sed -n 's/.*uint32 \([0-9]*\).*/\1/p')"
  started_pid="$(cat "$PID_FILE")"
  if [ "$owner_pid" != "$started_pid" ]; then
    echo "❌ keyring-attempt.sh start: ${SERVICE_DEST} is owned by PID ${owner_pid:-<unknown>}, not the keyring daemon this attempt just started (PID ${started_pid}). A different process answered the Secret Service -- the exact failure mode this rework exists to prevent: a non-fresh daemon with no cached password, not this attempt's own." >&2
    exit 1
  fi

  # 2. Its collection is actually unlocked. Re-asserting Unlock() on an
  #    already-unlocked collection is a documented no-op (comes back in
  #    the `unlocked` array immediately, no Prompt) -- this call doubles
  #    as the pre-flight confirmation, not a separate RPC invented just
  #    to check.
  unlock_reply="$(dbus-send --session --print-reply \
    --dest="$SERVICE_DEST" "$SERVICE_PATH" \
    "${SERVICE_IFACE}.Unlock" \
    "array:objpath:${COLLECTION_PATH}")"
  unlocked_section="$(printf '%s\n' "$unlock_reply" | sed '$d')"
  prompt_line="$(printf '%s\n' "$unlock_reply" | tail -n 1)"
  prompt_path="$(printf '%s' "$prompt_line" | sed -n 's/.*object path "\([^"]*\)".*/\1/p')"

  if ! printf '%s' "$unlocked_section" | grep -qF "$COLLECTION_PATH"; then
    echo "❌ keyring-attempt.sh start: pre-flight failed -- ${COLLECTION_PATH} is not reported unlocked on this attempt's own fresh daemon (PID ${started_pid}):" >&2
    printf '%s\n' "$unlock_reply" >&2
    exit 1
  fi
  if [ "$prompt_path" != "/" ]; then
    echo "❌ keyring-attempt.sh start: pre-flight failed -- Secret Service returned a non-null Prompt (${prompt_path:-<unparsed>}) for this attempt's own freshly-created daemon (PID ${started_pid}). This should never happen for a daemon just created with --unlock; treat it as the defect being fixed, not routine, and do not retry/sleep past it." >&2
    exit 1
  fi

  echo "✅ keyring-attempt.sh start: fresh gnome-keyring-daemon (PID ${started_pid}) owns ${SERVICE_DEST} and ${COLLECTION_PATH} is unlocked -- pre-flight passed."
}

stop() {
  if [ ! -f "$PID_FILE" ]; then
    echo "keyring-attempt.sh stop: no ${PID_FILE} -- nothing this script started to stop."
    return 0
  fi
  pid="$(cat "$PID_FILE")"
  rm -f "$PID_FILE"
  kill "$pid" 2>/dev/null || true

  # Confirm reaped before the next attempt is allowed to start -- a
  # bounded poll (not an open-ended sleep-and-hope): killing a daemon is
  # asynchronous (SIGTERM delivery + process exit isn't instant), so this
  # confirms teardown actually completed rather than assuming `kill`
  # returning means the process is already gone. 20 * 0.1s = 2s ceiling.
  for _ in $(seq 1 20); do
    count="$(daemon_count)"
    if [ "$count" -eq 0 ]; then
      echo "✅ keyring-attempt.sh stop: gnome-keyring-daemon (PID ${pid}) reaped -- 0 remaining."
      return 0
    fi
    sleep 0.1
  done

  echo "❌ keyring-attempt.sh stop: gnome-keyring-daemon did not reach 0 processes within 2s of killing PID ${pid} (still ${count}) -- the next attempt would spawn on top of it, recreating the exact #595/#598 pathology." >&2
  ps -eo pid,ppid,etimes,cmd 2>/dev/null | grep -i gnome-keyring | grep -v grep >&2 || true
  exit 1
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  *)
    echo "usage: keyring-attempt.sh {start|stop}" >&2
    exit 1
    ;;
esac
