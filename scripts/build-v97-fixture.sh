#!/usr/bin/env bash
# Build tests/fixtures/upgrade-from-v97.db for the v97→v98 migration smoke
# test (§41.2, build PR 1, #553 — secrets store + connections schema).
#
# Approach: start from the already-verified upgrade-from-v96.db fixture and
# apply EXACTLY the delta migrate_v97() applies in src-tauri/src/migrations.rs
# (agent_jobs.archived_at TEXT, nullable, + idx_agent_jobs_archived_at index
# — #3151 PR2/C24), then re-stamp ai_settings.schema_version to '97'. Same
# template as every other build-vNN-fixture.sh (see build-v96-fixture.sh).
#
# Run from repo root: ./scripts/build-v97-fixture.sh

set -euo pipefail

SRC="tests/fixtures/upgrade-from-v96.db"
DST="tests/fixtures/upgrade-from-v97.db"

if [ ! -f "$SRC" ]; then
    echo "❌ Source fixture not found: $SRC"
    exit 1
fi

rm -f "$DST"
cp "$SRC" "$DST"
echo "✓ Copied $SRC → $DST"

# ── migrate_v97's delta: agent_jobs.archived_at (nullable TEXT) +
#    idx_agent_jobs_archived_at index ────────────────────────────────────────
col="archived_at"
exists=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('agent_jobs') WHERE name='$col';")
if [ "$exists" = "0" ]; then
    sqlite3 "$DST" "ALTER TABLE agent_jobs ADD COLUMN $col TEXT;"
    echo "✓ agent_jobs.$col added"
else
    echo "✓ agent_jobs.$col already present (idempotent)"
fi

sqlite3 "$DST" "CREATE INDEX IF NOT EXISTS idx_agent_jobs_archived_at ON agent_jobs(archived_at);"
echo "✓ idx_agent_jobs_archived_at ensured"

sqlite3 "$DST" "UPDATE ai_settings SET value = '97' WHERE key = 'schema_version';"
echo "✓ Re-stamped schema_version = 97"

# ── Verify ───────────────────────────────────────────────────────────────────
STAMPED=$(sqlite3 "$DST" "SELECT value FROM ai_settings WHERE key='schema_version'")
PROJECTS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM projects")
NOTES=$(sqlite3 "$DST" "SELECT COUNT(*) FROM notes")
# §41.2 (v98): the five secrets-store/connections tables must NOT exist yet
# in a v97 fixture — the whole point of this fixture is to exercise
# migrate_v98 creating them.
CONNECTIONS_TABLE_ABSENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='connections';")

echo ""
echo "Verification:"
echo "  schema_version:       $STAMPED (expect 97)"
echo "  projects:             $PROJECTS (expect >0)"
echo "  notes:                $NOTES (expect >0)"
echo "  connections table:    $CONNECTIONS_TABLE_ABSENT (expect 0 — v98's migrate_v98 must create it, not find it already there)"

if [ "$STAMPED" != "97" ] || [ "$PROJECTS" -eq 0 ] || [ "$NOTES" -eq 0 ] || [ "$CONNECTIONS_TABLE_ABSENT" != "0" ]; then
    echo "❌ Fixture verification failed"
    exit 1
fi

echo ""
echo "✓ tests/fixtures/upgrade-from-v97.db built and verified"
