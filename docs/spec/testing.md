# Testing & Continuous Integration

**Last Updated:** 2026-04-19  
**Source:** Extracted from pane-architecture-spec.md  
**Sections:** §25

> **Cross-references:** See [agents.md](agents.md) §24 for agent entity tests, INVARIANTS.md for architecture rules.

---

## 25. Testing & Continuous Integration
> **Status:** BUILT (v0.17.40, 2026-03-29)
> **GitHub Issue:** #293
> **Cross-references:** §24 (Agent Entities), INVARIANTS.md, AGENTS.md QA Gate Rule

Every push to `main` and every pull request triggers an automated test pipeline via GitHub Actions. No code reaches production without passing all gates. This is not optional — it is the mechanical enforcement layer that prevents architectural regressions, especially across AI agent compaction boundaries where context is lost.

### 25.1 Philosophy

Tests serve two purposes in Pane:

1. **Correctness** — Does the code do what it should?
2. **Architectural integrity** — Does the code obey the constraints we've decided on?

Purpose #2 is unusual but critical. AI agents (Stia, etc.) lose context across compaction. Decisions made in one session get undone in the next because the agent doesn't remember why. Mechanical enforcement — tests that fail when invariants are violated — is the only reliable solution. Comments get ignored. Specs get skimmed. Tests fail loudly.

### 25.2 Test Layers

#### Layer 1: Rust Unit/Integration Tests
> **Status:** BUILT — 51 tests

Backend logic: database operations, agent management, memory pipeline, note CRUD. Run with `cargo test --lib` from `src-tauri/`.

Key test files:
- `src/ai/tests/agent_tests.rs` — 17 tests for §24 (agents as first-class entities, never in projects table)
- `src/ai/tests/mod.rs` — Memory system tests (extraction, synthesis, decay)
- Standard Tauri command tests

> **#3218 note (relocation, no behavior change):** the eleven `*_tests.rs` files that
> lived directly under `src-tauri/src/ai/` (including `agent_tests.rs` and
> `recovery_tests.rs` referenced below) moved into `src-tauri/src/ai/tests/` as a
> pure file relocation — same module content, same assertions, same coverage.
> `src-tauri/src/ai/tests.rs` (the pre-existing memory-system test file) became
> `src-tauri/src/ai/tests/mod.rs` to make room for the directory. No test was
> added, removed, or altered in behavior.

Every new backend feature or bug fix gets a test. Bug fixes are test-first: reproduce the bug in a test, then fix it.

#### Layer 2: Frontend Unit Tests
> **Status:** BUILT — 30 tests

UI service logic: note creation, task management, store behavior. Run with `npm run test` (Vitest).

Key test files:
- `src/lib/services/noteService.test.ts` — Note CRUD, selection, loading
- `src/lib/services/taskService.test.ts` — Task creation, defaults, store updates

Tests mock Tauri invoke commands to isolate frontend logic from the Rust backend. Mock setup lives in `vitest-setup.ts`.

#### Layer 3: Type Safety
> **Status:** BUILT

`svelte-check` with TypeScript strict mode across the entire frontend. Catches broken imports, wrong types, missing props. Not a test suite per se, but a gate that prevents an entire class of runtime errors.

#### Layer 4: Architecture Invariant Checks
> **Status:** BUILT

Grep-based pattern matching that enforces hard rules from `docs/INVARIANTS.md`:

1. **No "Pane System" as project** — Agents use `ai_agents` table (§24). Any code referencing `"Pane System"` as a project is a violation.
2. **No unguarded `verify_system_notes_integrity()`** — Legacy function must only run for pre-§24 databases. Unguarded calls are violations.

Legitimate legacy code paths are marked with `// legacy-ok` comments. The grep excludes these markers, comments, test files, and function definitions. New invariants can be added to both `INVARIANTS.md` and this check as architecture decisions are made.

#### Layer 5: End-to-End Tests and Journeys
> **Status:** PARTIAL — Playwright specs exist and drive the real app; journeys are specified in §25.13

Playwright specs drive the real Pane app through `tauri-plugin-playwright`. They do not run on pull requests. Journeys (§25.13) are the end-to-end layer going forward.

**Visual Smoke Check (Gate 4d).** One spec is the exception to both sentences above: `tests/e2e/c65-sidebar-overlay-visual.spec.ts` drives a real Playwright `page` against bundled WebKit (`page.setViewportSize`, `page.hover`, `expect(page).toHaveScreenshot`) — not the `tauriPage` socket-bridge fixture — and it does run on pull requests, via `.github/workflows/visual-smoke-check.yml`'s `sidebar-overlay-visual-regression` job, against six committed baselines (`c65-{narrow,medium,wide}-{rest,hover}-webkit-darwin.png`). Because it's a real browser engine rather than the socket bridge, a Playwright/WebKit version bump can shift rendered pixels with no app or CSS change involved — this is expected on any Playwright version bump, not a sign the bump itself is wrong. When that happens, the six baselines are regenerated only on a GitHub-hosted `macos-latest` runner (`npx playwright test c65-sidebar-overlay-visual.spec.ts --project=webkit --update-snapshots`) — never a local machine, which may carry a different WebKit patch level and reintroduce the same drift later — and only after an audit confirms no app change is implicated and Matt has viewed a before-and-after pair of the affected images.

### 25.3 CI Pipeline

**File:** `.github/workflows/ci.yml`
**Runner:** `macos-latest` (Tauri/Pane is macOS-native)
**Triggers:** Every push to `main`, every pull request to `main`

```
Steps (in order):
1. Checkout code
2. Install Rust (stable)
3. Cache Rust dependencies
4. Install Node 22 + pnpm
5. Install frontend dependencies
6. Rust tests (cargo test --lib)
7. Frontend tests (npm run test)
8. Svelte check (npx svelte-check)
9. Architecture integrity checks (grep-based invariant validation)
```

If any step fails, the run gets a red ❌ on GitHub. All steps must pass for a green ✅.

Rust dependency caching (`Swatinem/rust-cache@v2`) keeps CI runs under 5 minutes after the first build.

### 25.4 Pre-Build Script

**File:** `scripts/pre-build.sh`

Checks-only (#3243, PR D2): exactly four checks, each a pure check with no side effects:
- **Architecture invariants**, the same grep-based checks as CI.
- **Version parity**, fails if the current version's DMG already exists in `$HOME/Shared/Pane/builds`.
- **Spec check**, fails if staged `src/`/`src-tauri/src/` changes have no staged `docs/` update.
- **svelte-check**, fails on TypeScript/Svelte type errors.

The former `BUILD_APPROVED_BY`/`ROOT_CAUSE_CONFIRMED` gates, the gateway rebuild plus `launchctl kickstart` restart (#3121), and the auto-commit were deleted outright, not relocated or made conditional. The issue-comment check moved to a release-runbook step (`docs/release-runbook.md`, "Test builds" step 2): the tag push is now the approval point, not an env var.

This script runs locally before `scripts/build.sh` (the only sanctioned path to `tauri build`; see `docs/INVARIANTS.md`). CI runs a subset (the architecture checks) on every push.

### 25.5 INVARIANTS.md

**File:** `docs/INVARIANTS.md`

Human-readable hard constraints that must never be violated. Lives in the repo so it's version-controlled and visible to all agents. Also copied to agent workspaces so it survives compaction.

Current invariants:
- NEVER create "Pane System" as a project
- NEVER write agent data to `projects` table
- NEVER call `verify_system_notes_integrity()` when `ai_agents` table exists
- NEVER modify `ai_memory` table structure without Matt's approval
- NEVER change memory extraction/synthesis/decay as a side effect of other work

New architectural decisions that create hard constraints should be added here. The CI pipeline (§25.3) and pre-build script (§25.4) mechanically enforce them.

### 25.6 Rules for New Code

1. **Every bug fix starts with a test** that reproduces the bug. Fix the test, then ship.
2. **Every new UI flow gets a matching test** — at minimum, a Vitest test for the store/service behavior.
3. **Every new architectural constraint gets added to INVARIANTS.md** and the CI grep checks.
4. **Tests must pass before any build ships.** No exceptions. No "we'll fix the tests later."
5. **Legacy code paths get `// legacy-ok` markers** with a comment explaining why they're exempt. These markers are the only way to exclude code from invariant checks.

### 25.7 Reed Architecture Audit
> **Status:** BUILT (process, not automated)
> **Template:** `docs/reed-architecture-audit.md`
> **Audits saved to:** `docs/audits/`

Before any build touching core systems (agent architecture, memory pipeline, sync, onboarding), spawn Reed (researcher agent) to review:
1. Relevant spec sections
2. INVARIANTS.md
3. The proposed change

Reed outputs PASS / FAIL / WARN with specific spec references. This catches semantic violations that grep patterns can't — e.g., a change that technically doesn't mention "Pane System" but creates equivalent behavior through a different path.

Not automated in CI (requires AI inference). Run manually as part of the build review process.

### 25.8 Database Migration Tests
> **Status:** NOT BUILT — Required before v1.0 release
> **Priority:** High — data corruption on upgrade is catastrophic for paying customers

Test every migration path:
- **Fresh install** — empty DB → latest schema. All tables, indices, defaults correct.
- **Sequential upgrade** — v1.0 → v1.1 → v1.2. Each migration applies cleanly.
- **Skip upgrade** — v1.0 → v1.3 (user skips versions). All intermediate migrations apply.
- **Data preservation** — seed a DB with notes, tasks, memories, agents, chat history. Run migration. Verify all data survives with correct values.
- **Rollback safety** — if a migration fails mid-way, DB is not left in a corrupted state.

Implementation: Rust integration tests with pre-seeded SQLite databases for each version. Run in CI alongside existing tests.

### 25.9 Memory Pipeline End-to-End Tests
> **Status:** NOT BUILT — Required before v1.0 release
> **Priority:** High — memory is Pane's core differentiator

Test the full pipeline from chat message to searchable memory:
1. **Extraction** — Send a chat message containing a fact → verify `ai_memory` row created with correct category, source_message_id dedup
2. **Synthesis** — Trigger synthesis after N messages → verify prose Memory note written to correct project
3. **Flat file write-back** — After synthesis, verify `.pane/system/{agent}/Memory.md` updated on disk
4. **Search** — After extraction, verify `search_memory` returns the fact via FTS
5. **Decay** — Create a memory with old timestamp → run decay → verify soft-deleted based on category rules (§5.6)
6. **Content loss guard** — Verify synthesis rewrite >50% is blocked (v11.28.23 guard)

Current unit tests cover individual pieces. This tests the full chain. A broken handoff between steps (e.g., extraction works but synthesis silently skips) would go undetected without E2E coverage.

### 25.10 Sync Conflict Tests
> **Status:** NOT BUILT — Required before multi-device sync ships as a feature
> **Priority:** Medium — required if sync is a launch feature, deferrable if "coming soon"

Test cr-sqlite CRDT conflict resolution:
1. **Concurrent note edits** — Two devices edit same note offline → sync → verify merge (both changes preserved or last-write-wins as designed)
2. **Agent + user collision** — AI writes to daily log while user edits same note → verify no data loss
3. **Delete + edit conflict** — Device A deletes a note, Device B edits it → sync → verify correct resolution
4. **Tag conflicts** — Both devices add different tags to same note → sync → verify union merge (§24.7 pattern)
5. **Agent data sync** — `ai_agents` table changes on one device → verify propagation
6. **Egress regression** — Verify `pull_from_queue` with device_id filter doesn't re-download full changeset history (v11.28.69 fix)

### 25.11 Performance Benchmarks
> **Status:** NOT BUILT — Not required for v1.0, important at scale
> **Priority:** Low — build when user base exceeds ~100 or performance complaints arise

Baseline measurements to track regressions:
- **DB query times** — note list, task list, memory search (target: <50ms for 10K notes)
- **FTS search latency** — full-text search across notes + memory + chat (target: <100ms)
- **Memory extraction speed** — time from chat message to `ai_memory` row (target: <2s)
- **Sync round-trip** — time from local change to remote device receipt
- **App launch time** — cold start to interactive UI (target: <3s)
- **Semantic search** — embedding generation + similarity query (target: <500ms)

Implementation: Criterion benchmarks for Rust, tracked in CI with regression alerts.

### 25.12 Integration & Destructive Tests
> **Status:** NOT BUILT
> **Priority:** High — Required for v1.0 release
> **Cross-references:** §24.0 (startup sequence), §24.1 (integrity check), §5.6 (daily logs), §5.3 (storage model)
> **GitHub Issue:** #271

These tests verify Pane's disaster recovery and self-healing capabilities. They run on every push alongside unit tests (Linux, no macOS required) and validate that data can be reconstituted from flat files after catastrophic DB loss, and that the integrity check (`verify_agents_integrity()`) correctly heals missing or damaged system files.

**Location:** `src-tauri/src/ai/tests/recovery_tests.rs` (included via `#[cfg(test)] mod recovery_tests;` in `src-tauri/src/ai/tests/mod.rs`, moved from `src-tauri/src/ai/` directly in #3218)

**Test Pattern:** Each test creates a temporary directory simulating `~/Pane/.pane/`, sets up the scenario (populate DB + flat files), then destroys part of it and verifies recovery. Tests use in-memory SQLite databases for speed and isolation.

---

#### Test 1: DB Wipe → Agent Reconstitution
**Function being tested:** `verify_agents_integrity()` (§24.1)

**Setup:**
1. Create temp directory with `.pane/system/Brit Freed/` structure
2. Write `SOUL.md` (with sample personality content) and `MEMORY.md` (with sample memories) to disk
3. Create in-memory SQLite database with full schema (from migrations)
4. Insert agent record into `ai_agents` table:
   - `name = "Brit Freed"`
   - `workspace_path = "Brit Freed"`
   - `is_main = 1`
   - `is_active = 1`

**Destructive Action:**
1. Drop `ai_agents` table: `DROP TABLE ai_agents;`
2. Recreate table with empty schema
3. Run `verify_agents_integrity(conn)`

**Verification (PASS criteria):**
- [ ] Agent record exists in `ai_agents` table with correct name
- [ ] `workspace_path = "Brit Freed"` (matches folder name)
- [ ] `is_main = 1` (main flag restored correctly — agent has `logs/` directory)
- [ ] `is_active = 1` (agent is active by default)
- [ ] `source = 'filesystem'` (indicates reconstitution from disk)

**What this tests:** The ability to rebuild the agent registry from flat files after total DB loss. Critical for disaster recovery.

---

#### Test 2: DB Wipe → Daily Log Reconstitution
**Function being tested:** `verify_agents_integrity()` (§24.1), daily log import logic

**Setup:**
1. Create temp directory with `.pane/system/Brit Freed/logs/` structure
2. Write two daily log files:
   - `logs/2026-03-28.md` (200 words of sample log content)
   - `logs/2026-03-29.md` (150 words of sample log content)
3. Create in-memory database with agent record
4. Populate `notes` table with records for both logs (correct `agent_id`, `note_type='daily'`, `file_path`)

**Destructive Action:**
1. Delete all records from `notes` table: `DELETE FROM notes;`
2. Run `verify_agents_integrity(conn)`

**Verification (PASS criteria):**
- [ ] Two records exist in `notes` table with `note_type = 'daily'`
- [ ] `file_path` matches flat file location: `.pane/system/Brit Freed/logs/2026-03-28.md` and `.../2026-03-29.md`
- [ ] `agent_id` correctly references the Brit Freed agent
- [ ] `content_preview` populated with first 280 chars of file content
- [ ] `created_at` matches file modification date (or defaults to "now" if unavailable)

**What this tests:** Daily logs can be rebuilt from flat files after notes table corruption. Ensures no loss of agent memory across restarts.

---

#### Test 3: Self-Healing → Missing System File
**Function being tested:** `verify_agents_integrity()` (§24.1), file creation logic

**Setup:**
1. Create temp directory with `.pane/system/Brit Freed/` structure
2. Write `SOUL.md` and `MEMORY.md` to disk
3. Create database with agent record
4. Verify both files exist on disk

**Destructive Action:**
1. Delete `SOUL.md` from disk: `fs::remove_file(soul_path)`
2. Run `verify_agents_integrity(conn)`

**Verification (PASS criteria):**
- [ ] `SOUL.md` file recreated at `.pane/system/Brit Freed/SOUL.md`
- [ ] File contains default placeholder content: `# SOUL.md\n\n**Agent:** Brit Freed\n\n*(This file was auto-created by integrity check...)*`
- [ ] File is readable and not corrupted (attempt to read and parse)

**Stretch goal (if DB stores soul content):** If agent record has `soul_content` column populated, verify file is recreated from DB content instead of default placeholder.

**What this tests:** Missing system files are auto-healed on startup. Prevents app crashes from accidental file deletion or sync conflicts that leave gaps.

---

#### Test 4: Config Persistence Across DB Reconnect
**Function being tested:** `ai_settings` table persistence (§24.x AI configuration storage)

**Setup:**
1. Create in-memory database with `ai_settings` table:
   ```sql
   CREATE TABLE ai_settings (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL
   );
   ```
2. Insert three config values:
   - `('provider', 'openclaw')`
   - `('endpoint', 'http://localhost:8000')`
   - `('api_key', 'test-key-12345')`

**Destructive Action:**
1. Close the database connection: `drop(conn);`
2. Reopen connection to same in-memory database (use named in-memory: `file::memory:?cache=shared`)
3. Query all settings: `SELECT key, value FROM ai_settings;`

**Verification (PASS criteria):**
- [ ] All three key-value pairs returned correctly
- [ ] Values match exactly (no truncation, encoding issues, or data loss)
- [ ] Query succeeds without errors

**What this tests:** AI configuration survives app restarts and doesn't silently revert to defaults. Addresses bug #287 (Test Gateway doesn't persist).

---

#### Test 5: No Bad Folder Structures
**Function being tested:** `verify_agents_integrity()` (§24.1), folder cleanup logic

**Setup:**
1. Create temp directory with `.pane/system/` structure
2. Create valid agent: `Brit Freed/` with SOUL.md + MEMORY.md + logs/
3. Create BAD structures that should NOT exist:
   - `.pane/system/Main Agent/` (legacy naming, §24 violation)
   - `.pane/tasks/` (legacy folder from pre-§24 architecture)
4. Create database with agent record for Brit Freed
5. Insert BAD record into `projects` table: `('pane-system', 'Pane System', is_system=1)` — agents should NEVER be in projects table per §24

**Destructive Action:**
1. Run `verify_agents_integrity(conn)`

**Verification (PASS criteria):**
- [ ] `.pane/system/Main Agent/` folder **does not exist** after cleanup
- [ ] `.pane/tasks/` folder **does not exist** after cleanup (Bug #288 fix)
- [ ] No record in `projects` table with `name = 'Pane System'`
- [ ] No record in `ai_agents` table has `project_id` column (this column shouldn't even exist per §24.2 schema)
- [ ] `Brit Freed/` folder still exists and is intact

**What this tests:** Legacy architecture violations are cleaned up on startup. Prevents regressions where old code paths recreate deprecated structures.

---

#### Coverage Gaps (Explicitly Out of Scope)

These integration tests focus on **unit-testable recovery scenarios**. The following are explicitly NOT covered here and are addressed elsewhere:

1. **Full app launch → Manual QA / Quinn E2E (#302)**
   - Integration tests verify backend logic in isolation
   - Full Tauri app launch with UI requires Playwright E2E tests (Quinn's domain)
   - Rationale: Pane is macOS-native; CI runs Linux. Headed browser tests are expensive.

2. **Gateway sync round-trip → Infrastructure testing, can't mock meaningfully**
   - Sync logic requires real OpenClaw Gateway + network connectivity
   - Integration tests can verify DB egress queue population, but not full round-trip
   - Rationale: Too many external dependencies for CI; manual testing before releases

3. **Network behavior → Manual testing before releases**
   - HTTP connectivity, DNS resolution, network edge cases
   - Rationale: Requires real network infrastructure, not simulatable in CI

4. **Concurrent writes → Edge case, future hardening**
   - Race conditions from simultaneous UI + AI writes
   - Rationale: Requires multi-threaded test harness, low priority until multi-device sync ships

5. **macOS-specific behavior → Only testable on macOS runners (cost prohibitive for CI)**
   - File system case-sensitivity differences (APFS vs ext4)
   - macOS security prompts, keychain integration
   - Rationale: GitHub macOS runners are 10x cost of Linux; use for builds, not tests

6. **Onboarding UI flows → Quinn's Playwright E2E tests (#302)**
   - First-run experience, settings panels, user interactions
   - Rationale: UI testing is E2E domain; integration tests focus on backend/recovery logic

---

#### Implementation Checklist

When implementing `src-tauri/src/ai/tests/recovery_tests.rs`:

- [ ] Use `tempfile::TempDir` for isolated test directories (same pattern as `agent_tests.rs`)
- [ ] Use `Connection::open_in_memory()` for SQLite (fast, no disk I/O)
- [ ] Use named in-memory DB (`file::memory:?cache=shared`) for Test 4 (persistence across connections)
- [ ] Create helper function `setup_recovery_test_env() -> (TempDir, Connection)` to reduce boilerplate
- [ ] Seed DB with full schema from migrations (copy from `agent_tests.rs::setup_agent_db()`)
- [ ] Write sample flat files with realistic content (don't use empty files — test content extraction)
- [ ] Each test should be `#[test]` annotated and run independently (no shared state)
- [ ] Use descriptive test names: `test_db_wipe_agent_reconstitution`, `test_daily_log_reconstitution`, etc.
- [ ] Add to CI pipeline in `.github/workflows/ci.yml` (runs automatically with `cargo test`)

---

### 25.13 Journeys
> **Status:** BUILT — journeys run in CI, generate docs pages, and publish a pull request to `paneapp-ai` on a public release tag or manual dispatch (`.github/workflows/journeys.yml`). The prod-safety gate (binary-symbol/env-var scan, catalog slot G9, `scripts/check-no-test-hooks-in-binary.sh`) is built and wired into every release-build pipeline (see "Shipped-build safety" below). The bump-PR trigger is now wired into `journeys.yml` too (`classify-bump`/`bump-journeys` jobs) — see "When journeys run" below. This closes #470's canonical order.
> **GitHub Issue:** #470
> **Cross-references:** §25.2 Layer 5, `e2e/`, `release-publish.yml`

A journey is a script that clicks through the real Pane app, one how-to at a time (for example, "Create an agent"). Each journey has two outputs from the same script:

1. **A test** — every step either works or fails.
2. **A docs page** — one screenshot and one caption per step, published to paneapp.ai/docs.

Because the docs page is generated from a script that must pass, a page cannot describe a flow that no longer works.

#### Tool

Journeys use the Playwright bridge already in the repo (`tauri-plugin-playwright` with `@srsholmes/tauri-playwright`). It drives the real app and already exposes `screenshot()`. Switching tools would add a new dependency and a second debug-only plugin for no gain. If screenshots fail against the app, the fallback is upgrading the client, not changing tools.

#### Where journeys run

- GitHub-hosted Linux runners, under a virtual display.
- Against the test fixture only (`PANE_TEST_ROOT`, `PANE_TEST_DB`, `PANE_TEST_MODE`): a throwaway Pane folder, never real user data.
- Against a mock Ollama endpoint. No real model calls, no tokens, no provider keys.

Nothing at run time depends on an AI model or a scheduled job.

#### When journeys run

| Trigger | What it does |
| --- | --- |
| Bump PR | Runs every journey as a test and posts a pass or fail list, before Matt's live test — report only, permanently: a failed journey never blocks the bump. Posted to both the bump PR (a comment, the record) and Discord (the message Matt actually reads), every time. All passed: one line, `All N journeys passed.` Any failed: one line per failed journey naming the step that failed, with that step's screenshot attached to the Discord message (not the PR comment — a PR comment can't carry an inline image without hosting it); passing journeys are not listed individually when there's a failure. On a pass, no screenshots are kept. On a failure, only the failing step's screenshot is kept, uploaded as a build artifact alongside the Discord attachment — not the whole journey's screenshot set. The Discord post itself runs in its own job (`notify-bump-discord`, separate from the journey-running job above it): an unconfigured webhook secret or a real delivery failure (checked by HTTP status, not just that the request was sent) fails that step/job loudly and appends one named line, "Discord delivery failed", to the SAME bump-PR comment — but never the journey-running job itself, so report-only is unaffected. |
| Public release tag (`vX.Y.Z`) | Runs every journey once against the released build, saves the screenshots, and rebuilds the docs pages. |
| A pull request that changes the app, the journey harness, or anything not on the skip list below | `e2e-linux.yml` always starts on a pull request (no `paths` filter). Its `classify` job runs `scripts/ci/journeys-needed.sh` over the changed files, and `smoke` runs every journey only when that says so. The harness is `e2e/**`, `scripts/ci/**`, and `e2e-linux.yml` itself. A pull request that changes none of the skip list (docs, root documents, `.github/**`, `scripts/**` outside `scripts/ci/`, and `src-gateway/**`) runs the journeys; so does any path nobody has classified, including `recipes/`, `clawhub/`, `tools/`, and `tests/`. A pull request that only changes those skip-list paths, an exact bump pull request (`bump-journeys` already covers it, report-only), and a Dependabot pull request do not run them. If the list of changed files cannot be read, the journeys run. See rule 36. |
| Manual (`workflow_dispatch`) | Runs on demand. Can also rebuild docs and open the cross-repo pull request, same as a release tag — Brit's PAT lacks `actions:write`, so only someone who holds it (e.g. Matt) can fire this, letting the first page ship without waiting for a release. |

A journey broken by an app change is caught on that pull request, not at the next bump. Dev prereleases do not rebuild the docs.

#### Rules for writing a journey

1. **One journey per how-to.** Name it for what the user is trying to do.
2. **Every step has an action, a caption, and a screenshot.** Captions live in the journey file, next to the step they describe.
3. **Captions are written for the end user**, in plain language. Matt approved the captions of the first journey, "Create an agent" (`e2e/journeys/create-an-agent.journey.ts`) — that journey is the reference for voice. For every journey after it, whoever writes the journey writes its captions: one or two plain sentences per step, saying what the user does and what happens, matching that reference. **Each step also has a short title**, hand-written the same way — a few words, not a sentence, used as that step's heading on the generated docs page.
4. **Select elements by `data-testid`.** Adding one to a core-behavioral file (for example `Onboarding.svelte` or `Settings.svelte`) needs a spec touch, as any change to those files does.
5. **Paid providers are captured up to the setup screens only.** A journey never needs a real key.
6. **A PR that changes a covered flow updates its journey in the same PR.**
7. **A journey starts from Home and shows how to reach the feature.** Not from the middle of a flow — the first step's action is the click path a real reader would take to get there.
8. **Each screenshot is taken after its action, so the result is visible.** A step with no way to check that is a step that shouldn't exist yet. The runner waits for the screen to be visually stable before every screenshot: all running animations and transitions have finished, and two consecutive captures are identical. CI disables GTK cursor blinking once, before any Pane process launches — general across every journey and every field kind, no step opts in or out — so the on-screen caret renders steady rather than flickering; Matt accepted a visible-but-steady caret over chasing full invisibility again by touching the app. Steps do not write their own timing, paint, or caret checks.
9. **A journey ends on the outcome its title promises.** If the real destination differs from what the title implies, the journey captures the real one — it does not stop early to avoid saying so.
10. **A fork in a flow becomes its own journey, linked from that step.** A journey follows one path start to finish; it does not branch mid-script to cover a second outcome.
11. **The runner derives each step's frame; no step names one.** Before a step's screenshot, the runner collects the real bounding box of every element that step's `action` clicked, filled, focused, or waited for, and every element its `check` asserted present — an element a check asserts *absent* contributes nothing, there's nothing to contain. The frame counts only what a reader could actually see at the instant the screenshot is taken: an element an `action` touched that is gone, zero-size, **or covered by another layer at its own centre point** (a dialog that opened on top of the button that opened it, for example) also contributes nothing — that's routine occlusion, not a reason to stretch the frame out to include something no longer on top. It finds the smallest panel, dialog, or window that contains all of them, pads it, and crops there. A step whose elements span the whole screen derives the whole screen — that's not a special case, it falls out of the same walk. `JourneyStep` carries no `crop` field and no `'full-window'` literal. A dialog's `role="dialog" aria-modal="true"` marking goes on its visible container — the thing a reader actually sees as "the dialog" — never on a full-bleed backdrop around it; that convention is what lets the runner's walk land on the tight card instead of the whole screen.

**Applied again, #470 notifications journey:** `NotificationPanel.svelte`'s `.nt-pop` panel root carried `role="dialog"` with no `aria-modal` — the sixth instance of this exact gap fixed under this convention (after `NewSessionSheet.svelte`, `ScheduledPanel.svelte`'s New job dialog, and others). Same one-attribute fix (`aria-modal="true"`, next to the existing `role="dialog"` and `aria-label`), nothing else in that file changed — without it, any step touching the open bell panel would have derived the full `.app` window as its frame instead of the tight panel.

12. **The runner fails the run if any clicked or checked element falls outside its step's derived frame**, padding included — measured against the actual produced crop, not assumed from the selection step. The same "covered at its own centre point" test from rule 11 applies again here, identically, so an element correctly dropped from the frame is never then re-flagged as falling outside it. A `check`'s element is held to a stricter standard than an action's: if a `check` resolves to a real, on-screen element that turns out to be covered by another layer, the run fails — naming the step and the element, with a message telling the author to target the element a reader would actually see — rather than being silently dropped the way an action's occluded element is. The asymmetry is deliberate: an action's element going out of view afterward is normal; a check resolving to something a reader can't see is an authoring bug, and failing loudly is how it gets caught instead of shipping a caption whose claim nothing actually proves. A step whose own elements need a wide frame gets a wide frame; the docs page scales it down. Native pixel width is logged for visibility, not enforced as a pass/fail gate. **Known limit:** this is a paint-order test (is another layer stacked on top at that point), not a clipping test — an element scrolled out of view by its own ancestor's `overflow: hidden` is not caught by it.
13. **Journeys do not depend on each other, or on the order they run in.** Each one starts from the same seeded state — a fresh app, freshly seeded, every time. A journey never relies on anything a different journey left behind, and a retried journey never relies on anything a failed attempt at itself left behind either; if a journey needs something in place before it starts, that something comes from the seeded fixture, not from another journey having run first.
14. **`fill` works on any text field — input, textarea, or contenteditable — in the runner, never in a journey.** A journey calls `fill` the same way regardless of which kind of field it targets (`e2e/journeys/_fill.ts`, covered by its own self-test, `_fill.test.ts`).
15. **Two consecutive steps with identical images fail the run.** After each step's screenshot is written, the runner compares it (whole-file MD5) against the step immediately before it; a match fails the run with a message naming both steps (`e2e/journeys/_consecutive_images.ts`, covered by its own self-test, `_consecutive_images.test.ts`). A journey never opts into this — same posture as rule 14's `fill` and the general "image loaded" check (§25.13's `isVisible` generalization, `e2e/journeys/_image.ts`): the runner enforces it, journeys stay ignorant of the mechanism. This is the regression guard for the defect that produced `generate-an-image.journey.ts`'s original steps 7/8 — a step's wait resolved on a signal true before the state it claimed to show actually existed, so two different steps' screenshots captured the exact same already-finished frame.
16. **A journey declares what it needs beyond the base seed by capability name, never by journey name — and the runner fails fast, by name, when a declared requirement didn't come true.** `e2e/journeys/seed-requirements.json` is the single, plain-data source of truth (`{ "journey-name": ["capability-token", ...] }`), read by all three runtimes that need it: `scripts/ci/run-journeys-isolated.sh` (bash) resolves a journey's own name to its capability list and passes the list to the seed step across the process boundary as `PANE_JOURNEY_SEED_REQUIREMENTS` — a plain, comma-separated env var, capability tokens only; `seed_journey_fixture.rs` (Rust) reads that env var and dispatches each token through its own small table (`KNOWN_SEED_CAPABILITIES`) — it never learns which journey, if any, is running, only what was requested. The base seed (Scout/Juno) is unconditional; a capability-gated seed step (today, only Lumen/`openrouter-connected`, needed solely by `generate-an-image`) runs ONLY for a journey that declared it. A capability token the seed doesn't recognise fails the seed immediately, by name (`validate_capability_known`, covered by its own self-test both directions in `seed_journey_fixture.rs`) — never silently ignored, never treated as "nothing requested." A journey name in `seed-requirements.json` with no matching `e2e/journeys/<name>.journey.ts` file fails the whole run, by name, before any journey starts (`validate-seed-requirements.ts`, run once at the top of `run-journeys-isolated.sh`; pure logic in `_seed_requirements.ts`, covered by its own self-test both directions, `_seed_requirements.test.ts`). The seed step writes one outcome per REQUESTED capability (`"ok"`, or `"error"` with the real reason) to `seed-manifest.json` under `PANE_TEST_ROOT` — the cross-process signal `_runner.ts`'s pre-flight check (`runJourney`, before a single step runs) reads back: a journey whose declared requirement isn't recorded `ok` fails immediately, naming the journey, the capability, and the real reason, instead of discovering the same gap indirectly several steps later through an unrelated selector timeout. A journey with no declared requirement never reads any of this — fully inert for the other six journeys today.
17. **The seed re-asserts the Secret Service unlock immediately before each keychain-writing seed call.** Traced cause (run `46526241789`, commit `6a3c8496`): one `gnome-keyring-daemon --unlock` at job start, reused across up to 9 independent short-lived seed processes in the same job (one per journey, plus one for the job's own smoke-test seed call, which runs once before the per-journey loop even starts) — the daemon's own unlocked state, once lost mid-job (a dismissed Secret Service prompt, no GUI/polkit agent available headless to ever complete one), never recovers on its own, because nothing re-asserted it; the first failure took down every later keychain write in that same job, including journeys with no OpenRouter dependency at all. `run-journeys-isolated.sh` re-sends the unlock immediately before the one seed call that might write to the keychain, scoped to journeys that declared a capability requiring it (rule 16) — a documented no-op against an already-unlocked collection, safe to run even when nothing is wrong.

    **Correction (#595, 2026-12-03):** the re-unlock this rule describes originally called a bare `echo 'foobar' | gnome-keyring-daemon --unlock`. Reed's audit (`docs/audits/2026-12-03-scope-595-keyring-locked-collection.md`) traced that primitive itself as broken: with neither `--replace` nor `-C`, `gnome-keyring-daemon --unlock` has no documented path back to an already-running daemon — each re-run just started a second daemon process. A real failing run showed both attempts re-unlocking (the code ran) and the write still failing, 4.79 seconds apart, with exactly 3 orphaned `gnome-keyring-daemon` processes at teardown matching 3 such invocations. The re-unlock now calls the one shared `scripts/ci/keyring-unlock.sh` (rule 24), which talks to the already-running daemon directly over the Secret Service D-Bus API instead of spawning another — the retired `keyring-unlock-proof` job's "proven with numbers" 40-attempt loop this paragraph used to cite never launched the Pane app and could not see this failure class at all (rule 24 replaces it with a deterministic proof instead).

    **Correction (#598 rework, 2026-12-03):** the previous correction's own fix — a direct Secret Service `Unlock()` RPC against whichever daemon the job-start bootstrap already started — turned out itself incomplete: a real completed CI run returned an empty `unlocked` array and a non-null Prompt object path. `Unlock()` carries no password argument, so it only succeeds silently when the daemon answering it already has a cached secret; a second daemon (this repo's own, or possibly D-Bus service activation of `org.freedesktop.secrets` — unconfirmed, see rule 24's own correction below) has none, and degrades straight to a Prompt, which headless CI cannot answer. `scripts/ci/keyring-unlock.sh` is retired. Each journey attempt that needs a credential now gets its own fresh `gnome-keyring-daemon`, created-and-unlocked atomically (`--unlock` run when no daemon exists yet is the one documented non-interactive case of that flag), killed, and reap-confirmed before the next attempt starts — via the new `scripts/ci/keyring-attempt.sh start`/`stop`, scoped tightly around the one seed call that might write a credential, not the whole attempt. No job-level bootstrap exists anymore (dropped entirely, not reworked, in `e2e-linux.yml`'s `smoke` job and both of `journeys.yml`'s jobs) — nothing outside the per-attempt loop ever needed Secret Service. `keyring-attempt.sh start` also runs Matt's pre-flight check (the Secret Service bus name is owned by the daemon this call just started, and its collection is unlocked) before returning, which would have caught the Prompt degradation above immediately, named, instead of three audit rounds later. See `docs/audits/2026-12-03-scope-598-prompt-free-keyring.md`, the authority on this mechanism.
18. **A step that forks to more than one sibling journey lists each sibling as its own entry — resolved independently.** `JourneyStep`/`ManifestStep.fork` (rule 10's mechanism) is `JourneyFork[]`, not a single optional link — the array exists for exactly the case `create-an-agent`'s `'agent-created'` step is the first to hit: one step linking onward to more than one next journey (`answer-a-few-questions` and, once it ships, `upload-documents`). The generator (`e2e/docs-template/generate.ts`, `known-journeys.ts`) resolves each array entry against every journey that produced a `manifest.json` in the SAME RUN — not only the one page it happens to be rendering at that moment — so a fork to a journey whose own run already succeeded is never shown as "(coming soon)" just because its page hadn't been generated yet when the fork's own page was. One sibling can still read "(coming soon)" while another renders a real link, in the same run, if only one of the two sibling journeys actually produced a manifest this time.

19. **A journey attaches a file through one general runner primitive, never through app state — and that primitive proves it live before any journey depends on it.** `e2e/journeys/_file_attach.ts`'s `attachFilesViaDrop` builds real `File` objects from real bytes and dispatches a genuine `drop` event at the real drop-zone element, so the app's own, unmodified handler reads them exactly as a user's drag-drop would — the same bar rule 3's reference journey and #547's generated image already hold every artefact to. `attachFilesViaInput` is the fallback, used only when the drop route doesn't reach the handler on the real webview: it sets the hidden file input's `.files` and fires a real `change` event — the app's OTHER real attachment path, not app state either. Neither function calls a component's own state or a Tauri command directly; if neither route reaches the app's real handler, that is reported as a gap, never worked around with a behavior that exists only for tests — a `data-testid` is a label, a test switch is behavior, and only the first is allowed. A pure-fixture self-test (`_file_attach.test.ts`, jsdom) is not sufficient proof on its own — jsdom has never implemented `DataTransfer`/`DragEvent`, so the most it can prove is that the primitive's own generated script builds the right `File` objects and fires the right event; it cannot prove the real webview's handler actually reads them. The proof that matters runs in CI against the real app: `e2e/tests/file-attach.smoke.spec.ts` (picked up by the existing `--project=smoke` step, reached by rule 7's "starts from Home" path into the agent-create overlay) drives the real drop zone and the real hidden input and asserts the real effect — a file chip appears, the Save button enables — waiting on that real content, never on timing (rule 8). `upload-documents.journey.ts` (rule 10's second fork from `create-an-agent`'s `'agent-created'` step) is the first journey that depends on this primitive; the smoke test is what earns that trust before the journey does, not the journey's own first green run.
20. **The "Run every journey" step records the script's result and continues — it never lets a non-zero script exit silently kill the step before it reaches its own `exit 0`, and nothing in the same job is allowed to skip it (or the steps after it) just because an EARLIER, unrelated step failed.** `bash scripts/ci/run-journeys-isolated.sh`'s own exit code is informational by design (rule 13's per-journey retry loop sets it; one failed journey after retries makes it non-zero even when every other journey passed) — but GitHub Actions' default shell for `run:` steps is `bash --noprofile --norc -eo pipefail {0}`, which aborts the step's script on the FIRST non-zero command. A bare `bash scripts/ci/run-journeys-isolated.sh` followed by `code=$?` on the next line never reaches that line, or the step's own `exit 0` after it, once the script itself returns non-zero — Reed traced this exact `set -e`-vs-`exit 0` masking on #572, and it is the confirmed direct cause of a bump-time run (`46703864906`, rule 21 below) silently never reaching docs generation or the bump-time report. The fix is `bash scripts/ci/run-journeys-isolated.sh || code=$?` — catching the exit code with a shell-level `||` on the SAME line, so `set -e` never triggers on it. This is not `continue-on-error:` on the step: that GitHub Actions key only controls whether the *job* continues past a *failed step*; it does not let *later lines in that step's own script* run after an earlier line fails under `set -e`, so it could not get this step to its own `exit 0` either. Applies everywhere this step's shape appears (`journeys.yml`'s `publish` and `bump-journeys` jobs, `e2e-linux.yml`'s `smoke` job) — a pattern fixed in one caller and not grepped for in the others is how this kind of bug survives a first fix.

    A second, distinct mechanism governs the SAME outcome one layer up, traced on run `46939039887`: a step with no `if:` at all defaults to `if: success()` ( "every previous step in this job succeeded"), which GitHub Actions evaluates regardless of whether the FAILING earlier step has anything to do with this one. In `e2e-linux.yml`'s `smoke` job, "Run smoke e2e test" (an unrelated Playwright check, not a journey) failing meant "Stop Pane," "Run every journey," and "Generate docs page" were all silently skipped — the exact downstream cascade this rule exists to eliminate, just reached from a different direction than the `set -e` masking above. None of those three steps actually depends on the smoke test's own pass/fail (Pane must be torn down either way; every journey gets its own fresh process from state the smoke test never touches), so all three now carry `if: always()`. "Record and continue, result still visible downstream" has to hold at both layers — the step's own shell (the `|| code=$?` fix above) AND the job's step-skip semantics (`if: always()`) — fixing only one leaves the other free to reproduce the identical symptom. This is the same `if: always()` mechanism rule 21 below already relies on for `bump-journeys`' Collect/Comment steps, not a second, different fix invented for this job.

    **Correction (PR 594 fix 3, Reed's audit, 2026-12-02):** the paragraph above, and the opening sentence of this rule, described record-and-continue as something that already "applies everywhere this step's shape appears" — true of the step's own shell/skip mechanics, but it read as though the three jobs that shape appears in were therefore equivalent in what happens with the recorded result, and they were not. `journeys.yml`'s `bump-journeys` job pairs this shape with its own "Collect per-journey pass/fail" step, which reads every journey's manifest.json and reports accordingly — but that job is deliberately report-only and never gates a merge (Matt's ruling; it posts to a bump PR, it is not a `pull_request`-triggered check on an ordinary PR). `e2e-linux.yml`'s `smoke` job is the one place in the repo meant to gate an ordinary PR on journey results (this workflow's own header: a PR "can prove itself green (or honestly red) before merge") — but, until this fix, it had nothing downstream reading any journey's manifest.json except "Generate docs page," which reads `create-an-agent`'s alone, for docs generation, not as a gate. That left `smoke` going green on a failing `notifications` (or any of the other eight non-`create-an-agent` journeys) with no step anywhere converting the recorded failure into the job's own exit status. Record-and-continue at the step level (this rule) is necessary but was never sufficient on its own; a job that is supposed to gate still needs an explicit step reading every journey's result and failing the job when one is missing. `smoke` now has one ("Gate on every journey's own result," the job's last step, `if: always()` so it still runs — and still counts every earlier failure — even when something upstream also failed): the same manifest.json/failure.json read `bump-journeys`' own Collect step already does, but acted on with `exit 1` rather than only reported, because this job's result is a merge gate and that one's is not.

    **Why #590 round 2's own "if:-cascade" proof (piece (e), `tmp-proof-if-cascade.yml`, deleted before merge) did not catch this:** that proof showed, correctly, that a step with no `if:` is skipped once an earlier step fails and a step with `if: always()` still runs — the exact mechanism the second paragraph above relies on, shown once in a real run rather than only asserted. It never ran `run-journeys-isolated.sh` itself, never simulated a journey failing, and never inspected the proof job's OWN exit status — it is step-skip-only, by its own stated scope ("an unrelated failure, a step with no if: (should skip), a step with if: always() (should still run)"). A step's `if:` resolving the way it should says nothing about whether the job's final exit code reflects a failure recorded three steps earlier; those are different mechanisms, and only the first was exercised. Passing that proof was real and correct for what it tested; it was never evidence that the whole job gated on every journey, and nothing in rules 20–21 claimed otherwise until this correction made the distinction explicit.
21. **Whenever the bump-time report cannot be built, the PR comment and the Discord message still go out, saying so, with the run link — never silence.** A green-looking bump with no message reads as "nothing to say," which is a worse failure mode than a loud one. `bump-journeys`'s "Collect per-journey pass/fail" and "Comment pass/fail result on the bump PR" steps, and every step in the separate `notify-bump-discord` job through the Discord POST itself, run with `if: always()` rather than the default (which silently skips a step the moment anything earlier in the same job fails — the actual mechanism behind run `46703864906`'s silent report, where rule 20's bug made the "Run every journey" step itself fail). A dedicated "Ensure a bump-time message exists" step runs immediately after `collect`, also `if: always()`: whenever `/tmp/bump-message.txt` is missing or empty (the normal report-building path failed for ANY reason, not only rule 20's specific trigger), it writes a named `⚠️ Bump-time journeys report failed to build this run ... see <run URL>` line instead, which both the PR comment and the Discord payload then carry verbatim. The existing "Discord delivery failed" comment-append step is keyed on the Discord-POST step's own outcome specifically (not a general `failure()` check), so it only claims a failed Discord delivery when that POST itself actually failed — not whenever an unrelated earlier step failed and the fallback above already recovered from it.
22. **Every dependency-install step across the workflows that build and run journeys goes through one shared retry/timeout script, never a bare `apt-get`.** `scripts/ci/apt-install.sh` adds `Acquire::Retries=3` (apt's own per-acquire-item retry) and a 20-second `Acquire::http::Timeout`/`Acquire::https::Timeout` per connection attempt to both the `update` and `install` calls. Traced incidents this exists to stop: two installs on #586 clocked at 203 kB/s and 53.2 kB/s against a slow mirror, and a `keyring-unlock-proof` run (rule 17) that was cancelled after spending 17m18s inside its first `apt-get update` alone — inside that job's 20-minute budget, before a single real step ran. Every `apt-get`-based install step in `.github/workflows/` calls this one script (never a copy of its flags) — copies are how a fix applied to one call site and not the others drifted back in before.
23. **`keyring-unlock-proof` writes a checkpoint log from its first step and after every later phase, so a cancelled run always uploads where it stopped, and its failure names the phase.** Before this, the job's only artifact-producing step was the 40-attempt loop itself (rule 17) — a cancellation during any earlier phase (checkout, the apt-get install rule 22 now retries/time-limits, toolchain setup) uploaded nothing at all, which is exactly what happened once: the job died at its 20-minute limit having produced no evidence, forcing a reconstruction from indirect signals instead of a log. The job's very first step now pre-creates the artifact directory and writes a `job-start` checkpoint line before checkout even runs; every later phase (checkout, apt-get install, Rust toolchain, Rust cache, Node install, gnome-keyring install, the pre-build, and each of the 40 attempts individually) brackets itself with a `start`/`done` pair to the same log via `scripts/ci/checkpoint.sh <log-path> <phase> <start|done|failed>`. The two steps that run before `actions/checkout@v4` ("Pre-create checkpoint log" and "Checkpoint before checkout") cannot call that script — it lives in the checkout, which does not exist on disk yet — so those two write checkpoint.sh's own two log lines (`mkdir -p` + a timestamped `echo >>`) inline instead; every checkpoint call from "Checkpoint after checkout" onward uses the script itself. A cancellation's last-written line — a `start` with no matching `done` — names the exact phase that was running when the run died, with no need to cross-reference the Actions UI. The upload step's `if-no-files-found` is `error`, not `warn`: the checkpoint log is now guaranteed to exist from the first step onward, so a missing artifact would itself be a real bug.

    **Correction (#595, 2026-12-03):** `keyring-unlock-proof` and `scripts/ci/checkpoint.sh` (which existed only to checkpoint that job — grep confirms it had no other caller) are both retired in #595. The job never launched the Pane app, so it could not reproduce the app-launch churn against the Secret Service session that #595's real failure needed (`docs/audits/2026-12-03-scope-595-keyring-locked-collection.md`, Q3) — its 0/40 was real but measured a narrower claim than "the keyring survives a real CI job." Rule 24 replaces it with a deterministic forced-lock proof that tests the unlock primitive directly rather than running the write path blind N times. This paragraph and rule 22's reference to the cancelled 17m18s run stay as the historical record of why the checkpoint mechanism existed; nothing in the current workflows still calls `scripts/ci/checkpoint.sh`.

24. **A forced-lock CI job proves the Secret Service unlock primitive recovers a locked collection, deterministically, in both directions.** `.github/workflows/e2e-linux.yml`'s `keyring-unlock-forced-lock` job (replacing `keyring-unlock-proof`, rule 23's correction) calls the real Secret Service `Lock()` method on the login collection to force it locked on demand, then: (1) tries the old `gnome-keyring-daemon --unlock` primitive and a real keychain write, which must fail with `Cannot create an item in a locked collection` — if it doesn't, the forced-lock setup isn't exercising the bug and the test would prove nothing; (2) force-locks again and calls the one shared `scripts/ci/keyring-unlock.sh` (direct Secret Service `Unlock()` against whichever daemon is actually running, never spawning a second `gnome-keyring-daemon` process), then the same write, which must succeed. Both directions run in the same job, in one CI run, so the PR shows both outcomes without needing CI's natural flake rate or two separate pushes. Every call site that needs an unlock — the job-start bootstrap in `e2e-linux.yml` and `journeys.yml`, and the per-attempt re-unlock inside `run-journeys-isolated.sh` (rule 17) — routes through this one script; no caller rolls its own. The `smoke` job also asserts exactly one `gnome-keyring-daemon` process at teardown (Reed's own orphan-process evidence for #595, traced to 3 orphans matching 3 bare `--unlock` invocations in the failing run) — proof that the fix holds under real app-launch churn, not only the isolated forced-lock job above.

    **Correction (#595 round 2, Reed's audit, 2026-12-03):** this job's `attempt_write()` originally treated `cargo test`'s own process exit code as the write's pass/fail signal. `seed_journey_fixture` records a keychain-write failure as a WARNING, not a panic (so the rest of the seeded fixture state still gets written) — so the process exits 0 even when the Secret Service write genuinely failed, which misreported Phase 1 as "unexpectedly SUCCEEDED" while the uploaded log plainly showed the real #595 error underneath, masking the non-vacuity this rule's own paragraph above requires. `attempt_write()` now also reads back `seed-manifest.json`'s own recorded `openrouter-connected` outcome and requires it to be `"ok"` — the real signal, checked on every attempt, not only after Phase 2. Separately, both this job's `smoke`-job orphan-process assertion above and `scripts/ci/keyring-unlock.sh`'s own "spawn only once per job" guard used `pgrep -x gnome-keyring-daemon`: 20 characters, truncated by Linux `comm` to 15 (`TASK_COMM_LEN`), so the exact-`comm` match found nothing, ever — the bootstrap guard always believed no daemon was running (spawning a new one on every call instead of the one described above), and the orphan assertion always reported 0 regardless of how many real orphans existed, the same defect class as #594's gate that could never go red. Both switched to `pgrep -f` (matches `/proc/<pid>/cmdline`, not truncated by comm length). The orphan assertion also gained a permanent, two-direction self-test immediately before the real check, proving it can both fail (a forged extra process raises the count) and pass (removing it drops the count back) before the real check's own result is trusted.

    **Correction (#598 rework, 2026-12-03):** `attempt_write()` and the `pgrep -f` fix above are both KEPT unchanged — `attempt_write()` already read the real recorded outcome, and `-f` already matched correctly; neither needed to change for this rework. Everything else in this rule's main paragraph describes a now-dead mechanism: the "one shared `scripts/ci/keyring-unlock.sh`" it calls out is retired (see rule 17's own second correction — a direct `Unlock()` RPC against an already-running daemon returned an empty `unlocked` array and a non-null Prompt on a real completed run, headless CI's exact unanswerable case), and "the `smoke` job... asserts exactly one `gnome-keyring-daemon` process at teardown" is now "asserts exactly **zero**" — there is no longer a standing job-level daemon for one to describe a baseline of. This job's own Phase 2 is reworked to match (`docs/audits/2026-12-03-scope-598-prompt-free-keyring.md` §3.3, the authority on this mechanism): Phase 1 is unaffected (still force-locks an already-running daemon and proves the OLD primitive fails with the #595 error); Phase 2 now kills every `gnome-keyring-daemon` process, confirms the count reaches 0, spawns a brand-new one via `scripts/ci/keyring-attempt.sh start` (create-and-unlock atomically, never an RPC against a possibly-wrong listener), and proves the same write succeeds — a stronger proof than the retired RPC-based Phase 2, since it depends only on "does a daemon that was never locked, because it is brand new, serve a write," not on an `Unlock()` RPC landing on the right listener. The `smoke` job's orphan guard is similarly retargeted from "≤1 for the whole job" to "==0 at job teardown," since every attempt now spawns and reaps its own daemon via `scripts/ci/keyring-attempt.sh` rather than sharing one job-wide daemon; a new, separate self-test (run once, early in the job, before any real attempt) proves THAT script's own `start`/`stop` lifecycle can PASS (a correct cycle succeeds) and can FAIL (refuses to spawn a second daemon on top of an existing one) — the gap Reed's audit named: the old guard was shown able to fail but never shown able to pass, because its own baseline was never actually 0 to begin with. Every job that spawns a per-attempt keyring now also prints, at job start, before any setup touches gnome-keyring, who (if anyone) already owns `org.freedesktop.secrets` and whether that name is D-Bus-activatable — diagnostic only, settling (rather than assuming) whether a baseline above 0 ever occurs and why.

    **Correction (#598, pre-flight silent-death fix, 2026-12-03):** the rework above shipped (commit `52bfb8a`) but its very first CI run (run `47164739416`, job `144461597691`) never exercised either phase — `keyring-unlock-forced-lock`'s own bootstrap `must bash scripts/ci/keyring-attempt.sh start` failed immediately, with none of that script's own named error messages printed anywhere in the log, and `smoke`'s equivalent self-test step failed the same way. The job-start diagnostic this correction's own previous paragraph added answered the open baseline question directly: `pgrep -f gnome-keyring-daemon` found **0** matching processes before this job touched anything at all, `org.freedesktop.secrets` had `NameHasNoOwner`, and `busctl --user list-activatable-names` showed no match — a clean runner, not a pre-existing second daemon, and D-Bus activation is refuted as a cause on this run. Root cause, confirmed by reproducing it directly: `keyring-attempt.sh`'s own `daemon_count()` is `pgrep -f gnome-keyring-daemon 2>/dev/null | wc -l | tr -d ' '` under the script's `set -euo pipefail`. `pgrep` exits 1, by its own documented behavior, when it finds no matching process — the normal, correct reading on a clean runner. With `pipefail`, that 1 becomes the whole pipeline's exit status (`wc`/`tr` both succeed), so `before_count="$(daemon_count)"` — a bare assignment, not inside any `if`/`&&`/`||`/`!`-guarded context — triggers `errexit` and kills the script before its own explicit `[ "$before_count" -ne 0 ]` refusal check, the one this correction's prior paragraphs describe, ever runs. This is a shell-plumbing defect in how the count is computed, not a logic defect in the refusal check itself, which was already structured correctly (checked after nothing, before any spawn, exactly as a "nothing should be running yet" guard must be) — confirmed by reproducing the exact silent-exit-1-with-no-output behavior locally against a synthetic `pgrep` miss, and confirming the fix (`|| true` appended to the pipeline inside `daemon_count()` only — the printed count, and every comparison against it, `-ne 0`/`-eq 1`/`-eq 0`, in `start()` and `stop()`, are unchanged) resolves it while still correctly refusing when a real conflicting process is forged. `stop()`'s own reap-confirmation loop had the identical exposure (would have died silently the moment a kill actually succeeded and the count first reached 0 — the success case) and is fixed by the same one-line change, since both call the same shared function. No pre-flight assertion was loosened, deleted, or widened; the guard's pass/fail logic is byte-for-byte what it was, only the count it reads no longer mistakes "found nothing" for "this function failed."

    **Correction (#598, Phase 2 silent-death fix, second occurrence, 2026-12-03):** the fix above got `keyring-unlock-forced-lock` further than any prior run -- the job-start bootstrap printed its own `✅ ... pre-flight passed`, and Phase 1 correctly reproduced and reported the real #595 error -- then Phase 2 died with zero output between its own opening `echo` and GitHub's generic "Process completed with exit code 1" (run `47176208701`). Same root cause as the correction above, confirmed as a second, independent occurrence rather than a new defect: this step's own comment states "Deliberately NOT -e," but GitHub Actions' default shell for a `run:` step naming no `shell:` key is `bash -e {0}` (confirmed directly off this job's own `shell:` log line) -- `set -uo pipefail`, written at the top of this step, only adds `u` and `pipefail`; it does not and cannot remove the `e` the invoking shell already started with, so errexit was active the entire time the comment claimed it wasn't. Phase 2's own cleanup loop (`remaining=$(pgrep -f gnome-keyring-daemon 2>/dev/null | wc -l | tr -d ' ')`) is a bare assignment, exactly like `daemon_count()`'s, and dies the instant `pgrep` finds zero matches -- this loop's own success condition -- the moment `pipefail` surfaces that exit code. Fixed with an explicit `set +e` immediately after `set -uo pipefail`, making the comment's always-intended claim literally true rather than patching the individual pgrep call: every real outcome in this step is already decided by hand, via `must()` and explicit `if` checks, so nothing was ever meant to depend on errexit in the first place. Reproduced both the exact failure and the exact fix directly (a synthetic `pgrep` miss under `-e` + `pipefail`: dies silently with no `set +e`, reaches the end and reports the correct count with it) before trusting it against the real job.

    **Correction (#598, Matt's three rulings on commit `28aa4df`, 2026-12-03):** Reed's audit of `28aa4df` (PR #598 review comment) confirmed the `daemon_count()` fix above as correct and sufficient for that one bug, but found the job's own triggered run (`47176208701`) still FAILed non-vacuously: a real, systemd/D-Bus-activated `gnome-keyring-daemon --start --foreground --components=secrets` (matching gnome-keyring's own upstream `org.freedesktop.secrets.service` activation file, byte for byte) appeared mid-job once the package install enabled it -- the job-start diagnostic's "not activatable" reading was true before that install step and false after it, a point-in-time fact mistaken for a permanent one. `smoke`'s `generate-an-image` then reproduced the literal #595 error live, for real, because `keyring-attempt.sh start` correctly refused to spawn on top of that orphan (the refusal logic worked exactly as designed) -- but nothing recovered from the refusal, so the credential-needing journey died both attempts. Three rulings, all now implemented in every job that installs `gnome-keyring` (`e2e-linux.yml`'s `smoke` and `keyring-unlock-forced-lock`, `journeys.yml`'s `publish` and `bump-journeys` -- grepped repo-wide, not assumed): (1) `scripts/ci/disable-keyring-autostart.sh`, called immediately after the package install in every one of those jobs, removes the D-Bus service activation file(s) declaring `org.freedesktop.secrets` (scanned by file content across every standard servicedir, not a hardcoded path) and best-effort masks the equivalent systemd `--user` units, so the only `gnome-keyring-daemon` that can ever exist from that point on is the one `scripts/ci/keyring-attempt.sh` itself spawns; (2) `scripts/ci/assert-keyring-autostart-disabled.sh`, called immediately after it, asserts `org.freedesktop.DBus.ListActivatableNames` no longer reports `org.freedesktop.secrets`, printing the full query and reply as evidence either way, and proves its OWN detection can fail (a self-test forges a throwaway activation file for the same name first, in the same real servicedir, and requires it to be observed before trusting a later clean reading) -- the same "a check that cannot fail is not a check" lesson as #594's gate and this rule's own orphan-guard self-test, applied to D-Bus activation instead of a process count; (3) an `ERR` trap (`trap '...${LINENO}...${BASH_COMMAND}...' ERR`) printing the failing line and command is now present in `scripts/ci/keyring-attempt.sh`, both new scripts above, and this job's own forced-lock proof step and the `smoke` job's guard self-test/orphan-verification steps -- a systemic fix for the *class* of silent death (two independent occurrences in two rounds, both diagnosed only after a full CI round each), not only the two specific lines already found and patched. A related, narrower defect flagged in the prior handoff (not one of the three rulings, but the same theme): `scripts/ci/run-journeys-isolated.sh` called `keyring-attempt.sh start` without ever checking its exit code, so a refused spawn -- exactly what the orphan above triggered -- was silently treated as "proceed anyway," reproducing the #595 error instead of being counted as a failed attempt by name; fixed in the same push (`keyring_ready` gate around the seed-test call).

    **Correction (#608, 2026-12-03):** `keyring-attempt.sh start`'s own pre-flight (two paragraphs above) asks WHO owns `org.freedesktop.secrets` immediately after spawning the fresh daemon -- correct and unchanged by this fix, but timed against a race it was never checking for: D-Bus bus-name registration after `gnome-keyring-daemon --daemonize`'s own fork is asynchronous, not instantaneous, and the pre-flight's first query could land before that registration completed, surfacing as "does not appear to own that name" for a daemon that was about to own it a moment later (first seen on #605's first run of `keyring-unlock-forced-lock`; not reproduced on any of #598's own three audited runs -- intermittent by nature). `start()` now calls a new `wait_for_secrets_owner`, immediately after confirming exactly one daemon process exists and before the pre-flight's own owner query ever runs: a bounded poll (5s ceiling, 50 x 0.1s -- same 0.1s interval as `stop()`'s own existing reap-confirmation loop) on the single named fact `org.freedesktop.DBus.NameHasOwner` reports for `org.freedesktop.secrets`, never a fixed sleep and never a retry of a failed RPC -- the pre-flight itself runs exactly as it did before, now simply after the one fact it depends on has actually had a chance to become true. `keyring-unlock-forced-lock` gained two permanent checks that run on every invocation of this job: a self-test (`keyring-attempt.sh self-test-wait`) that calls this exact `wait_for_secrets_owner` function directly, with no daemon running at all, and requires it to time out and fail with its own named reason -- the same "a check that cannot fail is not a check" standard this rule's own orphan-guard self-test and rule 25's leak-scan self-test already hold themselves to, proving the wait's failing direction before the job ever trusts its passing one; and a 30-cycle repeated start/stop loop (plain `keyring-attempt.sh start`/`stop` calls, nothing else, each still running its own existing pre-flight/reap-confirmation unchanged), since the one start/stop cycle this job's own bootstrap and Phase 2 already exercised could not tell "works" apart from "works most of the time" for a race this intermittent -- any single cycle's failure fails the whole job, not a counted threshold. Nothing in this rule's main paragraph or either phase changed.

25. **A permanent CI step seeds a fake marker key through a real seed capability, runs the real app, and scans every log/report/screenshot/artifact it produces for that literal string — zero hits required, and the scan itself proves it can fail before it is trusted to pass.** `anthropic-connected` (`seed_journey_fixture.rs`'s `KNOWN_SEED_CAPABILITIES`, rule 16's own capability-token mechanism) is new (#585 PR 1): a fourth seeded agent ("Sable", `runtime_type='anthropic'`), created through the exact same real `ai_configure_and_save` command path the sibling `"openrouter-connected"` arm already uses, with a hardcoded, obviously-fake marker key (`scripts/ci/leak-scan-marker.txt` — the one literal both the Rust seed step and the bash scanner below read, so the two sides can never drift apart into seeding one string and scanning for another). Never a real credential and never sent over the network: `ai_configure_and_save`'s `"anthropic"`/`"openrouter"` branch (`ai/connections.rs`) writes straight to the OS keychain and makes no network call — the same safety the openrouter arm's own placeholder key already relies on. `.github/workflows/leak-scan-proof.yml` is a NEW, PERMANENT workflow (unlike #590's temp proof workflow, added and removed inside one PR to prove a one-off behavior, this one stays on `main`): it seeds this capability, launches Pane, runs `e2e/tests/leak-scan-anthropic.spec.ts` (screenshotting Settings → AI → Provider connections, the one screen most likely to render a connected provider's credential), and runs `scripts/ci/assert-no-key-leak.sh` against the seed step's own log, the Pane process log, the Playwright HTML report, and the screenshot — TWICE: once before any `actions/upload-artifact` step (so a real leak can never be published in the first place), and once more after downloading those same artifacts back with `actions/download-artifact` (proving the literal uploaded bytes are clean, not merely assuming upload never changes file contents — "a leak that only surfaces in an artifact nobody scanned is the exact failure this exists to catch"). The scan script itself forges a throwaway copy of the marker in an isolated scratch directory it creates and destroys itself (never one of the real paths being scanned) and requires its own `scan_dir_for_marker` function to detect it, every single invocation, before trusting a clean result on the real paths — the same "a check that cannot fail is not a check" self-test shape `assert-keyring-autostart-disabled.sh` already established for a forged D-Bus activation file (#598), and an `ERR` trap printing the failing line and command, the same convention. **Known, named limit — not papered over:** a `grep`-based scan reads a file's bytes, not a screenshot's rendered pixels; it can detect the marker anywhere it appears as a literal text copy (including inside a PNG's own metadata/text chunks), but it cannot detect the marker having been rendered as anti-aliased glyphs inside the image data itself. That gap is closed structurally instead, not by this scan: the marker is seeded directly by the Rust seed step, never typed into `NewProviderModal.svelte`'s plaintext (`type="text"`) API-key field by anything this repo drives, and the one UI surface that ever displays a connected provider's key at all (`ai/connections.rs`'s `mask_secret`, rendered by `ProviderConnectionCard.svelte`) only ever shows a masked prefix/suffix with the middle replaced by bullets — never the literal marker, rendered or otherwise. No journey today declares `"anthropic-connected"` in `e2e/journeys/seed-requirements.json` (see this PR's own CHANGELOG entry for why forcing a mapping onto an existing journey, or anticipating one that doesn't exist yet, was deliberately not done) — this capability is exercised directly by `leak-scan-proof.yml`'s own seed call, and is available for a later PR's own tester/journey to request the same way.

26. **A small CLI, `pane-driver` (`e2e/pane-driver/`), drives the real debug build through this same bridge for an interactive caller — four verbs, nothing more, and no second driving mechanism.** Reed's scope on #585 (item 2) is the authority this was built against: a tester agent needs to decide one step and get one answer back, which nothing in `e2e/journeys/*.ts` offered before this PR (those files are Playwright test-file helpers, imported into a fixed `.journey.ts` script a test runner executes, not something a running agent can call mid-conversation). `pane-driver read` prints the visible text (compact, truncated — this output is read by an agent with a limited context window, so a full accessibility-tree dump is the failure mode this avoids, not thoroughness) and the clickable elements currently on screen, each with a `query` string in the exact `<prefix>=<value>` shape `click`/`fill` read back (`testid`, `title`, `text`, `placeholder`, `label`, `role`, or a bare CSS selector) — one JSON object (`{ok, result, error?}`), one process, one exit, never a long-lived server. `pane-driver click <query>` and `pane-driver fill <query> <text>` resolve that query by wrapping the real `TauriPage` in `_frame.ts`'s own `withTouchedElementRecording` (rule 11's mechanism) — the SAME wrapper every journey step's `action`/`check` already runs through — so `fill` gets rule 14's `universalFill` generalization and `isVisible`'s image-aware generalization for free, with no second selector-resolution path written for this tool; `_frame.ts`'s own occlusion/frame-derivation machinery is invoked but its result is discarded (`pane-driver` has no screenshot-cropping need of its own). `pane-driver screenshot <path>` routes through `e2e/helpers/screenshot.ts`'s `captureAndValidateScreenshot` — rule 8's own stability wait and blank-frame rejection, not a second screenshot primitive. **Known, stated limit — no `hover` verb, and none is coming without an upstream fix:** this bridge's `click`/`fill`/`focus` all go through `webview.eval()`'s synthetic `MouseEvent` dispatch, which does not set real CSS `:hover` under WebKitGTK (the general "Known limit" paragraph below, and #592). A verb that looked like it hovered but silently did something else would be worse than an absent one (Matt's ruling on #585) — stated plainly in `e2e/pane-driver/cli.ts`'s own `--help` output and in `e2e/pane-driver/README.md`, not merely here. **Proof, permanent, against the real debug build (`.github/workflows/pane-driver-proof.yml`):** lists a real screen's elements, clicks one (the sidebar's `title=Settings` icon — present regardless of seed state), and verifies the screen actually changed by comparing a screenshot taken immediately before the click against one taken immediately after, by DECODED PIXELS (`e2e/docs-template/compare-images.ts`, the mechanism rule 15's own sibling note and #493 established for exactly this question) — identical decoded pixels fails the job; a click that cannot be shown to have done anything is unproven, not merely unremarkable. The job's own log names all three states it proves (elements listed, click performed, screen verifiably changed) separately, so a silent pass can never mean "did nothing."

**Known limit:** the runner cannot produce a real hover. Every action it drives — click, fill, focus — goes through `tauri-playwright`'s `webview.eval()`, a synthetic `MouseEvent` dispatch, not real OS pointer movement, and WebKitGTK does not set genuine CSS `:hover` state from a synthetic event. No journey step may depend on one. The client exposes `hover`, and wiring it into the proxy is possible, but it would not help — a real fix needs an upstream change in the Rust plugin itself, not test-side plumbing. A flow reachable only by hover is reported as an app gap, not worked around.

27. **The `anthropic-connected` seed capability reads a real key from `PANE_TEST_ANTHROPIC_KEY` when its own process environment sets it — unset still seeds rule 25's fake marker, byte-identical to before — and the key itself is never logged, printed, hashed, or measured anywhere, only a fixed, non-secret SOURCE NAME.** `seed_journey_fixture.rs`'s new `anthropic_connected_key()` resolves `("env var PANE_TEST_ANTHROPIC_KEY", value)` when that variable is set and non-empty (`#3057` "empty is not zero" — set-but-empty is refused exactly like unset), else `("fake marker (PANE_TEST_ANTHROPIC_KEY unset)", anthropic_leak_scan_marker_key().to_string())` — the dispatch arm logs only the first element of that tuple, never the second, in every `eprintln!` it writes, success or failure. The value this function returns is handed to the SAME `ai_configure_and_save("anthropic", ...)` call rule 25 already documents (no new write path); on success, the arm reads the stored value straight back out of the real OS keychain through the existing `credential_migration::read_provider_key` and compares it to what it just supplied as a BOOLEAN ONLY (`==` fed into `assert!`, never `assert_eq!`, so neither value is ever formatted into a message even on a failing run) — a mismatch is folded into rule 16's existing `capability_outcomes`/`seed-manifest.json` mechanism as a named, non-fatal error, never a second outcome channel. Named `PANE_TEST_ANTHROPIC_KEY` per `docs/testing/agent-panel/product-profile.md`'s own "Secret names" line (#585 PR 1, item 3 — named there, wired here for the first time): "the real key Pane's own seed subprocess reads from its own environment to seed the `anthropic-connected` capability for real." **Permanent CI proof (`.github/workflows/anthropic-env-key-seed-proof.yml`), against a SECOND, made-up marker (`scripts/ci/leak-scan-marker-env-proof.txt` — never a real credential, and deliberately distinct from rule 25's own marker, the distinctness being what lets this proof tell "the env path really ran" apart from "the default silently fell through"):** seeds `anthropic-connected` twice in one job, once with the variable unset (asserts the fake-marker source line and an `ok` manifest outcome) and once with it set to the second marker (asserts the env-var source line and an `ok` manifest outcome — only reachable, per this function's own code, when the keychain readback above actually matched), then runs new `scripts/ci/assert-anthropic-env-key-no-leak.sh` against both runs' logs. That script reuses `scripts/ci/assert-no-key-leak.sh` completely UNMODIFIED — never a second scanner — by relocating a byte-for-byte copy of it next to a copy of the second marker in an isolated scratch directory it creates and destroys itself, which is enough on its own to make the relocated copy scan for the second marker instead of the first (the scanner's own `MARKER_FILE` is always "whichever `leak-scan-marker.txt` sits beside it"); it proves, in order, that the relocated scanner still detects a planted copy of the second marker (generalizing rule 25's own "a check that cannot fail is not a check" standard past the one literal it had scanned for since #605), that it does NOT false-positive against a clean directory, and that zero hits of the second marker exist across either real seed-step log from this job. The real, committed `scripts/ci/assert-no-key-leak.sh` and `scripts/ci/leak-scan-marker.txt` (rule 25's own files) are read-only inputs to this script's `cp` calls — never opened for writing, never touched.

28. **The `anthropic-connected` seed capability's fourth agent ("Sable") now carries a real `model`, read from `PANE_TEST_ANTHROPIC_MODEL` — unset still seeds `model: None`, byte-identical to this capability's behavior since rule 25 introduced it, which is the regression guard for every journey sharing this fixture.** Before this change, Sable's `upsert_agent` call hardcoded `model: None`; a real chat turn routed to Sable hits `resolve_model_for_message`'s (`ai/chat.rs`) Step 3 with no `agent_model_fallback`, returning `Err("No AI model configured. Set up your model in Settings → AI.")` — unreachable in practice only because no journey yet sends a real message through Sable, not because the gap was closed. `seed_journey_fixture.rs`'s new `anthropic_model_override()` resolves `Some(value)` when `PANE_TEST_ANTHROPIC_MODEL` is set and non-empty (`#3057` "empty is not zero" — set-but-empty is refused exactly like unset), else `None` — the SAME `PANE_TEST_ANTHROPIC_<THING>` naming family rule 27's `PANE_TEST_ANTHROPIC_KEY` already established, resolved once and threaded through both the `upsert_agent` call and an in-process `assert_eq!` against the agent `upsert_agent` actually returns, so a silent drop or alteration fails the test immediately, by name. Reading a caller-supplied env var, never inventing a value, is the same boundary `ai/connections.rs:201`'s own "No hardcoded model defaults — model is set by user picker, not fabricated here" comment draws for `ai_configure_and_save`; this function draws it the same way for the seed fixture. Unlike rule 27's key, a model id is not a secret: it is logged in full (`model={anthropic_model:?}` in the dispatch arm's own `eprintln!`, and in the "seeded ai_agents row" line), and folded into rule 16's existing `capability_outcomes`/`seed-manifest.json` mechanism as a `"model"` key on the `anthropic-connected` outcome object when `Some` — omitted entirely (never `null`) when `None`, so the manifest's own shape for every pre-existing capability (`openrouter-connected`, `due-tasks-seeded`, neither of which ever supplies a model) is untouched. **Permanent CI proof (`.github/workflows/anthropic-model-seed-proof.yml`):** seeds `anthropic-connected` twice in one job — once with the variable unset (asserts `model=None` in the seed log and confirms `seed-manifest.json`'s `anthropic-connected` outcome has NO `"model"` key at all) and once set to `claude-sonnet-5-5` (the same literal the companion `pane-tester-panel` repo's `tester-panel.yml` already carries as its `claude-code-base-action` `model:` input — asserts `model=Some("claude-sonnet-5-5")` in the seed log and `seed-manifest.json`'s `anthropic-connected.model` equal to that literal). No leak scan needed (not a secret); `set -uo pipefail` + an `ERR` trap printing the failing line and command, the `scripts/ci/` convention, on both assertion steps.
29. **Every role template under `docs/testing/agent-panel/agents/` that a real tester run uses (`bug-hunter-signed-in.md`, `persona.md`, `onboarding.md` — the three `scripts/assemble-prompt.py` in the companion `pane-tester-panel` repo actually dispatches, per that script's own `role_template_for`) requires one fixed status line as the very first line of the tester's own output file: `## Status: <VALUE>`, where `<VALUE>` is exactly one of `OK`, `PARTIAL`, or `BLOCKED` — nothing else on that line, and the line itself is required, never optional.** This closes three gaps Reed's #585 PR 3 WARN identified in the prior detector (a bare `grep -qi 'blocked'` against the whole report file, in `pane-tester-panel`'s `tester-panel.yml`): a false negative (a tester writing "could not proceed," or any synonym never containing the literal substring "blocked," passed outright); a false positive (legitimate bug prose anywhere in the report containing the word "blocked" — plausible in the `agent-permissions` area, which tests what an agent is and is not allowed to do — failed a report that never claimed BLOCKED status); and an empty-report pass (the old check only asserted the file existed, never that it had content). Each template's own guidance (next to its "Write `<file>`:" instruction) tells the tester which value to use: `BLOCKED` only when the environment itself stopped the tester from doing the job at all (the app would not start, `pane-driver` could not read or click anything, testing was cut off before anything real happened) — finding real bugs, a bad persona verdict, or a confusing onboarding flow is `OK`, never `BLOCKED`; `PARTIAL` when real work happened but not everything this brief asked could be finished or verified; `OK` otherwise. This is a docs/templates-only change — no app code, no workflow in this repo. The companion `pane-tester-panel` PR (`fix/status-line-detector`) is what parses this exact line and fails the job on all five bad cases (BLOCKED, a missing status line, an unknown value, a missing report file, an empty report file) — see that repo's own `scripts/assert-status-line.sh` and its six-sample self-test, not reproduced in this repo.

30. **`pane-driver` (rule 26) gains two more verbs, `select` and `press` (#632) — still no second driving mechanism.** `select <query> <value>` reuses `tauri-plugin-playwright`'s own, already-correct `TauriPage.selectOption`/`TauriLocator.selectOption` — confirmed by reading `tauri-plugin-playwright-0.4.1/src/server.rs`'s `Command::SelectOption` directly (`el.value = v; el.dispatchEvent(new Event('change', {bubbles:true}))`), the exact recipe rule 14's `universalFill` already uses for a text field, just via a command that is not broken for a `<select>` the way `fill`'s own native command is for anything but an `HTMLInputElement` — so there is nothing to work around, never a second "universalSelect" reimplementing the same two lines. `press <query> <key>` is new (`e2e/pane-driver/_press.ts`, `universalPress`) because the native plugin's own `press` command genuinely IS broken for this: `server.rs`'s `Command::Press` builds its `KeyboardEvent` with no modifier flags at all (`ctrlKey`/`metaKey`/`shiftKey`/`altKey`), so it cannot represent a real shortcut combo (`"Control+k"`), only a bare key — `universalPress` builds the event directly via `evaluate()`, the one primitive every file in this family already shares; its key syntax mirrors Playwright's own convention (`"+"`-joined modifiers, the real key last: `"Enter"`, `"Escape"`, `"Control+k"`, `"Shift+Tab"`). Documented in `e2e/pane-driver/README.md`, `cli.ts`'s own `--help` output, and (per rule 29's own naming of which templates a tester actually reads) `product-profile.md`'s verb-enumeration sentence and the three dispatched role templates — a tester who does not know a verb exists cannot be faulted for writing "could not check" when nothing told them to look for it.

31. **`click`, `fill`, and `select` (rules 26/30) refuse an ambiguous query rather than silently acting on the library's own first match (#632).** Traced to its real cause, not assumed: `resolveQuery` hands a query to `TauriPage.getByText`/`getByTitle`/etc, then the caller acts on whatever locator comes back; for `getByText`/`getByLabel` specifically, `@srsholmes/tauri-playwright`'s own implementation resolves via `Array.prototype.find` — the FIRST match, every other real match silently ignored — and the native plugin's `Click`/`Fill` commands (`server.rs`) do the identical thing one level down via a bare `document.querySelector(...)`. This is the literal mechanism behind #632's `text=Send` (hit a task card titled "Send proposal" instead of the chat Send button) and `text=Add` (may have hit the "Add Category" label instead of the button) — first-match-wins, at two layers this repo does not own and cannot patch. The library gives no reliable count to check against either: `TauriLocator.count()` falls back, for a `_jsFind`-based locator, to counting a FAKE placeholder attribute that is never actually written to any real DOM node (confirmed by reading the plugin's own Rust source), so that call always returns 0 regardless of how many real elements exist. New `assertUnambiguous` (`_driver.ts`) is therefore new logic this file owns, not a second implementation of anything upstream already solved: before `click`/`fill`/`select` act, it counts every REAL, visible, enabled match for the query (mirroring each `getBy*` method's own matching rule exactly, so "exactly one real match" is never a different answer from "which one the library's own first-match call would have picked anyway") — a hidden (`display:none`) or disabled duplicate elsewhere in the DOM does not count, the same "actionable" bar `READ_SCRIPT` already applies. Zero or one match is a no-op — the verb's own existing resolution and error handling runs completely unchanged. Two or more throws, naming the query, the total count, and every real match (its `query` string and label, capped at 6, with "...and N more" past that), before anything is touched. **Deliberately a refusal, not a best-guess:** a limit that manufactures an unreliable observation (clicking SOMETHING and reporting success, with no way for the caller to know which element it hit) is worse than one that blocks a flow outright and says so — #632's own account of two real findings downgraded to "cannot say" because the tester could not tell whether a click landed is the cost of the opposite choice. Proven in CI (rule 26's `pane-driver-proof.yml`, widened, never a second workflow): a "New job" dialog is opened on the Home screen (unambiguous — only the opening button matches before the dialog exists), then the SAME query is run again now that the dialog's own header also reads "New job" — asserted to return `ok:false`, naming both matches, immediately followed by a real before/after proof of `select` (that same dialog's frequency dropdown) and `press` (`Escape` closing it), both by decoded pixels, never a reported-only success.

32. **A floating `SearchableSelect.svelte` dropdown is `visibility: hidden` from the moment it opens until its position/size are the real, final numbers — never painted or hit-testable at the stale/zero defaults a reader (or rule 11/12's own occlusion probe) would otherwise see for one to two frames (#597).** `handleFocus` mounts the dropdown's rows synchronously (`isOpen=true`) but — unchanged by this rule, and not revisited by it (`updateDropdownPosition`'s own math, its `actualHeight` read, and the `above`/`below` clamp are all untouched) — defers `dropdownTop`/`Left`/`Width` behind a double `requestAnimationFrame`; for that window those three default to `0`, so the list would otherwise paint at the viewport's top-left corner at near-zero size. Reed's traced mechanism (issue #597, scope comment): `.dropdown-list`'s 1px border at `top:0;left:0` measures `x=1,y=1`; `.dropdown-item`'s `width:100%` of a `0`px parent plus `padding:10px 12px` measures a `width=24` row regardless of content — exactly the `box={"height":89,"width":24,"x":1,"y":1}` signature rule 12's hard-fail (`e2e/journeys/_frame.ts`'s `measureTouched`) has printed on both `generate-an-image`'s `choose-an-image-model` step and `create-an-agent`'s `choose-model` step (same shared component, same bug, two call sites). Matt's ruling on the same issue: fixed in the app, not with a bounded wait in `_frame.ts` or a journey — "the dropdown genuinely is drawn at the top-left corner before it is positioned, and a reader would genuinely not see the element there... the app is wrong, so the app changes." The fix is a `dropdownPositioned` flag (`false` from `handleFocus` until BOTH `updateDropdownPosition()` calls have run, re-armed on every open, never touched by an inline instance — inline has no coordinates to wait on at all), bound to the floating list's own `visibility` style. `visibility: hidden`, specifically, not `display: none` and not an off-screen position: it leaves the element laid out, so `updateDropdownPosition`'s `actualHeight` read stays correct, while making `document.elementFromPoint` — rule 11/12's own hit-test, and the identical check `tauri-plugin-playwright`'s `is_visible`/`wait_for_selector`/every auto-waiting action command already runs server-side (`getComputedStyle(el).visibility !== 'hidden'`, inherited onto every row beneath `.dropdown-list` with no per-row change) — skip the whole hidden subtree rather than resolve to it wrongly positioned. Because that auto-wait criterion already existed, unmodified, in the test harness itself, `wait_for_selector` on a row (both affected journeys' own existing `action` phase) now cannot resolve until the row is genuinely positioned, closing the race with zero changes to either journey file or to rule 11/12's own definition of "covered." Covered directly by `SearchableSelect.test.ts`'s own component-level test (`vitest`, not a journey run): asserts `visibility: hidden` immediately after `focus()`, before either queued `requestAnimationFrame` has run, and `visibility: visible` only once both have — reverting the `dropdownPositioned`/`visibility` binding reproduces the pre-fix behavior and reddens that test immediately (`list.style.visibility` reads `''`, never `'hidden'`), the non-vacuity bar rule 15's own regression guard already holds itself to.

33. **Every role template a real tester run actually dispatches (rule 29's three templates: `bug-hunter-signed-in.md`, `persona.md`, `onboarding.md`) carries one behavioral rule: after three real tries at one control, the tester logs it as a finding and moves on — it does not keep retrying.** Traced cause, read from the real run rather than assumed: Standard run `47551720868` ($24.22) had four of nine testers (`projects-notes`, `memory-settings`, `agents-providers`, `persona-priya`) hit `claude-code-base-action`'s own `max_turns` limit and leave no report at all. `persona-priya`'s own command transcript (read directly from the job's own log) confirms the pattern: 16 of its 42 distinct `pane-driver` invocations in a row target one stuck control (a model picker that wouldn't register a selection) — clicking the same option twice, pressing `ArrowDown` twice and `Enter` once, four screenshots of the same stuck state — before the job ran out of turns with no report file ever written. The other three testers hit the same ceiling with no report either; this rule generalizes the one directly-confirmed case to all three dispatched templates. This is the behavioral half of the fix; the companion `pane-tester-panel` PR (`fix/report-file-and-turn-limit`) is the structural half — it pre-creates each tester's report file (first line already `## Status: PARTIAL`) before the tester starts, and fails the job if that file is still byte-identical to its pre-created content at the end, so a tester that still runs out of turns despite this rule leaves a readable PARTIAL record rather than nothing. Docs/templates only — no app code, no workflow in this repo. **Correction (the gap Matt found, same PR, before merge): the pre-created report file alone does not help if the tester never writes into it until the end.** A tester cut off by `max_turns` with no incremental saves still leaves the untouched `## Status: PARTIAL` placeholder byte-identical to its pre-created content — the companion PR's own `FAIL:unchanged` check (comparing the final file against that pre-created content) fails the job correctly, but produces the same four red checks as before this rule existed, just with a new error message, because nothing ever told the tester to add to the file as it went. All three dispatched templates (rule 29's list, unchanged) now also carry: "Read your report file before anything else, then save each finding to that file as soon as you find it. Do not wait until the end." — placed so the tester reads it before starting work, matching the companion PR's own pre-created-file mechanism (the file already exists with `## Status: PARTIAL` on line 1 before the tester's first turn). The existing status-line requirement (rule 29) is unchanged by this addition: the tester must still keep `## Status: <VALUE>` as line 1 exactly as rule 29 requires — `assert-status-line.sh` (the companion PR's own detector) reads line 1 only (`head -n1`), so a finding saved by prepending above that line, rather than appended below it, would fail every job outright. The three-try rule above is unchanged by this correction — same wording, same position in each template, not reworded or moved.

34. **`pane-driver click` resolves a `text=`/`label=` query the same broadened, cross-descendant way `assertUnambiguous` (rule 31) already counted it — never the upstream library's own narrower, direct-child-text-only locator, which can structurally never match a `role="radio"` button whose visible text is split across sibling elements with no text node directly under the button itself (#641).** Traced to its real cause, not assumed: `AgentCreateOverlay.svelte`'s provider-choice radios and `AgentPickerRows.svelte`'s captain/crew radios (shared by `NewSessionSheet.svelte`/`ProjectSettings.svelte`) render a `<button role="radio">` whose visible text (avatar initials, name, model, a "Default" badge) is split across sibling `<span>`/`<div>` children — `read`'s own `queryFor()` reports the element's full, cross-descendant `compact(innerText)` as a `text=` query, but `@srsholmes/tauri-playwright`'s `getByText`/`getByLabel` only ever match an element's DIRECT child text nodes once it has real element children; for these radios that's empty, so the native locator matches nothing — including the exact element `read` just reported — and `click` hangs until `@srsholmes/tauri-playwright`'s own 5-second poll gives up with `"timeout waiting for element"`. Four testers hit this independently on Standard run `47566066084`, across all three locations (the New agent "Choose a provider" step, the New Session captain picker, the New Project agent picker). Before this fix, `click`'s own resolution for these two query kinds still went through `resolveQuery` → the library's `getByText`/`getByLabel` — a second, independent "which real element" answer that could (and did) disagree with the one `assertUnambiguous` had just counted using rule 31's own mirrored predicate; the fix routes `click`'s resolution through that SAME predicate (`matchExprFor`'s `text` case, widened to fall back to the full descendant text — but only for an element `read` itself would ever draw a query from, `ACTIONABLE_SELECTOR`, never an arbitrary non-interactive wrapper, so this cannot manufacture a new ambiguous match) via a new `universalClick`, so both halves of the contract always agree. `read`'s own output is unchanged in what it emits (still only `testid`/`title`/`placeholder`/`text`/`css`, never a `role=` query, and never vaguer) and rule 31's ambiguity refusal is unchanged (a genuinely ambiguous broadened query still throws — covered by a new unit test). `read` gains one new, optional `checked` field per element (from `aria-checked`) — a radio's selected state never shows up in its own label/query text at all, only the attribute toggles, so without this there was no way through `read` to tell "the click selected it" apart from "the click returned" for exactly the control class this rule is about; omitted entirely for an element with no `aria-checked` attribute, so `read` stays compact for the common case. **Scope, deliberately narrow:** only `click` is fixed. `fill`/`select`/`press` keep the narrower native resolution for `text=`/`label=` — a radio is never a `fill`/`select` target, and no `press` report exists either, so widening past what was actually found would be scope creep; this is a real, named, open gap for those three verbs against a radio-shaped target, not silently papered over. **Proof, both directions, against the real debug build (`.github/workflows/pane-driver-proof.yml` STATE 7, appended to the existing, permanent job rather than a new workflow):** opens the New Session sheet, finds the one real captain radio `read` reports as currently unselected (`checked:false`, never a hardcoded agent name), then swaps in the pre-#641 `_driver.ts` (the commit immediately before this fix, `648cd66`) against the SAME running app — no rebuild — and shows `click` on that exact query fail with the real `"timeout waiting for element"` error; restores the fixed driver and shows the same query succeed; then reads again and asserts `checked:true` on that same element — confirming the radio is genuinely SELECTED, not merely that the click returned, closing the exact gap a click landing on a label without checking the radio would otherwise pass through silently.

35. **A journey that passes only on a retry is reported as FLAKED, by name and step, and a failed attempt's evidence is kept (#637).** `scripts/ci/run-journeys-isolated.sh` still retries a failed journey (rule 13, count unchanged), but it used to delete the failed attempt's `FAILED-*.png` and `failure.json` before the retry and the gate only looked for `manifest.json`, so a pass on attempt 2 was a plain green check with nothing left to read. Now `scripts/ci/journeys-evidence.sh` copies each failed attempt's screenshots and `failure.json` to `e2e/journeys-attempts/<journey>/attempt<N>/` and writes `attempt<N>.json` (journey, attempt, outcome, failing step) for every attempt, before the next attempt's cleanup; the `smoke` job uploads that folder as `pane-journey-attempt-evidence`. The pass/fail decision moved from an inline workflow step into `scripts/ci/journeys-gate.sh`, which labels each journey `passed`, `FLAKED` (failed an earlier attempt, has a `manifest.json`), or `FAILED` (no `manifest.json`), prints a table to the job summary, and emits a `::warning` naming the journey, the step, and the attempt for each FLAKED one. `JOURNEYS_STRICT=0` (set in the workflow) keeps FLAKED from failing the job, so pass and fail outcomes are unchanged by this rule; `JOURNEYS_STRICT=1` makes FLAKED exit 1. Both scripts are proven by `scripts/tests/journeys-gate/run-tests.sh` (fixture trees, no app), which the `smoke` job runs before any journey. The FLAKED path cannot be forced in a live run without a test hook in the production script, which is not allowed, so fixtures are its proof until a real flake happens.

36. **Journeys run on every pull request that can change what the app does, behind one check that always reports, `journeys-result`, and a retry never turns a failed journey green (#637).** `e2e-linux.yml` has no `paths` filter on its `pull_request` trigger, so it always starts. The `classify` job first self-tests the classifier, the result gate, and the workflow's own shape (`scripts/tests/journeys-needed/run-tests.sh`), then reads the changed files from git against the pull request's own base commit with `--no-renames` (a renamed file lists both its old and new path) and passes them to `scripts/ci/journeys-needed.sh`. The classifier defaults to "run the journeys" and returns "not applicable" only for an exact bump pull request (read from the shared bump allowlist), a Dependabot pull request (matched by numeric account id), or a list made only of skip-list paths. It exits non-zero on an empty list, and a list that could not be read means "run". `smoke` runs only when `classify` outputs `run == 'true'`. `journeys-result` always runs after `classify` and `smoke` (`if: always()`), so it is never left pending, and `scripts/ci/journeys-result.sh` passes only when the classifier succeeded and either said "not applicable" or `smoke` succeeded. A failed, cancelled, or skipped `smoke` when journeys were needed fails it, and so does a classifier that failed or gave no answer. It writes one plain sentence to the job summary, for example `Not applicable: docs only. No journey needs to run.`, or `FAILED: generate-an-image broke at step 'open-image-generation' on both attempts.` Strict mode is on (`JOURNEYS_STRICT=1`, replacing the `0` rule 35 describes): a journey that failed any attempt and passed a later one is FLAKED and turns the job red, and a journey that passed with no readable first-try attempt record is UNVERIFIED and also turns it red, because a hidden retry cannot be ruled out. The retry stays only so the summary can say "broke" or "flaked". The two paneapp-ai docs preview steps need the `DOCS_APP_CLIENT_ID` and `DOCS_APP_PRIVATE_KEY` secrets, which forks and Dependabot runs do not have, so they run only when both are present; without them the journeys still run and decide the result, and the summary says `docs preview not run: no docs secrets`. Nothing in the repository makes `journeys-result` a required check; that is a separate decision by the maintainer. Proven by `scripts/tests/journeys-needed/run-tests.sh` (classifier cases, the full result truth table, a YAML-parsed shape test of `e2e-linux.yml`, and named mutants of each) and `scripts/tests/journeys-gate/run-tests.sh` (strict mode, missing records, and the real runner run in a sandbox).

**Audit expectations.** A PASS on "every element resolved, every containment check held" is not a PASS on the journey. An audit of a journey opens every image it produced and reads it against that step's own caption — a frame can satisfy every mechanical check above and still not show the thing the caption says it shows.

#### New features

A feature's spec names the journey that covers it (the `Journey:` field in the spec template). A user-facing feature is not complete until that journey exists.

#### Docs build

A template turns each journey's steps into a docs page. On a public release tag, a workflow rebuilds the pages and opens a pull request against the `release` branch of the site repo (`paneapp-ai`). Matt merges it, and merging deploys the site. The workflow can open pull requests but cannot merge.

#### When a journey fails

- A step is retried, and a whole journey is retried once — against a freshly started app with freshly seeded data, same as the journey's first attempt (rule 13). A retry never re-enters whatever state the failed attempt left behind.
- At a bump, the failure is reported in the pass or fail list (see "When journeys run" above for the exact format and both surfaces). This is report only, permanently — the bump PR is never blocked from merging by a failed journey, and there is no flag or planned future change to that.
- At release, a failing journey affects only its own page. That page stays at its last good version, the rest of the docs still rebuild, and the pull request says which page was skipped.

#### Shipped-build safety

Every `PANE_TEST_*` switch (`PANE_TEST_ROOT`, `PANE_TEST_MODE`, `PANE_TEST_DB`) is compiled out of release builds — gated behind `#[cfg(debug_assertions)]` in each of the four functions that read one (`get_pane_root()`, `get_db_path()`, `service_name()`, `get_install_uuid_path()`), the same convention already used for the Playwright plugin's own registration (`lib.rs`). A release build therefore has no code path that reads these variables at all; a debug/test build has the identical override behavior it always had.

A single shared script, called from `release-publish.yml`, `updater-release-assets.yml`, `scripts/build-gateway-dmg.sh`, and `scripts/build.sh`, scans every finished artifact — the app and the gateway, on macOS and Linux, every package format (`.dmg`, `.deb`, `.rpm`, AppImage, `.tar.gz`) — for the literal string `PANE_TEST_` and fails the release the moment it finds one. Because the check matches the switches' *name*, not an enumerated list, a future switch added the same way is caught automatically, without anyone updating this check.

The scan runs per architecture slice on macOS (a universal binary's two slices can differ) and against the binary extracted from each package format, not the compressed package file itself — an AppImage, for example, has to be unpacked first, or the scan sees nothing.

The scan is preflighted and collect-then-fail (a generalization added after run 46189608932's Linux release scan died silently on a missing `cpio` with no verdict ever printed for any of the three artifacts in that job, including one — the AppImage — that was never even reached). Before unpacking anything, the script determines every external tool the artifacts it was actually asked to scan will need and fails up front with one message naming every missing tool, rather than discovering them one at a time mid-scan. It then scans every artifact passed to it in a single invocation; one artifact's extraction or content failure prints a named verdict for that artifact and the scan continues to the rest, exiting non-zero only at the end if any artifact failed. An extraction that errors — a missing-but-expected tool, a corrupt package, any non-zero exit from the unpack step — is always a named failure for that one artifact, never a silent exit and never a pass, and the message always carries the failing tool's own captured error output (never a dropped, silently-empty reason). The one shared place that installs the tooling this preflight requires is `scripts/setup-scan-tools.sh`; every call site runs it first, and none of them install scan tooling on their own.

`.rpm` extraction specifically uses `rpm2archive` (converting to a plain `.tar.gz`, then unpacked with ordinary `tar`), not `rpm2cpio`/`cpio` — `rpm2cpio` cannot represent a zstd-compressed payload, which is the Tauri rpm bundler's own default, in the classic cpio archive format at all, and fails with its own suggestion to use `rpm2archive` instead. `rpm2archive` ships in the same `rpm` package every `.rpm`-touching call site already installs to build the bundle in the first place.

A must-fail scan asserts on the actual named finding text (a `PANE_TEST_*` string or a `tauri_plugin_playwright` symbol), not merely a non-zero exit code — a tooling or extraction failure produces a differently worded line and does not, by itself, satisfy a must-fail expectation. A small permanent test, `scripts/ci-guards/test-g9-detects-test-hooks.sh` (run by `.github/workflows/g9-scan-self-test.yml` on every pull request, in seconds, with no Tauri/pnpm build involved), compiles a tiny throwaway binary containing the same kind of test-hook marker and confirms the scan script fails it with the named finding, then compiles a clean twin and confirms the scan passes it — the regression guard for the scan logic itself that outlives any one PR's temporary proof workflow.

**Known limit:** a test run built in release mode (`cargo test --release`, or a `[profile.release] debug-assertions = true` override) would not have the switches available at all — `#[cfg(debug_assertions)]` ties "can this read `PANE_TEST_*`" to the same flag that gates the Playwright plugin, not to `#[cfg(test)]` specifically. No such build exists anywhere in this repo's CI/scripts today (verified), but the coupling is real and would need to be revisited if one is ever added.

A second, general guard, `scripts/ci-guards/check-release-build-scan-coverage.sh`, checks the other direction: that every release-build invocation in the repo calls the scan above in the same job or script, so a new release-build call site added later can't silently skip it the way the three originally-missed call sites could have.

**Known limit:** that general guard sees release builds in workflow `run:` steps and tracked scripts, and does not see builds invoked through a composite or reusable Action, a Makefile, or a Node script. Today's repo has no release build in any of those three shapes, so the guard covers everything that currently exists — the gap is about what could be added later in one of them.

#### Hosted-provider base-URL resolver (#512)

Before #512, a journey driving the real, compiled app had no way to point a hosted provider (OpenRouter, Venice, Anthropic, Brave Search) at a mock server: every existing provider test seam in this codebase was a `#[cfg(test)]` thread_local carve-out, compiled only inside `cargo test`, invisible to a launched `pane` binary. #512 adds the other kind — a `#[cfg(debug_assertions)]` env-var read, the same convention this section's "Shipped-build safety" subsection already established for `PANE_TEST_ROOT`/`PANE_TEST_MODE`/`PANE_TEST_DB`. It compiles into any debug build, including the e2e app binary a journey launches, and compiles completely out of a release build.

One shared function, `ai::provider::resolve_test_base_url(env_var, production_default)`, is the resolver. Every hosted-provider call site reaches its base URL through a thin, provider-specific wrapper that calls it — `ai::openrouter::openrouter_api_base()` / `venice_api_base()`, `ai::anthropic::anthropic_api_base()`, `ai::web::brave_api_url()`'s fallback — never a bare literal or a direct `std::env::var` read at the call site itself. Each provider's own switch:

- `PANE_TEST_OPENROUTER_BASE_URL`
- `PANE_TEST_VENICE_BASE_URL`
- `PANE_TEST_ANTHROPIC_BASE_URL`
- `PANE_TEST_BRAVE_BASE_URL`

A set-but-empty override is refused exactly like an unset one — never silently resolved to `""`, which would otherwise turn a `format!("{}/models", base)`-shaped call into a relative path instead of erroring loudly or hitting the real provider. Supabase is out of scope (not a chat/completion provider in this sense); Brave Search (web search) is folded in alongside the three chat providers.

Gated behind `#[cfg(debug_assertions)]`: a release binary has no code path that reads any `PANE_TEST_*_BASE_URL` switch at all, and always resolves to the real literal. Caught by the existing G9 release scan (`scripts/check-no-test-hooks-in-binary.sh`) automatically, the same way as every other `PANE_TEST_*` switch — it matches on the name prefix, not an enumerated list.

A regrowth guard, `scripts/ci-guards/check-provider-base-url-resolver.sh` (run by `.github/workflows/provider-base-url-resolver-guard.yml`, with its own permanent self-test, `scripts/ci-guards/test-provider-base-url-resolver-guard.sh`), fails CI if a hosted-provider address — with its request scheme, matching the exact shape a real request-URL literal has always carried in this codebase — is found anywhere in `src-tauri/src/` outside the resolver's own four files (the one place each literal is permitted to live, as the `production_default` argument to its own `resolve_test_base_url()` call) or a test file/directory. This is what stops a future call site from reintroducing a hardcoded literal with no override, the exact defect shape #512 itself fixed at several of the sites it converted.

The pre-existing journeys mock-Ollama override, `MOCK_OLLAMA_ENDPOINT` (`seed_journey_fixture.rs`), is renamed to `PANE_TEST_OLLAMA_BASE_URL` for naming consistency with the family above, and now also goes through `resolve_test_base_url()`. This closes no active hole in a shipped build — `seed_journey_fixture.rs` is `#[cfg(test)]`-gated in its entirety and was never reachable from a release artifact — it's consistency and future-proofing, not a security fix. `.github/workflows/journeys.yml`, `.github/workflows/e2e-linux.yml`, and `scripts/ci/run-journeys-isolated.sh` are updated to the new name.

#### Not covered yet

Video walkthroughs, bots that explore the app freely, and a tool that lets an agent drive the app directly.

---

### Test Isolation Requirements

Tests sharing global state (e.g., `OnceLock<Mutex<...>>` singletons) must be serialized with `#[serial]` from the `serial_test` crate. Parallel test execution with shared mutable state causes mutex poisoning and non-deterministic failures.

**Current serialized test groups:**
- Image cache tests (`ai/chat.rs`) — 4 tests sharing `IMAGE_CACHE` static
- Backup/restore tests (`backup.rs`, `test_backup.rs`) — `#[serial(pane_test_root)]` group; all tests use `MockKeychain` (never the real macOS keychain) and set `PANE_TEST_ROOT` to a per-test `TempDir` (never the real `~/Pane`). RAII `TestRootGuard` handles env-var cleanup on panic. (#2903)
