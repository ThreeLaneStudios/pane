#!/usr/bin/env bash
# =============================================================================
# assert-keyring-autostart-disabled.sh -- Matt's ruling 2 (#598 follow-up):
# "a check that cannot fail is not a check" (#594's journey gate, #598's
# own orphan guard -- the same lesson, applied here). Asserts
# org.freedesktop.secrets can no longer be D-Bus-activated, NAMES the
# reason and prints the full evidence if it still can, and proves its own
# detection mechanism can actually observe a positive case (self-test)
# before trusting it to report a negative one for real.
#
# Called immediately after scripts/ci/disable-keyring-autostart.sh in every
# job that installs gnome-keyring -- that script is the attempt, this one
# is the gate. Deliberately separate scripts so the gate can never be
# satisfied merely by the disable script's own best-effort exit code.
#
# Mechanism: org.freedesktop.DBus.ListActivatableNames never activates
# anything itself -- it only reports the names dbus-daemon currently knows
# how to start on demand, from its own servicedir scan. That is the right
# non-invasive query for "can this still be auto-started": calling any
# real method ON org.freedesktop.secrets instead would itself trigger
# activation and defeat the entire point of asking.
#
# Self-test mechanism: briefly creates a throwaway service file (a
# DIFFERENT filename, not the real package's) that also declares
# `Name=org.freedesktop.secrets`, in the same real, inotify-monitored
# servicedir the real package used -- proving ListActivatableNames can
# and does report that name when it is truly activatable, the same
# evidence path the real assertion below depends on -- then removes it
# immediately. This is the same forge-then-reap pattern already
# established in this suite's own orphan-process self-test
# (e2e-linux.yml's "Verify no orphaned gnome-keyring-daemon processes"
# step), applied to D-Bus activation instead of to a process list.
# =============================================================================
set -euo pipefail
trap 'echo "❌ assert-keyring-autostart-disabled.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

NAME="org.freedesktop.secrets"
FORGE_FILE="/usr/share/dbus-1/services/zz-ci-self-test-secrets.service"

activatable_names() {
  dbus-send --session --print-reply --dest=org.freedesktop.DBus \
    /org/freedesktop/DBus org.freedesktop.DBus.ListActivatableNames 2>&1
}

is_listed() {
  printf '%s' "$1" | grep -qF "\"${NAME}\""
}

cleanup_forge() {
  sudo rm -f "$FORGE_FILE"
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReloadConfig >/dev/null 2>&1 || true
}
trap cleanup_forge EXIT

echo "=== self-test: this check must be able to FAIL, not just report success ==="
sudo tee "$FORGE_FILE" > /dev/null <<EOF
[D-BUS Service]
Name=${NAME}
Exec=/bin/true
EOF
dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReloadConfig >/dev/null 2>&1 || true

forged_seen=0
reply=""
for _ in $(seq 1 10); do
  reply="$(activatable_names)"
  if is_listed "$reply"; then
    forged_seen=1
    break
  fi
  sleep 0.5
done

if [ "$forged_seen" -ne 1 ]; then
  echo "❌ self-test: forging an activation file for ${NAME} did not make it appear in ListActivatableNames within 5s. This check's own detection mechanism cannot see a real positive case either -- it is not a check. Evidence (last reply):" >&2
  printf '%s\n' "$reply" >&2
  exit 1
fi
echo "✅ self-test: the forged activation file for ${NAME} WAS detected -- this check can fail."

cleanup_forge
trap - EXIT

echo "=== real assertion: ${NAME} must NOT be D-Bus-activatable after scripts/ci/disable-keyring-autostart.sh ==="
real_clean=0
for _ in $(seq 1 10); do
  reply="$(activatable_names)"
  if ! is_listed "$reply"; then
    real_clean=1
    break
  fi
  sleep 0.5
done
echo "--- evidence: full ListActivatableNames reply (last attempt queried) ---"
printf '%s\n' "$reply"

if [ "$real_clean" -ne 1 ]; then
  echo "❌ ${NAME} is STILL D-Bus-activatable after disable-keyring-autostart.sh ran -- auto-start was not actually prevented on this runner image. See the ListActivatableNames reply above for every name still activatable. This is a hard failure, not a warning (Matt's ruling 2): the only keyring that may exist is the one scripts/ci/keyring-attempt.sh starts, and this means something else still can." >&2
  exit 1
fi
echo "✅ ${NAME} is no longer D-Bus-activatable -- auto-start is closed off. Only scripts/ci/keyring-attempt.sh's own explicit spawn can create a gnome-keyring-daemon from here on in this job."
