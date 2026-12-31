//! #470 PR 3: seeds a real `PANE_TEST_DB`/`PANE_TEST_ROOT` fixture so a
//! journey (or, for this PR, the existing `e2e/tests/smoke.spec.ts`) launches
//! past onboarding.
//!
//! Approved mechanism (Matt, per the PR 3 scope doc
//! `2026-11-25-scope-470-pr3-seeded-fixture.md` and its mock-Ollama
//! follow-up, issue #470 comments 7169738403 / 7170104377): seed through the
//! REAL `create_local_agent` command, run before the app launches. No
//! committed database file, no hand-written SQL.
//!
//! #503 round 2 (item 3): a second seeded agent ("Juno", a crew
//! candidate) is added below the same way -- through `upsert_agent`, the
//! other real, already-shipped agent-creation command, never raw SQL
//! either. See that addition's own comment (below, where it's called) for
//! why `upsert_agent` and not a second `create_local_agent` call.
//!
//! Why this is a `#[cfg(test)]` lib unit test and not a `tests/*.rs` Cargo
//! integration test: every `mod` in `lib.rs` is private (`mod agents;`, not
//! `pub mod agents;`), and `lib.rs` has no `pub use` re-exports at all — so
//! `create_local_agent` is simply unreachable from a true integration-test
//! crate (which only sees this crate's public surface). Every existing
//! fixture generator under `tests/` (`build_v73_fixture.rs` et al.) inlines
//! raw SQL for exactly this reason — see that file's own "rather than
//! calling the private pane_lib functions" comment. A `#[cfg(test)]` module
//! declared in `lib.rs` (this file) compiles as part of the crate itself —
//! the same mechanism `agents.rs`'s own
//! `upsert_agent_explicit_runtime_type_tests` module already uses to call
//! `upsert_agent` through its real `#[tauri::command]` signature via
//! `tauri::test::mock_app()` + `DbState`.
//!
//! Onboarding gate traced directly (`notes.rs:3003-3123` ->
//! `ai::runtime_resolution::derive_active_provider_label`,
//! `runtime_resolution.rs:318-349`): it needs exactly one `ai_agents` row
//! with `is_active = 1` and a non-NULL `runtime_type`. It never reads
//! `ai_settings.ollama_endpoint`. `create_local_agent` already writes
//! `IDENTITY.md`/`SOUL.md`/`MEMORY.md` to disk before the DB row (ADR-0039
//! D7), so the filesystem side comes free through the same real command.
//!
//! `ollama_endpoint` is seeded anyway, to an inert fast-refusing address —
//! not because the onboarding gate needs it, but because `lib.rs`'s eager
//! `populate_model_registry_from_provider` background spawn dials whatever
//! `ollama_endpoint` is configured on every launch (detached, fails
//! silently, but a routable-and-silent address would ride out its full 5s
//! timeout on every CI run for no benefit — issue #470 comment 7170104377,
//! §3). `http://127.0.0.1:1` is the exact value `ai/scheduler.rs`'s own
//! existing tests already use for the same reason.
//!
//! #470 PR 4: `ollama_endpoint` now reads `MOCK_OLLAMA_ENDPOINT` first,
//! falling back to the same inert address when it's unset. Additive and
//! backward-compatible — `e2e-linux.yml`'s own smoke-test-only invocation
//! of this test never sets `MOCK_OLLAMA_ENDPOINT`, so it still seeds the
//! inert fast-refusing address exactly as before.
//!
//! #512 (Matt ruling 6): `MOCK_OLLAMA_ENDPOINT` is renamed to
//! `PANE_TEST_OLLAMA_BASE_URL` — the same `PANE_TEST_<PROVIDER>_BASE_URL`
//! family every other hosted-provider switch in this PR uses — and routed
//! through the same resolver (`ai::provider::resolve_test_base_url`),
//! gated the same way (`#[cfg(debug_assertions)]`), even though this whole
//! file already only compiles under `#[cfg(test)]` (belt-and-suspenders
//! consistency, not a behavior change: `cargo test` builds are debug
//! builds in every CI/script invocation this repo has today — the same
//! known limit `docs/spec/testing.md` §25.13 already documents). The
//! journeys workflow steps (`journeys.yml`, `e2e-linux.yml`) are updated to
//! set the new name — see those files' own comments. The journeys step sets
//! it to a real, locally-bound mock Ollama server (`e2e/journeys/mock-
//! ollama.mjs`) before running this same seed step, so the voluntary
//! create-agent flow's model picker (`fetch_available_models` ->
//! `fetch_ollama_models` -> `GET {endpoint}/api/tags`) gets a real,
//! fixed-response model list instead of an instant `ECONNREFUSED`.
//!
//! #470 PR 474 round 3 (Reed's Ruling 3): this test now loads the crsqlite
//! extension before running migrations, the same way the real binary does.
//! Before this fix, `init_database(None)` stamped the fresh test DB at the
//! current `SCHEMA_VERSION` with CRR never enabled on any table; the real
//! `pane` binary launched next *with* the extension, saw a schema version
//! that already matched, skipped migration entirely, and `verify_crr_tables`
//! (the migration-skip path's own sanity check) then failed for `projects`
//! — a real `[CRITICAL] Migration failed: CRR verification failed` line in
//! `pane-test.log`, caused by this fixture's own shortcut, not a shipping
//! defect (a genuine fresh install always loads the extension from its
//! first launch, so it can never reach this state). Fixed by passing
//! `Some(crsqlite_path)` to the exact same `database::init_database` the
//! real binary calls, instead of `None` -- the loading mechanism itself
//! (`database::load_crsqlite_extension`, reached through `init_database`)
//! is reused completely unchanged; only *locating* the `.so`/`.dylib` on
//! disk needed test-specific handling, and even that is empirically
//! verified against the real binary's own resolution below, not guessed.
//!
//! Resolving the path: `lib.rs`'s `.setup()` calls
//! `app.path().resource_dir()` (a real `AppHandle`, which this
//! `#[cfg(test)]` module never has) then joins `"resources"` +
//! `CRSQLITE_FILENAME`. Checked empirically rather than assumed: the
//! compiled `pane` debug binary itself prints `✓ Loaded cr-sqlite
//! extension from ".../target/debug/resources/crsqlite.dylib"` on a real
//! launch, confirming `app.path().resource_dir()` resolves to
//! `target/debug` for that binary (exe's own parent dir) --
//! `tauri::test::mock_app()`'s `resource_dir()` does NOT reproduce this:
//! probed directly, it returns `target/debug/resources` already (one
//! level too deep for the same `.join("resources")` lib.rs applies,
//! confirmed by a scratch probe test, output discarded). A `cargo test
//! --lib` binary's own `current_exe()` also sits one level deeper than the
//! real `pane` binary's (`target/debug/deps/pane_lib-<hash>`, not
//! `target/debug/pane`), for the unrelated reason that cargo nests test
//! binaries under `deps/`. `crsqlite_resource_path()` below walks up from
//! `current_exe()` far enough to land on whichever ancestor directory
//! actually has a `resources/<FILENAME>` sitting in it on disk (populated
//! by `tauri-build`'s build script during `cargo build`, confirmed to run
//! for a plain `cargo build`/`cargo test`, not only `tauri build`) --
//! landing on the exact same `target/<profile>/resources/<FILENAME>` file
//! the real binary itself loads, regardless of which nesting depth this
//! particular test binary happens to sit at. This is locating a file on
//! disk, not reimplementing or stubbing the extension load itself.
//!
//! Run with (from `src-tauri/`):
//!   cargo test --lib seed_journey_fixture -- --ignored --nocapture
//!
//! `#[ignore]`: never swept into the default `cargo test` run (`ci.yml`) —
//! this test mutates a real on-disk DB file at `PANE_TEST_DB` and is meant
//! to run exactly once, as its own CI step in `e2e-linux.yml`, immediately
//! before Pane launches against that same path.

#[cfg(test)]
mod tests {
    use crate::agents::{create_local_agent, upsert_agent, CreateAgentRequest, CreateLocalAgentRequest};
    use crate::ai::connections::ai_configure_and_save;
    use crate::database::{self, DbState};
    use crate::notes::{create_note, CreateNoteRequest};
    use crate::projects::{
        create_folder_internal, create_project_internal, CreateFolderRequest, CreateProjectRequest,
    };
    use rusqlite::Connection;
    use std::path::PathBuf;
    use tauri::Manager;

    // `#[cfg(target_os)]` filenames match lib.rs's own
    // `CRSQLITE_FILENAME` constants verbatim -- same three platforms,
    // same names, same `tauri.conf.json` `bundle.resources` entries.
    #[cfg(target_os = "macos")]
    const CRSQLITE_FILENAME: &str = "crsqlite.dylib";
    #[cfg(target_os = "linux")]
    const CRSQLITE_FILENAME: &str = "crsqlite.so";
    #[cfg(target_os = "windows")]
    const CRSQLITE_FILENAME: &str = "crsqlite.dll";

    /// Finds the crsqlite extension file this test binary's own build
    /// produced, by walking up from `current_exe()` -- see this module's
    /// doc comment above for why a fixed join count (what `lib.rs` itself
    /// uses against a real `AppHandle`) doesn't transfer to a `cargo test`
    /// binary, and why this is locating a file, not reimplementing how
    /// it's loaded. Bounded at 6 ancestors so a genuine absence (resources
    /// never built) fails fast with `None` instead of walking to `/`.
    fn crsqlite_resource_path() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        exe.ancestors().skip(1).take(6).find_map(|dir| {
            let candidate = dir.join("resources").join(CRSQLITE_FILENAME);
            candidate.exists().then_some(candidate)
        })
    }

    /// Inert, fast-refusing: nothing is bound on port 1, so a connection
    /// attempt gets `ECONNREFUSED` near-instantly on Linux rather than
    /// riding out a timeout. Same value `ai/scheduler.rs`'s own tests
    /// already use for this purpose (e.g. its `http://127.0.0.1:1` seeds).
    const INERT_OLLAMA_ENDPOINT: &str = "http://127.0.0.1:1";

    // #470 seed hardening (Piece 2 -- docs/spec/testing.md §25.13 rule 16):
    // the full set of capability tokens this function recognises in
    // `PANE_JOURNEY_SEED_REQUIREMENTS`. This is the single source of truth
    // both the dispatch below and `validate_capability_known`'s own
    // self-tests are checked against -- adding a capability means adding
    // a token here AND a dispatch arm further down; neither alone is
    // enough. The seed itself never reads a journey's NAME, only these
    // tokens -- `run-journeys-isolated.sh` is the one place that resolves
    // a journey name to a capability list, via
    // `e2e/journeys/seed-requirements.json`.
    // #470 notifications journey: a second token, "due-tasks-seeded" --
    // see the dispatch arm below (gated the same `seed_requirements.
    // iter().any(...)` way "openrouter-connected" already is) for what it
    // creates and why.
    // #585 PR 1 (tester panel plumbing, item 1): "anthropic-connected" --
    // modeled directly on "openrouter-connected" above, per Matt's ruling
    // on issue #585 ("Capability name: anthropic-connected") and Reed's
    // rescope (item 6, "Setup per tester"): "a new KNOWN_SEED_CAPABILITIES
    // entry, a new dispatch arm mirroring the openrouter-connected one."
    // #1409: "docs-demo-seeded" -- the data the categories, folders, pinned
    // notes, templates, and projects walkthroughs start from.
    const KNOWN_SEED_CAPABILITIES: &[&str] = &[
        "openrouter-connected",
        "due-tasks-seeded",
        "anthropic-connected",
        "docs-demo-seeded",
        // #1411: a project with a few facts, the Smart Features settings the
        // memory walkthrough starts from, and the stand-in's `localhost`
        // address for the smart features walkthrough.
        "memory-facts-seeded",
        "ollama-extraction-on",
        "ollama-local-endpoint",
        // #1411: the one background job of the connections walkthrough.
        "connection-job-seeded",
    ];

    /// #585 PR 1 (item 2, the leak proof): a deliberately fake, obviously-
    /// not-real marker string -- NEVER a real Anthropic key. Read from the
    /// one shared text file both this seed step and the permanent leak-
    /// scan script (`scripts/ci/assert-no-key-leak.sh`) use, so the two
    /// sides can never drift apart into scanning for a different literal
    /// than the one actually seeded. `include_str!` embeds the file's
    /// bytes at COMPILE time (this whole module is `#[cfg(test)]`, so
    /// that compilation only ever happens for a `cargo test` binary,
    /// never a release build -- see this file's own module doc and #487's
    /// gating convention); `.trim()` drops the trailing newline a normal
    /// text file ends with, keeping the lifetime `'static` (`str::trim`
    /// returns a sub-slice of its input, never a new allocation).
    ///
    /// Never sent over the network and never logged: `ai_configure_and_save`'s
    /// own "anthropic"/"openrouter" branch (ai/connections.rs) writes the
    /// key straight to the OS keychain and makes NO network call -- the
    /// exact same safety the sibling "openrouter-connected" arm below
    /// already relies on for its own hardcoded placeholder
    /// ("sk-or-test-fixture-0000000000000000"). This fixture never prints
    /// the key itself anywhere (see the dispatch arm's own `eprintln!`
    /// calls further down -- agent id/name/runtime_type only, same
    /// discipline the openrouter arm already holds itself to).
    fn anthropic_leak_scan_marker_key() -> &'static str {
        include_str!("../../scripts/ci/leak-scan-marker.txt").trim()
    }

    /// #585 seed-env PR: resolves the value this dispatch arm hands to
    /// `ai_configure_and_save("anthropic", ...)` -- `PANE_TEST_ANTHROPIC_KEY`
    /// read straight from this process's own environment when the caller
    /// sets it (non-empty; #3057 "empty is not zero" -- a set-but-empty
    /// override is refused exactly like unset, never treated as "use the
    /// empty string"), falling back to the existing
    /// `anthropic_leak_scan_marker_key()` fake marker otherwise. Unset is
    /// every pre-existing invocation of this test (`leak-scan-proof.yml`'s
    /// job, any future journey that requests `"anthropic-connected"` without
    /// setting this var, and this file's own self-tests below that don't
    /// touch it) -- for all of those, this function returns byte-identical
    /// output to before this change existed.
    ///
    /// Named `PANE_TEST_ANTHROPIC_KEY` per
    /// `docs/testing/agent-panel/product-profile.md`'s own "Secret names"
    /// line (#585 PR 1, item 3 -- named there, wired here for the first
    /// time): "the real key Pane's own seed subprocess reads from its own
    /// environment to seed the `anthropic-connected` capability for real."
    /// A real key CAN reach this function through that variable in a future
    /// tester-panel run -- this function's own shape is what keeps that
    /// safe: it returns the SOURCE NAME (a fixed, non-secret string) as a
    /// value independent of the key itself, so every caller below can log
    /// "which source was used" without ever touching, let alone logging,
    /// the second element of the tuple. §25.13 rule 25's own leak
    /// discipline (never print/log/hash/measure the key) is extended by
    /// this change to cover a REAL key arriving this way, not only the
    /// fake marker it used to always be -- never relaxed.
    fn anthropic_connected_key() -> (&'static str, String) {
        match std::env::var("PANE_TEST_ANTHROPIC_KEY") {
            Ok(value) if !value.is_empty() => ("env var PANE_TEST_ANTHROPIC_KEY", value),
            _ => (
                "fake marker (PANE_TEST_ANTHROPIC_KEY unset)",
                anthropic_leak_scan_marker_key().to_string(),
            ),
        }
    }

    /// #585 PR A (seed-agent-model): resolves the MODEL value this
    /// dispatch arm hands to the "Sable" agent's own `upsert_agent` call
    /// below -- `PANE_TEST_ANTHROPIC_MODEL`, read straight from this
    /// process's own environment, following the exact
    /// `PANE_TEST_ANTHROPIC_<THING>` naming family `anthropic_connected_key()`'s
    /// own `PANE_TEST_ANTHROPIC_KEY` (the #585 seed-env PR, §25.13 rule
    /// 27) already established -- chosen for that naming consistency per
    /// this PR's own brief, which also requires reporting the exact name
    /// chosen so `pane-tester-panel` PR B reads the same one.
    ///
    /// `#3057` "empty is not zero": a set-but-empty override is refused
    /// exactly like unset, never treated as "use the empty string."
    /// Unset is every pre-existing invocation of this test -- ten
    /// already-merged journeys share this fixture
    /// (`e2e/journeys/seed-requirements.json`), none of which has ever
    /// set this variable, and none of which has ever sent a real chat
    /// turn through Sable -- so this function returns byte-identical
    /// `None` for every one of them, and `upsert_agent`'s own
    /// `model: None` write is therefore byte-identical to what this file
    /// wrote before this PR existed. This is the regression guard this
    /// PR's own CI proof (`.github/workflows/anthropic-model-seed-proof.yml`)
    /// confirms directly, not merely asserts in prose.
    ///
    /// Reading an env var the CALLER supplies, never inventing one, is
    /// the same boundary `ai/connections.rs:201`'s own "No hardcoded
    /// model defaults -- model is set by user picker, not fabricated
    /// here" comment draws for `ai_configure_and_save` -- this function
    /// draws it the same way for the seed fixture: a model reaching
    /// Sable through this path always came from a real caller's own
    /// environment (a human running this test locally, or a CI workflow
    /// step), never a value this file picked on its own.
    ///
    /// Not a secret: a model id is a public string (the same literal
    /// `tester-panel.yml`'s own `model: "claude-sonnet-5-5"` input // CI-ALLOW: hardcoded-model
    /// already carries in the companion `pane-tester-panel` repo) -- this
    /// function's result is logged, and folded into `seed-manifest.json`,
    /// without any of `anthropic_connected_key()`'s source-name-only
    /// discipline, because there is nothing here that discipline exists
    /// to protect.
    fn anthropic_model_override() -> Option<String> {
        std::env::var("PANE_TEST_ANTHROPIC_MODEL")
            .ok()
            .filter(|s| !s.is_empty())
    }

    #[cfg(test)]
    mod anthropic_model_override_tests {
        use super::*;
        use serial_test::serial;

        // Same RAII shape as `anthropic_connected_key_tests`'s own
        // `EnvVarGuard` above -- a separate, local copy (not shared)
        // because this module touches a DIFFERENT env var
        // (`PANE_TEST_ANTHROPIC_MODEL`, never `PANE_TEST_ANTHROPIC_KEY`)
        // and is scoped to its own `#[serial(...)]` lock so it never
        // contends with that unrelated group.
        struct EnvVarGuard {
            key: &'static str,
            prior: Option<String>,
        }

        impl EnvVarGuard {
            fn set(key: &'static str, value: &str) -> Self {
                let prior = std::env::var(key).ok();
                std::env::set_var(key, value);
                Self { key, prior }
            }

            fn unset(key: &'static str) -> Self {
                let prior = std::env::var(key).ok();
                std::env::remove_var(key);
                Self { key, prior }
            }
        }

        impl Drop for EnvVarGuard {
            fn drop(&mut self) {
                match &self.prior {
                    Some(v) => std::env::set_var(self.key, v),
                    None => std::env::remove_var(self.key),
                }
            }
        }

        // Non-vacuity, direction 1: unset must resolve to `None` --
        // byte-identical to this fixture's pre-this-PR behavior (Sable's
        // `model` field was a hardcoded `None` literal before this PR).
        #[test]
        #[serial(pane_test_anthropic_model_env)]
        fn anthropic_model_override_unset_is_none() {
            let _guard = EnvVarGuard::unset("PANE_TEST_ANTHROPIC_MODEL");
            assert_eq!(anthropic_model_override(), None);
        }

        // Non-vacuity, direction 2: a set, non-empty override must win.
        #[test]
        #[serial(pane_test_anthropic_model_env)]
        fn anthropic_model_override_set_wins() {
            let _guard = EnvVarGuard::set("PANE_TEST_ANTHROPIC_MODEL", "claude-sonnet-5-5"); // CI-ALLOW: hardcoded-model
            assert_eq!(
                anthropic_model_override(),
                Some("claude-sonnet-5-5".to_string()) // CI-ALLOW: hardcoded-model
            );
        }

        // #3057 "empty is not zero": a set-but-EMPTY override must be
        // refused exactly like unset, never treated as "use the empty
        // string" -- same bar `anthropic_connected_key_tests`' own
        // `anthropic_connected_key_empty_falls_back_to_marker` already
        // holds the sibling key resolver to.
        #[test]
        #[serial(pane_test_anthropic_model_env)]
        fn anthropic_model_override_empty_is_none() {
            let _guard = EnvVarGuard::set("PANE_TEST_ANTHROPIC_MODEL", "");
            assert_eq!(anthropic_model_override(), None);
        }
    }

    #[cfg(test)]
    mod anthropic_connected_key_tests {
        use super::*;
        use serial_test::serial;

        // These touch real process env state, so they're `#[serial]`-
        // grouped with an RAII guard that restores the prior value on
        // panic -- the same discipline `ai/provider.rs`'s
        // `provider_base_url_resolver_tests` module already established
        // for `resolve_test_base_url`'s own env-read tests (#512). Scoped
        // to its own `#[serial(...)]` key so it never contends with that
        // unrelated group's lock.
        struct EnvVarGuard {
            key: &'static str,
            prior: Option<String>,
        }

        impl EnvVarGuard {
            fn set(key: &'static str, value: &str) -> Self {
                let prior = std::env::var(key).ok();
                std::env::set_var(key, value);
                Self { key, prior }
            }

            fn unset(key: &'static str) -> Self {
                let prior = std::env::var(key).ok();
                std::env::remove_var(key);
                Self { key, prior }
            }
        }

        impl Drop for EnvVarGuard {
            fn drop(&mut self) {
                match &self.prior {
                    Some(v) => std::env::set_var(self.key, v),
                    None => std::env::remove_var(self.key),
                }
            }
        }

        // Non-vacuity, direction 1: unset must fall through to the
        // existing fake marker -- byte-identical to this function's
        // pre-#585-seed-env behavior. Compared as a boolean
        // (`==`/`assert!`, never `assert_eq!`) so even a FAILING run never
        // formats either string into the panic message -- the fake marker
        // is a fixture, not a secret, but this test's own shape should
        // hold itself to the same discipline the real key's path must
        // follow, not a looser one just because today's value happens to
        // be safe to print.
        #[test]
        #[serial(pane_test_anthropic_key_env)]
        fn anthropic_connected_key_unset_falls_back_to_marker() {
            let _guard = EnvVarGuard::unset("PANE_TEST_ANTHROPIC_KEY");
            let (source, value) = anthropic_connected_key();
            assert_eq!(source, "fake marker (PANE_TEST_ANTHROPIC_KEY unset)");
            assert!(
                value == anthropic_leak_scan_marker_key(),
                "unset PANE_TEST_ANTHROPIC_KEY must resolve to the existing fake marker, verbatim"
            );
        }

        // Non-vacuity, direction 2: a set, non-empty override must win,
        // and must be reported as having come from the env var source --
        // the distinctness that makes the CI proof (a second, made-up
        // marker threaded through this same variable) non-vacuous: if
        // this test used the SAME literal as the fake marker, it could
        // never tell "the env path ran" apart from "the env read silently
        // no-op'd and the default fell through" by coincidence.
        // Same `include_str!` single-source-of-truth shape
        // `anthropic_leak_scan_marker_key()` already established for the
        // FIRST marker: this file and the permanent CI proof
        // (`scripts/ci/assert-anthropic-env-key-no-leak.sh`) both read
        // `scripts/ci/leak-scan-marker-env-proof.txt` so the literal this
        // test exercises and the literal the CI workflow actually threads
        // through `PANE_TEST_ANTHROPIC_KEY` can never drift apart.
        fn second_marker_key() -> &'static str {
            include_str!("../../scripts/ci/leak-scan-marker-env-proof.txt").trim()
        }

        #[test]
        #[serial(pane_test_anthropic_key_env)]
        fn anthropic_connected_key_set_wins_and_reports_env_source() {
            let selftest_marker = second_marker_key();
            assert_ne!(
                selftest_marker,
                anthropic_leak_scan_marker_key(),
                "the second marker must be distinct from the existing fake marker, or this test \
                 (and the CI proof sharing this same file) could not tell the env path apart \
                 from the default silently falling through"
            );
            let _guard = EnvVarGuard::set("PANE_TEST_ANTHROPIC_KEY", selftest_marker);
            let (source, value) = anthropic_connected_key();
            assert_eq!(source, "env var PANE_TEST_ANTHROPIC_KEY");
            assert!(
                value == selftest_marker,
                "a set PANE_TEST_ANTHROPIC_KEY must win over the fake marker, verbatim"
            );
        }

        // #3057 "empty is not zero": a set-but-EMPTY override must be
        // refused exactly like unset, never treated as "use the empty
        // string" -- same bar `resolve_test_base_url_empty_override_
        // falls_through_to_default` already holds `ai/provider.rs`'s own
        // resolver to.
        #[test]
        #[serial(pane_test_anthropic_key_env)]
        fn anthropic_connected_key_empty_falls_back_to_marker() {
            let _guard = EnvVarGuard::set("PANE_TEST_ANTHROPIC_KEY", "");
            let (source, value) = anthropic_connected_key();
            assert_eq!(source, "fake marker (PANE_TEST_ANTHROPIC_KEY unset)");
            assert!(value == anthropic_leak_scan_marker_key());
        }
    }

    /// §25.13 rule 16: the seed fails BY NAME, not a generic parse error
    /// and not silence, when `PANE_JOURNEY_SEED_REQUIREMENTS` carries a
    /// token this function has never heard of -- a typo in
    /// `e2e/journeys/seed-requirements.json`, or a capability a future
    /// journey author invents without adding its own dispatch arm, is
    /// caught here rather than seeding nothing and failing some other,
    /// unrelated way several steps later. See the two self-tests directly
    /// below for both directions: every recognised capability validates,
    /// and an unrecognised one fails naming itself.
    fn validate_capability_known(token: &str) -> Result<(), String> {
        if KNOWN_SEED_CAPABILITIES.contains(&token) {
            Ok(())
        } else {
            Err(format!(
                "unrecognised seed capability \"{token}\" (known: {KNOWN_SEED_CAPABILITIES:?}) \
                 -- check e2e/journeys/seed-requirements.json for a typo, or add this token's \
                 dispatch arm (and an entry in KNOWN_SEED_CAPABILITIES) if it's a genuinely new \
                 capability."
            ))
        }
    }

    /// Non-vacuity, direction 1 (#547's own bar): every capability this
    /// module claims to recognise must actually validate as known.
    #[test]
    fn validate_capability_known_accepts_every_recognised_capability() {
        for capability in KNOWN_SEED_CAPABILITIES {
            assert!(
                validate_capability_known(capability).is_ok(),
                "a capability listed in KNOWN_SEED_CAPABILITIES must itself validate as known: \
                 {capability}"
            );
        }
    }

    /// #1411: the memory, smart features, and backup walkthroughs each ask
    /// for seed data, and every capability they name is one this file knows.
    #[test]
    fn seed_requirements_for_the_1411_walkthroughs_name_known_capabilities() {
        let requirements: std::collections::HashMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../e2e/journeys/seed-requirements.json"))
                .expect("seed-requirements.json parses");
        for journey in ["backup-and-restore", "memory-system", "smart-features", "connections"] {
            let wanted = requirements
                .get(journey)
                .unwrap_or_else(|| panic!("{journey} has no seed requirement"));
            assert!(!wanted.is_empty(), "{journey} asks for nothing");
            for capability in wanted {
                validate_capability_known(capability).expect("known capability");
            }
        }
    }

    /// Non-vacuity, direction 2: an unrecognised token fails, and fails
    /// BY NAME -- reverting `validate_capability_known` to unconditionally
    /// return `Ok(())` (the vacuous shape) fails exactly this assertion,
    /// which is the point of asserting both directions rather than only
    /// the accepting one.
    #[test]
    fn validate_capability_known_fails_by_name_on_an_unrecognised_token() {
        let err = validate_capability_known("totally-bogus-capability")
            .expect_err("an unrecognised capability must fail, not silently pass");
        assert!(
            err.contains("totally-bogus-capability"),
            "the failure must name the unrecognised capability -- got: {err}"
        );
    }

    // #470 PR 4: `#[tokio::test]`, not `#[test]` -- the one new step this
    // PR adds (the openrouter credential write below) calls the real
    // `ai_configure_and_save` tauri command, which is `async fn` (it's the
    // same command `ai/connections.rs`'s own `#[tokio::test]`-annotated
    // tests already call this exact way, e.g.
    // `test_venice_save_must_not_steal_default_from_foreign_provider`).
    // Every pre-existing call in this function (`create_local_agent`,
    // `upsert_agent`, `database::*`) is a plain sync fn -- calling a sync
    // fn from inside an async fn body needs no `.await` and behaves
    // identically to before; only the one new call needed the switch.
    #[tokio::test]
    #[ignore] // Run manually / as its own CI step -- see module doc comment.
    async fn seed_journey_fixture() {
        // This file is a lib unit test, not a `tests/*.rs` integration
        // test, so `get_pane_root()`'s own `#[cfg(test)]` panic guard
        // (database.rs) IS compiled in and active for this binary -- but
        // `get_db_path()` has no equivalent panic guard for
        // PANE_TEST_MODE/PANE_TEST_DB (it just `eprintln!`s and silently
        // falls back to the production DB path), so this test asserts all
        // three explicitly before touching anything, rather than relying on
        // that asymmetry.
        let test_root = std::env::var("PANE_TEST_ROOT").unwrap_or_default();
        assert!(
            !test_root.is_empty(),
            "PANE_TEST_ROOT must be set (non-empty) before running seed_journey_fixture -- \
             refusing to seed a real path. e2e-linux.yml sets this at job level; set it \
             yourself if running locally."
        );
        let test_mode = std::env::var("PANE_TEST_MODE").unwrap_or_default();
        assert_eq!(
            test_mode, "1",
            "PANE_TEST_MODE must be \"1\" before running seed_journey_fixture -- without it, \
             database::get_db_path() silently falls back to the production DB path."
        );
        let test_db = std::env::var("PANE_TEST_DB").unwrap_or_default();
        assert!(
            !test_db.is_empty(),
            "PANE_TEST_DB must be set before running seed_journey_fixture -- without it, \
             database::get_db_path() silently falls back to the production DB path."
        );

        // #470 seed hardening (Piece 2): the capability (never the journey
        // name -- this function has no idea which journey, if any, is
        // about to run) that THIS process's caller requested, resolved by
        // `run-journeys-isolated.sh` from `e2e/journeys/seed-requirements.json`
        // and handed across the process boundary as a plain comma-
        // separated env var. Unset/empty (every pre-#470-seed-hardening
        // invocation, and every journey that declares no requirement)
        // requests nothing extra -- Scout/Juno still seed unconditionally
        // below, unaffected.
        let seed_requirements: Vec<String> = std::env::var("PANE_JOURNEY_SEED_REQUIREMENTS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();

        // §25.13 rule 16: fail immediately and by name on a capability
        // this function doesn't recognise -- before touching the
        // database, before anything else. See `validate_capability_known`
        // and its own two self-tests above.
        for capability in &seed_requirements {
            if let Err(e) = validate_capability_known(capability) {
                panic!("seed_journey_fixture: {e}");
            }
        }

        // Step 1: the exact migration path the app itself runs on first
        // launch (`init_database` -> `init_database_with_progress` ->
        // `run_migrations`), at the exact `PANE_TEST_DB` path the app will
        // open next. Round 3: `Some(crsqlite_path)`, not `None` -- CRR
        // tracking DOES matter here even though the onboarding gate itself
        // never reads it, because the REAL `pane` binary launches next
        // *with* this same extension loaded (`lib.rs`'s `.setup()`); a
        // schema stamped without CRR enabled, read back by a connection
        // that has the extension loaded, is exactly the mismatch Reed's
        // Ruling 3 traced to the `[CRITICAL]` log line -- see this file's
        // module doc comment above. Every OTHER `run_migrations` unit test
        // in this crate (including `upsert_agent_explicit_runtime_type_
        // tests::setup()` in agents.rs) stays on the no-extension shape
        // deliberately: none of them launch the real compiled binary
        // against their DB afterward, so none of them can hit this
        // mismatch -- this fixture is the one caller where it matters.
        let crsqlite_path = crsqlite_resource_path();
        assert!(
            crsqlite_path.is_some(),
            "seed_journey_fixture: could not find {CRSQLITE_FILENAME} under any ancestor \
             of {:?} -- `cargo build` (which copies tauri.conf.json's bundle.resources via \
             tauri-build's build script) must run before this test.",
            std::env::current_exe()
        );
        let conn: Connection = database::init_database(crsqlite_path)
            .expect("seed_journey_fixture: init_database failed");

        let app = tauri::test::mock_app();
        app.manage(DbState::new(conn));

        // Step 2: the real `create_local_agent` command -- not a raw
        // INSERT. Writes the `ai_agents` row (is_default=1 because it is the
        // first agent, #1295; is_active=1,
        // runtime_type='ollama' -- the onboarding gate's exact requirement,
        // confirmed by the literal INSERT in create_local_agent_impl) AND
        // IDENTITY.md/SOUL.md/MEMORY.md on disk under
        // PANE_TEST_ROOT/.pane/system/{workspace_path}/, both for free, via
        // the same code path the frontend's AgentCreateOverlay calls.
        let db_state = app.state::<DbState>();
        // #470 PR 474 round 2: a natural name, not "Test"/"Fixture"/"Seed" --
        // these screenshots become docs pages, and a test-shaped agent name
        // sitting next to the journey's own freshly-created "Research Agent"
        // undermines the page. "Scout" reads like a name a real user would
        // actually give a default assistant.
        let agent = create_local_agent(
            CreateLocalAgentRequest {
                name: "Scout".to_string(),
                model: Some("llama3.2".to_string()), // CI-ALLOW: hardcoded-model
                description: None,
                runtime_type: "ollama".to_string(),
                make_default: false,
            },
            db_state,
        )
        .expect("seed_journey_fixture: create_local_agent failed");

        assert!(agent.is_default, "seeded agent must be is_default=1 (onboarding gate's precedence path)");
        assert!(agent.is_active, "seeded agent must be is_active=1 (onboarding gate's exact requirement)");
        assert_eq!(
            agent.runtime_type.as_deref(),
            Some("ollama"),
            "seeded agent must have a non-NULL runtime_type (onboarding gate's exact requirement)"
        );

        // Step 2b (#503 round 2, item 3): a second seeded agent, a real
        // crew candidate -- so the `captain-and-crew` journey shows an
        // actual crew pick instead of describing an empty crew section's
        // hypothetical "if you have any" (Matt's ruling, PR #503 round
        // 2). Added via `upsert_agent`, never raw SQL. Scout must stay the
        // pre-selected default/captain for `create-an-agent`,
        // `connect-anthropic` and `connect-venice` (every other journey sharing
        // this one fixture).
        // `upsert_agent`'s INSERT never touches another row's
        // `is_default` and defaults its own to `false` when the request
        // omits it (`request.is_default.unwrap_or(false)`, agents.rs) --
        // exactly "add a second agent" with no side effect on the first.
        // `is_active` isn't in `upsert_agent`'s INSERT column list at all;
        // it rides the `ai_agents` table's own `is_active INTEGER NOT
        // NULL DEFAULT 1` (confirmed against the schema in this same
        // crate's test fixtures), so the new row is active without this
        // function writing that column itself.
        //
        // "Juno", not another "Scout"-adjacent name -- reads like a real
        // second teammate in the eventual docs screenshot, same "a real
        // user would actually give this" bar `create_local_agent`'s own
        // "Scout" rename comment above already sets. Same runtime_type
        // ('ollama') as Scout so it rides the exact same already-seeded
        // connection (`ollama_endpoint`, below) and actually surfaces as a
        // connected crew candidate in `NewSessionSheet.svelte`'s picker --
        // a different, unconnected runtime_type would never appear there
        // at all, defeating the point of seeding it.
        let db_state_crew = app.state::<DbState>();
        let crew_agent = upsert_agent(
            CreateAgentRequest {
                name: "Juno".to_string(),
                role: None,
                description: None,
                model: Some("llama3.2".to_string()), // CI-ALLOW: hardcoded-model
                is_default: None,
                workspace_path: None,
                source: Some("ai_created".to_string()),
                runtime_type: Some("ollama".to_string()),
            },
            db_state_crew,
        )
        .expect("seed_journey_fixture: upsert_agent (crew candidate) failed");

        assert!(
            !crew_agent.is_default,
            "crew candidate must NOT be is_default -- Scout must stay the pre-selected captain \
             every other journey sharing this fixture also depends on"
        );
        assert!(
            crew_agent.is_active,
            "crew candidate must be is_active=1 (ai_agents table DEFAULT) so it actually appears \
             as a connected crew candidate, not merely exist as a row"
        );
        assert_eq!(
            crew_agent.runtime_type.as_deref(),
            Some("ollama"),
            "crew candidate must share Scout's runtime_type -- a different, unconnected runtime \
             would never surface in NewSessionSheet's picker at all"
        );

        // #470 seed hardening (Piece 2): one outcome recorded per
        // REQUESTED capability (never per journey -- this function still
        // has no idea which journey, if any, is running), written to
        // `seed-manifest.json` below so `_runner.ts`'s pre-flight check
        // can fail a journey immediately and by name instead of a UI
        // timeout discovering the same gap several steps later.
        // #585 PR A (seed-agent-model): the Ok side now carries
        // `Option<String>` instead of bare `()` -- an optional per-
        // capability metadata slot, folded into `seed-manifest.json`'s
        // existing `"status": "ok"` object as a `"model"` key when
        // `Some`, omitted when `None`. Every PRE-EXISTING success push
        // below (openrouter-connected, due-tasks-seeded) passes `Ok(None)`
        // -- byte-identical manifest output to before this change. Only
        // the NEW anthropic-connected success push (below) ever passes
        // `Ok(Some(model))`, so this is additive, not a second outcome
        // channel (rule 16's own "never a second outcome channel" bar).
        let mut capability_outcomes: Vec<(String, Result<Option<String>, String>)> = Vec::new();

        // Step 2c (#470 PR 4): the THIRD seeded agent, "Lumen" -- needed
        // only by the `generate-an-image` journey. §39.2's Settings -> AI
        // -> Image generation Provider dropdown is empty until a
        // CONNECTED OpenRouter or Venice agent exists ("Only connected
        // providers that offer image models are listed" --
        // Settings.svelte); Scout/Juno are both 'ollama', which §39.1
        // deliberately excludes (Ollama has no HTTP image API). Two parts,
        // both via real command paths, never raw SQL:
        //
        //   (a) `ai_configure_and_save("openrouter", ...)` -- the SAME
        //   command `ai_configure_and_save`'s own existing tests call
        //   (connections.rs) and the real Save button in Settings ->
        //   Provider Connections calls. Reed's #512 finding (PR 4 scope
        //   doc, § "PR 4"): for "openrouter"/"anthropic" this writes the
        //   keychain credential + a `{runtime}_configured_at` marker and
        //   makes NO network call (`fetch_oc_agent_model` is only reached
        //   on the "openclaw" arm) -- so the fake key below is never sent
        //   anywhere, same safety connect-anthropic/connect-venice's own
        //   never-click-Test/Add discipline already relies on, just
        //   reached through a different command.
        //
        //   (b) `upsert_agent` with `runtime_type: "openrouter"` -- same
        //   mechanism Juno (above) already uses for a non-default second
        //   agent, never `create_local_agent` again (would steal Scout's
        //   `is_default`).
        //
        // Deliberately NON-FATAL, unlike every seed step above: this is
        // the FIRST fixture step in this file to need a REAL (non-mock)
        // OS keychain round trip -- `write_provider_key`
        // (credential_migration.rs) always goes through `RealKeychain`
        // (`keychain.rs`'s `MockKeychain`/`KEYCHAIN_OVERRIDE` test-double
        // path is `#[cfg(test)]`-gated OUT of a real `pane` binary, same
        // as every other provider's credential write), which on Linux is
        // `keyring::Entry` over the D-Bus Secret Service
        // (`sync-secret-service`, Cargo.toml) -- a service this repo's CI
        // has never had to start before now (Scout/Juno are both
        // credential-free `ollama` rows). The CI workflow steps this PR
        // adds (`.github/workflows/e2e-linux.yml`/`journeys.yml`, "Start
        // D-Bus session + unlock a real Secret Service") start one and
        // were verified end-to-end in a throwaway Ubuntu container before
        // this PR shipped (see the PR description/handoff report for the
        // exact repro) -- but a CI environment is not a guarantee the way
        // a pure-Rust unit-tested function is, and this is the one new
        // dependency this whole PR introduces that nothing else in the
        // repo has ever exercised. The CI workflow steps this PR adds
        // (`.github/workflows/e2e-linux.yml`/`journeys.yml`, "Install
        // and start gnome-keyring") follow the exact recipe the
        // `dbus-secret-service` crate's own CI uses (github.com/
        // open-source-cooperative/dbus-secret-service,
        // `.github/workflows/ci.yaml`) -- `gnome-keyring-daemon
        // --components=secrets --daemonize --unlock`, no `dbus-launch`/
        // `dbus-run-session` needed, since a GitHub-hosted ubuntu-latest
        // runner already has a systemd user session bus running for
        // `gnome-keyring-daemon` to register against. **Not yet proven
        // against this repo's own CI at the time this comment was
        // written** -- see this PR's own handoff report / PR thread for
        // the actual run result once one exists; don't take this
        // comment's existence as proof by itself. If it fails anyway
        // (dead D-Bus session, no Secret Service registered, etc.), this
        // step logs a clear warning and the seed step CONTINUES --
        // Scout, Juno, and
        // every journey that depends only on them (create-an-agent,
        // connect-anthropic, connect-venice, captain-and-crew,
        // create-a-sheet, schedule-a-job) must never be taken down by a
        // problem specific to generate-an-image's own new prerequisite.
        // `generate-an-image` itself then fails cleanly later (its own
        // Image generation provider dropdown stays empty, same as any
        // disconnected-provider state) -- reported like any other journey
        // failure, never silently, and never by panicking this shared
        // fixture.
        //
        // #470 seed hardening (Piece 2): this whole step is now gated on
        // the journey that requested this process actually having
        // declared the "openrouter-connected" capability
        // (`PANE_JOURNEY_SEED_REQUIREMENTS`, resolved by name only, never
        // by journey name -- see this file's module doc comment and
        // §25.13 rule 16). Before this gate, Lumen seeded unconditionally
        // for every journey, which is exactly what made the New Provider
        // picker on `connect-anthropic`/`connect-venice` and the agents
        // list on `create-an-agent`/`captain-and-crew` show a provider/
        // agent state no real new user sharing none of those four
        // journeys' prerequisites would ever see.
        if seed_requirements.iter().any(|c| c == "openrouter-connected") {
        match ai_configure_and_save(
            app.handle().clone(),
            "openrouter".to_string(),
            // Placeholder-looking, never sent anywhere -- see (a) above.
            Some("sk-or-test-fixture-0000000000000000".to_string()),
            None,
            None,
            None,
            app.state::<DbState>(),
        )
        .await
        {
            Ok(_) => {
                let image_gen_agent = upsert_agent(
                    CreateAgentRequest {
                        name: "Lumen".to_string(),
                        role: None,
                        description: None,
                        model: Some("deepseek/deepseek-chat".to_string()), // CI-ALLOW: hardcoded-model
                        is_default: None,
                        workspace_path: None,
                        source: Some("ai_created".to_string()),
                        runtime_type: Some("openrouter".to_string()),
                    },
                    app.state::<DbState>(),
                )
                .expect("seed_journey_fixture: upsert_agent (Lumen, openrouter) failed");

                assert!(
                    !image_gen_agent.is_default,
                    "Lumen must NOT be is_default -- Scout must stay the pre-selected captain"
                );
                assert!(
                    image_gen_agent.is_active,
                    "Lumen must be is_active=1 (ai_agents table DEFAULT)"
                );
                assert_eq!(
                    image_gen_agent.runtime_type.as_deref(),
                    Some("openrouter"),
                    "Lumen must carry runtime_type='openrouter' -- generate-an-image's whole \
                     prerequisite"
                );
                eprintln!(
                    "[seed_journey_fixture] seeded ai_agents row: id={} name={} is_default={} \
                     is_active={} runtime_type={:?} (db={test_db}) -- openrouter connected",
                    image_gen_agent.id,
                    image_gen_agent.name,
                    image_gen_agent.is_default,
                    image_gen_agent.is_active,
                    image_gen_agent.runtime_type,
                );
                capability_outcomes.push(("openrouter-connected".to_string(), Ok(None)));
            }
            Err(e) => {
                eprintln!(
                    "[seed_journey_fixture] WARNING: ai_configure_and_save(\"openrouter\") failed \
                     -- {e}. generate-an-image's third agent (Lumen) was NOT seeded; that journey \
                     will fail cleanly (empty Image generation provider dropdown) and is reported \
                     like any other journey failure. Every other journey in this fixture (Scout/ \
                     Juno-dependent) is unaffected -- this failure does not panic the shared seed \
                     step. Likely cause on Linux CI: no reachable D-Bus Secret Service session \
                     (see this match arm's own doc comment above)."
                );
                // #470 seed hardening (Piece 1): recorded here, read by
                // `_runner.ts`'s pre-flight check -- the journey that
                // requested this capability fails IMMEDIATELY and BY
                // NAME, naming the real reason captured right here,
                // instead of discovering the same gap several steps and
                // several seconds later via an indirect UI timeout.
                capability_outcomes.push(("openrouter-connected".to_string(), Err(e.to_string())));
            }
        }
        } else {
            eprintln!(
                "[seed_journey_fixture] skipping Lumen/openrouter seed -- no journey running in \
                 this process requested the \"openrouter-connected\" capability \
                 (PANE_JOURNEY_SEED_REQUIREMENTS={seed_requirements:?}). Scout/Juno are unaffected; \
                 this keeps the New Provider picker and the agents list showing exactly what a \
                 real new user would see for every journey that doesn't need a connected \
                 OpenRouter agent."
            );
        }

        // Step 2d (#470 notifications journey, Matt's ruling on issue #470
        // comment 7353442503): the "due-tasks-seeded" capability -- a
        // project and a task with no due date, created through the SAME
        // two real command paths the app's own UI uses, never raw SQL.
        //
        // `create_project_internal`, never the `#[tauri::command]`
        // `create_project` wrapper around it: that command's own signature
        // takes a real `tauri::AppHandle` (defaults to `AppHandle<Wry>`),
        // which cannot be constructed from this test module's
        // `tauri::test::mock_app()` -- `AppHandle<MockRuntime>` is a
        // different concrete type (the exact mismatch this crate's own
        // `projects.rs:846`/`:1433` comments already document, and the
        // reason `projects.rs`'s own `mock_app`-based tests, e.g.
        // `default_folder_and_duplicate_name_tests::setup()`, call
        // `create_project_internal` directly too). `create_project_internal`
        // is the SAME internal function the real command calls to do the
        // actual creation work -- not a shortcut, the identical logic,
        // minus only the `AppHandle`-only `pane-data-changed` emit, which
        // is irrelevant here: this seed writes straight to
        // `PANE_TEST_DB`, and the real `pane` binary that launches next,
        // in a separate OS process, reads it fresh on its own next
        // launch, same as every other row this file seeds. `create_note`
        // needs no `AppHandle` at all (its own `#[tauri::command]`
        // signature takes only `State<DbState>`), so it's called
        // directly, through the real command, the same way the app's own
        // "New Note"/"New Sheet" buttons do.
        //
        // `is_favorite: Some(true)` -- set here, at seed time, rather than
        // leaving the journey to click `create-a-sheet.journey.ts`'s own
        // "Add to favorites" checkbox: this project is SEEDED, not
        // created through the journey's own UI, and `Sidebar.svelte`'s
        // `pinnedProjects`/`categoryGroups` both filter on `is_favorite`
        // -- an unfavorited seeded project would simply never appear in
        // `.project-name-link` for the journey to click at all.
        //
        // Fatal on failure, unlike the openrouter/Lumen block above:
        // neither `create_project_internal` nor `create_note` makes a
        // network call or a real OS keychain round trip -- both are
        // plain, already-exercised local DB writes, so a failure here is
        // a real bug in this seed step, not infra flakiness, and should
        // stop the whole seed loudly rather than let the notifications
        // journey discover a missing project several steps later via an
        // indirect UI timeout.
        if seed_requirements.iter().any(|c| c == "due-tasks-seeded") {
            let project_db_state = app.state::<DbState>();
            let project = create_project_internal(
                &CreateProjectRequest {
                    name: "Website Launch".to_string(),
                    description: None,
                    color: None,
                    category: None,
                    first_folder_name: None,
                    is_favorite: Some(true),
                    agent_id: agent.id.clone(),
                },
                &project_db_state,
            )
            .expect("seed_journey_fixture: create_project_internal (due-tasks-seeded) failed");

            let task = create_note(
                CreateNoteRequest {
                    project_id: project.id.clone(),
                    folder_id: None,
                    title: "Write the launch announcement".to_string(),
                    content: None,
                    tags: None,
                    status: Some("todo".to_string()),
                    priority: None,
                    due_date: None,
                    parent_id: None,
                },
                app.state::<DbState>(),
            )
            .expect("seed_journey_fixture: create_note (due-tasks-seeded) failed");

            assert!(
                project.is_favorite,
                "seeded project must be is_favorite=1 -- otherwise it never appears in \
                 Sidebar's .project-name-link list for the journey to open"
            );
            assert_eq!(
                task.status.as_deref(),
                Some("todo"),
                "seeded task must have status='todo' -- the notifications journey's own Kanban \
                 column"
            );
            assert_eq!(
                task.due_date, None,
                "seeded task must have NO due date -- the notifications journey's own trigger \
                 sets it through the UI"
            );

            eprintln!(
                "[seed_journey_fixture] seeded due-tasks-seeded: project id={} name={} \
                 is_favorite={}, task id={} title={:?} status={:?} due_date={:?} (db={test_db})",
                project.id, project.name, project.is_favorite,
                task.id, task.title, task.status, task.due_date,
            );
            capability_outcomes.push(("due-tasks-seeded".to_string(), Ok(None)));
        }

        // Step 2f (#1409): "docs-demo-seeded" -- four favorite projects with no
        // category, `App Launch` with three folders, a few Cabinet notes, and a
        // few tasks (two due today), and `Client Work` with two High tasks. Without it every one of the five
        // walkthroughs would have to build its data on screen. Same real
        // commands as "due-tasks-seeded" above, and fatal on failure for the
        // same reason: plain local writes.
        if seed_requirements.iter().any(|c| c == "docs-demo-seeded") {
            let new_project = |name: &str| {
                create_project_internal(
                    &CreateProjectRequest {
                        name: name.to_string(),
                        description: None,
                        color: None,
                        category: None,
                        first_folder_name: None,
                        is_favorite: Some(true),
                        agent_id: agent.id.clone(),
                    },
                    &app.state::<DbState>(),
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: project {name} failed: {e}"))
            };
            let launch = new_project("App Launch");
            let client_work = new_project("Client Work");
            for name in ["Newsletter", "Home Renovation"] {
                new_project(name);
            }

            let new_folder = |name: &str| {
                create_folder_internal(
                    CreateFolderRequest {
                        project_id: launch.id.clone(),
                        name: name.to_string(),
                        parent_id: None,
                    },
                    app.state::<DbState>(),
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: folder {name} failed: {e}"))
            };
            // `General` came with the project and is its default folder.
            let development = new_folder("Development");
            let marketing = new_folder("Marketing");

            let new_note = |title: &str,
                            content: &str,
                            status: Option<&str>,
                            folder_id: Option<String>,
                            due_date: Option<String>| {
                create_note(
                    CreateNoteRequest {
                        project_id: launch.id.clone(),
                        folder_id,
                        title: title.to_string(),
                        content: Some(content.to_string()),
                        tags: None,
                        status: status.map(str::to_string),
                        priority: None,
                        due_date,
                        parent_id: None,
                    },
                    app.state::<DbState>(),
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: note {title} failed: {e}"))
            };
            // Cabinet notes, in the default folder.
            new_note(
                "Project overview",
                "A mobile app that helps small teams plan their week.\n\n\
                 Launch goal: 500 signups in the first month.",
                Some("cabinet"),
                None,
                None,
            );
            let strategy = new_note(
                "Launch strategy",
                "Start with a waitlist, then invite people in small groups.\n\n\
                 Share progress every week.",
                Some("cabinet"),
                None,
                None,
            );
            // #1410: one older version, dated a day back, so the Version
            // history step has something that differs from the note to show.
            {
                let state = app.state::<DbState>();
                let conn = state.0.lock().expect("seed_journey_fixture: database lock failed");
                let version_id = crate::versions::save_version(
                    &conn,
                    &strategy.id,
                    "Start with a waitlist, then open the doors to everyone.\n\n\
                     Share progress every week.",
                    "manual_edit",
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: older version failed: {e}"));
                conn.execute(
                    "UPDATE note_versions SET created_at = ?1 WHERE id = ?2",
                    rusqlite::params![
                        (chrono::Utc::now() - chrono::Duration::days(1)).to_rfc3339(),
                        version_id
                    ],
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: dating the version failed: {e}"));
            }
            new_note(
                "Ideal customer",
                "A team lead at a small studio who juggles several projects.\n\n\
                 Wants one calm place for plans and notes.",
                Some("cabinet"),
                None,
                None,
            );
            new_note(
                "Daily Tasks",
                "## Priorities\n\nThe one thing that matters most today.\n\n\
                 ## To do\n\nSmaller jobs to clear.",
                Some("cabinet"),
                None,
                None,
            );

            let today = chrono::Local::now().date_naive().format("%Y-%m-%d").to_string();
            new_note(
                "Write the launch post",
                "A short post that says what the app does.",
                Some("todo"),
                Some(marketing.id.clone()),
                Some(today.clone()),
            );
            new_note(
                "Plan the demo video",
                "Two minutes, one screen at a time.",
                Some("todo"),
                Some(marketing.id.clone()),
                None,
            );
            new_note(
                "Build the signup form",
                "Name and email, nothing else.",
                Some("in_progress"),
                Some(development.id.clone()),
                Some(today),
            );
            new_note(
                "Check the pricing page",
                "Read it once as a new visitor.",
                Some("review"),
                Some(marketing.id.clone()),
                None,
            );

            // #1410: two High tasks in a second project, so All Tasks shows
            // cards from two projects and a priority filter has something to
            // keep. No due date, so Due Today lists do not change.
            for (title, content, status) in [
                ("Send the proposal", "The scope and the price, on one page.", "todo"),
                ("Update the client site", "Swap in the new photos.", "in_progress"),
            ] {
                create_note(
                    CreateNoteRequest {
                        project_id: client_work.id.clone(),
                        folder_id: None,
                        title: title.to_string(),
                        content: Some(content.to_string()),
                        tags: None,
                        status: Some(status.to_string()),
                        priority: Some("high".to_string()),
                        due_date: None,
                        parent_id: None,
                    },
                    app.state::<DbState>(),
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: note {title} failed: {e}"));
            }

            eprintln!(
                "[seed_journey_fixture] seeded docs-demo-seeded: 4 projects, App Launch id={} \
                 (db={test_db})",
                launch.id
            );
            capability_outcomes.push(("docs-demo-seeded".to_string(), Ok(None)));
        }

        // Step 2g (#1411): "memory-facts-seeded" -- one project and a few short
        // facts, two about the person and two about the project, dated before
        // today so the fact a walkthrough adds reads as the new one.
        if seed_requirements.iter().any(|c| c == "memory-facts-seeded") {
            let project = create_project_internal(
                &CreateProjectRequest {
                    name: "Weekly Newsletter".to_string(),
                    description: None,
                    color: None,
                    category: None,
                    first_folder_name: None,
                    is_favorite: Some(true),
                    agent_id: agent.id.clone(),
                },
                &app.state::<DbState>(),
            )
            .unwrap_or_else(|e| panic!("seed_journey_fixture: memory project failed: {e}"));

            let facts = [
                ("Runs a two-person design studio.", "identity", None),
                ("Prefers short emails with one clear request.", "preference", None),
                ("The newsletter should reach 500 readers by summer.", "goal", Some(&project.id)),
                ("Each issue covers one topic.", "decision", Some(&project.id)),
            ];
            let state = app.state::<DbState>();
            let conn = state.0.lock().expect("seed_journey_fixture: database lock failed");
            // The app's one-time v11.28.22 cleanup empties `ai_memory` at the
            // first launch of a database. These facts stand for an install
            // that has already been launched, so it is marked as done.
            database::set_ai_setting(&conn, "cleanup_v11_28_22_done", "1")
                .unwrap_or_else(|e| panic!("seed_journey_fixture: mark cleanup done failed: {e}"));
            for (index, (fact, category, project_id)) in facts.iter().enumerate() {
                conn.execute(
                    "INSERT INTO ai_memory (id, fact, category, is_active, layer, project_id, created_at, updated_at) \
                     VALUES (?1, ?2, ?3, 1, 'work', ?4, datetime('now', '-3 days'), datetime('now', '-3 days'))",
                    rusqlite::params![format!("mem-seed-{index}"), fact, category, project_id],
                )
                .unwrap_or_else(|e| panic!("seed_journey_fixture: fact {index} failed: {e}"));
            }
            eprintln!(
                "[seed_journey_fixture] seeded memory-facts-seeded: project id={} with {} facts (db={test_db})",
                project.id,
                facts.len()
            );
            capability_outcomes.push(("memory-facts-seeded".to_string(), Ok(None)));
        }

        // Step 2h (#1411): the Ollama settings, written the way Settings writes
        // them. `localhost` is the address on which the stand-in also lists a
        // smaller chat model and an embedding model (`mockOllamaTags`).
        {
            let state = app.state::<DbState>();
            let conn = state.0.lock().expect("seed_journey_fixture: database lock failed");
            let set = |key: &str, value: &str| {
                database::set_ai_setting(&conn, key, value)
                    .unwrap_or_else(|e| panic!("seed_journey_fixture: set {key} failed: {e}"))
            };
            const LOCAL: &str = "http://localhost:11434";
            if seed_requirements.iter().any(|c| c == "ollama-extraction-on") {
                set("internal_provider", "ollama");
                set("internal_endpoint", LOCAL);
                set("internal_configured_at", &chrono::Utc::now().to_rfc3339());
                set("extraction_model", "llama3.2"); // CI-ALLOW: hardcoded-model
                capability_outcomes.push(("ollama-extraction-on".to_string(), Ok(None)));
            }
            if seed_requirements.iter().any(|c| c == "ollama-local-endpoint") {
                set("embeddings_endpoint", LOCAL);
                capability_outcomes.push(("ollama-local-endpoint".to_string(), Ok(None)));
            }
        }

        // Step 2i (#1411): "connection-job-seeded" -- one weekly job for the
        // connections walkthrough's Run now. Its day is three days from today, so
        // the schedule cannot fire during a run. No connection is seeded: the
        // walkthrough adds it on screen.
        if seed_requirements.iter().any(|c| c == "connection-job-seeded") {
            use chrono::Datelike;
            let day = (chrono::Local::now() + chrono::Duration::days(3)).weekday().num_days_from_sunday();
            let cron = format!("0 7 * * {day}");
            let (kind, next_run_at) = crate::ai::tools::resolve_kind_and_next_run_at(None, Some(&cron))
                .unwrap_or_else(|e| panic!("seed_journey_fixture: job schedule failed: {e}"));
            let state = app.state::<DbState>();
            let conn = state.0.lock().expect("seed_journey_fixture: database lock failed");
            let job_id = crate::ai::scheduler::create_job(
                &conn,
                crate::ai::scheduler::NewJobParams {
                    kind,
                    title: "Ask about the venue",
                    brief: "Add a comment to the venue task in Team Tracker that asks for an update.",
                    agent_id: &agent.id,
                    project_id: "workspace",
                    cron: Some(&cron),
                    run_at: None,
                    next_run_at: &next_run_at,
                    origin_session_id: None,
                    origin_message_id: None,
                    parent_job_id: None,
                    root_job_id: None,
                    chain_depth: 0,
                    wake_origin: true,
                },
            )
            .unwrap_or_else(|e| panic!("seed_journey_fixture: job failed: {e}"));
            eprintln!(
                "[seed_journey_fixture] seeded connection-job-seeded: job id={job_id} next_run_at={next_run_at} (db={test_db})"
            );
            capability_outcomes.push(("connection-job-seeded".to_string(), Ok(None)));
        }

        // Step 2e (#585 PR 1, item 1 -- "anthropic-connected"): a fourth
        // seeded agent, "Sable", connected on the real "anthropic"
        // runtime -- never a journey's own prerequisite today (no
        // e2e/journeys/*.journey.ts file declares this capability in
        // seed-requirements.json yet; see that file's own header and
        // this PR's CHANGELOG entry for why it isn't wired to one here).
        // This arm exists in PR 1 so two later, separate things can both
        // use it without either reinventing it: PR 1's own permanent
        // leak-scan CI step (`scripts/ci/assert-no-key-leak.sh`), which
        // needs a real `anthropic-connected` seed to run against as the
        // "run the app with a made-up marker key" half of its proof; and
        // the later tester-panel PRs (2-4, not built here), which will
        // request this same token for a tester that needs "a real
        // Anthropic connection" (Reed's rescope, item 6).
        //
        // Mirrors the "openrouter-connected" arm above in EVERY respect
        // that matters, per Matt's "copy its shape; do not invent a
        // second pattern" instruction:
        //   (a) `ai_configure_and_save("anthropic", ...)` -- the SAME
        //   real command the openrouter arm calls and the real Save
        //   button in Settings -> Provider Connections calls. For
        //   "anthropic" (like "openrouter") this writes the keychain
        //   credential + an `anthropic_configured_at` marker and makes NO
        //   network call (ai/connections.rs: `fetch_oc_agent_model` is
        //   only reached on the "openclaw" arm) -- so the marker key
        //   below is never sent anywhere, the same safety the openrouter
        //   arm's own comment already documents.
        //   (b) `upsert_agent` with `runtime_type: "anthropic"` -- same
        //   mechanism Juno/Lumen already use for a non-default additional
        //   agent, never `create_local_agent` again (would steal Scout's
        //   `is_default`).
        //
        // Deliberately NON-FATAL, same as the openrouter arm and for the
        // identical reason: this is a real OS keychain round trip
        // (`write_provider_key`, `credential_migration.rs`), the one new
        // dependency a Linux CI runner has to have working (Secret
        // Service via `keyring::Entry`) -- a problem specific to this
        // capability must never take down Scout/Juno or any journey that
        // doesn't request it.
        if seed_requirements.iter().any(|c| c == "anthropic-connected") {
            // #585 seed-env PR: `PANE_TEST_ANTHROPIC_KEY` when this
            // process's own environment sets it (non-empty), else the
            // same fake marker as before -- see `anthropic_connected_key`'s
            // own doc comment above for the full contract and why unset
            // behavior is byte-identical to pre-this-change. Only the
            // SOURCE name (a fixed, non-secret string) is ever logged
            // below -- `anthropic_key` itself is never printed, hashed,
            // measured, or formatted into any message anywhere in this
            // arm, success or failure, real key or fake marker alike.
            let (anthropic_key_source, anthropic_key) = anthropic_connected_key();
            // #585 PR A (seed-agent-model): resolved once, up front, so
            // both the `upsert_agent` call below and the success-path
            // assertion/log/manifest entry all read the exact same
            // value -- never re-read `std::env::var` a second time (the
            // exact duplicate-read risk `anthropic_connected_key`'s own
            // single-resolution-point shape above already avoids for the
            // key). `None` here (unset/empty `PANE_TEST_ANTHROPIC_MODEL`)
            // is the byte-identical, pre-this-PR default every one of
            // the ten already-merged journeys sharing this fixture still
            // gets.
            let anthropic_model = anthropic_model_override();
            eprintln!(
                "[seed_journey_fixture] anthropic-connected: seeding from {anthropic_key_source} \
                 (source name only -- never the key value itself); model={anthropic_model:?} \
                 (not a secret -- None means PANE_TEST_ANTHROPIC_MODEL is unset/empty, byte- \
                 identical to this fixture's pre-#585-PR-A behavior; Some(..) means a caller set it)."
            );
            match ai_configure_and_save(
                app.handle().clone(),
                "anthropic".to_string(),
                // Never sent anywhere (see (a) above) and never printed
                // below, whichever source `anthropic_connected_key` chose.
                Some(anthropic_key.clone()),
                None,
                None,
                None,
                app.state::<DbState>(),
            )
            .await
            {
                Ok(_) => {
                    let anthropic_agent = upsert_agent(
                        CreateAgentRequest {
                            name: "Sable".to_string(),
                            role: None,
                            description: None,
                            // #585 PR A (seed-agent-model): was a hardcoded
                            // `None` literal -- the bug this PR exists to
                            // fix (a real chat turn through Sable hits
                            // `resolve_model_for_message`'s "No AI model
                            // configured" error, `ai/chat.rs`). Now reads
                            // `anthropic_model_override()`, resolved once
                            // above -- `None` unless the caller's own
                            // environment sets `PANE_TEST_ANTHROPIC_MODEL`,
                            // which keeps every pre-existing journey
                            // byte-identical (this PR's own stop condition).
                            model: anthropic_model.clone(),
                            is_default: None,
                            workspace_path: None,
                            source: Some("ai_created".to_string()),
                            runtime_type: Some("anthropic".to_string()),
                        },
                        app.state::<DbState>(),
                    )
                    .expect("seed_journey_fixture: upsert_agent (Sable, anthropic) failed");

                    assert!(
                        !anthropic_agent.is_default,
                        "Sable must NOT be is_default -- Scout must stay the pre-selected captain"
                    );
                    assert!(
                        anthropic_agent.is_active,
                        "Sable must be is_active=1 (ai_agents table DEFAULT)"
                    );
                    assert_eq!(
                        anthropic_agent.runtime_type.as_deref(),
                        Some("anthropic"),
                        "Sable must carry runtime_type='anthropic' -- the whole point of this \
                         capability"
                    );
                    // #585 PR A (seed-agent-model): the stored `model`
                    // must be exactly what `anthropic_model_override()`
                    // resolved above -- `None` when
                    // `PANE_TEST_ANTHROPIC_MODEL` is unset/empty (the
                    // regression guard for every journey sharing this
                    // fixture), `Some(value)` when a caller sets it.
                    assert_eq!(
                        anthropic_agent.model, anthropic_model,
                        "Sable's stored model must match anthropic_model_override()'s result \
                         exactly -- a mismatch here means upsert_agent silently dropped or \
                         altered the model this dispatch arm supplied"
                    );
                    // Agent id/name/runtime_type/model -- never the key
                    // itself (same discipline the openrouter arm's own log
                    // line holds itself to). A model id is not a secret
                    // (`anthropic_model_override()`'s own doc comment), so
                    // logging it here is fine.
                    eprintln!(
                        "[seed_journey_fixture] seeded ai_agents row: id={} name={} is_default={} \
                         is_active={} runtime_type={:?} model={:?} (db={test_db}) -- anthropic \
                         connected",
                        anthropic_agent.id,
                        anthropic_agent.name,
                        anthropic_agent.is_default,
                        anthropic_agent.is_active,
                        anthropic_agent.runtime_type,
                        anthropic_agent.model,
                    );

                    // #585 seed-env PR: "shown to be the one seeded" --
                    // reads the value straight back out of the real OS
                    // keychain through the existing
                    // `credential_migration::read_provider_key` (the SAME
                    // read path `ai_status`/the Settings card use, no new
                    // mechanism), compares it to `anthropic_key` as a
                    // BOOLEAN only (`==`, fed straight into `assert!`,
                    // never `assert_eq!`), and folds the result into the
                    // SAME existing capability_outcomes/seed-manifest.json
                    // mechanism rule 16 already established -- never a
                    // second, parallel outcome channel. Neither side of
                    // the comparison is ever formatted into a message: a
                    // mismatch names WHICH check failed, not what either
                    // value was, so a future real key landing here on a
                    // failing run is exactly as unprintable as it is on a
                    // passing one.
                    let stored_matches_seeded = {
                        let db_state_readback = app.state::<DbState>();
                        let conn_guard = db_state_readback.0.lock().expect("db mutex poisoned");
                        crate::ai::credential_migration::read_provider_key(&conn_guard, "anthropic")
                            .as_deref()
                            == Some(anthropic_key.as_str())
                    };
                    if stored_matches_seeded {
                        // #585 PR A (seed-agent-model): the ONE site
                        // where `Ok` carries `Some(model)` instead of
                        // `None` -- a model id is not a secret (see
                        // `anthropic_model_override()`'s own doc
                        // comment), so it rides straight into
                        // `seed-manifest.json` for the CI proof
                        // (`anthropic-model-seed-proof.yml`) to read via
                        // `jq '.outcomes["anthropic-connected"].model'`
                        // -- the SAME existing manifest mechanism rule 16
                        // established, never a second channel.
                        capability_outcomes
                            .push(("anthropic-connected".to_string(), Ok(anthropic_model.clone())));
                    } else {
                        capability_outcomes.push((
                            "anthropic-connected".to_string(),
                            Err(format!(
                                "keychain readback did not match the key just supplied via \
                                 {anthropic_key_source} -- neither value is logged here; see \
                                 anthropic_connected_key's own doc comment"
                            )),
                        ));
                    }
                }
                Err(e) => {
                    eprintln!(
                        "[seed_journey_fixture] WARNING: ai_configure_and_save(\"anthropic\") \
                         failed -- {e}. Sable was NOT seeded; any caller that requested \
                         \"anthropic-connected\" sees this recorded as an error in seed-manifest.json \
                         (§25.13 rule 16) rather than discovering the gap some other way later. \
                         Every other journey/capability in this fixture is unaffected -- this \
                         failure does not panic the shared seed step. Likely cause on Linux CI: no \
                         reachable D-Bus Secret Service session (see the openrouter arm's own doc \
                         comment above for the same, already-diagnosed dependency)."
                    );
                    capability_outcomes.push(("anthropic-connected".to_string(), Err(e.to_string())));
                }
            }
        } else {
            eprintln!(
                "[seed_journey_fixture] skipping Sable/anthropic seed -- no caller of this \
                 process requested the \"anthropic-connected\" capability \
                 (PANE_JOURNEY_SEED_REQUIREMENTS={seed_requirements:?})."
            );
        }

        // Step 3: ollama_endpoint -- a plain ai_settings write, the same
        // lighter-weight mechanism dozens of existing unit tests already
        // use (e.g. ai/runtime_resolution.rs, ai/scheduler.rs). The
        // onboarding gate never reads this key; it's seeded so the one
        // detached background provider-registry call (lib.rs) and the
        // voluntary create-agent flow's model picker both have a real
        // address to dial.
        //
        // #470 PR 4 / #512 ruling 6: additive env override, now named
        // PANE_TEST_OLLAMA_BASE_URL (was MOCK_OLLAMA_ENDPOINT) and resolved
        // through the same #512 resolver every other provider switch uses.
        // When the journeys workflow step starts the mock Ollama server
        // first and sets PANE_TEST_OLLAMA_BASE_URL (e2e/journeys/mock-
        // ollama.mjs's bound port), the seeded setting points at it. When
        // unset (the smoke-test-only path PR 3 already exercised), falls
        // back to the same inert, fast-refusing address as before --
        // behavior for that path is unchanged.
        let ollama_endpoint = crate::ai::provider::resolve_test_base_url(
            "PANE_TEST_OLLAMA_BASE_URL",
            INERT_OLLAMA_ENDPOINT,
        );
        {
            let db_state = app.state::<DbState>();
            let conn_guard = db_state.0.lock().expect("db mutex poisoned");
            database::set_ai_setting(&conn_guard, "ollama_endpoint", &ollama_endpoint)
                .expect("seed_journey_fixture: set_ai_setting(ollama_endpoint) failed");

            // Flush WAL to the main DB file -- the next reader is a
            // separate OS process (the `pane` binary launched after this
            // test exits), not this same connection.
            conn_guard
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("seed_journey_fixture: wal_checkpoint failed");

            // Proof-of-seed, printed unconditionally (not just on failure)
            // so a CI log always shows exactly what landed, per the task's
            // "if onboarding still shows, report what the gate checked and
            // what the seeded DB actually contained" requirement.
            let (id, name, is_default, is_active, runtime_type): (String, String, i64, i64, Option<String>) = conn_guard
                .query_row(
                    "SELECT id, name, is_default, is_active, runtime_type FROM ai_agents WHERE id = ?1",
                    [&agent.id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .expect("seed_journey_fixture: readback of seeded ai_agents row failed");
            eprintln!(
                "[seed_journey_fixture] seeded ai_agents row: id={id} name={name} is_default={is_default} \
                 is_active={is_active} runtime_type={runtime_type:?} (db={test_db})"
            );

            // Same proof-of-seed readback for the crew candidate (#503
            // round 2, item 3) -- a CI log should show both seeded rows
            // unconditionally, not just Scout's.
            let (crew_id, crew_name, crew_is_default, crew_is_active, crew_runtime_type):
                (String, String, i64, i64, Option<String>) = conn_guard
                .query_row(
                    "SELECT id, name, is_default, is_active, runtime_type FROM ai_agents WHERE id = ?1",
                    [&crew_agent.id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .expect("seed_journey_fixture: readback of seeded crew ai_agents row failed");
            eprintln!(
                "[seed_journey_fixture] seeded crew ai_agents row: id={crew_id} name={crew_name} \
                 is_default={crew_is_default} is_active={crew_is_active} \
                 runtime_type={crew_runtime_type:?} (db={test_db})"
            );
        }

        // #470 seed hardening (Piece 1 + Piece 2, §25.13 rule 16): the
        // cross-process signal `_runner.ts`'s pre-flight check reads --
        // one entry per capability this process's caller actually
        // REQUESTED (never one per journey; this function still never
        // learns a journey's name), each `"ok"` or `"error"` with the
        // real reason copied verbatim from whatever that capability's own
        // dispatch arm produced above. Written unconditionally, even when
        // `seed_requirements` is empty, so the runner's own lookup never
        // has to treat "the file is missing" as a different case from
        // "nothing was requested, by design" -- an absent file is always
        // a real bug (this seed step never ran, or ran against a
        // different `PANE_TEST_ROOT`), never a valid "no requirements"
        // signal.
        // #585 PR A (seed-agent-model): `Ok` now carries `Option<String>`
        // (see `capability_outcomes`'s own declaration above) -- `None`
        // renders the exact same `{"status": "ok"}` object every
        // pre-existing capability always has; `Some(model)` (only ever
        // produced by the anthropic-connected success push above) adds
        // one extra `"model"` key to that same object, never a second
        // top-level field or a second outcome channel.
        let manifest = serde_json::json!({
            "requested": seed_requirements,
            "outcomes": capability_outcomes
                .iter()
                .map(|(capability, outcome)| {
                    let value = match outcome {
                        Ok(None) => serde_json::json!({ "status": "ok" }),
                        Ok(Some(model)) => serde_json::json!({ "status": "ok", "model": model }),
                        Err(reason) => serde_json::json!({ "status": "error", "reason": reason }),
                    };
                    (capability.clone(), value)
                })
                .collect::<serde_json::Map<String, serde_json::Value>>(),
        });
        let manifest_path = std::path::Path::new(&test_root).join("seed-manifest.json");
        std::fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&manifest)
                .expect("seed_journey_fixture: seed-manifest.json serialize failed"),
        )
        .unwrap_or_else(|e| panic!("seed_journey_fixture: writing {manifest_path:?} failed: {e}"));
        eprintln!("[seed_journey_fixture] wrote {manifest_path:?}: {manifest}");
    }

    /// #512 Matt ruling 6 + proof requirement 3 ("a test build redirects
    /// each provider to a local address — each, not one"), the Ollama
    /// case. `MOCK_OLLAMA_ENDPOINT` (what the journeys workflow used to
    /// set) is renamed to `PANE_TEST_OLLAMA_BASE_URL` and now goes through
    /// the exact same `ai::provider::resolve_test_base_url()` every other
    /// provider's switch uses, in place of the bare `std::env::var` read
    /// this file had before. This test exercises that exact call
    /// standalone (no DB/app setup needed — the surrounding integration
    /// test above already proves the full seeded-row path; this isolates
    /// just the env-redirect behavior the resolver is responsible for).
    #[test]
    #[serial_test::serial(pane_test_base_url_env)]
    fn ollama_endpoint_seed_honors_pane_test_ollama_base_url_override() {
        let prior = std::env::var("PANE_TEST_OLLAMA_BASE_URL").ok();
        std::env::set_var("PANE_TEST_OLLAMA_BASE_URL", "http://127.0.0.1:18555");

        let resolved = crate::ai::provider::resolve_test_base_url(
            "PANE_TEST_OLLAMA_BASE_URL",
            INERT_OLLAMA_ENDPOINT,
        );

        match prior {
            Some(v) => std::env::set_var("PANE_TEST_OLLAMA_BASE_URL", v),
            None => std::env::remove_var("PANE_TEST_OLLAMA_BASE_URL"),
        }

        assert_eq!(resolved, "http://127.0.0.1:18555");
    }

    #[test]
    #[serial_test::serial(pane_test_base_url_env)]
    fn ollama_endpoint_seed_falls_back_to_inert_address_when_unset() {
        std::env::remove_var("PANE_TEST_OLLAMA_BASE_URL");
        let resolved = crate::ai::provider::resolve_test_base_url(
            "PANE_TEST_OLLAMA_BASE_URL",
            INERT_OLLAMA_ENDPOINT,
        );
        assert_eq!(resolved, INERT_OLLAMA_ENDPOINT);
    }
}
