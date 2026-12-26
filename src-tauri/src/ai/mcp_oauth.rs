// Pane — OAuth client registration: Dynamic Client Registration (RFC
// 7591), Client ID Metadata Document, and a user-pasted client id (§41.5,
// build PR 3 piece 3, #553; runtime order corrected by the build PR 3
// piece 3 correction, #593, 2026-12-02).
//
// ─── Runtime order — §41.5 as written, ADR-0071 Decision 14 ──────────────
//
// Matt's ruling (#593, 2026-12-02), correcting piece 3's own numbered
// question 1: "DCR first" in the original scope request meant build and
// test DCR's code path first in that session, because Riverside (the only
// live test target) offers DCR and not CIMD — it was never a ruling on
// RUNTIME order. §41.5's written text, and ADR-0071 Decision 14, both name
// CIMD first. `register_client` below, and its test seam
// `register_client_via`, implement exactly that order, via the shared
// `plan_registration` decision:
//
//   1. The Client ID Metadata Document, when the authorization server
//      supports it (`oauth_meta.cimd_supported`) — no network call,
//      checked FIRST, and when it applies, DCR's `registration_endpoint`
//      is never even reached.
//   2. Dynamic Client Registration (RFC 7591) — only when CIMD is NOT
//      supported AND a `registration_endpoint` IS offered. This is a
//      CONJUNCTION, not a plain fallback: a service that supports CIMD
//      but also happens to offer DCR never reaches DCR at all.
//   3. A pasted client id — otherwise (ruling 12: "appears only when the
//      service offers neither automatic route").
//
// `register_client_via_chooses_cimd_when_a_service_offers_both_cimd_and_
// registration` below is the regression test for exactly the collision
// case this correction fixes: a mock server that advertises BOTH CIMD
// support and a registration endpoint. Captured failing against the
// pre-correction DCR-first code (red output in the PR body), passing
// against the code below.
//
// ─── The ephemeral-port-to-registration mechanism (ruling 2) ──────────────
//
// Ruling 2 (#553, Matt, 2026-12-02): "The loopback listener binds an
// ephemeral port first, and registration then uses that exact redirect
// address. No fixed port. Where registration is a static document, the
// loopback address is registered without a port."
//
// Piece 4 owns the listener; piece 3 (this module) owns registration. The
// mechanism piece 3 defines and piece 4 MUST follow, exactly:
//
//   1. Piece 4 binds `TcpListener::bind("127.0.0.1:0")` — FIRST, before
//      anything else in the sign-in attempt.
//   2. Piece 4 reads the real port back via `local_addr()` and builds
//      `loopback_redirect_uri = format!("http://127.0.0.1:{}/callback", port)`.
//   3. Piece 4 calls `register_and_persist_client(conn, connection_id,
//      oauth_meta, &loopback_redirect_uri)` (this module) — NOT before
//      step 1/2; registration cannot name a redirect address it doesn't
//      know yet, so if a caller ever needs to register before a port is
//      bound, that is a bug to fix by binding earlier, never by inventing
//      a placeholder port.
//   4. Piece 4 builds the actual authorization URL and the token-exchange
//      request using `loopback_redirect_uri` from step 2 — the SAME value,
//      for all three registration outcomes (DCR, CIMD, and pasted). This
//      module's `ClientRegistration` does NOT carry its own redirect_uri
//      to substitute in — see the note on `PANE_STATIC_REDIRECT_URI` below
//      for why.
//   5. THEN piece 4 opens the system browser.
//   6. THEN piece 4 awaits the one callback on the listener already bound
//      in step 1.
//
// `register_via_dcr` below sends the EXACT `loopback_redirect_uri` string
// it's given as `redirect_uris` in the RFC 7591 request body — DCR
// registers the real ephemeral port because DCR happens fresh, every
// attempt, with the port already known (ruling 2's first half).
//
// For CIMD and the pasted route, ruling 2's SECOND half applies: the
// REGISTERED/PUBLISHED address (the static CIMD document's own
// `redirect_uris` entry, and the string screen 7 shows the user to paste
// into the service's own developer settings) is `PANE_STATIC_REDIRECT_URI`
// below — fixed, with no port — never the live ephemeral one. This is NOT
// a contradiction with step 4 above: RFC 8252 §7.3 ("Loopback Interface
// Redirection") requires an authorization server to match a loopback
// redirect_uri ignoring its port, specifically so a native app can use a
// different ephemeral port on every attempt while a static document or a
// one-time manual paste only ever names the port-less form once. So the
// LIVE authorization/token requests always carry the real ephemeral-port
// address (step 4); the PUBLISHED/PASTED address is the port-less constant,
// used only where this module hands a string to something outside the live
// request (the CIMD document's own content, and screen 7's displayed
// "Return address to enter there" field, confirmed against
// `docs/design/connections/signin-design.html` screen 7, which shows
// exactly `http://127.0.0.1/callback`). `register_client`'s own callers
// never need to branch on this — only the CIMD file's content (Matt's to
// publish, outside this repo) and screen 7's frontend (piece 7) read this
// constant.
//
// ─── Storage shape (ruling 3) ──────────────────────────────────────────
//
// "A client secret issued by registration is stored the same way as a
// pasted one — inside that connection's one sign-in entry. It gets no
// separate row in the Secrets list." `persist_registration_outcome` below
// is the ONE function all three paths funnel through to store whatever a
// registration produced — DCR's client_id+optional secret, CIMD's
// client_id alone, or the user's pasted client_id+optional secret — so
// there is exactly one write path, not three. It calls
// `secrets::bind_oauth_secret_to_connection` only when a client secret
// actually exists; CIMD and a secret-less pasted client id never create a
// secrets row at all, leaving that for piece 4/5 to create the FIRST time
// there's a token to store (the partial unique index on
// `secrets.connection_id`, §41.2, is what actually enforces "one sign-in
// entry, never two" — this module relies on that constraint, it does not
// reimplement it).

use crate::ai::mcp_connections;
use crate::ai::mcp_transport::{self, OAuthMeta};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use uuid::Uuid;

/// §41.5's ruling: Pane's client id, where CIMD applies, is the URL of
/// one static JSON file on paneapp.ai. Ruling 1 (#553, Matt,
/// 2026-12-02): "PR 3 does not wait for that file to exist. The code
/// needs its URL as a constant and must pass its own tests without the
/// live file. Matt publishes the file before any service that uses it is
/// tested; Riverside does not use it." This constant is never fetched by
/// this piece's own code or tests — only returned as a value.
pub const PANE_CIMD_URL: &str = "https://paneapp.ai/.well-known/oauth-client-metadata.json";

/// Ruling 2's second half: the loopback address registered/published
/// WITHOUT a port, used only in the CIMD static document's own content
/// and screen 7's displayed "Return address to enter there" field
/// (`signin-design.html` screen 7, confirmed to show exactly this
/// string) — never substituted into a live authorization/token request,
/// which always uses the real ephemeral-port address instead (see this
/// module's header comment).
// No production caller yet — piece 7 (frontend, screen 7's displayed
// "Return address to enter there" field) and the paneapp.ai CIMD
// document (Matt's to publish, outside this repo) are the two consumers.
// Exercised directly by this module's own doc comment and by convention
// with `signin-design.html` screen 7's hardcoded value, not by a test —
// there is nothing to assert about a bare string constant beyond "it
// equals the design's own value," which the design file itself is the
// source of truth for.
#[allow(dead_code)]
pub const PANE_STATIC_REDIRECT_URI: &str = "http://127.0.0.1/callback";

const PANE_CLIENT_NAME: &str = "Pane";

/// What a successful registration — by any of the three paths — hands
/// back to its caller: a usable `client_id`, and a `client_secret` when
/// one was issued (DCR may return one; CIMD never does; pasted may carry
/// one the user typed). Deliberately does NOT derive `serde::Serialize`:
/// no Tauri command can return this type across the IPC boundary even by
/// accident, because the compiler would refuse it — a type-level
/// enforcement of "no client secret reachable from the frontend," not
/// just a convention. (Contrast `ConnectionSummary`/`SecretSummary`,
/// which DO derive `Serialize` precisely because neither ever carries a
/// value field to begin with — this type's situation is different: it
/// DOES carry a secret value, so it must never cross IPC at all.)
#[derive(Debug, Clone, PartialEq)]
pub struct ClientRegistration {
    pub client_id: String,
    pub client_secret: Option<String>,
}

/// Every way registration can conclude. `RequiresPastedClientId` is not a
/// failure — it is the named signal ruling 12 describes ("appears only
/// when the service offers neither automatic route"): the caller must
/// show screen 7 and later call `register_and_persist_pasted_client`.
// `Pasted` has no PRODUCTION constructor yet outside this module's own
// `register_and_persist_pasted_client` (which itself has no Tauri-command
// caller until piece 7 builds screen 7) — `cargo check --lib`'s dead-code
// pass doesn't count `#[cfg(test)]` constructions, so this is flagged
// the same way `write_oauth_meta`'s own doc comment already explains for
// piece 2's code. Fully exercised by this module's own tests below.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub enum ClientRegistrationOutcome {
    Dcr(ClientRegistration),
    Cimd(ClientRegistration),
    Pasted(ClientRegistration),
    RequiresPastedClientId,
}

impl ClientRegistrationOutcome {
    #[cfg(test)]
    fn registration(&self) -> Option<&ClientRegistration> {
        match self {
            ClientRegistrationOutcome::Dcr(r)
            | ClientRegistrationOutcome::Cimd(r)
            | ClientRegistrationOutcome::Pasted(r) => Some(r),
            ClientRegistrationOutcome::RequiresPastedClientId => None,
        }
    }
}

/// RFC 7591 §3.1's registration request. Public client (no client
/// authentication at the token endpoint — matches §41.5's own "a public
/// client" framing and the build scope's confirmation that Riverside's
/// live metadata advertises `token_endpoint_auth_methods_supported:
/// ["none"]`), `authorization_code` + `refresh_token` grants (piece 5
/// needs the refresh grant; not requesting it here would be a
/// registration piece 5 can't use without a second registration call).
#[derive(Debug, Clone, Serialize)]
struct DcrRequest<'a> {
    client_name: &'a str,
    redirect_uris: Vec<&'a str>,
    grant_types: Vec<&'a str>,
    response_types: Vec<&'a str>,
    token_endpoint_auth_method: &'a str,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct DcrResponse {
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    client_secret: Option<String>,
}

/// Every way DCR can fail, named rather than collapsed into one `String`
/// — `register_client` logs which one happened (per the logging
/// standard) before falling through; a test can assert the SPECIFIC
/// variant a given mock response produces, not just "some Err."
#[derive(Debug, Clone, PartialEq)]
pub enum DcrError {
    /// Transport failure, or a non-2xx status from `registration_endpoint`.
    Unreachable(String),
    /// A 2xx response that isn't valid JSON.
    Malformed(String),
    /// A 2xx response that parsed but carries no `client_id` at all.
    MissingClientId,
}

/// RFC 7591's registration POST. `client` is ALREADY net-guarded
/// (`open_guarded_connection`, called by `register_client` below) — this
/// function never builds its own client, matching the fence's "no second
/// HTTP client" rule.
async fn register_via_dcr(
    client: reqwest::Client,
    registration_endpoint: &str,
    redirect_uri: &str,
) -> Result<ClientRegistration, DcrError> {
    let body = DcrRequest {
        client_name: PANE_CLIENT_NAME,
        redirect_uris: vec![redirect_uri],
        grant_types: vec!["authorization_code", "refresh_token"],
        response_types: vec!["code"],
        token_endpoint_auth_method: "none",
    };

    let response = client
        .post(registration_endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| DcrError::Unreachable(e.to_string()))?;

    if !response.status().is_success() {
        return Err(DcrError::Unreachable(format!("registration_endpoint responded {}", response.status())));
    }

    let text = response.text().await.unwrap_or_default();
    let parsed: DcrResponse =
        serde_json::from_str(&text).map_err(|e| DcrError::Malformed(format!("couldn't parse the registration response: {}", e)))?;

    let client_id = parsed.client_id.ok_or(DcrError::MissingClientId)?;
    Ok(ClientRegistration { client_id, client_secret: parsed.client_secret })
}

/// CIMD issues no secret and makes no network call at registration time —
/// Pane itself IS the client id (the URL names itself), so there is
/// nothing to register; `register_client`'s caller only reaches here once
/// `oauth_meta.cimd_supported` says the authorization server will accept
/// an https-URL client id with no prior registration.
fn register_via_cimd() -> ClientRegistration {
    ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None }
}

/// Ruling 12's pasted route: a client id (and optionally a secret) the
/// user typed in, from a screen piece 7 builds — no network call at all.
/// The only validation this function owns is non-emptiness. §41.1's 8-
/// character minimum for a pasted SECRET has one copy, in
/// `secrets::check_oauth_client_secret`; `persist_registration_outcome`
/// runs it before any write and the bind calls it again, so it is not
/// duplicated here.
#[allow(dead_code)] // no production caller until piece 7 builds screen 7's submit; exercised by this module's own tests
fn register_with_pasted_client_id(client_id: String, client_secret: Option<String>) -> Result<ClientRegistration, String> {
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("Paste the client ID the service gave you.".to_string());
    }
    let client_secret = client_secret.and_then(|s| {
        let trimmed = s.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    Ok(ClientRegistration { client_id, client_secret })
}

/// §41.5's order (ADR-0071 Decision 14), before any network call is
/// made: CIMD first, then the gate that decides whether DCR is even
/// eligible. Shared by `register_client` (production) and
/// `register_client_via` (the test seam) so the decision itself is
/// written once — only the actual DCR network call differs between them
/// (net-guarded in production, direct in tests).
enum RegistrationPlan {
    /// CIMD applies — already resolved, no network call, nothing else
    /// is tried (DCR included, even if a `registration_endpoint` is
    /// also present — the conjunction below).
    Cimd(ClientRegistration),
    /// CIMD does not apply AND a `registration_endpoint` is offered —
    /// DCR is eligible and the caller attempts it.
    TryDcr(String),
    /// Neither automatic route applies — ruling 12's pasted route.
    Pasted,
}

fn plan_registration(oauth_meta: &OAuthMeta) -> RegistrationPlan {
    if oauth_meta.cimd_supported {
        return RegistrationPlan::Cimd(register_via_cimd());
    }
    match oauth_meta.endpoints.registration_endpoint.clone() {
        Some(registration_endpoint) => RegistrationPlan::TryDcr(registration_endpoint),
        None => RegistrationPlan::Pasted,
    }
}

/// The whole automatic-registration dispatch, per §41.5's written order:
/// (1) CIMD, when `oauth_meta.cimd_supported` — no network call,
/// decided first, and DCR is never reached when this applies; (2) DCR,
/// only when CIMD does NOT apply AND a `registration_endpoint` IS
/// offered — any failure (net-guard refusal, transport error, malformed
/// response, or a response missing `client_id`) is named, never
/// retried, and resolves to `RequiresPastedClientId`, not a hard error
/// from this function (ruling 12: pasted is the signal the caller shows
/// screen 7 for, not a failure state); (3) otherwise, a pasted client id
/// is required.
///
/// `open_guarded_connection` (net-guarded, redirect-refusing,
/// `mcp_transport.rs`) is reused here, not a second HTTP client — the
/// fence's own rule for this PR.
#[allow(dead_code)] // no production caller until piece 4 wires the sign-in flow; exercised directly by this module's own tests
pub async fn register_client(oauth_meta: &OAuthMeta, loopback_redirect_uri: &str) -> ClientRegistrationOutcome {
    match plan_registration(oauth_meta) {
        RegistrationPlan::Cimd(registration) => {
            eprintln!("[OAUTH] register_client: using CIMD, client_id={}", registration.client_id);
            ClientRegistrationOutcome::Cimd(registration)
        }
        RegistrationPlan::TryDcr(registration_endpoint) => {
            match mcp_transport::open_guarded_connection(&registration_endpoint, "Pane/oauth-registration").await {
                Ok((_, client)) => match register_via_dcr(client, &registration_endpoint, loopback_redirect_uri).await {
                    Ok(registration) => {
                        eprintln!("[OAUTH] register_client: DCR succeeded at {}", registration_endpoint);
                        ClientRegistrationOutcome::Dcr(registration)
                    }
                    Err(e) => {
                        eprintln!("[OAUTH] register_client: DCR failed at {} ({:?}); a pasted client id is required", registration_endpoint, e);
                        ClientRegistrationOutcome::RequiresPastedClientId
                    }
                },
                Err(e) => {
                    eprintln!(
                        "[OAUTH] register_client: registration_endpoint {} not usable (class={}); a pasted client id is required",
                        registration_endpoint,
                        e.log_class()
                    );
                    ClientRegistrationOutcome::RequiresPastedClientId
                }
            }
        }
        RegistrationPlan::Pasted => {
            eprintln!("[OAUTH] register_client: neither CIMD nor DCR usable; a pasted client id is required");
            ClientRegistrationOutcome::RequiresPastedClientId
        }
    }
}

/// Test seam, same carve-out shape `discover_oauth_metadata`/
/// `discover_oauth_metadata_via` already use in `mcp_transport.rs`: takes
/// an already-built `reqwest::Client` so this module's own tests can
/// drive the real DCR round trip against a plain-HTTP mock server
/// (`open_guarded_connection` is HTTPS-only and would refuse a mock
/// server's loopback address by construction — the guard itself is
/// never skipped in production code; only tests reach this function
/// directly). Shares `plan_registration` with `register_client`, so the
/// CIMD-first, DCR-only-by-conjunction order under test here is the
/// exact same decision production runs, not a re-implementation of it.
#[allow(dead_code)]
async fn register_client_via(
    oauth_meta: &OAuthMeta,
    loopback_redirect_uri: &str,
    client: reqwest::Client,
) -> ClientRegistrationOutcome {
    match plan_registration(oauth_meta) {
        RegistrationPlan::Cimd(registration) => ClientRegistrationOutcome::Cimd(registration),
        RegistrationPlan::TryDcr(registration_endpoint) => {
            match register_via_dcr(client, &registration_endpoint, loopback_redirect_uri).await {
                Ok(registration) => ClientRegistrationOutcome::Dcr(registration),
                Err(e) => {
                    eprintln!("[OAUTH] register_client_via: DCR failed ({:?}); a pasted client id is required", e);
                    ClientRegistrationOutcome::RequiresPastedClientId
                }
            }
        }
        RegistrationPlan::Pasted => ClientRegistrationOutcome::RequiresPastedClientId,
    }
}

/// One function per operation (task hard constraint): the ONLY place any
/// of the three registration paths' outcome gets written to the
/// database. `client_id` merges into `oauth_meta` via
/// `mcp_connections::write_oauth_meta` (already merge-safe — piece 2's
/// own doc comment on that function). A `client_secret`, when present,
/// goes into the connection's ONE sign-in entry via
/// `secrets::bind_oauth_secret_to_connection` — ruling 3, never a second
/// row, never a bespoke write path per registration path.
///
/// #817 item 2 (Matt's Q9): the error is typed, so a caller never tells a
/// refusal from a failed local write by its text.
#[allow(dead_code)] // no production caller until piece 4 wires the sign-in flow; exercised directly by this module's own tests
fn persist_registration_outcome(
    conn: &rusqlite::Connection,
    connection_id: &str,
    oauth_meta: &OAuthMeta,
    outcome: &ClientRegistrationOutcome,
) -> Result<(), PersistRegistrationError> {
    let registration = match outcome {
        ClientRegistrationOutcome::Dcr(r) | ClientRegistrationOutcome::Cimd(r) | ClientRegistrationOutcome::Pasted(r) => r,
        ClientRegistrationOutcome::RequiresPastedClientId => return Ok(()),
    };
    if let Some(client_secret) = &registration.client_secret {
        crate::secrets::check_oauth_client_secret(client_secret).map_err(PersistRegistrationError::Refused)?;
    }

    let mut fresh = oauth_meta.clone();
    fresh.client_id = Some(registration.client_id.clone());
    mcp_connections::write_oauth_meta(conn, connection_id, &fresh)
        .map_err(|_| PersistRegistrationError::LocalWrite("write_oauth_meta"))?;

    if let Some(client_secret) = &registration.client_secret {
        let (connection_name, bound_origin): (String, String) = conn
            .query_row(
                "SELECT name, origin FROM connections WHERE id = ?1",
                rusqlite::params![connection_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| PersistRegistrationError::LocalWrite("connection_lookup"))?;
        let secret_name = crate::secrets::generate_unique_oauth_secret_name(conn, &connection_name)
            .map_err(|_| PersistRegistrationError::LocalWrite("secret_name"))?;
        let secret_id = Uuid::new_v4().to_string();
        crate::secrets::bind_oauth_secret_to_connection(conn, &secret_id, &secret_name, connection_id, &bound_origin, client_secret)
            .map_err(|_| PersistRegistrationError::LocalWrite("bind_secret"))?;
    }

    Ok(())
}

/// Why saving a registration failed (#817 item 2, Matt's Q9).
#[derive(Debug, PartialEq)]
pub enum PersistRegistrationError {
    /// Pane's own check refused a pasted value before anything was
    /// written. Carries Pane's own line; screen 7 lets the user retry.
    Refused(String),
    /// A local read or write failed. Carries only the step, for the log,
    /// never the error's text. Shows W1 and ends the attempt.
    LocalWrite(&'static str),
}

/// Piece 4's entry point for the DCR/CIMD half of registration: register,
/// then persist, in one call — matching this piece's own required
/// done-condition ("DCR succeeds → client_id persisted in oauth_meta,
/// client secret... in the connection's single sign-in entry"), not left
/// as two separate steps piece 4 has to remember to chain correctly.
/// `connection_id` must already name a real row (§41's "nothing is
/// inserted until..." pattern means the connection row exists by the
/// time sign-in starts) — see this module's header comment for exactly
/// when piece 4 must call this relative to binding its loopback port.
///
/// Takes `&DbState`, not a bare `&rusqlite::Connection` — piece 7 finding
/// (#553): this function's own caller chain ultimately runs inside a
/// real `#[tauri::command] async fn`, whose returned future the Tauri
/// runtime requires to be `Send`. A bare `&rusqlite::Connection` held
/// across the `register_client(...).await` above would make this
/// function's own future `!Send` (`Connection` is `Send` but not `Sync`,
/// so a reference to it is not `Send` either — the exact same
/// constraint `revoke_tokens_best_effort`'s own doc comment already
/// names for a DIFFERENT function in this file), which the compiler only
/// catches once something actually tries to register this as a
/// `#[tauri::command]` — confirmed directly, not assumed: piece 3/4's
/// original `&rusqlite::Connection` signature compiled cleanly and
/// passed every one of this module's own direct-call unit tests, and
/// only failed once piece 7 wired a real command around it. Fixed here
/// by locking only for the final, synchronous persist step — the same
/// short-lived-lock convention `recheck_endpoints_at_test`/
/// `revoke_tokens_best_effort` already use.
pub async fn register_and_persist_client(
    db: &crate::database::DbState,
    connection_id: &str,
    oauth_meta: &OAuthMeta,
    loopback_redirect_uri: &str,
) -> Result<ClientRegistrationOutcome, String> {
    let outcome = register_client(oauth_meta, loopback_redirect_uri).await;
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    persist_registration_outcome(&conn, connection_id, oauth_meta, &outcome).map_err(|e| format!("{:?}", e))?;
    Ok(outcome)
}

/// Ruling 12's pasted route, screen 7's submit: no network call, so this
/// is synchronous — register (validate), then persist, through the SAME
/// `persist_registration_outcome` the automatic paths use, not a second
/// write path for the manual one.
#[allow(dead_code)] // no production caller until piece 7 builds screen 7's submit; exercised directly by this module's own tests
pub fn register_and_persist_pasted_client(
    conn: &rusqlite::Connection,
    connection_id: &str,
    oauth_meta: &OAuthMeta,
    client_id: String,
    client_secret: Option<String>,
) -> Result<ClientRegistrationOutcome, PersistRegistrationError> {
    let registration = register_with_pasted_client_id(client_id, client_secret).map_err(PersistRegistrationError::Refused)?;
    let outcome = ClientRegistrationOutcome::Pasted(registration);
    persist_registration_outcome(conn, connection_id, oauth_meta, &outcome)?;
    Ok(outcome)
}

// ─── Piece 4: authorization code + PKCE (S256) + loopback listener ────────
//
// §41.5, §3.3 of Reed's PR 3 scope, ADR-0071 Decision 14, build PR 3
// piece 4 (#553). The interactive half: build the authorization URL
// (PKCE `code_challenge`/`S256`, a fresh `state`, RFC 8707's `resource`
// naming the connection's own MCP address), hand it to the system browser
// (the caller's job — see `open_browser`'s own doc comment below for why
// this module never shells out itself), receive exactly one callback on
// the loopback listener piece 3's header comment already named the call
// order for, validate `state` (always) and `iss` (when present), and
// exchange the code for tokens at the pinned token endpoint — all under
// a five-minute cap (ruling 13). On success, the tokens land in the
// connection's ONE sign-in entry via `secrets::store_oauth_tokens`
// (ruling 5: one write, no two-phase write).
//
// Ruling 4's coexistence (Reed's own flagged question, #553, Matt's
// ruling): the net guard (`mcp_transport::open_guarded_connection`,
// `net_guard::is_blocked_ip`) gates OUTBOUND requests Pane makes TO a
// service — the token exchange below is the one network call this
// module's piece-4 code makes, and it IS net-guarded, same as every
// other outbound call this crate makes. `LoopbackListener` is the
// opposite direction: an INBOUND local server Pane runs to receive the
// browser's redirect. It binds `127.0.0.1` directly via `TcpListener`,
// never through `open_guarded_connection` — there is nothing to guard
// against inbound traffic Pane itself chose to listen for. See
// `the_redirect_address_is_refused_by_the_outbound_guard_proving_the_
// boundary_is_real` below for the test that pins this boundary by
// PROOF (feeding the listener's own real redirect address through the
// outbound guard and confirming it is refused) rather than by assertion.

/// RFC 7636 §4.1's PKCE pair: a `code_verifier` (32 random bytes,
/// base64url-no-padding — well inside the RFC's 43–128 character
/// allowed range) and its `code_challenge` (`BASE64URL-ENCODE(SHA256(
/// code_verifier))`, `code_challenge_method=S256`, never the deprecated
/// `plain` method — §41.5's own "PKCE (S256)" wording, not a choice this
/// function makes per call).
fn generate_pkce_pair() -> (String, String) {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

/// A fresh, cryptographically random `state` value — §3.3 of the PR 3
/// scope: "not reused across attempts, not derived from the connection id
/// or anything guessable." 24 random bytes (192 bits), base64url-no-pad.
fn generate_state() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Builds the live authorization request URL: `response_type=code`,
/// the resolved `client_id` (whichever of the three registration paths
/// produced it), the SAME `redirect_uri` the loopback listener actually
/// bound (ruling 2 — this function never invents or substitutes a
/// different one), the fresh `state`, PKCE's `code_challenge`/
/// `code_challenge_method=S256`, and RFC 8707's `resource` naming the
/// connection's own MCP address (the audience-binding mechanism §41.3's
/// destination lock depends on).
fn build_authorization_url(
    authorization_endpoint: &str,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
    resource: &str,
    scopes: &[String],
) -> Result<url::Url, String> {
    let mut url = url::Url::parse(authorization_endpoint)
        .map_err(|e| format!("the authorization endpoint's address is malformed: {}", e))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("response_type", "code");
        pairs.append_pair("client_id", client_id);
        pairs.append_pair("redirect_uri", redirect_uri);
        pairs.append_pair("state", state);
        pairs.append_pair("code_challenge", code_challenge);
        pairs.append_pair("code_challenge_method", "S256");
        pairs.append_pair("resource", resource);
        if !scopes.is_empty() {
            pairs.append_pair("scope", &scopes.join(" "));
        }
    }
    Ok(url)
}

/// What the loopback callback request's query string carries, parsed —
/// nothing here is trusted until `run_authorization_code_sign_in_via`
/// validates `state`/`iss`/`error` below.
#[derive(Debug, Clone, Default, PartialEq)]
struct CallbackParams {
    code: Option<String>,
    state: Option<String>,
    iss: Option<String>,
    error: Option<String>,
}

fn parse_callback_query(query: &str) -> CallbackParams {
    let mut params = CallbackParams::default();
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "code" => params.code = Some(value.into_owned()),
            "state" => params.state = Some(value.into_owned()),
            "iss" => params.iss = Some(value.into_owned()),
            "error" => params.error = Some(value.into_owned()),
            _ => {}
        }
    }
    params
}

/// Ruling 14's five failure modes, named rather than collapsed into one
/// `String` — a test can assert the SPECIFIC variant a given scenario
/// produces, and `user_message` is the one place the exact copy lives,
/// so piece 7 (and this module's own tests) never risk a second,
/// drifted copy of the same string.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SignInError {
    /// "The 5-minute wait ended before <Name> sent you back."
    TimedOut,
    /// The caller's own cancel signal fired (ruling 13's Cancel button) —
    /// closes the listener and saves nothing.
    Cancelled,
    /// The authorization server's callback carried an explicit
    /// `error=...` parameter (the standard OAuth error-response shape —
    /// the user declined, or the server otherwise refused).
    Refused(String),
    /// Opening the system browser itself failed — before any callback
    /// could ever arrive.
    BrowserCouldNotOpen,
    /// The callback's `state` didn't match this attempt's, or its `iss`
    /// (when present) didn't match the pinned issuer, or it carried no
    /// `code` at all without an explicit `error` either — every case
    /// where "this isn't a well-formed reply to the request we sent."
    ReplyMismatch,
    /// #817 item 15b: the sign-in could not start on this computer
    /// (the loopback listener, the authorization address, the token
    /// client, a lock, or a local read or write before the browser step).
    /// Nothing changed. Shows W1; the cause goes to the log as a class.
    SetupFailed,
    /// #817 item 15b: the service took part, but the token step failed
    /// (the exchange request, its status, an unreadable or empty reply,
    /// or a lock before the tokens are stored). Nothing was saved. Shows
    /// W3; the log carries a class and, for a refused exchange, only the
    /// HTTP status code.
    FinishFailed,
    /// #817 item 15b: the service issued tokens but `store_oauth_tokens`
    /// failed. Shows refresh line 6 (`token_save_failed_line`).
    TokenSaveFailed,
    /// Ruling 1 (#553, Matt, 2026-12-03), screen 7's pasted-client-id
    /// submit only: Pane's OWN local validation rejected the pasted
    /// value before any network call at all: either
    /// `register_with_pasted_client_id`'s empty-after-trim check
    /// ("Paste the client ID the service gave you.") or the shared
    /// client secret length check (`secrets::check_oauth_client_secret`,
    /// run first by `persist_registration_outcome`). Named apart from
    /// `SetupFailed` on purpose: this is the one failure mode screen 7's
    /// own caller must treat as retryable-in-place rather than rolling
    /// the connection back (see `is_retryable_client_id_rejection`
    /// below), so it must not be told apart from "the DB lock failed"
    /// by text.
    ClientIdRejected(String),
}

impl SignInError {
    /// Ruling 14 (#553, design rulings, 2026-12-02) — exact copy, `<Name>`
    /// interpolated with the connection's own name. In every one of
    /// these five cases, nothing is saved (proven per-mode by this
    /// module's own tests, not just asserted here). Piece 7 wiring
    /// (#553): `connection_reauth_oauth` (`mcp_connections.rs`) is the
    /// production caller, surfacing this string on screen 2 when
    /// "Sign in again" fails.
    pub(crate) fn user_message(&self, name: &str) -> String {
        match self {
            SignInError::TimedOut => {
                format!("Sign-in didn't finish. The 5-minute wait ended before {} sent you back. Nothing was saved.", name)
            }
            SignInError::Cancelled => format!("You cancelled on {}'s page. Nothing was saved.", name),
            SignInError::Refused(_) => format!("{} refused the sign-in. Nothing was saved.", name),
            SignInError::BrowserCouldNotOpen => {
                "Pane couldn't open your browser. Copy this link and open it yourself.".to_string()
            }
            SignInError::ReplyMismatch => {
                format!("The reply from {} didn't match this sign-in, so Pane ignored it. Try again.", name)
            }
            SignInError::SetupFailed => "Pane couldn't start the sign-in on this computer. Nothing was saved. Try again.".to_string(),
            SignInError::FinishFailed => {
                format!("{} accepted your sign-in, but Pane couldn't finish it. Nothing was saved. Try again.", name)
            }
            SignInError::TokenSaveFailed => token_save_failed_line(name),
            SignInError::ClientIdRejected(msg) => msg.clone(),
        }
    }

    /// Ruling 1 (#553, Matt, 2026-12-03): true for exactly the failure
    /// signals that are a response to the CLIENT ID ITSELF, where
    /// resubmitting a different one at screen 7 is the correct next
    /// step — `ClientIdRejected` (Pane's own local validation, e.g. an
    /// empty paste, caught before any network call) and a `Refused`
    /// callback whose OAuth `error` code is one of the two RFC 6749
    /// §5.2 codes that name a client-identification failure
    /// (`invalid_client`, `unauthorized_client`).
    ///
    /// Every other `Refused` code — `access_denied` (the user declined
    /// CONSENT, nothing to do with whether the client id was valid),
    /// `invalid_scope`, `server_error`, anything else a service sends —
    /// is NOT about the client id and stays genuinely fatal, same as
    /// `TimedOut`, `Cancelled`, `BrowserCouldNotOpen`, `ReplyMismatch`,
    /// `SetupFailed`, `FinishFailed`, and `TokenSaveFailed`: none of
    /// those are the service telling us the client id specifically was
    /// the problem, so retrying the same submit with a different id
    /// would not address whatever actually went wrong. Those three carry
    /// unrelated Pane-side failures (a DB lock error, a failed token
    /// exchange or token-storage write after the service already
    /// accepted the client id). If real-world testing shows a client id
    /// rejection landing in `FinishFailed` more often than in `Refused`,
    /// that is Matt's call to widen this, not a guess made here.
    ///
    /// `connection_oauth_sign_in_submit_pasted_client_id_via`
    /// (`mcp_connections.rs`, screen 7's submit) is this method's one
    /// call site. `connection_oauth_sign_in_start`/`connection_reauth_
    /// oauth` never reach screen 7 and never call this.
    pub(crate) fn is_retryable_client_id_rejection(&self) -> bool {
        match self {
            SignInError::ClientIdRejected(_) => true,
            SignInError::Refused(code) => code == "invalid_client" || code == "unauthorized_client",
            SignInError::TimedOut
            | SignInError::Cancelled
            | SignInError::BrowserCouldNotOpen
            | SignInError::ReplyMismatch
            | SignInError::SetupFailed
            | SignInError::FinishFailed
            | SignInError::TokenSaveFailed => false,
        }
    }
}

/// The loopback listener step that failed (#817 item 15b).
#[derive(Debug, Clone, Copy)]
enum ListenerStep {
    Bind,
    ReadPort,
    Accept,
    ReadReply,
}

/// Maps a loopback listener failure to its `SignInError`. The log gets
/// the step and the error's kind, never its text.
fn listener_failure(step: ListenerStep, e: &std::io::Error) -> SignInError {
    let class = format!("{:?}", e.kind());
    sign_in_step_failed(SignInError::SetupFailed, &format!("listener_{:?}", step), &class)
}

/// Logs a failed sign-in step by its class only and returns `error`
/// (#817 item 15b). No error text: it can carry OS, database, or service
/// text.
fn sign_in_step_failed(error: SignInError, step: &str, class: &str) -> SignInError {
    eprintln!("[OAUTH] sign-in step failed: step={}, class={}", step, class);
    error
}

/// The cap on one sign-in attempt's wait for the browser (ruling 14). One
/// value for every sign-in route.
pub(crate) const FIVE_MINUTES: Duration = Duration::from_secs(300);

/// The log line for a sign-in the service refused (#817 item 4, §41.5): a
/// class label only. The service's `error` is outside text, so it is never
/// logged; it stays in `Refused` for the retry rule.
fn refused_sign_in_log_line(connection_name: &str, _service_error: &str) -> String {
    format!("[OAUTH] run_authorization_code_sign_in: {} refused the sign-in, class=refused", connection_name)
}

/// The log line for a reply whose `iss` is not the pinned issuer (#782,
/// §41.5): a class label only. Both values are outside text (the reply's
/// own, and the one discovery pinned from the service), so neither is
/// logged.
fn issuer_mismatch_log_line(connection_name: &str, _got_iss: &str, _pinned_issuer: &str) -> String {
    format!("[OAUTH] run_authorization_code_sign_in: {} sent a reply from a different issuer, class=issuer_mismatch — the reply was ignored", connection_name)
}

/// Refresh line 6 (§41.5): the service accepted the sign-in but Pane
/// could not store it. Shared by the refresh and the sign-in.
fn token_save_failed_line(name: &str) -> String {
    format!("{} accepted your sign-in, but Pane couldn't save it to your system keychain. Sign in again.", name)
}

/// Ruling 2 step 1: binds the ephemeral port FIRST, `127.0.0.1` (IPv4
/// loopback) ONLY — never `0.0.0.0`. An inbound-only local server; see
/// this section's own header comment for why this is never routed
/// through the outbound net guard.
pub(crate) struct LoopbackListener {
    listener: TcpListener,
    port: u16,
}

impl LoopbackListener {
    pub(crate) async fn bind() -> Result<Self, SignInError> {
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| listener_failure(ListenerStep::Bind, &e))?;
        let port = listener.local_addr().map_err(|e| listener_failure(ListenerStep::ReadPort, &e))?.port();
        eprintln!("[OAUTH] LoopbackListener::bind: bound 127.0.0.1:{}", port);
        Ok(Self { listener, port })
    }

    #[cfg(test)]
    fn port(&self) -> u16 {
        self.port
    }

    /// Ruling 2 step 2: the EXACT redirect address every downstream
    /// caller (registration, the authorization URL, the token exchange)
    /// must use — this module defines it once, here, and never a second
    /// copy of the string.
    pub(crate) fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}/callback", self.port)
    }

    /// Ruling 13: the wait ends after five minutes; Cancel closes the
    /// listener and saves nothing. Accepts exactly ONE callback request —
    /// `self` is consumed, so there is no second `accept()` call possible
    /// even if a second request arrived first; any later request to the
    /// same address finds nothing listening.
    async fn await_callback(self, timeout: Duration, cancel_rx: oneshot::Receiver<()>) -> Result<CallbackParams, SignInError> {
        tokio::select! {
            accepted = self.listener.accept() => {
                let (stream, _) = accepted.map_err(|e| listener_failure(ListenerStep::Accept, &e))?;
                read_one_callback_request(stream).await
            }
            _ = tokio::time::sleep(timeout) => {
                eprintln!("[OAUTH] LoopbackListener::await_callback: the {:?} wait ended with no callback", timeout);
                Err(SignInError::TimedOut)
            }
            _ = cancel_rx => {
                eprintln!("[OAUTH] LoopbackListener::await_callback: cancelled");
                Err(SignInError::Cancelled)
            }
        }
    }
}

/// Reads the one HTTP request the browser's redirect sends, parses its
/// query string, and replies with a small page so the tab doesn't sit on
/// a spinner — then the connection (and the listener that produced it)
/// is dropped, closing it. A malformed/empty request (no valid HTTP
/// request line at all) is `SignInError::ReplyMismatch`, not a panic —
/// "this isn't a well-formed reply to the request we sent."
async fn read_one_callback_request(mut stream: tokio::net::TcpStream) -> Result<CallbackParams, SignInError> {
    let mut buf = [0u8; 8192];
    let n = stream
        .read(&mut buf)
        .await
        .map_err(|e| listener_failure(ListenerStep::ReadReply, &e))?;
    let request_text = String::from_utf8_lossy(&buf[..n]);
    let request_line = request_text.lines().next().unwrap_or("");
    let path_and_query = request_line.split_whitespace().nth(1).ok_or(SignInError::ReplyMismatch)?;
    let query = path_and_query.splitn(2, '?').nth(1).unwrap_or("");
    let params = parse_callback_query(query);

    let body = "<html><body>You can close this tab and return to Pane.</body></html>";
    let response =
        format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
    // Best-effort: the browser tab's own rendering doesn't change whether
    // sign-in succeeded — the callback's QUERY STRING (already parsed
    // above) is the entire signal this flow acts on.
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;

    Ok(params)
}

/// RFC 6749 §4.1.3's token request shape, form-urlencoded (not JSON —
/// the RFC's own required content type). `client_secret`/`resource` are
/// both optional on the wire: a public client (`token_endpoint_auth_
/// method: none`, §41.5) sends no secret, and `resource` is always sent
/// (RFC 8707, naming the connection's MCP address).
#[derive(Debug, Clone, Serialize)]
struct TokenRequest<'a> {
    grant_type: &'a str,
    code: &'a str,
    redirect_uri: &'a str,
    client_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_secret: Option<&'a str>,
    code_verifier: &'a str,
    resource: &'a str,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

/// Why the token exchange failed, for the log only (#817 item 15b).
#[derive(Debug)]
enum TokenExchangeError {
    Transport(reqwest::Error),
    Status(reqwest::StatusCode),
    Parse(serde_json::Error),
}

/// The log line for a failed token exchange: a class, and for a refused
/// exchange only the HTTP status code. Never the reply, the status text,
/// or a serde error's text (it can quote the reply).
fn token_exchange_log_line(e: &TokenExchangeError) -> String {
    let class = match e {
        TokenExchangeError::Transport(err) if err.is_timeout() => "transport_timeout".to_string(),
        TokenExchangeError::Transport(err) if err.is_connect() => "transport_connect".to_string(),
        TokenExchangeError::Transport(_) => "transport".to_string(),
        TokenExchangeError::Status(status) => format!("status, status={}", status.as_u16()),
        TokenExchangeError::Parse(err) => format!("parse, kind={:?}", err.classify()),
    };
    format!("[OAUTH] exchange_code_for_tokens: token exchange failed, class={}", class)
}

/// Logs a failed token exchange and returns `SignInError::FinishFailed`.
fn token_exchange_failed(e: TokenExchangeError) -> SignInError {
    eprintln!("{}", token_exchange_log_line(&e));
    SignInError::FinishFailed
}

/// The token exchange itself — `client` is ALREADY net-guarded (the
/// caller's job, matching every other network call in this module); this
/// function never builds its own client. Sends the REAL `code_verifier`
/// (PKCE), the SAME `redirect_uri` the authorization request carried,
/// and `resource` again (RFC 8707) — a service that checks either value
/// against what the authorization request sent is exactly what this is
/// for.
async fn exchange_code_for_tokens(
    client: reqwest::Client,
    token_endpoint: &str,
    client_id: &str,
    client_secret: Option<&str>,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    resource: &str,
) -> Result<TokenResponse, SignInError> {
    let body =
        TokenRequest { grant_type: "authorization_code", code, redirect_uri, client_id, client_secret, code_verifier, resource };

    let response = client
        .post(token_endpoint)
        .form(&body)
        .send()
        .await
        .map_err(|e| token_exchange_failed(TokenExchangeError::Transport(e)))?;

    if !response.status().is_success() {
        return Err(token_exchange_failed(TokenExchangeError::Status(response.status())));
    }

    let text = response.text().await.unwrap_or_default();
    serde_json::from_str(&text).map_err(|e| token_exchange_failed(TokenExchangeError::Parse(e)))
}

/// Piece 4's whole interactive half, shared by the production entry
/// point and its test seam (the same `_via` carve-out this module's
/// registration functions already use — see `register_client`/
/// `register_client_via`): given an already-registered `client_id`
/// (piece 3) and already-pinned `oauth_meta` (piece 2 — §41.3's "use
/// them, do not re-derive at use time"), run the authorization-code +
/// PKCE flow end to end, validate the reply, exchange the code, and
/// persist the resulting tokens into the connection's ONE sign-in entry.
///
/// `open_browser` is injected rather than hardcoded to a real system-
/// browser call: this module's own tests drive every one of ruling 14's
/// five failure modes deterministically (no real browser, no real user,
/// in a `cargo test` run) by giving this parameter a closure that acts
/// as the fake authorization server's own browser-mediated redirect —
/// receiving the real authorization URL this function built, and (for
/// the success/refused/mismatched cases) hitting the real bound
/// `redirect_uri` with a crafted callback, exactly the way a real browser
/// would after a real sign-in page. Production's own caller (piece 7,
/// not built yet) supplies a closure that shells out via
/// `tauri_plugin_shell`, matching this codebase's own convention
/// (`attachments.rs`'s `ShellExt::open`) for opening something in the
/// user's default browser — this module does not do so itself, and
/// never needs a `tauri::AppHandle` to be tested.
/// Piece 7 wiring: `listener` is ALREADY bound by the caller (ruling 2,
/// steps 1-2) — this function no longer binds its own. Registration
/// (ruling 2, step 3 — `register_and_persist_client`, run by the
/// caller BETWEEN binding and calling this function) needs the exact
/// redirect address this listener is bound to before it can send a DCR
/// request, which is why the bind can no longer happen inside this
/// function: by the time `client_id` reaches this call, a DCR
/// registration (when that was the path taken) has already named this
/// SAME listener's redirect_uri in its request body. See
/// `register_new_oauth_connection`/`continue_pasted_oauth_sign_in` (the
/// two production orchestrators) for the full bind → register → sign-in
/// sequence ruling 2 describes end to end.
/// Piece 7 Send-safety finding (#553), same as `register_and_persist_
/// client`'s own doc comment: takes `&DbState`, not a bare
/// `&rusqlite::Connection` — this function's own chain of awaits
/// (`open_browser`, `listener.await_callback`, `exchange_code_for_
/// tokens`) would otherwise make ANY `#[tauri::command]` wrapping it
/// (even indirectly) produce a non-`Send` future, confirmed directly by
/// registering a throwaway command around the pre-fix signature and
/// reading the compiler's own error. `conn` is only actually NEEDED at
/// the very last line (`store_oauth_tokens`) — locked there, briefly,
/// after every await has already completed.
#[allow(clippy::too_many_arguments)]
async fn run_authorization_code_sign_in_via<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    client_id: &str,
    client_secret: Option<&str>,
    token_client: reqwest::Client,
    listener: LoopbackListener,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
    attempt_timeout: Duration,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    // Ruling 2, step 2: the redirect URI is read off the ALREADY-BOUND
    // listener the caller gave us — never a fresh bind here.
    let redirect_uri = listener.redirect_uri();

    let (verifier, challenge) = generate_pkce_pair();
    let state = generate_state();

    // Step 4: the authorization URL, built with the SAME redirect_uri —
    // this function never substitutes a different one.
    let auth_url = build_authorization_url(
        &oauth_meta.endpoints.authorization_endpoint,
        client_id,
        &redirect_uri,
        &state,
        &challenge,
        resource,
        &oauth_meta.scopes,
    )
    .map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "authorization_url", "malformed"))?;

    // Step 5: open the browser. A failure here means the listener (bound
    // in step 1, never yet awaited) is simply dropped — nothing was ever
    // saved, and there is nothing to close beyond letting it go out of
    // scope.
    if let Err(e) = open_browser(auth_url.to_string()).await {
        eprintln!("[OAUTH] run_authorization_code_sign_in: couldn't open the browser for {}: {}", connection_name, e);
        return Err(SignInError::BrowserCouldNotOpen);
    }

    // Step 6: await the one callback, under the five-minute cap, awaiting
    // on the SAME listener bound in step 1 — never a fresh one.
    let callback = listener.await_callback(attempt_timeout, cancel_rx).await?;

    if let Some(error) = callback.error {
        eprintln!("{}", refused_sign_in_log_line(connection_name, &error));
        return Err(SignInError::Refused(error));
    }

    if callback.state.as_deref() != Some(state.as_str()) {
        eprintln!("[OAUTH] run_authorization_code_sign_in: state mismatch for {} — the reply was ignored", connection_name);
        return Err(SignInError::ReplyMismatch);
    }

    if let Some(iss) = &callback.iss {
        if iss != &oauth_meta.endpoints.issuer {
            eprintln!("{}", issuer_mismatch_log_line(connection_name, iss, &oauth_meta.endpoints.issuer));
            return Err(SignInError::ReplyMismatch);
        }
    }

    let Some(code) = callback.code else {
        eprintln!("[OAUTH] run_authorization_code_sign_in: {} sent back no code and no error — the reply was ignored", connection_name);
        return Err(SignInError::ReplyMismatch);
    };

    let tokens = exchange_code_for_tokens(
        token_client,
        &oauth_meta.endpoints.token_endpoint,
        client_id,
        client_secret,
        &code,
        &verifier,
        &redirect_uri,
        resource,
    )
    .await?;

    // A reply with no usable token is a failed token step, not a failed
    // save: the service did not hand one over.
    if tokens.access_token.trim().is_empty() {
        return Err(sign_in_step_failed(SignInError::FinishFailed, "token_exchange", "empty_access_token"));
    }

    let expiry = crate::secrets::TokenExpiry::from_expires_in(tokens.expires_in);

    {
        let conn = db.0.lock().map_err(|_| sign_in_step_failed(SignInError::FinishFailed, "store_tokens", "db_lock"))?;
        crate::secrets::store_oauth_tokens(
            &conn,
            connection_id,
            connection_name,
            bound_origin,
            &tokens.access_token,
            tokens.refresh_token.as_deref(),
            expiry,
        )
        .map_err(|_| sign_in_step_failed(SignInError::TokenSaveFailed, "store_tokens", "local_write"))?;
    }

    eprintln!("[OAUTH] run_authorization_code_sign_in: {} signed in successfully; tokens stored", connection_name);
    Ok(())
}

/// The production entry point: same as `run_authorization_code_sign_in_via`
/// above, except the token-exchange client is net-guarded here
/// (`mcp_transport::open_guarded_connection`, pinned to
/// `oauth_meta.endpoints.token_endpoint` — §41.3's "tokens go only to the
/// pinned token endpoint") rather than taken as a parameter — the exact
/// split `register_client`/`register_client_via` already establish for
/// the same reason (tests need a plain client pointed at a mock HTTP
/// server; `open_guarded_connection` is HTTPS-only and would refuse one
/// by construction).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_authorization_code_sign_in<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    client_id: &str,
    client_secret: Option<&str>,
    listener: LoopbackListener,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let (_, token_client) = mcp_transport::open_guarded_connection(&oauth_meta.endpoints.token_endpoint, "Pane/oauth-token-exchange")
        .await
        .map_err(|e| sign_in_step_failed(SignInError::SetupFailed, "token_client", e.log_class()))?;
    run_authorization_code_sign_in_via(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        oauth_meta,
        client_id,
        client_secret,
        token_client,
        listener,
        open_browser,
        cancel_rx,
        FIVE_MINUTES,
    )
    .await
}

/// Piece 7's top-level orchestrator for a BRAND NEW sign-in connection
/// (design screens 4-8, #553): binds the loopback listener FIRST (ruling
/// 2, step 1), registers a client against that exact redirect address
/// (ruling 2, steps 2-3 — `register_and_persist_client`, CIMD → DCR →
/// pasted per §41.5/ADR-0071 Decision 14), then either runs the
/// interactive sign-in (DCR/CIMD succeeded) or hands back
/// `RequiresPastedClientId` for the caller to show screen 7 — ruling 12:
/// "appears only when the service offers neither automatic route," a
/// named next step, not a failure. `client_secret`, when DCR issued one,
/// is read back from the connection's own sign-in entry
/// (`persist_registration_outcome` already wrote it there, ruling 3) so
/// this function never threads a secret value through its own return
/// type.
pub(crate) enum NewOAuthSignInOutcome {
    Signed,
    RequiresPastedClientId,
}

/// Shared by `register_new_oauth_connection`/`_via` and
/// `continue_pasted_oauth_sign_in`/`_via`: given a registration OUTCOME
/// already produced against the listener's own redirect_uri, persist it
/// (ruling 3), branch on ruling 12, and — for the two automatic paths —
/// run the interactive flow on the SAME listener.
#[allow(clippy::too_many_arguments)]
async fn finish_new_oauth_connection<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    outcome: ClientRegistrationOutcome,
    token_client: reqwest::Client,
    listener: LoopbackListener,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
    attempt_timeout: Duration,
) -> Result<NewOAuthSignInOutcome, SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let fresh_oauth_meta = {
        let conn = db.0.lock().map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "save_registration", "db_lock"))?;
        persist_registration_outcome(&conn, connection_id, oauth_meta, &outcome)
            .map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "save_registration", "local_write"))?;
        mcp_connections::read_oauth_meta(&conn, connection_id)
            .map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "read_oauth_meta", "local_read"))?
            .unwrap_or_else(|| oauth_meta.clone())
    };
    let registration = match &outcome {
        ClientRegistrationOutcome::Dcr(r) | ClientRegistrationOutcome::Cimd(r) => r.clone(),
        ClientRegistrationOutcome::RequiresPastedClientId => {
            // Ruling 12: a named next step, not a failure — the bound
            // listener is simply dropped here (nothing was ever awaited
            // on it); a fresh one is bound again once the user submits a
            // pasted client id (`continue_pasted_oauth_sign_in` below).
            return Ok(NewOAuthSignInOutcome::RequiresPastedClientId);
        }
        ClientRegistrationOutcome::Pasted(_) => {
            // Never produced by `register_client`/`register_client_via`'s
            // own match — named defensively rather than silently matched
            // away, per the build standard's "no silent failures" rule.
            return Err(sign_in_step_failed(SignInError::SetupFailed, "registration", "unexpected_pasted_outcome"));
        }
    };

    run_authorization_code_sign_in_via(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        &fresh_oauth_meta,
        &registration.client_id,
        registration.client_secret.as_deref(),
        token_client,
        listener,
        open_browser,
        cancel_rx,
        attempt_timeout,
    )
    .await?;
    Ok(NewOAuthSignInOutcome::Signed)
}

/// Test seam, same carve-out shape every other `_via` function in this
/// module already uses: both the registration network call and the
/// token-exchange client are injected plain `reqwest::Client`s, so this
/// module's own tests can point both at a single mock HTTP server
/// (`open_guarded_connection`/`register_client`'s own guard is HTTPS-only
/// and would refuse a mock server's loopback address by construction).
#[allow(clippy::too_many_arguments)]
async fn register_new_oauth_connection_via<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    registration_client: reqwest::Client,
    token_client: reqwest::Client,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
    attempt_timeout: Duration,
) -> Result<NewOAuthSignInOutcome, SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    // Ruling 2, step 1: bind the ephemeral port BEFORE anything else in
    // the attempt, so registration (when it needs to, i.e. DCR) can name
    // this exact address.
    let listener = LoopbackListener::bind().await?;
    let redirect_uri = listener.redirect_uri();
    let outcome = register_client_via(oauth_meta, &redirect_uri, registration_client).await;
    finish_new_oauth_connection(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        oauth_meta,
        outcome,
        token_client,
        listener,
        open_browser,
        cancel_rx,
        attempt_timeout,
    )
    .await
}

/// Piece 7's top-level orchestrator for a BRAND NEW sign-in connection
/// (design screens 4-8, #553): binds the loopback listener FIRST (ruling
/// 2, step 1), registers a client against that exact redirect address
/// (ruling 2, steps 2-3 — `register_client`, CIMD → DCR → pasted per
/// §41.5/ADR-0071 Decision 14), then either runs the interactive sign-in
/// (DCR/CIMD succeeded) or hands back `RequiresPastedClientId` for the
/// caller to show screen 7 — ruling 12: "appears only when the service
/// offers neither automatic route," a named next step, not a failure.
/// `client_secret`, when DCR issued one, is read back from the
/// connection's own sign-in entry (`persist_registration_outcome`
/// already wrote it there, ruling 3) so this function never threads a
/// secret value through its own return type.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn register_new_oauth_connection<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<NewOAuthSignInOutcome, SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    register_new_oauth_connection_token_via(db, connection_id, connection_name, bound_origin, resource, oauth_meta, None, open_browser, cancel_rx).await
}

/// §41 PR 3 correction session (#553, 2026-12-03, Matt): the test seam
/// `connection_oauth_sign_in_start_via` (`mcp_connections.rs`) needs to
/// prove its own `Signed` branch actually runs tool discovery — which
/// means reaching a REAL `Signed` outcome from THIS orchestrator against
/// a mock token endpoint, something `register_new_oauth_connection`
/// above could never do (its token client is always the net-guarded,
/// HTTPS-only one `open_guarded_connection` builds). Same shape/reasoning
/// as `refresh_tokens_for_dispatch`/`_via` (`mcp_oauth.rs`, piece 6): one
/// plain `Option<reqwest::Client>` parameter, resolved via a `match` at
/// the EXACT point the real call already lived — not a generic/closure,
/// because (per that function's own doc comment) that would require
/// restructuring this function's control flow for no benefit. `pub(crate)`
/// — not module-private like `register_new_oauth_connection_via` below —
/// because `connection_oauth_sign_in_start_via` (a different file) is the
/// one production-shaped caller that needs to thread an override down to
/// this exact spot; every REAL production call site (the `None` arm of
/// `register_new_oauth_connection` above, and `connection_oauth_sign_in_
/// start_via`'s own `None` branch) still resolves to the SAME `register_
/// client` + `open_guarded_connection` pair, in the SAME order, as
/// before this function existed — `Some(...)` is only ever constructed by
/// this module's own tests and by `connection_oauth_sign_in_start_via`'s
/// test-only `Some` branch. `registration_client` is deliberately NOT
/// made overridable here — Item 1's scope is the TOKEN-exchange client
/// only; a CIMD-supporting `oauth_meta` (no network call at all for
/// registration) is how this seam's own tests avoid needing a mock
/// registration endpoint too.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn register_new_oauth_connection_token_via<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    token_client_override: Option<reqwest::Client>,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<NewOAuthSignInOutcome, SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let listener = LoopbackListener::bind().await?;
    let redirect_uri = listener.redirect_uri();
    let outcome = register_client(oauth_meta, &redirect_uri).await;
    let token_client = match token_client_override {
        Some(c) => c,
        None => {
            mcp_transport::open_guarded_connection(&oauth_meta.endpoints.token_endpoint, "Pane/oauth-token-exchange")
                .await
                .map_err(|e| sign_in_step_failed(SignInError::SetupFailed, "token_client", e.log_class()))?
                .1
        }
    };
    finish_new_oauth_connection(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        oauth_meta,
        outcome,
        token_client,
        listener,
        open_browser,
        cancel_rx,
        FIVE_MINUTES,
    )
    .await
}

/// Piece 7's orchestrator for ruling 12's pasted-client-id continuation
/// (screen 7's submit): registration itself is synchronous and doesn't
/// need a bound listener at all (`register_and_persist_pasted_client`
/// makes no network call) — so this binds its OWN fresh listener for the
/// interactive half, independent of whatever port (if any) an earlier
/// attempt in the same flow happened to bind. This is safe per this
/// module's own header comment: the PUBLISHED/PASTED redirect address
/// (`PANE_STATIC_REDIRECT_URI`, no port) is what the user entered into
/// the service's OWN settings — RFC 8252 §7.3 requires the authorization
/// server to match a loopback redirect_uri ignoring its port, which is
/// exactly why a fresh ephemeral port here never needs to match anything
/// previously registered.
/// Build PR 3 §41 correction session (#553, 2026-12-03, Matt): `token_
/// client` is now `token_client_override: Option<reqwest::Client>` —
/// same shape/reasoning as `refresh_tokens_for_dispatch_via`'s own
/// parameter of the same name: resolved via a `match` at the EXACT spot
/// the real call already lived (now moved to the TOP of this function,
/// matching the production wrapper's own original order — token-client
/// resolution, THEN `register_and_persist_pasted_client`, THEN the
/// listener bind — so a resolution failure still leaves nothing
/// persisted, exactly as before). `continue_pasted_oauth_sign_in` below
/// is the thin wrapper every real caller still uses, passing `None`;
/// `Some(...)` is confined to this module's own tests.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn continue_pasted_oauth_sign_in_via<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    client_id: String,
    client_secret: Option<String>,
    token_client_override: Option<reqwest::Client>,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
    attempt_timeout: Duration,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let token_client = match token_client_override {
        Some(c) => c,
        None => {
            mcp_transport::open_guarded_connection(&oauth_meta.endpoints.token_endpoint, "Pane/oauth-token-exchange")
                .await
                .map_err(|e| sign_in_step_failed(SignInError::SetupFailed, "token_client", e.log_class()))?
                .1
        }
    };
    {
        let conn = db.0.lock().map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "save_pasted_client", "db_lock"))?;
        // Ruling 1 (#553, Matt, 2026-12-03): Pane's own refusal, before any
        // network call, is the "mistyped client id" case the caller treats
        // as retryable-in-place. A failed local write is W1 and ends the
        // attempt (Matt's Q9, #817). Told apart by type, never by text.
        register_and_persist_pasted_client(&conn, connection_id, oauth_meta, client_id.clone(), client_secret.clone()).map_err(
            |e| match e {
                PersistRegistrationError::Refused(line) => SignInError::ClientIdRejected(line),
                PersistRegistrationError::LocalWrite(step) => {
                    sign_in_step_failed(SignInError::SetupFailed, "save_pasted_client", step)
                }
            },
        )?;
    }
    let listener = LoopbackListener::bind().await?;
    run_authorization_code_sign_in_via(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        oauth_meta,
        &client_id,
        client_secret.as_deref(),
        token_client,
        listener,
        open_browser,
        cancel_rx,
        attempt_timeout,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn continue_pasted_oauth_sign_in<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    client_id: String,
    client_secret: Option<String>,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    continue_pasted_oauth_sign_in_via(
        db,
        connection_id,
        connection_name,
        bound_origin,
        resource,
        oauth_meta,
        client_id,
        client_secret,
        None,
        open_browser,
        cancel_rx,
        FIVE_MINUTES,
    )
    .await
}

/// Piece 7's orchestrator for an EXISTING connection's "Sign in again"
/// button (design screen 2, `needs_reauth`): unlike a brand-new
/// connection, a client is ALREADY registered (`oauth_meta.client_id`,
/// pinned the first time this connection ever signed in) — registration
/// is never re-run on a re-auth attempt. Re-running DCR here would
/// register a SECOND client with the authorization server and almost
/// certainly return a DIFFERENT `client_secret`, silently orphaning
/// whatever secret is already stored (ruling 3's "one sign-in entry")
/// without ever revoking the first registration — so this function
/// reads the existing `client_id`/`client_secret` back and skips
/// `register_client` entirely, binding only a fresh listener for THIS
/// attempt's port (RFC 8252 §7.3 is why a different port than the one
/// originally registered is fine).
pub(crate) async fn reauth_oauth_connection<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    reauth_oauth_connection_via(db, connection_id, connection_name, bound_origin, resource, oauth_meta, None, open_browser, cancel_rx).await
}

/// §41 PR 3 correction session (#553, 2026-12-03, Matt): closes the one
/// orchestrator in this module that had NO test seam at all —
/// `reauth_oauth_connection` above hardcoded `run_authorization_code_
/// sign_in`'s own net-guarded, HTTPS-only token client, so no test could
/// ever reach a mock token endpoint to prove `reauth_oauth_connection_
/// reuses_the_existing_client_id_and_secret_without_reregistering`'s own
/// claim for real (#553, the regression this correction session fixes).
/// Same shape/reasoning as `refresh_tokens_for_dispatch_via`'s own
/// `token_client_override` (piece 6, `mcp_oauth.rs`): a plain
/// `Option<reqwest::Client>`, resolved via `match` at the EXACT point —
/// right before the interactive flow's own token exchange — the real
/// call already lived, NOT a generic/closure (that function's own doc
/// comment's reasoning applies identically here: it would just move
/// where the guarded-connection-build happens in this function's control
/// flow for no benefit). The `None` branch calls `run_authorization_
/// code_sign_in` UNCHANGED — the exact same call, with the exact same
/// arguments, `reauth_oauth_connection` made directly before this
/// function existed — so production's code path is untouched, not just
/// equivalent. `Some(...)` is only ever constructed by tests: this
/// module's own, and `connection_reauth_oauth_via`'s test-only `Some`
/// branch (#811), the same `pub(crate)` shape `register_new_oauth_
/// connection_token_via` already uses for the new-connection route.
pub(crate) async fn reauth_oauth_connection_via<F, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    resource: &str,
    oauth_meta: &OAuthMeta,
    token_client_override: Option<reqwest::Client>,
    open_browser: F,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<(), SignInError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let Some(client_id) = oauth_meta.client_id.clone() else {
        return Err(sign_in_step_failed(SignInError::SetupFailed, "reauth", "no_client_id"));
    };
    let client_secret = {
        let conn = db.0.lock().map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "read_client_secret", "db_lock"))?;
        crate::secrets::oauth_tokens_for_connection(&conn, connection_id)
            .map_err(|_| sign_in_step_failed(SignInError::SetupFailed, "read_client_secret", "local_read"))?
            .and_then(|b| b.client_secret)
    };
    let listener = LoopbackListener::bind().await?;
    match token_client_override {
        None => {
            run_authorization_code_sign_in(
                db,
                connection_id,
                connection_name,
                bound_origin,
                resource,
                oauth_meta,
                &client_id,
                client_secret.as_deref(),
                listener,
                open_browser,
                cancel_rx,
            )
            .await
        }
        Some(token_client) => {
            run_authorization_code_sign_in_via(
                db,
                connection_id,
                connection_name,
                bound_origin,
                resource,
                oauth_meta,
                &client_id,
                client_secret.as_deref(),
                token_client,
                listener,
                open_browser,
                cancel_rx,
                FIVE_MINUTES,
            )
            .await
        }
    }
}

/// Piece 4's consumer of `CapabilityProbe::OAuthRequired`'s metadata
/// payload (piece 2's own deferred numbered question — Matt's ruling
/// left it to land in piece 3 or 4; piece 3 explicitly didn't, so this is
/// where it lands). Reads the connection's already-pinned `oauth_meta`
/// FIRST (§41.3: "endpoints were pinned by piece 2 — use them, do not
/// re-derive at use time") and only re-discovers when nothing is pinned
/// yet — the one gap left by `connection_probe_address` running BEFORE
/// any connection row exists to persist against (§1 of Reed's PR 3
/// scope). This is deliberately NOT ruling 9's re-discovery-and-compare
/// check (piece 5's own job: compare a FRESH probe against an EXISTING
/// pin and flip to `needs_reauth` on a mismatch) — this function only
/// ever runs when there is nothing pinned yet to compare against, so
/// there is no comparison to make.
///
/// Piece 7 wiring (#553): calls `mcp_transport::discover_oauth_metadata`
/// DIRECTLY rather than `mcp_transport::probe_capability` — by the time
/// this runs, the connection's own flow already knows OAuth is required
/// (the unauthenticated `initialize` 401/`WWW-Authenticate` round trip
/// that establishes that fact already happened once, in step 1's
/// `connection_probe_address`; re-running it here would just re-derive
/// the same "OAuth is required" fact a second time for no reason). This
/// is also what finally wires `OAuthDiscoveryError::user_message` — the
/// method `mcp_transport.rs`'s own doc comment names as still needing a
/// caller: a real discovery failure here is now the NAMED variant's own
/// sanctioned string (interpolated with the connection's name), not a
/// hand-duplicated generic string that silently dropped the name entirely
/// (the string this function used to return, verbatim, had no `{name}`
/// in it at all — a copy bug this fixes as a side effect of wiring the
/// real type through).
///
/// Takes `&DbState`, not a bare `&rusqlite::Connection` — the same
/// Send-safety finding `register_and_persist_client`'s own doc comment
/// names: a `&rusqlite::Connection` held across the `discover().await`
/// below would make any `#[tauri::command]` wrapping this function
/// (even indirectly) produce a non-`Send` future.
async fn ensure_oauth_meta_pinned_via<D, Fut>(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    discover: D,
) -> Result<OAuthMeta, String>
where
    D: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<OAuthMeta, mcp_transport::OAuthDiscoveryError>>,
{
    {
        let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
        if let Some(meta) = mcp_connections::read_oauth_meta(&conn, connection_id)? {
            return Ok(meta);
        }
    }
    match discover().await {
        Ok(meta) => {
            let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
            mcp_connections::write_oauth_meta(&conn, connection_id, &meta)?;
            Ok(meta)
        }
        Err(e) => {
            eprintln!("[OAUTH] ensure_oauth_meta_pinned_via: discovery failed for {}: {:?}", connection_name, e);
            Err(e.user_message(connection_name))
        }
    }
}

/// Production entry point: discovers against the connection's own live
/// address directly (see `ensure_oauth_meta_pinned_via`'s own doc comment
/// for why this calls `discover_oauth_metadata`, not `probe_capability`).
pub(crate) async fn ensure_oauth_meta_pinned(
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    address: &str,
) -> Result<OAuthMeta, String> {
    ensure_oauth_meta_pinned_via(db, connection_id, connection_name, || mcp_transport::discover_oauth_metadata(address, None)).await
}

// ─── Refresh (build PR 3 piece 5, #553) ───────────────────────────────────
//
// §41.5's Refresh bullet: "Before expiry and on a 401, one refresh at a
// time per connection. On failure: the tool call returns '<Name> needs
// you to sign in again. Settings, Connections.', the connection becomes
// `needs_reauth`, one bell notification is raised, and nothing retries
// in a loop." Rulings 5, 6, 8, 9, 10 and 15 are this piece's own.
//
// Three layers, the same split `register_client`/`register_client_via`
// and `run_authorization_code_sign_in`/`_via` already use, extended by
// one more layer for the DB/bell side effects a failure must apply:
//
//   1. `refresh_tokens_via` — the real mechanism: single-flight collapse,
//      ruling 9's compare (capped once per launch via `OAuthRefreshState`),
//      the refresh-grant token exchange, and ruling 5's one-write landing
//      via `secrets::store_oauth_tokens`. Takes an injected HTTP client and
//      an injected `discover` closure — this module's own tests point both
//      at a mock server; no AppHandle needed here.
//   2. `refresh_tokens` — the production wrapper: reads the connection's
//      pinned `oauth_meta`/registered `client_id` and the stored
//      refresh-token/client-secret blob, builds the net-guarded client
//      pinned to the TOKEN endpoint (§41.3: "the refresh token goes only
//      to the pinned token endpoint"), and calls (1). Still no AppHandle.
//   3. `apply_refresh_failure` — takes an `AppHandle` + a `RefreshFailure`
//      from (1)/(2) and applies ruling 8 (`needs_reauth` + `last_error`)
//      and the bell (`notifications::emit_or_update_connection_needs_
//      reauth_notification`, deduped per connection), returning the exact
//      §41.5 tool-call string. This is the ONE place `connections.status`
//      is written for a refresh failure — not duplicated in (1) or (2).
//
// No live trigger call site exists yet for either "before expiry" or "on
// a 401" — exactly the convention piece 4 already set for its own
// production entry point (`run_authorization_code_sign_in` has "No
// Tauri-command caller yet... piece 7's job"). Wiring the proactive
// check into the dispatch loop (`chat.rs`'s `connection_tool_call`
// branch) and the reactive retry after a live 401 is piece 6's job — see
// this piece's own handoff for exactly what piece 6 inherits. Ruling 9's
// "at Test" trigger is the one exception: `connection_test`
// (`mcp_connections.rs`) is a small, already-isolated, already-tested
// command — not part of the dispatch tree these functions deliberately
// stay out of — so THIS piece wires `recheck_endpoints_at_test` into it
// directly, sharing the same once-per-launch cap with the refresh
// trigger via one `OAuthRefreshState`.

/// Piece 7's cancellation side-channel for an in-flight interactive
/// sign-in attempt (ruling 13's Cancel button, design screen 5):
/// `connection_oauth_sign_in_start`/`_submit_pasted_client_id`/
/// `_reauth_start` install a fresh `oneshot::Sender` here right before
/// awaiting the loopback callback, and the separate
/// `connection_oauth_sign_in_cancel` command — a different Tauri command
/// invocation, running concurrently with the still-in-flight one — takes
/// and fires it. One slot, not a map: the Add-connection dialog and a
/// connection's "Sign in again" banner are both single, modal flows, so
/// only one sign-in attempt is ever interactive at a time app-wide; a
/// second `install()` before the first attempt finishes simply replaces
/// the slot, which is correct — the first attempt's own listener still
/// times out on its own five-minute cap regardless of what the slot now
/// points at, it just can no longer be cancelled early, an acceptable
/// residual the single-attempt-at-a-time UI never actually exercises.
#[derive(Default)]
pub struct PendingOAuthSignIn {
    cancel_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl PendingOAuthSignIn {
    /// Installs a fresh cancel channel for a new attempt, returning the
    /// receiver half to hand to `run_authorization_code_sign_in`.
    pub(crate) fn install(&self) -> oneshot::Receiver<()> {
        let (tx, rx) = oneshot::channel();
        *self.cancel_tx.lock().unwrap() = Some(tx);
        rx
    }

    /// Clears the slot once an attempt has concluded (success OR
    /// failure) — a stale sender left in the slot after its own attempt
    /// already ended would let a LATER, unrelated cancel click silently
    /// no-op against a channel nobody is listening on anymore; clearing
    /// it makes `cancel()`'s `false` return meaningful ("nothing is
    /// actually in flight") rather than ambiguous.
    pub(crate) fn clear(&self) {
        *self.cancel_tx.lock().unwrap() = None;
    }

    /// Fires the cancel signal for whatever attempt currently holds the
    /// slot. `true` when something was actually cancelled; `false` when
    /// no attempt was in flight (a no-op, not an error — the Cancel
    /// button can be clicked after an attempt already resolved on its
    /// own, e.g. a race with the five-minute timeout).
    pub(crate) fn cancel(&self) -> bool {
        match self.cancel_tx.lock().unwrap().take() {
            Some(tx) => {
                let _ = tx.send(());
                true
            }
            None => false,
        }
    }

    /// Ruling 3 (screens follow-up round, #553, Matt, 2026-12-03),
    /// `mcp_connections.rs`'s `clear_abandoned_oauth_sign_in_by_name`'s
    /// one caller: a non-mutating peek at whether ANY attempt currently
    /// holds this slot. Deliberately NOT `cancel()` — that function
    /// FIRES the cancel signal and TAKES the slot, both wrong for a
    /// caller that only wants to know "is something live right now,"
    /// not stop it. `true` exactly when `install()` has run for some
    /// attempt and neither `clear()` nor `cancel()` has run for it yet.
    pub(crate) fn is_live(&self) -> bool {
        self.cancel_tx.lock().unwrap().is_some()
    }
}

/// Ruling 9's once-per-launch bookkeeping, and the single-flight lock
/// registry — both deliberately in-memory, not a DB column
/// (`SCHEMA_VERSION` stays 98 for this PR), the same reasoning
/// `ConnectionRuntimeState`'s own doc comment already gives for ruling
/// 6's "already refreshed this launch" set. Registered once via
/// `.manage()` in `lib.rs`, same pattern. Every method takes `&self`
/// (not `&mut self`) — both inner collections are their own `Mutex`, so
/// concurrent callers never need exclusive access to the WHOLE struct,
/// only to the one map entry they touch.
#[derive(Default)]
pub struct OAuthRefreshState {
    locks: std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
    endpoint_recheck_done_this_launch: std::sync::Mutex<std::collections::HashSet<String>>,
    /// #946: connection ids whose stored access token the service has
    /// rejected (a 401) and whose refresh has not succeeded since. In
    /// memory only; a restart clears it.
    access_token_rejected: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl OAuthRefreshState {
    /// One `tokio::sync::Mutex` per connection, created on first use and
    /// reused after — this IS the single-flight mechanism: every caller
    /// refreshing the SAME connection awaits the SAME lock, so only one
    /// of them is ever mid-token-request at a time, and (combined with
    /// `refresh_tokens_via`'s own re-check immediately after acquiring
    /// it) a caller that was waiting never repeats a request a
    /// concurrent caller already completed.
    fn lock_for(&self, connection_id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
        let mut map = self.locks.lock().unwrap();
        map.entry(connection_id.to_string()).or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(()))).clone()
    }

    /// Ruling 9: "at most once per app launch per connection." `true`
    /// only the first time this is called for a given connection id in
    /// this process's lifetime (shared across the refresh trigger and
    /// the Test trigger — whichever happens first this launch spends
    /// the cap for both) — `HashSet::insert` returns `true` exactly once
    /// per distinct value, which is exactly this cap.
    pub(crate) fn should_recheck_endpoints_this_launch(&self, connection_id: &str) -> bool {
        self.endpoint_recheck_done_this_launch.lock().unwrap().insert(connection_id.to_string())
    }

    /// #946: the service rejected this connection's stored access token
    /// and the refresh after it could not reach the token endpoint. Until
    /// `clear_access_token_rejected`, every call refreshes first and never
    /// sends the stored token. A poisoned lock is recovered, not skipped:
    /// the set must still be written.
    pub(crate) fn mark_access_token_rejected(&self, connection_id: &str) {
        self.access_token_rejected.lock().unwrap_or_else(|p| p.into_inner()).insert(connection_id.to_string());
    }

    /// #946: `true` while the stored access token is one the service
    /// rejected and no refresh has succeeded since.
    pub(crate) fn access_token_was_rejected(&self, connection_id: &str) -> bool {
        self.access_token_rejected.lock().unwrap_or_else(|p| p.into_inner()).contains(connection_id)
    }

    /// #946: a refresh succeeded, so the stored access token is new.
    pub(crate) fn clear_access_token_rejected(&self, connection_id: &str) {
        self.access_token_rejected.lock().unwrap_or_else(|p| p.into_inner()).remove(connection_id);
    }
}

/// §41.5's exact tool-call copy — distinct from every one of ruling 14's
/// five sign-in failure strings (those are `SignInError::user_message`'s
/// own, a different flow) and distinct from every one of ruling 15's
/// five "Sign in again" REASON lines (those go under the status, in
/// `last_error`; this is what the AGENT sees as the tool call's own
/// result).
fn refresh_failed_tool_message(name: &str) -> String {
    format!("{} needs you to sign in again. Settings, Connections.", name)
}

/// Ruling 10's date format, confirmed against `signin-design.html`
/// screen 3's own copy ("Your Riverside sign-in ended on Nov 30, 2026",
/// "Sign-in lasts until Dec 9, 2026") — abbreviated month, no leading
/// zero on the day, four-digit year. The one place this format is
/// written, so ruling 15's first reason line and (later, piece 7's own
/// rendering of ruling 10's line) never drift apart.
fn format_sign_in_date(rfc3339: &str) -> String {
    match chrono::DateTime::parse_from_rfc3339(rfc3339) {
        Ok(dt) => dt.format("%b %-d, %Y").to_string(),
        Err(_) => rfc3339.to_string(),
    }
}

/// Every way a refresh can fail, named rather than collapsed into one
/// `String` — `apply_refresh_failure` picks ruling 15's reason line from
/// the variant, not from parsing `detail`'s free text.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RefreshFailureReason {
    /// The token endpoint rejected the refresh grant (a 400, 401, or 403,
    /// or any other status #946 does not count as not reached, or a
    /// malformed response), or there was no refresh token stored to use
    /// at all.
    Rejected,
    /// Ruling 9: a fresh re-discovery's endpoints differ from the ones
    /// pinned at connect — §41.3's "if discovery later reports different
    /// endpoints, the connection becomes `needs_reauth`," full stop, no
    /// token-exchange attempt against the now-untrusted pinned endpoint.
    EndpointsChanged,
    /// Ruling 5's "crash mid-refresh" case: the service issued new
    /// tokens, but `secrets::store_oauth_tokens`'s own write failed
    /// (e.g. the keychain write itself failed). The OLD blob is
    /// untouched — `store_oauth_tokens` never partially writes — but the
    /// new tokens were never landed anywhere, so this is still a
    /// failure, not a success.
    StorageFailed,
    /// #946: the token endpoint was not reached, or answered without
    /// judging the refresh grant (Matt's ruling 1: a failed lookup, a
    /// failed connect, a timeout, a TLS failure, or a 5xx, 408, or 429
    /// answer). Nothing is stored and no bell is raised; the connection
    /// stays signed in (ruling 2). `detail` holds the class label only.
    NotReached,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RefreshFailure {
    pub(crate) reason: RefreshFailureReason,
    pub(crate) detail: String,
}

impl RefreshFailure {
    fn rejected(detail: impl Into<String>) -> Self {
        Self { reason: RefreshFailureReason::Rejected, detail: detail.into() }
    }
    fn endpoints_changed() -> Self {
        Self { reason: RefreshFailureReason::EndpointsChanged, detail: "the re-discovered endpoints differ from the pinned ones".to_string() }
    }
    fn storage_failed(detail: impl Into<String>) -> Self {
        Self { reason: RefreshFailureReason::StorageFailed, detail: detail.into() }
    }
    /// #946: `detail` is the class label only, never driver or service text.
    fn not_reached(class: &'static str) -> Self {
        Self { reason: RefreshFailureReason::NotReached, detail: class.to_string() }
    }
    fn from_exchange(e: RefreshExchangeError) -> Self {
        match e {
            RefreshExchangeError::NotReached(class) => Self::not_reached(class),
            RefreshExchangeError::Rejected(detail) => Self::rejected(detail),
        }
    }
    /// #946: the token client could not be built. Only a failed lookup is
    /// "not reached"; a refused address and a client-build failure stay a
    /// rejection with their old text (fail closed).
    fn from_guard(e: mcp_transport::GuardedConnectError) -> Self {
        match e {
            mcp_transport::GuardedConnectError::LookupFailed => Self::not_reached(e.log_class()),
            mcp_transport::GuardedConnectError::NotAllowed | mcp_transport::GuardedConnectError::ClientBuild => Self::rejected(e.legacy_text()),
        }
    }
}

/// #946: the log line for a refresh that did not reach the service. The
/// class label only: never the token endpoint, the connection id, the
/// driver's error text, or the service's reply.
fn refresh_not_reached_log_line(connection_name: &str, failure: &RefreshFailure) -> String {
    format!("[OAUTH] apply_refresh_failure: {} refresh did not reach the service, class={}; the connection stays signed in", connection_name, failure.detail)
}

/// #946: why the refresh-grant exchange failed, decided from the `reqwest`
/// error kind and the HTTP status number, never from text (Matt's ruling
/// 1). `NotReached` carries a fixed class label. `Rejected` carries the
/// same detail text the old `String` error carried.
#[derive(Debug, Clone, PartialEq)]
enum RefreshExchangeError {
    NotReached(&'static str),
    Rejected(String),
}

/// #946: a transport error is "not reached" only for a failed connect
/// (which covers a failed lookup and a TLS failure, both raised while
/// connecting) or a timeout. Everything else stays a rejection (fail
/// closed), including a request Pane could not build.
fn refresh_transport_not_reached(e: &reqwest::Error) -> Option<&'static str> {
    if e.is_builder() {
        None
    } else if e.is_timeout() {
        Some("transport_timeout")
    } else if e.is_connect() {
        Some("transport_connect")
    } else {
        None
    }
}

/// #946: a 5xx, 408, or 429 answer did not judge the refresh grant.
/// Every other non-2xx status, including 400, 401, and 403, is a
/// rejection (fail closed).
fn refresh_status_not_reached(status: reqwest::StatusCode) -> Option<&'static str> {
    match status.as_u16() {
        500..=599 => Some("status_5xx"),
        408 => Some("status_408"),
        429 => Some("status_429"),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RefreshOutcome {
    /// A real refresh-grant token request happened and succeeded;
    /// `secrets::store_oauth_tokens` landed the new tokens.
    Refreshed,
    /// A concurrent in-flight refresh for the SAME connection already
    /// completed successfully while this caller was waiting on the
    /// single-flight lock — nothing new was requested (this IS the
    /// single-flight proof: N concurrent callers produce at most ONE
    /// real token request between them).
    AlreadyFreshFromConcurrentRefresh,
}

/// RFC 6749 §6's refresh-grant request shape, form-urlencoded (matching
/// §4.1.3's authorization-code request `exchange_code_for_tokens` already
/// sends the same way). `client_secret` is optional on the wire — a
/// public client sends none, matching §41.5's "a public client" framing.
#[derive(Debug, Clone, Serialize)]
struct RefreshRequest<'a> {
    grant_type: &'a str,
    refresh_token: &'a str,
    client_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_secret: Option<&'a str>,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct RefreshResponse {
    access_token: String,
    /// Present only when the service ROTATES the refresh token on use;
    /// absent means "keep using the one you sent" — both are standard
    /// RFC 6749 behaviours, neither is this module's choice to make.
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

/// The refresh-grant token exchange itself — `client` is ALREADY
/// net-guarded (the caller's job, matching `exchange_code_for_tokens`'s
/// own convention above); this function never builds its own client.
async fn exchange_refresh_token(
    client: reqwest::Client,
    token_endpoint: &str,
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
) -> Result<RefreshResponse, RefreshExchangeError> {
    let body = RefreshRequest { grant_type: "refresh_token", refresh_token, client_id, client_secret };

    let response = client
        .post(token_endpoint)
        .form(&body)
        .send()
        .await
        .map_err(|e| match refresh_transport_not_reached(&e) {
            Some(class) => RefreshExchangeError::NotReached(class),
            // The detail is logged, and the error's own text carries the address.
            None => RefreshExchangeError::Rejected(format!("the refresh request failed: {}", e.without_url())),
        })?;

    let status = response.status();
    if !status.is_success() {
        return Err(match refresh_status_not_reached(status) {
            Some(class) => RefreshExchangeError::NotReached(class),
            None => RefreshExchangeError::Rejected(format!("the token endpoint responded {}", status)),
        });
    }

    // A timeout while the body is still arriving is not reached; any other
    // unreadable body stays a rejection through the parse below.
    let text = match response.text().await {
        Ok(text) => text,
        Err(e) if e.is_timeout() => return Err(RefreshExchangeError::NotReached("transport_timeout")),
        Err(_) => String::new(),
    };
    // The parse error's own text can quote what the service sent, which here may
    // be a token, so only its class and place are kept.
    serde_json::from_str(&text).map_err(|e| {
        RefreshExchangeError::Rejected(format!("couldn't parse the refresh response: class={:?}, line={}, column={}", e.classify(), e.line(), e.column()))
    })
}

/// Piece 5's whole mechanism, shared by the production entry point
/// (`refresh_tokens`) and this module's own tests (which inject a plain
/// `reqwest::Client` pointed at mockito and a `discover` closure that
/// never makes a real network call, exactly the `_via` carve-out shape
/// `register_client_via`/`run_authorization_code_sign_in_via` already
/// use).
///
/// Reads the connection's CURRENT stored blob itself (via
/// `secrets::oauth_tokens_for_connection`) — both BEFORE acquiring the
/// single-flight lock (the "observed" snapshot: what this caller is
/// trying to replace) and again immediately AFTER acquiring it (the
/// collapse check: has a concurrent caller already replaced this exact
/// refresh token while this caller waited?). Neither read, nor the final
/// `store_oauth_tokens` write, is injected — exactly how
/// `run_authorization_code_sign_in_via` already calls `secrets::
/// store_oauth_tokens` directly; only the HTTP client and the
/// re-discovery side effect (`discover`) are parameters.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn refresh_tokens_via<D, Fut>(
    conn: &rusqlite::Connection,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    pinned: &OAuthMeta,
    client_id: &str,
    token_client: reqwest::Client,
    discover: D,
) -> Result<RefreshOutcome, RefreshFailure>
where
    D: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<OAuthMeta, String>>,
{
    let before = crate::secrets::oauth_tokens_for_connection(conn, connection_id)
        .map_err(RefreshFailure::rejected)?
        .ok_or_else(|| RefreshFailure::rejected("Pane has no stored sign-in for this connection."))?;
    let Some(observed_refresh_token) = before.refresh_token.clone() else {
        return Err(RefreshFailure::rejected("No refresh token is stored for this connection."));
    };

    let lock = refresh_state.lock_for(connection_id);
    let _guard = lock.lock().await;

    // Single-flight collapse: re-read AFTER acquiring the lock. If the
    // stored refresh token already differs from what this caller
    // observed before waiting, a concurrent caller already refreshed —
    // there is nothing left for this caller to request.
    let current = crate::secrets::oauth_tokens_for_connection(conn, connection_id).map_err(RefreshFailure::rejected)?;
    if current.as_ref().and_then(|b| b.refresh_token.as_deref()) != Some(observed_refresh_token.as_str()) {
        eprintln!(
            "[OAUTH] refresh_tokens_via: {} was already refreshed by a concurrent caller — skipping a second token request",
            connection_name
        );
        return Ok(RefreshOutcome::AlreadyFreshFromConcurrentRefresh);
    }

    // Ruling 9: endpoint re-discovery and compare, at most once per app
    // launch per connection (the cap is shared with `connection_test`'s
    // own "at Test" trigger via the SAME `refresh_state`).
    if refresh_state.should_recheck_endpoints_this_launch(connection_id) {
        match discover().await {
            Ok(fresh) if fresh.endpoints != pinned.endpoints => {
                eprintln!("[OAUTH] refresh_tokens_via: {}'s endpoints changed since they were pinned", connection_name);
                return Err(RefreshFailure::endpoints_changed());
            }
            Ok(_) => {}
            Err(e) => {
                // A re-discovery hiccup is not itself an endpoints-changed
                // fact — proceed with the pinned endpoints rather than
                // failing a refresh over a transient discovery blip.
                eprintln!(
                    "[OAUTH] refresh_tokens_via: {}'s ruling-9 re-discovery failed, proceeding with the pinned endpoints: {}",
                    connection_name, e
                );
            }
        }
    }

    let client_secret = before.client_secret.as_deref();
    let response = exchange_refresh_token(token_client, &pinned.endpoints.token_endpoint, client_id, client_secret, &observed_refresh_token)
        .await
        .map_err(RefreshFailure::from_exchange)?;

    let expiry = crate::secrets::TokenExpiry::from_expires_in(response.expires_in);
    let new_refresh_token = response.refresh_token.unwrap_or(observed_refresh_token);

    crate::secrets::store_oauth_tokens(conn, connection_id, connection_name, bound_origin, &response.access_token, Some(&new_refresh_token), expiry)
        .map_err(RefreshFailure::storage_failed)?;

    eprintln!("[OAUTH] refresh_tokens_via: {} refreshed successfully", connection_name);
    Ok(RefreshOutcome::Refreshed)
}

/// `chat.rs`'s dispatch tree is one of `secrets.rs`'s own `TOOL_DISPATCH_
/// FILES` (`secrets::test_one_reader_and_no_tool_handler_writes_secrets`'s
/// whitelist scan) — it may call only the sanctioned `crate::secrets::`
/// symbols that test names, and `oauth_tokens_for_connection` is
/// deliberately NOT one of them (it hands back the structured blob,
/// including `client_secret`, which no dispatch-tree file should ever
/// touch directly). This is the one place `chat.rs`'s proactive-refresh
/// check (`call_remote_tool_with_oauth_refresh`) reads the stored expiry
/// from — routed through `mcp_oauth.rs` (not a dispatch file) so `chat.
/// rs` itself never references `oauth_tokens_for_connection` at all.
pub(crate) fn stored_access_token_expiry(db: &crate::database::DbState, connection_id: &str) -> Option<crate::secrets::TokenExpiry> {
    let conn = db.0.lock().ok()?;
    crate::secrets::oauth_tokens_for_connection(&conn, connection_id).ok()?.map(|b| b.expiry)
}

/// The production entry point: gathers the pinned `oauth_meta`/`client_id`
/// from the connection row, builds the net-guarded client pinned to the
/// TOKEN endpoint (§41.3 — never a second, unguarded client), and reads
/// the connection's own `url` to feed `discover_oauth_metadata` for
/// ruling 9's compare. No live trigger wires this yet (see this
/// section's own header comment) — exercised directly by this module's
/// own tests via `refresh_tokens_via`.
#[allow(dead_code)]
pub(crate) async fn refresh_tokens(
    conn: &rusqlite::Connection,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
) -> Result<RefreshOutcome, RefreshFailure> {
    let pinned = mcp_connections::read_oauth_meta(conn, connection_id)
        .map_err(RefreshFailure::rejected)?
        .ok_or_else(|| RefreshFailure::rejected("Pane has no pinned sign-in metadata for this connection."))?;
    let Some(client_id) = pinned.client_id.clone() else {
        return Err(RefreshFailure::rejected("Pane has no registered client id for this connection."));
    };
    let resource_url: String = conn
        .query_row("SELECT url FROM connections WHERE id = ?1", rusqlite::params![connection_id], |r| r.get(0))
        .map_err(|e| RefreshFailure::rejected(format!("couldn't read the connection's own address: {}", e)))?;
    let (_, token_client) = mcp_transport::open_guarded_connection(&pinned.endpoints.token_endpoint, "Pane/oauth-token-refresh")
        .await
        .map_err(RefreshFailure::from_guard)?;

    refresh_tokens_via(conn, refresh_state, connection_id, connection_name, bound_origin, &pinned, &client_id, token_client, move || async move {
        mcp_transport::discover_oauth_metadata(&resource_url, None).await.map_err(|e| e.user_message(connection_name))
    })
    .await
}

/// Reads back whether the connection's CURRENT stored expiry (ruling 10)
/// is a known date that has already passed — used by `apply_refresh_
/// failure` to choose between ruling 15's first reason line ("Your
/// sign-in ended on <date>") and its second, more generic one.
fn last_known_expiry_in_the_past(db: &crate::database::DbState, connection_id: &str) -> Option<String> {
    let conn = db.0.lock().ok()?;
    let blob = crate::secrets::oauth_tokens_for_connection(&conn, connection_id).ok()??;
    match blob.expiry {
        crate::secrets::TokenExpiry::At(date) => {
            let parsed = chrono::DateTime::parse_from_rfc3339(&date).ok()?;
            if parsed.with_timezone(&chrono::Utc) <= chrono::Utc::now() {
                Some(date)
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Ruling 8 + ruling 15 + the bell: the ONE place `connections.status`/
/// `last_error` is written for a refresh failure, and the one caller of
/// `notifications::emit_or_update_connection_needs_reauth_notification`.
/// Returns the exact §41.5 string the tool call itself sees.
///
/// Ruling 15's reason-line choice, from `failure.reason`:
///   - `EndpointsChanged` → the fourth line ("<Name>'s sign-in pages
///     changed since you connected. Sign in again to confirm.") — this
///     is ruling 9's own case.
///   - `Rejected` → the FIRST line ("Your sign-in ended on <date>") when
///     a known expiry (ruling 10) has already passed, else the SECOND,
///     more generic line ("<Name> stopped accepting your sign-in").
///   - `StorageFailed` → the SIXTH line, Matt's own authorization (build
///     PR 3 piece 6 session, #553, 2026-12-02): piece 5 found that this
///     case (ruling 5's "crash mid-refresh" — the service accepted the
///     refresh and issued new tokens, but Pane's own `secrets::store_
///     oauth_tokens` write then failed) had no honest line among ruling
///     15's original five and had been falling back to the second,
///     generic line — which is misleading here: the service did NOT
///     reject anything; Pane's own storage did. Matt authorized a sixth
///     line rather than letting a Pane-side failure read as a
///     service-side rejection. This is its own match arm, not a
///     fallback — `StorageFailed` no longer produces the second line at
///     all (`apply_refresh_failure_storage_failed_uses_the_new_sixth_
///     line_not_the_second_line` proves it).
#[allow(dead_code)] // no live trigger yet; exercised directly by this module's own tests
pub(crate) fn apply_refresh_failure<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    failure: &RefreshFailure,
) -> String {
    let reason_line = match failure.reason {
        // #946, Matt's ruling 2: the service was not reached, so nothing is
        // stored, no bell is raised, and the existing line is returned.
        RefreshFailureReason::NotReached => {
            eprintln!("{}", refresh_not_reached_log_line(connection_name, failure));
            return mcp_transport::ConnectError::Unreachable.user_message(connection_name);
        }
        RefreshFailureReason::EndpointsChanged => {
            format!("{}'s sign-in pages changed since you connected. Sign in again to confirm.", connection_name)
        }
        RefreshFailureReason::StorageFailed => token_save_failed_line(connection_name),
        RefreshFailureReason::Rejected => match last_known_expiry_in_the_past(db, connection_id) {
            Some(date) => format!("Your sign-in ended on {}.", format_sign_in_date(&date)),
            None => format!("{} stopped accepting your sign-in.", connection_name),
        },
    };

    match db.0.lock() {
        Ok(conn) => {
            if let Err(e) = conn.execute(
                "UPDATE connections SET status = 'needs_reauth', last_error = ?1, updated_at = datetime('now') WHERE id = ?2",
                rusqlite::params![reason_line, connection_id],
            ) {
                eprintln!("[OAUTH] apply_refresh_failure: status update failed for {}: {}", connection_id, e);
            }
        }
        Err(e) => eprintln!("[OAUTH] apply_refresh_failure: DB lock failed for {}: {}", connection_id, e),
    }

    crate::notifications::emit_or_update_connection_needs_reauth_notification(app, db, connection_id, connection_name, &reason_line);

    eprintln!("[OAUTH] apply_refresh_failure: {} ({:?}): {}", connection_name, failure.reason, failure.detail);
    refresh_failed_tool_message(connection_name)
}

/// #946: the tool call's error for a failed refresh. Runs
/// `apply_refresh_failure` (which writes nothing for `NotReached`), then
/// returns `ConnectError::Unreachable` for `NotReached` and the existing
/// sign-in-again line for every other reason.
pub(crate) fn refresh_failure_connect_error<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    db: &crate::database::DbState,
    connection_id: &str,
    connection_name: &str,
    failure: &RefreshFailure,
) -> mcp_transport::ConnectError {
    let msg = apply_refresh_failure(app, db, connection_id, connection_name, failure);
    match failure.reason {
        RefreshFailureReason::NotReached => mcp_transport::ConnectError::Unreachable,
        RefreshFailureReason::Rejected | RefreshFailureReason::EndpointsChanged | RefreshFailureReason::StorageFailed => mcp_transport::ConnectError::Other(msg),
    }
}

/// #1011: what `run_with_one_renewal` hands back to Test.
pub(crate) enum RenewalOutcome<T> {
    /// The attempt ran. `bearer` is the token the final attempt sent (none
    /// when nothing was sent, as when the renewal could not reach the service).
    Finished { result: Result<T, mcp_transport::ConnectError>, bearer: Option<String> },
    /// The service refused the renewal (or the fresh token). The failure
    /// writer already stored the reason and raised the bell.
    RenewalRefused,
    /// The saved sign-in could not be read back.
    SignInUnreadable,
}

/// #1011: the log line when a renewal starts. `trigger` is a fixed class
/// label, never service text.
pub(crate) fn renewal_start_log_line(connection_id: &str, trigger: &'static str) -> String {
    format!("[CONNECTIONS] connection_test: the saved sign-in for {} needs a renewal, class={}, trying one renewal", connection_id, trigger)
}

/// #1011: the log line for a renewal's result. The class comes from the
/// result's type, never from `detail`.
pub(crate) fn renewal_result_log_line(connection_id: &str, result: &Result<RefreshOutcome, RefreshFailure>) -> String {
    let class = match result {
        Ok(RefreshOutcome::Refreshed) => "refreshed",
        Ok(RefreshOutcome::AlreadyFreshFromConcurrentRefresh) => "already_fresh",
        Err(failure) => match failure.reason {
            RefreshFailureReason::NotReached => "not_reached",
            RefreshFailureReason::Rejected => "rejected",
            RefreshFailureReason::EndpointsChanged => "endpoints_changed",
            RefreshFailureReason::StorageFailed => "storage_failed",
        },
    };
    format!("[CONNECTIONS] connection_test: renewal result for {}, class={}", connection_id, class)
}

/// #1011: reads the stored bearer through the sanctioned reader. `Err(())`
/// when it cannot be read or holds nothing (the caller says so on screen).
fn read_stored_bearer(db: &crate::database::DbState, connection_id: &str) -> Result<Option<String>, ()> {
    let conn = db.0.lock().map_err(|_| ())?;
    match crate::secrets::value_for_connection(&conn, connection_id) {
        Ok(Some(token)) => Ok(Some(token)),
        Ok(None) | Err(_) => Err(()),
    }
}

/// #1011: one renewal through the same entry point a tool call uses, so the
/// per-connection lock and the collapse check apply.
async fn renew_once(
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    token_client: &Option<reqwest::Client>,
) -> Result<RefreshOutcome, RefreshFailure> {
    let result = match token_client {
        Some(client) => refresh_tokens_for_dispatch_via(db, refresh_state, connection_id, connection_name, Some(client.clone())).await,
        None => refresh_tokens_for_dispatch(db, refresh_state, connection_id, connection_name).await,
    };
    eprintln!("{}", renewal_result_log_line(connection_id, &result));
    result
}

/// #1011: a failed renewal. A renewal that did not reach the service writes
/// nothing, raises no bell, and marks the token so it is not sent again; Test
/// then shows the unreachable line. Any other failure goes through
/// `apply_refresh_failure` (the one writer), and Test shows what it stored.
fn renewal_failed<R: tauri::Runtime, T>(
    app: &tauri::AppHandle<R>,
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    failure: &RefreshFailure,
) -> RenewalOutcome<T> {
    if failure.reason == RefreshFailureReason::NotReached {
        refresh_state.mark_access_token_rejected(connection_id);
        let error = refresh_failure_connect_error(app, db, connection_id, connection_name, failure);
        return RenewalOutcome::Finished { result: Err(error), bearer: None };
    }
    apply_refresh_failure(app, db, connection_id, connection_name, failure);
    RenewalOutcome::RenewalRefused
}

/// #1011: runs `attempt` with the connection's stored sign-in and gives it at
/// most one renewal and one retry, the rule a tool call follows. Before the
/// first send it renews when the stored token is within a minute of its date
/// or an earlier rejection is remembered (#946). On a 401 or 403
/// (`ConnectError::KeyRejected`, sorted by type) it renews once and runs
/// `attempt` once more; whatever that returns is final. Renewal goes through
/// `refresh_tokens_for_dispatch(_via)`, so the single-flight lock and the
/// collapse check cover it. `token_client` is the request client override for
/// tests (`None` in production).
pub(crate) async fn run_with_one_renewal<R, T, F, Fut>(
    app: &tauri::AppHandle<R>,
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    token_client: Option<reqwest::Client>,
    mut attempt: F,
) -> RenewalOutcome<T>
where
    R: tauri::Runtime,
    F: FnMut(Option<String>) -> Fut,
    Fut: std::future::Future<Output = Result<T, mcp_transport::ConnectError>>,
{
    let due = stored_access_token_expiry(db, connection_id).map(|expiry| access_token_needs_proactive_refresh(&expiry, chrono::Utc::now())).unwrap_or(false);
    let rejected_before = refresh_state.access_token_was_rejected(connection_id);
    if due || rejected_before {
        eprintln!("{}", renewal_start_log_line(connection_id, if rejected_before { "rejected_earlier" } else { "due_before_send" }));
        match renew_once(db, refresh_state, connection_id, connection_name, &token_client).await {
            Ok(_) => refresh_state.clear_access_token_rejected(connection_id),
            Err(failure) => return renewal_failed(app, db, refresh_state, connection_id, connection_name, &failure),
        }
    }

    let Ok(bearer) = read_stored_bearer(db, connection_id) else { return RenewalOutcome::SignInUnreadable };
    let first = attempt(bearer.clone()).await;
    if !matches!(first, Err(mcp_transport::ConnectError::KeyRejected)) {
        return RenewalOutcome::Finished { result: first, bearer };
    }

    eprintln!("{}", renewal_start_log_line(connection_id, "rejected_401_or_403"));
    match renew_once(db, refresh_state, connection_id, connection_name, &token_client).await {
        Ok(_) => refresh_state.clear_access_token_rejected(connection_id),
        Err(failure) => return renewal_failed(app, db, refresh_state, connection_id, connection_name, &failure),
    }
    let Ok(bearer) = read_stored_bearer(db, connection_id) else { return RenewalOutcome::SignInUnreadable };
    // Exactly one retry: whatever this returns is final, never inspected for
    // another renewal, so there is no loop by construction.
    match attempt(bearer.clone()).await {
        // The service refused a token it had just issued. The expiry is in the
        // future, so `apply_refresh_failure` stores the "stopped accepting"
        // line. The detail is a class label only.
        Err(mcp_transport::ConnectError::KeyRejected) => {
            apply_refresh_failure(app, db, connection_id, connection_name, &RefreshFailure::rejected("rejected_401_or_403"));
            RenewalOutcome::RenewalRefused
        }
        other => RenewalOutcome::Finished { result: other, bearer },
    }
}

/// §41.5's proactive trigger ("before expiry"): a pure decision function,
/// no I/O, so it's trivially tested and trivially reused by whichever
/// future call site (piece 6) checks it before dispatching a tool call.
/// `NotStated`/`Unknown` never trigger a proactive refresh on their own —
/// there is nothing to act on proactively for either; the reactive "on a
/// 401" trigger (the SAME `refresh_tokens` mechanism, called after an
/// observed 401 rather than before an observed expiry) is what catches a
/// token whose real expiry Pane was never told.
///
/// No live trigger wires this yet (piece 6's dispatch-loop job — see
/// this file's own "Refresh" section header comment) — exercised
/// directly by this module's own tests.
#[allow(dead_code)]
pub(crate) fn access_token_needs_proactive_refresh(expiry: &crate::secrets::TokenExpiry, now: chrono::DateTime<chrono::Utc>) -> bool {
    const PROACTIVE_REFRESH_MARGIN_SECS: i64 = 60;
    match expiry {
        crate::secrets::TokenExpiry::At(date) => chrono::DateTime::parse_from_rfc3339(date)
            .map(|dt| dt.with_timezone(&chrono::Utc) <= now + chrono::Duration::seconds(PROACTIVE_REFRESH_MARGIN_SECS))
            .unwrap_or(false),
        crate::secrets::TokenExpiry::NotStated | crate::secrets::TokenExpiry::Unknown => false,
    }
}

/// Ruling 9's "at Test" trigger. `connection_test` (`mcp_connections.rs`)
/// is this function's only caller — a small, already-isolated,
/// already-tested command, not part of the dispatch tree this piece
/// otherwise stays out of. Shares its once-per-launch cap with the
/// refresh trigger via the SAME `OAuthRefreshState`. Unlike a refresh
/// failure, a Test-time mismatch raises no bell — §41.5's Refresh bullet
/// is the one that names the bell; `connection_test`'s own pre-existing
/// failure branch already sets `status`/`last_error` with none either.
/// Returns `Ok(true)` when a mismatch was found and applied, `Ok(false)`
/// when nothing changed (no pin yet, the cap was already spent this
/// launch, re-discovery failed, or the endpoints still match).
///
/// Takes `&DbState`, not a bare `&rusqlite::Connection` — unlike
/// `refresh_tokens_via` above (which has no live `#[tauri::command]`
/// caller yet), this function IS called from inside `connection_test`,
/// a real Tauri command, whose returned future must be `Send`. A
/// `std::sync::MutexGuard` held across the `.await` below would make it
/// not `Send` (confirmed at compile time, not just in review) — so this
/// function takes its own short-lived locks, never holding one across
/// the `discover_oauth_metadata` await.
pub(crate) async fn recheck_endpoints_at_test(
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    resource_url: &str,
) -> Result<bool, String> {
    if !refresh_state.should_recheck_endpoints_this_launch(connection_id) {
        return Ok(false);
    }
    let pinned = {
        let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
        mcp_connections::read_oauth_meta(&conn, connection_id)?
    };
    let Some(pinned) = pinned else {
        return Ok(false);
    };
    match mcp_transport::discover_oauth_metadata(resource_url, None).await {
        Ok(fresh) if fresh.endpoints != pinned.endpoints => {
            let reason = format!("{}'s sign-in pages changed since you connected. Sign in again to confirm.", connection_name);
            let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
            conn.execute(
                "UPDATE connections SET status = 'needs_reauth', last_error = ?1, updated_at = datetime('now') WHERE id = ?2",
                rusqlite::params![reason, connection_id],
            )
            .map_err(|e| format!("recheck_endpoints_at_test: update failed: {}", e))?;
            eprintln!(
                "[OAUTH] recheck_endpoints_at_test: pinned sign-in endpoints changed for {}, setting status=needs_reauth",
                connection_id
            );
            Ok(true)
        }
        Ok(_) => Ok(false),
        Err(e) => {
            eprintln!(
                "[OAUTH] recheck_endpoints_at_test: re-discovery failed for {}, leaving the pinned endpoints in place: {}",
                connection_name,
                e.user_message(connection_name)
            );
            Ok(false)
        }
    }
}

// ─── Disconnect (build PR 3 piece 6, #553) ────────────────────────────────
//
// §41.5's Disconnect bullet, as written: "Best-effort token revocation
// (RFC 7009), then keychain delete, then row delete." Ruling 16: "Revocation
// is best effort; a failed revocation does not block the disconnect."
// `revoke_tokens_best_effort` below is the FIRST of those three steps —
// `mcp_connections::connection_delete_impl` is its one caller, run BEFORE
// `secrets::delete_secret_for_connection` removes the very tokens this
// function needs to revoke. Ruling 6: revocation is never written to
// `connection_usage_log` — nothing in this section touches that table.

/// §41.3's fallback between two ALREADY-PINNED endpoints, never a third,
/// freshly-derived one: the authorization server's own dedicated
/// revocation endpoint when its metadata named one, else the pinned
/// TOKEN endpoint — some authorization servers accept an RFC 7009
/// revocation POST there too. A pure function, directly testable without
/// any network or DB fixture.
fn revocation_target_endpoint(endpoints: &mcp_transport::PinnedOAuthEndpoints) -> &str {
    endpoints.revocation_endpoint.as_deref().unwrap_or(&endpoints.token_endpoint)
}

/// RFC 7009 §2's revocation request shape, form-urlencoded (the same wire
/// convention `exchange_code_for_tokens`/`exchange_refresh_token` already
/// use above).
#[derive(Debug, Clone, Serialize)]
struct RevokeRequest<'a> {
    token: &'a str,
    token_type_hint: &'a str,
    client_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_secret: Option<&'a str>,
}

/// The actual revocation POST, factored out so the test module below can
/// drive it directly against a mock revocation endpoint — the same
/// `_via` carve-out shape every other mechanism function in this module
/// already uses. Returns `true` only on a 2xx response; every other
/// outcome (non-2xx, a network failure) returns `false` — ruling 16's
/// "best effort": the caller logs and moves on, never propagates an
/// `Err` that could block the disconnect that called it.
async fn revoke_token_via(
    client: reqwest::Client,
    endpoint: &str,
    token: &str,
    token_type_hint: &str,
    client_id: &str,
    client_secret: Option<&str>,
) -> bool {
    let body = RevokeRequest { token, token_type_hint, client_id, client_secret };
    match client.post(endpoint).form(&body).send().await {
        Ok(resp) if resp.status().is_success() => {
            eprintln!("[OAUTH] revoke_token_via: revocation succeeded ({})", resp.status());
            true
        }
        Ok(resp) => {
            eprintln!(
                "[OAUTH] revoke_token_via: the revocation endpoint responded {} — best effort, the disconnect proceeds regardless",
                resp.status()
            );
            false
        }
        Err(e) => {
            eprintln!("[OAUTH] revoke_token_via: the revocation request failed — best effort, the disconnect proceeds regardless: {}", e);
            false
        }
    }
}

/// §41.5's Disconnect bullet's first step, best effort (ruling 16): never
/// returns an `Err` — every way this can fail to revoke anything (no
/// pinned OAuth metadata at all, meaning an `api_key`/`none` connection or
/// an `oauth` connection that never completed a sign-in; no registered
/// client id; no stored token; the revocation request itself failing or
/// coming back non-2xx) is logged and swallowed, so
/// `connection_delete_impl`'s own caller always proceeds to the keychain
/// delete and the row delete regardless of what happens here.
///
/// §41.3: the request goes ONLY to the pinned endpoint, never a fresh
/// discovery call at disconnect time. Per `PinnedOAuthEndpoints::
/// revocation_endpoint` (`Option<String>`, pinned at discovery, §41.5's
/// own Discovery bullet): the dedicated revocation endpoint when the
/// authorization server's own metadata named one; otherwise the pinned
/// TOKEN endpoint — some authorization servers accept an RFC 7009
/// revocation POST there too, and this is exactly what "the pinned
/// revocation endpoint, or the pinned token endpoint if that is what the
/// AS metadata gives" (this piece's own scope wording) names: a fallback
/// between two ALREADY-PINNED values, never a third, freshly-derived one.
/// Prefers revoking the refresh token (the longer-lived credential) when
/// one is stored; falls back to the access token when it is the only
/// value left.
///
/// Takes `&DbState`, not a bare `&rusqlite::Connection` — `connection_
/// delete_impl`'s own caller (`connection_delete`) is a real
/// `#[tauri::command]` `async fn`; the same `Send` constraint `recheck_
/// endpoints_at_test`'s own doc comment names applies here (a `std::
/// sync::MutexGuard`, or a bare `&rusqlite::Connection` — `Connection` is
/// `Send` but not `Sync`, so `&Connection` held across an `.await` is
/// not `Send` either — would make the command's future not `Send`), so
/// every DB access below is a short-lived lock, released before the
/// next `.await`.
pub(crate) async fn revoke_tokens_best_effort(db: &crate::database::DbState, connection_id: &str, connection_name: &str) {
    let (pinned, blob) = {
        let conn = match db.0.lock() {
            Ok(c) => c,
            Err(e) => {
                eprintln!("[OAUTH] revoke_tokens_best_effort: DB lock failed for {}: {}", connection_name, e);
                return;
            }
        };
        let pinned = match mcp_connections::read_oauth_meta(&conn, connection_id) {
            Ok(Some(p)) => p,
            Ok(None) => {
                eprintln!("[OAUTH] revoke_tokens_best_effort: {} has no pinned oauth_meta — nothing to revoke", connection_name);
                return;
            }
            Err(e) => {
                eprintln!("[OAUTH] revoke_tokens_best_effort: couldn't read oauth_meta for {}: {}", connection_name, e);
                return;
            }
        };
        let blob = match crate::secrets::oauth_tokens_for_connection(&conn, connection_id) {
            Ok(Some(b)) => b,
            Ok(None) => {
                eprintln!("[OAUTH] revoke_tokens_best_effort: {} has no stored tokens — nothing to revoke", connection_name);
                return;
            }
            Err(e) => {
                eprintln!("[OAUTH] revoke_tokens_best_effort: couldn't read stored tokens for {}: {}", connection_name, e);
                return;
            }
        };
        (pinned, blob)
    };

    let Some(client_id) = pinned.client_id.clone() else {
        eprintln!("[OAUTH] revoke_tokens_best_effort: {} has no registered client id — nothing to revoke", connection_name);
        return;
    };
    let (token, token_type_hint) = match (blob.refresh_token.clone(), blob.access_token.clone()) {
        (Some(refresh), _) => (refresh, "refresh_token"),
        (None, Some(access)) => (access, "access_token"),
        (None, None) => {
            eprintln!("[OAUTH] revoke_tokens_best_effort: {} has no token value to revoke", connection_name);
            return;
        }
    };
    let endpoint = revocation_target_endpoint(&pinned.endpoints).to_string();

    let (_, client) = match mcp_transport::open_guarded_connection(&endpoint, "Pane/oauth-revoke").await {
        Ok(pair) => pair,
        Err(e) => {
            eprintln!(
                "[OAUTH] revoke_tokens_best_effort: couldn't build a guarded client for {}'s revocation endpoint (class={})",
                connection_name,
                e.log_class()
            );
            return;
        }
    };

    revoke_token_via(client, &endpoint, &token, token_type_hint, &client_id, blob.client_secret.as_deref()).await;
}

// ─── Refresh, wired into real dispatch (build PR 3 piece 6, #553) ────────
//
// `refresh_tokens`/`refresh_tokens_via` above are piece 5's own tested
// mechanism — single-flight, the before/after-lock collapse check,
// ruling 9's capped re-discovery compare, and ruling 5's one-write
// landing. They hold a bare `&rusqlite::Connection` across their own
// internal `.await`s, which is fine for a `#[tokio::test]` (tokio's
// default per-test runtime is single-threaded and never requires a
// test's own future to be `Send`) but NOT fine for a real dispatch
// caller: `chat.rs`'s `ai_chat_stream` hands `run_agent_loop`'s whole
// future to `tauri::async_runtime::spawn`, which — like `tokio::spawn` —
// requires that future to be `Send`. `rusqlite::Connection` is `Send`
// but NOT `Sync` (confirmed directly in `rusqlite`'s own source: `unsafe
// impl Send for Connection` with no matching `Sync` impl anywhere), so
// `&rusqlite::Connection: Send` does not hold, and a value that is not
// `Send` held across an `.await` makes the enclosing future not `Send`
// either — the exact constraint `recheck_endpoints_at_test`'s own doc
// comment already names for a `std::sync::MutexGuard`, one level up.
//
// `refresh_tokens_for_dispatch` below is the Send-safe production entry
// point `chat.rs`'s dispatch branch actually calls. It calls every one
// of piece 5's own PRIMITIVES exactly as `refresh_tokens_via` calls
// them — `OAuthRefreshState::lock_for`/`should_recheck_endpoints_this_
// launch`, `mcp_connections::read_oauth_meta`, `secrets::oauth_tokens_
// for_connection`, `secrets::store_oauth_tokens`, `exchange_refresh_
// token`, `mcp_transport::discover_oauth_metadata`/`open_guarded_
// connection` — nothing here is a second implementation of any of
// those; only the ORCHESTRATION differs, taking and releasing a
// short-lived `db.0.lock()` around every synchronous DB access instead
// of holding one reference across the whole sequence. Flagged as a
// numbered question in this piece's PR body/handoff: whether `refresh_
// tokens_via` itself should be refactored to this same `&DbState` shape
// in a later piece (touching all of piece 5's own tests, which this
// piece's brief says not to disturb), collapsing this to one
// orchestration instead of two. Not done here.
pub(crate) async fn refresh_tokens_for_dispatch(
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
) -> Result<RefreshOutcome, RefreshFailure> {
    refresh_tokens_for_dispatch_via(db, refresh_state, connection_id, connection_name, None).await
}

/// Build PR 3 piece 6 finishing session (#553, 2026-12-02): the exact
/// same production/test split every other mechanism function in this
/// module already uses (`refresh_tokens`/`refresh_tokens_via`,
/// `register_client`/`register_client_via`) — `refresh_tokens_for_
/// dispatch` above is now a one-line wrapper that passes `None`, so
/// production behaviour (including the EXACT point in this function's
/// control flow where `open_guarded_connection` is called — after the
/// single-flight lock, the concurrent-collapse check, and ruling 9's
/// recheck, never before) is byte-for-byte unchanged. The ONLY new
/// caller of `Some(client)` is `chat.rs`'s own dispatch tests
/// (`oauth_dispatch_wiring_tests`) — proving `call_remote_tool_with_
/// oauth_refresh`'s proactive/reactive/single-flight/failure wiring
/// through a REAL call to this exact function, against a mock token
/// endpoint, rather than a unit test of the refresh mechanism alone
/// (which piece 5's own `refresh_tokens_via` tests already cover).
/// `token_client_override` is deliberately NOT a generic/closure
/// injection (which would have to move the guarded-connection-build
/// earlier or later in this function's control flow to thread through
/// cleanly) — it is a plain `Option` checked at the EXACT spot the real
/// call already lived, so the `None` branch is pixel-for-pixel the
/// pre-existing code.
pub(crate) async fn refresh_tokens_for_dispatch_via(
    db: &crate::database::DbState,
    refresh_state: &OAuthRefreshState,
    connection_id: &str,
    connection_name: &str,
    token_client_override: Option<reqwest::Client>,
) -> Result<RefreshOutcome, RefreshFailure> {
    let (pinned, client_id, bound_origin, resource_url, observed_refresh_token) = {
        let conn = db.0.lock().map_err(|e| RefreshFailure::rejected(format!("DB lock error: {}", e)))?;
        let pinned = mcp_connections::read_oauth_meta(&conn, connection_id)
            .map_err(RefreshFailure::rejected)?
            .ok_or_else(|| RefreshFailure::rejected("Pane has no pinned sign-in metadata for this connection."))?;
        let client_id = pinned
            .client_id
            .clone()
            .ok_or_else(|| RefreshFailure::rejected("Pane has no registered client id for this connection."))?;
        let bound_origin: String = conn
            .query_row("SELECT origin FROM connections WHERE id = ?1", rusqlite::params![connection_id], |r| r.get(0))
            .map_err(|e| RefreshFailure::rejected(format!("couldn't read the connection's own origin: {}", e)))?;
        let resource_url: String = conn
            .query_row("SELECT url FROM connections WHERE id = ?1", rusqlite::params![connection_id], |r| r.get(0))
            .map_err(|e| RefreshFailure::rejected(format!("couldn't read the connection's own address: {}", e)))?;
        let observed = crate::secrets::oauth_tokens_for_connection(&conn, connection_id)
            .map_err(RefreshFailure::rejected)?
            .ok_or_else(|| RefreshFailure::rejected("Pane has no stored sign-in for this connection."))?;
        let observed_refresh_token = observed
            .refresh_token
            .clone()
            .ok_or_else(|| RefreshFailure::rejected("No refresh token is stored for this connection."))?;
        (pinned, client_id, bound_origin, resource_url, observed_refresh_token)
    };

    let lock = refresh_state.lock_for(connection_id);
    let _guard = lock.lock().await;

    // Single-flight collapse, same reasoning as `refresh_tokens_via`'s
    // own: re-read AFTER acquiring the lock. If a concurrent caller
    // already replaced the refresh token this caller observed before
    // waiting, there is nothing left for this caller to request.
    let current_refresh_token = {
        let conn = db.0.lock().map_err(|e| RefreshFailure::rejected(format!("DB lock error: {}", e)))?;
        crate::secrets::oauth_tokens_for_connection(&conn, connection_id)
            .map_err(RefreshFailure::rejected)?
            .and_then(|b| b.refresh_token)
    };
    if current_refresh_token.as_deref() != Some(observed_refresh_token.as_str()) {
        eprintln!(
            "[OAUTH] refresh_tokens_for_dispatch: {} was already refreshed by a concurrent caller — skipping a second token request",
            connection_name
        );
        return Ok(RefreshOutcome::AlreadyFreshFromConcurrentRefresh);
    }

    // Ruling 9, shared cap with the refresh-via-test-seam path and the
    // "at Test" trigger via the SAME `refresh_state`.
    if refresh_state.should_recheck_endpoints_this_launch(connection_id) {
        match mcp_transport::discover_oauth_metadata(&resource_url, None).await {
            Ok(fresh) if fresh.endpoints != pinned.endpoints => {
                eprintln!("[OAUTH] refresh_tokens_for_dispatch: {}'s endpoints changed since they were pinned", connection_name);
                return Err(RefreshFailure::endpoints_changed());
            }
            Ok(_) => {}
            Err(e) => {
                eprintln!(
                    "[OAUTH] refresh_tokens_for_dispatch: {}'s ruling-9 re-discovery failed, proceeding with the pinned endpoints: {}",
                    connection_name,
                    e.user_message(connection_name)
                );
            }
        }
    }

    let client_secret = {
        let conn = db.0.lock().map_err(|e| RefreshFailure::rejected(format!("DB lock error: {}", e)))?;
        crate::secrets::oauth_tokens_for_connection(&conn, connection_id)
            .map_err(RefreshFailure::rejected)?
            .and_then(|b| b.client_secret)
    };

    let token_client = match token_client_override {
        Some(c) => c,
        None => {
            mcp_transport::open_guarded_connection(&pinned.endpoints.token_endpoint, "Pane/oauth-token-refresh")
                .await
                .map_err(RefreshFailure::from_guard)?
                .1
        }
    };

    let response = exchange_refresh_token(token_client, &pinned.endpoints.token_endpoint, &client_id, client_secret.as_deref(), &observed_refresh_token)
        .await
        .map_err(RefreshFailure::from_exchange)?;

    let expiry = crate::secrets::TokenExpiry::from_expires_in(response.expires_in);
    let new_refresh_token = response.refresh_token.unwrap_or(observed_refresh_token);

    {
        let conn = db.0.lock().map_err(|e| RefreshFailure::rejected(format!("DB lock error: {}", e)))?;
        crate::secrets::store_oauth_tokens(
            &conn,
            connection_id,
            connection_name,
            &bound_origin,
            &response.access_token,
            Some(&new_refresh_token),
            expiry,
        )
        .map_err(RefreshFailure::storage_failed)?;
    }

    eprintln!("[OAUTH] refresh_tokens_for_dispatch: {} refreshed successfully", connection_name);
    Ok(RefreshOutcome::Refreshed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::mcp_transport::PinnedOAuthEndpoints;
    use crate::keychain::test_support::KeychainGuard;
    use rusqlite::Connection;

    // ── Shared test fixtures ─────────────────────────────────────────────

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, kind TEXT NOT NULL,
                url TEXT NOT NULL, origin TEXT NOT NULL, auth_type TEXT NOT NULL,
                api_key_header TEXT, api_key_scheme TEXT, oauth_meta TEXT,
                enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL,
                jobs_may_act INTEGER NOT NULL DEFAULT 0, protocol_version TEXT, last_error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name), UNIQUE(slug)
            );
            CREATE TABLE secrets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                connection_id TEXT REFERENCES connections(id), bound_origin TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name)
            );
            CREATE TABLE connection_usage_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, pane_name TEXT NOT NULL,
                agent_id TEXT, session_id TEXT, job_id TEXT, outcome TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );",
        )
        .unwrap();
        conn
    }

    fn insert_connection(conn: &Connection, id: &str, name: &str, origin: &str) {
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES (?1, ?2, ?2, 'mcp_http', ?3, ?3, 'oauth', 'connected', datetime('now'), datetime('now'))",
            rusqlite::params![id, name, origin],
        )
        .unwrap();
    }

    fn oauth_meta_with(registration_endpoint: Option<&str>, cimd_supported: bool) -> OAuthMeta {
        OAuthMeta {
            endpoints: PinnedOAuthEndpoints {
                issuer: "https://riverside.com".to_string(),
                authorization_endpoint: "https://riverside.com/authorize".to_string(),
                token_endpoint: "https://riverside.com/token".to_string(),
                registration_endpoint: registration_endpoint.map(|s| s.to_string()),
                revocation_endpoint: None,
            },
            client_id: None,
            scopes: vec!["mcp:read".to_string()],
            cimd_supported,
        }
    }

    // ── register_via_dcr / register_client_via (DCR, built+tested first) ──

    #[tokio::test]
    async fn dcr_success_returns_client_id_and_secret() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1", "client_secret": "dcr-secret-abc"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let result = register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:54321/callback")
            .await
            .expect("DCR should succeed against a mock service that returns a client_id");

        assert_eq!(result.client_id, "pane-client-1");
        assert_eq!(result.client_secret, Some("dcr-secret-abc".to_string()));
        assert!(mock.matched_async().await, "the registration_endpoint must actually be called exactly once");
    }

    #[tokio::test]
    async fn dcr_success_with_no_secret_issued() {
        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1"}).to_string())
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let result = register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:54321/callback")
            .await
            .unwrap();

        assert_eq!(result.client_id, "pane-client-1");
        assert_eq!(result.client_secret, None);
    }

    #[tokio::test]
    async fn dcr_sends_the_real_redirect_uri_it_was_given() {
        // Not a vacuous "the request succeeded" check — the mock itself
        // only matches if the body actually carries the exact redirect
        // URI this test passed in, proving the value flows through
        // unmodified rather than being replaced by a constant.
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/register")
            .match_body(mockito::Matcher::PartialJson(
                serde_json::json!({ "redirect_uris": ["http://127.0.0.1:61999/callback"] }),
            ))
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:61999/callback")
            .await
            .unwrap();

        assert!(mock.matched_async().await, "the DCR request body must carry the exact redirect_uri passed in, not a placeholder");
    }

    /// The ephemeral-port mechanism, proven end to end: bind a REAL
    /// listener on an ephemeral port, read back the port it actually
    /// bound (not a hardcoded one), build the redirect_uri from THAT
    /// value, and confirm the DCR request that goes out over the wire
    /// carries that exact string. This is piece 3's own proof of the
    /// contract piece 4 must follow (this module's header comment).
    #[tokio::test]
    async fn the_redirect_address_registered_is_the_one_a_real_ephemeral_listener_actually_bound() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("an ephemeral bind must succeed");
        let port = listener.local_addr().unwrap().port();
        let redirect_uri = format!("http://127.0.0.1:{}/callback", port);

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/register")
            .match_body(mockito::Matcher::PartialJson(serde_json::json!({ "redirect_uris": [redirect_uri.clone()] })))
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        register_via_dcr(client, &format!("{}/register", server.url()), &redirect_uri).await.unwrap();

        assert!(
            mock.matched_async().await,
            "the live bound port ({}) must be the exact port in the registered redirect_uri — not a fixed port, not a placeholder",
            port
        );
    }

    #[tokio::test]
    async fn dcr_unreachable_is_a_named_error_not_a_panic() {
        let mut server = mockito::Server::new_async().await;
        let _mock = server.mock("POST", "/register").with_status(500).create_async().await;

        let client = reqwest::Client::new();
        let err = register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:1/callback")
            .await
            .unwrap_err();

        assert!(matches!(err, DcrError::Unreachable(_)));
    }

    #[tokio::test]
    async fn dcr_malformed_body_is_a_named_error_not_a_panic() {
        let mut server = mockito::Server::new_async().await;
        let _mock = server.mock("POST", "/register").with_status(201).with_body("not json").create_async().await;

        let client = reqwest::Client::new();
        let err = register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:1/callback")
            .await
            .unwrap_err();

        assert!(matches!(err, DcrError::Malformed(_)));
    }

    #[tokio::test]
    async fn dcr_response_missing_client_id_is_a_named_error() {
        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"not_a_client_id": "x"}).to_string())
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let err = register_via_dcr(client, &format!("{}/register", server.url()), "http://127.0.0.1:1/callback")
            .await
            .unwrap_err();

        assert_eq!(err, DcrError::MissingClientId);
    }

    // ── register_client_via: the dispatch, §41.5's written order ─────────

    /// **The regression test for this PR's correction.** A mock server
    /// that advertises BOTH CIMD support and a registration endpoint —
    /// the exact collision case §41.5's own text names and the one no
    /// test covered before this correction. Asserts CIMD wins AND that
    /// DCR's endpoint is never even touched (`.expect(0)`), proving CIMD
    /// is checked first, not merely preferred after a race. Fails
    /// against the pre-correction DCR-first code (captured red in the
    /// PR body); passes against `plan_registration` above.
    #[tokio::test]
    async fn register_client_via_chooses_cimd_when_a_service_offers_both_cimd_and_registration() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "would-be-dcr-client"}).to_string())
            .expect(0)
            .create_async()
            .await;

        let oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), true);
        let outcome = register_client_via(&oauth_meta, "http://127.0.0.1:1/callback", reqwest::Client::new()).await;

        assert_eq!(
            outcome,
            ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None }),
            "§41.5's written order (ADR-0071 Decision 14): CIMD wins when a service offers both"
        );
        assert!(mock.matched_async().await, "DCR's registration_endpoint must never be touched when CIMD is supported, even if it would have succeeded");
    }

    #[tokio::test]
    async fn dcr_failure_requires_pasted_client_id_when_cimd_is_not_supported() {
        let mut server = mockito::Server::new_async().await;
        let _mock = server.mock("POST", "/register").with_status(500).create_async().await;

        let oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), false);
        let outcome = register_client_via(&oauth_meta, "http://127.0.0.1:1/callback", reqwest::Client::new()).await;

        assert_eq!(outcome, ClientRegistrationOutcome::RequiresPastedClientId, "ruling 12: pasted appears only when NEITHER automatic route is usable");
    }

    #[tokio::test]
    async fn no_registration_endpoint_at_all_skips_straight_to_cimd_without_a_network_call() {
        // No mock server at all — if this reached out to any network
        // address it would fail/hang; `register_client_via` must never
        // attempt an HTTP call when there's no `registration_endpoint` to
        // call.
        let oauth_meta = oauth_meta_with(None, true);
        let outcome = register_client_via(&oauth_meta, "http://127.0.0.1:1/callback", reqwest::Client::new()).await;

        assert_eq!(outcome, ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None }));
    }

    #[tokio::test]
    async fn dcr_is_used_only_when_cimd_is_not_supported_even_with_a_registration_endpoint_available() {
        // The conjunction's positive DCR branch: CIMD does NOT apply
        // (`cimd_supported: false`) AND a registration_endpoint IS
        // offered — DCR is eligible and, on success, its own exact
        // result is what comes back, not silently swapped for anything
        // else. Contrast with
        // `register_client_via_chooses_cimd_when_a_service_offers_both_cimd_and_registration`,
        // where `cimd_supported: true` makes DCR ineligible regardless
        // of what the endpoint would have returned.
        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1", "client_secret": "s3cr3t"}).to_string())
            .create_async()
            .await;

        let oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), false);
        let outcome = register_client_via(&oauth_meta, "http://127.0.0.1:1/callback", reqwest::Client::new()).await;

        assert_eq!(
            outcome,
            ClientRegistrationOutcome::Dcr(ClientRegistration {
                client_id: "pane-client-1".to_string(),
                client_secret: Some("s3cr3t".to_string())
            })
        );
    }

    // ── register_with_pasted_client_id (ruling 12, built third) ──────────

    #[test]
    fn pasted_client_id_with_secret_round_trips() {
        let result = register_with_pasted_client_id("pasted-id-123".to_string(), Some("pasted-secret-456".to_string())).unwrap();
        assert_eq!(result.client_id, "pasted-id-123");
        assert_eq!(result.client_secret, Some("pasted-secret-456".to_string()));
    }

    #[test]
    fn pasted_client_id_with_no_secret() {
        let result = register_with_pasted_client_id("pasted-id-123".to_string(), None).unwrap();
        assert_eq!(result.client_id, "pasted-id-123");
        assert_eq!(result.client_secret, None);
    }

    #[test]
    fn pasted_client_id_rejects_empty() {
        let err = register_with_pasted_client_id("   ".to_string(), None).unwrap_err();
        assert!(err.contains("Paste the client ID"));
    }

    // ── persist_registration_outcome / register_and_persist_* ────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn dcr_outcome_with_a_secret_persists_client_id_and_the_one_sign_in_entry() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(Some("https://riverside.com/register"), false);

        let outcome = ClientRegistrationOutcome::Dcr(ClientRegistration {
            client_id: "pane-client-1".to_string(),
            client_secret: Some("dcr-secret-abc".to_string()),
        });
        persist_registration_outcome(&conn, "c1", &oauth_meta, &outcome).unwrap();

        let stored = mcp_connections::read_oauth_meta(&conn, "c1").unwrap().expect("oauth_meta must be written");
        assert_eq!(stored.client_id, Some("pane-client-1".to_string()));
        assert_eq!(stored.endpoints, oauth_meta.endpoints, "registration must not disturb the endpoints piece 2 already pinned");

        let (secret_count, kind): (i64, String) = conn
            .query_row(
                "SELECT COUNT(*), (SELECT kind FROM secrets WHERE connection_id = 'c1') FROM secrets WHERE connection_id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(secret_count, 1, "ruling 3: exactly one sign-in entry, never a second row");
        assert_eq!(kind, "oauth");

        let secret_id: String = conn.query_row("SELECT id FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        let blob = crate::secrets::test_oauth_secret_blob_for(&secret_id).expect("the blob must be stored");
        assert_eq!(blob.client_secret, Some("dcr-secret-abc".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn cimd_outcome_persists_client_id_and_creates_no_secret_row() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, true);

        let outcome = ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None });
        persist_registration_outcome(&conn, "c1", &oauth_meta, &outcome).unwrap();

        let stored = mcp_connections::read_oauth_meta(&conn, "c1").unwrap().unwrap();
        assert_eq!(stored.client_id, Some(PANE_CIMD_URL.to_string()));

        let secret_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(secret_count, 0, "CIMD issues no secret — no sign-in entry should exist yet; piece 4/5 creates one for the first token");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn requires_pasted_client_id_persists_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false);

        persist_registration_outcome(&conn, "c1", &oauth_meta, &ClientRegistrationOutcome::RequiresPastedClientId).unwrap();

        let stored = mcp_connections::read_oauth_meta(&conn, "c1").unwrap();
        assert!(stored.is_none(), "nothing should be written to oauth_meta until a real client id is chosen");
        let secret_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(secret_count, 0);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn register_and_persist_pasted_client_stores_both_id_and_secret() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Team Wiki", "https://wiki.example.com");
        let oauth_meta = oauth_meta_with(None, false);

        let outcome = register_and_persist_pasted_client(
            &conn,
            "c1",
            &oauth_meta,
            "pasted-client-id".to_string(),
            Some("pasted-client-secret".to_string()),
        )
        .unwrap();

        assert_eq!(outcome.registration().unwrap().client_id, "pasted-client-id");

        let stored = mcp_connections::read_oauth_meta(&conn, "c1").unwrap().unwrap();
        assert_eq!(stored.client_id, Some("pasted-client-id".to_string()));

        let secret_id: String = conn.query_row("SELECT id FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        let blob = crate::secrets::test_oauth_secret_blob_for(&secret_id).unwrap();
        assert_eq!(blob.client_secret, Some("pasted-client-secret".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn register_and_persist_pasted_client_with_no_secret_creates_no_secret_row() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Team Wiki", "https://wiki.example.com");
        let oauth_meta = oauth_meta_with(None, false);

        register_and_persist_pasted_client(&conn, "c1", &oauth_meta, "pasted-client-id".to_string(), None).unwrap();

        let secret_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(secret_count, 0);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn register_and_persist_client_end_to_end_against_a_mock_dcr_service() {
        // The full piece-3 done-condition for DCR, driven through the
        // PUBLIC async entry point (not `persist_registration_outcome`
        // directly) — proves `register_and_persist_client` really chains
        // registration into persistence, not just that each half works
        // in isolation.
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-e2e", "client_secret": "e2e-secret"}).to_string())
            .expect(0)
            .create_async()
            .await;

        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        // `register_and_persist_client`'s production path calls
        // `register_client`, which checks CIMD FIRST (§41.5's written
        // order): with `cimd_supported: true`, it resolves to CIMD and
        // never even reaches `open_guarded_connection`/the mock DCR
        // server below — the mock exists only to prove it stays
        // untouched. (Separately, `open_guarded_connection` is HTTPS-only
        // and would refuse this plain-HTTP mock server anyway, which is
        // correct guard behavior — not what's being exercised here.) The
        // point of this test is `register_and_persist_client` chaining
        // registration into persistence correctly end to end through the
        // PUBLIC entry point; the DCR-against-a-real-mock-service round
        // trip is already proven directly above via
        // `register_via_dcr`/`register_client_via`.
        let oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), true);
        let db = crate::database::DbState::new(conn);
        let outcome = register_and_persist_client(&db, "c1", &oauth_meta, "http://127.0.0.1:1/callback").await.unwrap();

        assert_eq!(outcome, ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None }));
        assert!(mock.matched_async().await, "CIMD short-circuits before DCR's endpoint is ever reached (0 hits expected)");
        let stored = mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap().unwrap();
        assert_eq!(stored.client_id, Some(PANE_CIMD_URL.to_string()));
    }

    // ── No client secret reachable from the frontend ──────────────────────

    #[test]
    fn client_registration_does_not_derive_serialize() {
        // Documented, type-level proof: this test exists so a future
        // reader sees explicitly WHY `ClientRegistration` has no
        // `Serialize` impl, rather than a reviewer "fixing" it by adding
        // one. There is no runtime assertion possible for "a type doesn't
        // implement a trait" short of a compile-fail test; the guarantee
        // is enforced by the compiler the moment any `#[tauri::command]`
        // tries to return this type — see the struct's own doc comment.
        let registration = ClientRegistration { client_id: "x".to_string(), client_secret: Some("y".to_string()) };
        // `{:?}` (Debug) is fine — it never crosses the Tauri IPC
        // boundary the way `Serialize` would; this line only proves the
        // type is constructible and usable internally.
        let _ = format!("{:?}", registration);
    }

    // ── Piece 4: authorization code + PKCE + loopback listener ───────────

    /// Parses one query parameter out of a full URL string — used by the
    /// fake-browser closures below to read the REAL `state`/`redirect_uri`
    /// this module's own code generated, rather than hardcoding a guess.
    fn query_param(url_str: &str, key: &str) -> Option<String> {
        url::Url::parse(url_str).ok()?.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
    }

    fn build_callback_query(pairs: &[(&str, &str)]) -> String {
        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        for (k, v) in pairs {
            serializer.append_pair(k, v);
        }
        serializer.finish()
    }

    /// Simulates the one thing a real browser does after a real sign-in
    /// page finishes: hits the loopback redirect address with a query
    /// string. Spawned in the background so the caller (the fake
    /// `open_browser` closure) can return immediately, the same way a
    /// real browser-open call returns as soon as the OS launches the
    /// browser process, long before the user finishes signing in.
    fn spawn_fake_callback(redirect_uri: String, query: String) {
        tokio::spawn(async move {
            let _ = reqwest::Client::new().get(format!("{}?{}", redirect_uri, query)).send().await;
        });
    }

    // ── generate_pkce_pair / generate_state ───────────────────────────────

    #[test]
    fn generate_pkce_pair_challenge_is_the_sha256_of_the_verifier() {
        let (verifier, challenge) = generate_pkce_pair();
        // Independent recomputation — a SECOND pass over the same math,
        // not a reuse of `generate_pkce_pair`'s own internals — proving
        // the pair actually satisfies RFC 7636's S256 relationship rather
        // than just asserting two nonzero-length strings came back.
        let recomputed = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(recomputed, challenge);
        assert!(verifier.len() >= 43, "RFC 7636 §4.1's minimum verifier length");
    }

    #[test]
    fn generate_state_values_are_unique_per_attempt() {
        let a = generate_state();
        let b = generate_state();
        assert_ne!(a, b, "§3.3: state is never reused across attempts");
        assert!(a.len() >= 16, "state must be long enough to be unguessable");
    }

    // ── build_authorization_url ───────────────────────────────────────────

    #[test]
    fn build_authorization_url_carries_pkce_state_resource_and_scope() {
        let oauth_meta = oauth_meta_with(None, false);
        let url = build_authorization_url(
            &oauth_meta.endpoints.authorization_endpoint,
            "pane-client-1",
            "http://127.0.0.1:54321/callback",
            "state-xyz",
            "challenge-abc",
            "https://riverside.com/mcp",
            &oauth_meta.scopes,
        )
        .unwrap();

        assert_eq!(query_param(url.as_str(), "response_type").unwrap(), "code");
        assert_eq!(query_param(url.as_str(), "client_id").unwrap(), "pane-client-1");
        assert_eq!(query_param(url.as_str(), "redirect_uri").unwrap(), "http://127.0.0.1:54321/callback");
        assert_eq!(query_param(url.as_str(), "state").unwrap(), "state-xyz");
        assert_eq!(query_param(url.as_str(), "code_challenge").unwrap(), "challenge-abc");
        assert_eq!(query_param(url.as_str(), "code_challenge_method").unwrap(), "S256");
        assert_eq!(query_param(url.as_str(), "resource").unwrap(), "https://riverside.com/mcp", "RFC 8707: resource must name the connection's own MCP address");
        assert_eq!(query_param(url.as_str(), "scope").unwrap(), "mcp:read");
    }

    #[test]
    fn build_authorization_url_rejects_a_malformed_endpoint() {
        let err = build_authorization_url("not a url", "c", "r", "s", "ch", "res", &[]).unwrap_err();
        assert!(err.contains("malformed"));
    }

    // ── LoopbackListener ───────────────────────────────────────────────────

    #[tokio::test]
    async fn loopback_listener_binds_127_0_0_1_only() {
        let listener = LoopbackListener::bind().await.unwrap();
        let local_addr = listener.listener.local_addr().unwrap();
        assert_eq!(
            local_addr.ip(),
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            "ruling 4: the loopback listener must bind 127.0.0.1, never 0.0.0.0"
        );
        assert_ne!(local_addr.port(), 0, "local_addr() must report the REAL bound port, not the ephemeral-request placeholder 0");
    }

    /// Ruling 4's boundary, proven rather than asserted: feed the
    /// listener's own real, just-bound redirect address through the
    /// OUTBOUND net guard and confirm it is refused — the exact thing
    /// that would happen if a future regression ever routed the redirect
    /// address through it. The real sign-in flow's own tests below never
    /// do this, which is exactly why they succeed using this SAME
    /// address — if a regression ever added a guard call on it, those
    /// tests would start failing immediately, since this test proves the
    /// guard always refuses it.
    #[tokio::test]
    async fn the_redirect_address_is_refused_by_the_outbound_guard_proving_the_boundary_is_real() {
        let listener = LoopbackListener::bind().await.unwrap();
        let redirect_uri = listener.redirect_uri();

        let err = mcp_transport::open_guarded_connection(&redirect_uri, "test").await.unwrap_err();
        assert_eq!(
            err,
            mcp_transport::GuardedConnectError::NotAllowed,
            "the outbound guard refuses the loopback redirect address — proving it would never pass through it, even by accident"
        );
    }

    #[tokio::test]
    async fn loopback_listener_accepts_exactly_one_callback_then_closes() {
        let listener = LoopbackListener::bind().await.unwrap();
        let port = listener.port();
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let redirect_uri = listener.redirect_uri();

        spawn_fake_callback(redirect_uri, "code=abc&state=xyz".to_string());

        let result = listener.await_callback(Duration::from_secs(5), cancel_rx).await.unwrap();
        assert_eq!(result.code, Some("abc".to_string()));

        // `self` was consumed by `await_callback` — a second connection
        // attempt to the SAME port must be refused, proving "accepts
        // exactly one callback, then closes," not just "handled the
        // first request correctly."
        let second = tokio::net::TcpStream::connect(format!("127.0.0.1:{}", port)).await;
        assert!(second.is_err(), "nothing should be listening on this port anymore");
    }

    // ── exchange_code_for_tokens ───────────────────────────────────────────

    #[tokio::test]
    async fn exchange_code_for_tokens_sends_a_verifier_that_hashes_to_the_challenge() {
        let (verifier, challenge) = generate_pkce_pair();
        // Independent recomputation, proving the pair is cryptographically
        // correct before using it below.
        let recomputed = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(recomputed, challenge);

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::UrlEncoded("code_verifier".into(), verifier.clone()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let result = exchange_code_for_tokens(
            reqwest::Client::new(),
            &format!("{}/token", server.url()),
            "pane-client-1",
            None,
            "auth-code-1",
            &verifier,
            "http://127.0.0.1:1/callback",
            "https://riverside.com/mcp",
        )
        .await
        .expect("the real exchange path must send a verifier that hashes correctly");

        assert_eq!(result.access_token, "tok-1");
        assert!(mock.matched_async().await, "the mock's own recorded match count proves the correct verifier was actually sent");
    }

    #[tokio::test]
    async fn exchange_code_for_tokens_with_a_wrong_verifier_is_rejected() {
        // The mock is configured to match ONLY the verifier that actually
        // belongs to this challenge; a mismatched verifier must not match
        // it — proving the exchange path doesn't send a constant or a
        // disconnected value.
        let (verifier, _challenge) = generate_pkce_pair();

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::UrlEncoded("code_verifier".into(), verifier))
            .with_status(200)
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .create_async()
            .await;

        let err = exchange_code_for_tokens(
            reqwest::Client::new(),
            &format!("{}/token", server.url()),
            "pane-client-1",
            None,
            "auth-code-1",
            "a-totally-different-verifier",
            "http://127.0.0.1:1/callback",
            "https://riverside.com/mcp",
        )
        .await
        .unwrap_err();

        assert_eq!(err, SignInError::FinishFailed, "a wrong verifier must fail the exchange, not silently succeed");
    }

    #[tokio::test]
    async fn exchange_code_for_tokens_sends_the_resource_parameter_with_the_exact_value() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::UrlEncoded("resource".into(), "https://riverside.com/mcp".into()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        exchange_code_for_tokens(
            reqwest::Client::new(),
            &format!("{}/token", server.url()),
            "pane-client-1",
            None,
            "auth-code-1",
            "verifier-x",
            "http://127.0.0.1:1/callback",
            "https://riverside.com/mcp",
        )
        .await
        .unwrap();

        assert!(mock.matched_async().await, "RFC 8707's resource parameter must name the exact connection address on the token exchange too");
    }

    // ── run_authorization_code_sign_in_via: the whole flow ────────────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_end_to_end_against_a_mock_authorization_server() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::AllOf(vec![
                mockito::Matcher::UrlEncoded("grant_type".into(), "authorization_code".into()),
                mockito::Matcher::UrlEncoded("resource".into(), "https://riverside.com/mcp".into()),
                mockito::Matcher::UrlEncoded("client_id".into(), "pane-client-1".into()),
            ]))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-access-1", "refresh_token": "tok-refresh-1", "expires_in": 3600}).to_string())
            .expect(1)
            .create_async()
            .await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let (_cancel_tx, cancel_rx) = oneshot::channel();

        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                // Proven here rather than in a separate test: RFC 8707's
                // resource parameter is on the AUTHORIZATION request too,
                // not just the token exchange (which the mock above
                // already pins).
                assert_eq!(query_param(&auth_url, "resource").unwrap(), "https://riverside.com/mcp");
                assert_eq!(query_param(&auth_url, "code_challenge_method").unwrap(), "S256");
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Ok(()));
        assert!(mock.matched_async().await);

        let secret_id: String = db.0.lock().unwrap().query_row("SELECT id FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        let blob = crate::secrets::test_oauth_secret_blob_for(&secret_id).expect("tokens must be stored");
        assert_eq!(blob.access_token, Some("tok-access-1".to_string()));
        assert_eq!(blob.refresh_token, Some("tok-refresh-1".to_string()));
        assert!(matches!(blob.expiry, crate::secrets::TokenExpiry::At(_)), "an expires_in on the token response must become a stated TokenExpiry::At on the stored blob");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_accepts_a_matching_iss() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .create_async()
            .await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());
        // `oauth_meta_with` already pins the issuer to this exact value.
        let issuer = oauth_meta.endpoints.issuer.clone();

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| {
                let issuer = issuer.clone();
                async move {
                    let state = query_param(&auth_url, "state").unwrap();
                    let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                    spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state), ("iss", &issuer)]));
                    Ok(())
                }
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Ok(()));
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_rejects_a_mismatched_iss_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/token").expect(0).create_async().await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(
                    redirect_uri,
                    build_callback_query(&[("code", "real-code-1"), ("state", &state), ("iss", "https://evil.example.com")]),
                );
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Err(SignInError::ReplyMismatch));
        assert!(mock.matched_async().await, "zero token requests when iss doesn't match");
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "nothing was saved");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_rejects_wrong_state_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/token").expect(0).create_async().await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", "totally-wrong-state")]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Err(SignInError::ReplyMismatch));
        assert_eq!(
            result.unwrap_err().user_message("Riverside"),
            "The reply from Riverside didn't match this sign-in, so Pane ignored it. Try again.",
            "ruling 14's exact copy"
        );
        assert!(mock.matched_async().await, "zero token requests must happen when state doesn't match — proven by the mock's own call count, not inferred from the final result alone");
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "nothing was saved");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_refused_returns_ruling_14s_string_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/token").expect(0).create_async().await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Err(SignInError::Refused("access_denied".to_string())));
        assert_eq!(result.unwrap_err().user_message("Riverside"), "Riverside refused the sign-in. Nothing was saved.", "ruling 14's exact copy");
        assert!(mock.matched_async().await, "zero token requests when the authorization server itself refused");
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_browser_could_not_open_returns_ruling_14s_string_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false);

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |_auth_url: String| async move { Err("the OS refused to launch a browser".to_string()) },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Err(SignInError::BrowserCouldNotOpen));
        assert_eq!(
            result.unwrap_err().user_message("Riverside"),
            "Pane couldn't open your browser. Copy this link and open it yourself.",
            "ruling 14's exact copy — no <Name> interpolation in this one"
        );
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "nothing was saved — the listener bound in step 1 is simply dropped, never awaited");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_times_out_with_ruling_14s_string_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false);

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            // "Opens the browser" successfully, but nothing ever calls
            // the listener back — the fake user never finishes.
            |_auth_url: String| async move { Ok(()) },
            cancel_rx,
            Duration::from_millis(50),
        )
        .await;

        assert_eq!(result, Err(SignInError::TimedOut));
        assert_eq!(
            result.unwrap_err().user_message("Riverside"),
            "Sign-in didn't finish. The 5-minute wait ended before Riverside sent you back. Nothing was saved.",
            "ruling 14's exact copy (the real 5-minute constant lives in `run_authorization_code_sign_in`'s own `FIVE_MINUTES`; this test injects a short one so it doesn't block for 5 real minutes, matching the no-sleep-fake-the-duration convention)"
        );
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_cancelled_closes_the_listener_and_saves_nothing() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false);

        let (cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            // Ruling 13: Cancel closes the listener and saves nothing —
            // simulated by firing the cancel signal the moment the
            // "browser" would have opened, before any callback.
            move |_auth_url: String| async move {
                let _ = cancel_tx.send(());
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Err(SignInError::Cancelled));
        assert_eq!(result.unwrap_err().user_message("Riverside"), "You cancelled on Riverside's page. Nothing was saved.", "ruling 14's exact copy");
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn run_authorization_code_sign_in_merges_tokens_into_an_existing_row_without_losing_the_client_secret() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "dcr-secret-abc")
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::UrlEncoded("client_secret".into(), "dcr-secret-abc".into()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = run_authorization_code_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pane-client-1",
            Some("dcr-secret-abc"),
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Ok(()));
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "ruling 3: the existing row is reused, never duplicated");
        let blob = crate::secrets::test_oauth_secret_blob_for("sec-1").unwrap();
        assert_eq!(blob.client_secret, Some("dcr-secret-abc".to_string()), "ruling 5: a token write must not drop the existing client secret");
        assert_eq!(blob.access_token, Some("tok-1".to_string()));
    }

    // ── register_new_oauth_connection: bind → register → sign-in, ruling 2 end to end ──

    /// Proves ruling 2's full ordering for a real DCR path: the SAME
    /// redirect_uri the listener bound is the one DCR's own registration
    /// request names, which is in turn the one the authorization/token
    /// requests use — not three independently-chosen values that merely
    /// happen not to crash.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn register_new_oauth_connection_dcr_path_registers_the_listeners_own_redirect_uri_then_signs_in() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let register_mock = server
            .mock("POST", "/register")
            // The regex requires a REAL ephemeral port (1000+, i.e. not
            // the fixed placeholder "http://127.0.0.1:1/callback" every
            // OTHER test in this file's `register_and_persist_client`
            // suite deliberately uses) — proving this orchestrator sends
            // DCR a genuine, freshly-bound redirect_uri, not a stand-in.
            .match_body(mockito::Matcher::Regex(r#""redirect_uris":\["http://127\.0\.0\.1:[1-9]\d{3,4}/callback"\]"#.to_string()))
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "pane-client-1"}).to_string())
            .expect(1)
            .create_async()
            .await;
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let mut oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());
        mcp_connections::write_oauth_meta(&conn, "c1", &oauth_meta).unwrap();

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let seen_redirect_uri = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let seen_redirect_uri_clone = seen_redirect_uri.clone();

        let db = crate::database::DbState::new(conn);
        let outcome = register_new_oauth_connection_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            reqwest::Client::new(),
            reqwest::Client::new(),
            move |auth_url: String| {
                let seen_redirect_uri = seen_redirect_uri_clone.clone();
                async move {
                    let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                    *seen_redirect_uri.lock().unwrap() = redirect_uri.clone();
                    let state = query_param(&auth_url, "state").unwrap();
                    spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                    Ok(())
                }
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
        .unwrap();

        assert!(matches!(outcome, NewOAuthSignInOutcome::Signed));
        assert!(
            register_mock.matched_async().await,
            "DCR must actually be called, and with the regex's exact-shape, real-ephemeral-port redirect_uri — ruling 2's \"registration then uses that exact redirect address,\" proven by the mock's own match, not merely by both calls succeeding independently"
        );
        assert!(token_mock.matched_async().await);

        let live_redirect_uri = seen_redirect_uri.lock().unwrap().clone();
        assert!(
            live_redirect_uri.starts_with("http://127.0.0.1:") && live_redirect_uri.ends_with("/callback"),
            "the authorization URL's own redirect_uri must be the same real, bound loopback address DCR was just told about, confirmed: {}",
            live_redirect_uri
        );

        let stored = mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap().unwrap();
        assert_eq!(stored.client_id, Some("pane-client-1".to_string()));
    }

    /// Ruling 12: a service offering neither CIMD nor DCR's registration
    /// endpoint is a named NEXT STEP (screen 7), not a `SignInError` —
    /// the browser is never opened and nothing is saved.
    #[tokio::test]
    async fn register_new_oauth_connection_requires_pasted_client_id_opens_no_browser() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false); // no registration_endpoint, no CIMD
        mcp_connections::write_oauth_meta(&conn, "c1", &oauth_meta).unwrap();

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let outcome = register_new_oauth_connection_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            reqwest::Client::new(),
            reqwest::Client::new(),
            |_auth_url: String| async move {
                panic!("the browser must never open when registration requires a pasted client id");
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
        .unwrap();

        assert!(matches!(outcome, NewOAuthSignInOutcome::RequiresPastedClientId));
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    // ── continue_pasted_oauth_sign_in: screen 7's submit, then the live flow ──

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn continue_pasted_oauth_sign_in_persists_the_pasted_id_then_signs_in() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::UrlEncoded("client_id".into(), "pasted-client-1".into()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());
        mcp_connections::write_oauth_meta(&conn, "c1", &oauth_meta).unwrap();

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = continue_pasted_oauth_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            "pasted-client-1".to_string(),
            None,
            Some(reqwest::Client::new()),
            |auth_url: String| async move {
                assert_eq!(query_param(&auth_url, "client_id").unwrap(), "pasted-client-1");
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await;

        assert_eq!(result, Ok(()));
        assert!(mock.matched_async().await);
        let stored = mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap().unwrap();
        assert_eq!(stored.client_id, Some("pasted-client-1".to_string()), "ruling 12's pasted id must be persisted via the same registration path");
    }

    // ── reauth_oauth_connection: an EXISTING connection's "Sign in again" ──

    /// Proves re-auth skips registration entirely — the stored client id
    /// is reused, never re-registered. The `/register` mock below is
    /// mocked with `.expect(0)` — §41 PR 3 correction session (#553,
    /// 2026-12-03): this is the "bites" proof, not merely "nothing is
    /// listening there" — the mock SERVER is live and WOULD answer a
    /// registration request if one were made; `.expect(0)`/`matched_
    /// async()` after the run proves none ever was, by request count, not
    /// by the test process panicking if one had been.
    ///
    /// Red reason this test failed before this correction session: it
    /// called `reauth_oauth_connection` (production), whose token client
    /// is always `mcp_transport::open_guarded_connection`'s net-guarded,
    /// HTTPS-only one — which refuses mockito's plain-HTTP loopback
    /// server by construction (`ADDRESS_NOT_ALLOWED`, "Pane only connects
    /// to https addresses on the public internet."), so the token
    /// exchange this test asserts on could never actually be reached.
    /// Fixed by calling the new `reauth_oauth_connection_via` test seam
    /// with an injected client instead — assertions UNCHANGED, still
    /// proving the pinned `client_id`/`client_secret` are reused and no
    /// second sign-in entry is created.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn reauth_oauth_connection_reuses_the_existing_client_id_and_secret_without_reregistering() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "dcr-secret-abc")
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let register_mock = server
            .mock("POST", "/register")
            .with_status(201)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"client_id": "second-client-should-never-be-used"}).to_string())
            .expect(0)
            .create_async()
            .await;
        let mock = server
            .mock("POST", "/token")
            .match_body(mockito::Matcher::AllOf(vec![
                mockito::Matcher::UrlEncoded("client_id".into(), "already-registered-client".into()),
                mockito::Matcher::UrlEncoded("client_secret".into(), "dcr-secret-abc".into()),
            ]))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        // A `registration_endpoint` IS offered (and the mock above WOULD
        // answer it) — the point of `.expect(0)` is that reauth skips
        // registration even when an automatic route exists, not merely
        // when none does.
        let mut oauth_meta = oauth_meta_with(Some(&format!("{}/register", server.url())), false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());
        oauth_meta.client_id = Some("already-registered-client".to_string());
        mcp_connections::write_oauth_meta(&conn, "c1", &oauth_meta).unwrap();

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = reauth_oauth_connection_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            Some(reqwest::Client::new()),
            |auth_url: String| async move {
                assert_eq!(query_param(&auth_url, "client_id").unwrap(), "already-registered-client");
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
        )
        .await;

        assert_eq!(result, Ok(()));
        assert!(mock.matched_async().await, "the client_secret already stored must be reused on the token exchange");
        // `.expect(0)` above: `matched_async()` is true exactly when the
        // mock was hit the expected (zero) number of times.
        assert!(
            register_mock.matched_async().await,
            "re-auth must never register a second client, even though a registration_endpoint is offered and live"
        );
        let count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "re-auth must never create a second sign-in entry");
    }

    #[tokio::test]
    async fn reauth_oauth_connection_errors_named_when_no_client_id_is_pinned_yet() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let oauth_meta = oauth_meta_with(None, false); // client_id: None

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let db = crate::database::DbState::new(conn);
        let result = reauth_oauth_connection(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta,
            |_auth_url: String| async move {
                panic!("must never open the browser with no registered client id");
            },
            cancel_rx,
        )
        .await;

        assert_eq!(result, Err(SignInError::SetupFailed));
    }

    // ── ensure_oauth_meta_pinned_via: consuming OAuthRequired's payload ───

    #[tokio::test]
    async fn ensure_oauth_meta_pinned_via_returns_the_existing_pin_without_discovering() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let meta = oauth_meta_with(Some("https://riverside.com/register"), false);
        mcp_connections::write_oauth_meta(&conn, "c1", &meta).unwrap();

        let db = crate::database::DbState::new(conn);
        let result = ensure_oauth_meta_pinned_via(&db, "c1", "Riverside", || async {
            panic!("must never re-discover when oauth_meta is already pinned — §41.3: use it, do not re-derive at use time");
        })
        .await
        .unwrap();

        assert_eq!(result, meta);
    }

    #[tokio::test]
    async fn ensure_oauth_meta_pinned_via_discovers_and_pins_when_nothing_pinned_yet() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        let meta = oauth_meta_with(Some("https://riverside.com/register"), true);

        let discovered = meta.clone();
        let db = crate::database::DbState::new(conn);
        let result = ensure_oauth_meta_pinned_via(&db, "c1", "Riverside", || async move { Ok(discovered) }).await.unwrap();

        assert_eq!(result, meta);
        let stored = mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap().unwrap();
        assert_eq!(stored, meta, "the discovered metadata must actually be pinned, not just returned to the caller");
    }

    /// Piece 7 wiring: a real discovery failure now surfaces the NAMED
    /// `OAuthDiscoveryError` variant's own `user_message`, interpolated
    /// with the connection's name — not a hand-duplicated, unnamed string
    /// (the pre-wiring code's own string had no `{name}` in it at all).
    #[tokio::test]
    async fn ensure_oauth_meta_pinned_via_errors_with_the_named_variants_user_message_when_discovery_fails() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let db = crate::database::DbState::new(conn);
        let err = ensure_oauth_meta_pinned_via(&db, "c1", "Riverside", || async {
            Err(mcp_transport::OAuthDiscoveryError::PrmNoAuthorizationServers)
        })
        .await
        .unwrap_err();

        // Ruling 4 (#553, Matt, 2026-12-03): `PrmNoAuthorizationServers` is
        // one of the malformed-reply variants — exact copy, not the old
        // placeholder this test asserted before that ruling.
        assert_eq!(err, "Riverside's sign-in setup didn't answer the way Pane expects. Nothing was saved.");
        assert!(mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap().is_none(), "nothing is pinned when discovery itself failed");
    }

    /// The `Blocked` variant's own message passes through verbatim (the
    /// pre-existing, already-shipped `ADDRESS_NOT_ALLOWED` string in
    /// production — this test just proves the plumbing, not that specific
    /// constant, so it uses its own literal).
    #[tokio::test]
    async fn ensure_oauth_meta_pinned_via_passes_through_blocked_s_own_message_unmodified() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");

        let db = crate::database::DbState::new(conn);
        let err = ensure_oauth_meta_pinned_via(&db, "c1", "Riverside", || async {
            Err(mcp_transport::OAuthDiscoveryError::Blocked("Pane only connects to https addresses on the public internet.".to_string()))
        })
        .await
        .unwrap_err();

        assert_eq!(err, "Pane only connects to https addresses on the public internet.");
    }

    // ── #817 item 15b: no raw text from the sign-in itself ─────────────────

    const W1_START: &str = "Pane couldn't start the sign-in on this computer. Nothing was saved. Try again.";
    const W3_FINISH: &str = "Riverside accepted your sign-in, but Pane couldn't finish it. Nothing was saved. Try again.";
    const LINE6_SAVE: &str = "Riverside accepted your sign-in, but Pane couldn't save it to your system keychain. Sign in again.";
    const SIGN_IN_SENTINEL: &str = "SENTINEL-817-15B";
    const SIGN_IN_NEEDLES: [&str; 7] =
        ["os error", "endpoint responded", "parse the token", "DB lock", "request failed", "127.0.0.1", SIGN_IN_SENTINEL];

    /// A keychain whose every write fails.
    struct FailingStoreKeychain;

    impl crate::keychain::KeychainProvider for FailingStoreKeychain {
        fn store_password(&self, _account: &str, _password: &str) -> Result<(), String> {
            Err(format!("simulated keychain write failure {}", SIGN_IN_SENTINEL))
        }
        fn get_password(&self, _account: &str) -> Result<Option<String>, String> {
            Ok(None)
        }
        fn delete_password(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    /// Poisons the database lock: a thread panics while it holds it.
    fn poison_db_lock(db: &crate::database::DbState) {
        let lock = db.0.clone();
        let _ = std::thread::spawn(move || {
            let _held = lock.lock().unwrap();
            panic!("poisoning the database lock on purpose (#817 item 15b)");
        })
        .join();
        assert!(db.0.lock().is_err(), "the lock must be poisoned");
    }

    fn sign_in_db() -> crate::database::DbState {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::database::DbState::new(conn)
    }

    fn secrets_count(db: &crate::database::DbState) -> i64 {
        db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap()
    }

    /// The whole sign-in with a fake browser that sends a valid callback.
    /// With `poison`, the database lock is poisoned before the callback.
    async fn run_sign_in(db: &crate::database::DbState, oauth_meta: &OAuthMeta, poison: bool) -> Result<(), SignInError> {
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        run_authorization_code_sign_in_via(
            db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            oauth_meta,
            "pane-client-1",
            None,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |auth_url: String| async move {
                if poison {
                    poison_db_lock(db);
                }
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
    }

    /// The whole sign-in against a token endpoint that replies with
    /// `status` and `body`. Nothing may be saved.
    async fn sign_in_against_token_reply(status: usize, body: &str) -> SignInError {
        let db = sign_in_db();
        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .with_status(status)
            .with_header("content-type", "application/json")
            .with_body(body)
            .create_async()
            .await;
        let mut oauth_meta = oauth_meta_with(None, false);
        oauth_meta.endpoints.token_endpoint = format!("{}/token", server.url());
        let err = run_sign_in(&db, &oauth_meta, false).await.unwrap_err();
        assert_eq!(secrets_count(&db), 0, "nothing was saved");
        err
    }

    fn meta_with_plain_http_token_endpoint(client_id: Option<&str>) -> OAuthMeta {
        let mut oauth_meta = oauth_meta_with(None, true);
        oauth_meta.endpoints.token_endpoint = "http://127.0.0.1:1/token".to_string();
        oauth_meta.client_id = client_id.map(|s| s.to_string());
        oauth_meta
    }

    async fn finish_new_with(db: &crate::database::DbState, outcome: ClientRegistrationOutcome) -> SignInError {
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        finish_new_oauth_connection(
            db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta_with(None, true),
            outcome,
            reqwest::Client::new(),
            LoopbackListener::bind().await.unwrap(),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
        .err()
        .expect("must fail")
    }

    fn cimd_outcome() -> ClientRegistrationOutcome {
        ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: "pane-client-1".to_string(), client_secret: None })
    }

    /// #817 item 15b: every place that builds a sign-in failure, driven for
    /// real where it can be, shows one fixed plain line and never the
    /// internal text (OS errors, the token endpoint's status text or body,
    /// a serde error quoting the token response, or a lock error).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn every_sign_in_failure_shows_a_fixed_plain_line_and_never_internal_text() {
        let _kc = KeychainGuard::set();
        let mut rows: Vec<(&str, SignInError, &str)> = Vec::new();

        let os_error = || std::io::Error::new(std::io::ErrorKind::AddrInUse, format!("Address in use (os error 48) {}", SIGN_IN_SENTINEL));
        rows.push(("listener bind", listener_failure(ListenerStep::Bind, &os_error()), W1_START));
        rows.push(("listener port", listener_failure(ListenerStep::ReadPort, &os_error()), W1_START));
        rows.push(("listener accept", listener_failure(ListenerStep::Accept, &os_error()), W1_START));
        rows.push(("listener read", listener_failure(ListenerStep::ReadReply, &os_error()), W1_START));

        let db = sign_in_db();
        let mut bad_auth = oauth_meta_with(None, false);
        bad_auth.endpoints.authorization_endpoint = "not a url".to_string();
        rows.push(("authorization url", run_sign_in(&db, &bad_auth, false).await.unwrap_err(), W1_START));

        let db = sign_in_db();
        let mut unreachable = oauth_meta_with(None, false);
        unreachable.endpoints.token_endpoint = "http://127.0.0.1:1/token".to_string();
        rows.push(("token exchange transport", run_sign_in(&db, &unreachable, false).await.unwrap_err(), W3_FINISH));
        assert_eq!(secrets_count(&db), 0, "nothing was saved");

        let refused_body = format!(r#"{{"error":"invalid_grant","error_description":"{}"}}"#, SIGN_IN_SENTINEL);
        rows.push(("token exchange status", sign_in_against_token_reply(400, &refused_body).await, W3_FINISH));
        let unreadable_body = format!(r#"{{"access_token":"{0}-AT","expires_in":"{0}-EXP"}}"#, SIGN_IN_SENTINEL);
        rows.push(("token exchange parse", sign_in_against_token_reply(200, &unreadable_body).await, W3_FINISH));
        rows.push(("token exchange empty token", sign_in_against_token_reply(200, r#"{"access_token":""}"#).await, W3_FINISH));

        let db = sign_in_db();
        let mut server = mockito::Server::new_async().await;
        let _ok = server.mock("POST", "/token").with_status(200).with_body(r#"{"access_token":"tok-1"}"#).create_async().await;
        let mut good_token = oauth_meta_with(None, false);
        good_token.endpoints.token_endpoint = format!("{}/token", server.url());
        rows.push(("lock before storing tokens", run_sign_in(&db, &good_token, true).await.unwrap_err(), W3_FINISH));

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = run_authorization_code_sign_in(
            &sign_in_db(),
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &meta_with_plain_http_token_endpoint(None),
            "pane-client-1",
            None,
            LoopbackListener::bind().await.unwrap(),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
        )
        .await
        .unwrap_err();
        rows.push(("guarded token client, first sign-in", err, W1_START));

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = register_new_oauth_connection_token_via(
            &sign_in_db(),
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &meta_with_plain_http_token_endpoint(None),
            None,
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
        )
        .await
        .err()
        .expect("must fail");
        rows.push(("guarded token client, new connection", err, W1_START));

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = continue_pasted_oauth_sign_in(
            &sign_in_db(),
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &meta_with_plain_http_token_endpoint(None),
            "pane-client-1".to_string(),
            None,
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
        )
        .await
        .unwrap_err();
        rows.push(("guarded token client, pasted client id", err, W1_START));

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = reauth_oauth_connection(
            &sign_in_db(),
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &meta_with_plain_http_token_endpoint(Some("pane-client-1")),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
        )
        .await
        .unwrap_err();
        rows.push(("guarded token client, re-sign-in", err, W1_START));

        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = reauth_oauth_connection(
            &sign_in_db(),
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta_with(None, false),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
        )
        .await
        .unwrap_err();
        rows.push(("re-sign-in with no client id", err, W1_START));

        for (label, break_db) in [("lock, re-sign-in", true), ("client secret read, re-sign-in", false)] {
            let db = sign_in_db();
            if break_db {
                poison_db_lock(&db);
            } else {
                db.0.lock().unwrap().execute_batch("DROP TABLE secrets").unwrap();
            }
            let mut meta = oauth_meta_with(None, false);
            meta.client_id = Some("pane-client-1".to_string());
            let (_cancel_tx, cancel_rx) = oneshot::channel();
            let err = reauth_oauth_connection_via(
                &db,
                "c1",
                "Riverside",
                "https://riverside.com",
                "https://riverside.com/mcp",
                &meta,
                Some(reqwest::Client::new()),
                |_auth_url: String| async move { panic!("must never open the browser") },
                cancel_rx,
            )
            .await
            .unwrap_err();
            rows.push((label, err, W1_START));
        }

        let db = sign_in_db();
        poison_db_lock(&db);
        rows.push(("lock, new connection", finish_new_with(&db, cimd_outcome()).await, W1_START));
        let db = sign_in_db();
        db.0.lock().unwrap().execute_batch("DROP TABLE secrets; DROP TABLE connections").unwrap();
        rows.push(("registration save, new connection", finish_new_with(&db, cimd_outcome()).await, W1_START));
        let db = sign_in_db();
        let garble = format!(
            "CREATE TRIGGER garble_oauth_meta AFTER UPDATE OF oauth_meta ON connections \
             BEGIN UPDATE connections SET oauth_meta = 'not json {}' WHERE id = NEW.id; END;",
            SIGN_IN_SENTINEL
        );
        db.0.lock().unwrap().execute_batch(&garble).unwrap();
        rows.push(("oauth_meta read-back, new connection", finish_new_with(&db, cimd_outcome()).await, W1_START));
        let pasted = ClientRegistrationOutcome::Pasted(ClientRegistration { client_id: "pane-client-1".to_string(), client_secret: None });
        rows.push(("unexpected pasted outcome", finish_new_with(&sign_in_db(), pasted).await, W1_START));

        let db = sign_in_db();
        poison_db_lock(&db);
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let err = continue_pasted_oauth_sign_in_via(
            &db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta_with(None, false),
            "pane-client-1".to_string(),
            None,
            Some(reqwest::Client::new()),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        rows.push(("lock, pasted client id", err, W1_START));

        {
            let _failing = KeychainGuard::set_with(Box::new(FailingStoreKeychain));
            let db = sign_in_db();
            rows.push(("keychain save", run_sign_in(&db, &good_token, false).await.unwrap_err(), LINE6_SAVE));
            assert_eq!(secrets_count(&db), 0, "nothing was saved");
        }

        let wrong: Vec<String> = rows
            .iter()
            .filter(|(_, e, expected)| {
                let shown = e.user_message("Riverside");
                shown != *expected || SIGN_IN_NEEDLES.iter().any(|needle| shown.contains(needle))
            })
            .map(|(label, _, _)| label.to_string())
            .collect();
        assert!(wrong.is_empty(), "these sign-in failures do not show their fixed plain line: {:?}", wrong);
    }

    /// Screen 7's pasted submit on `db`, up to the browser step, which it
    /// must never reach.
    async fn submit_pasted(db: &crate::database::DbState, client_id: &str, client_secret: Option<&str>) -> SignInError {
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        continue_pasted_oauth_sign_in_via(
            db,
            "c1",
            "Riverside",
            "https://riverside.com",
            "https://riverside.com/mcp",
            &oauth_meta_with(None, false),
            client_id.to_string(),
            client_secret.map(|s| s.to_string()),
            Some(reqwest::Client::new()),
            |_auth_url: String| async move { panic!("must never open the browser") },
            cancel_rx,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err()
    }

    /// #817 item 2 (Matt's Q9): a failed local write while saving a pasted
    /// client id shows W1 and ends that attempt, never database or keychain
    /// text.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_failed_local_write_while_saving_a_pasted_client_id_shows_w1_and_ends_the_attempt() {
        let _kc = KeychainGuard::set();
        let db = sign_in_db();
        let abort = format!(
            "CREATE TRIGGER abort_oauth_meta BEFORE UPDATE OF oauth_meta ON connections BEGIN SELECT RAISE(ABORT, 'refused {}'); END;",
            SIGN_IN_SENTINEL
        );
        db.0.lock().unwrap().execute_batch(&abort).unwrap();
        let meta_write = submit_pasted(&db, "pane-client-1", None).await;
        let keychain_write = {
            let _failing = KeychainGuard::set_with(Box::new(FailingStoreKeychain));
            submit_pasted(&sign_in_db(), "pane-client-1", Some("pasted-client-secret")).await
        };
        for (label, err) in [("oauth_meta write", meta_write), ("keychain write", keychain_write)] {
            let shown = err.user_message("Riverside");
            assert_eq!(err, SignInError::SetupFailed, "{}", label);
            assert_eq!(shown, W1_START, "{}", label);
            assert!(!err.is_retryable_client_id_rejection(), "{}: the attempt ends", label);
            assert!(!SIGN_IN_NEEDLES.iter().any(|needle| shown.contains(needle)), "{}", label);
        }
    }

    /// #817 item 2: Pane's own refusal of an empty client id or a short
    /// secret stays retryable on screen 7, and nothing is written first.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_refused_pasted_client_id_or_short_secret_stays_retryable_and_writes_nothing() {
        let _kc = KeychainGuard::set();
        for (label, client_id, client_secret, expected) in [
            ("empty client id", "   ", None, "Paste the client ID the service gave you."),
            ("short secret", "pane-client-1", Some("short"), "A secret must be at least 8 characters."),
        ] {
            let db = sign_in_db();
            let err = submit_pasted(&db, client_id, client_secret).await;
            assert_eq!(err, SignInError::ClientIdRejected(expected.to_string()), "{}", label);
            assert!(err.is_retryable_client_id_rejection(), "{}", label);
            let meta = mcp_connections::read_oauth_meta(&db.0.lock().unwrap(), "c1").unwrap();
            assert!(meta.is_none(), "{}: nothing is written before the check", label);
            assert_eq!(secrets_count(&db), 0, "{}", label);
        }
    }

    /// #817 item 15b: the log line for a failed token exchange carries a
    /// class and, for a refused exchange, only the HTTP status code, never
    /// the service's reply or a serde error that quotes it.
    #[test]
    fn the_token_exchange_log_line_carries_the_class_and_never_the_reply() {
        let body = format!(r#"{{"access_token":"{0}-AT","expires_in":"{0}-EXP"}}"#, SIGN_IN_SENTINEL);
        let parse = serde_json::from_str::<TokenResponse>(&body).unwrap_err();
        let line = token_exchange_log_line(&TokenExchangeError::Parse(parse));
        assert!(!line.contains(SIGN_IN_SENTINEL), "the log line must not carry the token response");
        assert!(line.contains("class=parse"), "{}", line);

        let line = token_exchange_log_line(&TokenExchangeError::Status(reqwest::StatusCode::BAD_REQUEST));
        assert!(line.contains("class=status") && line.contains("status=400"), "{}", line);
        assert!(!line.contains("Bad Request"), "only the status code, never its text: {}", line);
    }

    /// #817 item 4. Red on the old line: it carried the service's `error`.
    #[test]
    fn a_refused_sign_in_logs_a_class_and_not_the_services_text() {
        let line = refused_sign_in_log_line("Riverside", SIGN_IN_SENTINEL);
        assert!(line.contains("class="), "{}", line);
        assert!(!line.contains(SIGN_IN_SENTINEL), "the log line must not carry the service's text: {}", line);
    }

    /// #782 item 10. Red on the old line: it carried the reply's `iss` and
    /// the pinned issuer, both text a service chose. Also checks the sign-in
    /// code itself logs through the function and no longer formats them in
    /// place. Mutation: put `got {}, expected {}` back at the call site, or
    /// print `got` in the line, this reddens.
    #[test]
    fn an_issuer_mismatch_logs_a_class_and_not_the_services_text() {
        let line = issuer_mismatch_log_line("Riverside", SIGN_IN_SENTINEL, "https://expected-issuer.example");
        assert!(line.contains("class=issuer_mismatch"), "{}", line);
        assert!(!line.contains(SIGN_IN_SENTINEL), "the log line must not carry the reply's iss: {}", line);
        assert!(!line.contains("expected-issuer.example"), "the log line must not carry the pinned issuer: {}", line);

        let src = include_str!("mcp_oauth.rs");
        let start = src.find("fn run_authorization_code_sign_in").expect("the sign-in function");
        let end = start + src[start..].find("let Some(code) = callback.code").expect("the code check");
        let body = &src[start..end];
        assert!(body.contains("issuer_mismatch_log_line("), "the sign-in must log the mismatch through the function");
        assert!(!body.contains("got {}"), "the sign-in must not format the reply's iss itself");
    }
}

// ─── Disconnect tests (build PR 3 piece 6, #553) ──────────────────────────
//
// `open_guarded_connection` is `https`-only with no test bypass for scheme
// (unlike `net_guard::resolve_and_pin`'s own `#[cfg(test)]` loopback-host
// bypass, which only waives the SSRF blocklist, not the scheme check) —
// mockito has no TLS server in this crate's dependency set, so a real
// network round trip through `revoke_tokens_best_effort`'s OWN guarded-
// client-building step can't be driven against a mock HTTP response body.
// Same carve-out every other mechanism function in this module already
// uses: `revoke_token_via` (the injected-client mechanism) is exercised
// directly against mockito's plain-HTTP server below; `revoke_tokens_
// best_effort` (the production wrapper that builds the guarded client)
// is exercised end to end through `connection_delete_impl`
// (`mcp_connections.rs`) against a pinned `https://127.0.0.1:1/revoke`
// address — `net_guard::resolve_and_pin`'s test bypass lets the loopback
// host itself through, so the connection attempt proceeds to a real TCP
// connect against a port nothing listens on, failing fast with a genuine
// network error — proving the "best effort, never blocks" property for a
// REAL failure reached through the real production path, not a
// hand-waved one.
#[cfg(test)]
mod disconnect_tests {
    use super::*;
    use crate::ai::mcp_transport::PinnedOAuthEndpoints;

    fn endpoints_with(revocation: Option<&str>, token: &str) -> PinnedOAuthEndpoints {
        PinnedOAuthEndpoints {
            issuer: "https://riverside.com".to_string(),
            authorization_endpoint: "https://riverside.com/authorize".to_string(),
            token_endpoint: token.to_string(),
            registration_endpoint: None,
            revocation_endpoint: revocation.map(|s| s.to_string()),
        }
    }

    // ── revocation_target_endpoint (§41.3's pinned-endpoint fallback) ────

    #[test]
    fn revocation_target_endpoint_prefers_the_dedicated_revocation_endpoint_when_pinned() {
        let endpoints = endpoints_with(Some("https://riverside.com/revoke"), "https://riverside.com/token");
        assert_eq!(revocation_target_endpoint(&endpoints), "https://riverside.com/revoke");
    }

    #[test]
    fn revocation_target_endpoint_falls_back_to_the_pinned_token_endpoint_when_the_as_metadata_named_none() {
        let endpoints = endpoints_with(None, "https://riverside.com/token");
        assert_eq!(
            revocation_target_endpoint(&endpoints), "https://riverside.com/token",
            "§41.3: the pinned token endpoint, not a third, freshly-derived address"
        );
    }

    // ── revoke_token_via (the injected-client mechanism) ──────────────────

    #[tokio::test]
    async fn revoke_token_via_succeeds_against_a_2xx_response_and_sends_rfc7009s_exact_shape() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/revoke")
            .match_body(mockito::Matcher::AllOf(vec![
                mockito::Matcher::UrlEncoded("token".into(), "refresh-tok-1".into()),
                mockito::Matcher::UrlEncoded("token_type_hint".into(), "refresh_token".into()),
                mockito::Matcher::UrlEncoded("client_id".into(), "pane-client-1".into()),
            ]))
            .with_status(200)
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let ok = revoke_token_via(client, &format!("{}/revoke", server.url()), "refresh-tok-1", "refresh_token", "pane-client-1", None).await;

        assert!(ok, "a 2xx response must report success");
        assert!(mock.matched_async().await, "the revocation request must carry RFC 7009's exact shape (token/token_type_hint/client_id)");
    }

    #[tokio::test]
    async fn revoke_token_via_returns_false_on_a_non_2xx_response_never_panicking() {
        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/revoke").with_status(400).expect(1).create_async().await;

        let client = reqwest::Client::new();
        let ok = revoke_token_via(client, &format!("{}/revoke", server.url()), "refresh-tok-1", "refresh_token", "pane-client-1", None).await;

        assert!(!ok, "ruling 16: a non-2xx revocation response is a failure to REPORT, not an error to propagate");
        assert!(mock.matched_async().await, "the request must still have reached the one pinned endpoint exactly once");
    }

    #[tokio::test]
    async fn revoke_token_via_returns_false_when_the_request_itself_fails() {
        // Port 1: nothing listens there, so this fails at the TCP connect
        // step, before any HTTP response — the same class of failure a
        // real timeout or an unreachable revocation endpoint produces.
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(2)).build().unwrap();
        let ok = revoke_token_via(client, "http://127.0.0.1:1/revoke", "refresh-tok-1", "refresh_token", "pane-client-1", None).await;

        assert!(!ok, "a connection failure (the same class as a timeout) must report false, never panic or propagate an error");
    }

    /// Build PR 3 piece 6 finishing session (#553, 2026-12-02): a DIFFERENT
    /// non-2xx status than the 400 above, WITH a response body (a real
    /// revocation endpoint can reply with an error body, e.g. an RFC
    /// 6749 §5.2 `{"error":"..."}` JSON) — proving the body's presence/
    /// content never changes the ruling-16 outcome, only the status code
    /// does.
    #[tokio::test]
    async fn revoke_token_via_returns_false_on_a_503_response_with_a_body_still_never_panicking() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/revoke")
            .with_status(503)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"error": "temporarily_unavailable"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let ok = revoke_token_via(client, &format!("{}/revoke", server.url()), "refresh-tok-1", "refresh_token", "pane-client-1", None).await;

        assert!(!ok, "ruling 16: a 503 (with a real error body) is still a failure to REPORT, not an error to propagate");
        assert!(mock.matched_async().await, "the request must still have reached the endpoint exactly once");
    }

    /// Build PR 3 piece 6 finishing session (#553, 2026-12-02): a genuine
    /// TIMEOUT — distinct from `..._returns_false_when_the_request_itself_
    /// fails` above, which is an IMMEDIATE connection refusal (port 1),
    /// never a timeout. `revoke_token_via` only awaits `.send()`, which
    /// resolves once the response STATUS LINE/headers arrive — mockito's
    /// own `with_chunked_body` callback runs AFTER headers are already
    /// sent (confirmed experimentally: a 3-second sleep there still let
    /// `.send()` resolve near-instantly), so it cannot produce a real
    /// client-side timeout for this exact call shape. A bare `TcpListener`
    /// that accepts the connection and then writes NOTHING — not even a
    /// status line — until after the client's own timeout has already
    /// elapsed is what actually reproduces `reqwest::Error::is_timeout()`,
    /// the real-world cause (besides a non-2xx reply) ruling 16 names.
    #[tokio::test]
    async fn revoke_token_via_returns_false_on_a_timeout_never_panicking() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                // Hold the connection open, writing nothing at all, well
                // past the client's configured timeout below.
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                drop(stream);
            }
        });

        let client = reqwest::Client::builder().timeout(std::time::Duration::from_millis(100)).build().unwrap();
        let ok = revoke_token_via(client, &format!("http://{}/revoke", addr), "refresh-tok-1", "refresh_token", "pane-client-1", None).await;

        assert!(!ok, "a timeout must report false, never panic or propagate an error");
    }

    // ── revoke_tokens_best_effort (the production wrapper) ────────────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn revoke_tokens_best_effort_is_a_fast_no_op_when_the_connection_has_no_pinned_oauth_meta() {
        use crate::keychain::test_support::KeychainGuard;
        let _kc = KeychainGuard::set();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (id TEXT PRIMARY KEY, name TEXT, oauth_meta TEXT);
             CREATE TABLE secrets (id TEXT PRIMARY KEY, name TEXT, kind TEXT, connection_id TEXT, bound_origin TEXT,
                 created_at TEXT, updated_at TEXT, last_used_at TEXT);
             CREATE TABLE connection_usage_log (id INTEGER PRIMARY KEY, connection_id TEXT, pane_name TEXT, agent_id TEXT,
                 session_id TEXT, job_id TEXT, outcome TEXT, created_at TEXT);",
        )
        .unwrap();
        conn.execute("INSERT INTO connections (id, name, oauth_meta) VALUES ('c1', 'GitHub', NULL)", []).unwrap();
        let db = crate::database::DbState::new(conn);

        // No network mock registered at all — if this reached for the
        // network it would hang/fail against nothing, not merely assert
        // wrong; a short timeout proves it returns well before that could
        // happen.
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(2), revoke_tokens_best_effort(&db, "c1", "GitHub")).await;
        assert!(outcome.is_ok(), "a connection with no pinned oauth_meta must return immediately, with no network attempt at all");
    }
}

// ─── Refresh (build PR 3 piece 5, #553) ───────────────────────────────────
#[cfg(test)]
mod refresh_tests {
    use super::*;
    use crate::ai::mcp_transport::PinnedOAuthEndpoints;
    use crate::database::DbState;
    use crate::keychain::test_support::KeychainGuard;
    use crate::keychain::KeychainProvider;
    use crate::secrets::TokenExpiry;
    use rusqlite::Connection;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    // ── Shared fixtures ───────────────────────────────────────

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, kind TEXT NOT NULL,
                url TEXT NOT NULL, origin TEXT NOT NULL, auth_type TEXT NOT NULL,
                api_key_header TEXT, api_key_scheme TEXT, oauth_meta TEXT,
                enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL,
                jobs_may_act INTEGER NOT NULL DEFAULT 0, protocol_version TEXT, last_error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name), UNIQUE(slug)
            );
            CREATE TABLE secrets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                connection_id TEXT REFERENCES connections(id), bound_origin TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name)
            );
            CREATE TABLE connection_usage_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, pane_name TEXT NOT NULL,
                agent_id TEXT, session_id TEXT, job_id TEXT, outcome TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );",
        )
        .unwrap();
        conn
    }

    fn insert_connection(conn: &Connection, id: &str, name: &str, origin: &str) {
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES (?1, ?2, ?2, 'mcp_http', ?3, ?3, 'oauth', 'connected', datetime('now'), datetime('now'))",
            rusqlite::params![id, name, origin],
        )
        .unwrap();
    }

    fn oauth_meta_with_token_endpoint(token_endpoint: &str) -> OAuthMeta {
        OAuthMeta {
            endpoints: PinnedOAuthEndpoints {
                issuer: "https://riverside.com".to_string(),
                authorization_endpoint: "https://riverside.com/authorize".to_string(),
                token_endpoint: token_endpoint.to_string(),
                registration_endpoint: None,
                revocation_endpoint: None,
            },
            client_id: Some("pane-client-1".to_string()),
            scopes: vec!["mcp:read".to_string()],
            cimd_supported: false,
        }
    }

    fn make_mock_app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_notification::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with notification plugin must build")
    }

    fn full_schema_db() -> DbState {
        let conn = rusqlite::Connection::open_in_memory().expect("in-memory db");
        crate::migrations::run_migrations(&conn).expect("fresh-install migrations should succeed");
        DbState::new(conn)
    }

    fn insert_full_schema_connection(db: &DbState, id: &str, name: &str, origin: &str) {
        let conn = db.0.lock().unwrap();
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES (?1, ?2, ?2, 'mcp_http', ?3, ?3, 'oauth', 'connected', datetime('now'), datetime('now'))",
            rusqlite::params![id, name, origin],
        )
        .unwrap();
    }

    /// A `KeychainProvider` that succeeds its first N `store_password`
    /// calls, then fails every call after — lets a test simulate ruling
    /// 5's "a crash loses a rotated refresh token" at the exact moment a
    /// SECOND write (a refresh, after a seeding first write) happens,
    /// without needing to know any real keychain account string (which
    /// would require exposing one outside `secrets.rs`).
    struct CrashingKeychain {
        store: std::sync::Mutex<std::collections::HashMap<String, String>>,
        store_calls: std::sync::Mutex<u32>,
        fail_from_call: u32,
    }

    impl CrashingKeychain {
        fn new(fail_from_call: u32) -> Self {
            Self { store: std::sync::Mutex::new(std::collections::HashMap::new()), store_calls: std::sync::Mutex::new(0), fail_from_call }
        }
    }

    impl KeychainProvider for CrashingKeychain {
        fn store_password(&self, account: &str, password: &str) -> Result<(), String> {
            let mut calls = self.store_calls.lock().unwrap();
            *calls += 1;
            if *calls >= self.fail_from_call {
                return Err("simulated keychain crash mid-refresh".to_string());
            }
            self.store.lock().unwrap().insert(account.to_string(), password.to_string());
            Ok(())
        }
        fn get_password(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.store.lock().unwrap().get(account).cloned())
        }
        fn delete_password(&self, account: &str) -> Result<(), String> {
            self.store.lock().unwrap().remove(account);
            Ok(())
        }
    }

    // ── The real path: refresh against a mock token endpoint ───────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_succeeds_rotates_both_tokens_and_stays_one_row_ruling_5() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-2", "refresh_token": "refresh-tok-2", "expires_in": 3600}).to_string())
            .expect(1)
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let before = chrono::Utc::now();
        let fresh = pinned.clone();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(fresh) },
        )
        .await;

        assert_eq!(result, Ok(RefreshOutcome::Refreshed));
        assert!(mock.matched_async().await, "exactly one token request must have been made");

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "ruling 5: a refresh replaces the blob in one write — never a second row");

        let blob = crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().expect("a blob must exist");
        assert_eq!(blob.access_token, Some("access-tok-2".to_string()), "the OLD access token must not survive the replacement");
        assert_eq!(blob.refresh_token, Some("refresh-tok-2".to_string()), "a rotated refresh token must be adopted");
        match blob.expiry {
            TokenExpiry::At(date) => {
                let parsed = chrono::DateTime::parse_from_rfc3339(&date).unwrap().with_timezone(&chrono::Utc);
                assert!(parsed > before + chrono::Duration::seconds(3500) && parsed < before + chrono::Duration::seconds(3700));
            }
            other => panic!("expected a stated expiry, got {:?}", other),
        }
    }

    /// §41.5's "on a 401" trigger calls the exact SAME mechanism as the
    /// "before expiry" trigger — there is only one refresh mechanism, not
    /// two. Modelled here by a connection whose stored expiry is
    /// `Unknown` (the one case nothing proactive catches — see
    /// `access_token_needs_proactive_refresh`), refreshed successfully,
    /// and proving a service that does NOT rotate the refresh token
    /// (`refresh_token` absent from the response) keeps the OLD one
    /// rather than dropping it.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_is_the_mechanism_a_reactive_401_handler_would_call() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-stale", Some("refresh-tok-1"), TokenExpiry::Unknown)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-fresh", "expires_in": 3600}).to_string())
            .expect(1)
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let fresh = pinned.clone();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(fresh) },
        )
        .await;

        assert_eq!(result, Ok(RefreshOutcome::Refreshed));
        assert!(mock.matched_async().await);
        let blob = crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().unwrap();
        assert_eq!(blob.access_token, Some("access-tok-fresh".to_string()));
        assert_eq!(blob.refresh_token, Some("refresh-tok-1".to_string()), "no rotated refresh token was returned — the old one must be kept, not dropped");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_rejected_by_the_token_endpoint_leaves_the_old_blob_untouched() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .with_status(400)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"error": "invalid_grant"}).to_string())
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let fresh = pinned.clone();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(fresh) },
        )
        .await;

        assert!(matches!(result, Err(RefreshFailure { reason: RefreshFailureReason::Rejected, .. })));
        let blob = crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().unwrap();
        assert_eq!(blob.access_token, Some("access-tok-1".to_string()), "a rejected refresh must leave the still-in-use OLD blob untouched");
    }

    // ── Single-flight ─────────────────────────────────────────

    /// Three concurrent callers refreshing the SAME connection must
    /// produce exactly ONE real token request between them — proven by a
    /// request count (`.expect(1)` + `matched_async()`), not inferred
    /// from the final result alone.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_single_flight_collapses_concurrent_callers_to_one_token_request() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-2", "refresh_token": "refresh-tok-2", "expires_in": 3600}).to_string())
            .expect(1)
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();

        let fresh1 = pinned.clone();
        let fresh2 = pinned.clone();
        let fresh3 = pinned.clone();

        let (r1, r2, r3) = tokio::join!(
            refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || async move {
                Ok(fresh1)
            }),
            refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || async move {
                Ok(fresh2)
            }),
            refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || async move {
                Ok(fresh3)
            }),
        );

        assert!(mock.matched_async().await, "three concurrent callers must collapse to exactly ONE real token request");
        for r in [&r1, &r2, &r3] {
            assert!(r.is_ok(), "every concurrent caller must still observe success, whether it made the request or collapsed: {:?}", r);
        }
        let refreshed_count = [&r1, &r2, &r3].iter().filter(|r| matches!(r, Ok(RefreshOutcome::Refreshed))).count();
        let collapsed_count = [&r1, &r2, &r3].iter().filter(|r| matches!(r, Ok(RefreshOutcome::AlreadyFreshFromConcurrentRefresh))).count();
        assert_eq!(refreshed_count, 1, "exactly one caller must be the one that actually refreshed");
        assert_eq!(collapsed_count, 2, "the other two must collapse onto the first one's result");

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    // ── Ruling 5: crash mid-refresh ─────────────────────────────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_ruling_5_a_crash_mid_write_leaves_needs_reauth_not_a_half_written_blob() {
        let crashing = CrashingKeychain::new(2); // call #1 (the seed) succeeds; call #2 (the refresh) fails
        let _kc = KeychainGuard::set_with(Box::new(crashing));

        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-2", "refresh_token": "refresh-tok-2", "expires_in": 3600}).to_string())
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let fresh = pinned.clone();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(fresh) },
        )
        .await;

        assert!(matches!(result, Err(RefreshFailure { reason: RefreshFailureReason::StorageFailed, .. })), "got {:?}", result);
        let failure = result.unwrap_err();

        // Ruling 5: the OLD blob must be fully intact — never half-written.
        let blob = crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().unwrap();
        assert_eq!(blob.access_token, Some("access-tok-1".to_string()), "a failed write must leave the OLD access token in place");
        assert_eq!(blob.refresh_token, Some("refresh-tok-1".to_string()));

        // The orchestration layer still applies ruling 8/15/the bell on top
        // of this failure, exactly as it would for any other reason.
        let db = DbState::new(conn);
        let app = make_mock_app();
        let handle = app.handle();
        let tool_message = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        assert_eq!(tool_message, "Riverside needs you to sign in again. Settings, Connections.");

        let (status, last_error): (String, Option<String>) =
            db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "needs_reauth", "ruling 5: a crash mid-refresh must leave the connection needs_reauth");
        assert!(last_error.is_some());
    }

    // ── Ruling 9: endpoint re-discovery and compare ─────────────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_ruling_9_a_changed_endpoint_fails_before_any_token_request() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/token").expect(0).create_async().await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let mut changed = pinned.clone();
        changed.endpoints.authorization_endpoint = "https://riverside.com/new-authorize".to_string();
        let refresh_state = OAuthRefreshState::default();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(changed) },
        )
        .await;

        assert!(matches!(result, Err(RefreshFailure { reason: RefreshFailureReason::EndpointsChanged, .. })));
        assert!(mock.matched_async().await, "zero token requests must happen when ruling 9's compare finds a mismatch");

        let db = DbState::new(conn);
        let app = make_mock_app();
        let handle = app.handle();
        apply_refresh_failure(handle, &db, "c1", "Riverside", &result.unwrap_err());
        let last_error: String = db.0.lock().unwrap().query_row("SELECT last_error FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(
            last_error,
            "Riverside's sign-in pages changed since you connected. Sign in again to confirm.",
            "ruling 15's fourth reason line, verbatim"
        );
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_ruling_9_matching_endpoints_cause_no_state_change() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let _mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-2", "expires_in": 3600}).to_string())
            .expect(1)
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let same = pinned.clone();

        let result = refresh_tokens_via(
            &conn,
            &refresh_state,
            "c1",
            "Riverside",
            "https://riverside.com",
            &pinned,
            "pane-client-1",
            reqwest::Client::new(),
            move || async move { Ok(same) },
        )
        .await;

        assert_eq!(result, Ok(RefreshOutcome::Refreshed), "identical endpoints must not block the refresh");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_tokens_via_ruling_9_recheck_is_capped_at_once_per_launch_per_connection() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "a", "refresh_token": "refresh-tok-1", "expires_in": 3600}).to_string())
            .expect(2)
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let discover_calls = Arc::new(AtomicUsize::new(0));

        {
            let discover_calls = discover_calls.clone();
            let fresh = pinned.clone();
            let result = refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || {
                discover_calls.fetch_add(1, Ordering::SeqCst);
                async move { Ok(fresh) }
            })
            .await;
            assert_eq!(result, Ok(RefreshOutcome::Refreshed));
        }
        assert_eq!(discover_calls.load(Ordering::SeqCst), 1, "the first refresh this launch must run ruling 9's compare");

        {
            let discover_calls = discover_calls.clone();
            let fresh = pinned.clone();
            let result = refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || {
                discover_calls.fetch_add(1, Ordering::SeqCst);
                async move { Ok(fresh) }
            })
            .await;
            assert_eq!(result, Ok(RefreshOutcome::Refreshed));
        }
        assert_eq!(discover_calls.load(Ordering::SeqCst), 1, "a second refresh in the SAME launch must not re-discover — the cap holds");
        assert!(mock.matched_async().await, "both refreshes must still reach the token endpoint even though the second skips ruling 9's compare");
    }

    // ── Ruling 6: refresh never writes to connection_usage_log ──────────

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_never_writes_a_connection_usage_log_row_success_or_failure() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated)
            .unwrap();

        let mut server = mockito::Server::new_async().await;
        let _ok_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "access-tok-2", "expires_in": 3600}).to_string())
            .create_async()
            .await;

        let pinned = oauth_meta_with_token_endpoint(&format!("{}/token", server.url()));
        let refresh_state = OAuthRefreshState::default();
        let fresh = pinned.clone();
        refresh_tokens_via(&conn, &refresh_state, "c1", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || async move {
            Ok(fresh)
        })
        .await
        .unwrap();

        // A second connection whose refresh FAILS, to prove the failure
        // path doesn't log either.
        insert_connection(&conn, "c2", "Acme", "https://acme.example.com");
        crate::secrets::store_oauth_tokens(&conn, "c2", "Acme", "https://acme.example.com", "access-tok-a", Some("refresh-tok-a"), TokenExpiry::NotStated).unwrap();
        let mut bad_server = mockito::Server::new_async().await;
        let _bad_mock = bad_server.mock("POST", "/token").with_status(400).create_async().await;
        let bad_pinned = oauth_meta_with_token_endpoint(&format!("{}/token", bad_server.url()));
        let bad_fresh = bad_pinned.clone();
        let _ = refresh_tokens_via(&conn, &refresh_state, "c2", "Acme", "https://acme.example.com", &bad_pinned, "pane-client-1", reqwest::Client::new(), move || async move {
            Ok(bad_fresh)
        })
        .await;

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "ruling 6: refresh (success or failure) must never write to connection_usage_log");
    }

    // ── The proactive ("before expiry") decision function ─────────────

    #[test]
    fn access_token_needs_proactive_refresh_true_when_imminent_or_already_passed() {
        let now = chrono::Utc::now();
        let imminent = TokenExpiry::At((now + chrono::Duration::seconds(30)).to_rfc3339());
        let already_past = TokenExpiry::At((now - chrono::Duration::seconds(5)).to_rfc3339());
        let distant = TokenExpiry::At((now + chrono::Duration::hours(2)).to_rfc3339());

        assert!(access_token_needs_proactive_refresh(&imminent, now), "within the margin before expiry must trigger a proactive refresh");
        assert!(access_token_needs_proactive_refresh(&already_past, now), "an already-passed expiry must trigger one");
        assert!(!access_token_needs_proactive_refresh(&distant, now), "a distant expiry must not trigger one");
    }

    #[test]
    fn access_token_needs_proactive_refresh_is_false_for_not_stated_and_unknown() {
        let now = chrono::Utc::now();
        assert!(!access_token_needs_proactive_refresh(&TokenExpiry::NotStated, now));
        assert!(!access_token_needs_proactive_refresh(&TokenExpiry::Unknown, now));
    }

    // ── apply_refresh_failure: ruling 8, ruling 15's lines 1/2, the §41.5 string, the bell ──

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn apply_refresh_failure_generic_rejection_uses_ruling_15s_second_line_and_raises_exactly_one_notification_across_repeats() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        insert_full_schema_connection(&db, "c1", "Riverside", "https://riverside.com");
        let app = make_mock_app();
        let handle = app.handle();

        let failure = RefreshFailure::rejected("the token endpoint responded 400 Bad Request");
        let msg1 = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        assert_eq!(msg1, "Riverside needs you to sign in again. Settings, Connections.", "§41.5's exact tool-call string");

        // Repeated failures (the "no retry loop" case) must not spam a
        // second notification, and must keep returning the same string.
        let msg2 = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        let msg3 = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        assert_eq!(msg2, msg1);
        assert_eq!(msg3, msg1);

        let (status, last_error): (String, Option<String>) =
            db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "needs_reauth", "ruling 8: one needs_reauth status");
        assert_eq!(last_error.unwrap(), "Riverside stopped accepting your sign-in.", "ruling 15's second reason line");

        let notif_count: i64 =
            db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM notifications WHERE type = 'connection_needs_reauth'", [], |r| r.get(0)).unwrap();
        assert_eq!(notif_count, 1, "three consecutive refresh failures must raise exactly one bell notification — no retry-loop spam");

        let usage_count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!(usage_count, 0, "ruling 6: a refresh failure is never logged to connection_usage_log");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn apply_refresh_failure_uses_ruling_15s_first_line_when_a_known_expiry_has_already_passed() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        insert_full_schema_connection(&db, "c1", "Riverside", "https://riverside.com");
        {
            let conn = db.0.lock().unwrap();
            crate::secrets::store_oauth_tokens(
                &conn,
                "c1",
                "Riverside",
                "https://riverside.com",
                "access-tok-1",
                Some("refresh-tok-1"),
                TokenExpiry::At("2026-11-30T12:00:00Z".to_string()),
            )
            .unwrap();
        }
        let app = make_mock_app();
        let handle = app.handle();

        let failure = RefreshFailure::rejected("the token endpoint responded 400 Bad Request");
        apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);

        let last_error: String = db.0.lock().unwrap().query_row("SELECT last_error FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(last_error, "Your sign-in ended on Nov 30, 2026.", "ruling 15's first reason line, with ruling 10's date format");
    }

    /// Build PR 3 piece 6 (#553, Matt, 2026-12-02): the sixth ruling-15
    /// line, authorized in this piece's own session. Red-first: before
    /// this piece's `apply_refresh_failure` change, a `StorageFailed`
    /// failure fell into the SAME match arm as `Rejected` and produced
    /// ruling 15's second, generic line ("Riverside stopped accepting
    /// your sign-in") — this assertion failed against that code with
    /// exactly that string. `StorageFailed` must now produce the NEW
    /// sixth line, and must NEVER produce the second line again (the
    /// second assertion is the regression guard for that).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn apply_refresh_failure_storage_failed_uses_the_new_sixth_line_not_the_second_line() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        insert_full_schema_connection(&db, "c1", "Riverside", "https://riverside.com");
        let app = make_mock_app();
        let handle = app.handle();

        let failure = RefreshFailure::storage_failed("simulated keychain crash mid-refresh");
        let msg = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        assert_eq!(msg, "Riverside needs you to sign in again. Settings, Connections.", "§41.5's exact tool-call string is unchanged by which reason caused it");

        let last_error: String = db.0.lock().unwrap().query_row("SELECT last_error FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(
            last_error, "Riverside accepted your sign-in, but Pane couldn't save it to your system keychain. Sign in again.",
            "the new sixth ruling-15 line, honest that Pane's OWN storage failed — not the service, and platform-neutral per ruling 16's wording"
        );
        assert_ne!(
            last_error, "Riverside stopped accepting your sign-in.",
            "StorageFailed must no longer fall back to ruling 15's second line — that line says the SERVICE rejected the sign-in, which is false here"
        );
    }

    // ── #946: a refresh that cannot reach the service is not a rejection ──
    //
    // Every token value below is a made-up sentinel. Nothing reads a real
    // keychain (`KeychainGuard`), a real stored sign-in, or a real backup.

    const SENTINEL_ACCESS_946: &str = "sentinel-access-946";
    const SENTINEL_REFRESH_946: &str = "sentinel-refresh-946";

    /// A local address with nothing listening: bind an ephemeral port,
    /// read it, and close the listener before anything connects.
    fn closed_local_url_946(path: &str) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind an ephemeral port");
        let port = listener.local_addr().expect("read the port").port();
        drop(listener);
        format!("http://127.0.0.1:{}{}", port, path)
    }

    /// A signed-in connection on the full schema, its token endpoint and
    /// own address pinned as given, with a sentinel token pair stored.
    fn seed_signed_in_connection_946(db: &DbState, url: &str, token_endpoint: &str) {
        let conn = db.0.lock().unwrap();
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES ('c1', 'Riverside', 'Riverside', 'mcp_http', ?1, ?1, 'oauth', 'connected', datetime('now'), datetime('now'))",
            rusqlite::params![url],
        )
        .unwrap();
        crate::ai::mcp_connections::write_oauth_meta(&conn, "c1", &oauth_meta_with_token_endpoint(token_endpoint)).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", url, SENTINEL_ACCESS_946, Some(SENTINEL_REFRESH_946), TokenExpiry::NotStated).unwrap();
    }

    async fn exchange_once_946(client: reqwest::Client, url: &str) -> Result<RefreshResponse, RefreshExchangeError> {
        exchange_refresh_token(client, url, "pane-client-1", None, SENTINEL_REFRESH_946).await
    }

    /// Test 1. The token endpoint's answer is classified by the HTTP
    /// status number and the `reqwest` error kind only. Red on the old
    /// code: every failure was one `Rejected` string.
    #[tokio::test]
    async fn exchange_refresh_token_classifies_by_status_number_and_error_kind_946() {
        let mut server = mockito::Server::new_async().await;
        for status in [400_usize, 401, 403, 404, 500, 503, 429, 408] {
            server.mock("POST", format!("/t{}", status).as_str()).with_status(status).with_body("sentinel reply text").create_async().await;
        }
        server
            .mock("POST", "/garbage")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body("not json at all")
            .create_async()
            .await;

        for status in [400, 401, 403, 404] {
            let r = exchange_once_946(reqwest::Client::new(), &format!("{}/t{}", server.url(), status)).await;
            assert!(matches!(r, Err(RefreshExchangeError::Rejected(_))), "HTTP {} must be a rejection, got {:?}", status, r.err());
        }
        for status in [500, 503, 429, 408] {
            let r = exchange_once_946(reqwest::Client::new(), &format!("{}/t{}", server.url(), status)).await;
            assert!(matches!(r, Err(RefreshExchangeError::NotReached(_))), "HTTP {} must be not reached, got {:?}", status, r.err());
        }

        let r = exchange_once_946(reqwest::Client::new(), &format!("{}/garbage", server.url())).await;
        assert!(matches!(r, Err(RefreshExchangeError::Rejected(_))), "an unreadable 2xx reply must stay a rejection, got {:?}", r.err());

        let r = exchange_once_946(reqwest::Client::new(), &closed_local_url_946("/token")).await;
        assert!(matches!(r, Err(RefreshExchangeError::NotReached("transport_connect"))), "a refused connect must be not reached, got {:?}", r.err());

        // A TLS failure: https to a server that only speaks plain http.
        let r = exchange_once_946(reqwest::Client::new(), &format!("https://{}/t400", server.host_with_port())).await;
        assert!(matches!(r, Err(RefreshExchangeError::NotReached("transport_connect"))), "a failed TLS handshake must be not reached, got {:?}", r.err());

        // A timeout before any answer: the listener accepts the connection
        // (the kernel completes it) but never replies.
        let silent = std::net::TcpListener::bind("127.0.0.1:0").expect("bind a silent listener");
        let silent_url = format!("http://{}/token", silent.local_addr().unwrap());
        let quick = || reqwest::Client::builder().timeout(std::time::Duration::from_millis(200)).build().unwrap();
        let r = exchange_once_946(quick(), &silent_url).await;
        assert!(matches!(r, Err(RefreshExchangeError::NotReached("transport_timeout"))), "a timeout before any answer must be not reached, got {:?}", r.err());
        drop(silent);

        // A timeout while the reply's body is still arriving.
        server
            .mock("POST", "/slow")
            .with_status(200)
            .with_chunked_body(|w| {
                std::thread::sleep(std::time::Duration::from_millis(800));
                std::io::Write::write_all(w, b"{}")
            })
            .create_async()
            .await;
        let r = exchange_once_946(quick(), &format!("{}/slow", server.url())).await;
        assert!(matches!(r, Err(RefreshExchangeError::NotReached("transport_timeout"))), "a timeout mid-reply must be not reached, got {:?}", r.err());
    }

    /// #1264: the detail is logged, so it carries no address and nothing the
    /// service sent. Two causes: a send that fails after the connection opened
    /// (not a failed connect and not a timeout), and a reply of the wrong
    /// shape, whose parse error quotes the value it found.
    #[tokio::test]
    async fn a_refresh_failure_detail_carries_no_address_1264() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind a listener");
        let url = format!("http://{}/token-1264", listener.local_addr().unwrap());
        let hang_up = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("one request");
            let _ = std::io::Read::read(&mut stream, &mut [0u8; 1024]);
        });
        let mut server = mockito::Server::new_async().await;
        server.mock("POST", "/quoted").with_status(200).with_body(format!("\"{}\"", SENTINEL_ACCESS_946)).create_async().await;

        for (url, starts_with) in [(url, "the refresh request failed"), (format!("{}/quoted", server.url()), "couldn't parse the refresh response")] {
            match exchange_once_946(reqwest::Client::new(), &url).await {
                Err(RefreshExchangeError::Rejected(detail)) => {
                    assert!(detail.starts_with(starts_with), "{}", detail);
                    for private in ["http", "127.0.0.1", "token-1264", SENTINEL_ACCESS_946] {
                        assert!(!detail.contains(private), "the detail must not carry {:?}: {}", private, detail);
                    }
                }
                other => panic!("a failed send and an unreadable reply are rejections, got {:?}", other.err()),
            }
        }
        hang_up.join().unwrap();
    }

    /// Test 2. The issue's own case: the token endpoint's name cannot be
    /// looked up (`.invalid` never resolves), through the production
    /// guard with no client override. Red on the old code: `Rejected`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_for_dispatch_with_an_unresolvable_token_endpoint_is_not_reached_946() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        seed_signed_in_connection_946(&db, "https://pane-946.invalid/mcp", "https://pane-946.invalid/token");
        let refresh_state = OAuthRefreshState::default();

        let result = refresh_tokens_for_dispatch_via(&db, &refresh_state, "c1", "Riverside", None).await;

        match result {
            Err(RefreshFailure { reason: RefreshFailureReason::NotReached, .. }) => {}
            other => panic!("a failed lookup of the token endpoint must be NotReached, got {:?}", other),
        }
        let conn = db.0.lock().unwrap();
        let blob = crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().unwrap();
        assert_eq!(blob.access_token.as_deref(), Some(SENTINEL_ACCESS_946), "nothing is stored");
        assert_eq!(blob.refresh_token.as_deref(), Some(SENTINEL_REFRESH_946), "nothing is stored");
    }

    /// Test 3. A token endpoint on a blocked address is still refused by
    /// the guard, and that refusal stays a rejection (fail closed).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn refresh_for_dispatch_with_a_blocked_token_endpoint_stays_rejected_946() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        seed_signed_in_connection_946(&db, "https://127.0.0.2/mcp", "https://127.0.0.2/token");
        let refresh_state = OAuthRefreshState::default();

        let result = refresh_tokens_for_dispatch_via(&db, &refresh_state, "c1", "Riverside", None).await;

        match result {
            Err(RefreshFailure { reason: RefreshFailureReason::Rejected, .. }) => {}
            other => panic!("a refused address must stay Rejected, got {:?}", other),
        }
    }

    /// Test 4. `apply_refresh_failure` with `NotReached` writes nothing:
    /// status and stored reason unchanged, no bell, no usage row, and the
    /// existing "couldn't reach" line comes back. Red on the old code.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn apply_refresh_failure_not_reached_writes_nothing_and_raises_no_bell_946() {
        let _kc = KeychainGuard::set();
        let db = full_schema_db();
        insert_full_schema_connection(&db, "c1", "Riverside", "https://riverside.com");
        db.0.lock().unwrap().execute("UPDATE connections SET last_error = 'an earlier reason' WHERE id = 'c1'", []).unwrap();
        let app = make_mock_app();
        let handle = app.handle();

        let failure = RefreshFailure::not_reached("transport_connect");
        let msg = apply_refresh_failure(handle, &db, "c1", "Riverside", &failure);
        assert_eq!(msg, "Pane couldn't reach this address.");

        let (status, last_error): (String, Option<String>) =
            db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "connected", "a refresh that did not reach the service leaves the connection signed in");
        assert_eq!(last_error.as_deref(), Some("an earlier reason"), "the stored reason is unchanged");
        let notif_count: i64 =
            db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM notifications WHERE type = 'connection_needs_reauth'", [], |r| r.get(0)).unwrap();
        assert_eq!(notif_count, 0, "no bell");
        let usage_count: i64 = db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!(usage_count, 0);
    }

    /// Test 9. The log line for a refresh that did not reach the service
    /// carries the class label only: no address, no port, no connection
    /// id, no `reqwest` text, no token. The failure comes from a real
    /// refused connect through `refresh_tokens_via`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn the_not_reached_refresh_log_line_carries_the_class_only_946() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1-id-946", "Riverside", "https://riverside.com");
        crate::secrets::store_oauth_tokens(&conn, "c1-id-946", "Riverside", "https://riverside.com", SENTINEL_ACCESS_946, Some(SENTINEL_REFRESH_946), TokenExpiry::NotStated)
            .unwrap();
        let token_url = closed_local_url_946("/token");
        let pinned = oauth_meta_with_token_endpoint(&token_url);
        let fresh = pinned.clone();
        let refresh_state = OAuthRefreshState::default();

        let failure = refresh_tokens_via(&conn, &refresh_state, "c1-id-946", "Riverside", "https://riverside.com", &pinned, "pane-client-1", reqwest::Client::new(), move || async move {
            Ok(fresh)
        })
        .await
        .unwrap_err();

        let line = refresh_not_reached_log_line("Riverside", &failure);
        assert!(line.starts_with("[OAUTH] "), "{}", line);
        assert!(line.contains("class=transport_connect"), "{}", line);
        let port = token_url.rsplit(':').next().unwrap().split('/').next().unwrap().to_string();
        for forbidden in [token_url.as_str(), "127.0.0.1", port.as_str(), "c1-id-946", "error sending request", "Connect", SENTINEL_ACCESS_946, SENTINEL_REFRESH_946] {
            assert!(!line.contains(forbidden), "the log line must not carry {:?}: {}", forbidden, line);
        }
    }
}
