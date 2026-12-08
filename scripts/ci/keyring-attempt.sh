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
#                                               # THIS attempt; waits for
#                                               # it to own the Secret
#                                               # Service bus name (#608),
#                                               # then preflight-checks it
#                                               # before returning
#   bash scripts/ci/keyring-attempt.sh check [evidence-file]
#                                               # #740: is THIS attempt's
#                                               # daemon still alive, still
#                                               # owning the bus name, and
#                                               # still answering? On a
#                                               # failure, prints the
#                                               # INFRASTRUCTURE FAULT
#                                               # banner and writes the
#                                               # evidence file
#   bash scripts/ci/keyring-attempt.sh stop    # kill it, confirm reaped
#                                               # (or say it was already
#                                               # gone, #740)
#   bash scripts/ci/keyring-attempt.sh self-test-wait
#                                               # #608: proves the bounded
#                                               # ownership wait above can
#                                               # fail (time out) with no
#                                               # keyring daemon running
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
# #740: the daemon's own stderr, kept instead of thrown away, so the next
# time it dies mid-attempt there is something of its own to read. The
# caller (run-journeys-isolated.sh) names one per journey attempt; the
# smoke job uploads /tmp/keyring-daemon*.log with the per-journey logs.
DAEMON_LOG="${KEYRING_DAEMON_LOG:-/tmp/keyring-daemon.log}"
# #740 PR 1: a body-free record of every message the session bus carries
# while this attempt's daemon is up, so the next crash names who talked to
# the keyring just before it. `dbus-monitor --profile` prints only type,
# timestamp, serial, sender, destination, path, interface, and member: never
# a payload, so no secret can reach the file. Per attempt, like DAEMON_LOG;
# the runner names one per journey attempt and the workflows upload
# /tmp/dbus-profile-*.txt.
DBUS_PROFILE="${KEYRING_DBUS_PROFILE:-/tmp/dbus-profile.txt}"
MONITOR_PID_FILE="${KEYRING_DBUS_MONITOR_PID_FILE:-/tmp/keyring-attempt-monitor.pid}"
MONITOR_BIN="${KEYRING_DBUS_MONITOR_BIN:-dbus-monitor}"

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

# =============================================================================
# wait_for_secrets_owner -- #608 fix: a bounded wait on the NAMED condition
# "org.freedesktop.secrets has an owner on the session bus", polled
# immediately after start() spawns the fresh daemon and BEFORE the
# pre-flight below ever asks WHO that owner is.
#
# The race this closes: gnome-keyring-daemon --daemonize forks and returns
# before the child has necessarily finished claiming its D-Bus bus name --
# registration is asynchronous, not instantaneous. The pre-flight's own
# owner query (unchanged by this fix -- it was never the bug) used to run
# the instant the parent process returned; when registration landed a few
# milliseconds late, the query saw no owner yet and refused with "does not
# appear to own that name" -- naming a condition that was about to become
# true a moment later. First observed on #605's first run of
# keyring-unlock-forced-lock; intermittent by nature, which is why #598's
# three audit rounds on this same script never caught it.
#
# This is a bounded wait on a NAMED fact, not a sleep and not a retry:
#   - NOT a blind sleep -- it does not wait a fixed duration and hope; it
#     polls org.freedesktop.DBus.NameHasOwner, the one specific fact that
#     has to become true, and returns the instant it does.
#   - NOT a retry -- nothing has failed yet when this runs; it is waiting
#     for a fact that has not happened YET to become true, before the
#     one operation that depends on it (the pre-flight) ever runs once.
# Precedent already in this repo for this exact shape: stop()'s own
# reap-confirmation loop below (a bounded poll on "process count reached
# 0", not a sleep-and-hope either), and ee4cd9b's 30x1s bootstrap poll in
# the pane-driver proof.
#
# Bound: 50 x 0.1s = 5s ceiling. Poll interval matches stop()'s own
# existing reap-confirmation loop below, for consistency within this
# file. NameHasOwner (not GetConnectionUnixProcessID, which the pre-flight
# below uses) is the right primitive here: it answers only "is this name
# currently claimed by anyone at all", never WHO -- the one fact this wait
# needs before the pre-flight asks the WHO question, which this function
# deliberately does not duplicate.
#
# On timeout, returns 1 and prints its own named reason -- the caller
# (start(), or self_test_wait() below) decides what that means.
# =============================================================================
wait_for_secrets_owner() {
  for _ in $(seq 1 50); do
    if dbus-send --session --print-reply \
         --dest=org.freedesktop.DBus /org/freedesktop/DBus \
         org.freedesktop.DBus.NameHasOwner \
         "string:${SERVICE_DEST}" 2>/dev/null | grep -q 'boolean true'; then
      return 0
    fi
    sleep 0.1
  done
  echo "❌ keyring-attempt.sh: ${SERVICE_DEST} never got an owner on the session bus within 5s -- D-Bus name registration did not complete in time (the #608 race: a freshly spawned daemon's bus-name registration is asynchronous, and this is the one fact this attempt needed to be true before asking who owns it)." >&2
  return 1
}

# =============================================================================
# start_monitor -- #740 PR 1: start the body-free bus monitor BEFORE the daemon
# is spawned, so its first messages are on record. The monitor's command line
# is exactly `dbus-monitor --session --profile`: it must never contain the text
# `gnome-keyring-daemon`, because `start` counts daemons with
# `pgrep -f gnome-keyring-daemon` (the output goes to the file by redirection,
# not through a wrapper whose arguments would show the path). A monitor that
# cannot start only warns: it must never change the attempt's result.
# =============================================================================
start_monitor() {
  rm -f "$MONITOR_PID_FILE"
  if ! command -v "$MONITOR_BIN" >/dev/null 2>&1; then
    echo "⚠️  keyring-attempt.sh start: ${MONITOR_BIN} is not installed here -- no message profile will be recorded for this attempt (the attempt itself is unaffected)" >&2
    return 0
  fi
  # Its own errors (a bus it cannot join) land in the profile file, where
  # they are read with the rest; they never reach this attempt's result.
  "$MONITOR_BIN" --session --profile > "$DBUS_PROFILE" 2>&1 &
  echo "$!" > "$MONITOR_PID_FILE"
}

stop_monitor() {
  [ -f "$MONITOR_PID_FILE" ] || return 0
  local mpid
  mpid="$(tr -d '[:space:]' < "$MONITOR_PID_FILE")"
  rm -f "$MONITOR_PID_FILE"
  case "$mpid" in ''|*[!0-9]*) return 0 ;; esac
  kill "$mpid" 2>/dev/null || true
  wait "$mpid" 2>/dev/null || true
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
  # #740: flags unchanged; only stderr now goes to $DAEMON_LOG (it used to
  # be inherited by the step's log; stdout, which carries only the daemon's
  # environment lines, still goes to /dev/null). Appended, never truncated, so two
  # cycles that share a default path both stay readable.
  start_monitor
  gnome-keyring-daemon --components=secrets --daemonize --unlock <<< 'foobar' >/dev/null 2>>"$DAEMON_LOG"

  after_count="$(daemon_count)"
  if [ "$after_count" -ne 1 ]; then
    echo "❌ keyring-attempt.sh start: expected exactly 1 gnome-keyring-daemon process immediately after spawning one, found ${after_count}." >&2
    ps -eo pid,ppid,etimes,cmd 2>/dev/null | grep -i gnome-keyring | grep -v grep >&2 || true
    exit 1
  fi
  pgrep -f gnome-keyring-daemon > "$PID_FILE"

  # #608 fix: bounded wait on the named condition "${SERVICE_DEST} has an
  # owner on the session bus" -- see wait_for_secrets_owner's own header
  # above for the full mechanism and why this is not a sleep or a retry.
  # Runs BEFORE the pre-flight below, which is otherwise byte-for-byte
  # unchanged: this wait does not loosen, move, or fold into that check --
  # it only makes sure the fact the pre-flight is about to ask about has
  # actually had a chance to become true first.
  if ! wait_for_secrets_owner; then
    exit 1
  fi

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

# =============================================================================
# #740: is the recorded daemon still a running process? A zombie (state Z,
# exited but not yet reaped by its parent) is NOT running: it can answer
# nothing. Reads /proc directly, not `kill -0`, which succeeds on a zombie.
# =============================================================================
pid_running() {
  local pid="$1" state
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  [ -r "/proc/${pid}/stat" ] || return 1
  # Field 3 of /proc/<pid>/stat, read after the last ')' so a command name
  # with spaces or brackets cannot shift it.
  state="$(sed -n 's/^.*) \([A-Za-z]\) .*$/\1/p' "/proc/${pid}/stat" 2>/dev/null || true)"
  [ -n "$state" ] && [ "$state" != "Z" ] && [ "$state" != "X" ]
}

# =============================================================================
# write_evidence -- #740: what the test machine looked like at the moment
# `check` failed, so the next occurrence can name why the daemon died
# (nothing in CI recorded it before). Command output only: process list,
# kernel log tail (OOM kills, segfaults), the daemon's own stderr and its
# journal lines, systemd user units and bus names that could compete for
# org.freedesktop.secrets, memory, and timing. It never reads a keyring
# item, an environment, or a file a secret could be in, and never prints
# the unlock password. Every command is bounded by `timeout` and its
# failure is written into the file, never fatal: evidence must not change
# the attempt's result.
# =============================================================================
write_evidence() {
  local file="$1" pid="$2" reasons="$3" dir
  dir="$(dirname "$file")"
  if ! mkdir -p "$dir" 2>/dev/null; then
    echo "⚠️  keyring-attempt.sh check: cannot create ${dir} for the evidence file" >&2
    return 0
  fi
  section() { # <title> <command...>
    local title="$1"; shift
    echo ""
    echo "--- ${title} ---"
    echo "\$ $*"
    timeout 10 "$@" 2>&1 || echo "(exit $? -- no matching lines, or not available or not readable here)"
  }
  {
    echo "keyring-evidence (#740): written by scripts/ci/keyring-attempt.sh check because the Secret Service failed: ${reasons}"
    echo "Command output only. No keyring item, environment, or secret is read or written here."
    echo ""
    echo "--- timing ---"
    echo "check ran at (UTC):             $(date -u '+%Y-%m-%dT%H:%M:%S.%3NZ')"
    if [ -f "$PID_FILE" ]; then
      echo "daemon spawned (PID file mtime): $(date -u -r "$PID_FILE" '+%Y-%m-%dT%H:%M:%S.%3NZ' 2>/dev/null || echo unknown)"
    else
      echo "daemon spawned (PID file mtime): unknown (no ${PID_FILE})"
    fi
    if [ -f "$DAEMON_LOG" ]; then
      echo "daemon log last written:        $(date -u -r "$DAEMON_LOG" '+%Y-%m-%dT%H:%M:%S.%3NZ' 2>/dev/null || echo unknown)"
    fi
    echo "system uptime (s):              $(cut -d' ' -f1 /proc/uptime 2>/dev/null || echo unknown)"
    echo ""
    echo "--- recorded daemon PID ${pid} ---"
    if [ -r "/proc/${pid}/stat" ]; then
      echo "/proc/${pid} exists. stat (field 3 is the state, field 22 the start time in clock ticks since boot):"
      cat "/proc/${pid}/stat" 2>&1 || true
    else
      echo "/proc/${pid} does not exist: the process has exited and been reaped."
    fi
    section "processes (gnome-keyring, gcr, dbus)" bash -o pipefail -c "ps -eo pid,ppid,etimes,stat,cmd | grep -i -E 'gnome-keyring|gcr|dbus' | grep -v grep"
    section "kernel log, last 60 lines (OOM kills, segfaults)" bash -o pipefail -c "{ sudo -n dmesg 2>/dev/null || dmesg; } | tail -n 60"
    section "daemon's own output (stderr, ${DAEMON_LOG}, last 60 lines)" tail -n 60 "$DAEMON_LOG"
    section "daemon's journal lines (it logs to syslog after it forks)" bash -o pipefail -c "sudo -n journalctl --no-pager -o short-precise -n 60 -t gnome-keyring-daemon -t gnome-keyring-d -t gcr-ssh-agent 2>/dev/null || journalctl --no-pager -o short-precise -n 60 -t gnome-keyring-daemon -t gnome-keyring-d -t gcr-ssh-agent"
    section "core_pattern (where a crash dump would go)" cat /proc/sys/kernel/core_pattern
    section "ulimit -c (core file size limit of this shell)" bash -c "ulimit -c"
    section "core dumps (coredumpctl list, last 20)" bash -o pipefail -c "if command -v coredumpctl >/dev/null 2>&1; then coredumpctl list --no-pager | tail -n 20; else echo 'coredumpctl is not installed here'; fi"
    case "$pid" in
      ''|*[!0-9]*) echo ""; echo "--- journal for PID ${pid} ---"; echo "(no numeric daemon PID recorded)" ;;
      *)
        section "journal for PID ${pid}" bash -o pipefail -c "{ sudo -n journalctl --no-pager -o short-precise _PID=${pid} 2>/dev/null || journalctl --no-pager -o short-precise _PID=${pid}; } | tail -n 100"
        last_ts="$(timeout 10 bash -c "{ sudo -n journalctl --no-pager -o short-unix -n 1 _PID=${pid} 2>/dev/null || journalctl --no-pager -o short-unix -n 1 _PID=${pid}; } | tail -n 1 | cut -d' ' -f1 | cut -d. -f1" 2>/dev/null || true)"
        echo ""
        echo "--- journal, the 5 seconds before the daemon's last line ---"
        case "$last_ts" in
          ''|*[!0-9]*) echo "(the daemon's PID ${pid} has no journal line, so there is no last line to count back from)" ;;
          *)
            echo "(window: @$((last_ts - 5)) to @$((last_ts + 1)), epoch seconds; every process's lines in it)"
            timeout 10 bash -o pipefail -c "{ sudo -n journalctl --no-pager -o short-precise --since @$((last_ts - 5)) --until @$((last_ts + 1)) 2>/dev/null || journalctl --no-pager -o short-precise --since @$((last_ts - 5)) --until @$((last_ts + 1)); } | tail -n 200" 2>&1 || echo "(exit $? -- not available or not readable here)"
            ;;
        esac
        ;;
    esac
    section "systemd user units (keyring, gcr, secrets)" bash -o pipefail -c "systemctl --user list-units --all --no-pager | grep -i -E 'keyring|gcr|secrets'"
    section "session bus names (secrets)" bash -o pipefail -c "busctl --user list --no-pager | grep -i secrets"
    section "memory" free -m
  } > "$file" 2>&1
  # #740 PR 1: the body-free message profile, next to the evidence (last 5000
  # lines). A missing profile is not an error: the monitor only warns.
  if [ -s "$DBUS_PROFILE" ]; then
    tail -n 5000 "$DBUS_PROFILE" > "${dir}/dbus-profile.txt" 2>/dev/null \
      || echo "⚠️  keyring-attempt.sh check: could not copy ${DBUS_PROFILE} to ${dir}/dbus-profile.txt" >&2
  fi
  echo "keyring-attempt.sh check: evidence written to ${file}" >&2
}

# =============================================================================
# check -- #740: is THIS attempt's Secret Service still there? In CI the
# per-attempt daemon was seen to die a few seconds into a journey and stay
# gone, and nothing noticed: the journey failed as if the app or the
# journey were broken. Three stages, each named when it fails:
#   (a) the recorded daemon PID is a running process;
#   (b) org.freedesktop.secrets has an owner on the session bus
#       (NameHasOwner, the same question start's #608 wait asks);
#   (c) one harmless round trip answers: ReadAlias("default"), which
#       returns a collection's object path and touches no secret.
# (c) is skipped when (b) failed: with no owner, a method call could
# D-Bus-activate a NEW daemon, the #598 pathology. Exit 0 only when all
# three hold. Otherwise print the one INFRASTRUCTURE FAULT banner line,
# write the evidence file, and exit 1. Never retries, never waits beyond
# the one bounded RPC timeout.
# =============================================================================
check() {
  local evidence="${1:-/tmp/keyring-attempt-evidence.txt}" pid="unknown" reasons=() reply joined
  if [ -f "$PID_FILE" ]; then
    pid="$(tr -d '[:space:]' < "$PID_FILE")"
    [ -n "$pid" ] || pid="unknown"
  fi

  if [ "$pid" = "unknown" ]; then
    reasons+=("no recorded daemon PID (${PID_FILE} is missing or empty)")
  elif ! pid_running "$pid"; then
    reasons+=("the daemon process is not running")
  fi

  local owned=0
  if dbus-send --session --print-reply --reply-timeout=5000 \
       --dest=org.freedesktop.DBus /org/freedesktop/DBus \
       org.freedesktop.DBus.NameHasOwner \
       "string:${SERVICE_DEST}" 2>/dev/null | grep -q 'boolean true'; then
    owned=1
  else
    reasons+=("${SERVICE_DEST} has no owner on the session bus")
  fi

  if [ "$owned" -eq 1 ]; then
    if reply="$(dbus-send --session --print-reply --reply-timeout=5000 \
         --dest="$SERVICE_DEST" "$SERVICE_PATH" \
         "${SERVICE_IFACE}.ReadAlias" "string:default" 2>&1)" \
       && grep -q 'object path' <<<"$reply"; then
      :
    else
      reasons+=("the ReadAlias(\"default\") round trip got no answer ($(head -n 1 <<<"$reply" | cut -c1-200))")
    fi
  fi

  if [ "${#reasons[@]}" -eq 0 ]; then
    echo "✅ keyring-attempt.sh check: gnome-keyring-daemon (PID ${pid}) is running, owns ${SERVICE_DEST}, and answers ReadAlias."
    return 0
  fi

  joined="$(printf '%s; ' "${reasons[@]}")"
  joined="${joined%; }"
  echo "INFRASTRUCTURE FAULT, not an app or journey failure: the test machine's Secret Service (gnome-keyring-daemon PID ${pid}) is gone: ${joined}." >&2
  write_evidence "$evidence" "$pid" "$joined"
  return 1
}

stop() {
  # #740 PR 1: the monitor goes down with the attempt, whether or not the
  # daemon's PID file is still there.
  stop_monitor
  if [ ! -f "$PID_FILE" ]; then
    echo "keyring-attempt.sh stop: no ${PID_FILE} -- nothing this script started to stop."
    return 0
  fi
  pid="$(cat "$PID_FILE")"
  rm -f "$PID_FILE"
  # #740: say so when there was nothing left to kill. Before this, a daemon
  # that had died mid-attempt was reported "reaped", which hid the death.
  already_gone=0
  if ! pid_running "$pid"; then
    already_gone=1
  fi
  kill "$pid" 2>/dev/null || true

  # Confirm reaped before the next attempt is allowed to start -- a
  # bounded poll (not an open-ended sleep-and-hope): killing a daemon is
  # asynchronous (SIGTERM delivery + process exit isn't instant), so this
  # confirms teardown actually completed rather than assuming `kill`
  # returning means the process is already gone. 20 * 0.1s = 2s ceiling.
  for _ in $(seq 1 20); do
    count="$(daemon_count)"
    if [ "$count" -eq 0 ]; then
      if [ "$already_gone" -eq 1 ]; then
        echo "⚠️  keyring-attempt.sh stop: daemon PID ${pid} was already gone before stop (it died during the attempt) -- 0 remaining."
      else
        echo "✅ keyring-attempt.sh stop: gnome-keyring-daemon (PID ${pid}) reaped -- 0 remaining."
      fi
      return 0
    fi
    sleep 0.1
  done

  echo "❌ keyring-attempt.sh stop: gnome-keyring-daemon did not reach 0 processes within 2s of killing PID ${pid} (still ${count}) -- the next attempt would spawn on top of it, recreating the exact #595/#598 pathology." >&2
  ps -eo pid,ppid,etimes,cmd 2>/dev/null | grep -i gnome-keyring | grep -v grep >&2 || true
  exit 1
}

# =============================================================================
# self_test_wait -- #608 Change 3: "a check that cannot fail is not a
# check" (the same standard #605's leak-scan self-test and #609's STATE 0
# already hold themselves to, and rule 24/25 of docs/spec/testing.md
# §25.13 already document for this suite's other self-tests). With no
# keyring daemon spawned at all, org.freedesktop.secrets can never get an
# owner -- the one condition wait_for_secrets_owner polls for -- so the
# bounded wait above MUST time out and fail with its own named reason.
#
# Calls wait_for_secrets_owner DIRECTLY -- the exact same function start()
# calls above, not a reimplementation or a copy of its logic. A self-test
# calling a different function would prove nothing about the code that
# actually ships in start().
#
# Scratch/isolated, cleaned up via mktemp -d + trap ... EXIT -- the same
# pattern scripts/ci/assert-no-key-leak.sh and
# scripts/ci/assert-keyring-autostart-disabled.sh already establish, so
# this self-test's own residue can never poison the real proof that runs
# after it in the same job. (This self-test spawns no daemon and writes
# no PID file, so the scratch dir has nothing real to hold -- it exists
# so the pattern, and the guarantee it gives a reader, is uniform across
# every self-test in this suite rather than this one being a silent
# exception.)
# =============================================================================
self_test_wait() {
  local scratch
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/keyring-wait-self-test.XXXXXX")"
  cleanup_self_test() { rm -rf "$scratch"; }
  trap cleanup_self_test EXIT

  echo "=== self-test: wait_for_secrets_owner must be able to FAIL (time out), not just report success ==="
  if wait_for_secrets_owner; then
    echo "❌ self-test: wait_for_secrets_owner returned SUCCESS with NO gnome-keyring-daemon running at all -- ${SERVICE_DEST} cannot have a real owner in this state, so this means the wait is not actually watching the condition it claims to; a check that cannot fail is not a check." >&2
    exit 1
  fi
  echo "✅ self-test: wait_for_secrets_owner timed out and failed with its own named reason, as expected with no keyring daemon running -- the real wait code path start() depends on can fail."

  cleanup_self_test
  trap - EXIT
}

case "${1:-}" in
  start) start ;;
  # `|| exit 1`: a failed check is a reported result (banner + evidence),
  # not a crash, so it must not trip the ERR trap's "died at line" message.
  check) check "${2:-}" || exit 1 ;;
  stop) stop ;;
  self-test-wait) self_test_wait ;;
  *)
    echo "usage: keyring-attempt.sh {start|check [evidence-file]|stop|self-test-wait}" >&2
    exit 1
    ;;
esac
