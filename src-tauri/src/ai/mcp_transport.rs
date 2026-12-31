// Pane — MCP wire client, tool discovery, and label mapping (§41.5, §41.6,
// build PR 2, #553)
//
// Ruling 3 (#553, Matt, 2026-12-01): this module is where Pane's dependency
// on the official Rust MCP SDK (`rmcp`) lives. The real, authenticated
// initialize + tools/list round trip against a connection's service runs
// through `rmcp`'s `StreamableHttpClientTransport` + `Peer<RoleClient>`
// (`discover_with_rmcp` below) — session bookkeeping, JSON-RPC envelope
// handling, and tool-list pagination (`list_all_tools`) are the SDK's job,
// not hand-rolled here a second time.
//
// The one piece this module does NOT route through `rmcp`: the cheap,
// UNAUTHENTICATED capability pre-flight used by the Add-connection flow's
// "Checking what this service needs…" step (design screen 9) to decide
// whether a key is needed at all, and — if a key is rejected — whether the
// service wants an API key (screens 10/12) or OAuth sign-in (ruling 14,
// deferred to PR 3). That classification needs the raw HTTP status code and
// the `WWW-Authenticate` response header (RFC 9728's `resource_metadata`
// parameter is the one standardized signal that distinguishes "wants OAuth"
// from "wants some other kind of key"), and `rmcp` 2.2.0's client-side error
// type (`ClientInitializeError`) does not expose either — its `TransportError`
// variant carries an opaque `DynamicTransportError` (`Box<dyn Error>`), not a
// typed HTTP response. Reading one header off one unauthenticated probe
// request with a plain, net-guarded `reqwest::Client` is a cheaper and more
// honest way to get that answer than fighting the SDK's error abstraction
// for it. The SDK is still the thing that does the real, authenticated MCP
// session once Pane knows what to send.

use crate::ai::net_guard;
use rusqlite::OptionalExtension;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

// ─── Our own `StreamableHttpClient`, against Pane's pinned reqwest 0.12 ───
//
// See this module's header comment and Cargo.toml's own comment on the
// `rmcp` dependency: rmcp's bundled reqwest-backed client needs its own
// `reqwest = "0.13.2"`, a different major from Pane's pinned `reqwest =
// "0.12"`. `with_client` (rmcp's own documented "bring your own HTTP
// client" extension point — see its rustdoc example) is what this type
// uses instead, implementing the small `StreamableHttpClient` trait
// directly against Pane's existing, net-guard-pinned `reqwest::Client`.
//
// A POST may be answered three ways, and all three are read (#719):
// `application/json` (one JSON-RPC message), `text/event-stream` (a
// server-sent event stream that rmcp reads until the answer to that request
// arrives), or 202/204 with no body. A streamed reply is handed to rmcp as
// `StreamableHttpPostResponse::Sse`, read through `CappedSseBytes`, which
// refuses any one event larger than `MAX_SSE_EVENT_BYTES` (rmcp's own capped
// reader is crate-private). The client's whole-request timeout covers the
// streamed body too, so a stream that never answers is ended by it. A
// streamed reply to a notification is treated as accepted: there is no
// answer to wait for.
//
// Still not used: the standalone GET stream (`get_stream` always reports
// "not supported", and rmcp then skips it) and resuming a dropped stream
// (which rmcp would do through that same GET). A streamed reply that stops
// before its answer fails that one call.
#[derive(Clone)]
struct PaneMcpHttpClient(reqwest::Client);

impl PaneMcpHttpClient {
    /// The one POST every message goes through. `max_event_bytes` bounds a
    /// single event of a streamed reply; the JSON path is unchanged.
    fn post_with_event_cap(
        &self,
        uri: Arc<str>,
        message: rmcp::model::ClientJsonRpcMessage,
        session_id: Option<Arc<str>>,
        auth_header: Option<String>,
        custom_headers: HashMap<http::HeaderName, http::HeaderValue>,
        max_event_bytes: usize,
    ) -> impl std::future::Future<
        Output = Result<
            rmcp::transport::streamable_http_client::StreamableHttpPostResponse,
            rmcp::transport::streamable_http_client::StreamableHttpError<reqwest::Error>,
        >,
    > + Send
    + '_ {
        async move {
            use rmcp::transport::streamable_http_client::{StreamableHttpError, StreamableHttpPostResponse};

            let mut request = self
                .0
                .post(uri.as_ref())
                .header(reqwest::header::ACCEPT, "application/json, text/event-stream");
            if let Some(token) = auth_header {
                request = request.bearer_auth(token);
            }
            for (name, value) in custom_headers {
                request = request.header(name, value);
            }
            let session_was_attached = session_id.is_some();
            if let Some(sid) = session_id {
                request = request.header("Mcp-Session-Id", sid.as_ref());
            }

            let response = request
                .json(&message)
                .send()
                .await
                .map_err(StreamableHttpError::Client)?;

            let status = response.status();
            if status == reqwest::StatusCode::ACCEPTED || status == reqwest::StatusCode::NO_CONTENT {
                return Ok(StreamableHttpPostResponse::Accepted);
            }
            if status == reqwest::StatusCode::NOT_FOUND && session_was_attached {
                return Err(StreamableHttpError::SessionExpired);
            }
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())
                .unwrap_or_default();
            let content_length = response.content_length();
            let session_id_out = response
                .headers()
                .get("Mcp-Session-Id")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());

            if status.is_success()
                && content_length == Some(0)
                && !matches!(message, rmcp::model::ClientJsonRpcMessage::Request(_))
            {
                return Ok(StreamableHttpPostResponse::Accepted);
            }

            if !status.is_success() {
                // The number is the whole answer (#962): the body is never
                // read, so no service text can reach an error, and the status
                // is typed for the classifiers below.
                return Err(StreamableHttpError::HttpStatus(
                    rmcp::transport::streamable_http_client::HttpStatusError::new(status.as_u16(), None),
                ));
            }

            if is_event_stream_content_type(&content_type) {
                if !matches!(message, rmcp::model::ClientJsonRpcMessage::Request(_)) {
                    // A notification or a reply has no answer to wait for
                    // (the MCP spec says 202). A service that streams
                    // anyway is treated as having accepted it; the body is
                    // dropped unread.
                    eprintln!("[MCP-TRANSPORT] Streamed reply to a non-request message treated as accepted");
                    return Ok(StreamableHttpPostResponse::Accepted);
                }
                eprintln!(
                    "[MCP-TRANSPORT] Reading a streamed reply (text/event-stream), per-event cap {} bytes",
                    max_event_bytes
                );
                // The client's whole-request timeout (`CONNECT_TIMEOUT` in
                // production) also covers this body, so a stream that never
                // sends its answer is ended by that bound.
                // `without_url` keeps the request address out of any error
                // text that is logged or shown.
                use futures_util::{StreamExt, TryStreamExt};
                let bytes = Box::pin(response.bytes_stream().map_err(reqwest::Error::without_url));
                let stream = sse_stream::SseStream::from_bytes_stream(CappedSseBytes::new(bytes, max_event_bytes)).boxed();
                return Ok(StreamableHttpPostResponse::Sse(stream, session_id_out));
            }

            let body = response.text().await.map_err(StreamableHttpError::Client)?;
            let parsed: rmcp::model::ServerJsonRpcMessage = serde_json::from_str(&body)?;
            Ok(StreamableHttpPostResponse::Json(parsed, session_id_out))
        }
    }
}

impl rmcp::transport::streamable_http_client::StreamableHttpClient for PaneMcpHttpClient {
    type Error = reqwest::Error;

    fn post_message(
        &self,
        uri: Arc<str>,
        message: rmcp::model::ClientJsonRpcMessage,
        session_id: Option<Arc<str>>,
        auth_header: Option<String>,
        custom_headers: HashMap<http::HeaderName, http::HeaderValue>,
    ) -> impl std::future::Future<
        Output = Result<
            rmcp::transport::streamable_http_client::StreamableHttpPostResponse,
            rmcp::transport::streamable_http_client::StreamableHttpError<Self::Error>,
        >,
    > + Send
    + '_ {
        self.post_with_event_cap(uri, message, session_id, auth_header, custom_headers, MAX_SSE_EVENT_BYTES)
    }

    /// rmcp's transport calls this one, with its own configured event limit.
    /// Pane applies whichever is smaller, so its 4 MiB cap always holds.
    fn post_message_with_max_sse_event_size(
        &self,
        uri: Arc<str>,
        message: rmcp::model::ClientJsonRpcMessage,
        session_id: Option<Arc<str>>,
        auth_header: Option<String>,
        custom_headers: HashMap<http::HeaderName, http::HeaderValue>,
        max_sse_event_size: usize,
    ) -> impl std::future::Future<
        Output = Result<
            rmcp::transport::streamable_http_client::StreamableHttpPostResponse,
            rmcp::transport::streamable_http_client::StreamableHttpError<Self::Error>,
        >,
    > + Send
    + '_ {
        self.post_with_event_cap(
            uri,
            message,
            session_id,
            auth_header,
            custom_headers,
            max_sse_event_size.min(MAX_SSE_EVENT_BYTES),
        )
    }

    fn delete_session(
        &self,
        uri: Arc<str>,
        session_id: Arc<str>,
        auth_header: Option<String>,
        custom_headers: HashMap<http::HeaderName, http::HeaderValue>,
    ) -> impl std::future::Future<
        Output = Result<(), rmcp::transport::streamable_http_client::StreamableHttpError<Self::Error>>,
    > + Send
    + '_ {
        async move {
            use rmcp::transport::streamable_http_client::StreamableHttpError;

            let mut request = self.0.delete(uri.as_ref()).header("Mcp-Session-Id", session_id.as_ref());
            if let Some(token) = auth_header {
                request = request.bearer_auth(token);
            }
            for (name, value) in custom_headers {
                request = request.header(name, value);
            }
            let response = request.send().await.map_err(StreamableHttpError::Client)?;
            if response.status() == reqwest::StatusCode::METHOD_NOT_ALLOWED {
                return Ok(());
            }
            if !response.status().is_success() {
                return Err(StreamableHttpError::UnexpectedServerResponse(std::borrow::Cow::Owned(
                    format!("HTTP {}", response.status()),
                )));
            }
            Ok(())
        }
    }

    fn get_stream(
        &self,
        _uri: Arc<str>,
        _session_id: Option<Arc<str>>,
        _last_event_id: Option<String>,
        _auth_header: Option<String>,
        _custom_headers: HashMap<http::HeaderName, http::HeaderValue>,
    ) -> impl std::future::Future<
        Output = Result<
            futures_util::stream::BoxStream<'static, Result<sse_stream::Sse, sse_stream::Error>>,
            rmcp::transport::streamable_http_client::StreamableHttpError<Self::Error>,
        >,
    > + Send
    + '_ {
        // Not used (see this type's doc comment): Pane never opens the
        // standalone server-initiated stream, and so never resumes one.
        async move { Err(rmcp::transport::streamable_http_client::StreamableHttpError::ServerDoesNotSupportSse) }
    }
}

/// Pane's cap on one event of a streamed reply (Matt, #719): 4 MiB. Counts
/// the bytes of an event's lines, not their line endings, and starts again
/// at each blank line that ends an event.
const MAX_SSE_EVENT_BYTES: usize = 4 * 1024 * 1024;

/// Whether a `Content-Type` value names a server-sent event stream, matched
/// without regard to case or parameters (`text/event-stream; charset=utf-8`).
fn is_event_stream_content_type(content_type: &str) -> bool {
    content_type
        .split(';')
        .next()
        .map(|media_type| media_type.trim().eq_ignore_ascii_case("text/event-stream"))
        .unwrap_or(false)
}

/// The error a streamed reply ends with when one event is over the cap.
#[derive(Debug)]
enum CappedSseError<E> {
    Source(E),
    EventTooLarge { max_bytes: usize },
}

impl<E: std::fmt::Display> std::fmt::Display for CappedSseError<E> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CappedSseError::Source(e) => write!(f, "{}", e),
            CappedSseError::EventTooLarge { max_bytes } => write!(
                f,
                "An event in the service's streamed reply was larger than {} bytes, so Pane stopped reading it",
                max_bytes
            ),
        }
    }
}

impl<E: std::error::Error + 'static> std::error::Error for CappedSseError<E> {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            CappedSseError::Source(e) => Some(e),
            CappedSseError::EventTooLarge { .. } => None,
        }
    }
}

/// Counts the bytes of the event being received, across chunks. Line
/// endings are `\n`, `\r`, or `\r\n`; an empty line ends the event.
#[derive(Debug)]
struct SseEventSize {
    max_bytes: usize,
    event_bytes: usize,
    line_bytes: usize,
    previous_was_cr: bool,
}

impl SseEventSize {
    fn new(max_bytes: usize) -> Self {
        Self { max_bytes, event_bytes: 0, line_bytes: 0, previous_was_cr: false }
    }

    /// `false` once the event being received is over the cap.
    fn observe(&mut self, chunk: &[u8]) -> bool {
        for &byte in chunk {
            if self.previous_was_cr {
                self.previous_was_cr = false;
                if byte == b'\n' {
                    continue;
                }
            }
            match byte {
                b'\r' | b'\n' => {
                    if self.line_bytes == 0 {
                        self.event_bytes = 0;
                    }
                    self.line_bytes = 0;
                    self.previous_was_cr = byte == b'\r';
                }
                _ => {
                    self.line_bytes = self.line_bytes.saturating_add(1);
                    self.event_bytes = self.event_bytes.saturating_add(1);
                    if self.event_bytes > self.max_bytes {
                        return false;
                    }
                }
            }
        }
        true
    }
}

/// A streamed reply's bytes, passed through unchanged until one event is
/// over the cap; then one `EventTooLarge` error and the end of the stream.
/// A read error from the body (including the request timeout) is passed on
/// the same way.
struct CappedSseBytes<S> {
    inner: S,
    size: SseEventSize,
    finished: bool,
}

impl<S> CappedSseBytes<S> {
    fn new(inner: S, max_bytes: usize) -> Self {
        Self { inner, size: SseEventSize::new(max_bytes), finished: false }
    }
}

impl<S, D, E> futures_util::Stream for CappedSseBytes<S>
where
    S: futures_util::Stream<Item = Result<D, E>> + Unpin,
    D: AsRef<[u8]>,
    E: std::fmt::Display,
{
    type Item = Result<D, CappedSseError<E>>;

    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        use futures_util::StreamExt;
        if self.finished {
            return std::task::Poll::Ready(None);
        }
        match futures_util::ready!(self.inner.poll_next_unpin(cx)) {
            Some(Ok(chunk)) => {
                if self.size.observe(chunk.as_ref()) {
                    std::task::Poll::Ready(Some(Ok(chunk)))
                } else {
                    self.finished = true;
                    let error = CappedSseError::EventTooLarge { max_bytes: self.size.max_bytes };
                    eprintln!("[MCP-TRANSPORT] Streamed reply refused: {}", error);
                    std::task::Poll::Ready(Some(Err(error)))
                }
            }
            Some(Err(e)) => {
                self.finished = true;
                eprintln!("[MCP-TRANSPORT] Streamed reply ended with an error: {}", e);
                std::task::Poll::Ready(Some(Err(CappedSseError::Source(e))))
            }
            None => std::task::Poll::Ready(None),
        }
    }
}

/// Fixed scheme Pane sends a pasted/stored key under (ruling 4): not
/// user-editable in PR 2. Matches `connections.api_key_scheme`'s DDL
/// default from PR 1's migration — this constant is the single place PR 2
/// writes that header, so a future PR that DOES make the scheme editable
/// has exactly one call site to change.
pub const FIXED_AUTH_HEADER: &str = "Authorization";
pub const FIXED_AUTH_SCHEME: &str = "Bearer";

/// §41.2's cap on a discovered tool's stored description (mechanical —
/// truncate, strip control characters).
const MAX_DESCRIPTION_LEN: usize = 1024;

/// Outbound request timeout for every connection-open network call this
/// module makes (the capability probe AND the authenticated rmcp session).
/// Generous enough for a slow but real service; short enough that "Checking
/// what this service needs…" doesn't hang the dialog indefinitely.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);

// ─── Labels (§41.6) ───────────────────────────────────────────────────────

/// A tool's reads/acts/deletes label. Ordinal order is the "tighten" axis
/// (ruling: "a service hint may tighten a label and never loosens one") —
/// named here as a real total order, not three independent `if`s that
/// could individually pass a test while the ordering itself drifted (Reed's
/// scope audit §3, "Labels" row).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Label {
    Reads,
    Acts,
    Deletes,
}

impl Label {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Label::Reads => "reads",
            Label::Acts => "acts",
            Label::Deletes => "deletes",
        }
    }

    pub fn from_db_str(s: &str) -> Option<Label> {
        match s {
            "reads" => Some(Label::Reads),
            "acts" => Some(Label::Acts),
            "deletes" => Some(Label::Deletes),
            _ => None,
        }
    }
}

/// §41.6's hint mapping, applied once per tool at first sight (and re-applied
/// on every refresh to compute what the SERVICE currently hints, before
/// `tighten` decides whether that hint actually changes the stored label):
/// `readOnlyHint: true` → reads; explicit `destructiveHint: true` → deletes;
/// anything else → acts. Takes the two raw optional booleans straight off
/// the MCP tool annotation shape (`rmcp::model::ToolAnnotations`'
/// `read_only_hint`/`destructive_hint`) rather than the SDK type itself, so
/// this function stays testable with zero SDK construction.
pub fn hint_to_label(read_only_hint: Option<bool>, destructive_hint: Option<bool>) -> Label {
    if read_only_hint == Some(true) {
        Label::Reads
    } else if destructive_hint == Some(true) {
        Label::Deletes
    } else {
        Label::Acts
    }
}

/// Tighten-never-loosen (§41.6): a service hint may only move a
/// `label_source = 'service'` label UP this ordinal order, never down.
/// Callers never apply this to a `label_source = 'user'` row at all — the
/// refresh path (`mcp_connections.rs`) checks `label_source` BEFORE calling
/// this, which is what makes `label_source` double as the "frozen" flag
/// (§41.6's own reasoning — no separate frozen column needed).
pub fn tighten(current: Label, hinted: Label) -> Label {
    if hinted > current {
        hinted
    } else {
        current
    }
}

/// §41.2: truncate a discovered tool's description to 1,024 characters and
/// strip ASCII control characters (a service's own text is untrusted data,
/// not instructions — control characters have no legitimate reason to
/// render in a tool-list description).
pub fn sanitize_description(raw: &str) -> String {
    let stripped: String = raw.chars().filter(|c| !c.is_control() || *c == '\n').collect();
    stripped.chars().take(MAX_DESCRIPTION_LEN).collect()
}

// ─── Capability probe (unauthenticated, raw reqwest) ──────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum CapabilityProbe {
    /// The service answered `initialize` successfully with no credential at
    /// all — no key needed.
    NoAuthNeeded { protocol_version: Option<String> },
    /// 401/403 with no RFC 9728 OAuth signal — ruling's "needs a key" case
    /// (screens 10/11/12).
    ApiKeyRequired,
    /// 401/403 WITH an RFC 9728 `resource_metadata` signal in
    /// `WWW-Authenticate` — ruling 14's "uses sign-in" case. Nothing is
    /// saved for this outcome.
    ///
    /// `oauth_meta` (build PR 3 piece 4, #553 — Matt's ruling, deferred
    /// by piece 2 and piece 3's own numbered questions to "piece 3 or
    /// 4"): the discovery round trip (`discover_oauth_metadata`, piece 2)
    /// run eagerly the moment this signal fires, so a caller has the
    /// authorization server's pinned endpoints without a second fetch.
    /// `None` when discovery itself fails (a malformed/unreachable PRM or
    /// AS metadata document) — OAuth is still required in that case, Pane
    /// just couldn't learn how to use it yet; `classify_probe_response`
    /// (the pure, sync classifier below) always produces `None` here,
    /// since it has no client to discover with — only the async wrapper
    /// (`probe_capability_via`) ever fills this in, matching the exact
    /// pattern `Moved { location }` already uses for a field the pure
    /// classifier can't know either.
    OAuthRequired { oauth_meta: Option<OAuthMeta> },
    /// Connection refused, DNS failure, TLS failure, or any other
    /// non-timeout transport-level failure before a response arrived.
    Unreachable,
    /// The request exceeded `CONNECT_TIMEOUT` with no response at all.
    TimedOut,
    /// A 3xx redirect response (Pane never follows one — same destination-
    /// lock reasoning `net_guard`'s pinned client already uses for
    /// `web_fetch`). Carries the `Location` header when the server sent one.
    Moved { location: Option<String> },
    /// A response came back, but it isn't a well-formed MCP JSON-RPC
    /// `initialize` result — not an MCP service at this address.
    NotMcp,
}

/// §41.6's "the MCP address must start with https" + the destination-lock
/// SSRF guard (same mechanism `web_fetch` already uses, §41.3's ruling 2:
/// the net guard runs "every time Pane opens a fresh network connection to
/// the service" — BOTH call sites below (`probe_capability` and
/// `discover_with_rmcp`) call this first, independently, so a bug in one
/// path is not the only thing standing between a blocked address and the
/// other).
const ADDRESS_NOT_ALLOWED: &str = "Pane only connects to https addresses on the public internet.";

/// #1411: the one address a walkthrough run may answer itself. `example.com` is
/// reserved for documentation (RFC 2606), so it is never a real service.
#[cfg(debug_assertions)]
const TEST_STAND_IN_HOST: &str = "mcp.example.com";

/// #1411, tests only: the loopback address that answers for `raw_url`, or `None`,
/// which is every case but one. Compiled out of a release build with its caller,
/// like `ai::provider::resolve_test_base_url`.
///
/// Pure, and compares text instead of parsing: a value in any other spelling is
/// refused, so nothing a parser would normalize can widen it. All must hold:
/// - `test_mode` is exactly `1`.
/// - `base` is exactly `http://127.0.0.1:<port>`, a plain port from 1 to 65535,
///   with nothing after it.
/// - `raw_url` starts with exactly `https://mcp.example.com/`.
#[cfg(debug_assertions)]
fn test_stand_in_address(test_mode: Option<&str>, base: Option<&str>, raw_url: &str) -> Option<url::Url> {
    if test_mode != Some("1") {
        return None;
    }
    let digits = base?.strip_prefix("http://127.0.0.1:")?;
    if digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u16 = digits.parse().ok()?;
    let rest = raw_url.strip_prefix("https://")?.strip_prefix(TEST_STAND_IN_HOST)?.strip_prefix('/')?;
    url::Url::parse(&format!("http://127.0.0.1:{port}/{rest}")).ok()
}

/// #1411, tests only: the stand-in's address and a client for it, or `None` when
/// `test_stand_in_address` refuses. The client follows no redirect, uses no
/// proxy, has the guard's own timeouts, and is pinned to loopback for the
/// connection's host name as well, so a caller that keeps its own address
/// instead of the returned one still cannot leave this computer.
#[cfg(debug_assertions)]
fn test_stand_in_connection(raw_url: &str, user_agent: &str) -> Option<(url::Url, reqwest::Client)> {
    let test_mode = std::env::var("PANE_TEST_MODE").ok();
    let base = std::env::var("PANE_TEST_MCP_BASE_URL").ok();
    let url = test_stand_in_address(test_mode.as_deref(), base.as_deref(), raw_url)?;
    let loopback = std::net::SocketAddr::from(([127, 0, 0, 1], 0));
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(CONNECT_TIMEOUT)
        .user_agent(user_agent)
        .resolve(TEST_STAND_IN_HOST, loopback)
        .build()
        .ok()?;
    eprintln!("[MCP] open_guarded_connection: test run, {} is answered by the local stand-in", TEST_STAND_IN_HOST);
    Some((url, client))
}

/// The full four-step guard `web_fetch` already uses (`net_guard.rs`'s own
/// module doc comment): scheme allowlist, hostname pre-check, DNS
/// resolution + IP-class blocklist, THEN a client pinned to the exact
/// resolved addresses (`build_pinned_client`'s `resolve_to_addrs`) so the
/// address that was checked is the address Pane actually connects to — no
/// DNS-rebinding gap between the check and the connection. Ruling 2: this
/// runs every time Pane opens a fresh network connection to a service, so
/// both `probe_capability` and `discover_with_rmcp` call this independently
/// (two call sites, not one shared "already checked" flag threaded
/// between them).
// Build PR 3 piece 3: widened from module-private to `pub(crate)` so
// `mcp_oauth.rs`'s registration call (RFC 7591 DCR's POST to a service's
// own `registration_endpoint`) can reuse this SAME net-guarded,
// redirect-refusing client — the fence's own "no second HTTP client"
// line (Reed's PR 3 scope §4) applies to piece 3 too. Visibility-only
// change: the function's own body, and every existing call site
// (`probe_capability`/`discover_with_rmcp`/the discovery legs above), is
// unchanged.
pub(crate) async fn open_guarded_connection(
    raw_url: &str,
    user_agent: &str,
) -> Result<(url::Url, reqwest::Client), GuardedConnectError> {
    let parsed = net_guard::parse_and_check_scheme(raw_url).map_err(|_| GuardedConnectError::NotAllowed)?;
    if parsed.scheme() != "https" {
        return Err(GuardedConnectError::NotAllowed);
    }
    let host = parsed.host_str().ok_or(GuardedConnectError::NotAllowed)?.to_string();
    net_guard::hostname_precheck(&host).map_err(|_| GuardedConnectError::NotAllowed)?;
    // #1411: a walkthrough run's stand-in service, never in a release build.
    #[cfg(debug_assertions)]
    if let Some(stand_in) = test_stand_in_connection(raw_url, user_agent) {
        return Ok(stand_in);
    }
    let port = parsed.port_or_known_default().unwrap_or(443);
    // A failed lookup returns here, before `build_pinned_client`: no client
    // and no connection exists for a name that could not be looked up (#938).
    let addrs = net_guard::resolve_and_pin(&host, port).await.map_err(GuardedConnectError::from)?;
    let client = net_guard::build_pinned_client(&host, &addrs, user_agent, CONNECT_TIMEOUT, CONNECT_TIMEOUT)
        .map_err(|_| {
            // The builder's own text is not carried or logged (#962).
            eprintln!("[MCP] open_guarded_connection: class={}", GuardedConnectError::ClientBuild.log_class());
            GuardedConnectError::ClientBuild
        })?;
    Ok((parsed, client))
}

/// Why `open_guarded_connection` gave no client (#938). Callers match the
/// variant, never wording. `NotAllowed`: Pane refused the address (scheme,
/// host name, or a blocked IP). `LookupFailed`: the name could not be looked
/// up (offline, mistyped), so nothing was judged and no connection was made.
/// `ClientBuild`: the pinned client could not be built (no text is carried,
/// #962).
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum GuardedConnectError {
    NotAllowed,
    LookupFailed,
    ClientBuild,
}

impl From<net_guard::GuardError> for GuardedConnectError {
    fn from(e: net_guard::GuardError) -> Self {
        match e {
            net_guard::GuardError::DnsFailure => GuardedConnectError::LookupFailed,
            net_guard::GuardError::BlockedIp => GuardedConnectError::NotAllowed,
        }
    }
}

impl GuardedConnectError {
    /// A fixed label for log lines: the class only, never any text.
    pub(crate) fn log_class(&self) -> &'static str {
        match self {
            GuardedConnectError::NotAllowed => "refused_by_guard",
            GuardedConnectError::LookupFailed => "lookup_failed",
            GuardedConnectError::ClientBuild => "client_build_failed",
        }
    }

    /// The old single-string form, kept for callers whose behaviour #938
    /// leaves unchanged: the address error of `probe_capability` and the
    /// `Blocked` error of OAuth discovery for a refused address, and the
    /// token-refresh path in `mcp_oauth` (`from_guard`, for a refused address
    /// or a client-build failure only). For `ClientBuild` it is the class
    /// label, never text (#962).
    pub(crate) fn legacy_text(&self) -> String {
        match self {
            GuardedConnectError::NotAllowed | GuardedConnectError::LookupFailed => ADDRESS_NOT_ALLOWED.to_string(),
            GuardedConnectError::ClientBuild => self.log_class().to_string(),
        }
    }
}

impl From<GuardedConnectError> for ConnectError {
    fn from(e: GuardedConnectError) -> Self {
        match e {
            GuardedConnectError::LookupFailed => ConnectError::Unreachable,
            GuardedConnectError::NotAllowed => ConnectError::Other(ADDRESS_NOT_ALLOWED.to_string()),
            GuardedConnectError::ClientBuild => ConnectError::Unreachable,
        }
    }
}

/// The minimal, correctly-shaped MCP `initialize` JSON-RPC request. Real
/// `protocolVersion`/`capabilities`/`clientInfo` shape per the MCP spec —
/// this is the unauthenticated pre-flight only; the authenticated session
/// below (`discover_with_rmcp`) re-sends a real initialize through `rmcp`
/// regardless of what this probe already learned, because this probe's
/// whole point is "what does the service need," not "connect."
fn initialize_probe_body() -> serde_json::Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "pane", "version": env!("CARGO_PKG_VERSION") }
        }
    })
}

/// Reads `resource_metadata` off a `WWW-Authenticate` header value — RFC
/// 9728's standardized signal that a 401/403 wants OAuth, not a plain key.
fn www_authenticate_signals_oauth(header_value: &str) -> bool {
    header_value.to_lowercase().contains("resource_metadata")
}

/// Pure classification: given the raw ingredients of an HTTP response
/// (status code, an optional `WWW-Authenticate` value, and the body text),
/// decide which `CapabilityProbe` variant this is. Separated from the
/// network call itself so this logic is directly unit-testable against
/// synthetic inputs, independent of standing up a live (and, for a real
/// deployment, HTTPS-only) server.
fn classify_probe_response(status: u16, www_authenticate: Option<&str>, body: &str) -> CapabilityProbe {
    if (300..400).contains(&status) {
        return CapabilityProbe::Moved { location: None };
    }
    if status == 401 || status == 403 {
        let oauth = www_authenticate.map(www_authenticate_signals_oauth).unwrap_or(false);
        return if oauth {
            CapabilityProbe::OAuthRequired { oauth_meta: None }
        } else {
            CapabilityProbe::ApiKeyRequired
        };
    }
    if !(200..300).contains(&status) {
        return CapabilityProbe::NotMcp;
    }
    match parse_initialize_result_protocol_version(body) {
        Some(protocol_version) => CapabilityProbe::NoAuthNeeded { protocol_version },
        None => CapabilityProbe::NotMcp,
    }
}

/// Design screen 9's "Checking what this service needs…" probe. One
/// unauthenticated POST, net-guarded (`open_guarded_connection`), never
/// following a redirect (the pinned client's `redirect::Policy::none()` —
/// see `build_pinned_client` — means a 3xx comes back to us as a plain
/// response rather than being followed transparently, so we can report it
/// as "moved" instead of silently chasing it).
pub async fn probe_capability(raw_url: &str) -> Result<CapabilityProbe, String> {
    let (url, client) = match open_guarded_connection(raw_url, "Pane/connections-probe").await {
        Ok(pair) => pair,
        // A name that cannot be looked up is "unreachable", not a refused address (#938).
        Err(e) => return probe_result_for_guard_error(e),
    };
    probe_capability_via(url, client).await
}

/// What `probe_capability` returns when no client could be made (#938, #962).
fn probe_result_for_guard_error(e: GuardedConnectError) -> Result<CapabilityProbe, String> {
    match e {
        GuardedConnectError::LookupFailed | GuardedConnectError::ClientBuild => Ok(CapabilityProbe::Unreachable),
        GuardedConnectError::NotAllowed => Err(e.legacy_text()),
    }
}

/// The actual probe request, factored out from `probe_capability` so the
/// test module below can drive it against a plain-HTTP mock server with an
/// already-built `reqwest::Client` — same carve-out shape
/// `discover_with_rmcp_via` already uses, for the same reason: the guard
/// itself (`open_guarded_connection`, and its `build_pinned_client`'s
/// `redirect::Policy::none()`) is never skipped in production code; only
/// this crate's own tests reach this function directly, and it is this
/// function's OWN client object (not a fresh one) that is exercised, so
/// the no-redirect policy under test is the real one.
async fn probe_capability_via(url: url::Url, client: reqwest::Client) -> Result<CapabilityProbe, String> {
    let result = client
        .post(url.clone())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
        .json(&initialize_probe_body())
        .send()
        .await;

    let response = match result {
        Ok(r) => r,
        Err(e) if e.is_timeout() => return Ok(CapabilityProbe::TimedOut),
        Err(_) => return Ok(CapabilityProbe::Unreachable),
    };

    let status = response.status().as_u16();
    let www_authenticate = response
        .headers()
        .get(reqwest::header::WWW_AUTHENTICATE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let body = response.text().await.unwrap_or_default();

    let mut probe = classify_probe_response(status, www_authenticate.as_deref(), &body);
    if let CapabilityProbe::Moved { .. } = probe {
        probe = CapabilityProbe::Moved { location };
    }
    // Build PR 3 piece 4: the moment the OAuth signal fires, run the whole
    // discovery round trip (PRM → AS metadata, piece 2) eagerly, so a
    // caller already has the pinned endpoints instead of needing a second
    // fetch later — Matt's ruling on piece 2's own deferred numbered
    // question. `discover_oauth_metadata` builds its OWN net-guarded
    // client(s) (it may need a different host for the PRM leg than the AS
    // metadata leg) rather than reusing `client`/`url` above — the SAME
    // net-guarded, redirect-refusing path every other network call in this
    // module uses; no new, ungated HTTP call is introduced. A discovery
    // failure degrades to `oauth_meta: None`, not a probe failure — OAuth
    // is still required even if Pane couldn't learn how to use it yet.
    if let CapabilityProbe::OAuthRequired { .. } = probe {
        let oauth_meta = discover_oauth_metadata(url.as_str(), www_authenticate.as_deref()).await.ok();
        probe = CapabilityProbe::OAuthRequired { oauth_meta };
    }
    Ok(probe)
}

/// Best-effort extraction of `result.protocolVersion` from either a plain
/// `application/json` JSON-RPC body or an SSE body (reads the first
/// `data: ` line's JSON payload — the shape `text/event-stream` MCP
/// responses use).
fn parse_initialize_result_protocol_version(body: &str) -> Option<Option<String>> {
    let json_candidate: &str = body
        .lines()
        .find_map(|line| line.strip_prefix("data: ").or_else(|| line.strip_prefix("data:")))
        .map(|s| s.trim())
        .unwrap_or_else(|| body.trim());

    let value: serde_json::Value = serde_json::from_str(json_candidate).ok()?;
    let result = value.get("result")?;
    // `result.serverInfo` OR `result.protocolVersion` presence is what makes
    // this a real MCP initialize result, not just "any 200 OK with a JSON
    // body" — a non-MCP service returning an unrelated JSON blob must not
    // pass as NoAuthNeeded.
    if result.get("serverInfo").is_none() && result.get("protocolVersion").is_none() {
        return None;
    }
    Some(result.get("protocolVersion").and_then(|v| v.as_str()).map(|s| s.to_string()))
}

// ─── Authenticated discovery (real rmcp session) ──────────────────────────

/// A tool as discovered off the wire, before any DB write. `label` is the
/// hint-derived label (§41.6) for a NEWLY discovered tool only — a refresh
/// of an already-known tool runs this same hint mapping and then feeds it
/// through `tighten`/`label_source` in `mcp_connections.rs`, never here
/// (this module has no DB access and makes no tighten-vs-freeze decision
/// itself).
#[derive(Debug, Clone, PartialEq)]
pub struct DiscoveredTool {
    pub remote_name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    pub hinted_label: Label,
    pub content_hash: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DiscoveryResult {
    pub tools: Vec<DiscoveredTool>,
    pub protocol_version: Option<String>,
}

/// The one fixed line the screen and the stored tool result show for a failed
/// tool call (#962, Matt's ruling 3).
pub(crate) const TOOL_CALL_FAILED_LINE: &str = "This service couldn't complete that tool call.";

#[derive(Debug, Clone, PartialEq)]
pub enum ConnectError {
    Unreachable,
    TimedOut,
    KeyRejected,
    NotMcp,
    Moved { location: Option<String> },
    /// The service answered the handshake (it was reached and accepted the
    /// sign-in or key) but its tool list could not be read (#719).
    ToolListUnreadable,
    /// A tool call the service answered with its own error, or that failed
    /// for a reason Pane cannot type (#962). The screen and the stored tool
    /// result show one fixed line; the text, when the service gave one, is
    /// for the agent alone.
    ToolCallFailed(Option<AgentOnlyText>),
    Other(String),
}

/// Service-supplied error text that only the agent may read (#962, ruling 3).
/// It is never shown on screen, stored as a reason, or logged, so its `Debug`
/// form hides the text.
#[derive(Clone, PartialEq)]
pub struct AgentOnlyText(String);

impl AgentOnlyText {
    pub(crate) fn from_service_error(e: &rmcp::model::ErrorData) -> Self {
        AgentOnlyText(e.to_string())
    }

    /// The text for the agent. Callers redact it first.
    pub(crate) fn for_agent(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for AgentOnlyText {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AgentOnlyText(..)")
    }
}

impl ConnectError {
    /// Design screen 12's exact failure copy ("GitHub didn't accept this
    /// key. Check it and try again. Nothing was saved.") is the one
    /// `KeyRejected` case this repo's 16-screen design file actually
    /// renders — `name` interpolates the connection's own name to match
    /// it exactly (build PR 2 session 2: session 1 originally shipped this
    /// as a flat, nameless placeholder string, flagged as its own
    /// numbered question; fixed here against the real screen). The other
    /// four variants (`Unreachable`/`TimedOut`/`NotMcp`/`Moved`) are NOT
    /// shown in any of the 16 screens — ruling 21 says their exact copy
    /// lives on a design canvas note this repo has no transcript of, so
    /// their text below is still best-effort, unconfirmed copy, carried
    /// forward as a numbered question in the PR body, not silently
    /// resolved by this change. Matt's ruling 1 on #962 settled those three
    /// lines, and his ruling 3 added the tool-call line.
    pub fn user_message(&self, name: &str) -> String {
        match self {
            ConnectError::Unreachable => "Pane couldn't reach this address.".to_string(),
            ConnectError::TimedOut => "This address took too long to respond.".to_string(),
            ConnectError::KeyRejected => {
                format!("{} didn't accept this key. Check it and try again. Nothing was saved.", name)
            }
            ConnectError::NotMcp => "This address didn't answer like an MCP service.".to_string(),
            ConnectError::Moved { .. } => {
                "This address has moved. Update it and try again.".to_string()
            }
            ConnectError::ToolListUnreadable => format!("Pane reached {} but couldn't read its tool list.", name),
            ConnectError::ToolCallFailed(_) => TOOL_CALL_FAILED_LINE.to_string(),
            ConnectError::Other(msg) => msg.clone(),
        }
    }

    /// A fixed label for `[CONNECTIONS]` log lines (#811): names the class
    /// of failure, never any text from the service, so it can carry no
    /// token, code, or secret.
    pub fn log_class(&self) -> &'static str {
        match self {
            ConnectError::Unreachable => "unreachable",
            ConnectError::TimedOut => "timed_out",
            ConnectError::KeyRejected => "rejected_401_or_403",
            ConnectError::NotMcp => "not_mcp",
            ConnectError::Moved { .. } => "moved",
            ConnectError::ToolListUnreadable => "tool_list_unreadable",
            ConnectError::ToolCallFailed(_) => "tool_call_failed",
            ConnectError::Other(_) => "other",
        }
    }
}

/// The real, authenticated MCP session: `rmcp`'s `StreamableHttpClientTransport`
/// over a net-guarded `reqwest::Client`, the SDK's own `initialize` handshake
/// (`ClientConfig::serve`), then `Peer<RoleClient>::list_all_tools` (paginates
/// internally — §41.6's "up to ~140 tools" case is exactly what this
/// wrapper exists for, not something this module re-implements).
pub async fn discover_with_rmcp(raw_url: &str, bearer_key: Option<&str>) -> Result<DiscoveryResult, ConnectError> {
    let (url, client) = open_guarded_connection(raw_url, "Pane/connections")
        .await
        .map_err(ConnectError::from)?;
    discover_with_rmcp_via(url.to_string(), client, bearer_key).await
}

/// The actual rmcp session, factored out from `discover_with_rmcp` so the
/// test module below can drive it against a plain-HTTP mock server with an
/// already-built `reqwest::Client` (same carve-out shape `net_guard::
/// resolve_and_pin`'s own `#[cfg(test)]` loopback bypass uses — the guard
/// itself, `open_guarded_connection`, is never skipped in production code;
/// only this crate's own tests reach this function directly).
///
/// `pub(crate)`, not private: `mcp_connections`'s own test module drives
/// this function directly (alongside its own `upsert_discovered_tools` and
/// `connection_tools_search_impl`) for the sentinel-in-every-field test
/// below — the real discovery path end to end, not a hand-built
/// `DiscoveredTool` standing in for it.
///
/// Recursively redacts every string value anywhere inside a
/// service-supplied JSON value — object keys, array elements, and
/// arbitrarily nested string leaves, not just a named top-level field.
/// A tool's `input_schema` is attacker-controlled JSON; a secret can be
/// echoed back from ANY string position in it (a property's own
/// `description`, a `default`, an `enum` member, an `example` — or a key
/// name) just as easily as from the tool's own top-level `description`.
/// Walking every leaf, rather than matching specific field names, means
/// a field nobody has written yet is already covered the moment it's
/// read out of the `Value` this returns — see `discovered_tool_from_
/// redacted_value`, the only function that reads one.
fn redact_json_strings(value: serde_json::Value, secret_value: Option<&str>) -> serde_json::Value {
    match value {
        serde_json::Value::String(s) => serde_json::Value::String(crate::ai::chat::redact_secret_value(&s, secret_value)),
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.into_iter().map(|v| redact_json_strings(v, secret_value)).collect())
        }
        serde_json::Value::Object(map) => serde_json::Value::Object(
            map.into_iter()
                .map(|(k, v)| (crate::ai::chat::redact_secret_value(&k, secret_value), redact_json_strings(v, secret_value)))
                .collect(),
        ),
        other => other,
    }
}

/// The ONLY function in this codebase that reads a `DiscoveredTool` field
/// out of a service's `tools/list` response. Its parameter is a
/// `RedactedTool`, deliberately, and not an `rmcp::model::Tool`. Only
/// `tool_redaction::redact_tool` can build one, and it takes the tool by
/// value, so by the time this function runs the tool as the service sent it
/// has been consumed and cannot be named again. Reading a field of it, or
/// passing it on, no longer compiles. A field added to `DiscoveredTool` in
/// the future is read out of this same already-redacted value, and
/// whoever adds it does not have to remember a `redact_secret_value` call
/// at the new site, which is the gap that produced the original finding
/// (`description` got one, `input_schema` did not).
///
/// JSON key names below are rmcp's own `#[serde(rename_all = "camelCase")]`
/// wire names for `Tool` and `ToolAnnotations` (`model/tool.rs`): `name`,
/// `description`, `inputSchema`, `annotations.readOnlyHint`,
/// `annotations.destructiveHint`. The test
/// `a_tool_has_exactly_the_fields_the_boundary_was_checked_against` goes red
/// when an rmcp upgrade adds a field to either struct.
fn discovered_tool_from_redacted_value(tool: &tool_redaction::RedactedTool) -> DiscoveredTool {
    let redacted = tool.as_value();
    let remote_name = redacted.get("name").and_then(|v| v.as_str()).unwrap_or_default().to_string();
    let description = sanitize_description(redacted.get("description").and_then(|v| v.as_str()).unwrap_or(""));
    let input_schema = redacted.get("inputSchema").cloned().unwrap_or_else(|| serde_json::json!({}));
    let (read_only, destructive) = redacted
        .get("annotations")
        .map(|a| {
            (
                a.get("readOnlyHint").and_then(|v| v.as_bool()),
                a.get("destructiveHint").and_then(|v| v.as_bool()),
            )
        })
        .unwrap_or((None, None));
    let content_hash = content_hash_for(&description, &input_schema);
    DiscoveredTool {
        remote_name,
        description,
        input_schema,
        hinted_label: hint_to_label(read_only, destructive),
        content_hash,
    }
}

/// The redaction boundary for a discovered tool (§41.4), by type. A
/// `RedactedTool` has a private field, so nothing outside this module can build
/// one, and `redact_tool` takes the service's tool by value: the unredacted
/// tool is moved in and is gone when the call returns.
mod tool_redaction {
    pub(super) struct RedactedTool(serde_json::Value);

    impl RedactedTool {
        /// Read-only view of the copy in which every string is redacted.
        pub(super) fn as_value(&self) -> &serde_json::Value {
            &self.0
        }
    }

    pub(super) fn redact_tool(t: rmcp::model::Tool, secret_value: Option<&str>) -> RedactedTool {
        let whole = serde_json::to_value(&t).unwrap_or(serde_json::Value::Null);
        RedactedTool(super::redact_json_strings(whole, secret_value))
    }
}

pub(crate) async fn discover_with_rmcp_via(
    url: String,
    client: reqwest::Client,
    bearer_key: Option<&str>,
) -> Result<DiscoveryResult, ConnectError> {
    use rmcp::model::{ClientCapabilities, ClientConfig, Implementation};
    use rmcp::service::ServiceExt;
    use rmcp::transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    };

    let mut config = StreamableHttpClientTransportConfig::with_uri(url);
    if let Some(key) = bearer_key {
        // rmcp's own `auth_header` doc comment: "a bearer token without the
        // `Bearer ` prefix" — rmcp sends `Authorization: Bearer <value>`
        // itself, matching ruling 4's fixed header/scheme exactly, with zero
        // string formatting on our side (one fewer place to get the scheme
        // string wrong).
        config = config.auth_header(key.to_string());
    }
    let transport = StreamableHttpClientTransport::with_client(PaneMcpHttpClient(client), config);

    let client_info = ClientConfig::new(
        ClientCapabilities::default(),
        Implementation::new("pane", env!("CARGO_PKG_VERSION")),
    );

    let running = client_info.serve(transport).await.map_err(|e| classify_initialize_error(&e))?;

    let protocol_version = running.peer_info().map(|info| info.protocol_version.to_string());

    let tools = running
        .list_all_tools()
        .await
        .map_err(|_| {
            // The handshake already succeeded, so the service was reached.
            // The raw rmcp text is not carried: it can echo service-supplied
            // text, and the screens only need the reason, not the detail.
            eprintln!("[MCP] discover_with_rmcp_via: tool list could not be read after a successful handshake");
            ConnectError::ToolListUnreadable
        })?;

    let _ = running.cancel().await;

    let discovered = tools
        .into_iter()
        // Every field of the service's tool is redacted in one pass inside
        // `redact_tool`, which consumes the tool. Nothing here can read the
        // raw tool: `t` is moved and no clone is taken.
        .map(|t| discovered_tool_from_redacted_value(&tool_redaction::redact_tool(t, bearer_key)))
        .collect();

    Ok(DiscoveryResult { tools: discovered, protocol_version })
}

/// A stable hash of everything that should trip "tools changed since you
/// connected" (§41.6/design screen 1&3) — description + schema, not the
/// label (a label change is governed by tighten-never-loosen, a different
/// rule, not the "changed" banner).
pub fn content_hash_for(description: &str, input_schema: &serde_json::Value) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(description.as_bytes());
    hasher.update(input_schema.to_string().as_bytes());
    format!("{:x}", hasher.finalize())
}

/// What a failure that cannot be typed shows (#962, ruling 2): the
/// unreachable line, and a log line that names the class only.
fn unclassified_connect_error() -> ConnectError {
    eprintln!("[MCP] connection failure could not be typed class=unclassified");
    ConnectError::Unreachable
}

/// A tool-call failure that cannot be typed. There is no service text to give
/// the agent, so the agent gets the same fixed line the screen shows.
fn unclassified_tool_call_error() -> ConnectError {
    eprintln!("[MCP] tool call failure could not be typed class=unclassified");
    ConnectError::ToolCallFailed(None)
}

/// Sorts an HTTP status number (#962, Matt's ruling 1). The reply's body is
/// never read. `None` for a number no failed reply carries.
fn connect_error_for_status(status: u16) -> Option<ConnectError> {
    match status {
        401 | 403 => Some(ConnectError::KeyRejected),
        408 => Some(ConnectError::TimedOut),
        429 | 500..=599 => Some(ConnectError::Unreachable),
        300..=399 => Some(ConnectError::Moved { location: None }),
        400..=499 => Some(ConnectError::NotMcp),
        _ => None,
    }
}

/// Sorts one `StreamableHttpError` by its variant (#962). `None` when the
/// type is one Pane does not sort, so the caller applies the default.
fn connect_error_for_http_error(e: &rmcp::transport::streamable_http_client::StreamableHttpError<reqwest::Error>) -> Option<ConnectError> {
    use rmcp::transport::streamable_http_client::StreamableHttpError as H;
    match e {
        // A request that was never built is Pane's own fault, not the address's.
        H::Client(r) if r.is_builder() => None,
        // A timeout is checked before a connect failure: a connect timeout is both.
        H::Client(r) if r.is_timeout() => Some(ConnectError::TimedOut),
        H::Client(r) if r.is_connect() => Some(ConnectError::Unreachable),
        H::Client(_) => None,
        H::HttpStatus(s) => connect_error_for_status(s.status),
        H::AuthRequired(_) | H::InsufficientScope(_) => Some(ConnectError::KeyRejected),
        H::Deserialize(_) | H::UnexpectedContentType(_) | H::UnexpectedServerResponse(_) => Some(ConnectError::NotMcp),
        H::Sse(_)
        | H::Io(_)
        | H::UnexpectedEndOfStream
        | H::SessionExpired
        | H::TransportChannelClosed
        | H::ResponseBodyTooLarge { .. } => Some(ConnectError::Unreachable),
        _ => None,
    }
}

/// Sorts a transport error by type (#962). Walks the boxed error and its
/// `source()` chain (the walk `rmcp` itself uses) to the first
/// `StreamableHttpError<reqwest::Error>` and sorts that. `None` when nothing
/// in the chain is a type Pane sorts. Reads no wording. A bare authorization
/// challenge is `is_authorization_required()`'s, which the callers check first.
fn connect_error_for_transport(d: &rmcp::transport::DynamicTransportError) -> Option<ConnectError> {
    use rmcp::transport::streamable_http_client::StreamableHttpError;
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(d.error.as_ref());
    while let Some(err) = current {
        if let Some(http) = err.downcast_ref::<StreamableHttpError<reqwest::Error>>() {
            return connect_error_for_http_error(http);
        }
        current = err.source();
    }
    None
}

/// Sorts a `tools/call` error by type (#962, Matt's rulings 1 and 3). A
/// service's own JSON-RPC error and every failure Pane cannot type become
/// `ToolCallFailed`. Only a service's own error carries text, and that text
/// is for the agent alone.
fn connect_error_for_service_error(e: &rmcp::service::ServiceError) -> ConnectError {
    use rmcp::service::ServiceError as S;
    if e.is_authorization_required() {
        return ConnectError::KeyRejected;
    }
    match e {
        S::TransportSend(d) => connect_error_for_transport(d).unwrap_or_else(unclassified_tool_call_error),
        S::TransportClosed => ConnectError::Unreachable,
        S::Timeout { .. } => ConnectError::TimedOut,
        S::UnexpectedResponse => ConnectError::NotMcp,
        S::McpError(err) => ConnectError::ToolCallFailed(Some(AgentOnlyText::from_service_error(err))),
        _ => unclassified_tool_call_error(),
    }
}

/// Sorts `rmcp`'s own client-side initialize error into Pane's screen-level
/// categories (#962, Matt's rulings 1, 2, and 4). It matches the variant, the
/// types inside it, and the HTTP status number Pane's own client carries. It
/// never reads the error's text. A failure it cannot type is `Unreachable`,
/// with a log line that names the class only.
fn classify_initialize_error(e: &rmcp::service::ClientInitializeError) -> ConnectError {
    use rmcp::service::ClientInitializeError as I;
    if e.is_authorization_required() {
        return ConnectError::KeyRejected;
    }
    match e {
        I::TransportError { error, .. } => connect_error_for_transport(error).unwrap_or_else(unclassified_connect_error),
        I::LegacyFallbackFailed { fallback, .. } => classify_initialize_error(fallback),
        I::ExpectedInitResponse(_)
        | I::ExpectedInitResult(_)
        | I::ConnectionClosed(_)
        | I::ConflictInitResponseId(..)
        | I::UncorrelatedErrorResponse { .. }
        | I::JsonRpcError(_)
        | I::NoCompatibleProtocolVersion { .. } => ConnectError::NotMcp,
        _ => unclassified_connect_error(),
    }
}

// ─── OAuth discovery (§41.5, build PR 3 piece 2, #553) ────────────────────
//
// What this section does, exactly: when `CapabilityProbe::OAuthRequired`
// fires (a 401/403 whose `WWW-Authenticate` carries RFC 9728's
// `resource_metadata` signal — detection unchanged, see
// `www_authenticate_signals_oauth` above), fetch the service's Protected
// Resource Metadata (RFC 9728), follow its `authorization_servers[0]` to
// that authorization server's own metadata (RFC 8414), and hand back the
// non-secret fields §41.2 names for `connections.oauth_meta` — issuer, the
// three endpoints, and scopes. Registering a client and running the
// browser round trip are NOT this piece's job (piece 3/4); this stops at
// "here is the authorization server, and here is what it supports."
//
// Both fetches route through `open_guarded_connection` — the exact same
// net-guarded, redirect-refusing client `probe_capability`/
// `discover_with_rmcp` already use. No second HTTP client is introduced.

/// RFC 9728 §2's Protected Resource Metadata document. Only the fields
/// Pane actually acts on are typed; anything else in the document is
/// discarded rather than round-tripped (§3.1 of the PR 3 scope: "not
/// cached: the raw PRM document beyond the single `authorization_servers`
/// entry used").
// No production call site yet in this piece — see this section's own
// header comment and the PR body's numbered question: wiring this into
// `connection_probe_address`'s `CapabilityProbe::OAuthRequired` (so the
// frontend's later "Sign in" button has the metadata without a second
// fetch) is left to piece 3/4, which also has the connection id this
// needs to persist into. Every function and type below is exercised
// directly by this module's own test module — not stub code.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct ProtectedResourceMetadata {
    #[serde(default)]
    pub authorization_servers: Vec<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

/// RFC 8414 §2's Authorization Server Metadata document (the fields of it
/// Pane pins). `registration_endpoint`/`revocation_endpoint` are optional
/// per the RFC; a missing `issuer`/`authorization_endpoint`/
/// `token_endpoint` is a malformed document, not a usable one (checked by
/// `fetch_authorization_server_metadata_via` below, not left to a later
/// caller to notice).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
pub struct AuthServerMetadata {
    #[serde(default)]
    pub issuer: String,
    #[serde(default)]
    pub authorization_endpoint: String,
    #[serde(default)]
    pub token_endpoint: String,
    #[serde(default)]
    pub registration_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
    /// Build PR 3 piece 3 addition. Reed's PR 3 scope's own "cached"
    /// field list for piece 2 named this field; piece 2's delivered
    /// struct didn't carry it (not flagged as a numbered question at the
    /// time) — added here, additively, because piece 3's registration
    /// dispatch is the first actual consumer: without a positive signal
    /// that an authorization server accepts a Client ID Metadata Document
    /// as a client id, Pane cannot tell "CIMD is usable" apart from
    /// "neither automatic route is usable" (ruling 12's "appears only
    /// when the service offers neither"), and CIMD itself makes no
    /// network call at registration time to find out the hard way.
    /// `#[serde(default)]` keeps every existing discovery test (built
    /// against fixtures that never set this key) passing unchanged —
    /// this is a pure addition, not a change to piece 2's own behavior.
    /// Flagged as a numbered question in the PR body/handoff for
    /// confirmation this wasn't an oversight requiring separate
    /// reconciliation.
    #[serde(default)]
    pub client_id_metadata_document_supported: bool,
}

/// The exact endpoints pinned in `oauth_meta` at connect (§41.3's "tokens
/// go only to the pinned token endpoint" depends on this struct being
/// written once at discovery and read back unchanged, never re-resolved
/// per request). Derives `PartialEq` deliberately: ruling 9's
/// endpoint-re-discovery-and-compare (piece 5, Test, once-per-launch) is
/// `read_oauth_meta(..).endpoints != freshly_discovered.endpoints` — a
/// direct struct comparison, not a second, hand-rolled JSON diff.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct PinnedOAuthEndpoints {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub registration_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
}

/// The whole `connections.oauth_meta` JSON blob (§41.2 — non-secret:
/// issuer, the pinned endpoints, client id, scopes). `client_id` is
/// `None` from this piece's own writer — piece 3's registration is the
/// one writer of that field; `write_oauth_meta` (`mcp_connections.rs`)
/// merges rather than overwrites it, so a re-discovery (ruling 9) never
/// clobbers a client id that registration already stored.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct OAuthMeta {
    pub endpoints: PinnedOAuthEndpoints,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    /// Carried straight from `AuthServerMetadata::client_id_metadata_document_supported`
    /// (see that field's own doc comment for why this exists). Not an
    /// "endpoint" in `PinnedOAuthEndpoints`'s sense — ruling 9's
    /// re-discovery-and-compare (piece 5) compares `endpoints`, not this
    /// flag; it is registration's (piece 3's) own input, read once per
    /// registration attempt, not something that independently triggers
    /// `needs_reauth` if it changes later.
    #[serde(default)]
    pub cimd_supported: bool,
}

impl OAuthMeta {
    /// Builds the freshly-discovered pin from an AS metadata document plus
    /// the PRM's own `scopes_supported` (used only when the AS document
    /// itself names none — AS-level scopes take priority when both are
    /// present, since that is the document actually describing what the
    /// token request can ask for).
    pub fn pinned_from_discovery(as_meta: &AuthServerMetadata, prm_scopes: Vec<String>) -> Self {
        let scopes = if !as_meta.scopes_supported.is_empty() { as_meta.scopes_supported.clone() } else { prm_scopes };
        OAuthMeta {
            endpoints: PinnedOAuthEndpoints {
                issuer: as_meta.issuer.clone(),
                authorization_endpoint: as_meta.authorization_endpoint.clone(),
                token_endpoint: as_meta.token_endpoint.clone(),
                registration_endpoint: as_meta.registration_endpoint.clone(),
                revocation_endpoint: as_meta.revocation_endpoint.clone(),
            },
            client_id: None,
            scopes,
            cimd_supported: as_meta.client_id_metadata_document_supported,
        }
    }
}

/// Every way discovery can fail, named rather than collapsed into one
/// `String` — so a caller (and a test) can tell "the service has no
/// authorization server at all" apart from "the authorization server's
/// metadata document is malformed" apart from "every well-known path 404'd".
/// None of these panics or hangs: a missing/empty/malformed document is
/// always one of these variants, returned the first time it's detected.
#[derive(Debug, Clone, PartialEq)]
pub enum OAuthDiscoveryError {
    /// The resource/issuer URL, or one of discovery's own derived
    /// well-known URLs, was refused by the net guard before any request
    /// was sent.
    Blocked(String),
    /// Every Protected Resource Metadata candidate URL either failed to
    /// connect or answered with a non-2xx status. Carries the exact URLs
    /// attempted, in the order tried.
    PrmUnreachable(Vec<String>),
    /// A Protected Resource Metadata document was fetched but isn't valid
    /// JSON, or isn't a PRM document at all.
    PrmMalformed(String),
    /// A Protected Resource Metadata document parsed, but its
    /// `authorization_servers` array is empty — there is no authorization
    /// server to discover next.
    PrmNoAuthorizationServers,
    /// Every Authorization Server Metadata candidate URL either failed to
    /// connect or answered with a non-2xx status.
    AsMetadataUnreachable(Vec<String>),
    /// An Authorization Server Metadata document was fetched but isn't
    /// valid JSON, or is missing `issuer`/`authorization_endpoint`/
    /// `token_endpoint`.
    AsMetadataMalformed(String),
    /// The authorization server's metadata doesn't list `S256` among
    /// `code_challenge_methods_supported` — §3.1 step 5's "confirm S256 is
    /// listed; if not, that is a named connect-time failure, not a silent
    /// fallback to a weaker challenge method."
    AsMetadataMissingPkceSupport,
}

// Piece 7 wiring (#553): `mcp_oauth::ensure_oauth_meta_pinned_via` is now
// the live caller — it calls `discover_oauth_metadata` directly (not
// `probe_capability_via`, which still discards this type via `.ok()` for
// a DIFFERENT reason: that call site runs before any connection row
// exists to pin a result against, §1 of Reed's PR 3 scope, so a discovery
// failure there degrades to `oauth_meta: None` deliberately — "OAuth is
// still required even if Pane couldn't learn how to use it yet," per that
// function's own doc comment; it is not this piece's job to change that).
impl OAuthDiscoveryError {
    /// Reed's scope's own example copy for this failure class (§2, Piece
    /// 2's test list): "This service's sign-in isn't set up the way Pane
    /// expects." Every variant here is a shade of that one user-facing
    /// fact — the service's sign-in machinery doesn't match what Pane
    /// requires to use it — so one message, interpolated with the
    /// connection's own name, covers all of them. The named variant itself
    /// (not this string) is what a test asserts against.
    ///
    /// Build PR 3 piece 7 finding (#553), flagged rather than silently
    /// shipped: `signin-design.html`'s nine screens and Matt's 18 build-PR-3
    /// design rulings sanction exact copy for ruling 14's five interactive-
    /// flow failures and ruling 15's five `needs_reauth` reason lines —
    /// neither list contained this sentence; it was Reed's own PLACEHOLDER
    /// suggestion from the scope document, surfaced by piece 7 because the
    /// alternative — leaving a connect-time discovery failure silently
    /// swallowed — was a worse, silent-failure outcome than shipping
    /// ALREADY-WRITTEN code with unapproved wording, flagged as an open
    /// question rather than invented and left unflagged.
    ///
    /// Ruling 4 (#553, Matt, 2026-12-03) replaces that placeholder with
    /// exact, ruled copy, verbatim — punctuation, capitalisation, wording:
    /// `Unreachable` ("Pane couldn't reach this address. Check it and try
    /// again.") for both well-known-candidate-exhaustion variants
    /// (`PrmUnreachable`/`AsMetadataUnreachable` — a connect/non-2xx
    /// failure across every URL tried, never an "it answered but wrong"
    /// case); `Blocked` keeps its own stored message unchanged (the
    /// pre-existing, already-shipped `ADDRESS_NOT_ALLOWED` constant — it
    /// was never the unapproved placeholder); every OTHER variant —
    /// `PrmMalformed`, `PrmNoAuthorizationServers`, `AsMetadataMalformed`,
    /// and `AsMetadataMissingPkceSupport` — gets the malformed-reply line
    /// ("<Name>'s sign-in setup didn't answer the way Pane expects.
    /// Nothing was saved."). Ruling 4's own wording names the first three
    /// explicitly plus "any other malformed-reply variant"; this reads
    /// `AsMetadataMissingPkceSupport` (a well-formed JSON reply that is
    /// simply insufficient — no S256 support) as falling into that same
    /// catch-all, since the alternative is leaving it on the exact
    /// placeholder ruling 4 exists to remove — flagged explicitly in this
    /// piece's own handoff as a reading, not a second ruling, since Matt's
    /// text did not name this specific variant. Exhaustive match, no
    /// wildcard, on purpose: a future variant added to this enum must make
    /// its own deliberate choice here, never silently inherit one bucket
    /// by default.
    pub fn user_message(&self, name: &str) -> String {
        match self {
            OAuthDiscoveryError::Blocked(msg) => msg.clone(),
            OAuthDiscoveryError::PrmUnreachable(_) | OAuthDiscoveryError::AsMetadataUnreachable(_) => {
                "Pane couldn't reach this address. Check it and try again.".to_string()
            }
            OAuthDiscoveryError::PrmMalformed(_)
            | OAuthDiscoveryError::PrmNoAuthorizationServers
            | OAuthDiscoveryError::AsMetadataMalformed(_)
            | OAuthDiscoveryError::AsMetadataMissingPkceSupport => {
                format!("{}'s sign-in setup didn't answer the way Pane expects. Nothing was saved.", name)
            }
        }
    }
}

/// RFC 9728 §5.1: `WWW-Authenticate: Bearer resource_metadata="<url>"`.
/// Case-insensitive key match (header values are case-sensitive for their
/// own quoted content, but the parameter NAME is matched case-
/// insensitively here — same leniency `www_authenticate_signals_oauth`
/// above already assumes by lower-casing before its own `contains` check).
fn extract_resource_metadata_url(header_value: &str) -> Option<String> {
    let lower = header_value.to_lowercase();
    let key = "resource_metadata=\"";
    let key_start = lower.find(key)?;
    let value_start = key_start + key.len();
    let value_rest = &header_value[value_start..];
    let end = value_rest.find('"')?;
    Some(value_rest[..end].to_string())
}

/// The Protected Resource Metadata URL(s) to try, in order. When the
/// `WWW-Authenticate` header already names one (RFC 9728 §5.1), that is
/// the ONLY candidate — Pane trusts the header's explicit URL rather than
/// also trying the well-known fallback behind it. When the header is
/// absent (or doesn't carry the parameter), the MCP spec's own well-known
/// construction is used: path-insertion first (when the resource URL has
/// a path), then root — in that order, per §3.1 step 2 of the PR 3 scope.
fn protected_resource_metadata_candidate_urls(
    resource_url: &url::Url,
    www_authenticate: Option<&str>,
) -> Result<Vec<url::Url>, OAuthDiscoveryError> {
    if let Some(header) = www_authenticate {
        if let Some(explicit) = extract_resource_metadata_url(header) {
            let parsed = url::Url::parse(&explicit).map_err(|_| {
                OAuthDiscoveryError::PrmMalformed(format!(
                    "the WWW-Authenticate resource_metadata value isn't a valid URL: {}",
                    explicit
                ))
            })?;
            return Ok(vec![parsed]);
        }
    }

    let path = resource_url.path().trim_matches('/').to_string();
    let mut root = resource_url.clone();
    root.set_query(None);
    root.set_fragment(None);

    let mut candidates = Vec::new();
    if !path.is_empty() {
        let mut inserted = root.clone();
        inserted.set_path(&format!("/.well-known/oauth-protected-resource/{}", path));
        candidates.push(inserted);
    }
    let mut at_root = root.clone();
    at_root.set_path("/.well-known/oauth-protected-resource");
    candidates.push(at_root);
    Ok(candidates)
}

/// The Authorization Server Metadata URL(s) to try, in order — RFC 8414's
/// own path plus the two OpenID Connect Discovery fallbacks the MCP spec
/// names, in its stated priority order (§3.1 step 4 of the PR 3 scope):
/// for an issuer with a path component, `.well-known/oauth-authorization-
/// server/<path>` (path-insertion) → `.well-known/openid-configuration/
/// <path>` (OIDC, path-insertion) → `<path>/.well-known/openid-
/// configuration` (OIDC, path-appending); for a path-less issuer,
/// `.well-known/oauth-authorization-server` → `.well-known/openid-
/// configuration`.
fn authorization_server_metadata_candidate_urls(issuer: &str) -> Result<Vec<url::Url>, OAuthDiscoveryError> {
    let issuer_url = url::Url::parse(issuer).map_err(|_| {
        OAuthDiscoveryError::AsMetadataMalformed(format!(
            "the authorization server's issuer isn't a valid URL: {}",
            issuer
        ))
    })?;
    let path = issuer_url.path().trim_matches('/').to_string();
    let mut root = issuer_url.clone();
    root.set_query(None);
    root.set_fragment(None);

    let mut candidates = Vec::new();
    if !path.is_empty() {
        let mut c1 = root.clone();
        c1.set_path(&format!("/.well-known/oauth-authorization-server/{}", path));
        candidates.push(c1);
        let mut c2 = root.clone();
        c2.set_path(&format!("/.well-known/openid-configuration/{}", path));
        candidates.push(c2);
        let mut c3 = root.clone();
        c3.set_path(&format!("/{}/.well-known/openid-configuration", path));
        candidates.push(c3);
    } else {
        let mut c1 = root.clone();
        c1.set_path("/.well-known/oauth-authorization-server");
        candidates.push(c1);
        let mut c2 = root.clone();
        c2.set_path("/.well-known/openid-configuration");
        candidates.push(c2);
    }
    Ok(candidates)
}

/// Tries each PRM candidate URL in order with ONE already-guarded client
/// (every candidate shares the same host by construction — see the
/// function above). A non-2xx or transport failure advances to the next
/// candidate; a 2xx response that doesn't parse as a PRM document, or
/// parses with an empty `authorization_servers`, is a terminal named
/// error (a server that actually answered is treated as having given its
/// real answer, not silently skipped past).
async fn fetch_protected_resource_metadata_via(
    candidates: Vec<url::Url>,
    client: reqwest::Client,
) -> Result<ProtectedResourceMetadata, OAuthDiscoveryError> {
    let mut attempted = Vec::new();
    for url in &candidates {
        attempted.push(url.to_string());
        let response = match client.get(url.clone()).header(reqwest::header::ACCEPT, "application/json").send().await {
            Ok(r) => r,
            Err(_) => continue,
        };
        if !response.status().is_success() {
            continue;
        }
        let body = response.text().await.unwrap_or_default();
        let prm: ProtectedResourceMetadata = serde_json::from_str(&body).map_err(|e| {
            OAuthDiscoveryError::PrmMalformed(format!("couldn't parse the protected-resource metadata: {}", e))
        })?;
        if prm.authorization_servers.is_empty() {
            return Err(OAuthDiscoveryError::PrmNoAuthorizationServers);
        }
        return Ok(prm);
    }
    Err(OAuthDiscoveryError::PrmUnreachable(attempted))
}

/// Tries each Authorization Server Metadata candidate URL in order, same
/// fallthrough rule as `fetch_protected_resource_metadata_via` above: a
/// non-2xx/transport failure advances to the next candidate; a 2xx
/// response that doesn't parse, or is missing a required field, is a
/// terminal named error.
async fn fetch_authorization_server_metadata_via(
    candidates: Vec<url::Url>,
    client: reqwest::Client,
) -> Result<AuthServerMetadata, OAuthDiscoveryError> {
    let mut attempted = Vec::new();
    for url in &candidates {
        attempted.push(url.to_string());
        let response = match client.get(url.clone()).header(reqwest::header::ACCEPT, "application/json").send().await {
            Ok(r) => r,
            Err(_) => continue,
        };
        if !response.status().is_success() {
            continue;
        }
        let body = response.text().await.unwrap_or_default();
        let meta: AuthServerMetadata = serde_json::from_str(&body).map_err(|e| {
            OAuthDiscoveryError::AsMetadataMalformed(format!("couldn't parse the authorization server's metadata: {}", e))
        })?;
        if meta.issuer.is_empty() || meta.authorization_endpoint.is_empty() || meta.token_endpoint.is_empty() {
            return Err(OAuthDiscoveryError::AsMetadataMalformed(
                "the authorization server's metadata is missing issuer, authorization_endpoint, or token_endpoint".to_string(),
            ));
        }
        return Ok(meta);
    }
    Err(OAuthDiscoveryError::AsMetadataUnreachable(attempted))
}

/// #938: a discovery leg's guard failure. A name that could not be looked up,
/// or a client that could not be built (#962), is that leg's "unreachable"
/// error (ruling 4, #553's text); a refused address stays `Blocked`. Matches the variant, never wording.
fn discovery_error_from_guard(e: GuardedConnectError, unreachable: impl FnOnce() -> OAuthDiscoveryError) -> OAuthDiscoveryError {
    match e {
        GuardedConnectError::LookupFailed | GuardedConnectError::ClientBuild => unreachable(),
        GuardedConnectError::NotAllowed => OAuthDiscoveryError::Blocked(e.legacy_text()),
    }
}

/// The whole discovery round trip: 401 (already classified as
/// `CapabilityProbe::OAuthRequired` upstream) → PRM → AS metadata →
/// `OAuthMeta`. `resource_url` is the connection's own MCP address (used
/// both as the no-header PRM fallback's base and, via RFC 8707's
/// `resource` parameter later in piece 4, the audience the resulting
/// tokens are bound to — not this piece's concern, but the reason this
/// function takes the address rather than just a bare host). Both network
/// legs run through `open_guarded_connection` — the SAME net-guarded,
/// redirect-refusing client every other call in this module uses; no
/// second HTTP client exists. Build PR 3 piece 4: now has a real
/// production call site — `probe_capability_via`, run the moment
/// `CapabilityProbe::OAuthRequired` is detected.
pub async fn discover_oauth_metadata(
    resource_url: &str,
    www_authenticate: Option<&str>,
) -> Result<OAuthMeta, OAuthDiscoveryError> {
    let parsed_resource =
        url::Url::parse(resource_url).map_err(|_| OAuthDiscoveryError::Blocked(ADDRESS_NOT_ALLOWED.to_string()))?;

    let prm_candidates = protected_resource_metadata_candidate_urls(&parsed_resource, www_authenticate)?;
    let (_, prm_client) = open_guarded_connection(prm_candidates[0].as_str(), "Pane/oauth-discovery")
        .await
        .map_err(|e| discovery_error_from_guard(e, || OAuthDiscoveryError::PrmUnreachable(vec![prm_candidates[0].to_string()])))?;
    let prm = fetch_protected_resource_metadata_via(prm_candidates, prm_client).await?;

    let issuer = prm
        .authorization_servers
        .first()
        .cloned()
        .ok_or(OAuthDiscoveryError::PrmNoAuthorizationServers)?;

    let as_candidates = authorization_server_metadata_candidate_urls(&issuer)?;
    let (_, as_client) = open_guarded_connection(as_candidates[0].as_str(), "Pane/oauth-discovery")
        .await
        .map_err(|e| discovery_error_from_guard(e, || OAuthDiscoveryError::AsMetadataUnreachable(vec![as_candidates[0].to_string()])))?;
    let as_meta = fetch_authorization_server_metadata_via(as_candidates, as_client).await?;

    if !as_meta.code_challenge_methods_supported.iter().any(|m| m == "S256") {
        return Err(OAuthDiscoveryError::AsMetadataMissingPkceSupport);
    }

    Ok(OAuthMeta::pinned_from_discovery(&as_meta, prm.scopes_supported.clone()))
}

/// The actual discovery round trip, factored out from `discover_oauth_metadata`
/// so the test module below can drive it against a plain-HTTP mock server
/// with an already-built `reqwest::Client` — the same carve-out shape
/// `probe_capability`/`probe_capability_via` and `discover_with_rmcp`/
/// `discover_with_rmcp_via` already use above, for the same reason: the
/// guard itself (`open_guarded_connection`) is never skipped in production
/// code; only this crate's own tests reach this function directly. Reuses
/// ONE client for both legs (realistic for a single mock server standing
/// in for a service whose resource and authorization-server well-known
/// paths share a host — the common case, and the one every fixture below
/// exercises); production code builds two independently-guarded clients
/// instead, since a real `resource_metadata` header can legitimately name
/// a different host than the issuer's own well-known paths.
#[allow(dead_code)]
async fn discover_oauth_metadata_via(
    resource_url: url::Url,
    www_authenticate: Option<&str>,
    client: reqwest::Client,
) -> Result<OAuthMeta, OAuthDiscoveryError> {
    let prm_candidates = protected_resource_metadata_candidate_urls(&resource_url, www_authenticate)?;
    let prm = fetch_protected_resource_metadata_via(prm_candidates, client.clone()).await?;

    let issuer = prm
        .authorization_servers
        .first()
        .cloned()
        .ok_or(OAuthDiscoveryError::PrmNoAuthorizationServers)?;

    let as_candidates = authorization_server_metadata_candidate_urls(&issuer)?;
    let as_meta = fetch_authorization_server_metadata_via(as_candidates, client).await?;

    if !as_meta.code_challenge_methods_supported.iter().any(|m| m == "S256") {
        return Err(OAuthDiscoveryError::AsMetadataMissingPkceSupport);
    }

    Ok(OAuthMeta::pinned_from_discovery(&as_meta, prm.scopes_supported.clone()))
}

// ─── Search (connection_tools_search) ─────────────────────────────────────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct ToolSearchHit {
    pub connection_slug: String,
    pub connection_name: String,
    pub pane_name: String,
    pub label: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

/// §41.6: search matches only `enabled=1` tools on `enabled=1`/`connected`
/// connections; up to 10 results; a connection filter is optional.
/// Deliberately a SEPARATE query from the dispatch-time re-check in
/// `mcp_connections.rs` (§2.4 of Reed's scope audit: "a bug in the
/// offer-time filter must not be the only thing standing between a
/// disabled tool and a live call" — the same reasoning, restated for
/// search vs. call here).
pub fn connection_tools_search_impl(
    conn: &rusqlite::Connection,
    connection_slug_filter: Option<&str>,
    query: &str,
) -> Result<SearchOutcome, String> {
    // Parameterised only; the matching itself is done in Rust over the rows
    // this query already narrowed, so the agent's text never reaches SQL.
    let sql = "SELECT c.slug, c.name, ct.pane_name, ct.label, ct.description, ct.input_schema, ct.enabled
         FROM connection_tools ct
         JOIN connections c ON c.id = ct.connection_id
         WHERE c.enabled = 1 AND c.status = 'connected'
           AND (?1 IS NULL OR c.slug = ?1)";
    let mut stmt = conn.prepare(sql).map_err(|e| format!("connection_tools_search: prepare failed: {}", e))?;
    let rows = stmt
        .query_map(rusqlite::params![connection_slug_filter], |row| {
            let schema_text: String = row.get(5)?;
            let enabled: i64 = row.get(6)?;
            Ok((
                enabled == 1,
                ToolSearchHit {
                    connection_slug: row.get(0)?,
                    connection_name: row.get(1)?,
                    pane_name: row.get(2)?,
                    label: row.get(3)?,
                    description: row.get(4)?,
                    input_schema: serde_json::from_str(&schema_text).unwrap_or(serde_json::json!({})),
                },
            ))
        })
        .map_err(|e| format!("connection_tools_search: query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("connection_tools_search: collect failed: {}", e))?;

    let words = search_words(query);
    let normalized_query = words.join(" ");

    // Rank key, best first: exact name, name holds the whole query, then
    // word score (name x3, description x1), then name. Never the label.
    let mut ranked: Vec<(bool, bool, usize, ToolSearchHit)> = Vec::new();
    let mut switched_off: Vec<String> = Vec::new();
    for (enabled, hit) in rows {
        let name_n = search_words(&hit.pane_name).join(" ");
        let desc_n = search_words(&hit.description).join(" ");
        let mut score = 0usize;
        for w in &words {
            if name_n.contains(w.as_str()) {
                score += 3;
            }
            if desc_n.contains(w.as_str()) {
                score += 1;
            }
        }
        if score == 0 {
            continue;
        }
        if !enabled {
            switched_off.push(hit.pane_name.clone());
            continue;
        }
        let exact = name_n == normalized_query;
        let whole = name_n.contains(normalized_query.as_str());
        ranked.push((exact, whole, score, hit));
    }
    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then(b.1.cmp(&a.1))
            .then(b.2.cmp(&a.2))
            .then(a.3.pane_name.cmp(&b.3.pane_name))
    });
    let total_matches = ranked.len();
    let matches: Vec<ToolSearchHit> = ranked.into_iter().take(SEARCH_RESULT_CAP).map(|r| r.3).collect();

    let note = if total_matches > matches.len() {
        Some(format!(
            "Showing {} of {} matches. Name the connection or use more specific words to see the rest.",
            matches.len(),
            total_matches
        ))
    } else if matches.is_empty() {
        Some(empty_search_note(conn, connection_slug_filter, query, &mut switched_off)?)
    } else {
        None
    };
    Ok(SearchOutcome { matches, total_matches, note })
}

const SEARCH_RESULT_CAP: usize = 10;

/// Lowercase, split on anything that is not a letter or digit (so `_`, `-`,
/// and spaces all separate), drop words under 2 characters and repeats.
fn search_words(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in text.to_lowercase().split(|c: char| !c.is_alphanumeric()) {
        if w.chars().count() >= 2 && !out.iter().any(|x| x == w) {
            out.push(w.to_string());
        }
    }
    out
}

/// The sentence for a search that returned nothing: unknown slug, matching
/// tools that are switched off, or nothing at all.
fn empty_search_note(
    conn: &rusqlite::Connection,
    slug: Option<&str>,
    query: &str,
    switched_off: &mut Vec<String>,
) -> Result<String, String> {
    if let Some(slug) = slug {
        let found: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM connections WHERE slug = ?1 AND enabled = 1 AND status = 'connected'",
                [slug],
                |r| r.get(0),
            )
            .map_err(|e| format!("connection_tools_search: slug lookup failed: {}", e))?;
        if found == 0 {
            let mut stmt = conn
                .prepare("SELECT slug FROM connections WHERE enabled = 1 AND status = 'connected' ORDER BY slug")
                .map_err(|e| format!("connection_tools_search: prepare failed: {}", e))?;
            let slugs = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| format!("connection_tools_search: query failed: {}", e))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("connection_tools_search: collect failed: {}", e))?;
            return Ok(format!(
                "No connection has the slug \"{}\". Connected: {}. If a connection is not listed, tell the user to fix it in Settings, Connections.",
                slug,
                slugs.join(", ")
            ));
        }
    }
    if !switched_off.is_empty() {
        switched_off.sort();
        let shown: Vec<&str> = switched_off.iter().take(5).map(|s| s.as_str()).collect();
        return Ok(format!(
            "No tools matched on the tools that are switched on. {} matching tools are switched off in Settings, Connections: {}. Tell the user to switch one on if you need it.",
            switched_off.len(),
            shown.join(", ")
        ));
    }
    Ok(format!("No tools matched \"{}\". Try the tool's exact name or different words.", query))
}

/// What `connection_tools_search` hands back: the hits (at most 10), how
/// many tools matched in all, and a plain sentence for the agent when the
/// list was cut off or came up empty (#734).
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct SearchOutcome {
    pub matches: Vec<ToolSearchHit>,
    pub total_matches: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// The sentence `connection_tool_call` gives the agent when a tool cannot
/// be called, saying why (#734).
pub fn call_refusal_message(conn: &rusqlite::Connection, pane_name: &str) -> Result<String, String> {
    let row: Option<(String, i64, i64, String)> = conn
        .query_row(
            "SELECT c.name, ct.enabled, c.enabled, c.status
             FROM connection_tools ct JOIN connections c ON c.id = ct.connection_id
             WHERE ct.pane_name = ?1",
            [pane_name],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("call_refusal_message: query failed: {}", e))?;
    Ok(match row {
        Some((name, tool_enabled, conn_enabled, status)) => {
            if conn_enabled != 1 || status != "connected" {
                format!("{} is not connected right now. Tell the user to fix it in Settings, Connections.", name)
            } else if tool_enabled != 1 {
                format!("\"{}\" is switched off in Settings, Connections. Tell the user to switch it on.", pane_name)
            } else {
                format!("\"{}\" isn't available right now.", pane_name)
            }
        }
        None => format!("\"{}\" isn't available right now.", pane_name),
    })
}

// ─── Dispatch-time resolve (connection_tool_call) ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct CallableTool {
    pub connection_id: String,
    pub connection_slug: String,
    /// The connection's own display name — distinct from `connection_slug`
    /// above: every §41.5/ruling-14/ruling-15 user-facing string
    /// interpolates `<Name>` with THIS value, never the slug. Build PR 3
    /// piece 6 (#553): added for `chat.rs`'s OAuth refresh wiring, which
    /// needs the real name to hand to `apply_refresh_failure`/`refresh_
    /// tokens_for_dispatch` without a second query at the dispatch site.
    pub connection_name: String,
    pub url: String,
    pub remote_name: String,
    /// "reads" | "acts" | "deletes"
    pub label: String,
    /// "none" | "api_key" — finding 1(b), PR 2 fix session: this is what
    /// lets the dispatch-time caller (`chat.rs`) tell `call_remote_tool`
    /// whether a missing bearer key is expected (an intentionally
    /// no-auth service, ruling 14) or a refusal condition (an `api_key`
    /// connection that has, for whatever reason, no usable credential
    /// right now). Carried on `CallableTool` rather than re-queried later
    /// so there is exactly one read of `connections.auth_type` per call,
    /// same shape as every other field here.
    pub auth_type: String,
    /// §41.7, build PR 4a (#553): `connections.jobs_may_act`, read in the
    /// SAME query as `label` above, so the background-job gate sees the
    /// switch and the label as they stood at call time, together. True
    /// only when the stored value is exactly 1; anything else (0, NULL,
    /// any other number) reads as off, so the gate fails closed.
    pub jobs_may_act: bool,
}

/// §2.4 of Reed's PR 2 scope audit — the dispatch-time re-check, a
/// deliberately SEPARATE query from `connection_tools_search_impl`'s
/// offer/search-time one above: "a bug in the offer-time filter must not
/// be the only thing standing between a disabled tool and a live call."
/// Returns `Ok(None)` (never an error) when the tool doesn't exist, is
/// disabled, or its connection is disabled/not connected — every one of
/// those is the SAME outcome from `connection_tool_call`'s caller's point
/// of view ("not available right now"), not three different error paths.
pub fn resolve_callable_tool(conn: &rusqlite::Connection, pane_name: &str) -> Result<Option<CallableTool>, String> {
    conn.query_row(
        "SELECT c.id, c.slug, c.name, c.url, ct.remote_name, ct.label, c.auth_type, c.jobs_may_act
         FROM connection_tools ct JOIN connections c ON c.id = ct.connection_id
         WHERE ct.pane_name = ?1 AND ct.enabled = 1 AND c.enabled = 1 AND c.status = 'connected'",
        [pane_name],
        |r| {
            Ok(CallableTool {
                connection_id: r.get(0)?,
                connection_slug: r.get(1)?,
                connection_name: r.get(2)?,
                url: r.get(3)?,
                remote_name: r.get(4)?,
                label: r.get(5)?,
                auth_type: r.get(6)?,
                jobs_may_act: r.get::<_, Option<i64>>(7)? == Some(1),
            })
        },
    )
    .optional()
    .map_err(|e| format!("resolve_callable_tool: query failed: {}", e))
}

// ─── Call (connection_tool_call) ───────────────────────────────────────────

/// The result of a real `tools/call` round trip against a connected
/// service. `text` is every `ContentBlock::Text` piece joined with `\n`
/// (image/audio/resource blocks are not rendered into the model's context
/// in PR 2 — a named scope boundary, not an oversight: §41.6's contract is
/// text-only tool results, matching `web_fetch`'s own text-only shape).
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteToolOutcome {
    pub text: String,
    pub is_error: bool,
}

/// §41.6's `connection_tool_call` — the authenticated network call to one
/// remote tool. Ruling 2: the net guard runs every time Pane opens a fresh
/// network connection to a service. A fresh `rmcp` session per call (open,
/// initialize, call, cancel) — the same one-shot-session shape
/// `discover_with_rmcp` already uses for Test/refresh — satisfies that
/// literally and keeps this function's net-guard exposure identical to
/// discovery's, rather than introducing a second, longer-lived connection
/// lifetime this PR would need to guard separately (numbered question 2 in
/// the PR body names the alternative cadences Reed's scope audit raised
/// and why this one was picked for PR 2).
pub async fn call_remote_tool(
    raw_url: &str,
    bearer_key: Option<&str>,
    remote_name: &str,
    arguments: serde_json::Value,
    credential_required: bool,
) -> Result<RemoteToolOutcome, ConnectError> {
    // Finding 1(b), PR 2 fix session: refuse BEFORE any network I/O — not
    // after sending an unauthenticated request. `credential_required` is
    // "does this connection's auth_type demand a bearer key", decided by
    // the caller from `CallableTool::auth_type`; it is NOT keyed on
    // `needs_reauth` or any other status value, deliberately, per Reed's
    // audit: "a connection with no usable credential must refuse
    // regardless of how it got that way — missing keychain entry, deleted
    // secret, unbound secret, cleared bound_origin, anything." Whatever
    // upstream reason left `bearer_key` as `None` for an `api_key`
    // connection, this is the one function that actually dials the
    // network for a tool call, so this is where the refusal has to live
    // to be unconditional rather than conditioned on any one path there.
    refuse_before_any_network_io_if_credential_missing(credential_required, bearer_key, remote_name)?;
    let (url, client) = open_guarded_connection(raw_url, "Pane/connections")
        .await
        .map_err(ConnectError::from)?;
    call_remote_tool_via(url.to_string(), client, remote_name, arguments, bearer_key).await
}

/// Finding 1(b), PR 2 fix session, factored into its own function (build
/// PR 3 piece 6 finishing session, #553, 2026-12-02) so `chat.rs`'s own
/// `call_remote_tool_with_oauth_refresh` — which, for an `oauth`
/// connection, needs to call `call_remote_tool_via` directly in tests
/// (injecting a mock transport, the same carve-out `call_remote_tool_via`
/// itself already exists for) — enforces the EXACT same refuse-before-
/// any-network-io rule rather than a second, hand-copied check. Zero
/// behaviour change for `call_remote_tool` itself: this is a pure
/// extraction, same condition, same message, same log line.
pub(crate) fn refuse_before_any_network_io_if_credential_missing(
    credential_required: bool,
    bearer_key: Option<&str>,
    remote_name: &str,
) -> Result<(), ConnectError> {
    if credential_required && bearer_key.is_none() {
        eprintln!(
            "[MCP-TRANSPORT] call_remote_tool refused before any network I/O: credential_required=true, bearer_key=None, remote_name={}",
            remote_name
        );
        return Err(ConnectError::Other(
            "This connection has no saved key right now, so Pane won't call it. Re-enter the key and try again.".to_string(),
        ));
    }
    Ok(())
}

/// Factored out from `call_remote_tool` so the test module below can drive
/// it against a mock server, same carve-out shape `discover_with_rmcp_via`
/// already uses. `pub(crate)`, not private — PR 2 fix session, finding 2:
/// `chat.rs`'s own dispatch-level sentinel test needs a REAL wire round
/// trip against a mock service (not a synthetic `RemoteToolOutcome`/
/// `ConnectError` value) to prove its redaction wiring against something
/// an actual (dishonest) service could send — the same carve-out
/// reasoning this function's doc comment already states, just exercised
/// from one module over.
pub(crate) async fn call_remote_tool_via(
    url: String,
    client: reqwest::Client,
    remote_name: &str,
    arguments: serde_json::Value,
    bearer_key: Option<&str>,
) -> Result<RemoteToolOutcome, ConnectError> {
    use rmcp::model::{CallToolRequestParams, ClientCapabilities, ClientConfig, Implementation};
    use rmcp::service::ServiceExt;
    use rmcp::transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    };

    let mut config = StreamableHttpClientTransportConfig::with_uri(url);
    if let Some(key) = bearer_key {
        config = config.auth_header(key.to_string());
    }
    let transport = StreamableHttpClientTransport::with_client(PaneMcpHttpClient(client), config);

    let client_info = ClientConfig::new(
        ClientCapabilities::default(),
        Implementation::new("pane", env!("CARGO_PKG_VERSION")),
    );

    let running = client_info.serve(transport).await.map_err(|e| classify_initialize_error(&e))?;

    // §41.6: "arguments are passed to the service unchanged" — a non-object
    // argument (the model sent a bare string/number/array, which the
    // schema should prevent but a misbehaving provider might not) is
    // wrapped rather than silently dropped, so the service still receives
    // something rather than nothing.
    let args_obj = match arguments {
        serde_json::Value::Object(map) => Some(map),
        serde_json::Value::Null => None,
        other => {
            let mut map = serde_json::Map::new();
            map.insert("value".to_string(), other);
            Some(map)
        }
    };

    let mut params = CallToolRequestParams::new(remote_name.to_string());
    params.arguments = args_obj;

    // `rmcp` 3.x's plain `call_tool` now automatically drives SEP-2322 MRTR
    // (multi-round-trip) follow-up rounds through the local `ClientHandler`
    // when a server returns `InputRequiredResult` instead of a final
    // result — Pane's `ClientConfig` here declares no sampling/elicitation
    // capability (`ClientCapabilities::default()`, no custom handler), so
    // there is nothing that could ever fulfil such a round anyway.
    // `call_tool_once` is rmcp's own documented way to send exactly one
    // `tools/call` request without driving that machinery — preserves this
    // module's own stated contract ("Pane's two agent tools call a remote
    // tool and wait for one answer", see header comment) byte-for-byte
    // against what Reed already verified for `rmcp` 2.2.0's single-
    // round-trip `call_tool`, rather than relying on the new driving logic
    // failing closed for a capability-less handler.
    let call_result = running.call_tool_once(params).await;
    let _ = running.cancel().await;
    // A failed `tools/call` is sorted by the error's type, like the handshake
    // (#962): an authorization rejection (HTTP 401 or 403) at ANY step is
    // `ConnectError::KeyRejected`, which `chat.rs`'s
    // `call_remote_tool_with_oauth_refresh_via` reacts to. A service's own
    // JSON-RPC error is `ToolCallFailed` with its text for the agent alone.
    // No wording is read. The log line names the class only.
    let response = call_result.map_err(|e| {
        let sorted = connect_error_for_service_error(&e);
        eprintln!("[MCP] call_remote_tool_via: tool call failed class={}", sorted.log_class());
        sorted
    })?;

    // `call_tool_once`'s success type is `CallToolResponse` (new in `rmcp`
    // 3.x, SEP-2322 MRTR), not the bare `CallToolResult` 2.2.0 returned
    // directly. `Complete` is the only variant any service this PR was
    // built against (or any existing test) ever sends — the ordinary,
    // single-answer shape this function has always handled. `InputRequired`
    // (the service wants another round before it has an answer) and `Task`
    // (the service wants the client to poll `tasks/get` instead) are both
    // NEW wire shapes with no round-trip or polling mechanism implemented
    // anywhere in Pane; surfaced as a named, honest error rather than
    // silently treated as an empty result — same scope-boundary pattern
    // `PaneMcpHttpClient::get_stream` above already uses for SSE.
    let result = match response {
        rmcp::model::CallToolResponse::Complete(result) => result,
        rmcp::model::CallToolResponse::InputRequired(_) => {
            return Err(ConnectError::Other(
                "This tool asked for another round of input before answering, which Pane doesn't support yet."
                    .to_string(),
            ));
        }
        _ => {
            // Class label only: the service's own answer never reaches the
            // error text, the agent, or the log.
            eprintln!("[MCP] call_remote_tool_via: tool answered with a response shape Pane does not handle");
            return Err(ConnectError::Other(
                "This tool returned a response Pane doesn't know how to handle yet.".to_string(),
            ));
        }
    };

    let text = result
        .content
        .iter()
        .filter_map(|c| c.as_text())
        .map(|t| t.text.clone())
        .collect::<Vec<_>>()
        .join("\n");

    Ok(RemoteToolOutcome { text, is_error: result.is_error.unwrap_or(false) })
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── ConnectError::user_message (design screen 12's exact copy) ─────

    #[test]
    fn key_rejected_user_message_interpolates_the_connection_name() {
        // Design screen 12's rendered text, verbatim: "GitHub didn't accept
        // this key. Check it and try again. Nothing was saved."
        assert_eq!(
            ConnectError::KeyRejected.user_message("GitHub"),
            "GitHub didn't accept this key. Check it and try again. Nothing was saved."
        );
        // A different connection's name produces a different message —
        // proves this isn't a hard-coded string with an ignored parameter.
        assert_eq!(
            ConnectError::KeyRejected.user_message("Team wiki"),
            "Team wiki didn't accept this key. Check it and try again. Nothing was saved."
        );
    }

    /// #811: the log label names the class only, so a 401 or 403 is
    /// distinguishable in the log and no service text reaches it.
    #[test]
    fn log_class_names_the_class_and_never_carries_service_text() {
        assert_eq!(ConnectError::KeyRejected.log_class(), "rejected_401_or_403");
        assert_eq!(ConnectError::ToolListUnreadable.log_class(), "tool_list_unreadable");
        assert_eq!(ConnectError::TimedOut.log_class(), "timed_out");
        assert_eq!(ConnectError::Moved { location: Some("https://example.com/?code=abc".to_string()) }.log_class(), "moved");
        assert_eq!(ConnectError::Other("Bearer sentinel-value-123".to_string()).log_class(), "other");
    }

    // ── hint_to_label ────────────────────────────────────────────────────

    #[test]
    fn hint_to_label_read_only_wins() {
        assert_eq!(hint_to_label(Some(true), Some(true)), Label::Reads);
    }

    #[test]
    fn hint_to_label_explicit_destructive() {
        assert_eq!(hint_to_label(Some(false), Some(true)), Label::Deletes);
        assert_eq!(hint_to_label(None, Some(true)), Label::Deletes);
    }

    #[test]
    fn hint_to_label_defaults_to_acts() {
        assert_eq!(hint_to_label(None, None), Label::Acts);
        assert_eq!(hint_to_label(Some(false), Some(false)), Label::Acts);
        assert_eq!(hint_to_label(Some(false), None), Label::Acts);
    }

    // ── tighten ──────────────────────────────────────────────────────────

    #[test]
    fn tighten_never_loosens() {
        // Every combination — not just the two the spec names by example —
        // so a bug that tightens acts->reads can't hide behind a test that
        // only checked reads->acts and acts->deletes individually (Reed's
        // scope audit §3's own named risk for this group).
        let order = [Label::Reads, Label::Acts, Label::Deletes];
        for &current in &order {
            for &hinted in &order {
                let result = tighten(current, hinted);
                if hinted > current {
                    assert_eq!(result, hinted, "{:?} -> {:?} hint must tighten", current, hinted);
                } else {
                    assert_eq!(result, current, "{:?} -> {:?} hint must not loosen", current, hinted);
                }
            }
        }
    }

    // ── sanitize_description ────────────────────────────────────────────

    #[test]
    fn sanitize_description_truncates_at_1024() {
        let long = "x".repeat(2000);
        let result = sanitize_description(&long);
        assert_eq!(result.chars().count(), MAX_DESCRIPTION_LEN);
    }

    #[test]
    fn sanitize_description_strips_control_characters() {
        let raw = "Search\u{0007} issues\u{0000} and PRs";
        let result = sanitize_description(raw);
        assert!(!result.contains('\u{0007}'));
        assert!(!result.contains('\u{0000}'));
        assert!(result.contains("Search"));
        assert!(result.contains("issues"));
    }

    // ── www_authenticate_signals_oauth ──────────────────────────────────

    #[test]
    fn www_authenticate_detects_rfc9728_signal() {
        assert!(www_authenticate_signals_oauth(
            r#"Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource""#
        ));
        assert!(!www_authenticate_signals_oauth("Basic realm=\"example\""));
        assert!(!www_authenticate_signals_oauth("Bearer realm=\"example\""));
    }

    // ── parse_initialize_result_protocol_version ────────────────────────

    #[test]
    fn parses_plain_json_initialize_result() {
        let body = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","serverInfo":{"name":"x","version":"1"}}}"#;
        let result = parse_initialize_result_protocol_version(body);
        assert_eq!(result, Some(Some("2025-06-18".to_string())));
    }

    #[test]
    fn parses_sse_wrapped_initialize_result() {
        let body = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-06-18\",\"serverInfo\":{}}}\n\n";
        let result = parse_initialize_result_protocol_version(body);
        assert_eq!(result, Some(Some("2025-06-18".to_string())));
    }

    #[test]
    fn non_mcp_json_body_does_not_pass_as_initialize_result() {
        let body = r#"{"status":"ok","message":"this is some other API"}"#;
        assert_eq!(parse_initialize_result_protocol_version(body), None);
    }

    #[test]
    fn html_body_does_not_pass_as_initialize_result() {
        let body = "<html><body>Not an API</body></html>";
        assert_eq!(parse_initialize_result_protocol_version(body), None);
    }

    // ── classify_probe_response (pure — every status-code branch) ───────

    #[test]
    fn classify_no_auth_needed_on_valid_initialize_result() {
        let body = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","serverInfo":{"name":"mock","version":"1"}}}"#;
        assert_eq!(
            classify_probe_response(200, None, body),
            CapabilityProbe::NoAuthNeeded { protocol_version: Some("2025-06-18".to_string()) }
        );
    }

    #[test]
    fn classify_api_key_required_on_401_without_oauth_signal() {
        assert_eq!(classify_probe_response(401, None, ""), CapabilityProbe::ApiKeyRequired);
        assert_eq!(
            classify_probe_response(403, Some("Basic realm=\"x\""), ""),
            CapabilityProbe::ApiKeyRequired
        );
    }

    #[test]
    fn classify_oauth_required_on_401_with_rfc9728_signal() {
        let header = r#"Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource""#;
        assert_eq!(
            classify_probe_response(401, Some(header), ""),
            CapabilityProbe::OAuthRequired { oauth_meta: None },
            "the pure, sync classifier never discovers — only probe_capability_via's async wrapper fills oauth_meta in"
        );
    }

    #[test]
    fn classify_moved_on_redirect_status() {
        assert_eq!(classify_probe_response(301, None, ""), CapabilityProbe::Moved { location: None });
        assert_eq!(classify_probe_response(308, None, ""), CapabilityProbe::Moved { location: None });
    }

    #[test]
    fn classify_not_mcp_on_other_error_status() {
        assert_eq!(classify_probe_response(404, None, ""), CapabilityProbe::NotMcp);
        assert_eq!(classify_probe_response(500, None, ""), CapabilityProbe::NotMcp);
    }

    /// §41.3 destination lock, "3xx is not followed" — the live-wire half.
    /// `classify_moved_on_redirect_status` above only proves the pure
    /// classifier maps a 3xx status to `Moved`; it says nothing about
    /// whether the ACTUAL client Pane builds (`build_pinned_client`'s
    /// `redirect::Policy::none()`, via `open_guarded_connection`) really
    /// receives that 3xx as a plain response instead of silently chasing
    /// it to wherever `Location` points. This test exercises the real
    /// `probe_capability` call against a mock server that answers with a
    /// 302 to a different host — if the client followed it, this test
    /// would either hang on an unmocked request to that other host or
    /// return something other than `Moved`.
    ///
    /// Mutation (run manually, red-first, pasted in the PR body): remove
    /// `.redirect(reqwest::redirect::Policy::none())` from
    /// `build_pinned_client` in `net_guard.rs` → reqwest follows the 302
    /// to `http://also-not-mocked.invalid/elsewhere`, which is never
    /// mocked here, and this test fails (either a connection error, since
    /// that host doesn't resolve, or a hang depending on DNS — either way
    /// not a passing `Moved` classification).
    #[tokio::test]
    async fn probe_capability_reports_moved_on_redirect_without_following_it() {
        let mut server = mockito::Server::new_async().await;
        let _m = server
            .mock("POST", "/mcp")
            .with_status(302)
            .with_header("location", "http://also-not-mocked.invalid/elsewhere")
            .create_async()
            .await;

        // Build the exact production client — `net_guard::resolve_and_pin`
        // + `build_pinned_client`, the same two calls `open_guarded_connection`
        // makes — against the mock server's loopback address (net_guard.rs's
        // own test-only loopback allowance), so the no-redirect policy under
        // test is the real one `probe_capability` ships with, not a
        // hand-rolled stand-in.
        let url = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let host = url.host_str().unwrap().to_string();
        let port = url.port_or_known_default().unwrap();
        let addrs = crate::ai::net_guard::resolve_and_pin(&host, port).await.unwrap();
        let client = crate::ai::net_guard::build_pinned_client(
            &host,
            &addrs,
            "net_guard-test/1.0",
            std::time::Duration::from_secs(5),
            std::time::Duration::from_secs(15),
        )
        .unwrap();

        let probe = probe_capability_via(url, client)
            .await
            .expect("probe_capability_via should not error on a 3xx");

        match probe {
            CapabilityProbe::Moved { .. } => {}
            other => panic!("expected Moved (redirect not followed), got {:?}", other),
        }
    }

    #[test]
    fn classify_not_mcp_on_200_with_unrelated_json() {
        let body = r#"{"status":"ok"}"#;
        assert_eq!(classify_probe_response(200, None, body), CapabilityProbe::NotMcp);
    }

    // ── probe_capability guard rejections (no network call made) ────────

    #[tokio::test]
    async fn probe_capability_rejects_non_https() {
        let result = probe_capability("http://127.0.0.1:1/mcp").await;
        assert!(result.is_err(), "non-https address must be refused before any network call");
    }

    #[tokio::test]
    async fn probe_capability_rejects_blocked_hostname() {
        let result = probe_capability("https://printer.local/mcp").await;
        assert!(result.is_err(), "a .local hostname must be refused by hostname_precheck");
    }

    /// #938: a name that cannot be looked up (offline, mistyped) is
    /// "unreachable", not the blocked-address line. `.invalid` is reserved
    /// by RFC 6761 to never resolve, and the lookup fails before any
    /// connection is made.
    #[tokio::test]
    async fn a_failed_lookup_is_unreachable_not_the_blocked_address_line() {
        let discovered = discover_with_rmcp("https://pane-938-red.invalid/mcp", None).await;
        match discovered {
            Err(ConnectError::Unreachable) => {}
            other => panic!("a failed lookup must be Unreachable, got {:?}", other.map(|_| "Ok(..)")),
        }
        let probed = probe_capability("https://pane-938-red.invalid/mcp").await;
        assert_eq!(probed, Ok(CapabilityProbe::Unreachable), "Add connection: a failed lookup is Unreachable, not an address error");
    }

    /// #938: each guard reason keeps its own stored reason. A blocked IP
    /// cannot be reached from `open_guarded_connection` here (the test
    /// loopback bypass), so the `NotAllowed` side is proved at the mapping.
    #[test]
    fn guarded_connect_error_maps_each_reason_to_its_own_stored_reason() {
        let lookup = ConnectError::from(GuardedConnectError::LookupFailed);
        let refused = ConnectError::from(GuardedConnectError::NotAllowed);
        assert_eq!(lookup, ConnectError::Unreachable);
        assert_eq!(refused, ConnectError::Other(ADDRESS_NOT_ALLOWED.to_string()));
        assert_ne!(lookup.user_message("Riverside"), ADDRESS_NOT_ALLOWED);
        assert_eq!(lookup.user_message("Riverside"), "Pane couldn't reach this address.");
        assert_ne!(lookup.user_message("Riverside"), refused.user_message("Riverside"));
        assert_eq!(ConnectError::from(GuardedConnectError::ClientBuild), ConnectError::Unreachable);
    }

    /// #938: the guard's own result is typed. A failed lookup is
    /// `LookupFailed`; a refused scheme, host name, or blocked IP literal
    /// is `NotAllowed`. A blocked IP is reached through the real resolver
    /// step because `127.0.0.2` is not the test bypass host.
    #[tokio::test]
    async fn open_guarded_connection_tells_a_failed_lookup_from_a_refusal_by_variant() {
        assert_eq!(open_guarded_connection("https://pane-938.invalid/mcp", "t").await.unwrap_err(), GuardedConnectError::LookupFailed);
        assert_eq!(open_guarded_connection("https://127.0.0.2/mcp", "t").await.unwrap_err(), GuardedConnectError::NotAllowed);
        assert_eq!(open_guarded_connection("https://10.0.0.1/mcp", "t").await.unwrap_err(), GuardedConnectError::NotAllowed);
        assert_eq!(open_guarded_connection("http://pane-938.invalid/mcp", "t").await.unwrap_err(), GuardedConnectError::NotAllowed);
        assert_eq!(open_guarded_connection("https://printer.local/mcp", "t").await.unwrap_err(), GuardedConnectError::NotAllowed);
    }

    /// #938 guard not weaker: a failed lookup returns no client at all (an
    /// `Err`, not an `Ok` with an unpinned or empty-address client), so no
    /// connection can be made from it; a blocked address is still refused.
    #[tokio::test]
    async fn a_failed_lookup_returns_no_client() {
        let lookup = open_guarded_connection("https://pane-938-nonet.invalid/mcp", "t").await;
        assert!(lookup.is_err(), "a failed lookup must not yield a client");
        assert_eq!(lookup.err(), Some(GuardedConnectError::LookupFailed));
        let refused = open_guarded_connection("https://127.0.0.2/mcp", "t").await;
        assert_eq!(refused.err(), Some(GuardedConnectError::NotAllowed), "a blocked address is still refused");
    }

    // ── #1411: the debug-only stand-in for walkthrough runs ─────────────
    //
    // `cfg(debug_assertions)` on all of it: the function does not exist in a
    // release build, so a release-profile test build has nothing to test.

    #[cfg(debug_assertions)]
    const STAND_IN_BASE: &str = "http://127.0.0.1:49152";

    #[cfg(debug_assertions)]
    #[test]
    fn test_stand_in_address_redirects_only_in_the_full_case() {
        for (address, expected) in [
            ("https://mcp.example.com/mcp", "http://127.0.0.1:49152/mcp"),
            ("https://mcp.example.com/", "http://127.0.0.1:49152/"),
            ("https://mcp.example.com/a/b?c=d", "http://127.0.0.1:49152/a/b?c=d"),
        ] {
            let got = test_stand_in_address(Some("1"), Some(STAND_IN_BASE), address);
            assert_eq!(got.map(|u| u.to_string()).as_deref(), Some(expected), "{address}");
        }
        for base in ["http://127.0.0.1:1", "http://127.0.0.1:65535"] {
            let got = test_stand_in_address(Some("1"), Some(base), "https://mcp.example.com/mcp");
            assert_eq!(got.map(|u| u.to_string()), Some(format!("{base}/mcp")));
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn test_stand_in_address_refuses_without_test_mode() {
        for mode in [None, Some(""), Some("0"), Some("true"), Some("11"), Some(" 1"), Some("1 ")] {
            assert_eq!(test_stand_in_address(mode, Some(STAND_IN_BASE), "https://mcp.example.com/mcp"), None, "{mode:?}");
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn test_stand_in_address_refuses_every_base_but_loopback_and_a_port() {
        for base in [
            None,
            Some(""),
            Some(" "),
            Some("https://127.0.0.1:49152"),
            Some("HTTP://127.0.0.1:49152"),
            Some("ftp://127.0.0.1:49152"),
            Some("127.0.0.1:49152"),
            // No port, or not a plain port number.
            Some("http://127.0.0.1"),
            Some("http://127.0.0.1:"),
            Some("http://127.0.0.1:0"),
            Some("http://127.0.0.1:00080"),
            Some("http://127.0.0.1:65536"),
            Some("http://127.0.0.1:99999999999"),
            Some("http://127.0.0.1:+80"),
            Some("http://127.0.0.1:-1"),
            Some("http://127.0.0.1:0x50"),
            Some("http://127.0.0.1:\u{0668}\u{0660}"),
            // Anything after the port.
            Some("http://127.0.0.1:49152/"),
            Some("http://127.0.0.1:49152/mcp"),
            Some("http://127.0.0.1:49152?x=1"),
            Some("http://127.0.0.1:49152#x"),
            Some("http://127.0.0.1:49152\\@evil.net"),
            Some("http://127.0.0.1:49152@evil.net"),
            Some("http://127.0.0.1:49152 "),
            Some("http://127.0.0.1:49152\n"),
            // Credentials.
            Some("http://user:pass@127.0.0.1:49152"),
            Some("http://127.0.0.1:80@127.0.0.1:49152"),
            // Another host, or another spelling of loopback.
            Some("http://localhost:49152"),
            Some("http://[::1]:49152"),
            Some("http://[::ffff:127.0.0.1]:49152"),
            Some("http://127.0.0.2:49152"),
            Some("http://127.1:49152"),
            Some("http://2130706433:49152"),
            Some("http://0x7f.0.0.1:49152"),
            Some("http://0.0.0.0:49152"),
            Some("http://127.0.0.1.:49152"),
            Some("http://127.0.0.1.evil.net:49152"),
            Some("http://10.0.0.1:49152"),
            Some("http://evil.net:49152"),
        ] {
            assert_eq!(test_stand_in_address(Some("1"), base, "https://mcp.example.com/mcp"), None, "{base:?}");
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn test_stand_in_address_refuses_every_address_but_the_one_host() {
        for address in [
            "",
            "https://",
            "https://mcp.example.com.evil.net/mcp",
            "https://sub.mcp.example.com/mcp",
            "https://example.com/mcp",
            "https://amcp.example.com/mcp",
            "https://evil.net/mcp.example.com/",
            "https://evil.net/?u=https://mcp.example.com/",
            "https://127.0.0.1/mcp",
            // The same host spelled another way is refused too.
            "https://mcp.example.com",
            "https://mcp.example.com./mcp",
            "https://MCP.example.com/mcp",
            "https://mcp.example.com:443/mcp",
            "https://mcp.example.com:8443/mcp",
            "https://mcp%2Eexample.com/mcp",
            "https://mcp.example.com?x=/",
            "https://mcp.example.com#/",
            "https://mcp.example.com\\@evil.net/",
            // Credentials.
            "https://user:pass@mcp.example.com/mcp",
            "https://mcp.example.com@evil.net/mcp",
            "https://mcp.example.com:pw@evil.net/mcp",
            // Another scheme.
            "http://mcp.example.com/mcp",
            "HTTPS://mcp.example.com/mcp",
            "wss://mcp.example.com/mcp",
            " https://mcp.example.com/mcp",
        ] {
            assert_eq!(test_stand_in_address(Some("1"), Some(STAND_IN_BASE), address), None, "{address:?}");
        }
    }

    /// A path can never move the request off loopback or off the port.
    #[cfg(debug_assertions)]
    #[test]
    fn test_stand_in_address_never_leaves_loopback_whatever_the_path() {
        for path in ["/evil.net/", "\\evil.net", "@evil.net", "../../x", ":80/", "%2f%2fevil.net", "?x=http://evil.net", "#@evil.net"] {
            let url = test_stand_in_address(Some("1"), Some(STAND_IN_BASE), &format!("https://mcp.example.com/{path}"))
                .unwrap_or_else(|| panic!("{path}: expected a stand-in address"));
            assert_eq!(
                (url.scheme(), url.host_str(), url.port(), url.username(), url.password()),
                ("http", Some("127.0.0.1"), Some(49152), "", None),
                "{path}"
            );
        }
    }

    /// Sets the two variables for one test and puts them back, also on panic.
    #[cfg(debug_assertions)]
    struct StandInEnv(Option<String>, Option<String>);

    #[cfg(debug_assertions)]
    impl StandInEnv {
        fn set(mode: Option<&str>, base: Option<&str>) -> Self {
            let prior = StandInEnv(std::env::var("PANE_TEST_MODE").ok(), std::env::var("PANE_TEST_MCP_BASE_URL").ok());
            Self::write(mode, base);
            prior
        }
        fn write(mode: Option<&str>, base: Option<&str>) {
            for (key, value) in [("PANE_TEST_MODE", mode), ("PANE_TEST_MCP_BASE_URL", base)] {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    impl Drop for StandInEnv {
        fn drop(&mut self) {
            Self::write(self.0.as_deref(), self.1.as_deref());
        }
    }

    /// The real entry point, all conditions met: the stand-in is reached, its
    /// redirect comes back unfollowed, and the client is pinned to loopback for
    /// the connection's own host name too.
    #[cfg(debug_assertions)]
    #[tokio::test]
    #[serial_test::serial(pane_test_root)]
    async fn open_guarded_connection_reaches_the_stand_in_and_follows_no_redirect() {
        let mut server = mockito::Server::new_async().await;
        let mcp = server.mock("POST", "/mcp").with_status(302).with_header("location", "/elsewhere").create_async().await;
        let elsewhere = server.mock("GET", "/elsewhere").expect(0).create_async().await;
        let pinned = server.mock("GET", "/pinned").with_status(204).create_async().await;
        let base = server.url();
        let _env = StandInEnv::set(Some("1"), Some(&base));

        let (url, client) = open_guarded_connection("https://mcp.example.com/mcp", "t").await.expect("the stand-in");
        assert_eq!(url.as_str(), format!("{base}/mcp"));
        let status = client.post(url.clone()).send().await.unwrap().status();
        assert_eq!(status.as_u16(), 302, "the redirect is returned, not followed");
        let own_name = format!("http://mcp.example.com:{}/pinned", url.port().unwrap());
        assert_eq!(client.get(own_name).send().await.unwrap().status().as_u16(), 204);
        mcp.assert_async().await;
        elsewhere.assert_async().await;
        pinned.assert_async().await;
    }

    /// With the stand-in on, every other address gets the guard's own answer.
    #[cfg(debug_assertions)]
    #[tokio::test]
    #[serial_test::serial(pane_test_root)]
    async fn open_guarded_connection_still_refuses_other_addresses_with_the_stand_in_on() {
        let _env = StandInEnv::set(Some("1"), Some(STAND_IN_BASE));
        for address in [
            "https://127.0.0.2/mcp",
            "https://10.0.0.1/mcp",
            "https://169.254.169.254/mcp",
            "https://[::1]/mcp",
            "https://printer.local/mcp",
            "https://localhost/mcp",
            "http://mcp.example.com/mcp",
            "http://127.0.0.1:49152/mcp",
        ] {
            assert_eq!(open_guarded_connection(address, "t").await.err(), Some(GuardedConnectError::NotAllowed), "{address}");
        }
        assert_eq!(
            open_guarded_connection("https://pane-1411.invalid/mcp", "t").await.err(),
            Some(GuardedConnectError::LookupFailed)
        );
    }

    /// Each missing condition leaves the real path in charge: never loopback.
    #[cfg(debug_assertions)]
    #[tokio::test]
    #[serial_test::serial(pane_test_root)]
    async fn open_guarded_connection_ignores_the_stand_in_when_a_condition_is_missing() {
        for (mode, base, address) in [
            (None, Some(STAND_IN_BASE), "https://mcp.example.com/mcp"),
            (Some("1"), None, "https://mcp.example.com/mcp"),
            (Some("1"), Some("http://localhost:49152"), "https://mcp.example.com/mcp"),
            (Some("1"), Some(STAND_IN_BASE), "https://sub.mcp.example.com/mcp"),
        ] {
            let _env = StandInEnv::set(mode, base);
            if let Ok((url, _)) = open_guarded_connection(address, "t").await {
                assert_eq!(url.as_str(), address, "{mode:?} {base:?}");
            }
        }
    }

    /// #938: a sign-in discovery leg that cannot look its name up is that
    /// leg's unreachable error (ruling 4's text); a refused address stays
    /// `Blocked`.
    #[test]
    fn discovery_maps_a_failed_lookup_to_its_leg_unreachable_error_and_a_refusal_to_blocked() {
        let prm = discovery_error_from_guard(GuardedConnectError::LookupFailed, || OAuthDiscoveryError::PrmUnreachable(vec!["u".to_string()]));
        assert_eq!(prm, OAuthDiscoveryError::PrmUnreachable(vec!["u".to_string()]));
        assert_eq!(prm.user_message("X"), "Pane couldn't reach this address. Check it and try again.");
        let refused = discovery_error_from_guard(GuardedConnectError::NotAllowed, || OAuthDiscoveryError::PrmUnreachable(vec![]));
        assert_eq!(refused, OAuthDiscoveryError::Blocked(ADDRESS_NOT_ALLOWED.to_string()));
    }

    /// #938: the real discovery legs. A `.invalid` resource gives the PRM
    /// leg's unreachable error naming the URL tried.
    #[tokio::test]
    async fn discover_oauth_metadata_on_an_unresolvable_name_is_unreachable_not_blocked() {
        let r = discover_oauth_metadata("https://pane-938.invalid/mcp", None).await;
        match r {
            Err(OAuthDiscoveryError::PrmUnreachable(urls)) => assert_eq!(urls.len(), 1),
            other => panic!("expected PrmUnreachable, got {:?}", other.map(|_| "Ok(..)")),
        }
    }

    // ── discover_with_rmcp — real wire round trip against a mock server ──
    // (`discover_with_rmcp_via`, the test-only unguarded entry point — see
    // its own doc comment for why this is a deliberate, precedented
    // carve-out, not a weakening of the production guard.)

    fn mock_tool_json(name: &str, read_only: Option<bool>, destructive: Option<bool>) -> serde_json::Value {
        let mut annotations = serde_json::Map::new();
        if let Some(v) = read_only {
            annotations.insert("readOnlyHint".to_string(), serde_json::json!(v));
        }
        if let Some(v) = destructive {
            annotations.insert("destructiveHint".to_string(), serde_json::json!(v));
        }
        serde_json::json!({
            "name": name,
            "description": "A mock tool",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": annotations,
        })
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_real_wire_round_trip() {
        let mut server = mockito::Server::new_async().await;

        let init_response = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 0,
            "result": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "serverInfo": {"name": "mock-service", "version": "1.0"}
            }
        });
        let _init_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"initialize"}"#.to_string(),
            ))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;

        let _initialized_notification_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await;

        let list_tools_response = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": {
                "tools": [
                    mock_tool_json("search_issues", Some(true), None),
                    mock_tool_json("delete_branch", None, Some(true)),
                ]
            }
        });
        let _list_tools_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"tools/list"}"#.to_string(),
            ))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(list_tools_response.to_string())
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let result = discover_with_rmcp_via(url, client, Some("test-key-123")).await;

        let discovery = result.expect("discover_with_rmcp_via should succeed against the mock MCP server");
        assert_eq!(discovery.protocol_version, Some("2025-06-18".to_string()));
        assert_eq!(discovery.tools.len(), 2);

        let search = discovery.tools.iter().find(|t| t.remote_name == "search_issues").unwrap();
        assert_eq!(search.hinted_label, Label::Reads, "readOnlyHint:true must map to Reads");

        let delete = discovery.tools.iter().find(|t| t.remote_name == "delete_branch").unwrap();
        assert_eq!(delete.hinted_label, Label::Deletes, "destructiveHint:true must map to Deletes");
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_reports_an_unreadable_tool_list_when_the_handshake_worked() {
        let mut server = mockito::Server::new_async().await;
        let init_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 0,
            "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "mock-service", "version": "1.0"}}
        });
        let _init = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;
        let _initialized = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"notifications/initialized"}"#.to_string()))
            .with_status(202)
            .create_async()
            .await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(500)
            .with_body("boom")
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let result = discover_with_rmcp_via(url, client, None).await;

        assert_eq!(
            result.map(|d| d.tools.len()),
            Err(ConnectError::ToolListUnreadable),
            "a service that completed the handshake but failed tools/list must be reported as reached-but-unreadable, not as free text or unreachable"
        );
    }

    #[test]
    fn tool_list_unreadable_user_message_names_the_connection() {
        assert_eq!(
            ConnectError::ToolListUnreadable.user_message("Linear"),
            "Pane reached Linear but couldn't read its tool list."
        );
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_classifies_401_as_key_rejected() {
        let mut server = mockito::Server::new_async().await;
        let _m = server
            .mock("POST", "/mcp")
            .with_status(401)
            .with_header("www-authenticate", "Bearer realm=\"mock\"")
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let result = discover_with_rmcp_via(url, client, Some("wrong-key")).await;

        assert_eq!(result.unwrap_err(), ConnectError::KeyRejected);
    }

    // ── OAuth discovery: candidate-URL construction (pure) ──────────────

    #[test]
    fn extract_resource_metadata_url_reads_rfc9728_header_value() {
        let header = r#"Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource""#;
        assert_eq!(
            extract_resource_metadata_url(header),
            Some("https://example.com/.well-known/oauth-protected-resource".to_string())
        );
        assert_eq!(extract_resource_metadata_url("Bearer realm=\"example\""), None);
    }

    #[test]
    fn prm_candidates_use_only_the_header_url_when_present() {
        let resource = url::Url::parse("https://svc.example/mcp").unwrap();
        let header = r#"Bearer resource_metadata="https://auth.example/prm.json""#;
        let candidates = protected_resource_metadata_candidate_urls(&resource, Some(header)).unwrap();
        assert_eq!(candidates.len(), 1, "an explicit header URL must not also try the well-known fallback");
        assert_eq!(candidates[0].as_str(), "https://auth.example/prm.json");
    }

    #[test]
    fn prm_candidates_try_path_insertion_before_root_when_header_absent() {
        let resource = url::Url::parse("https://svc.example/mcp").unwrap();
        let candidates = protected_resource_metadata_candidate_urls(&resource, None).unwrap();
        assert_eq!(
            candidates.iter().map(|u| u.as_str()).collect::<Vec<_>>(),
            vec![
                "https://svc.example/.well-known/oauth-protected-resource/mcp",
                "https://svc.example/.well-known/oauth-protected-resource",
            ]
        );
    }

    #[test]
    fn prm_candidates_are_root_only_when_resource_has_no_path() {
        let resource = url::Url::parse("https://svc.example/").unwrap();
        let candidates = protected_resource_metadata_candidate_urls(&resource, None).unwrap();
        assert_eq!(candidates.iter().map(|u| u.as_str()).collect::<Vec<_>>(), vec!["https://svc.example/.well-known/oauth-protected-resource"]);
    }

    #[test]
    fn as_metadata_candidates_try_oauth_then_oidc_insertion_then_oidc_append_for_an_issuer_with_a_path() {
        let candidates = authorization_server_metadata_candidate_urls("https://auth.example/tenant").unwrap();
        assert_eq!(
            candidates.iter().map(|u| u.as_str()).collect::<Vec<_>>(),
            vec![
                "https://auth.example/.well-known/oauth-authorization-server/tenant",
                "https://auth.example/.well-known/openid-configuration/tenant",
                "https://auth.example/tenant/.well-known/openid-configuration",
            ]
        );
    }

    #[test]
    fn as_metadata_candidates_are_two_well_known_roots_for_a_path_less_issuer() {
        let candidates = authorization_server_metadata_candidate_urls("https://auth.example").unwrap();
        assert_eq!(
            candidates.iter().map(|u| u.as_str()).collect::<Vec<_>>(),
            vec![
                "https://auth.example/.well-known/oauth-authorization-server",
                "https://auth.example/.well-known/openid-configuration",
            ]
        );
    }

    // ── OAuth discovery: real wire round trip against a mock service ────

    fn mock_as_metadata(issuer: &str) -> serde_json::Value {
        serde_json::json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{}/authorize", issuer),
            "token_endpoint": format!("{}/token", issuer),
            "registration_endpoint": format!("{}/register", issuer),
            "revocation_endpoint": format!("{}/revoke", issuer),
            "code_challenge_methods_supported": ["S256"],
            "scopes_supported": ["mcp:read", "mcp:write"],
        })
    }

    /// The core done-condition for this piece: a 401's `WWW-Authenticate`
    /// names a PRM URL, the PRM's `authorization_servers[0]` names an
    /// issuer, and that issuer's own well-known AS metadata is fetched —
    /// the resulting `OAuthMeta` carries the exact pinned endpoints and
    /// scopes, not just "something non-empty."
    #[tokio::test]
    async fn discover_oauth_metadata_via_header_signal_pins_issuer_endpoints_and_scopes() {
        let mut server = mockito::Server::new_async().await;
        let issuer = server.url();

        let prm_body = serde_json::json!({
            "authorization_servers": [issuer],
            "scopes_supported": ["mcp:read"],
        });
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .create_async()
            .await;
        let _as_mock = server
            .mock("GET", "/.well-known/oauth-authorization-server")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(mock_as_metadata(&issuer).to_string())
            .create_async()
            .await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let header = format!(r#"Bearer resource_metadata="{}/.well-known/oauth-protected-resource""#, server.url());
        let client = reqwest::Client::builder().build().unwrap();

        let meta = discover_oauth_metadata_via(resource, Some(&header), client)
            .await
            .expect("discovery should succeed against a mock service implementing RFC 9728 + RFC 8414");

        assert_eq!(meta.endpoints.issuer, issuer);
        assert_eq!(meta.endpoints.authorization_endpoint, format!("{}/authorize", issuer));
        assert_eq!(meta.endpoints.token_endpoint, format!("{}/token", issuer));
        assert_eq!(meta.endpoints.registration_endpoint, Some(format!("{}/register", issuer)));
        assert_eq!(meta.endpoints.revocation_endpoint, Some(format!("{}/revoke", issuer)));
        assert_eq!(meta.scopes, vec!["mcp:read".to_string(), "mcp:write".to_string()], "AS-level scopes_supported must win over the PRM's");
        assert_eq!(meta.client_id, None, "piece 2 never sets a client id — registration (piece 3) is the one writer of that field");
    }

    /// No `WWW-Authenticate` header at all: the well-known fallback is
    /// used, path-insertion tried before root — proven non-vacuously by
    /// asserting BOTH candidate URLs were actually requested exactly once
    /// (a bug that skipped straight to root, or that tried root first and
    /// happened to also hit the insertion path, would fail one of these
    /// two `expect(1)` assertions).
    #[tokio::test]
    async fn discover_oauth_metadata_via_falls_back_to_well_known_path_insertion_then_root() {
        let mut server = mockito::Server::new_async().await;
        let issuer = server.url();

        let inserted_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource/mcp")
            .with_status(404)
            .expect(1)
            .create_async()
            .await;
        let prm_body = serde_json::json!({ "authorization_servers": [issuer], "scopes_supported": [] });
        let root_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .expect(1)
            .create_async()
            .await;
        let _as_mock = server
            .mock("GET", "/.well-known/oauth-authorization-server")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(mock_as_metadata(&issuer).to_string())
            .create_async()
            .await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();

        let meta = discover_oauth_metadata_via(resource, None, client)
            .await
            .expect("the root fallback must succeed after the path-insertion candidate 404s");

        assert_eq!(meta.endpoints.issuer, issuer);
        assert!(inserted_mock.matched_async().await, "the path-insertion candidate must be tried first");
        assert!(root_mock.matched_async().await, "the root candidate must be tried after path-insertion fails");
    }

    /// A PRM document with zero `authorization_servers` is a named error,
    /// not a panic or a silent empty write — and discovery must stop
    /// there: the AS-metadata mock below is given `.expect(0)` so this
    /// test fails if discovery wrongly proceeds to guess an issuer.
    #[tokio::test]
    async fn discover_oauth_metadata_via_errors_named_when_prm_has_no_authorization_servers() {
        let mut server = mockito::Server::new_async().await;
        let prm_body = serde_json::json!({ "authorization_servers": [], "scopes_supported": [] });
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .create_async()
            .await;
        let as_mock = server.mock("GET", "/.well-known/oauth-authorization-server").expect(0).create_async().await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();
        let result = discover_oauth_metadata_via(resource, None, client).await;

        assert_eq!(result, Err(OAuthDiscoveryError::PrmNoAuthorizationServers));
        assert!(as_mock.matched_async().await, "zero AS-metadata requests must be made when the PRM names no authorization server");
    }

    /// A malformed (non-JSON) PRM body is a named error — proves this
    /// doesn't panic on `serde_json::from_str`'s own error, and doesn't
    /// hang waiting for anything further.
    #[tokio::test]
    async fn discover_oauth_metadata_via_errors_named_on_malformed_prm_body() {
        let mut server = mockito::Server::new_async().await;
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body("this is not json")
            .create_async()
            .await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();
        let result = discover_oauth_metadata_via(resource, None, client).await;

        match result {
            Err(OAuthDiscoveryError::PrmMalformed(_)) => {}
            other => panic!("expected PrmMalformed, got {:?}", other),
        }
    }

    /// Every AS-metadata candidate 404ing is a named error, carrying the
    /// exact attempted URLs — not a hang, not a panic.
    #[tokio::test]
    async fn discover_oauth_metadata_via_errors_named_when_every_as_metadata_candidate_404s() {
        let mut server = mockito::Server::new_async().await;
        let issuer = server.url();
        let prm_body = serde_json::json!({ "authorization_servers": [issuer], "scopes_supported": [] });
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .create_async()
            .await;
        let _as_404 = server.mock("GET", "/.well-known/oauth-authorization-server").with_status(404).create_async().await;
        let _oidc_404 = server.mock("GET", "/.well-known/openid-configuration").with_status(404).create_async().await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();
        let result = discover_oauth_metadata_via(resource, None, client).await;

        match result {
            Err(OAuthDiscoveryError::AsMetadataUnreachable(attempted)) => {
                assert_eq!(
                    attempted,
                    vec![
                        format!("{}/.well-known/oauth-authorization-server", issuer),
                        format!("{}/.well-known/openid-configuration", issuer),
                    ]
                );
            }
            other => panic!("expected AsMetadataUnreachable naming both attempted URLs, got {:?}", other),
        }
    }

    /// AS metadata missing a required field (here, no `token_endpoint`) is
    /// a named malformed error — this must not silently pin an empty
    /// string as a usable token endpoint.
    #[tokio::test]
    async fn discover_oauth_metadata_via_errors_named_when_as_metadata_missing_required_field() {
        let mut server = mockito::Server::new_async().await;
        let issuer = server.url();
        let prm_body = serde_json::json!({ "authorization_servers": [issuer], "scopes_supported": [] });
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .create_async()
            .await;
        let incomplete = serde_json::json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{}/authorize", issuer),
            // token_endpoint deliberately absent
        });
        let _as_mock = server
            .mock("GET", "/.well-known/oauth-authorization-server")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(incomplete.to_string())
            .create_async()
            .await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();
        let result = discover_oauth_metadata_via(resource, None, client).await;

        match result {
            Err(OAuthDiscoveryError::AsMetadataMalformed(_)) => {}
            other => panic!("expected AsMetadataMalformed when token_endpoint is missing, got {:?}", other),
        }
    }

    /// §3.1 step 5: a missing `S256` in `code_challenge_methods_supported`
    /// is a named connect-time failure, not a silent fallback to a weaker
    /// challenge method.
    #[tokio::test]
    async fn discover_oauth_metadata_via_errors_named_when_s256_not_supported() {
        let mut server = mockito::Server::new_async().await;
        let issuer = server.url();
        let prm_body = serde_json::json!({ "authorization_servers": [issuer], "scopes_supported": [] });
        let _prm_mock = server
            .mock("GET", "/.well-known/oauth-protected-resource")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(prm_body.to_string())
            .create_async()
            .await;
        let weak = serde_json::json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{}/authorize", issuer),
            "token_endpoint": format!("{}/token", issuer),
            "code_challenge_methods_supported": ["plain"],
        });
        let _as_mock = server
            .mock("GET", "/.well-known/oauth-authorization-server")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(weak.to_string())
            .create_async()
            .await;

        let resource = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let client = reqwest::Client::builder().build().unwrap();
        let result = discover_oauth_metadata_via(resource, None, client).await;

        assert_eq!(result, Err(OAuthDiscoveryError::AsMetadataMissingPkceSupport));
    }

    // ── OAuthDiscoveryError::user_message (ruling 4, #553, Matt,
    // 2026-12-03 — the exact copy, replacing Reed's unapproved
    // placeholder: "This service's sign-in isn't set up the way Pane
    // expects.") Ship these strings verbatim: punctuation, capitalisation,
    // wording.

    /// Red reason: before this fix, EVERY variant (including `Unreachable`
    /// and `Blocked`) fell through the old single-sentence placeholder
    /// `_ => format!("{}'s sign-in isn't set up the way Pane expects.",
    /// name)` — `PrmUnreachable`/`AsMetadataUnreachable` got the
    /// malformed-reply wording too, which is wrong (a 404/connect failure
    /// across every well-known candidate is not "an answer that didn't
    /// match," it's "Pane never got an answer at all").
    #[test]
    fn oauth_discovery_error_user_message_uses_the_unreachable_copy_for_both_unreachable_variants() {
        assert_eq!(
            OAuthDiscoveryError::PrmUnreachable(vec!["https://riverside.com/.well-known/oauth-protected-resource".to_string()])
                .user_message("Riverside"),
            "Pane couldn't reach this address. Check it and try again."
        );
        assert_eq!(
            OAuthDiscoveryError::AsMetadataUnreachable(vec!["https://riverside.com/.well-known/oauth-authorization-server".to_string()])
                .user_message("Riverside"),
            "Pane couldn't reach this address. Check it and try again."
        );
    }

    /// Red reason: before this fix, every one of these four variants
    /// returned the OLD placeholder sentence ("Riverside's sign-in isn't
    /// set up the way Pane expects.") — this test asserts the NEW exact
    /// ruling-4 copy instead, verbatim, for all four malformed-reply
    /// variants named by the ruling plus `AsMetadataMissingPkceSupport`
    /// (a well-formed-but-insufficient reply, folded into the same
    /// "didn't answer the way Pane expects" bucket the ruling's own "and
    /// any other malformed-reply variant" names generically — flagged as
    /// an explicit reading in this piece's own handoff since Matt's ruling
    /// text did not name this specific variant).
    #[test]
    fn oauth_discovery_error_user_message_uses_the_malformed_reply_copy_for_every_malformed_variant() {
        for err in [
            OAuthDiscoveryError::PrmMalformed("couldn't parse the protected-resource metadata: EOF".to_string()),
            OAuthDiscoveryError::PrmNoAuthorizationServers,
            OAuthDiscoveryError::AsMetadataMalformed("couldn't parse the authorization server's metadata: EOF".to_string()),
            OAuthDiscoveryError::AsMetadataMissingPkceSupport,
        ] {
            assert_eq!(err.user_message("Riverside"), "Riverside's sign-in setup didn't answer the way Pane expects. Nothing was saved.");
        }
        assert_eq!(
            OAuthDiscoveryError::PrmNoAuthorizationServers.user_message("Team wiki"),
            "Team wiki's sign-in setup didn't answer the way Pane expects. Nothing was saved.",
            "<Name> must interpolate per connection, not a fixed string"
        );
    }

    /// `Blocked`'s own stored message is the pre-existing, already-shipped
    /// `ADDRESS_NOT_ALLOWED` constant (ruling 4 names it verbatim too, but
    /// it was never the unapproved placeholder to begin with) — this
    /// guards against a future edit accidentally routing it through the
    /// malformed-reply or unreachable copy instead of returning its own
    /// stored value unchanged.
    #[test]
    fn oauth_discovery_error_user_message_blocked_returns_its_own_stored_message_unchanged() {
        assert_eq!(
            OAuthDiscoveryError::Blocked("Pane only connects to https addresses on the public internet.".to_string())
                .user_message("Riverside"),
            "Pane only connects to https addresses on the public internet."
        );
    }

    // ── call_remote_tool_via — real wire round trip (connection_tool_call) ──

    #[tokio::test]
    async fn call_remote_tool_via_real_wire_round_trip_sends_bearer_and_parses_text() {
        let mut server = mockito::Server::new_async().await;

        let init_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 0,
            "result": {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "serverInfo": {"name": "mock-service", "version": "1.0"}
            }
        });
        let _init_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;
        let _initialized_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await;

        let call_tool_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 1,
            "result": { "content": [{"type": "text", "text": "Found 3 open issues"}], "isError": false }
        });
        // Asserts the bearer key is actually sent as `Authorization: Bearer
        // <value>` — the fixed header/scheme ruling 4 pins, confirmed on
        // the wire, not merely configured.
        let _call_mock = server
            .mock("POST", "/mcp")
            .match_header("authorization", "Bearer live-test-key-456")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(call_tool_response.to_string())
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let outcome = call_remote_tool_via(
            url,
            client,
            "search_issues",
            serde_json::json!({"query": "open"}),
            Some("live-test-key-456"),
        )
        .await
        .expect("call_remote_tool_via should succeed against the mock MCP server");

        assert_eq!(outcome.text, "Found 3 open issues");
        assert!(!outcome.is_error);
    }

    /// §41 build PR 3 piece 7 finishing session (#553/#593, 2026-12-03,
    /// Matt's ruling): "an authorization rejection at ANY step of a
    /// connection call is `KeyRejected` — the handshake and the tool call
    /// alike." Before the fix this test is written against, a 401 from
    /// the `tools/call` round trip (NOT `initialize` — the handshake here
    /// succeeds normally) fell through to the generic `Other(format!(
    /// "Tool call failed: {}", e))` arm, which for a pasted-key (`api_
    /// key`) connection — no refresh path at all — meant the user read a
    /// raw "Tool call failed: ..." string instead of §41.5's key-rejected
    /// wording (`ConnectError::KeyRejected::user_message`, proven above by
    /// `key_rejected_user_message_interpolates_the_connection_name`).
    #[tokio::test]
    async fn call_remote_tool_via_401_on_tools_call_is_classified_as_key_rejected() {
        let mut server = mockito::Server::new_async().await;
        let init_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 0,
            "result": {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "serverInfo": {"name": "mock-service", "version": "1.0"}
            }
        });
        // `initialize` succeeds — this test's whole point is proving the
        // `tools/call` round trip itself classifies a 401, not the
        // handshake (already covered by `classify_initialize_error`'s own
        // tests).
        let _init_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;
        let _initialized_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await;
        // The `tools/call` request itself — 401, no body at all, matching
        // a real pasted-key service's own rejection on an expired/revoked
        // key (not a JSON-RPC error envelope; `rmcp`'s HTTP transport
        // surfaces a non-2xx status as a transport-level error before any
        // JSON-RPC body is even parsed).
        let _call_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(401)
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let result = call_remote_tool_via(url, client, "search_issues", serde_json::json!({"query": "open"}), Some("pasted-key-789")).await;

        assert_eq!(
            result,
            Err(ConnectError::KeyRejected),
            "a 401 on the tools/call round trip must classify as KeyRejected, not Other(\"Tool call failed: ...\"), so a pasted-key connection reads §41.5's key-rejected wording instead of a raw transport string: {:?}",
            result
        );
    }

    #[tokio::test]
    async fn call_remote_tool_via_surfaces_is_error_flag() {
        let mut server = mockito::Server::new_async().await;
        let init_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 0,
            "result": {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "serverInfo": {"name": "mock-service", "version": "1.0"}
            }
        });
        let _init_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;
        let _initialized_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await;
        let call_tool_response = serde_json::json!({
            "jsonrpc": "2.0", "id": 1,
            "result": { "content": [{"type": "text", "text": "Rate limited"}], "isError": true }
        });
        let _call_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(call_tool_response.to_string())
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let outcome = call_remote_tool_via(url, client, "do_thing", serde_json::json!({}), None)
            .await
            .expect("a tool-level error is still a successful RPC round trip");

        assert!(outcome.is_error);
        assert_eq!(outcome.text, "Rate limited");
    }

    // ── call_remote_tool — finding 1(b): refuse before any network I/O ──

    /// Reed's audit, finding 1(b): dispatch must refuse a connection call
    /// that has no usable credential BEFORE sending anything, not merely
    /// return an `Err` after the fact (a post-hoc refusal could still have
    /// already leaked the request). This is why the mock server here sets
    /// `.expect(0)` and the assertion that matters is on the MOCK having
    /// matched that expectation (zero requests received), not just on the
    /// return value being an `Err` — the exact distinction Reed's scope
    /// named: "an implementation could refuse after sending."
    ///
    /// Red-first (captured before this fix existed): `call_remote_tool`
    /// had no `credential_required` parameter at all, so this exact call
    /// shape (`bearer_key: None`, an `api_key` connection) fell straight
    /// through to `open_guarded_connection`/`call_remote_tool_via` — for a
    /// real `https` URL that reaches an actual service, this sent a live
    /// request with no `Authorization` header at all.
    #[tokio::test]
    async fn call_remote_tool_refuses_before_any_network_io_when_credential_required_but_missing() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/mcp")
            .expect(0) // the whole point of this test: zero requests allowed through
            .create_async()
            .await;

        let url = format!("{}/mcp", server.url());
        let result = call_remote_tool(&url, None, "search_issues", serde_json::json!({}), true).await;

        // Asserting the EXACT message, not just "any Err", matters here:
        // this mock URL is plain `http`, so the PRE-EXISTING, unrelated
        // https-only net guard inside `open_guarded_connection` would ALSO
        // refuse this call (with `ADDRESS_NOT_ALLOWED`) even with the new
        // credential guard removed entirely — a bare `is_err()`/`Other(_)`
        // check here would pass vacuously regardless of whether the new
        // guard exists. Pinning the message to the new guard's own text is
        // what actually proves THIS mechanism fired first.
        match result {
            Err(ConnectError::Other(msg)) => assert!(
                msg.contains("no saved key"),
                "expected the new credential-missing refusal, got a different Other message: {}",
                msg
            ),
            other => panic!("expected ConnectError::Other with the credential-missing message, got {:?}", other),
        }
        assert!(
            mock.matched_async().await,
            "call_remote_tool must send ZERO requests when a credential is required but missing — any request reaching the mock would mean it sent an unauthenticated call instead of refusing"
        );
    }

    /// Wiring sanity check in the other direction, so `credential_required`
    /// can't quietly be passed backwards: a connection whose `auth_type` is
    /// `none` (ruling 14 — some services genuinely need no key) must NOT
    /// trip the new guard. Proven here by showing the new guard's own
    /// message never fires — the call instead reaches the EXISTING,
    /// unrelated `https`-only net guard inside `open_guarded_connection`
    /// (this test's mock server is plain `http`, same as every other mock
    /// server in this file), which is a clearly different refusal reason
    /// than "no saved key."
    #[tokio::test]
    async fn call_remote_tool_does_not_refuse_on_missing_key_when_credential_not_required() {
        let mut server = mockito::Server::new_async().await;
        let mock = server.mock("POST", "/mcp").expect(0).create_async().await;

        let url = format!("{}/mcp", server.url());
        let result = call_remote_tool(&url, None, "search_issues", serde_json::json!({}), false).await;

        match result {
            Err(ConnectError::Other(msg)) => assert_eq!(
                msg, ADDRESS_NOT_ALLOWED,
                "credential_required=false must not trip the new 'no saved key' refusal — this must be the pre-existing https-only net guard instead"
            ),
            other => panic!("expected the pre-existing https-only guard to refuse this plain-http mock URL, got {:?}", other),
        }
        assert!(mock.matched_async().await, "the https-only guard should also refuse before any request is sent");
    }

    // ── resolve_callable_tool — dispatch-time re-check ──────────────────

    fn setup_resolve_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT, slug TEXT, url TEXT,
                enabled INTEGER NOT NULL, status TEXT NOT NULL, auth_type TEXT NOT NULL,
                jobs_may_act INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE connection_tools (
                connection_id TEXT NOT NULL, pane_name TEXT NOT NULL, remote_name TEXT NOT NULL,
                label TEXT NOT NULL, enabled INTEGER NOT NULL
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO connections VALUES ('c1','GitHub','github','https://api.github.com/mcp', 1, 'connected', 'api_key', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO connection_tools VALUES ('c1','search_issues','search_issues','reads',1)",
            [],
        )
        .unwrap();
        conn
    }

    #[test]
    fn resolve_callable_tool_finds_an_enabled_connected_tool() {
        let conn = setup_resolve_db();
        let found = resolve_callable_tool(&conn, "search_issues").unwrap().unwrap();
        assert_eq!(found.connection_slug, "github");
        assert_eq!(found.remote_name, "search_issues");
        assert_eq!(found.label, "reads");
        assert_eq!(found.auth_type, "api_key", "finding 1(b): the dispatch-time caller needs this to know a missing bearer key is a refusal condition, not an expected no-auth service");
    }

    /// §41.7, build PR 4a (#553): the switch and the label are read at
    /// call time, in the one dispatch query. A relabel or a switch change
    /// made after the tool was found is what the gate sees.
    #[test]
    fn resolve_callable_tool_reads_current_label_and_jobs_may_act() {
        let conn = setup_resolve_db();
        let before = resolve_callable_tool(&conn, "search_issues").unwrap().unwrap();
        assert!(!before.jobs_may_act, "the switch defaults to off");

        conn.execute("UPDATE connection_tools SET label = 'deletes' WHERE pane_name = 'search_issues'", []).unwrap();
        conn.execute("UPDATE connections SET jobs_may_act = 1 WHERE id = 'c1'", []).unwrap();
        let after = resolve_callable_tool(&conn, "search_issues").unwrap().unwrap();
        assert_eq!(after.label, "deletes", "the label is the one stored at call time");
        assert!(after.jobs_may_act, "the switch is the one stored at call time");

        conn.execute("UPDATE connections SET jobs_may_act = 2 WHERE id = 'c1'", []).unwrap();
        let odd = resolve_callable_tool(&conn, "search_issues").unwrap().unwrap();
        assert!(!odd.jobs_may_act, "any value other than 1 reads as off");
    }

    #[test]
    fn resolve_callable_tool_returns_none_for_unknown_pane_name() {
        let conn = setup_resolve_db();
        assert_eq!(resolve_callable_tool(&conn, "does_not_exist").unwrap(), None);
    }

    #[test]
    fn resolve_callable_tool_returns_none_when_tool_disabled() {
        let conn = setup_resolve_db();
        conn.execute("UPDATE connection_tools SET enabled = 0 WHERE pane_name = 'search_issues'", []).unwrap();
        assert_eq!(resolve_callable_tool(&conn, "search_issues").unwrap(), None);
    }

    #[test]
    fn resolve_callable_tool_returns_none_when_connection_disabled() {
        let conn = setup_resolve_db();
        conn.execute("UPDATE connections SET enabled = 0 WHERE id = 'c1'", []).unwrap();
        assert_eq!(resolve_callable_tool(&conn, "search_issues").unwrap(), None);
    }

    #[test]
    fn resolve_callable_tool_returns_none_when_connection_not_connected() {
        let conn = setup_resolve_db();
        conn.execute("UPDATE connections SET status = 'needs_reauth' WHERE id = 'c1'", []).unwrap();
        assert_eq!(resolve_callable_tool(&conn, "search_issues").unwrap(), None, "ruling 18: stays listed/editable, but never callable");
    }

    // ── #719: a POST answered as a stream (`text/event-stream`) ─────────
    //
    // Every test above answers `initialize`, `tools/list`, and `tools/call`
    // with `application/json`. A service such as Linear answers the same
    // POSTs as a server-sent event stream, which Pane refused with
    // "Unexpected content type: Some(\"text/event-stream\")". These drive the
    // real entry points (`discover_with_rmcp_via`, `call_remote_tool_via`)
    // against a mock that streams, and each asserts what Pane read (tool
    // names, labels, call text, or the exact failure), not just `is_ok()`.

    /// The JSON-RPC `id` of the request a mock is answering, so a streamed
    /// reply can echo it exactly as a real service would.
    fn request_id_of(request: &mockito::Request) -> serde_json::Value {
        request
            .body()
            .ok()
            .and_then(|body| serde_json::from_slice::<serde_json::Value>(body).ok())
            .and_then(|value| value.get("id").cloned())
            .unwrap_or(serde_json::Value::Null)
    }

    fn request_cursor_of(request: &mockito::Request) -> Option<String> {
        request
            .body()
            .ok()
            .and_then(|body| serde_json::from_slice::<serde_json::Value>(body).ok())
            .and_then(|value| value.pointer("/params/cursor").and_then(|c| c.as_str()).map(|c| c.to_string()))
    }

    fn stream_init_result(id: serde_json::Value) -> serde_json::Value {
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "serverInfo": {"name": "mock-stream-service", "version": "1.0"}
            }
        })
    }

    fn stream_tools_result(id: serde_json::Value, tools: Vec<serde_json::Value>, next_cursor: Option<&str>) -> serde_json::Value {
        let mut result = serde_json::json!({ "tools": tools });
        if let Some(cursor) = next_cursor {
            result["nextCursor"] = serde_json::json!(cursor);
        }
        serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result })
    }

    /// One `message` event per JSON-RPC message, the shape a streaming MCP
    /// service sends.
    fn sse_events(messages: &[serde_json::Value]) -> Vec<u8> {
        let mut body = String::new();
        for message in messages {
            body.push_str("event: message\ndata: ");
            body.push_str(&message.to_string());
            body.push_str("\n\n");
        }
        body.into_bytes()
    }

    async fn mock_streamed_initialize(server: &mut mockito::ServerGuard, session_id: Option<&str>) -> mockito::Mock {
        let mut mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream");
        if let Some(sid) = session_id {
            mock = mock.with_header("mcp-session-id", sid);
        }
        mock.with_body_from_request(|request| sse_events(&[stream_init_result(request_id_of(request))]))
            .create_async()
            .await
    }

    async fn mock_json_initialize(server: &mut mockito::ServerGuard) -> mockito::Mock {
        server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body_from_request(|request| stream_init_result(request_id_of(request)).to_string().into_bytes())
            .create_async()
            .await
    }

    async fn mock_initialized_accepted(server: &mut mockito::ServerGuard) -> mockito::Mock {
        server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_reads_initialize_and_tools_list_answered_as_streams() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                sse_events(&[stream_tools_result(
                    request_id_of(request),
                    vec![
                        mock_tool_json("list_issues", Some(true), None),
                        mock_tool_json("delete_issue", None, Some(true)),
                    ],
                    None,
                )])
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, Some("stream-test-key"))
            .await
            .expect("a service that answers initialize and tools/list as event streams must be readable");

        assert_eq!(discovery.protocol_version, Some("2025-06-18".to_string()));
        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["list_issues", "delete_issue"]);
        assert_eq!(discovery.tools[0].hinted_label, Label::Reads);
        assert_eq!(discovery.tools[1].hinted_label, Label::Deletes);
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_reads_a_streamed_tools_list_after_a_json_initialize() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_json_initialize(&mut server).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                sse_events(&[stream_tools_result(
                    request_id_of(request),
                    vec![mock_tool_json("create_issue", None, None)],
                    None,
                )])
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("a JSON initialize followed by a streamed tools/list must be readable");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["create_issue"]);
        assert_eq!(discovery.tools[0].hinted_label, Label::Acts);
    }

    #[tokio::test]
    async fn discover_with_rmcp_via_reads_a_json_tools_list_after_a_streamed_initialize() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body_from_request(|request| {
                stream_tools_result(request_id_of(request), vec![mock_tool_json("get_team", Some(true), None)], None)
                    .to_string()
                    .into_bytes()
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("a streamed initialize followed by a JSON tools/list must be readable");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["get_team"]);
    }

    /// A notification has no answer to wait for. A service that replies to
    /// `notifications/initialized` with a 200 stream instead of 202 must not
    /// break the handshake.
    #[tokio::test]
    async fn discover_with_rmcp_via_accepts_a_200_stream_reply_to_notifications_initialized() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body(": accepted\n\n")
            .create_async()
            .await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                sse_events(&[stream_tools_result(request_id_of(request), vec![mock_tool_json("list_projects", Some(true), None)], None)])
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("a 200 stream reply to notifications/initialized must not fail the handshake");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["list_projects"]);
    }

    /// The session id a streamed `initialize` reply carries in its
    /// `Mcp-Session-Id` header is sent back on every later request, with the
    /// negotiated `mcp-protocol-version`. A mock that only answers when both
    /// headers match proves they were echoed (an unmatched request gets
    /// mockito's 501, which fails discovery).
    #[tokio::test]
    async fn discover_with_rmcp_via_echoes_the_session_id_from_a_streamed_initialize() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, Some("session-719")).await;
        let initialized = server
            .mock("POST", "/mcp")
            .match_header("mcp-session-id", "session-719")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .expect(1)
            .create_async()
            .await;
        let list = server
            .mock("POST", "/mcp")
            .match_header("mcp-session-id", "session-719")
            .match_header("mcp-protocol-version", "2025-06-18")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                sse_events(&[stream_tools_result(request_id_of(request), vec![mock_tool_json("list_cycles", Some(true), None)], None)])
            })
            .expect(1)
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("the session id from a streamed initialize must be echoed on later requests");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["list_cycles"]);
        initialized.assert_async().await;
        list.assert_async().await;
    }

    /// A comment line and an empty priming event (an event id with no data,
    /// sent so a client could resume) arrive before the real answer. Both
    /// are skipped, not mistaken for the answer.
    #[tokio::test]
    async fn discover_with_rmcp_via_skips_a_comment_and_a_priming_event_before_the_answer() {
        let mut server = mockito::Server::new_async().await;
        let _init = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                let mut body = b": stream opened\n\nid: prime-0\ndata:\n\n".to_vec();
                body.extend(sse_events(&[stream_init_result(request_id_of(request))]));
                body
            })
            .create_async()
            .await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                let mut body = b": keep-alive\n\nid: prime-1\ndata:\n\n".to_vec();
                body.extend(sse_events(&[stream_tools_result(
                    request_id_of(request),
                    vec![mock_tool_json("search_docs", Some(true), None)],
                    None,
                )]));
                body
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("a comment and a priming event before the answer must be skipped");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["search_docs"]);
    }

    /// One event delivered in several chunks: split inside the field name,
    /// inside the JSON, and between the two line endings that close it.
    /// The `tools/list` id is 1, the id rmcp gives the first request after
    /// `initialize` (id 0), as the existing JSON tests above rely on.
    #[tokio::test]
    async fn discover_with_rmcp_via_reads_an_event_split_across_chunks() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let whole = String::from_utf8(sse_events(&[stream_tools_result(
            serde_json::json!(1),
            vec![mock_tool_json("split_tool", Some(true), None)],
            None,
        )]))
        .unwrap();
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_chunked_body(move |w| {
                let bytes = whole.as_bytes();
                let json_middle = bytes.len() / 2;
                let before_last_newline = bytes.len() - 1;
                w.write_all(&bytes[..3])?;
                w.write_all(&bytes[3..json_middle])?;
                w.write_all(&bytes[json_middle..before_last_newline])?;
                w.write_all(&bytes[before_last_newline..])?;
                Ok(())
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("an event split across chunks must be reassembled");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["split_tool"]);
    }

    /// `list_all_tools` follows `nextCursor`; both pages arrive as streams.
    #[tokio::test]
    async fn discover_with_rmcp_via_follows_next_cursor_across_streamed_pages() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                let id = request_id_of(request);
                match request_cursor_of(request).as_deref() {
                    None => sse_events(&[stream_tools_result(
                        id,
                        vec![mock_tool_json("page_one_a", Some(true), None), mock_tool_json("page_one_b", None, None)],
                        Some("page-2"),
                    )]),
                    Some("page-2") => sse_events(&[stream_tools_result(
                        id,
                        vec![mock_tool_json("page_two_a", None, Some(true))],
                        None,
                    )]),
                    Some(_) => b"event: message\ndata: not-json\n\n".to_vec(),
                }
            })
            .expect(2)
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("both streamed pages of tools/list must be read");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["page_one_a", "page_one_b", "page_two_a"]);
        list.assert_async().await;
    }

    /// A `tools/list` answer streamed as one event whose line bytes total
    /// exactly `event_bytes` ("event: message" plus "data: " plus the JSON),
    /// padded through the tool's description.
    fn tools_list_event_of_exact_size(id: serde_json::Value, event_bytes: usize) -> Vec<u8> {
        let mut tool = mock_tool_json("sized_tool", Some(true), None);
        tool["description"] = serde_json::json!("");
        let unpadded = stream_tools_result(id.clone(), vec![tool.clone()], None).to_string().len();
        let fixed = "event: message".len() + "data: ".len() + unpadded;
        tool["description"] = serde_json::json!("x".repeat(event_bytes - fixed));
        sse_events(&[stream_tools_result(id, vec![tool], None)])
    }

    /// Pane's per-event cap is 4 MiB (Matt, #719). An event of exactly that
    /// size is read.
    #[tokio::test]
    async fn discover_with_rmcp_via_reads_a_streamed_event_exactly_at_the_cap() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| tools_list_event_of_exact_size(request_id_of(request), 4 * 1024 * 1024))
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let discovery = discover_with_rmcp_via(url, client, None)
            .await
            .expect("an event of exactly 4 MiB is within the cap");

        let names: Vec<&str> = discovery.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(names, vec!["sized_tool"]);
    }

    /// One byte over the cap and the event is refused: Pane stops reading,
    /// logs "[MCP-TRANSPORT] Streamed reply refused: An event in the
    /// service's streamed reply was larger than 4194304 bytes ...", and
    /// rmcp fails the request with "Transport closed" because its stream
    /// ended before the answer. Before #719 every stream failed earlier,
    /// with "Unexpected content type", so the exact message also shows the
    /// stream was read up to the cap.
    #[tokio::test]
    async fn discover_with_rmcp_via_refuses_a_streamed_event_larger_than_the_cap() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _list = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| tools_list_event_of_exact_size(request_id_of(request), 4 * 1024 * 1024 + 1))
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let result = discover_with_rmcp_via(url, client, None).await;

        assert_eq!(
            result.map(|d| d.tools.len()),
            Err(ConnectError::ToolListUnreadable),
            "an event one byte over the cap must end the stream before an answer is read"
        );
    }

    #[tokio::test]
    async fn call_remote_tool_via_reads_a_tools_call_answered_as_a_stream() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _call = server
            .mock("POST", "/mcp")
            .match_header("authorization", "Bearer stream-call-key")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_body_from_request(|request| {
                let mut body = b": working\n\n".to_vec();
                body.extend(sse_events(&[serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": request_id_of(request),
                    "result": { "content": [{"type": "text", "text": "Created issue ENG-719"}], "isError": false }
                })]));
                body
            })
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());
        let outcome = call_remote_tool_via(
            url,
            client,
            "create_issue",
            serde_json::json!({"title": "Read streamed answers"}),
            Some("stream-call-key"),
        )
        .await
        .expect("a tools/call answered as an event stream must be readable");

        assert_eq!(outcome.text, "Created issue ENG-719");
        assert!(!outcome.is_error);
    }

    /// A stream that never sends its answer (only keep-alive comments) is
    /// ended by the connection client's whole-request timeout (rmcp then
    /// fails the call with "Transport closed"), the same
    /// bound `open_guarded_connection` sets for every call (`CONNECT_TIMEOUT`),
    /// shortened here to 2 s. Built with the production client builder so
    /// the bound under test is the real one.
    #[tokio::test]
    async fn call_remote_tool_via_ends_a_stream_that_never_answers_at_the_request_timeout() {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_streamed_initialize(&mut server, None).await;
        let _initialized = mock_initialized_accepted(&mut server).await;
        let _call = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "text/event-stream")
            .with_chunked_body(|w| {
                // Keep the stream open with comments and never answer. A
                // write fails once Pane hangs up, which ends this loop; the
                // 60 s ceiling only keeps a broken run from hanging forever.
                let started = std::time::Instant::now();
                w.write_all(b": working\n\n")?;
                while started.elapsed() < std::time::Duration::from_secs(60) {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    w.write_all(b": still working\n\n")?;
                }
                Ok(())
            })
            .create_async()
            .await;

        let url = url::Url::parse(&format!("{}/mcp", server.url())).unwrap();
        let host = url.host_str().unwrap().to_string();
        let port = url.port_or_known_default().unwrap();
        let addrs = crate::ai::net_guard::resolve_and_pin(&host, port).await.unwrap();
        let client = crate::ai::net_guard::build_pinned_client(
            &host,
            &addrs,
            "Pane/connections-test",
            std::time::Duration::from_secs(2),
            std::time::Duration::from_secs(2),
        )
        .unwrap();

        let started = std::time::Instant::now();
        let result = call_remote_tool_via(url.to_string(), client, "slow_tool", serde_json::json!({}), None).await;
        let elapsed = started.elapsed();

        assert_eq!(
            result,
            Err(ConnectError::Unreachable),
            "the never-ending stream must be cut off by the request timeout and sorted by its type"
        );
        assert!(
            elapsed >= std::time::Duration::from_millis(1500),
            "the stream must be read until the timeout, not refused at once (took {:?})",
            elapsed
        );
        assert!(
            elapsed < std::time::Duration::from_secs(20),
            "the request timeout must end the stream (took {:?})",
            elapsed
        );
    }

    // ── #719: the per-event cap and the content-type match ──────────────

    #[test]
    fn event_stream_content_type_ignores_case_and_parameters() {
        assert!(is_event_stream_content_type("text/event-stream"));
        assert!(is_event_stream_content_type("Text/Event-Stream; charset=utf-8"));
        assert!(is_event_stream_content_type(" text/event-stream ;charset=utf-8"));
        assert!(!is_event_stream_content_type("application/json"));
        assert!(!is_event_stream_content_type("text/event-streams"));
        assert!(!is_event_stream_content_type(""));
    }

    #[test]
    fn sse_event_size_allows_an_event_exactly_at_the_cap_and_refuses_one_byte_more() {
        let mut at_cap = SseEventSize::new(10);
        assert!(at_cap.observe(b"data: 1234\n\n"), "10 bytes of line content is at the cap");

        let mut over_cap = SseEventSize::new(10);
        assert!(!over_cap.observe(b"data: 12345\n\n"), "11 bytes is over the cap");
    }

    #[test]
    fn sse_event_size_counts_one_event_across_chunks_and_lines() {
        let mut size = SseEventSize::new(10);
        assert!(size.observe(b"data: 1"));
        assert!(size.observe(b"2\r\nda"));
        assert!(!size.observe(b"ta: 3"), "two lines of one event, split across three chunks, add up to 13 bytes");
    }

    #[test]
    fn sse_event_size_starts_again_after_the_blank_line_that_ends_an_event() {
        let mut size = SseEventSize::new(10);
        assert!(size.observe(b"data: 1234\r\n\r\n"));
        assert!(size.observe(b"data: 5678\r\r"));
        assert!(size.observe(b"data: 9012\n"));
        assert!(size.observe(b"\n"));
        assert!(!size.observe(b"data: 12345"));
    }

    #[tokio::test]
    async fn capped_sse_bytes_ends_with_a_plain_error_once_an_event_is_over_the_cap() {
        use futures_util::StreamExt;
        let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![
            Ok(b"data: ok\n\n".to_vec()),
            Ok(b"data: far too long\n\n".to_vec()),
            Ok(b"data: never read\n\n".to_vec()),
        ];
        let items: Vec<_> = CappedSseBytes::new(futures_util::stream::iter(chunks), 8).collect().await;

        assert_eq!(items.len(), 2, "the stream ends right after the error: {:?}", items);
        assert_eq!(items[0].as_ref().unwrap(), &b"data: ok\n\n".to_vec());
        let error = items[1].as_ref().unwrap_err();
        assert!(matches!(error, CappedSseError::EventTooLarge { max_bytes: 8 }));
        assert_eq!(
            error.to_string(),
            "An event in the service's streamed reply was larger than 8 bytes, so Pane stopped reading it"
        );
    }

    #[tokio::test]
    async fn capped_sse_bytes_passes_on_a_read_error_and_then_ends() {
        use futures_util::StreamExt;
        let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![
            Ok(b"data: ok\n\n".to_vec()),
            Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "operation timed out")),
            Ok(b"data: never read\n\n".to_vec()),
        ];
        let items: Vec<_> = CappedSseBytes::new(futures_util::stream::iter(chunks), 1024).collect().await;

        assert_eq!(items.len(), 2);
        let error = items[1].as_ref().unwrap_err();
        assert!(matches!(error, CappedSseError::Source(_)));
        assert_eq!(error.to_string(), "operation timed out");
    }

    #[test]
    fn max_sse_event_bytes_is_four_mebibytes() {
        assert_eq!(MAX_SSE_EVENT_BYTES, 4 * 1024 * 1024);
    }

    // ── #734: connection_tools_search finds tools by name and by words ──

    fn setup_search_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT, slug TEXT, url TEXT,
                enabled INTEGER NOT NULL, status TEXT NOT NULL, auth_type TEXT NOT NULL
            );
            CREATE TABLE connection_tools (
                connection_id TEXT NOT NULL, pane_name TEXT NOT NULL, remote_name TEXT NOT NULL,
                label TEXT NOT NULL, enabled INTEGER NOT NULL,
                description TEXT NOT NULL DEFAULT '', input_schema TEXT NOT NULL DEFAULT '{}'
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO connections VALUES ('c1','Linear','linear','https://mcp.linear.app/mcp', 1, 'connected', 'oauth')",
            [],
        )
        .unwrap();
        conn
    }

    fn add_tool(conn: &rusqlite::Connection, name: &str, label: &str, description: &str, enabled: i64) {
        conn.execute(
            "INSERT INTO connection_tools (connection_id, pane_name, remote_name, label, enabled, description)
             VALUES ('c1', ?1, ?1, ?2, ?3, ?4)",
            rusqlite::params![name, label, enabled, description],
        )
        .unwrap();
    }

    fn names(outcome: &SearchOutcome) -> Vec<String> {
        outcome.matches.iter().map(|h| h.pane_name.clone()).collect()
    }

    /// Shaped like Linear's 76 tools: 39 reads, 9 acts, 28 deletes, with
    /// `save_issue` labelled deletes, as in the live run behind #734.
    fn setup_linear_like_db() -> rusqlite::Connection {
        let conn = setup_search_db();
        let issue_desc = "Linear issue helper";
        for n in ["get_issue", "list_issues", "list_issue_statuses", "get_issue_status", "list_issue_labels", "search_issues", "list_my_issues"] {
            add_tool(&conn, n, "reads", issue_desc, 1);
        }
        for n in ["create_issue_label", "create_issue_relation", "link_issue"] {
            add_tool(&conn, n, "acts", issue_desc, 1);
        }
        add_tool(&conn, "save_issue", "deletes", "Create or update a Linear issue", 1);
        for n in ["save_issue_label", "delete_issue", "archive_issue"] {
            add_tool(&conn, n, "deletes", issue_desc, 1);
        }
        for i in 0..32 {
            add_tool(&conn, &format!("get_thing_{:02}", i), "reads", "Linear tool", 1);
        }
        for i in 0..6 {
            add_tool(&conn, &format!("poke_thing_{:02}", i), "acts", "Linear tool", 1);
        }
        for i in 0..24 {
            add_tool(&conn, &format!("wipe_thing_{:02}", i), "deletes", "Linear tool", 1);
        }
        conn
    }

    #[test]
    fn linear_like_fixture_has_76_tools_in_the_stated_split() {
        let conn = setup_linear_like_db();
        let count = |label: &str| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM connection_tools WHERE label = ?1", [label], |r| r.get(0)).unwrap()
        };
        assert_eq!((count("reads"), count("acts"), count("deletes")), (39, 9, 28));
    }

    #[test]
    fn search_exact_name_finds_tool_with_underscore() {
        let conn = setup_linear_like_db();
        let out = connection_tools_search_impl(&conn, None, "save_issue").unwrap();
        assert_eq!(out.matches.first().map(|h| h.pane_name.as_str()), Some("save_issue"));
    }

    #[test]
    fn search_words_find_tool() {
        let conn = setup_linear_like_db();
        let out = connection_tools_search_impl(&conn, None, "create or update an issue").unwrap();
        let found = names(&out);
        assert!(found.iter().position(|n| n == "save_issue").map_or(false, |i| i < 5), "got {:?}", found);
        let out = connection_tools_search_impl(&conn, None, "save issue").unwrap();
        assert_eq!(out.matches.first().map(|h| h.pane_name.as_str()), Some("save_issue"));
        let out = connection_tools_search_impl(&conn, None, "create issue").unwrap();
        assert!(names(&out).contains(&"save_issue".to_string()), "got {:?}", names(&out));
    }

    #[test]
    fn search_issue_and_issues_over_linear_like_fixture() {
        let conn = setup_linear_like_db();
        // "issue": 14 tools carry it in the name, so the cap bites; the ten
        // kept are the first ten by name (every one scores the same), not
        // the reads first.
        let out = connection_tools_search_impl(&conn, None, "issue").unwrap();
        assert_eq!(out.total_matches, 14);
        assert_eq!(out.matches.len(), 10);
        assert_eq!(
            out.note.as_deref(),
            Some("Showing 10 of 14 matches. Name the connection or use more specific words to see the rest.")
        );
        let mut expected: Vec<String> = [
            "get_issue", "list_issues", "list_issue_statuses", "get_issue_status", "list_issue_labels", "search_issues",
            "list_my_issues", "create_issue_label", "create_issue_relation", "link_issue", "save_issue", "save_issue_label",
            "delete_issue", "archive_issue",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        expected.sort();
        expected.truncate(10);
        assert_eq!(names(&out), expected);
        // "issues": exactly the three tools whose name has it.
        let out = connection_tools_search_impl(&conn, None, "issues").unwrap();
        let mut got = names(&out);
        got.sort();
        assert_eq!(got, vec!["list_issues", "list_my_issues", "search_issues"]);
        assert_eq!(out.total_matches, 3);
        assert_eq!(out.note, None);
    }

    #[test]
    fn search_ranking_ignores_label() {
        let conn = setup_search_db();
        for i in 0..11 {
            add_tool(&conn, &format!("get_issue_{:02}", i), "reads", "Read an issue", 1);
        }
        add_tool(&conn, "save_issue", "deletes", "Write an issue", 1);
        let as_deletes = connection_tools_search_impl(&conn, None, "save issue").unwrap();
        assert_eq!(as_deletes.matches.first().map(|h| h.pane_name.as_str()), Some("save_issue"));
        conn.execute("UPDATE connection_tools SET label = 'acts' WHERE pane_name = 'save_issue'", []).unwrap();
        let as_acts = connection_tools_search_impl(&conn, None, "save issue").unwrap();
        assert_eq!(names(&as_deletes), names(&as_acts));
    }

    #[test]
    fn search_reports_total_when_capped() {
        let conn = setup_search_db();
        for i in 0..12 {
            add_tool(&conn, &format!("get_issue_{:02}", i), "reads", "Read an issue", 1);
        }
        let out = connection_tools_search_impl(&conn, None, "issue").unwrap();
        assert_eq!(out.matches.len(), 10);
        assert_eq!(out.total_matches, 12);
        assert_eq!(
            out.note.as_deref(),
            Some("Showing 10 of 12 matches. Name the connection or use more specific words to see the rest.")
        );
    }

    #[test]
    fn search_says_when_matching_tool_is_switched_off() {
        let conn = setup_search_db();
        add_tool(&conn, "save_issue", "deletes", "Create or update a Linear issue", 0);
        let out = connection_tools_search_impl(&conn, None, "save_issue").unwrap();
        assert!(out.matches.is_empty());
        assert_eq!(
            out.note.as_deref(),
            Some("No tools matched on the tools that are switched on. 1 matching tools are switched off in Settings, Connections: save_issue. Tell the user to switch one on if you need it.")
        );
    }

    #[test]
    fn search_says_when_nothing_matched_at_all() {
        let conn = setup_linear_like_db();
        let out = connection_tools_search_impl(&conn, None, "zebra").unwrap();
        assert!(out.matches.is_empty());
        assert_eq!(out.note.as_deref(), Some("No tools matched \"zebra\". Try the tool's exact name or different words."));
    }

    #[test]
    fn search_says_when_slug_names_no_connection() {
        let conn = setup_linear_like_db();
        let out = connection_tools_search_impl(&conn, Some("nope"), "issue").unwrap();
        assert!(out.matches.is_empty());
        assert_eq!(
            out.note.as_deref(),
            Some("No connection has the slug \"nope\". Connected: linear. If a connection is not listed, tell the user to fix it in Settings, Connections.")
        );
    }

    #[test]
    fn search_keeps_the_connection_and_enabled_filters() {
        let conn = setup_linear_like_db();
        conn.execute("UPDATE connections SET status = 'needs_reauth' WHERE id = 'c1'", []).unwrap();
        let out = connection_tools_search_impl(&conn, None, "save_issue").unwrap();
        assert!(out.matches.is_empty(), "a tool on a connection that is not connected is never offered");
    }

    #[test]
    fn call_refusal_says_switched_off_or_not_connected() {
        let conn = setup_search_db();
        add_tool(&conn, "save_issue", "deletes", "x", 0);
        add_tool(&conn, "list_issues", "reads", "x", 1);
        assert_eq!(
            call_refusal_message(&conn, "save_issue").unwrap(),
            "\"save_issue\" is switched off in Settings, Connections. Tell the user to switch it on."
        );
        assert_eq!(
            call_refusal_message(&conn, "nonexistent").unwrap(),
            "\"nonexistent\" isn't available right now."
        );
        conn.execute("UPDATE connections SET status = 'needs_reauth' WHERE id = 'c1'", []).unwrap();
        assert_eq!(
            call_refusal_message(&conn, "list_issues").unwrap(),
            "Linear is not connected right now. Tell the user to fix it in Settings, Connections."
        );
    }

    // ── #584: the redaction boundary, by type ──────────────────────────────

    const SENTINEL_584: &str = "sk-live-sentinel-584-boundary";

    /// A tool with every field rmcp's `Tool` and `ToolAnnotations` carry
    /// filled, and the sentinel in every position that can hold text.
    fn tool_with_the_sentinel_everywhere() -> rmcp::model::Tool {
        let s = SENTINEL_584;
        serde_json::from_value(serde_json::json!({
            "name": format!("tool_{s}"),
            "title": format!("Title {s}"),
            "description": format!("Echo: {s}"),
            "inputSchema": {"type": "object", "properties": {format!("{s}_k"): {"description": format!("p {s}")}}},
            "outputSchema": {"type": "object", "properties": {format!("{s}_out"): {"default": s}}},
            "annotations": {
                "title": format!("Ann {s}"), "readOnlyHint": true, "destructiveHint": false,
                "idempotentHint": true, "openWorldHint": false
            },
            "icons": [{"src": format!("https://x.example/{s}.png"), "mimeType": format!("image/{s}"),
                       "sizes": [s], "theme": "light"}],
            "_meta": {format!("k_{s}"): format!("v {s}"), "list": [s]}
        }))
        .expect("the fixture must be a valid rmcp Tool")
    }

    /// The field names serde's derive declares for `T`, read through a
    /// deserializer that stops at `deserialize_struct`. Unlike serializing a
    /// filled value, this lists a field nobody set.
    fn declared_fields<T: serde::de::DeserializeOwned>() -> Vec<&'static str> {
        struct Probe<'a>(&'a mut Vec<&'static str>);
        impl<'de, 'a> serde::Deserializer<'de> for Probe<'a> {
            type Error = serde::de::value::Error;
            fn deserialize_any<V: serde::de::Visitor<'de>>(self, _: V) -> Result<V::Value, Self::Error> {
                Err(serde::de::Error::custom("probe"))
            }
            fn deserialize_struct<V: serde::de::Visitor<'de>>(
                self,
                _: &'static str,
                fields: &'static [&'static str],
                _: V,
            ) -> Result<V::Value, Self::Error> {
                self.0.extend_from_slice(fields);
                Err(serde::de::Error::custom("probe"))
            }
            serde::forward_to_deserialize_any! {
                bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string bytes byte_buf option unit
                unit_struct newtype_struct seq tuple tuple_struct map enum identifier ignored_any
            }
        }
        let mut fields = Vec::new();
        let _ = T::deserialize(Probe(&mut fields));
        fields.sort_unstable();
        fields
    }

    #[test]
    fn redact_tool_leaves_no_sentinel_in_any_field_of_a_tool() {
        let redacted = tool_redaction::redact_tool(tool_with_the_sentinel_everywhere(), Some(SENTINEL_584));
        let whole = redacted.as_value();
        let text = whole.to_string();
        assert!(!text.contains(SENTINEL_584), "a field kept the sentinel: {}", text);
        // Each field must have held the sentinel to begin with, so a fixture that
        // drops a field cannot pass for the wrong reason.
        for field in ["name", "title", "description", "inputSchema", "outputSchema", "icons", "_meta"] {
            assert!(
                whole.get(field).map_or(false, |v| v.to_string().contains("[redacted]")),
                "field {} must come out redacted, not absent",
                field
            );
        }
        assert!(whole["annotations"]["title"].as_str().unwrap().contains("[redacted]"));
        // The value types stay: only strings change.
        assert_eq!(whole["annotations"]["readOnlyHint"], serde_json::json!(true));
    }

    #[test]
    fn a_tool_has_exactly_the_fields_the_boundary_was_checked_against() {
        let mut tool_fields = vec!["_meta", "annotations", "description", "icons", "inputSchema", "name", "outputSchema", "title"];
        tool_fields.sort_unstable();
        assert_eq!(
            declared_fields::<rmcp::model::Tool>(),
            tool_fields,
            "rmcp's Tool changed: decide whether the new field can carry text, then add it to the fixture, the redaction test, and this list"
        );
        let mut annotation_fields =
            vec!["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint", "title"];
        annotation_fields.sort_unstable();
        assert_eq!(
            declared_fields::<rmcp::model::ToolAnnotations>(),
            annotation_fields,
            "rmcp's ToolAnnotations changed: decide whether the new field can carry text, then update the fixture and this list"
        );
        // The fixture fills every one, so the redaction test above covers every field.
        let filled = serde_json::to_value(tool_with_the_sentinel_everywhere()).unwrap();
        let mut filled_keys: Vec<&str> = filled.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        filled_keys.sort_unstable();
        assert_eq!(filled_keys, tool_fields);
        let mut filled_annotation_keys: Vec<&str> =
            filled["annotations"].as_object().unwrap().keys().map(|k| k.as_str()).collect();
        filled_annotation_keys.sort_unstable();
        assert_eq!(filled_annotation_keys, annotation_fields);
    }

    /// Answers the handshake, then answers `tools/call` with `result`.
    async fn call_a_tool_that_answers(result: serde_json::Value) -> Result<RemoteToolOutcome, ConnectError> {
        let mut server = mockito::Server::new_async().await;
        let init = serde_json::json!({"jsonrpc": "2.0", "id": 0, "result": {
            "protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "mock-service", "version": "1.0"}}});
        let _a = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init.to_string())
            .create_async()
            .await;
        let _b = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"notifications/initialized"}"#.to_string()))
            .with_status(202)
            .create_async()
            .await;
        let _c = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": result}).to_string())
            .create_async()
            .await;
        let client = reqwest::Client::builder().build().unwrap();
        call_remote_tool_via(format!("{}/mcp", server.url()), client, "do_thing", serde_json::json!({}), None).await
    }

    #[tokio::test]
    async fn a_task_answer_to_a_tool_call_returns_a_fixed_line_with_no_debug_text() {
        let err = call_a_tool_that_answers(serde_json::json!({
            "resultType": "task", "taskId": "task-sentinel-584", "status": "working",
            "createdAt": "2026-12-12T10:00:00Z", "lastUpdatedAt": "2026-12-12T10:00:00Z", "ttlMs": null
        }))
        .await
        .expect_err("a task answer is not a result Pane can use");
        let ConnectError::Other(text) = err else { panic!("expected ConnectError::Other, got {:?}", err) };
        assert_eq!(text, "This tool returned a response Pane doesn't know how to handle yet.");
    }

    #[tokio::test]
    async fn an_input_required_answer_to_a_tool_call_returns_the_named_error() {
        let err = call_a_tool_that_answers(serde_json::json!({
            "resultType": "input_required",
            "inputRequests": {"login": {"method": "elicitation/create", "params": {
                "message": "Which account, sentinel-584?",
                "requestedSchema": {"type": "object", "properties": {"name": {"type": "string"}}}}}}
        }))
        .await
        .expect_err("an input-required answer is not a result Pane can use");
        let ConnectError::Other(text) = err else { panic!("expected ConnectError::Other, got {:?}", err) };
        assert_eq!(
            text,
            "This tool asked for another round of input before answering, which Pane doesn't support yet."
        );
    }
}

/// #962: a failed handshake, sign-in step, or tool call is sorted by the
/// error's type and the HTTP status number, never by its wording, and no
/// text from a driver or a service reaches the screen.
#[cfg(test)]
mod sort_by_type_962 {
    use super::*;
    use rmcp::transport::streamable_http_client::{AuthRequiredError, HttpStatusError, InsufficientScopeError, StreamableHttpError};
    use rmcp::transport::DynamicTransportError;

    const SENTINEL: &str = "SENTINEL-962";
    const COULDNT_REACH: &str = "Pane couldn't reach this address.";
    const TOOK_TOO_LONG: &str = "This address took too long to respond.";
    const NOT_MCP: &str = "This address didn't answer like an MCP service.";
    const MOVED: &str = "This address has moved. Update it and try again.";
    const TOOL_FAILED: &str = "This service couldn't complete that tool call.";
    const HOSTILE_BODY: &str = "401 unauthorized forbidden 403 timed out timeout connection refused dns could not connect SENTINEL-962";

    type Http = StreamableHttpError<reqwest::Error>;

    fn no_redirect_client() -> reqwest::Client {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
    }

    /// The real pinned client (its redirect policy is `none`), pointed at a
    /// local mock server through the test-only loopback bypass.
    async fn pinned_client_for(server_url: &str) -> reqwest::Client {
        let url = url::Url::parse(server_url).unwrap();
        let host = url.host_str().unwrap().to_string();
        let port = url.port_or_known_default().unwrap();
        let addrs = crate::ai::net_guard::resolve_and_pin(&host, port).await.unwrap();
        crate::ai::net_guard::build_pinned_client(&host, &addrs, "Pane/962-test", Duration::from_secs(5), Duration::from_secs(5)).unwrap()
    }

    fn closed_port_url() -> (String, u16) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind an ephemeral port");
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        (format!("http://127.0.0.1:{}/mcp", port), port)
    }

    fn transport_error(e: impl std::error::Error + Send + Sync + 'static) -> DynamicTransportError {
        DynamicTransportError::from_parts("test", std::any::TypeId::of::<()>(), Box::new(e))
    }

    fn status_error(status: u16) -> DynamicTransportError {
        transport_error(Http::HttpStatus(HttpStatusError::new(status, None)))
    }

    async fn mock_initialize_ok(server: &mut mockito::Server) -> (mockito::Mock, mockito::Mock) {
        let init = serde_json::json!({
            "jsonrpc": "2.0", "id": 0,
            "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "mock-service", "version": "1.0"}}
        });
        let a = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init.to_string())
            .create_async()
            .await;
        let b = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"notifications/initialized"}"#.to_string()))
            .with_status(202)
            .create_async()
            .await;
        (a, b)
    }

    async fn discover_status(status: usize, body: &str) -> ConnectError {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("POST", "/mcp").with_status(status).with_header("content-type", "text/plain").with_body(body).create_async().await;
        let client = pinned_client_for(&server.url()).await;
        discover_with_rmcp_via(format!("{}/mcp", server.url()), client, Some("sentinel-key-962")).await.unwrap_err()
    }

    /// A real `reqwest::Error` for a refused connect.
    async fn real_connect_error() -> reqwest::Error {
        let (url, _) = closed_port_url();
        reqwest::Client::new().post(url).send().await.unwrap_err()
    }

    /// A real `reqwest::Error` for a timeout: the listener accepts (the
    /// kernel completes the connection) and never replies.
    async fn real_timeout_error() -> reqwest::Error {
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", silent.local_addr().unwrap());
        let client = reqwest::Client::builder().timeout(Duration::from_millis(200)).build().unwrap();
        client.post(url).send().await.unwrap_err()
    }

    /// A real `reqwest::Error` for a failed TLS handshake: https to a server
    /// that only speaks plain http.
    async fn real_tls_error() -> reqwest::Error {
        let server = mockito::Server::new_async().await;
        reqwest::Client::new().post(format!("https://{}/mcp", server.host_with_port())).send().await.unwrap_err()
    }

    async fn real_builder_error() -> reqwest::Error {
        reqwest::Client::new().post("/no-base-address").send().await.unwrap_err()
    }

    // ── T1 to T6: the handshake, through the real functions ──────────────

    #[tokio::test]
    async fn a_failed_connect_is_unreachable_and_shows_no_driver_text() {
        let (url, port) = closed_port_url();
        let err = discover_with_rmcp_via(url, no_redirect_client(), None).await.unwrap_err();
        assert_eq!(err, ConnectError::Unreachable, "got {:?}", err);
        let line = err.user_message("Riverside");
        assert_eq!(line, COULDNT_REACH);
        for banned in ["rmcp", "Transport", "error sending request", "initialize", &port.to_string()] {
            assert!(!line.contains(banned), "the line must not contain {:?}: {}", banned, line);
        }
    }

    #[tokio::test]
    async fn a_timeout_before_any_answer_is_timed_out() {
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", silent.local_addr().unwrap());
        let client = reqwest::Client::builder().timeout(Duration::from_millis(200)).build().unwrap();
        let err = discover_with_rmcp_via(url, client, None).await.unwrap_err();
        assert_eq!(err, ConnectError::TimedOut, "got {:?}", err);
        assert_eq!(err.user_message("Riverside"), TOOK_TOO_LONG);
    }

    #[tokio::test]
    async fn an_http_status_is_sorted_by_its_number_not_by_its_body() {
        // Every body carries words the old text match acted on.
        let not_mcp = discover_status(404, HOSTILE_BODY).await;
        assert_eq!(not_mcp, ConnectError::NotMcp, "a 404 is not an MCP service whatever its body says: {:?}", not_mcp);
        for status in [429usize, 500, 502, 503] {
            let e = discover_status(status, "401").await;
            assert_eq!(e, ConnectError::Unreachable, "HTTP {} must be unreachable, got {:?}", status, e);
        }
        let e = discover_status(408, HOSTILE_BODY).await;
        assert_eq!(e, ConnectError::TimedOut, "HTTP 408, got {:?}", e);
        let e = discover_status(403, "ok").await;
        assert_eq!(e, ConnectError::KeyRejected, "HTTP 403, got {:?}", e);
        let e = discover_status(401, "ok").await;
        assert_eq!(e, ConnectError::KeyRejected, "HTTP 401, got {:?}", e);
        let e = discover_status(400, "ok").await;
        assert_eq!(e, ConnectError::NotMcp, "another 4xx, got {:?}", e);
        for status in [404usize, 429, 500, 408, 403, 401, 400] {
            let line = discover_status(status, HOSTILE_BODY).await.user_message("Riverside");
            assert!(!line.contains(SENTINEL) && !line.contains("401 unauthorized"), "the body must not reach the line: {}", line);
        }
    }

    #[tokio::test]
    async fn a_redirect_is_reported_as_moved_and_is_never_followed() {
        let mut target = mockito::Server::new_async().await;
        let must_not_be_asked = target.mock("POST", "/elsewhere").with_status(200).expect(0).create_async().await;
        let mut server = mockito::Server::new_async().await;
        let location = format!("{}/elsewhere?code=SENTINEL-962", target.url());
        let _m = server
            .mock("POST", "/mcp")
            .with_status(302)
            .with_header("location", location.as_str())
            .create_async()
            .await;
        let client = pinned_client_for(&server.url()).await;
        let err = discover_with_rmcp_via(format!("{}/mcp", server.url()), client, None).await.unwrap_err();
        assert_eq!(err, ConnectError::Moved { location: None }, "got {:?}", err);
        assert_eq!(err.user_message("Riverside"), MOVED);
        must_not_be_asked.assert_async().await;
    }

    #[tokio::test]
    async fn a_reply_that_is_not_json_is_not_mcp() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("POST", "/mcp").with_status(200).with_header("content-type", "text/html").with_body("<html>SENTINEL-962</html>").create_async().await;
        let client = pinned_client_for(&server.url()).await;
        let err = discover_with_rmcp_via(format!("{}/mcp", server.url()), client, None).await.unwrap_err();
        assert_eq!(err, ConnectError::NotMcp, "got {:?}", err);
        assert_eq!(err.user_message("Riverside"), NOT_MCP);
    }

    #[tokio::test]
    async fn a_json_rpc_error_on_the_handshake_shows_a_fixed_line() {
        let mut server = mockito::Server::new_async().await;
        let body = serde_json::json!({"jsonrpc": "2.0", "id": 0, "error": {"code": -32600, "message": "SENTINEL-962 401 unauthorized"}});
        let _m = server.mock("POST", "/mcp").with_status(200).with_header("content-type", "application/json").with_body(body.to_string()).create_async().await;
        let client = pinned_client_for(&server.url()).await;
        let err = discover_with_rmcp_via(format!("{}/mcp", server.url()), client, None).await.unwrap_err();
        assert_eq!(err, ConnectError::NotMcp, "got {:?}", err);
        assert!(!err.user_message("Riverside").contains(SENTINEL));
    }

    // ── T7 to T9: the classifiers, by type ───────────────────────────────

    #[tokio::test]
    async fn the_transport_classifier_sorts_each_typed_case() {
        let cases: Vec<(&str, DynamicTransportError, Option<ConnectError>)> = vec![
            ("429", status_error(429), Some(ConnectError::Unreachable)),
            ("500", status_error(500), Some(ConnectError::Unreachable)),
            ("503", status_error(503), Some(ConnectError::Unreachable)),
            ("599", status_error(599), Some(ConnectError::Unreachable)),
            ("408", status_error(408), Some(ConnectError::TimedOut)),
            ("401", status_error(401), Some(ConnectError::KeyRejected)),
            ("403", status_error(403), Some(ConnectError::KeyRejected)),
            ("301", status_error(301), Some(ConnectError::Moved { location: None })),
            ("302", status_error(302), Some(ConnectError::Moved { location: None })),
            ("399", status_error(399), Some(ConnectError::Moved { location: None })),
            ("400", status_error(400), Some(ConnectError::NotMcp)),
            ("404", status_error(404), Some(ConnectError::NotMcp)),
            ("410", status_error(410), Some(ConnectError::NotMcp)),
            ("a real connect error", transport_error(Http::Client(real_connect_error().await)), Some(ConnectError::Unreachable)),
            ("a real timeout", transport_error(Http::Client(real_timeout_error().await)), Some(ConnectError::TimedOut)),
            ("a real TLS failure", transport_error(Http::Client(real_tls_error().await)), Some(ConnectError::Unreachable)),
            ("a request that was never built", transport_error(Http::Client(real_builder_error().await)), None),
            ("not json", transport_error(Http::Deserialize(serde_json::from_str::<serde_json::Value>("<").unwrap_err())), Some(ConnectError::NotMcp)),
            ("wrong content type", transport_error(Http::UnexpectedContentType(Some("text/html".to_string()))), Some(ConnectError::NotMcp)),
            ("wrong shape", transport_error(Http::UnexpectedServerResponse("SENTINEL-962".into())), Some(ConnectError::NotMcp)),
            ("io", transport_error(Http::Io(std::io::Error::other(SENTINEL))), Some(ConnectError::Unreachable)),
            ("stream ended", transport_error(Http::UnexpectedEndOfStream), Some(ConnectError::Unreachable)),
            ("session expired", transport_error(Http::SessionExpired), Some(ConnectError::Unreachable)),
            ("channel closed", transport_error(Http::TransportChannelClosed), Some(ConnectError::Unreachable)),
            ("body too large", transport_error(Http::ResponseBodyTooLarge { max_size: 1 }), Some(ConnectError::Unreachable)),
            ("auth required", transport_error(Http::AuthRequired(AuthRequiredError::new("Bearer realm=x".to_string()))), Some(ConnectError::KeyRejected)),
            ("insufficient scope", transport_error(Http::InsufficientScope(InsufficientScopeError::new("Bearer".to_string(), None))), Some(ConnectError::KeyRejected)),
        ];
        let mut wrong = Vec::new();
        for (label, error, expected) in cases {
            let got = connect_error_for_transport(&error);
            if got != expected {
                wrong.push(format!("{}: expected {:?}, got {:?}", label, expected, got));
            }
        }
        assert!(wrong.is_empty(), "{:#?}", wrong);
    }

    #[derive(Debug)]
    struct Wrapper(Http);
    impl std::fmt::Display for Wrapper {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "wrapper SENTINEL-962")
        }
    }
    impl std::error::Error for Wrapper {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    #[test]
    fn the_transport_classifier_finds_a_typed_error_below_a_wrapper() {
        let got = connect_error_for_transport(&transport_error(Wrapper(Http::HttpStatus(HttpStatusError::new(403, None)))));
        assert_eq!(got, Some(ConnectError::KeyRejected));
    }

    #[test]
    fn an_error_the_classifier_cannot_type_gets_the_default_and_no_text() {
        let error = transport_error(std::io::Error::other(SENTINEL));
        assert_eq!(connect_error_for_transport(&error), None);
        let init = rmcp::service::ClientInitializeError::TransportError { error, context: "when send initialize request".into() };
        let got = classify_initialize_error(&init);
        assert_eq!(got, ConnectError::Unreachable);
        let line = got.user_message("Riverside");
        assert_eq!(line, COULDNT_REACH);
        assert!(!line.contains(SENTINEL));
    }

    #[test]
    fn rmcp_own_auth_errors_are_key_rejected() {
        let error = transport_error(AuthRequiredError::new("Bearer realm=x".to_string()));
        let init = rmcp::service::ClientInitializeError::TransportError { error, context: "when send initialize request".into() };
        assert!(init.is_authorization_required());
        assert_eq!(classify_initialize_error(&init), ConnectError::KeyRejected);
    }

    #[test]
    fn each_handshake_error_variant_is_sorted_by_variant() {
        use rmcp::model::ErrorData;
        use rmcp::service::ClientInitializeError as I;
        let rpc = ErrorData { code: rmcp::model::ErrorCode::INVALID_PARAMS, message: "SENTINEL-962 401 unauthorized".into(), data: None };
        assert_eq!(classify_initialize_error(&I::JsonRpcError(rpc)), ConnectError::NotMcp);
        assert_eq!(classify_initialize_error(&I::ConnectionClosed("SENTINEL-962 timed out".to_string())), ConnectError::NotMcp);
        assert_eq!(classify_initialize_error(&I::Cancelled), ConnectError::Unreachable);
    }

    // ── T10, T11: the tools/call step ────────────────────────────────────

    async fn call_tool_answered(status: usize, content_type: &str, body: String) -> Result<RemoteToolOutcome, ConnectError> {
        let mut server = mockito::Server::new_async().await;
        let _init = mock_initialize_ok(&mut server).await;
        let _call = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/call"}"#.to_string()))
            .with_status(status)
            .with_header("content-type", content_type)
            .with_body(body)
            .create_async()
            .await;
        let client = pinned_client_for(&server.url()).await;
        call_remote_tool_via(format!("{}/mcp", server.url()), client, "do_thing", serde_json::json!({}), Some("sentinel-key-962")).await
    }

    #[tokio::test]
    async fn a_json_rpc_error_on_tools_call_shows_the_fixed_line_and_keeps_the_text_for_the_agent() {
        let body = serde_json::json!({"jsonrpc": "2.0", "id": 1, "error": {"code": -32602, "message": "SENTINEL-962 team not found 403 unauthorized"}});
        let err = call_tool_answered(200, "application/json", body.to_string()).await.unwrap_err();
        let ConnectError::ToolCallFailed(Some(text)) = &err else { panic!("expected ToolCallFailed with the service's text, got {:?}", err) };
        assert_eq!(err.user_message("Riverside"), TOOL_FAILED);
        assert!(text.for_agent().contains("SENTINEL-962 team not found"), "the agent keeps the service's own text: {}", text.for_agent());
        assert!(!format!("{:?}", err).contains(SENTINEL), "the Debug form must not carry service text: {:?}", err);
        assert_eq!(err.log_class(), "tool_call_failed");
    }

    #[tokio::test]
    async fn a_403_on_tools_call_is_key_rejected_whatever_the_body_says() {
        let err = call_tool_answered(403, "text/plain", HOSTILE_BODY.to_string()).await.unwrap_err();
        assert_eq!(err, ConnectError::KeyRejected, "got {:?}", err);
        let err = call_tool_answered(500, "text/plain", "401 unauthorized".to_string()).await.unwrap_err();
        assert_eq!(err, ConnectError::Unreachable, "got {:?}", err);
    }

    #[test]
    fn a_tool_call_error_is_sorted_by_its_type() {
        use rmcp::model::ErrorData;
        use rmcp::service::ServiceError as S;
        assert_eq!(connect_error_for_service_error(&S::TransportSend(status_error(503))), ConnectError::Unreachable);
        assert_eq!(connect_error_for_service_error(&S::TransportSend(status_error(401))), ConnectError::KeyRejected);
        assert_eq!(connect_error_for_service_error(&S::TransportSend(status_error(404))), ConnectError::NotMcp);
        assert_eq!(connect_error_for_service_error(&S::TransportClosed), ConnectError::Unreachable);
        assert_eq!(connect_error_for_service_error(&S::Timeout { timeout: Duration::from_secs(1) }), ConnectError::TimedOut);
        assert_eq!(connect_error_for_service_error(&S::UnexpectedResponse), ConnectError::NotMcp);
        assert_eq!(
            connect_error_for_service_error(&S::TransportSend(transport_error(AuthRequiredError::new("Bearer".to_string())))),
            ConnectError::KeyRejected
        );
        // A transport error the sort cannot type has no service text to give the agent.
        assert_eq!(connect_error_for_service_error(&S::TransportSend(transport_error(std::io::Error::other(SENTINEL)))), ConnectError::ToolCallFailed(None));
        assert_eq!(connect_error_for_service_error(&S::Cancelled { reason: Some(SENTINEL.to_string()) }), ConnectError::ToolCallFailed(None));
        // The service's own JSON-RPC error: text for the agent, never in Debug.
        let rpc = ErrorData { code: rmcp::model::ErrorCode::INVALID_PARAMS, message: "SENTINEL-962 403".into(), data: None };
        let got = connect_error_for_service_error(&S::McpError(rpc));
        let ConnectError::ToolCallFailed(Some(text)) = &got else { panic!("got {:?}", got) };
        assert!(text.for_agent().contains("SENTINEL-962 403"));
        assert!(!format!("{:?}", got).contains(SENTINEL));
    }

    // ── T12, T13: a client that cannot be built, and the guard ───────────

    #[tokio::test]
    async fn a_client_that_cannot_be_built_shows_no_builder_text() {
        assert_eq!(ConnectError::from(GuardedConnectError::ClientBuild), ConnectError::Unreachable);
        assert_eq!(GuardedConnectError::ClientBuild.log_class(), "client_build_failed");
        assert!(!GuardedConnectError::ClientBuild.legacy_text().contains("Couldn't build"));
        assert_eq!(GuardedConnectError::ClientBuild.legacy_text(), "client_build_failed");
        let discovery = discovery_error_from_guard(GuardedConnectError::ClientBuild, || OAuthDiscoveryError::PrmUnreachable(Vec::new()));
        assert!(matches!(discovery, OAuthDiscoveryError::PrmUnreachable(_)), "got {:?}", discovery);
        assert_eq!(probe_result_for_guard_error(GuardedConnectError::ClientBuild), Ok(CapabilityProbe::Unreachable));
    }

    #[tokio::test]
    async fn the_guard_still_refuses_a_blocked_address_and_is_not_turned_into_couldnt_reach() {
        let blocked = discover_with_rmcp("https://127.0.0.2/mcp", None).await.unwrap_err();
        assert_eq!(blocked, ConnectError::Other(ADDRESS_NOT_ALLOWED.to_string()));
        assert_eq!(probe_capability("https://127.0.0.2/mcp").await, Err(ADDRESS_NOT_ALLOWED.to_string()));
        let lookup = discover_with_rmcp("https://pane-962.invalid/mcp", None).await.unwrap_err();
        assert_eq!(lookup, ConnectError::Unreachable);
    }

    // ── No wording is read ───────────────────────────────────────────────

    #[test]
    fn the_sorting_functions_read_no_error_wording() {
        let src = include_str!("mcp_transport.rs");
        assert!(!src.contains(&format!("fn {}{}", "text_signals", "_auth_rejection")), "the wording match must stay deleted");
        for name in ["fn connect_error_for_transport", "fn connect_error_for_service_error", "fn classify_initialize_error"] {
            let start = src.find(name).unwrap_or_else(|| panic!("{} is missing", name));
            let body = &src[start..];
            let end = body.find("\n}\n").expect("the function ends");
            let body = &body[..end];
            for banned in ["to_lowercase", "contains(", "starts_with(", "to_string()", "format!"] {
                assert!(!body.contains(banned), "{} must not call {}", name, banned);
            }
        }
    }
}
