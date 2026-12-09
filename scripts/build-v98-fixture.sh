#!/usr/bin/env bash
# Build tests/fixtures/upgrade-from-v98.db for the v98→v99 migration smoke
# test (§41.2 and §41.7, build PR 4c-1, #553: per-run consent requests).
#
# Approach: start from the already-verified upgrade-from-v97.db fixture and
# apply EXACTLY the delta migrate_v98() applies in src-tauri/src/migrations.rs
# (the five §41.2 tables, in their v98 shape, plus
# chat_messages_local.consent_request_id), then re-stamp
# ai_settings.schema_version to '98'. Same template as every other
# build-vNN-fixture.sh (see build-v97-fixture.sh).
#
# Run from repo root: ./scripts/build-v98-fixture.sh

set -euo pipefail

SRC="tests/fixtures/upgrade-from-v97.db"
DST="tests/fixtures/upgrade-from-v98.db"

if [ ! -f "$SRC" ]; then
    echo "❌ Source fixture not found: $SRC"
    exit 1
fi

rm -f "$DST"
cp "$SRC" "$DST"
echo "✓ Copied $SRC → $DST"

# ── migrate_v98's delta: the five §41.2 tables (v98 shape) ──────────────────
sqlite3 "$DST" "
CREATE TABLE IF NOT EXISTS connections (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    slug             TEXT NOT NULL,
    kind             TEXT NOT NULL,
    url              TEXT NOT NULL,
    origin           TEXT NOT NULL,
    auth_type        TEXT NOT NULL,
    api_key_header   TEXT DEFAULT 'Authorization',
    api_key_scheme   TEXT DEFAULT 'Bearer',
    oauth_meta       TEXT,
    enabled          INTEGER NOT NULL DEFAULT 1,
    status           TEXT NOT NULL,
    jobs_may_act     INTEGER NOT NULL DEFAULT 0,
    protocol_version TEXT,
    last_error       TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at     TEXT,
    UNIQUE (name),
    UNIQUE (slug)
);

CREATE TABLE IF NOT EXISTS secrets (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    kind           TEXT NOT NULL,
    connection_id  TEXT REFERENCES connections(id),
    bound_origin   TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at   TEXT,
    UNIQUE (name)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_secrets_one_per_connection
    ON secrets(connection_id) WHERE connection_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS connection_tools (
    connection_id   TEXT NOT NULL REFERENCES connections(id),
    remote_name     TEXT NOT NULL,
    pane_name       TEXT NOT NULL,
    description     TEXT,
    input_schema    TEXT,
    label           TEXT NOT NULL,
    label_source    TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 1,
    content_hash    TEXT,
    first_seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (connection_id, remote_name),
    UNIQUE (pane_name)
);

CREATE TABLE IF NOT EXISTS connection_consent_requests (
    id                 TEXT PRIMARY KEY,
    connection_id      TEXT REFERENCES connections(id),
    job_id             TEXT NOT NULL,
    session_id         TEXT,
    origin_session_id  TEXT,
    pane_name          TEXT,
    reason             TEXT,
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at        TEXT,
    resolution         TEXT,
    UNIQUE (job_id, connection_id, reason)
);

CREATE TABLE IF NOT EXISTS connection_usage_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id  TEXT NOT NULL REFERENCES connections(id),
    pane_name      TEXT NOT NULL,
    agent_id       TEXT,
    session_id     TEXT,
    job_id         TEXT,
    outcome        TEXT NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_connection_usage_log_connection ON connection_usage_log(connection_id, created_at);
"
echo "✓ §41.2 tables created (v98 shape)"

# ── migrate_v98's delta: chat_messages_local.consent_request_id ─────────────
col="consent_request_id"
exists=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('chat_messages_local') WHERE name='$col';")
if [ "$exists" = "0" ]; then
    sqlite3 "$DST" "ALTER TABLE chat_messages_local ADD COLUMN $col TEXT REFERENCES connection_consent_requests(id);"
    echo "✓ chat_messages_local.$col added"
else
    echo "✓ chat_messages_local.$col already present (idempotent)"
fi

sqlite3 "$DST" "UPDATE ai_settings SET value = '98' WHERE key = 'schema_version';"
echo "✓ Re-stamped schema_version = 98"

# ── Verify ───────────────────────────────────────────────────────────────────
STAMPED=$(sqlite3 "$DST" "SELECT value FROM ai_settings WHERE key='schema_version'")
PROJECTS=$(sqlite3 "$DST" "SELECT COUNT(*) FROM projects")
NOTES=$(sqlite3 "$DST" "SELECT COUNT(*) FROM notes")
CONNECTIONS_TABLE_PRESENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='connections';")
# §41.2 (v99): the consent table must still have its v98 shape (no run_id)
# in a v98 fixture. The whole point of this fixture is to exercise
# migrate_v99 rebuilding it.
RUN_ID_ABSENT=$(sqlite3 "$DST" "SELECT COUNT(*) FROM pragma_table_info('connection_consent_requests') WHERE name='run_id';")

echo ""
echo "Verification:"
echo "  schema_version:       $STAMPED (expect 98)"
echo "  projects:             $PROJECTS (expect >0)"
echo "  notes:                $NOTES (expect >0)"
echo "  connections table:    $CONNECTIONS_TABLE_PRESENT (expect 1)"
echo "  consent run_id:       $RUN_ID_ABSENT (expect 0: v99's migrate_v99 must add it, not find it already there)"

if [ "$STAMPED" != "98" ] || [ "$PROJECTS" -eq 0 ] || [ "$NOTES" -eq 0 ] || [ "$CONNECTIONS_TABLE_PRESENT" != "1" ] || [ "$RUN_ID_ABSENT" != "0" ]; then
    echo "❌ Fixture verification failed"
    exit 1
fi

echo ""
echo "✓ tests/fixtures/upgrade-from-v98.db built and verified"
