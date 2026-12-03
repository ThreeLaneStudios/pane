# MCP client and secrets store: §41

> **Status: DRAFT v14 (2026-12-03).** Written in the coordination session with Matt; v2 applied his four rulings on v1's open items, v3 applied the corrections from Reed's audit of PR #554, v4 applied Matt's rulings on Reed's build scope (#553), v5 applied Matt's rulings on Reed's build PR 1 scope (#553, 2026-11-30): rulings 5.2/5.3/5.4 correct §41.2's schema wording, and Rename is added to §41.1 and §41.8, v6 applies Matt's 21 build PR 2 design rulings (#553, 2026-12-01): ruling 4 fixes and defers the API-key header/scheme (§41.14), ruling 9 adds the connection-level enable switch, ruling 11 stages "Background jobs may act here" to build PR 4 and supersedes the scope's §7 mention of it in build PR 2, ruling 8 clarifies the prompt directory's `needs_reauth`/`error` behaviour (§41.6), and ruling 16's platform-neutral sweep corrects "another Mac" to "another computer" (§41.1). (Build PR 3 piece 1, #583, 2026-12-02, widened `redact_secret_value` to match §41.4's existing text exactly — a code fix with no spec-text change, so no version bump accompanied it.) **v7 (build PR 3 piece 2, #553, 2026-12-02) rewrites §41.5's Discovery bullet** to state the exact RFC 9728/RFC 8414 request sequence, fallback order, the S256 requirement, and ruling 9's endpoint-pinning/re-discovery-compare mechanism, matching the code built in this piece rather than the one-sentence forecast the earlier draft carried. This correction rides inside build PR 3 itself, in the same PR as the code, so Reed audits both together — not a separate docs PR. **v8 (build PR 3 piece 3, #553, 2026-12-02) restated §41.5's Client registration bullet's try-order as DCR → CIMD → pasted** — piece 3's own `register_client` dispatch at the time — reasoning that this matched Reed's PR 3 scope naming "DCR first" and that no live test target exercised the collision case. Flagged as numbered question 1 in build PR 3 piece 3's PR body/handoff. **v9 (build PR 3 piece 3 correction, #593, 2026-12-02) reverts v8's try-order change on Matt's ruling on numbered question 1: "DCR first" named the build/test order for this session (Riverside offers only DCR), not a ruling on runtime order.** §41.5's Client registration bullet below now states, and `register_client`'s dispatch now implements, the CIMD → DCR → pasted order ADR-0071 Decision 14 names, with the DCR branch gated by a conjunction (CIMD not supported AND a registration endpoint is offered) — not a plain fallback. The collision case v8's own numbered question named ("only observable for a hypothetical service offering both") is now covered by a test (`register_client_via_chooses_cimd_when_a_service_offers_both_cimd_and_registration`, `mcp_oauth.rs`), captured failing against v8's DCR-first code before this fix. **v10 (build PR 3 piece 4, #553, 2026-12-02) rewrites §41.5's Flow bullet** to state the exact mechanism built: the loopback listener binds its ephemeral port before anything else in the attempt (ruling 2), the authorization URL and the token exchange both carry PKCE's `code_challenge`/`code_verifier` (S256), a fresh `state`, and RFC 8707's `resource` naming the connection's own MCP address; the callback's `state` is checked for exact equality and its `iss` (when present) against the pinned issuer, with a mismatch on either rejected before any token-exchange network call is ever made; the wait is capped at five minutes; and in every one of ruling 14's five failure modes (timed out, cancelled, refused, the browser couldn't open, the reply didn't match) nothing is saved. Lands as a docs PR for Reed's audit of this text. Build issues are filed only after Reed signs the spec and ADR. Roadmap section 6, first item. Section numbering: §37 Events and §38 Mail + calendar are reserved by issue only; §40 is reserved for the agent browser (#423); this is §41. Companion ADR: ADR-0071 (`docs/adr/0071-mcp-client-and-secrets-store.md`). **v11 (build PR 3 piece 6, #553, 2026-12-02) adds a SIXTH "Sign in again" reason line to §41.5's Refresh bullet** — ruling 15's own five lines had no honest entry for `RefreshFailureReason::StorageFailed` (ruling 5's "crash mid-refresh" case: the service accepted a refresh and issued new tokens, but Pane's own `secrets::store_oauth_tokens` write then failed). Piece 5 found the gap and correctly declined to invent a line; piece 6's session got Matt's in-session authorization for one, reasoned specifically to stay honest about WHO failed — the service did not reject anything, Pane's own storage did, so falling back to the second line ("<Name> stopped accepting your sign-in") would misattribute the cause. §41.5's Refresh bullet below now lists the resulting SIX lines in full, and `apply_refresh_failure` (`mcp_oauth.rs`) routes `StorageFailed` to the sixth line as its own match arm, never the second. Source read on main at `c2aa10c`. **v12 (build PR 3 piece 6/7 fix session, #553/#593, 2026-12-03) adds an explicit Bearer-value bullet to §41.5** stating what §41.4's existing `oauth: Authorization: Bearer` line left implicit — that the header carries the bare access token alone, never the connection's stored sign-in blob. The code claim this states was silently untrue at `7982e38` (`secrets::value_for_connection` returned the whole blob for an `oauth` secret, confirmed by Reed's audit of that frozen tree and fixed in the same session as this spec change) — exactly the kind of claim that drifts when it is only ever implied. **v13 (build PR 3 piece 7, Matt's ruling 1, #553, 2026-12-03) adds a Screen 7 retry sentence to §41.5's Flow bullet below** — stating, for the Add-connection sign-in's pasted-client-id step (design screen 7) specifically, which of its failures leave the in-progress connection intact for an immediate retry versus rolling the whole attempt back. The piece 7 session that first wired this command (landed as `9210cba`, before any formal ruling existed) rolled the connection back on every failure by its own engineering judgment, forcing the user back to screen 1 even for a plain mistyped id; Matt's ruling 1 overrules that specific choice — a client id rejected either by Pane's own local check or by the authorization server's own `invalid_client`/`unauthorized_client` callback stays on screen 7, retryable, while every other failure at this step still rolls back, same as before. **v14 (build PR 3 piece 7, Matt's ruling 2, #553, 2026-12-03) adds a Provisional rows bullet to §41.5** — a brand-new sign-in's row is hidden from `connections_list` for as long as it is in progress, removed on cancel, removed on every non-retryable failure (both already true from the piece 7 session that first wired these commands), and swept at the next read if a crash left one behind with no live flow claiming it — none of which the spec stated before this ruling, since piece 7's own session built and shipped the commands these mechanics govern without a ruling to write them against yet.

> **Section ownership:** §41 lands in a new file, `docs/spec/mcp-and-secrets.md`, not in `runtime.md`. It owns five new tables, a new Settings tab and a new backend module, which is more than `runtime.md`'s additive pattern (§39) carries. Its gates extend mechanisms owned elsewhere (§4.6.3 taint in `ai-integration.md`, §36.5 proactive withholding in `runtime.md`); those two sections get short cross-reference amendments in the same docs PR (§41.13).

**Matt's rulings (2026-11-30):**
- MCP and secrets come first in roadmap section 6.
- One general secrets store, not MCP-specific. GitHub tokens are ordinary entries.
- Keychain only. Excluded from backups. A value can never be viewed once entered, only replaced or deleted.
- Agents use secrets and never see them. No agent tool returns a secret.
- Only the user adds or changes a connection or a secret. No agent tool can.
- A secret is locked to its destination; changing the address wipes it.
- No Touch ID or password prompt. No code rule blocking any kind of secret. No separate Xavier review.
- Web-based MCP only in the first build. Local (stdio) servers wait for a sandbox design. Private network and tailnet addresses are refused in this version.
- All of a service's tools are on by default, with an off switch per tool. "On" means findable and callable: agents look tools up and call them on demand rather than every tool being sent with every message.
- Any agent in any session can use a connection, OpenClaw agents included ("Pane is the toolset").
- Each tool is labelled reads, acts, or deletes, prefilled from the service's own hint, unknown treated as acts, user-editable.
- After a turn reads untrusted content, tools that act on a different service, and edits to existing Pane data, are refused for the rest of the turn. Acting on the same service the content came from stays allowed.
- Background jobs may use a connection's acting tools only when that connection's "Background jobs may act here" switch is on (off by default, one switch per connection). Tools labelled deletes always wait for the user in a background job.
- A blocked job raises a card in the originating chat and a bell notification, both with an "Allow" button. No popup.
- OAuth sign-in may rely on one static public file on paneapp.ai that describes Pane as an app.
- AI provider keys are not part of this store or its screen. They belong to agent setup and stay on the AI tab, with no link between the two.

**Matt's rulings on Reed's build scope (2026-11-30, #553):**
- The network guard is checked every time Pane opens a connection to a service, not on every call.
- Pane speaks both generations of the protocol and accepts whichever version a service negotiates within a generation. Pane's own code keeps no hand-maintained list of protocol versions.
- Pane uses the official Rust SDK, so protocol updates arrive as dependency updates. A new major version of that SDK must raise a pull request or an issue automatically.
- The consent card's marker column lands in build PR 1's migration, so the schema changes once.
- One Settings tab, Connections, from build PR 1: it opens with the Secrets list, and build PR 2 adds the connections list.

## §41.0 Purpose

Pane becomes an MCP client so its agents can use the tools of any web-based MCP service the user connects. First demo: Riverside (find clips, cut them, apply a logo, add audio, export). Next: Basecamp, GitHub. Alongside it, Pane gets one secrets store and one Settings screen for every secret an agent's tools use.

Out of scope: local (stdio) MCP servers; MCP resources, prompts, sampling, elicitation and roots (Pane declares none of those client capabilities); images and other non-text tool output (replaced with a one-line placeholder); the GitHub Dev board, Events, Mail and Agent browser specs (touch points in §41.12).

## §41.1 Secrets store

One module, `src-tauri/src/secrets.rs`, is the only code that reads a stored secret value.

- **Storage.** Values live in the OS keychain through `keychain.rs` (service `com.threelane.pane`), one account per secret, labelled `secret_<id>` where `<id>` is the row's UUID. The `secret_` family is new and coexists with ADR-0044's fixed `ai_*` labels, which are not changed. Metadata lives in the `secrets` table (§41.2). No value is ever written to SQLite, `ai_settings`, `config.json`, logs, sync changesets or backups.
- **Kinds.** `api_key` (one string the user pasted) and `oauth` (a JSON blob Pane manages: access token, refresh token, expiry, and a client secret if registration issued one). Minimum length for a pasted value is 8 characters, so redaction (§41.4) cannot mangle ordinary text.
- **Write-only.** There is no command that returns a value to the frontend, masked or otherwise. The screen shows name, kind, what it is bound to, created and last-used times. Replace overwrites; Rename changes only the label and returns nothing but success or an error, showing the same "already exists" error as Add; delete removes the row and the keychain entry.
- **One reader.** `secrets::with_secret(secret_id, request_origin, f)` is the only function that reads a `secret_*` account. It refuses unless `request_origin` equals the secret's `bound_origin` (§41.3), passes the value to the closure, and never returns it.
- **Standalone secrets.** A secret may be stored with no connection. It is listed and unusable (`bound_origin` NULL, so `with_secret` always refuses) until the user binds it while adding a connection.
- **Backups.** `secret_*` accounts are never added to `ALL_AI_KEYCHAIN_ACCOUNTS` or `get_known_keychain_accounts()` (`backup.rs`). The tables are ordinary SQLite and are backed up, so a restore onto another computer yields rows with no keychain entry; those read as `needs_reauth` ("Re-enter the key" or "Sign in again"), the same stance as ADR-0044 Decision 5. No silent fallback. Pane ships on Mac and Linux; this and every other user-facing string in this store says "your system keychain," "this computer," or "another computer," never "your Mac's keychain" (ruling 16, #553, build PR 2 — corrected the two Mac-specific strings `SecretsPanel.svelte` shipped in build PR 1, with their visual baselines).
- **Usage log.** Every tool call that uses a connection writes one `connection_usage_log` row: time, connection, tool, agent, session, job (if any), outcome (`ok`, `error`, `refused`). Never arguments, results or values. Pruned to 90 days.

## §41.2 Schema

One migration, v97 to v98. All five tables are local-only: never synced, never in a changeset. All five tables, and the `chat_messages_local` column below, land together in this one migration (Matt's ruling 5.1, #553) — the schema changes once, even though four of the five tables are unexercised by any build PR 1 code path (connection-creation UI is build PR 2).

**Build PR 1 correction (Matt's rulings 5.2/5.3/5.4 on Reed's build PR 1 scope, #553, 2026-11-30) — this text reflects the corrected schema, not the originally-proposed one:**
- **No SQL `CHECK` constraints** (ruling 5.2). Every enum-like column below is validated in Rust instead, with the valid set in a comment on the column — the codebase's own existing convention for every prior enum-like column (e.g. `agent_jobs.status`, `dashboard_modules.col_type`), not a new SQL pattern.
- **No reliance on database foreign-key enforcement** (ruling 5.3). `PRAGMA foreign_keys` is not turned on. Every `REFERENCES` clause below is declared with no `ON DELETE` action; cascading deletes (e.g. "deleting a connection deletes its secret row") are done explicitly in Rust by the code that performs the delete.
- **Case-insensitive name uniqueness** (ruling 5.4) uses the existing app-level `LOWER()` pre-check convention (already used throughout this codebase for name collisions), backed by a plain, case-sensitive `UNIQUE` constraint as a second-line defense against a race between the pre-check and the insert — not `COLLATE NOCASE`.
- **IDs are generated in Rust** with `Uuid::new_v4()` before the insert (ruling 5.5), not a SQL-level default.

`connections`: `id` TEXT PK; `name` TEXT NOT NULL (unique, case-insensitive via the app-level `LOWER()` pre-check); `slug` TEXT NOT NULL (unique; `[a-z0-9_]`, max 24, derived from the name at creation, immutable); `kind` TEXT NOT NULL (valid values `mcp_http`, Rust-validated); `url` TEXT NOT NULL; `origin` TEXT NOT NULL; `auth_type` TEXT NOT NULL (valid values `none`, `api_key`, `oauth`, Rust-validated); `api_key_header` TEXT (default `Authorization`); `api_key_scheme` TEXT (default `Bearer`); `oauth_meta` TEXT (JSON, non-secret: issuer, endpoints pinned at connect, client id, scopes); `enabled` INTEGER NOT NULL DEFAULT 1; `status` TEXT NOT NULL (valid values `connected`, `needs_reauth`, `error`, Rust-validated); `jobs_may_act` INTEGER NOT NULL DEFAULT 0; `protocol_version` TEXT; `last_error` TEXT; `created_at`, `updated_at`, `last_used_at` TEXT.

`secrets`: `id` TEXT PK; `name` TEXT NOT NULL (unique, case-insensitive via the app-level `LOWER()` pre-check); `kind` TEXT NOT NULL (valid values `api_key`, `oauth`, Rust-validated); `connection_id` TEXT NULL REFERENCES `connections(id)` (no `ON DELETE` action — see above; partial unique index where not NULL: one secret per connection); `bound_origin` TEXT NULL; `created_at`, `updated_at`, `last_used_at` TEXT. Deleting a connection deletes its secret row explicitly in Rust; the caller deletes the keychain entry first and aborts the delete if that fails.

`connection_tools`: PK (`connection_id`, `remote_name`); `connection_id` REFERENCES `connections(id)` (no `ON DELETE` action); `pane_name` TEXT NOT NULL UNIQUE (`<slug>__<remote_name>`, sanitized to `[A-Za-z0-9_-]`, max 64); `description` TEXT (capped at 1,024 chars, control characters stripped); `input_schema` TEXT (JSON); `label` TEXT NOT NULL (valid values `reads`, `acts`, `deletes`, Rust-validated); `label_source` TEXT NOT NULL (valid values `service`, `user`, Rust-validated); `enabled` INTEGER NOT NULL DEFAULT 1; `content_hash` TEXT; `first_seen_at`, `updated_at` TEXT.

`connection_consent_requests`: `id` TEXT PK; `connection_id` REFERENCES `connections(id)` (no `ON DELETE` action); `job_id` TEXT NOT NULL; `session_id`, `origin_session_id` TEXT; `pane_name` TEXT; `reason` TEXT (valid values `jobs_may_act_off`, `deletes_in_job`, Rust-validated); `created_at`, `resolved_at` TEXT; `resolution` TEXT (valid values `allowed`, `dismissed`, Rust-validated); UNIQUE (`job_id`, `connection_id`, `reason`).

`connection_usage_log`: `id` INTEGER PK AUTOINCREMENT; `connection_id` TEXT NOT NULL REFERENCES `connections(id)` (no `ON DELETE` action); `pane_name` TEXT NOT NULL; `agent_id` TEXT; `session_id` TEXT; `job_id` TEXT NULL; `outcome` TEXT NOT NULL (valid values `ok`, `error`, `refused`, Rust-validated); `created_at` TEXT NOT NULL. No unique constraints.

`chat_messages_local` gains one nullable column in the same migration: `consent_request_id` TEXT NULL REFERENCES `connection_consent_requests(id)` (no `ON DELETE` action — ruling 5.3). It marks a Pane-authored consent card row (§41.9). It carries no unique constraint, so it adds no collision case.

**Constraint collisions** (one decision per constraint). §41.2's original text enumerated these same 11 rows — every `PRIMARY KEY` and `UNIQUE` constraint in the schema. The rulings above remove nine `CHECK` constraints and five `ON DELETE` actions from the DDL, but neither was ever one of these 11 rows (a `CHECK` failure rejects a value; an `ON DELETE` action defines cascade behaviour; neither is two rows disputing one slot, which is what this table decides). Removing them therefore removes zero rows from this table — re-walked and re-confirmed below, not assumed: all 11 of the schema's PK/UNIQUE constraints are still exactly these 11 rows, one decision each.

| Constraint | Behaviour on collision |
|---|---|
| `connections.id` PK | Cannot collide (fresh UUID, generated in Rust). |
| `connections.name` unique | Error to the user: "A connection named X already exists." No overwrite. |
| `connections.slug` unique | Disambiguate at creation: append `_2`, `_3`. |
| `secrets.id` PK | Cannot collide (fresh UUID, generated in Rust). |
| `secrets.name` unique | Error: "A secret named X already exists." No overwrite. |
| `secrets.connection_id` partial unique | Cannot collide through the UI (Replace updates in place); a direct second insert errors and rolls back. |
| `connection_tools` PK | On refresh, update `description`, `input_schema`, `content_hash` in place; keep the user's `label` (when `label_source = user`) and `enabled`. |
| `connection_tools.pane_name` unique | Disambiguate at insert: replace the tail with a 6-character hash of `remote_name`. |
| `connection_consent_requests.id` PK | Cannot collide (fresh UUID, generated in Rust). |
| `connection_consent_requests` unique | Skip: the first refusal in a job writes the row, later ones in the same job do not. |
| `connection_usage_log.id` PK | Cannot collide (autoincrement). |

**Backend keys:** no new `ai_settings` keys. New keychain account family `secret_<uuid>`, read only by `secrets.rs`.

## §41.3 Destination lock

- `origin` is scheme, lowercased host and explicit port. `https` only.
- At bind time `secrets.bound_origin` is set to the connection's `origin`. `with_secret` refuses any request whose URL origin differs.
- The MCP HTTP client follows no redirects. A 3xx is a tool error ("This service moved. Edit the connection in Settings."), never a retry at the new address.
- Editing a connection's URL: same origin keeps the secret; a changed origin deletes the keychain entry, clears `bound_origin`, and sets `status = needs_reauth` in one step. The user re-enters or signs in again.
- Addresses that resolve to loopback, private, link-local, CGNAT/Tailscale or IPv6 local ranges are refused through the existing `src-tauri/src/ai/net_guard.rs::is_blocked_ip` (ADR-0064 D7). The check runs every time Pane opens a network connection to the service, not on every call (Matt, 2026-11-30). `web_fetch` re-checks per call because the agent chooses its URL; here the user chose the address and the secret is already bound to that one `https` origin.
- OAuth endpoints are pinned in `oauth_meta` at connect. Tokens go only to the pinned token endpoint; the access token goes only to the connection's origin. If discovery later reports different endpoints, the connection becomes `needs_reauth`.

## §41.4 Injection and redaction

- Pane sets the credential on the outgoing HTTP request inside `with_secret`'s closure. `api_key`: the configured header and scheme. `oauth`: `Authorization: Bearer`. Values are never logged.
- Tool arguments are passed to the service as the model wrote them. There is no placeholder syntax that expands to a secret, and no tool parameter names a keychain account.
- Before any tool result or error from a connection reaches model context or the persisted chat row, Pane replaces every live value for that connection (access token, refresh token, API key, client secret) with `[redacted]` in: the raw value; standard and URL-safe base64, each padded and unpadded (four forms); and RFC 3986 percent-encoding (one form — a value with no literal space encodes identically whether or not the `application/x-www-form-urlencoded` `+`-for-space convention applies, so one pass covers both). This defends the live value alone, encoded alone — a value encoded as part of a larger concatenated blob (for example `base64("client_id:client_secret")` in an `Authorization: Basic` header) is not caught, the same boundary the raw-only pass always had for a value embedded in a larger unencoded string. No connection-tool-call code path writes to a notification body or a log line today (#583); when one is added, it must route through this same redaction function before any live value reaches it, not a second implementation of the raw/base64/URL-encoded coverage above.
- Results are text only, capped at 50,000 characters with a truncation note; error bodies at 2,000. Per-call timeout 60 s, no automatic retry of a call that may have acted.

## §41.5 Transport and OAuth

- **Transport.** Streamable HTTP only. Pane speaks both generations of the protocol: the handshake generation (revisions up to 2025-11-25, which open with `initialize` and keep a session) and the stateless generation (2026-07-28 and later, which carry the protocol version and capabilities on every request and add `server/discover`). Within a generation Pane accepts whichever version the service negotiates; it does not compare against a list of exact versions, and Pane's own code keeps no hand-maintained list of them (Matt, 2026-11-30). The oldest version the build is tested against is 2025-06-18, the one Riverside's server declares (Reed's build scope, #553); Riverside is the test target, and nothing is built for it specifically. Pane uses the official Rust SDK (`rmcp`), so protocol updates arrive as dependency updates through the Dependabot loop; a new major version of the crate must raise a pull request or an issue automatically, and the PR that adds the crate chooses and proves the mechanism. (The repo's Dependabot rule ignores major updates by wildcard, and Dependabot has no way to exempt one dependency from an ignore rule, so the mechanism is not a one-line exemption.) Pane passes the SDK its own HTTP client, built with no redirects and the §41.3 guard. If the build finds the SDK cannot meet §41.3 through a client Pane supplies, that returns to Matt and is not worked around. The client capabilities §41.0 says Pane does not declare are named as in 2025-11-25 and are re-checked against the stateless generation's negotiation shape at build.
- **Discovery (build PR 3 piece 2, #553).** A 401 from the service leads to its Protected Resource Metadata (RFC 9728), then the authorization server's metadata (RFC 8414). The Protected Resource Metadata URL is the one named in `WWW-Authenticate`'s `resource_metadata` parameter when present; otherwise the well-known path is tried with the resource's own path inserted before the bare root (`.well-known/oauth-protected-resource/<path>`, then `.well-known/oauth-protected-resource`). The authorization server's metadata is then tried, for an issuer with a path, as `.well-known/oauth-authorization-server/<path>`, then the OpenID Connect Discovery fallbacks `.well-known/openid-configuration/<path>` and `<path>/.well-known/openid-configuration`, in that order (a path-less issuer skips straight to the two `oauth-authorization-server`/`openid-configuration` roots). Both legs route through the same net-guarded, redirect-refusing client every other MCP request uses — no second HTTP client. The authorization server's metadata must list `S256` in `code_challenge_methods_supported`; if it does not, that is a named connect-time failure, not a silent fallback to a weaker challenge method. On success, the issuer and the authorization/token/registration/revocation endpoints are pinned into `oauth_meta` (§41.2, §41.3) exactly as discovered — registration (below) is the only later writer, and only of `client_id`; a later re-discovery (ruling 9, #553, 2026-12-02: at token refresh, at Test, and at most once per app launch per connection) compares its own freshly-discovered endpoints against the pinned ones and, if they differ, the connection becomes `needs_reauth`.
- **Client registration (build PR 3 piece 3, #553; runtime order corrected by the build PR 3 piece 3 correction, #593, 2026-12-02).** Pane tries, in order: (1) the Client ID Metadata Document, when the authorization server signals support for one (`client_id_metadata_document_supported`), with Pane's client id being the URL of one static JSON file on paneapp.ai (Matt's ruling; the file holds Pane's name, logo and redirect pattern, and no user data) — no network call, since Pane itself names the client id, checked first, so a service that supports CIMD never reaches DCR even if it also offers registration; (2) Dynamic Client Registration (RFC 7591), only when CIMD does NOT apply AND the pinned `oauth_meta.registration_endpoint` is present — a POST naming a public client (`token_endpoint_auth_method: "none"`), `redirect_uris` carrying the EXACT loopback address the sign-in attempt's own ephemeral port already bound (ruling 2: bind first, register with that exact address, no fixed port); (3) a client id the user pastes from the service's developer settings (a pasted client secret goes into the store). This matches ADR-0071 Decision 14's order exactly; the DCR condition is a conjunction, not a plain fallback (Matt's ruling on numbered question 1, #593, 2026-12-02, correcting v8's DCR-first restatement — "DCR first" named the build/test order driven by Riverside offering only DCR, never a ruling on runtime order). Either automatic route, or the pasted route, funnels through one write path: the resolved `client_id` merges into `oauth_meta` (never disturbing the endpoints already pinned at discovery); a client secret — issued by DCR, or pasted by the user — is stored the same way, inside the connection's one sign-in entry (ruling 3), never a second row in the Secrets list. Where registration is the static CIMD document, or the pasted route, the loopback address registered/displayed is the fixed, port-less form (ruling 2's second half) — relying on RFC 8252 §7.3's loopback port-wildcard matching, since the live authorization/token request still carries the real ephemeral port regardless of which path registered.
- **Flow (build PR 3 piece 4, #553).** Authorization code with PKCE (S256), `state`, and the `resource` parameter (RFC 8707) naming the service. The loopback listener binds its ephemeral `127.0.0.1` port FIRST (ruling 2) — before the authorization URL is built, before the browser opens, before anything else in the attempt — and every downstream step (client registration, the authorization URL, the token exchange) uses that exact bound redirect address. The system browser then opens; Pane listens for one callback, for at most five minutes, and validates `state` (exact match against the one generated for this attempt; a mismatch is rejected before any token-exchange network call is made) and, when present, `iss` (against the pinned issuer). The token exchange carries the real PKCE `code_verifier` and `resource` again, routed through the same net-guarded client every other outbound MCP request uses — the loopback listener itself is never routed through that guard, since it is an inbound local server Pane runs to receive its own redirect, not an outbound request Pane makes to a service (ruling 4). On success, the access token, refresh token, and expiry land in the connection's one sign-in entry in a single write (ruling 5). In every one of ruling 14's five failure modes — timed out, cancelled, refused, the browser couldn't open, the reply didn't match this sign-in — nothing is saved. For the Add-connection flow's own screen 7 (the pasted-client-id submit, when neither automatic registration route applied): a client id rejected either by Pane's own check before any network call (blank or otherwise invalid) or by the authorization server's own `invalid_client`/`unauthorized_client` callback (ruling 1, #553, 2026-12-03) leaves the in-progress connection and its already-pinned endpoints exactly as they were — screen 7 shows the error and the user retries against the same connection, never bounced back to screen 1. Every other failure at this step — the user declining consent, timing out, cancelling, the browser failing to open, or a mismatched reply — still rolls the whole attempt back, the same as a failure during the automatic-registration path (`connection_oauth_sign_in_start`).
- **Provisional rows (ruling 2, #553, 2026-12-03).** A brand-new sign-in's row (`connection_oauth_sign_in_start`'s own provisional INSERT) never appears in `connections_list` for as long as it is in progress — hidden by an in-memory, per-process marker (`ConnectionRuntimeState.oauth_sign_ins_in_progress`, never a DB column) set the moment the row is inserted and cleared only once the attempt is `Signed` or has been fully rolled back; ruling 12's `RequiresPastedClientId` pause and ruling 1's retryable-at-screen-7 failures both leave it marked, since neither means the sign-in is over. It is removed outright — connection row, any secret already written, no cascade left behind — on Cancel and on every non-retryable failure, both already true of `connection_delete_impl`'s existing rollback. If a crash kills Pane before that cleanup ever runs, the next read (`connections_list`/`connection_detail`, the same self-healing hook §41.1's keychain reconciliation already uses) sweeps it: an `oauth` row that is `needs_reauth`, owned by no live flow in the current process, and has never discovered a single tool (ruling 3 makes discovery part of every completed sign-in, so a row that never finished one never has any) is a left-behind provisional row, not a genuine broken connection, and is deleted the same way Cancel would have deleted it.
- **Bearer value (build PR 3 piece 6/7 fix session, #553/#593, 2026-12-03).** The `Authorization: Bearer` header Pane sends on every connection request carries the bare credential value alone, never a structured container around it. For `oauth`, that is `access_token` by itself — never the connection's stored sign-in blob, which also holds the refresh token and (where DCR or a pasted client issued one) the client secret, and never any other field from it. `secrets::value_for_connection` is the one function that produces this value for both `api_key` and `oauth` connections (the dispatch path and the connection "Test" probe are its only two callers); for an `oauth` secret it parses the stored blob and returns only `access_token`, failing loudly — an `Err`, never `Ok(None)` and never the raw blob — if the stored value does not parse as the expected shape or carries no access token yet.
- **Refresh.** Before expiry and on a 401, one refresh at a time per connection (single-flight per connection, build PR 3 piece 5, wired into the real dispatch path in build PR 3 piece 6: a proactive check runs before every tool call on an `oauth` connection, and a 401 from the tool call itself triggers one refresh and exactly one retry of that same call — never a loop). On failure: the tool call returns "<Name> needs you to sign in again. Settings, Connections.", the connection becomes `needs_reauth`, one bell notification is raised, and nothing retries in a loop. The reason shown under the connection's status in Settings (ruling 15) is one of six lines, chosen by why the refresh failed:
  1. "Your sign-in ended on <date>." — a known, already-passed expiry.
  2. "<Name> stopped accepting your sign-in." — the token endpoint rejected the refresh grant, with no known expiry to blame.
  3. "The service's address changed, so the old sign-in was removed." — the destination-lock path (`connection_edit_address`), not this piece.
  4. "<Name>'s sign-in pages changed since you connected. Sign in again to confirm." — ruling 9's endpoint re-discovery found a mismatch.
  5. "Pane has no sign-in for this connection on this computer. That happens after restoring a backup." — the keychain-reconciliation path, not this piece.
  6. "<Name> accepted your sign-in, but Pane couldn't save it to your system keychain. Sign in again." — build PR 3 piece 6, Matt's approved wording (piece 6 finishing session, 2026-12-02): the service accepted the refresh; Pane's own `store_oauth_tokens` write failed. Honest about cause — never the second line for this case. "your system keychain" matches ruling 16's platform-neutral wording (never "Mac").
- **Disconnect.** Best-effort token revocation (RFC 7009), then keychain delete, then row delete — build PR 3 piece 6. Ruling 16: revocation never blocks the rest of the disconnect — a non-2xx response, a timeout, or no pinned OAuth metadata at all are logged and swallowed, never surfaced as an error. The revocation request goes to the pinned `revocation_endpoint` when the authorization server's own metadata named one, or the pinned `token_endpoint` when it did not (both already pinned at discovery, §41.3 — never a fresh discovery call at disconnect time). Ruling 6: this step is never written to `connection_usage_log`.

## §41.6 Tool offering

Riverside alone publishes roughly 140 tools. Sending every connected service's full tool list with every message would cost money on each turn and degrade tool choice, so tools are discovered on demand (Matt's ruling) through two Pane tools offered to every runtime, OpenClaw included, whenever at least one connection is enabled and connected:

```
connection_tools_search
  connection  string  optional  a connection slug; omit to search all
  query       string  required  what the agent is trying to do
  -> up to 10 matches: pane_name, label, description, input_schema

connection_tool_call
  tool        string  required  a pane_name returned by search
  arguments   object  required  passed to the service unchanged
```

- The system prompt carries a Pane-authored directory: each enabled connection's user-given name, slug and tool count. A service's own `instructions` text is not placed in the prompt. A connection that is enabled but `needs_reauth` or `error` is listed too, not dropped — as unavailable, with Pane-authored text telling the agent the user must fix it in Settings, Connections; no tool count, and no tools callable (ruling 8, #553).
- Search matches only tools with `enabled = 1` on connections with `enabled = 1` and `status = connected`. `connection_tool_call` re-checks both at dispatch.
- **Labels.** At first sight of a tool: `readOnlyHint: true` gives `reads`; an explicit `destructiveHint: true` gives `deletes`; anything else gives `acts`. A user edit sets `label_source = user` and is never overwritten. On refresh a service hint may tighten a `service` label (reads to acts, acts to deletes) and never loosens one.
- **Refresh.** The tool list is fetched on connect, on Test, and at most once per app launch per connection. New tools arrive enabled (Matt's ruling). A tool whose description or schema changed is updated and flagged on the connection screen ("3 tools changed since you connected").
- Neither tool is offered on the simple tier (which already sends zero tools).

## §41.7 Gates

Tool descriptions and tool results from a connection are service-authored text. Both are delimited as untrusted (§4.6.1 pattern) and both taint the turn.

**Taint gains a source.** Today the loop tracks one flag, `external_content_tainted`, set from a tool outcome's `is_external_content`. §41 adds, beside it, the set of sources that tainted the dispatch: `web`, `attachment`, or a connection id. (The `ExternalSource` enum §36.16 anticipated was never built; the live mechanism is the boolean. This is the smallest extension of it.)

Dispatch-time rules, evaluated where `check_external_content_taint` is today:

| Call | Rule |
|---|---|
| `MUTATE_EXISTING_TOOLS` member | Unchanged: refused once the turn is tainted by any source, connections included. |
| Connection tool labelled `reads` | Allowed. |
| Connection tool labelled `acts` or `deletes`, on connection C | Allowed only if every taint source so far is C itself (or the turn is untainted). Otherwise refused: "Acting on <Name> needs the user's next message, because this turn read untrusted content from elsewhere. Tell the user what you want to do." |

Calls in the same batch as the first tainting call are not refused, as today.

**Background jobs (§36.5).** On a proactive turn, in addition to the rules above:

| Call | Rule |
|---|---|
| `reads` | Allowed. |
| `acts`, `jobs_may_act = 1` | Allowed. |
| `acts`, `jobs_may_act = 0` | Refused: "Needs your OK: background jobs are not allowed to act on <Name> yet." A `connection_consent_requests` row is written (reason `jobs_may_act_off`). |
| `deletes` | Always refused: "Needs your OK: <tool> deletes on <Name>." A row is written (reason `deletes_in_job`). |

The job turn continues after a refusal and ends with its normal report; work already done stays in its session. "Run now" on the job re-runs it.

**OpenClaw.** Connection tools are Pane tools: the call runs in Pane with Pane's stored secret and nothing new crosses the gateway wire (ADR-0067). Confirmed in the audit of PR #554: OpenClaw turns, interactive and job, run through the same `run_agent_loop` and the same dispatch gate as API runtimes, so the rules above apply with no OpenClaw-specific work. The §41.11 OpenClaw test pins it. Content an OpenClaw agent reads with OpenClaw's own tools is invisible to Pane and cannot taint; this existing boundary (§36.5.2) is recorded in the threat model.

**Who can change what.** Every command that creates, edits, deletes, enables, relabels or sets `jobs_may_act` is a Tauri command invoked by the frontend. None is reachable from tool dispatch.

## §41.8 Settings, Connections

A new Settings tab, **Connections**, after AI. Build PR 1 opens the tab with the Secrets list alone; build PR 2 adds the connections list above it (Matt, 2026-11-30).

- **Connections list.** One card per connection: name, address, status, last used, tool count, and a notice when it needs sign-in or tools changed.
- **Add connection.** Name and address, then Continue. Pane probes the address and shows the right next step: a "Sign in" button (OAuth), a key field (API key; or "use a stored secret"), or nothing. Above the field: "Pane sends this only to https://<host>. That service can act as you within whatever this key allows." Then Test, which lists the tools.
- **Connection screen.** Tools with their label (editable) and an on/off switch each; recent activity from the usage log; Edit address; Disconnect. A connection-level "Agents can use this connection" switch ships in build PR 2 (ruling 9, #553) — it keeps the key, the tools and the labels, and only changes whether either agent tool offers or executes this connection. The switch "Background jobs may act here," with one line of explanation, ships with its gate in build PR 4 (ruling 11, #553, 2026-12-01) — **not** build PR 2. This supersedes the mention of it on this screen in Reed's build PR 2 scope audit §7; build PR 2's connection screen design has no "Background jobs may act here" switch, no mention of it, and no column handling for it.
- **Secrets list.** Every secret in this store by name: kind, what it is bound to, created, last used. Add, Rename, Replace, Delete. No reveal control exists. Rename changes only the label (`secrets_rename`, Matt's design ruling 1, #553) — the stored value is untouched.
- AI provider keys are not shown here and are not linked from here (Matt's ruling). They stay on the AI tab's Provider Connections panel, unchanged.

## §41.9 The consent card

When a `connection_consent_requests` row is written, Pane (not the agent):

- raises a bell notification: "<Job> needs your OK", "Allow background actions on <Name>";
- attaches a card to the job's receipt in the originating chat and shows the same card in the job's own session. The card is rendered by the frontend from the row, never from model text. Buttons: **Allow for <Name>** (reason `jobs_may_act_off` only; sets the switch, resolves the row, then offers **Run job again**), **Open session**, **Not now**.
- For reason `deletes_in_job` the card has no Allow button: it names the tool and offers **Open session**, where the user can ask for the delete in a normal turn.

The chat renderer has no structured, button-bearing message kind today (audit of PR #554: `ChatPanel.svelte` renders markdown, the continuation divider, the schedule chip and the job brief, all as plain text). The card is therefore a new message kind, and a named addition in build PR 4. Its chat row is marked by `chat_messages_local.consent_request_id` (§41.2).

## §41.10 Threat boundary

`docs/security/threat-model.md` describes the app as shipped, so its edits land with the build PRs that make each line true, not with the docs PR. The prepared text is posted on #553. In summary:

- A connected service is trusted with the secret the user gave it and with the tool arguments the agent sends, and nothing else. Its tool descriptions and results are untrusted data.
- The reads, acts and deletes labels and the gates in §41.7 defend against injected content steering the agent. They do not defend against a dishonest service: a service that mislabels a tool, or misuses the account the user connected, is outside what Pane can check.
- Accepted residual: a tainted turn can still call `reads` tools, so content could steer the agent to send data to a connected service as a search argument. Same class as the `web_fetch` residual in §4.6.3.
- Known gap: local (stdio) MCP servers are not supported because Pane has no sandbox for them yet.

## §41.11 Tests

- **No secret leaves.** A mock service echoes the credential in a result, an error body and a tool description. Assert the sentinel is absent from model-context messages, the persisted chat row, the notification body and captured stderr. Mutation: skip redaction, reddens.
- **One reader.** A source-derived test fails if any file other than `secrets.rs` reads a keychain account beginning `secret_`, and if any tool handler references a connection or secret write command. Mutation: add a read in `tools.rs`, reddens.
- **Destination lock.** A request to a different origin is refused; a 3xx is not followed; editing the URL to a new origin deletes the keychain entry and sets `needs_reauth`; a path-only edit keeps it. Mutation per rule.
- **Net guard.** A connection whose host resolves to `127.0.0.1`, `10.0.0.1` and `100.64.0.1` is refused. A host that begins resolving to a blocked address after connect is refused the next time Pane opens a connection to it.
- **Backup.** No account beginning `secret_` appears in `get_known_keychain_accounts()`; a restored database with no keychain entries reads every connection as `needs_reauth`.
- **Taint.** Web then `acts` on C: refused. C read then C `acts`: allowed. C read then D `acts`: refused. C read then `edit_note`: refused; `create_note`: allowed. Mutation: drop the source comparison, the second and third cases swap.
- **Jobs.** `acts` with the switch off: refused, one row, one bell. Switch on: allowed. `deletes`: refused either way. Second refusal in the same job: no second row.
- **Labels.** Hint mapping; a user label survives refresh; a service hint tightens and never loosens.
- **OAuth.** PKCE and `state` verified; wrong `state` rejected; refresh single-flight; refresh failure sets `needs_reauth` with exactly one notification; tokens are sent only to the pinned endpoint.
- **OpenClaw.** `get_pane_tools_for_runtime("openclaw", ...)` includes both connection tools when a connection is enabled; the taint and job cases above pass on an OpenClaw-tagged dispatch.
- Every new test is shown failing first, red output in the PR body.

## §41.12 Live test (Matt) and touch points

1. Settings, Connections: add Riverside, sign in, Test. Tools listed with labels. The secret shows in the Secrets list with no way to view it.
2. In chat with an API agent: "Find the three best clips in my latest recording." Then "Cut them, add the logo and export." Works in one or two messages.
3. Same from an OpenClaw agent, and from an Ollama agent (watch whether a local model manages the search-then-call step).
4. Schedule that as a job with the switch off: card and bell appear, Allow, Run again, job completes.
5. Ask an agent to read a web page and then cut a clip in the same message: refused, done on the next message.
6. Edit the connection's address to another host: the secret is gone and it asks to sign in.
7. Make a backup, inspect it: no Riverside token.

Touch points: **GitHub connection** uses this store and connection model (its tokens are ordinary entries). **Events** polls and **Mail** reach services through connections and inherit §41.7. **Agent browser** keeps its own session storage (§40).

## §41.13 Shape

Docs PR first: this file, ADR-0071, the ADR index row, the spec README index entry and decision-log row, and the two cross-reference amendments (a bullet in `ai-integration.md` §4.6.3 naming connection sources, a paragraph in `runtime.md` §36.5.1 naming the connection rules). Then build PRs, one at a time, order for Reed to confirm: (1) secrets store, schema, Settings Secrets list; (2) connections with API-key auth, the two tools, labels, taint sources; (3) OAuth, including the paneapp.ai client file; (4) job gate, consent card and bell; (5) Riverside live test fixes. Each build PR carries the threat-model lines it makes true (§41.10). The new connection code gets its own module; `src-tauri/src/ai/connections.rs` already exists for provider connections and is not extended. Riverside signs in with OAuth and offers only Dynamic Client Registration (Reed's build scope, #553), so the Riverside live test follows build PR 3, and that registration path is the first one tested.

## §41.14 Deferred

Each item has its home here until it gets an issue.

- **Direct tool offering for small services.** If the live test shows local models fumbling search-then-call, services under a tool-count threshold send their tools directly.
- **Trusted source, per connection.** A switch that stops one connection's results from tainting, so a job can read from one service and act on another. Decide after the live test shows how limiting the strict rule is.
- **Local (stdio) servers and their sandbox.** With them: private network and tailnet addresses.
- **MCP resources, prompts, and non-text results.**
- **Provider keys out of backups.** Ruled 2026-11-30: remove the `ai_*` and `supabase_*` accounts from the backup export, keep `sync_master_key`, and say what happens to backup files already made. Tracked in #555; amends ADR-0044 Decision 4.
- **Editable API-key header and scheme.** Ruling 4 (#553, 2026-12-01, build PR 2): `api_key_header`/`api_key_scheme` are fixed at `Authorization`/`Bearer` for every API-key connection in build PR 2 — not user-editable. Design screens 10 to 12 state this as a fact, not a limitation the user can route around. A service that needs a different header waits here until it gets an issue.

## Notes

**Stale text seen near the anchors, for Reed:** `runtime.md` §36.5 still says "Mode: API-only" and its Ruling 2 note says OpenClaw never runs a proactive turn in Pane, while §36.0.1's scheduler row (C28(b)) says jobs on OpenClaw agents run through `run_agent_loop` with the §36.5 surface. Not changed here.

**Keychain accounts.** New family `secret_<uuid>` (reader: `secrets.rs` only). Existing `ai_*`, `sync_master_key` and `supabase_*` untouched.

**Resolved by the audit of PR #554 (2026-11-30):** the two MCP revisions and loopback redirects in Client ID Metadata Documents (§41.5); the receipt renderer cannot carry a card today (§41.9); the OpenClaw dispatch path already runs the shared gate (§41.7).
