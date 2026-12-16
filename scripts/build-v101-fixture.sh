#!/usr/bin/env bash
# Build tests/fixtures/upgrade-from-v101.db for the v101→v102 migration smoke
# test (#900, §42.10: the Desk stamp on the chat message row).
#
# Approach: start from the already-verified upgrade-from-v100.db fixture and
# apply EXACTLY the delta migrate_v101() applies in src-tauri/src/migrations.rs
# (the four chat_fts triggers from CHAT_FTS_TRIGGERS_SQL, then one rebuild of
# chat_fts), then re-stamp ai_settings.schema_version to '101'. Same template
# as every other build-vNN-fixture.sh (see build-v100-fixture.sh).
#
# Run from repo root: ./scripts/build-v101-fixture.sh

set -euo pipefail

SRC="tests/fixtures/upgrade-from-v100.db"
DST="tests/fixtures/upgrade-from-v101.db"

if [ ! -f "$SRC" ]; then
    echo "❌ Source fixture not found: $SRC"
    exit 1
fi

rm -f "$DST"
cp "$SRC" "$DST"
echo "✓ Copied $SRC → $DST"

# ── migrate_v101's delta: the chat_fts triggers and a one-time rebuild ──────
# Same text as CHAT_FTS_TRIGGERS_SQL in src-tauri/src/migrations.rs.
sqlite3 "$DST" "
BEGIN;
DROP TRIGGER IF EXISTS chat_fts_insert;
DROP TRIGGER IF EXISTS chat_fts_delete;
DROP TRIGGER IF EXISTS chat_fts_update;
DROP TRIGGER IF EXISTS chat_fts_replace;

CREATE TRIGGER chat_fts_insert AFTER INSERT ON chat_messages_local BEGIN
    INSERT INTO chat_fts(rowid, content) VALUES (new.rowid, new.content);
END;

CREATE TRIGGER chat_fts_delete AFTER DELETE ON chat_messages_local BEGIN
    INSERT INTO chat_fts(chat_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
END;

CREATE TRIGGER chat_fts_update AFTER UPDATE OF content ON chat_messages_local BEGIN
    INSERT INTO chat_fts(chat_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
    INSERT INTO chat_fts(rowid, content) VALUES (new.rowid, new.content);
END;

CREATE TRIGGER chat_fts_replace BEFORE INSERT ON chat_messages_local
WHEN EXISTS (SELECT 1 FROM chat_messages_local WHERE id = new.id) BEGIN
    INSERT INTO chat_fts(chat_fts, rowid, content)
        SELECT 'delete', rowid, content FROM chat_messages_local WHERE id = new.id;
END;

INSERT INTO chat_fts(chat_fts) VALUES('rebuild');
COMMIT;
"
echo "✓ chat_fts triggers added and chat_fts rebuilt (v101 shape)"

sqlite3 "$DST" "UPDATE ai_settings SET value = '101' WHERE key = 'schema_version';"
echo "✓ Re-stamped schema_version = 101"

# ── Verify ───────────────────────────────────────────────────────────────────
STAMPED=$(sqlite3 "$DST" "SELECT value FROM ai_settings WHERE key='schema_version'")
PROJECTS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM projects")
NOTES=$(sqlite3 "$DST" "SELECT COUNT(*) FROM notes")
CHAT_TRIGGERS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='chat_messages_local' AND name IN ('chat_fts_insert','chat_fts_delete','chat_fts_update','chat_fts_replace');")
CHAT_ROWS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM chat_messages_local;")
INDEXED=$(sqlite3 "$DST" "SELECT COUNT(*) FROM chat_fts_docsize;")
# #900 (v102): a v101 fixture has no desk_project_id. The whole point of this
# fixture is to exercise migrate_v102 adding it, not finding it already there.
DESK_PRESENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('chat_messages_local') WHERE name = 'desk_project_id';")

echo ""
echo "Verification:"
echo "  schema_version:        $STAMPED (expect 101)"
echo "  projects:              $PROJECTS (expect >0)"
echo "  notes:                 $NOTES (expect >0)"
echo "  chat triggers:         $CHAT_TRIGGERS (expect 4)"
echo "  chat rows / indexed:   $CHAT_ROWS / $INDEXED (expect equal, >0)"
echo "  desk_project_id:       $DESK_PRESENT (expect 0: migrate_v102 must add it)"

if [ "$STAMPED" != "101" ] || [ "$PROJECTS" -eq 0 ] || [ "$NOTES" -eq 0 ] || [ "$CHAT_TRIGGERS" != "4" ] || [ "$CHAT_ROWS" -eq 0 ] || [ "$INDEXED" != "$CHAT_ROWS" ] || [ "$DESK_PRESENT" != "0" ]; then
    echo "❌ Fixture verification failed"
    exit 1
fi

echo ""
echo "✓ tests/fixtures/upgrade-from-v101.db built and verified"
