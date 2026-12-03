#!/usr/bin/env bash
# =============================================================================
# disable-keyring-autostart.sh -- Matt's ruling 1 (#598 follow-up, Reed's
# audit of commit 28aa4df): after `apt-get install gnome-keyring`, NOTHING
# may bring up a gnome-keyring-daemon except scripts/ci/keyring-attempt.sh's
# own explicit spawn. "The only keyring that may exist is the one
# keyring-attempt.sh starts."
#
# Reed's audit confirmed, on a real completed ubuntu-latest run (job
# 144502643743, run 47176208701), that the gnome-keyring package's own
# install enables D-Bus service activation of org.freedesktop.secrets: a
# real `/usr/bin/gnome-keyring-daemon --start --foreground
# --components=secrets` process (PID 6207, PPID 1139) appeared mid-job --
# that argv matches, byte for byte, upstream's own activation file
# (GNOME/gnome-keyring, daemon/org.freedesktop.secrets.service.in:
# `Exec=@bindir@/gnome-keyring-daemon --start --foreground
# --components=secrets`), confirmed against the real installed package's
# /usr/share/dbus-1/services/org.freedesktop.secrets.service -- never a
# process this repo's own scripts spawn (keyring-attempt.sh only ever
# invokes `--components=secrets --daemonize --unlock`). That daemon was
# never killed by anything (no PID file tracks it, because nothing here
# started it), persisted for the rest of the job, and caused every later
# `keyring-attempt.sh start` call to correctly REFUSE (count != 0) -- the
# exact failure this whole rework exists to eliminate, just arriving by a
# path the earlier job-start-only diagnostic measured BEFORE the package
# install that creates it, and so never saw (true at job start, false
# after the install -- a point-in-time reading, not a permanent property).
#
# This script, called immediately after `apt-get install gnome-keyring` in
# every job that installs it (nothing before that point can be activated,
# so there is nothing to disable before install; waiting any longer risks
# a real activation racing in first -- see the job-start diagnostic step
# already in these workflows), removes the specific activation path, so
# that calling any method on org.freedesktop.secrets with no owner can
# never again implicitly start a daemon.
#
# Mechanism, verified against the real upstream package source and the
# real dbus-daemon(1) man page, not guessed:
#   - gnome-keyring ships
#     /usr/share/dbus-1/services/org.freedesktop.secrets.service.
#   - /usr/share/dbus-1/services is one of dbus-daemon's "standard session
#     service directories" (every `directory/dbus-1/services` for
#     XDG_DATA_DIRS, default /usr/local/share:/usr/share). Unlike the one
#     named exception ($XDG_RUNTIME_DIR/dbus-1/services), these ARE
#     monitored with inotify(7) -- dbus-daemon notices a file's removal
#     live, with no restart and no SIGHUP required.
#   - Deleting that file is therefore sufficient on its own. Scanned by
#     file CONTENT (`Name=org.freedesktop.secrets`), not by a hardcoded
#     filename, in case a future package version ever renames it; every
#     standard servicedir is scanned, not just the one path seen on this
#     runner image today.
#   - A best-effort systemd --user unit mask is also attempted, in case a
#     future runner image's gnome-keyring package additionally wires up
#     systemd user activation (Reed's original audit named
#     sockets.target.wants/graphical-session-pre.target.wants symlinks as
#     a second, never-confirmed hypothesis) -- non-fatal if systemd --user
#     isn't even running here (this job's own job-start diagnostic has
#     printed "(no matching unit)" on every real run so far, i.e. this
#     path is believed inactive on this runner image, but masking it costs
#     nothing and self-documents the attempt either way).
#
# scripts/ci/assert-keyring-autostart-disabled.sh, called immediately
# after this script in every caller, is what actually GATES the job on
# whether auto-start is really closed off -- this script is the attempt,
# that one is the proof, per Matt's ruling 2 ("a check that cannot fail is
# not a check" -- the two scripts are deliberately separate so the gate
# can never be satisfied by this script's own best-effort exit code alone).
#
# No app change, no new runtime dependency: this only removes a file the
# OS package itself installed and masks an OS-level unit, using tools
# (sudo, systemctl, dbus-send) already present/used by every caller before
# this script existed.
# =============================================================================
set -euo pipefail
trap 'echo "❌ disable-keyring-autostart.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

NAME="org.freedesktop.secrets"

echo "=== removing D-Bus service activation file(s) declaring ${NAME} ==="
removed=0
for dir in /usr/share/dbus-1/services /usr/local/share/dbus-1/services "${HOME:-/root}/.local/share/dbus-1/services"; do
  [ -d "$dir" ] || continue
  for f in "$dir"/*.service; do
    [ -f "$f" ] || continue
    if grep -q "^Name=${NAME}\$" "$f" 2>/dev/null; then
      echo "--- found: ${f} ---"
      cat "$f"
      sudo rm -f "$f"
      removed=$((removed + 1))
      echo "✅ removed ${f}"
    fi
  done
done
if [ "$removed" -eq 0 ]; then
  echo "⚠️  no D-Bus service activation file declaring ${NAME} was found under any standard servicedir (/usr/share/dbus-1/services, /usr/local/share/dbus-1/services, ~/.local/share/dbus-1/services) -- either it ships somewhere this script doesn't scan, or it's already gone. scripts/ci/assert-keyring-autostart-disabled.sh (run right after this) is the real gate on whether auto-start is actually closed off; do not treat this count alone as sufficient."
fi

echo "=== best-effort: masking systemd --user units, in case this runner image ever wires those up too ==="
if systemctl --user mask gnome-keyring-daemon.service gnome-keyring-daemon.socket 2>&1; then
  echo "✅ systemctl --user mask succeeded"
else
  echo "ℹ️  systemctl --user mask did not succeed (systemd --user may not be running on this image, or the units don't exist here) -- not fatal. The D-Bus service-file removal above is the mechanism actually confirmed active on this runner image (see Reed's audit, commit 28aa4df follow-up); this is defense in depth, not the primary fix."
fi

echo "=== forcing dbus-daemon to notice the removal immediately, rather than relying on inotify timing alone ==="
dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReloadConfig >/dev/null 2>&1 || true
echo "done."
