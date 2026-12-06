// G10 self-test fixture (#616) — every line below must NOT be flagged by
// the secret-logging guard. Mirrors g10_violation.rs one form at a time,
// plus the exemption paths (redact_secret_value / mask_secret / an
// .is_empty() boolean reduction) and the quote-stripping refinement that
// keeps ordinary descriptive log text out of the guard's output.
// Never executed, only rg-scanned.

// Form: value — no secret identifier anywhere on this line at all.
fn g10_clean_value(has_key: bool) {
    eprintln!("key configured: {}", has_key);
}

// Form: length — api_key IS present, but reduced to a boolean via
// .is_empty() before logging, never its length. Tests the .is_empty()
// exemption specifically (Reed's scope Q4: "unless ... reduced to a
// boolean/length-stripped literal already").
fn g10_clean_length(api_key: &str) {
    eprintln!("key present: {}", !api_key.is_empty());
}

// Form: prefix — a non-secret identifier (gateway_url), not on
// secret-identifiers.txt at all.
fn g10_clean_prefix(gateway_url: &str) {
    eprintln!("url: {}", gateway_url);
}

// Form: suffix — api_key IS present, but routed through this repo's own
// mask_secret() (connections.rs:519-527) before logging. Tests the
// mask_secret() exemption specifically — mask_secret's OWN definition and
// every intentional call site must not be flagged, or the guard would
// have flagged its own safety mechanism from day one.
fn g10_clean_suffix(api_key: &str) {
    eprintln!("masked: {}", mask_secret(&api_key));
}

// Form: hash — request_id is not a secret identifier.
fn g10_clean_hash(request_id: &str) {
    eprintln!("request id: {:x}", Sha256::digest(request_id.as_bytes()));
}

// Form: masked — provider_name is not a secret identifier.
fn g10_clean_masked(provider_name: &str) {
    eprintln!("status: {}", provider_name);
}

// Form: Debug ({:?}) — provider_name again, not api_key.
fn g10_clean_debug(provider_name: &str) {
    eprintln!("{:?}", provider_name);
}

// Form: redacted-already — api_key IS present, but only as an argument
// INSIDE a redact_secret_value(...) call. Must NOT double-flag an
// already-safe call site. Tests the redact_secret_value() exemption
// specifically (ai/chat.rs:2385, the repo's one reusable redactor).
fn g10_clean_redacted_already(api_key: &str, body: &str) {
    eprintln!("body: {}", redact_secret_value(&body, Some(&api_key)));
}

// Descriptive-text-only — the WORD "token" appears, but only inside the
// quoted format string, never as a real bound argument (the real
// argument, tokens.len(), is a count). This is the exact shape of 23 real,
// current src-tauri/src + src-gateway/src lines this guard's own Step 4
// hit-list run confirmed are safe (e.g. src-gateway/src/auth.rs:77,
// "[AUTH] Loaded {} token(s) from disk") — tests that the guard's
// quote-stripping keeps this guard from flagging all 23 of them as noise
// on day one, which is exactly the "cries wolf, gets CI-ALLOW'd into
// silence" failure mode Reed's scope Q2 names.
fn g10_clean_descriptive_text_only(tokens: &[String]) {
    eprintln!("[AUTH] Loaded {} token(s) from disk", tokens.len());
}
