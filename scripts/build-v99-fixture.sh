#!/usr/bin/env bash
# Build tests/fixtures/upgrade-from-v99.db for the v99→v100 migration smoke
# test (#810, job receipt PR 1a: chat_messages_local.job_run_id and
# job_run_outcome).
#
# Approach: start from the already-verified upgrade-from-v98.db fixture and
# apply EXACTLY the delta migrate_v99() applies in src-tauri/src/migrations.rs
# (connection_consent_requests rebuilt with run_id, tool_name, and
# UNIQUE (run_id, connection_id, reason)), then re-stamp
# ai_settings.schema_version to '99'. Same template as every other
# build-vNN-fixture.sh (see build-v98-fixture.sh).
#
# Run from repo root: ./scripts/build-v99-fixture.sh

set -euo pipefail

SRC="tests/fixtures/upgrade-from-v98.db"
DST="tests/fixtures/upgrade-from-v99.db"

if [ ! -f "$SRC" ]; then
    echo "❌ Source fixture not found: $SRC"
    exit 1
fi

rm -f "$DST"
cp "$SRC" "$DST"
echo "✓ Copied $SRC → $DST"

# ── migrate_v99's delta: connection_consent_requests rebuilt per run ────────
# The v98 fixture holds no consent rows, so the copy step has nothing to
# carry over; the rebuilt table is what matters.
sqlite3 "$DST" "
BEGIN;
DROP TABLE IF EXISTS connection_consent_requests_v99;
CREATE TABLE connection_consent_requests_v99 (
    id                 TEXT PRIMARY KEY,
    connection_id      TEXT REFERENCES connections(id),
    job_id             TEXT NOT NULL,
    run_id             TEXT NOT NULL,
    session_id         TEXT,
    origin_session_id  TEXT,
    pane_name          TEXT,
    tool_name          TEXT,
    reason             TEXT,
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at        TEXT,
    resolution         TEXT,
    UNIQUE (run_id, connection_id, reason)
);
INSERT INTO connection_consent_requests_v99
    (id, connection_id, job_id, run_id, session_id, origin_session_id, pane_name, tool_name, reason, created_at, resolved_at, resolution)
SELECT id, connection_id, job_id, 'legacy-' || COALESCE(id, 'rowid-' || rowid), session_id, origin_session_id, pane_name, NULL, reason, created_at, resolved_at, resolution
FROM connection_consent_requests;
DROP TABLE connection_consent_requests;
ALTER TABLE connection_consent_requests_v99 RENAME TO connection_consent_requests;
COMMIT;
"
echo "✓ connection_consent_requests rebuilt (v99 shape)"

sqlite3 "$DST" "UPDATE ai_settings SET value = '99' WHERE key = 'schema_version';"
echo "✓ Re-stamped schema_version = 99"

# ── Verify ───────────────────────────────────────────────────────────────────
STAMPED=$(sqlite3 "$DST" "SELECT value FROM ai_settings WHERE key='schema_version'")
PROJECTS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM projects")
NOTES=$(sqlite3 "$DST" "SELECT COUNT(*) FROM notes")
RUN_ID_PRESENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('connection_consent_requests') WHERE name='run_id';")
# #810 (v100): the chat table must still lack the receipt columns in a v99
# fixture. The whole point of this fixture is to exercise migrate_v100
# adding them, not finding them already there.
JOB_RUN_ABSENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('chat_messages_local') WHERE name IN ('job_run_id','job_run_outcome');")

echo ""
echo "Verification:"
echo "  schema_version:        $STAMPED (expect 99)"
echo "  projects:              $PROJECTS (expect >0)"
echo "  notes:                 $NOTES (expect >0)"
echo "  consent run_id:        $RUN_ID_PRESENT (expect 1)"
echo "  chat job_run columns:  $JOB_RUN_ABSENT (expect 0: migrate_v100 must add them, not find them already there)"

if [ "$STAMPED" != "99" ] || [ "$PROJECTS" -eq 0 ] || [ "$NOTES" -eq 0 ] || [ "$RUN_ID_PRESENT" != "1" ] || [ "$JOB_RUN_ABSENT" != "0" ]; then
    echo "❌ Fixture verification failed"
    exit 1
fi

echo ""
echo "✓ tests/fixtures/upgrade-from-v99.db built and verified"
