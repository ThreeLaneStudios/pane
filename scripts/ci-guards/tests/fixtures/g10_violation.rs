// G10 self-test fixture (#616) — INTENTIONALLY VIOLATES the secret-logging
// guard. Never executed, only rg-scanned (same convention as g1_violation.rs
// etc. — see scripts/ci-guards/tests/run-tests.sh).
//
// One function per form named in Reed's scope doc
// (~/Shared/Pane/docs/audits/2026-12-05-scope-616-secret-logging-guard.md
// Q4's table), using this repo's own real secret identifiers
// (scripts/ci-guards/secret-identifiers.txt) and this repo's own real
// masked-form shape (mask_secret, connections.rs:519-527 — 4 chars + 12
// bullets + 4 chars), not a generic example.

// Form: value — the bare secret, unredacted, unlensed.
fn g10_violation_value(api_key: &str) {
    eprintln!("key: {}", api_key);
}

// Form: length — secret-derived, not the value itself, but still a
// violation per Matt's requirement ("anything derived from one").
fn g10_violation_length(api_key: &str) {
    eprintln!("key len: {}", api_key.len());
}

// Form: prefix.
fn g10_violation_prefix(token: &str) {
    eprintln!("prefix: {}", &token.chars().take(8).collect::<String>());
}

// Form: suffix.
fn g10_violation_suffix(api_key: &str) {
    eprintln!("suffix: {}", &api_key[api_key.len() - 4..]);
}

// Form: hash.
fn g10_violation_hash(api_key: &str) {
    eprintln!("hash: {:x}", Sha256::digest(api_key.as_bytes()));
}

// Form: masked — hand-built inline, NOT routed through the repo's own
// mask_secret() helper. This is the shape a literal-substring scanner
// (assert-no-key-leak.sh's whole mechanism) structurally cannot catch,
// because the output differs every real key — but this guard catches it
// anyway, because it looks at the SOURCE (api_key appearing as a real
// argument), not the runtime OUTPUT string.
//
// Deliberately kept on ONE line: guard_g10()'s scan is single-line, same
// as every G1-G8 pattern — a macro call split across multiple source
// lines (a real, existing shape elsewhere in this repo, e.g.
// system_files.rs's already-safe multi-line redact_secret_value(...)
// calls) is a STATED, KNOWN gap, not silently covered. A fixture written
// multi-line here would test a capability this guard doesn't have.
fn g10_violation_masked(api_key: &str) {
    eprintln!("key: {}", format!("{}...{}", &api_key[..4], &api_key[api_key.len() - 4..]));
}

// Form: Debug ({:?}) on a secret-named value directly.
fn g10_violation_debug(api_key: &str) {
    eprintln!("{:?}", api_key);
}
