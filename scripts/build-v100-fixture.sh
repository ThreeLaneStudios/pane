#!/usr/bin/env bash
# Build tests/fixtures/upgrade-from-v100.db for the v100→v101 migration smoke
# test (#1002, piece 2: keep the chat search index current).
#
# Approach: start from the already-verified upgrade-from-v99.db fixture and
# apply EXACTLY the delta migrate_v100() applies in src-tauri/src/migrations.rs
# (chat_messages_local.job_run_id and job_run_outcome, both nullable TEXT),
# add one made-up chat row written the way a v100 install writes it (no
# trigger keeps chat_fts current at v100, so the row is NOT in the index),
# then re-stamp ai_settings.schema_version to '100'. Same template as every
# other build-vNN-fixture.sh (see build-v99-fixture.sh).
#
# Run from repo root: ./scripts/build-v100-fixture.sh

set -euo pipefail

SRC="tests/fixtures/upgrade-from-v99.db"
DST="tests/fixtures/upgrade-from-v100.db"

if [ ! -f "$SRC" ]; then
    echo "❌ Source fixture not found: $SRC"
    exit 1
fi

rm -f "$DST"
cp "$SRC" "$DST"
echo "✓ Copied $SRC → $DST"

# ── migrate_v100's delta: two nullable TEXT columns on chat_messages_local ──
sqlite3 "$DST" "
BEGIN;
ALTER TABLE chat_messages_local ADD COLUMN job_run_id TEXT;
ALTER TABLE chat_messages_local ADD COLUMN job_run_outcome TEXT;
COMMIT;
"
echo "✓ chat_messages_local.job_run_id and job_run_outcome added (v100 shape)"

# ── One made-up message written since the last launch (#1002) ──────────────
# A v100 install has no chat_fts trigger, so this row stays out of the index
# until a rebuild. migrate_v101 must make it findable.
sqlite3 "$DST" "
INSERT INTO chat_messages_local (id, project_id, thread_id, role, content, created_at)
VALUES ('fixture-v100-unindexed', 'workspace', 'fixture-session-v100', 'user',
        'made-up fixture text marmoset4471 for the v101 index rebuild', '2026-12-14 12:00:00');
"
echo "✓ Seeded one unindexed chat row"

sqlite3 "$DST" "UPDATE ai_settings SET value = '100' WHERE key = 'schema_version';"
echo "✓ Re-stamped schema_version = 100"

# ── Verify ───────────────────────────────────────────────────────────────────
STAMPED=$(sqlite3 "$DST" "SELECT value FROM ai_settings WHERE key='schema_version'")
PROJECTS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM projects")
NOTES=$(sqlite3 "$DST" "SELECT COUNT(*) FROM notes")
JOB_RUN_PRESENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('chat_messages_local') WHERE name IN ('job_run_id','job_run_outcome');")
# #1002 (v101): a v100 fixture has no chat_fts trigger and an index that
# misses rows. The whole point of this fixture is to exercise migrate_v101
# adding the triggers and rebuilding, not finding them already there.
CHAT_TRIGGERS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='chat_messages_local';")
CHAT_ROWS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM chat_messages_local;")
INDEXED=$(sqlite3 "$DST" "SELECT COUNT(*) FROM chat_fts_docsize;")

echo ""
echo "Verification:"
echo "  schema_version:        $STAMPED (expect 100)"
echo "  projects:              $PROJECTS (expect >0)"
echo "  notes:                 $NOTES (expect >0)"
echo "  chat job_run columns:  $JOB_RUN_PRESENT (expect 2)"
echo "  chat triggers:         $CHAT_TRIGGERS (expect 0: migrate_v101 must add them)"
echo "  chat rows / indexed:   $CHAT_ROWS / $INDEXED (expect indexed < rows)"

if [ "$STAMPED" != "100" ] || [ "$PROJECTS" -eq 0 ] || [ "$NOTES" -eq 0 ] || [ "$JOB_RUN_PRESENT" != "2" ] || [ "$CHAT_TRIGGERS" != "0" ] || [ "$INDEXED" -ge "$CHAT_ROWS" ]; then
    echo "❌ Fixture verification failed"
    exit 1
fi

echo ""
echo "✓ tests/fixtures/upgrade-from-v100.db built and verified"
