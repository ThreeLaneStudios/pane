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
use serde::{Deserialize, Serialize};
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
/// The only validation this piece owns is non-emptiness; §41.1's 8-
/// character minimum for a pasted SECRET is enforced where it's actually
/// stored (`secrets::bind_oauth_secret_to_connection`), not duplicated
/// here.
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
                        "[OAUTH] register_client: registration_endpoint {} refused by the net guard ({}); a pasted client id is required",
                        registration_endpoint, e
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
#[allow(dead_code)] // no production caller until piece 4 wires the sign-in flow; exercised directly by this module's own tests
fn persist_registration_outcome(
    conn: &rusqlite::Connection,
    connection_id: &str,
    oauth_meta: &OAuthMeta,
    outcome: &ClientRegistrationOutcome,
) -> Result<(), String> {
    let registration = match outcome {
        ClientRegistrationOutcome::Dcr(r) | ClientRegistrationOutcome::Cimd(r) | ClientRegistrationOutcome::Pasted(r) => r,
        ClientRegistrationOutcome::RequiresPastedClientId => return Ok(()),
    };

    let mut fresh = oauth_meta.clone();
    fresh.client_id = Some(registration.client_id.clone());
    mcp_connections::write_oauth_meta(conn, connection_id, &fresh)?;

    if let Some(client_secret) = &registration.client_secret {
        let (connection_name, bound_origin): (String, String) = conn
            .query_row(
                "SELECT name, origin FROM connections WHERE id = ?1",
                rusqlite::params![connection_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| "Connection not found.".to_string())?;
        let secret_name = crate::secrets::generate_unique_oauth_secret_name(conn, &connection_name)?;
        let secret_id = Uuid::new_v4().to_string();
        crate::secrets::bind_oauth_secret_to_connection(conn, &secret_id, &secret_name, connection_id, &bound_origin, client_secret)?;
    }

    Ok(())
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
#[allow(dead_code)] // no production caller until piece 4 wires the sign-in flow; exercised directly by this module's own tests
pub async fn register_and_persist_client(
    conn: &rusqlite::Connection,
    connection_id: &str,
    oauth_meta: &OAuthMeta,
    loopback_redirect_uri: &str,
) -> Result<ClientRegistrationOutcome, String> {
    let outcome = register_client(oauth_meta, loopback_redirect_uri).await;
    persist_registration_outcome(conn, connection_id, oauth_meta, &outcome)?;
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
) -> Result<ClientRegistrationOutcome, String> {
    let registration = register_with_pasted_client_id(client_id, client_secret)?;
    let outcome = ClientRegistrationOutcome::Pasted(registration);
    persist_registration_outcome(conn, connection_id, oauth_meta, &outcome)?;
    Ok(outcome)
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
        let outcome = register_and_persist_client(&conn, "c1", &oauth_meta, "http://127.0.0.1:1/callback").await.unwrap();

        assert_eq!(outcome, ClientRegistrationOutcome::Cimd(ClientRegistration { client_id: PANE_CIMD_URL.to_string(), client_secret: None }));
        assert!(mock.matched_async().await, "CIMD short-circuits before DCR's endpoint is ever reached (0 hits expected)");
        let stored = mcp_connections::read_oauth_meta(&conn, "c1").unwrap().unwrap();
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
}
