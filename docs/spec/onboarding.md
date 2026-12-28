# AI Onboarding

**Last Updated:** 2026-12-27 (#1330: the Connect key field shows dots once a key is accepted)  
**Source:** Extracted from pane-architecture-spec.md  
**Sections:** §6

> **Cross-references:** See [agents.md](agents.md) §24 for agent entity management, [sync.md](sync.md) §22C for gateway operations.

---

## 6. AI Onboarding
> **Status:** BUILT (#1305).
> **Updated:** 2026-11-09 — ADR-0070 (#3195). The account/entitlement model is removed: Pane opens to Home with no sign-in and no entitlement check. §6.0 (new) describes launch; §6.1 is retitled and flag-gated (`account_enabled`, default off); 6.1.2 and 6.1.3 are retired. The ecom backend (`api.paneapp.ai`) is shut down and has no Pane-side consumer.

Onboarding is the path from a fresh install to the Pane Help session. The user sees two screens:

1. **Welcome** (§6.1.4): Start fresh, or a link to restore a backup. Only a fresh install sees it.
2. **Connect** (§6.2): a provider, its key or address, and a model. OpenClaw has a second step, the fingerprint review with the pairing code (§6.6).

Setup then lands on Home in the Pane Help session, with "Getting started" open beside the chat (§6.5). There is no Skip, no agent naming, no Smart Features step, and no upload or interview. Those last two are in New agent (`agents.md` §24.10.1), and Smart Features are in Settings, AI.

`Onboarding.svelte` holds Welcome, the restore, and the hand-off. `OnboardingConnect.svelte` holds the provider, key, and model. `OnboardingOpenClaw.svelte` holds the pairing screens.

There is no sign-in screen on any launch (§6.0, ADR-0070).

### State scope

Pane is local-first. There is no account or entitlement state in the launch path (ADR-0070). The account exists only as the identity for encrypted CRDT sync (ADR-0002, ADR-0004, ADR-0014), and the whole account surface is behind the `account_enabled` flag, default off (§6.0). ADRs that bear on this section:

- **ADR-0070** — Local-first launch. Pane opens to Home with no sign-in; account sign-in, session storage and sync stay in the codebase behind `account_enabled`; the migration never deletes the keychain master key or the stored session.
- **ADR-0024** — Local-only decryption. Stands, strengthened: decryption uses OS-keychain credentials only, and no network token is ever required for data access on any launch.
- **ADR-0026** — Install UUID. The `active_machine_id` half is superseded by ADR-0070. `install_uuid` generation and lifetime stand: it is written into backup metadata (§6.1.4).
- **ADR-0025, ADR-0027, ADR-0036** — retired by ADR-0070. **ADR-0029, ADR-0035** — entitlement halves superseded by ADR-0070. Kept in `docs/adr/` with status lines for history.

### Field model

The fields below drive the routing in this section.

| Storage | Field | Type | Drives |
|---|---|---|---|
| Local DB (`ai_settings`) | `onboarding_completed` | `'true'`, `'false'`, or absent | Whether setup shows at launch (§6.3A) |
| Local DB (`ai_settings`) | `help_tour` | JSON | The Pane Help tour (§6.8) |
| Local DB (`ai_settings`) | `account_enabled` | `'true'` or absent | Whether the account/sync surface is reachable at all. Absent, any other value, or a failed read = off. No UI writes it. See §6.0. |
| Local config (per ADR-0026) | `install_uuid` | UUIDv4 | Backup metadata (§6.1.4). No longer sent anywhere. |
| OS keychain (per ADR-0024) | provider keys, `gateway_token`, `tls_cert_pin`, `supabase_access_token`, `supabase_refresh_token`, `sync_master_key` | strings | Authenticated provider calls; Supabase bearer and sync master key (flag-gated, §6.1 / §6.1.5). Present on existing installs regardless of the flag. |
| Local config — session metadata file | `user_id`, `email`, `expires_at`, `device_id` | JSON object | Token-expiry gating, account identification, sync identity (flag-gated). See §6.1.5. |

### 6.0 Launch (local-first)
> **Status:** SPEC LOCKED 2026-11-09 (ADR-0070, #3195). Build scope follows.

Every launch opens to Home (the Home chat; Jobs is a page on the Desk since #927) with no sign-in and no network call in the launch path. On first launch, when `onboarding_completed` is unset, setup (Welcome, then Connect) is shown over Home; it is all there is between launch and chat. There is no `AuthScreen`, no S7, no S8, no entitlement check at launch or on focus, and no grace-period toast. `auth_check_entitlement`, `auth_take_over_machine` and `auth_email_check` do not exist.

**`account_enabled` flag.** The account surface (§6.1 sign-in, §6.1.5 session storage, Supabase CRDT sync, Settings → Account) is compiled, tested in CI, and reachable only when the `ai_settings` row `account_enabled` is `'true'`. Absent, any other value, or a failed read is off. Nothing in the UI writes the row. One reader per side:

- Frontend: `initAuth` (`src/lib/stores/authStore.ts`) reads the flag before anything else. Off → `authSession` is `null`, `initAuth` returns immediately — no `initAuthInternal`, no `get_auth_session`, no `cleanup_pending.json` read, no 5 s timeout race. Settings renders its Account & Sync tab — tab button and panel both — only when on. `startAutoSync` is reachable only from `initAuthInternal` / `signIn` and so never runs when off.
- Backend: one `require_account_enabled()` guard at the top of every `sync/commands.rs` command that touches session storage, the master key, or Supabase. Off → `Err("account disabled")`. `get_auth_session` and `is_encryption_ready` are read-only and stay callable so tests can assert state.

**Master-key safety rule (ADR-0070 Decision 5).** The flag-off path never calls `clear_encryption` or `clear_auth_session`, never reads or replays `cleanup_pending.json`, and never runs the token-expiry/refresh branch of `initAuthInternal`. After upgrading an existing install to a flag-off build: keychain `sync_master_key`, `supabase_access_token` and `supabase_refresh_token` present; `~/Pane/.pane/auth_session.json` untouched; `cleanup_pending.json` (if any) left in place; `install-uuid.json` untouched; local DB untouched. Turning the flag on later runs `initAuthInternal` exactly as §6.1 describes, cleanup replay and expiry/refresh included.

**Test-mode bypass removed.** `initAuth`'s `import.meta.env.DEV && window.__PANE_TEST_MODE__` mock session existed to satisfy the startup gate; with the gate gone it is deleted, and the e2e fixtures stop setting the flag. The harness boots to Home because that is what the app does.

### 6.1 Account sign-in (flag-gated, default off)
> **Status:** BUILT (sign-in, session storage, sync) but **not a shipping feature**. Reachable only with `account_enabled = 'true'` (§6.0). Kept for planned team sharing and the phone app. ADR-0070.
> **Updated:** 2026-11-09 — sign-in targets Supabase GoTrue directly; the ecom wrapper (`api.paneapp.ai`, ADR-0027) is retired. 6.1.2 and 6.1.3 are retired stubs.

When the flag is on and no session is stored, Settings → Account offers sign-in. There is no sign-in screen at launch and no in-app signup (`api.authSignUp` invokes an unregistered `auth_sign_up`; it is dead code pending Reed's scope).

#### 6.1.1 Sign-in (Supabase GoTrue)

The Account section presents email and password. On Sign In, `auth_sign_in` POSTs `{email, password}` to `{SUPABASE_URL}/auth/v1/token?grant_type=password` with the project `apikey` header — the same endpoint family and response shape `auth_refresh` already consumes. No email-existence pre-check; no wrapper hop; `install_uuid` and `machine_name` are not sent.

- **Success** → Pane receives GoTrue's token response (`access_token`, `refresh_token`, `expires_at`, `user.id`, `user.email`) and persists it per §6.1.5. No entitlement fields exist and none are consumed.
- **Wrong password / unknown email** → GoTrue returns 400 (`invalid_grant` / `invalid_credentials`, version-dependent; Pane keys on the status, not the code); inline error "Email or password is incorrect." with `[Forgot password →]`, which calls `auth_request_password_reset` (already GoTrue-direct).
- **Rate-limited** → GoTrue returns 429; inline error "Too many sign-in attempts. Try again shortly.", Sign In disabled for 30 s. GoTrue does not return a retry-after countdown; Pane uses a fixed interval.
- **Unreachable** → inline error "Couldn't reach Pane. Check your connection. [Retry]". The app is already open on local data; nothing is blocked.

**Token storage.** `access_token` and `refresh_token` go to the OS keychain; `user_id`, `email`, `expires_at` go to the session metadata file. Full contract in §6.1.5.

**Expiry.** On launch with the flag on, `initAuthInternal` compares `expires_at` to `now()`. Expired → `auth_refresh` (`/auth/v1/token?grant_type=refresh_token`); on success the rotated session is saved and sync is configured; on failure `clear_auth_session` runs and the Account section shows signed-out. (This is what `authStore.ts` has done since PR #1033; the earlier "v1 does not invoke refresh" text was stale against the code and is scrubbed here.)

> **Retired with the wrapper (ADR-0070):** the S1a email-check → S1b password → S1c "no account found" split, `POST /v1/auth/email-check`, `POST /v1/auth/signin`, the entitlement snapshot on the sign-in response, `machine_name` / `active_machine_name`, and the "ecom unreachable hard-blocks first sign-in" rule (X6 case 1). The ADR-0029 privacy posture — no account-derived metadata on an anonymous endpoint — stands as a principle for any future account surface.

#### 6.1.2 Subscription state on entitlement responses — RETIRED
> **Status:** RETIRED 2026-11-09 (ADR-0070, #3195). Previously BUILT v0.65.18 (#973, PR #1060).

Pane no longer consumes `subscription_status`, `subscription_action_url`, `next_payment_attempt`, `amount_due` or `currency`. S7 (lapse hard-block) and the 6.1.2.1 grace-period toast are removed from the code. The ecom wrapper that produced these fields is shut down. ADR-0029 §2 and ADR-0036 are superseded; this stub keeps the section number stable for inbound references. Body as of 1.0.84 is in git history at `2e5109d7`.

#### 6.1.3 Single-active-machine check (take-over) — RETIRED
> **Status:** RETIRED 2026-11-09 (ADR-0070, #3195). Previously BUILT v0.65.18 (#973, PR #1060).

Pane no longer evaluates `active_machine_id`, sends `install_uuid` on sign-in, or calls `POST /v1/account/active-machine`. S8 (`S8TakeOver.svelte`), silent sign-out on cached-token mismatch, and `auth_take_over_machine` are removed. ADR-0025, ADR-0035 and the entitlement half of ADR-0026 are superseded. One piece of this section survives and moves: the **sign-out cleanup retry on next launch** (`cleanup_pending.json`, #1079) is still how a partially failed `signOut()` is retried when the flag is on — its contract now lives in §6.1.5 under `clear_auth_session()`. Body as of 1.0.84 is in git history at `2e5109d7`.

#### 6.1.4 Backup restore offer (X8 case 2)
> **Status:** BUILT (backup format v0.18.0, #972; Welcome screen #1305).

`check_fresh_install` decides the first screen: an install with no notes, projects, or chat messages is fresh.

- **Fresh:** Welcome. "Start fresh" is the main button and opens Connect. "Restore from a backup" is a small link under it.
- **Not fresh, or the check fails:** Connect, with no Welcome, no Back, and no restore. A restore replaces everything, so it is never offered over data.

**Restore** opens the file picker for a `.panebackup` file. The backup is unpacked into the local database, settings, and `.pane/system/`. Then `onboarding_completed` is set, the saved tour is read again, and Home opens. A restore never starts a tour. Cancelling the picker changes nothing.

The backup holds the install UUID (`_install-uuid.json`), a plaintext keychain export (`_keychain.json`, `sync_master_key` only since #555, ADR-0044 Addendum C), and metadata (`_metadata.json`), per ADR-0024 Amendment 2026-05-07. Provider keys are not in it. Keeping the file safe is the user's responsibility.

##### 6.1.4.1 Restore error contract

> **Status:** SPEC LOCKED 2026-05-07. BUILT.

The restore flow has fatal errors and non-fatal warnings, distinguished
by whether the failure is recoverable from the user's side at restore
time.

**Step ordering (load-bearing):**

1. Read backup metadata (`_metadata.json`).
2. Schema check: `backup.schema > current` is fatal (block); `backup.schema < current` requires confirmation; `backup.schema == current` proceeds silently.
3. Restore DB.
4. Restore install UUID — fatal on failure (`backup.rs` writes it into backup metadata; a restored install that regenerates its UUID no longer matches the metadata of its own backups).
5. Restore `.pane/system/` — soft on failure (re-syncs from gateway).
6. Restore keychain — soft on failure (recoverable via Settings cascade-UX).

The schema check must precede any state mutation. Steps 4-6 mutate state
only after schema compatibility is established.

**Fatal errors (block restore, return `Err`):**

- `SchemaTooNew` — backup was created with a newer Pane version. UI shows upgrade-Pane message; no "Restore anyway" path.
- `DbRestoreFailed` — SQLite restore failed. UI shows error; user retries or picks a different backup.
- `InstallUuidRestoreFailed` — UUID write failed. UI shows error; user retries before launching Pane (launching with a regenerated UUID makes the install stop matching the metadata of its own backups).

**Non-fatal warnings (continue restore, surface in summary):**

- `KeychainRestorePartial` / `KeychainRestoreFailed` — keychain items
  missing. User re-enters via Settings cascade-UX (§22C.11A.3).
- `SystemFilesRestoreFailed` — `.pane/system/` extraction failed. Files
  re-sync from gateway on next OC connection.

**Schema-older path:** When `backup.schema < current`, restore is paused
for user confirmation before any state mutation. User-cancellation at
this prompt is not an error class; it returns the UI to its pre-restore
state.

**Schema version source (load-bearing).** The `backup.schema` and
`current` values compared in step 2 MUST be read from the schema version
recorded in the `ai_settings` table — the source the migration system
uses — on **both** sides: the version written into a backup's
`_metadata.json` at backup time, and the current version read at restore
time. `PRAGMA user_version` MUST NOT be used: it is always `0` under
cr-sqlite, which collapses this check into a silent no-op (`0 < 0` reads as
“schemas match”). See `backup.md` → “Restore & backup integrity contract”
R4. Pre-launch, backups already written with `schema=0` metadata are nuked,
not migrated.

Full spec including error-class enumeration and UX requirements: see
`docs/spec-prep/2026-05-07-pr1006-spec-decisions/`. The restore UI
(sub-task #971) consumes this contract.

#### 6.1.5 Session storage layer

> **Status:** BUILT (PR #1033). Codifies the storage contract that
> `src-tauri/src/sync/commands.rs` implements; reviewed against ADR-0024
> trust model.

Session state is split across two storage layers per ADR-0024's keychain
stance for sensitive material. The OS keychain holds the bearer
credential (`access_token`) and `refresh_token`; a metadata-only JSON file holds the rest.
This split lets Settings → Account and the sync scheduler read identity
and expiry without unlocking the keychain on every render — only the
bearer is keychain-protected, while the metadata (expiry, identity) is
on disk. Flag-gated: every entry point below returns `Err("account
disabled")` when `account_enabled` is off, except the read-only
`get_auth_session` (§6.0). Storage is never cleared by the flag-off
path (ADR-0070 Decision 5).

##### Storage locations

| Layer | Location | Contents |
|---|---|---|
| OS keychain | service `com.threelane.pane`, account labels `supabase_access_token` and `supabase_refresh_token` | `access_token` (string), `refresh_token` (string) |
| Metadata file | `~/Pane/.pane/auth_session.json`, mode 0600 | `user_id`, `email`, `expires_at`. (`device_id` dropped — machine identity is `install_uuid` per ADR-0026) |

The metadata file is JSON-serialized and atomically written (tempfile +
rename, per file-system.md §2.3A). The keychain entries use the same
service identifier as `gateway_token` and `tls_cert_pin`; the account
label distinguishes per-credential entries.

`refresh_token` is used: on launch with the flag on, an expired
`access_token` is refreshed via GoTrue (`auth_refresh`) and the rotated
session saved; on refresh failure `clear_auth_session` runs and the
Account section shows signed-out (§6.1.1 "Expiry"). The old "v1 does
not invoke it" text was stale against `authStore.ts` and is scrubbed.


##### Entry-point contracts

These four functions in `src-tauri/src/sync/commands.rs` are the only
surface that touches session storage. Any read or write of session state
goes through one of them.

###### `save_auth_session(session)`

Called after a successful `POST /auth/v1/token?grant_type=password` response (§6.1.1) and
after a successful password change (`auth_change_password` contract
below). Writes the session payload across both layers:

- Writes `access_token` and `refresh_token` to keychain.
- Writes `{user_id, email, expires_at, device_id}` to
  `~/Pane/.pane/auth_session.json` (atomic).

Either-failure mode: if the keychain write fails after the JSON write,
or vice versa, `save_auth_session` returns an error and the caller
surfaces a hard sign-in error per X6 case 1. Partial state (one layer
written, one not) is detectable on the next `get_auth_session` call
and treated as no-session.

The GoTrue token response carries no entitlement fields; everything in
it that Pane keeps is listed above. (The former entitlement snapshot —
`subscription_status`, `active_machine_id` and friends — is retired per
ADR-0070.)

###### `get_auth_session() -> Option<AuthSession>`

Called at app launch, on-focus, and before any authenticated API call.
Returns the assembled session for use as `Authorization: Bearer`:

- Reads `access_token` and `refresh_token` from keychain.
- Reads metadata fields from `~/Pane/.pane/auth_session.json`.
- Returns `Some(AuthSession { access_token, refresh_token, user_id,
  email, expires_at, device_id })` only if both reads succeed.

Failure modes returning `None` (= no session; Settings → Account shows signed-out):

- Keychain has no `access_token` entry.
- Metadata file does not exist or fails to parse.
- Metadata file exists but keychain is missing the entry (orphaned
  metadata from a partial `clear_auth_session` failure or migration
  edge case).
- Keychain has an entry but metadata file is missing.

Expiry is **not** checked by `get_auth_session`; it returns the session
regardless of `expires_at`. The caller (`initAuthInternal`, flag on)
checks `session.expires_at > now()` itself and refreshes via
`auth_refresh` if expired (§6.1.1 "Expiry"); on refresh failure it
calls `clear_auth_session`.

###### `clear_auth_session()`

Called on (flag on only — the flag-off path never calls it, ADR-0070
Decision 5):

- Sign-out from Settings → Account (`signOut()` in `authStore.ts`),
  after `clear_encryption`.
- Refresh failure on launch (§6.1.1 "Expiry").
- Any state-recovery path that needs a clean no-session state.

**Sign-out cleanup retry (moved here from retired §6.1.3, #1079).** When
`signOut()` partially fails — `clear_encryption` (master key deletion)
or `clear_auth_session` throws — the app writes
`~/Library/Application Support/Pane/cleanup_pending.json`
(`{ attempts, created_at, cleanup_encryption, cleanup_auth_session }`).
On the next launch **with the flag on**, `initAuthInternal` retries only
the halves marked `true`, increments `attempts`, deletes the flag on
success or after 3 attempts (logged at ERROR, stale state accepted), and
deletes it on any successful sign-in. With the flag off the file is
neither read nor touched.

Removes the session from both layers:

- Deletes the `access_token` and `refresh_token` keychain entries.
- Deletes `~/Pane/.pane/auth_session.json`.

Either-half failure is logged but not fatal; subsequent
`get_auth_session` calls treat partial state as no-session. The function
returns success if either half succeeds (the no-session post-condition
is met).

This function does **not** call `POST /v1/auth/signout` — that is a
separate concern handled by the sign-out caller (Settings) when it
wants server-side invalidation in addition to local clearing.

###### `auth_change_password(new_password: String) -> Result<AuthSession, String>`

Called from the Settings password-change UI. Sends `PUT /auth/v1/user` to Supabase with the new password, persists the rotated tokens Supabase returns, and reports success/failure to the caller.

Behavior:

- Reads the current session via `get_auth_session` to populate the `Authorization: Bearer <access_token>` header for the outgoing request and to retain the identity fields needed to construct the new session.
- On HTTP 200, parses the response body for the rotated `access_token` and `refresh_token` Supabase issues as a side effect of the password change.
- Constructs the new `AuthSession` by combining the rotated tokens with the existing identity fields preserved from the prior session (`user_id`, `email`, `expires_at`, `device_id`) — these fields do not change on password rotation.
- Calls `save_auth_session` with the new `AuthSession` to update both storage layers (keychain entry for `access_token`, metadata file for `refresh_token` plus the preserved identity fields) per `save_auth_session`'s atomic-write contract.
- On success, returns `Ok(new_session)` to the caller.
- On failure (HTTP error, response-parse error, or persistence error from `save_auth_session`), returns `Err(message)`. Existing session is left intact in storage; partial-state recovery flows through `get_auth_session`'s existing orphaned-state detection, which routes the customer to S1. The customer's recovery path is signing in again with the new password just set.

Storage side effects: writes to both layers via `save_auth_session` — keychain entry updated with the new `access_token`, metadata file rewritten with the new `refresh_token` plus the preserved identity fields. No other surface (`Settings.svelte`, etc.) needs to invoke `save_auth_session` separately; the persistence is fully encapsulated inside this function.

Caller-side: `Settings.svelte` shows "Password changed successfully" on `Ok` return and surfaces the error message on `Err` return; it does not need to manage token persistence.

> **Status:** Describes the post-#1036-fix behavior. Ships with #1036's PR. Prior to #1036, `auth_change_password` returned `Result<(), String>`, discarded the rotated tokens from the response body, and did not call `save_auth_session`; the keychain retained the server-invalidated `access_token` and the next authenticated call failed silently. The fix updates both the signature and the persistence behavior, encapsulating session rotation inside the function so callers don't need to be aware of token rotation.

##### Migration from pre-PR-#1033 plaintext format

Customers who installed Pane before PR #1033 have an
`~/Pane/.pane/auth_session.json` file containing the full session
including `access_token`. On first launch under any post-#1033 version,
Pane detects the legacy format (presence of `access_token` in the JSON)
and migrates:

1. Read the legacy JSON.
2. Extract `access_token` and `refresh_token`, write both to keychain.
3. Re-write the JSON without token fields (metadata-only format).

Migration is best-effort: if either step fails, the legacy file is left
in place, `get_auth_session` returns `None` (no keychain entry), and
the customer signs in again from Settings → Account. Existing session is
invalidated; acceptable for a one-time migration step. Runs only when
the flag is on (it lives in `get_auth_session`, which `initAuth` does
not call when off).

This migration logic lives in `get_auth_session` and runs
idempotently — once the JSON is in metadata-only form, the migration
check is a no-op.

### 6.2 Connect
> **Status:** BUILT (#1305).

One screen, top to bottom: Provider, API key or Endpoint, Model, and "Open Pane".

**Provider** is a dropdown. Its rows are `PROVIDER_ROWS` in `src/lib/utils/providers.ts`, the same list New Provider in Settings uses, so a provider added there appears here. Nothing is preselected. Changing the provider clears the key, the status, the models, and any error, and a check still running for the old provider saves nothing.

**API key** shows for a provider with `hasApiKey`. The key is entered once.

- It is checked when it is pasted, on Enter, and on leaving the field, with `validate_<provider>_key`. Leaving the field does not repeat a check of the same text.
- **Accepted:** it is saved once, with one `ai_configure_and_save` call, to the same keychain slot Settings uses. The field's value is then cleared and "Connected" shows. The empty field's placeholder is a fixed row of 16 dots (#1330), and the hint under it reads "To replace the key, paste another." The dots are a constant in the screen, the same for every key and provider. They are not the field's value, so they are never submitted and a pasted key takes their place. They are not the key or a masked form of it, and carry nothing about it, not even its length. A saved key is never prefilled, shown, or masked on screen.
- **Rejected:** the error shows under the field, nothing is saved, and Model stays off. An error that names `openrouter.ai/settings/credits` also gets an "Add credits" link.
- A link to where the provider's key comes from (`apiKeyUrl`) is under the field.

**Model** is a searchable list of what the provider returned, off until the provider is connected. Nothing is preselected, no price is shown, and a model name cannot be typed in. The chosen model is Guide's (§6.8).

**Open Pane** is off until a model is chosen. There is no Skip. Back shows only when there is a Welcome screen to go back to.

#### 6.2.1 Loading the models (#2617)

`fetch_available_models` lists models by saved connection, so it works before any agent exists. The answer covers every connected provider and is filtered to the chosen one.

It returns an error only when every connected provider fails. One provider's failure beside another's success looks the same as an empty list. So when the filtered list is empty, the provider is asked again (with no key given, the backend uses the saved one):

- it answers: "No models available for <Provider>."
- it does not: "Could not reach <Provider>. Check your connection and try again."

A failed list shows its error. All three have a Retry, which needs no second key.

### 6.3 Providers
> **Status:** BUILT.

The shapes of these endpoints are in `docs/spec-prep/2026-05-07-external-contract-captures.md`. Per ADR-0023, code adapts to those shapes.

#### 6.3.1 OpenRouter

Checked with `GET /api/v1/auth/key` (capture §4), which returns key validity and credit balance in one call.

> **Path note:** Three different path strings exist in the wild. Shipped code uses `/api/v1/auth/key` (`src-tauri/src/system_files.rs:628`); vendor docs publish `/api/v1/key`; dev dispatch shorthand was `/auth/key`. Trust order is shipped code first; the spec uses the shipped-code path. Vendor-docs alignment (whether OR's `/api/v1/auth/key` is a stable alias or a deprecated duplicate of `/api/v1/key`) is a separate side issue; not in scope for the redesign spec-lock.

**Validator contract (`validate_openrouter_key`).** The validator MUST distinguish three outcomes and never collapse them:

- **401** → bad/revoked key → "Key rejected."
- **402** → account suspended or credits cannot cover the request → a billing state, not a bad key. Surface the no-credits + propagation copy (as for `limit_remaining = 0`); never "Key rejected." See ai-integration.md §4.3.2.
- **200** → the validator MUST inspect `data.limit_remaining`. `limit_remaining = 0` surfaces the no-credits + propagation hint; a 200 is NOT treated as success without this check. A valid key with zero credits MUST surface the no-credits copy.

#### 6.3.2 Anthropic

Checked with `GET /v1/models` (capture §5), with `x-api-key: <key>` (not Bearer) and `anthropic-version: 2023-06-01`. It does not check credits: a key with no balance passes, and the user sees the billing error on the first message (X5).

- The error envelope (capture §6) is `{"type":"error","error":{"type":"<error_type>","message":"..."},"request_id":"..."}`. `error.error.type` gives the class.
- A 400 `invalid_request_error` with `"credit balance"` in the message is a billing error (`ai-integration.md` §4.3.1).

#### 6.3.3 Ollama

No key. Choosing Ollama probes the default address at once with `ollama_probe_two_step`, and the Endpoint field stays editable. It is checked again on paste, on Enter, on leaving the field after a change, and by "Try again". `http://` and `:11434` are added when missing. Every result shows on the Connect screen, under the field. Nothing is saved unless the probe succeeds.

| Probe result | Shown |
|---|---|
| Models found | "Connected", saved once, and the model list |
| `no_models` | Ollama is running with no models installed: the `ollama pull` command and a link to ollama.com/library |
| `unreachable` | "Couldn't find Ollama", the address tried, and a download link |
| `tags_failed`: `/api/version` answers, `/api/tags` does not | "Found Ollama but couldn't list models. Check the endpoint or try again." |
| `not_ollama` (#756): something answers, but `/api/version` is not an Ollama answer and `/api/tags` is a 4xx, is not JSON, or has no `models` array | Headline "This is not Ollama". Body, when `GET /v1/models` answered an OpenAI-style list (`looks_openai_compatible`): "{endpoint} answered as an OpenAI-style server, like llama.cpp or LM Studio. For local models, Pane needs Ollama for now." Otherwise: "{endpoint} answered, but not as Ollama. Check the address and port." It also has "Choose another provider" |
| Anything else | The probe's own message |

The `not_ollama` wording lives once, in `src/lib/utils/ollama.ts`, and Settings and Add Provider use the same strings.

#### 6.3.4 Venice

Same as the other key providers, with `validate_venice_key`. The key is keychain-only (ADR-0065 D4).

### 6.3A Onboarding Check Logic
> **Status:** BUILT v0.19.1 (#398). PRESERVED VERBATIM from prior §6.3A — verdict SURVIVES per Reed's audit 2026-05-07.

**Implementation:** `should_show_onboarding()` in `notes.rs` is the single source of truth for whether to show onboarding. The frontend calls this function instead of checking `ai_settings.onboarding_completed` directly.

**Check order:**
1. If `onboarding_completed` = `"true"` → skip onboarding (fast path)
2. If `onboarding_completed` = `"false"` → show onboarding (explicit user intent to re-onboard)
3. If flag missing, check for existing content (notes, projects, chat messages):
   - **Notes exist** (non-deleted) → auto-set flag to `true`, skip onboarding
   - **Projects exist** (non-system) → auto-set flag to `true`, skip onboarding
   - **Chat messages exist** → auto-set flag to `true`, skip onboarding
4. If database is completely empty → show onboarding (fresh install)

**Self-healing:** When content exists but the `onboarding_completed` flag is missing (due to migration bugs, DB wipes with content preserved, or manual DB edits), the function auto-sets the flag to `true`. Next launch hits the fast path. This prevents onboarding from re-triggering on upgrade for users with existing content.

**Why not just check the flag?** Previous implementations had a migration bug that lost the `onboarding_completed` flag while preserving user content (notes, projects, chat history). Checking only the flag would force these users through onboarding again, losing gateway credentials and agent configuration. The content-based fallback recovers gracefully.

**Frontend integration:** `+page.svelte` calls `invoke('should_show_onboarding')` at launch. An existing install gets no setup screen, no Guide, and no tour.

**A check that fails (#1305).** The call also finishes a tour start that was cut off (§6.8). If it returns an error, setup is not shown. A full-window message, "Pane could not finish setting up", shows the error with two buttons:

- **Try again** runs the check again. If it then finishes the tour, the tour opens as in §6.5. If it fails, the new error shows.
- **Continue** closes the message and leaves the app as it is. The next launch tries again.

### 6.4 Smart Features
> **Status:** Not part of setup since #1305. Sections 6.4.1 to 6.4.5 and 6.4.7 described the setup screens and are retired. 6.4.6 is current.

Smart Features are set up in Settings, AI (`smart-routing.md` §27.6.2). They use their own provider setting, separate from the agent's chat provider. (#2988)

#### 6.4.6 Per-feature runtime gate

> **Cross-references:** ADR-0038 (amended 2026-05-19) + smart-routing.md §27.6 — call-path matrix for which dispatcher reads which model setting, behavior on null.

Each Smart Features-driven feature reads its own canonical model setting at runtime:

| Feature | Reads | Behavior when set | Behavior when null |
|---|---|---|---|
| Extraction (memory + daily logs) | `extraction_model` | Runs via internal provider, using selected model | Silently disabled — no extraction, no daily logs from memory pipeline |
| Smart Routing (tier-based model dispatch) | `simple_tier_model` | Runs via internal provider | Silently disabled — chat continues via primary at a single tier |
| Rerank (memory-search result re-ordering) | `memory_search_llm_rerank_model` | Runs via internal provider | Silently disabled — memory search returns un-reranked results |

"Silently disabled" means: the feature does not run, no error surfaces to the customer, no toast or banner appears. In Settings → AI tab → Smart Features section, the corresponding pickers render with their current value (which may be empty) per ADR-0037 §4. **Chat continues to work via the primary provider regardless of any null fields.**

First-run setup never sets these three fields, so all three features are off on a new install until the user sets them in Settings.

No cross-feature fallback. `extraction_model` does not fall back to `simple_tier_model`, primary, or any other setting. Null means disabled; the customer enables a feature by setting its model in Settings → AI tab → Smart Features.

### 6.5 Hand-off to Pane Help
> **Status:** BUILT (#1305).

"Open Pane" calls `help_tour_start(runtime_type, model)` (§6.8). For OpenClaw, setup calls it with `('openclaw', '')` in the same step as the agent import, right after it.

| Result | What setup does |
|---|---|
| A tour | Opens the tour's session by its `session_id`, then "Getting started" on the Desk, then reads the tour again (`src/lib/services/openHelpTour.ts`); an `active` tour then opens its current lesson's screen (§6.8). The session is opened by id because launch has already opened another Home session behind setup |
| Nothing (an install that has agents) | Sets `onboarding_completed`, which the start does not do here. Without it, setup would return at every launch. Home opens, with today's greeting |
| An error, from the start, from opening the session, or from saving the flag | Stays on the screen and shows it. The same button tries again. A start that has already run returns the same tour, so trying again makes nothing twice |

After either of the first two, `pane-onboarding-complete` is sent and setup closes.

#### 6.5.1 Completion states

Setup has one flag, `onboarding_completed`. The start sets it with the tour, or setup sets it when there is no tour. Until then, quitting shows setup again at the next launch, except as §6.3A and §6.8 say.

For OpenClaw, setup saves `onboarding_completed` as `false` before the import (#1327). A quit after the import and before the tour is saved therefore shows setup again at the next launch (§6.3A rule 2), and does not mark setup complete. If the flag cannot be saved, the error is shown and nothing is imported.

#### 6.5.3 First message

> **Split-machine only (#2649).** OpenClaw is split-machine only. There is no topology choice and no same-machine detection.

- **With a tour**, the first message is lesson 1. The start sets `greeting_sent`, so the greeting below is skipped.
- **With no tour**, `ChatSidebar.svelte` seeds one fixed message in the Home chat when `pane-onboarding-complete` arrives and `greeting_sent` is not `'true'`. The provider comes from `ai_load_config` (`derive_active_provider_label`), never from the retired `ai_settings.provider` (ADR-0063 D8). With a provider, it is the fixed greeting (see "Post-onboarding greeting (#1223)"). With none, it is: “Welcome to Pane! To start chatting, set up an AI provider in **Settings → AI**. You can use OpenRouter, Anthropic, or a local Ollama server.”

Neither message is an AI call (§29).

#### 6.5.6 Seeding

Setup writes no Soul, no Memory, and no upload. Guide's Soul comes from the bundled file (§6.8). Uploading documents and answering questions are in New agent, and their contract is `agents.md` §24.10.1a to e. A fresh install has no projects (`default-project.md`).

### 6.6 OpenClaw Integration
> **Status:** BUILT. The setup screens were redrawn in #1305. The pairing and import are unchanged.

Choosing OpenClaw on Connect pairs with a Pane Gateway by address and pairing code. There is no key and no model to enter: OpenClaw chooses the model (§6.6.6).

> **Spec routing:** This section covers the onboarding screens and the high-level transport claims they make. The full transport details — gateway pairing protocol, auth/token model, TLS fingerprint pinning, sync endpoints — live in `docs/spec/sync.md` §22C. The new §22C.22 "Onboarding Integration" sub-section bridges the screens here to the gateway operations there.

#### 6.6.3 SplitMachine flow
> **Status:** BUILT.

> **Amended (2026-08-22, #2642/#2630 — architecture reversal).** The "Settings inline pairing flow" referenced throughout this section (§22C.11A.5) no longer runs inside `ProviderConnectionCard.svelte`. It now runs inside `NewProviderModal.svelte` (the "New Provider" modal), which owns the full OC ceremony end-to-end and can be entered either from the provider picker (fresh connection) or via a `startCeremony: 'pair' | 're-pair'` deep-link prop set when the user clicks "Pair gateway"/"Re-pair" on the (now manage-only) card. The shared `ocPairingCeremony.ts` module this note describes is unaffected — both onboarding and the modal still call the same shared ceremony functions; only the modal, not the card, is the Settings-side caller now. See `docs/spec/sync.md` §22C.11A.5's matching amendment.

> **Status (#2649, PR 3A):** the pairing-ceremony mechanics this section describes (steps 1-3: URL entry, verify-and-connect, initial sync) are now implemented via a single shared module, `src/lib/services/ocPairingCeremony.ts`, called by both this onboarding flow and the Settings inline pairing flow (§22C.11A.5 / `NewProviderModal.svelte`, formerly `ProviderConnectionCard.svelte` — see amendment above) — previously each screen reimplemented the ceremony independently and had drifted (Settings had first-pair/re-pair routing and wrote `gateway_paired_at`; onboarding had neither). Onboarding now also adopts:
> - **First-pair/re-pair routing** (`oc_agent_row_exists` — a DB row-existence check, not `info.connected`) before Step 3's initial sync: first pair still calls `sync_initial_import`; re-pair (re-onboarding onto an install that already has OC agent rows, e.g. after a prior disconnect) instead calls `check_oc_agent_collisions` then, gated on the result, `reimport_oc_agents` — exactly the routing Settings already had (see `docs/spec/sync.md` §22C.22.8 and the #2647/#2648 D18 fix this mirrors).
> - **`gateway_paired_at`** is now written on this path (previously only the Settings re-pair flow wrote it).
> - The redundant second `ai_configure_and_save` call and the redundant `fetchOcModels()` call that Step 3's old `runOcSync()` made after the initial sync (re-doing work the pairing ceremony already did in Step 2) are removed.
> - The dead `provider_state = configured_verified` write (§22C.22.5 documents this key; it has zero readers anywhere in the codebase) is removed from this path. See §22C.22.5's note for the corresponding sync.md status update.
>
> **Status (#2649, PR 3B).** The same-machine screens referenced above as "out of scope, tracked separately" (`openclaw-detect`, `oc-agent-discovery`, `AgentDiscovery.svelte`) are now deleted entirely. OpenClaw is split-machine only — same-machine was never an allowed topology and running OC on the same machine as Pane violates the isolation boundary that makes split-machine deployments secure. No live install carried same-machine state, so removal required no migration. See §6.5.3's split-machine-only note.

Prerequisite chain (per Q2): OC installed → Tailscale on both machines → Tailscale connected → Gateway DMG installed on OC machine → Pane DMG installed on user machine → onboard with Gateway URL. Customer is expected to have these in place before reaching this flow. Setup help (sub-task #932) covers the prerequisite documentation including ssh-via-Tailscale for headless OC machines (sub-task #23).

**Step 1 — Gateway URL, on the Connect screen.** The provider dropdown stays, with the Gateway URL field under it and the disclosure: "Pairing enables automatic two-way sync. The gateway receives supported Pane agent workspace context—including identity, instructions, memory, tools, and logs—and may update local allowlisted agent files."

`https://` and `:18789` are added when missing. An `http://` address is refused before anything is sent. Continue reads the gateway's fingerprint. "Can't reach that address" and "Something responded but it doesn't look like a Pane Gateway" are separate errors. The address the user typed is the only one used from here on: nothing in the gateway's unauthenticated health answer changes it.

**Step 2 — Verify & Connect.** A second screen shows the TLS fingerprint for the user to compare, then the 8-digit pairing code field, then Connect. No code can be sent before this screen. "Fingerprint doesn't match" and Back return to step 1 and forget the fingerprint.

**Obtaining the pairing code and TLS fingerprint.** Pane fetches the TLS fingerprint over the wire from the gateway's `/v1/health` endpoint at URL-probe time and displays it on screen. To verify, the user reads the fingerprint that Pane Gateway emitted to its stderr on startup (visible in the terminal where `pane-gateway` is running on the OC machine) and visually compares it against what Pane is displaying. If they match, accept; if not, hard-block.

The pairing code is different: it's not fetched over the wire. Pane Gateway emits the 8-digit pairing code (5-minute expiry) to stderr alongside the fingerprint on startup. The user reads the code from the gateway's terminal and types it into Pane's pairing-code input field.

**If the code expires before the user finishes entering it** (5-minute window starts at gateway startup), the user runs `pane-gateway pairing-code` on the OC machine to generate a fresh code. The new code has its own 5-minute expiry. The TLS fingerprint does not expire and does not need to be re-fetched — it's stable across the gateway's lifetime because the cert persists at `~/.pane-gateway/gateway.crt` (default; configurable via `GATEWAY_DATA_DIR` env var).

The `openclaw` CLI is not involved in pairing. Pairing is between Pane and Pane Gateway, both of which are Pane-owned components; OC is the downstream service the gateway proxies for. Earlier drafts of this section referenced `openclaw gateway pairing-code` and `openclaw gateway fingerprint` — those commands do not exist and were a spec error.

On Connect:

1. Pane verifies the fingerprint matches what the gateway returned at probe time. Mismatch → §22C.4.3 hard-block (no Continue path, customer must abort and re-pair).
2. Pane calls `POST /pair` with the entered code (capture: external-contract-captures §1).
3. On success, gateway returns a 90-day bearer token + `expires_at` + `tenant_id`. Pane stores `gateway_token` (encrypted), `tls_cert_pin`, `gateway_url`, `paired_at`, sets `provider_type = openclaw`, `topology = splitmachine`.

**Pairing-code semantics (capture §3 informs UX):**
- Code is 8-digit numeric, generated cryptographically (`OsRng` per #722; transitional `thread_rng` pre-#722).
- Code TTL is 5 minutes from generation.
- Code is one-time-use; on success it's invalidated.
- Wrong code does *not* invalidate the active code — customer can retry on typos within the 5-minute window.
- Generating a new code on the OC side overwrites any previous active code (single-slot).

Error mappings on `POST /pair` (capture §2 — only `Unauthorized(_)` reachable from this handler; messages distinguish sub-cases):

| Wire `message` | Customer copy |
|---|---|
| `"Pairing code expired"` | "Code expired. Generate a new code on your OC machine." |
| `"Invalid pairing code"` | "Code didn't match. Try again or generate a new one." |
| `"No active pairing code"` | Same as expired — guidance is to generate a new one. |
| Network error (any layer below `/pair`) | Actual error string from gateway (e.g. `"Pairing failed: error sending request..."`). Fallback if empty: `"Pairing failed — check that the gateway is reachable and the pairing code is correct."` [Retry] |

**Step 3 — Initial sync.** After successful pairing, `GET /v1/sync/initial` pulls every agent's whitelisted identity files. Per Q-decision, v1 ships retry-all-or-fail-pairing on any sync failure (sub-task #21); partial-success state is not maintained. Sub-task #25 (graceful partial-sync handling) is filed POST-LAUNCH.

Setup sets no time limit of its own on this step: the backend's gateway requests have theirs, and a re-pair question waits for its answer. A first pairing or a re-pair whose import returns no agents shows "The gateway sent no agents. Check that OpenClaw has an agent, then press Retry." and does not start the tour (#1327, #1357). After a re-pair, Retry asks the re-pair question again.

On failure the error shows with Retry and Back. Retry imports again with the token already held, since a pairing code works once. Back returns to Verify & Connect. There is no skip. A stale gateway token (`oc_handshake_timeout`) has its own recovery text (`sync.md` §22C.5.4).

A re-pair asks first, since it overwrites local agent files. Declining shows "Re-pair cancelled, nothing changed", with Try again and Back, and starts no tour.

**Step 4 — Hand-off.** The tour starts in the same step as the import (§6.5). If the start fails, Try again runs only the start, never a second import. If the gateway sent a version warning at pairing, it is shown with a Continue, and Pane opens after that. The tour has already started by then.

> **Note on retired SameMachine "Point OpenClaw" screen.** The pre-redesign flow had a "Point OpenClaw to Pane" screen at the end of OC onboarding for the SameMachine case. With the redesign, SameMachine relies on symlink + agent-discovery at startup (§24.0); SplitMachine relies on gateway sync. Neither needs the customer to run an `openclaw config set` command on the OC side at onboard time — that step retires.

#### 6.6.4 Identity File Whitelist
> **Status:** BUILT. PRESERVED VERBATIM from prior §6.5.4 — verdict SURVIVES per Reed's audit 2026-05-07.
> **Annotated 2026-07-28 (#2030 / ADR-0060):** Whitelist membership governs *sync*, not local generation. Locally-created (non-OC) agents generate only IDENTITY.md, SOUL.md, MEMORY.md (ADR-0060 D1); the remaining whitelisted files are OC-authored and arrive via sync. RULES.md in particular is no longer generated by onboarding (ADR-0060 D3) but its sync entry is retained — OC may still sync one over.

Only these files are synced between Pane and OpenClaw:

| File | Purpose |
|------|---------|
| SOUL.md | Agent personality and behavior |
| MEMORY.md | Long-term memory index |
| IDENTITY.md | Agent identity metadata |
| USER.md | Information about the human user |
| TOOLS.md | Tool configuration and notes |
| AGENTS.md | Agent operating rules |
| HEARTBEAT.md | Periodic check instructions |
| RULES.md | Additional constraints |
| INVARIANTS.md | Architectural hard constraints |

Work artifacts (scripts, builds, drafts, SQL dumps) are never synced. They belong in task workspaces (§17.6), not in `.pane/system/`.

#### 6.6.5 Imported agents

Setup has no screen for the imported agents. OpenClaw's config decides the main agent, and an agent can be renamed in Settings, Agents.

#### 6.6.6 OC-mode model resolution — agent registry as source of truth
> **Status:** BUILT (v0.65.74, PR #1322)
> **Status:** BUILT (v0.65.77, PR #1353) — hotfix: oc_agents_url helper strips trailing /v1 before appending /v1/agents; ai_configure_and_save now passes raw endpoint to fetch_oc_agent_model. (#1345)
> **Status:** BUILT (v0.67.9, PR #1486) — bugfix: `ai_configure_and_save` now restores previous `state.provider` on error via `ProviderRestoreGuard` drop-guard instead of leaving `AiProvider::None` permanently (which blocked chat via #1460 guard). Frontend `submitPairingCode` resets `pairingStep` on all failure paths; step 3 template now shows errors + cancel. (#1485)

In OC mode (`provider: "openclaw"`), Pane resolves the AI model by calling `GET /v1/agents` on the configured gateway and reading the `model` field of the agent whose `oc_agent_id == "main"`.  **Zero hardcoded fallback strings are permitted in this path.**

- `ai_configure_and_save` (in `src-tauri/src/ai/connections.rs`) calls `fetch_oc_agent_model` when the incoming `model` argument is absent or equals the routing sentinel `"openclaw"`.  If the gateway is unreachable, returns 4xx/5xx, or returns no `model` field, the call returns a clear user-facing error and the configuration is NOT saved.  On error, the prior `state.provider` is restored (not left as `AiProvider::None`) via a `ProviderRestoreGuard` drop-guard to prevent the #1460 async-race guard from permanently blocking chat.
- The model stored in the DB (and sent in every subsequent chat request) is the real value from the gateway — e.g. `"anthropic/claude-opus-4-7"` — never the sentinel `"openclaw"` or any baked-in literal.
- G3 (`forbid-hardcoded-constants.yml`, mode: `fail`) is the regression guard.  Any future `"anthropic/claude-*"` literal introduced in production Rust outside `context_budget.rs` will fail CI.  See `docs/dev-hygiene-playbook.md` Appendix E §G3.

In BYOK mode (OpenRouter / Anthropic / Ollama), the model is supplied by the user picker.  This section does not apply to BYOK paths.

### 6.7 Re-onboarding cases (X8 reference)
> **Status:** Cross-cutting; specific sub-task assignments below.

Three cases where a customer re-enters some part of onboarding:

**Case 1 — Customer wipes Pane data.** Full re-onboarding. Treat as first-run. `install_uuid` is regenerated (per ADR-0026); backup metadata written from then on carries the new UUID. Nothing is reported anywhere.

**Case 2 — Customer migrates to new machine.** Backup-restore offered at §6.1.4. If accepted, Connect is skipped; customer lands in Home with restored data.

**Case 3 — Customer adds an OC machine for SplitMachine after BYOK onboarding.** Run the OC-side onboarding from the OC machine (covered in OC's documentation, not Pane's). On the Pane side, the customer changes provider in Settings via cascade-UX (§22C.11A.3); inline pairing flow runs in Settings (§22C.11A.5), not via re-entering this onboarding wizard. No new branch in the onboarding flow.

Multi-machine sync is not a shipping feature. The account/sync engine that would carry it is present but behind `account_enabled` (§6.0, ADR-0070). On OC paths, gateway-side single-Pane pairing rejection (sub-task #7) still applies. The former single-active-machine enforcement (§6.1.3) is retired; no onboarding/help copy mentions machines.

---

### 6.8 Pane Help lesson file (#1301)

The Pane Help lessons and Guide's Soul are bundled text: `src-tauri/src/help/lessons.md` and `src-tauri/src/help/guide-soul.md`, compiled into the app and read by `src-tauri/src/help/mod.rs`. The tour commands below read them. The lesson list page calls `help_tour_state`, and the lesson bar calls `help_tour_next` and `help_tour_skip` (both below). Connect calls `help_tour_start` (§6.5).

**File format.** Four header values come first, one list item each: `Session name`, `Agent name`, `Agent description`, and `Lesson list page title`. Each lesson follows under `## Lesson N`, numbered from 1 in order:

| Field | Written as | Rule |
|---|---|---|
| Id | `- **Id:**` | Unique in the file |
| Title | `- **Title:**` | |
| Subtitle | `- **Subtitle:**` | |
| Applies to OpenClaw | `- **Applies to OpenClaw:**` | `yes` or `no` only |
| Desk | `- **Desk:**` | The screen opened beside the chat: `lessons`, `all_projects`, `project_board`, `jobs`, or `unchanged` only (#1330) |
| Guide says | `**Guide says**` on its own line, then the text | Ends at `Try it`. Kept as written |
| Try it | `**Try it:**` | One line |
| Menu labels named | `**Menu labels named:**` | Comma-separated, ends with a full stop |
| Templates named | `**Templates named:**` | Optional. Same list form |

The parser rejects a missing or empty required field, an unknown or repeated field, a duplicate id, and numbers out of order, and it names the header or lesson and the field. Lesson counts come from the parsed list. Notes for the build are never put in a bundled file.

**Label rule.** Every label in `Menu labels named` must be an app label as the app shows it. `src/lib/helpLessonLabels.table.ts` records, for each one, the file and exact snippet that shows it, in a file the app renders, and `src/lib/helpLessonLabels.test.ts` fails when a label has no entry, an entry is unused, or a snippet is gone. A label that is the session name is checked against the header. No label is pending: `Next` is anchored in the lesson bar. Names in `Templates named` must be agent templates the app offers. `CI — Frontend` watches `src-tauri/src/help/**`, so a lesson-only change runs this test.

**Tour commands** (`src-tauri/src/help_tour.rs`). Lesson text, the session title, the agent's name and description, and lesson counts come from the lesson file. No command takes a key or calls a model.

| Command | Does |
|---|---|
| `help_tour_start(runtime_type, model)` | The start rules below. Returns the tour, or nothing on an existing install |
| `help_tour_state()` | Nothing if there is no tour. Otherwise the status, ids, header values, the lesson count of the file, the newest project's id (`desk_project_id`, or nothing), and the lessons that apply, each with number, title, subtitle, desk, and done or current |
| `help_tour_next(expected_lesson_id)` | Only for an `active` tour whose current lesson has that id: saves the next lesson's message and the new state in one transaction, and returns the message. On the last lesson it sets `done` and returns nothing. Otherwise it changes nothing and returns nothing |
| `help_tour_skip()` | Sets an `active` tour to `skipped` and keeps its lesson. Any other tour is unchanged |

**Start rules, in order.**

1. A tour with status `starting` is finished, using its saved ids. The exception is one with no agent row, when `onboarding_completed` is `true` or `runtime_type` is `openclaw`: it is dropped, and rules 3 to 7 apply.
2. Any other tour is returned unchanged.
3. `onboarding_completed` is `true`: an existing install. No Guide and no tour.
4. The default agent is an OpenClaw agent: no agent is created, the session is bound to that agent, and its Soul is not written.
5. Any `ai_agents` row exists: no Guide and no tour. This includes an install whose own default is not OpenClaw and that has just paired OpenClaw (#1327).
6. `runtime_type` is `openclaw`, so there is no agent to use: an error.
7. Otherwise Guide is created with the given provider and model (the model must not be empty), with "Make this my default agent" off. It becomes the default because no other agent exists.

**Start and resume.** The tour row is saved with status `starting` and a new agent id before anything is created. Each thing is then made only if it is missing: the agent by id, Guide's Soul only into an empty `SOUL.md`, the Home session by saved id or by agent and title (it becomes the active session), and the first lesson's message under an id derived from the session. A lesson message is the "Guide says" text, then the "Try it" line. Status `active`, `greeting_sent`, and `onboarding_completed` are set together, last. At launch, `should_show_onboarding` finishes a `starting` tour before its other checks when the agent row exists; if that fails it returns the error and the tour stays `starting`. With no agent row, the other checks apply. Guide is never identified by its name, and no second agent is made for its folder.

**Dropping an unfinished start (#1305).** The tour row is deleted. Its agent folder is removed only if no agent holds it, `SOUL.md` and `MEMORY.md` are empty or missing, and it holds nothing else but `IDENTITY.md` and an empty `logs` folder. A folder with any other content is kept, and the launch integrity check can then recover it as an agent. A folder that cannot be removed is logged and does not stop the start.

**State.** One `ai_settings` row, key `help_tour`, JSON: version, status (`starting`, `active`, `done`, or `skipped`), agent id, session id, lesson id, and lesson number. No schema change. A value that cannot be read is an error, not "no tour". The lesson id is what counts; the number is used when an update has removed the id.

**OpenClaw.** Lessons marked `Applies to OpenClaw: no` are left out of the state and passed over by next. Numbers are not changed, so the list reads 4 of 12, then 6 of 12.

**Cut off before the agent row.** If a start is cut off after Guide's folder is written and before its agent row is saved, the launch integrity check (§24.13 in `agents.md`) leaves that folder alone while the tour is `starting`. With no agent row, setup is shown again, and the next start finishes into the same folder. An edited `SOUL.md` is kept.

**Lesson doc in the prompt (#1302).** In the tour's saved session, the AI is told the lessons and which one the user is on. After the chat's system message is built, `help_tour::add_lesson_block` puts this block into it, ahead of the clock paragraph (§26.5 in `ai-integration.md`). It is not part of the workspace context. The session is found by the saved session id, never by a title or an agent name.

- The block is a `## Pane Help lesson doc` heading, the sentences "This is the Pane Help session. Answer questions about Pane from this doc only.", and one `### Lesson N: title` section, with the lesson message's text, for each lesson that applies to the tour's agent.
- While the tour is `active`, a `## Current lesson` section follows: "The user is on lesson N of M: title. Asking a question does not move the lesson. Only the Next button does." M is the lesson count of the file.
- When the tour is `done` or `skipped`, the lesson doc stays and the current lesson section is left out.
- A `starting` tour, no tour, or any other session: the request is unchanged. Background jobs get no block.
- A tour that cannot be read is logged under `[HELP-TOUR]`, and the message is sent without the block. Chat does not fail.

**Lesson list page (#1303).** `GettingStarted.svelte` draws the state on the Desk, read through `stores/helpTour.ts` when the app starts and when the page is shown. The tour commands emit no event, so what changes the tour reads it again. The title and every lesson's number, title, and subtitle come from the state. The band shows the title and, at the right, "Lesson N of M" (M is the file's lesson count), or when the tour is `done`, "All M lessons done", or "All lessons done" when fewer lessons apply. Below are a progress line (done lessons over listed lessons) and one row for each listed lesson. A done lesson has a tick in place of its number and "Done"; the current one reads "You are here", also after Skip. A done row and the current row are buttons, named for their lesson; an upcoming row is not a control. A click opens the tour session if it is not the open one, unfolds a folded chat, and scrolls the chat to that lesson's message, top aligned (#1330). A click on a done row leaves the Desk on the list. A click on the current row also opens the current lesson's screen (below). A click never moves the tour. A lesson older than the loaded messages is reached by loading older pages until it is there. A message that is in no page, or a page that cannot be loaded, is said in the chat, and a session that cannot be opened is said above the list. With no tour the page says "No lessons to show." and has no title; a read that fails shows its error. A row's "Done" or "You are here" is at the right of its title line, so the subtitle has the full width. When the band is too narrow for the title and the note, the note is not drawn.

**The Desk follows the lesson (#1330).** Each lesson's `Desk` line names the screen beside the chat. The page chooses no screen by lesson number, lesson id, or project name. The line is not part of the lesson message or of the lesson doc in the prompt.

| Value | Screen |
|---|---|
| `lessons` | The lesson list |
| `all_projects` | All Projects |
| `project_board` | The board of the newest top-level, non-system project by `created_at`, however it was made, found by id. All Projects when there is none |
| `jobs` | Jobs |
| `unchanged` | The Desk is left as it is. After a launch it shows the lesson list |

| Moment | Desk |
|---|---|
| Next | The new lesson's screen |
| Finish | The lesson list, all done |
| Skip | Left as it is |
| A launch into the tour's own session, tour `active` | The current lesson's screen. A launch into any other session is as without a tour |
| Setup, or "Try again", with an `active` tour | The current lesson's screen |
| A click on the current row | The current lesson's screen |
| All lessons | The lesson list, from any screen |

A screen is opened only while the tour's session is the open one. The move changes only the Desk: the chat is not reloaded, its paging is kept, an open note is closed first, and no model is called. A screen that cannot be opened is said in the lesson bar, also after Finish. While the tour is `active` and its session is open, a project's name moves only the Desk (`home-views.md` §42.2).

**Opening the lesson list (#1304).** Two ways: "All lessons" in the lesson bar, and `show_view` with `view: "getting_started"` (§42.7 in `home-views.md`), which is how Guide reopens the list after the tour. Neither changes the chat session.

**Lesson bar (#1304).** `LessonBar.svelte` sits above the message box, under the read-only notice when there is one. It shows only while the tour is `active` and the open session is the tour's saved session, found by id and never by title. It reads "Lesson N of M" (M is the file's lesson count), with All lessons, Skip, and Next. On the last lesson that applies, the button reads "Finish" and there is no Skip. All lessons opens the lesson list on the Desk and keeps the open session. No button calls a model, and asking a question leaves the bar where it is. Next also opens the new lesson's screen (above, #1330).

- Next calls `help_tour_next` with the current lesson id. The returned message is added to the chat once, without reloading the session. If the user sent a question while the lesson was being saved, the question and its reply stay after the lesson.
- Next is off while the AI is answering or reconnecting. Skip stays on.
- One call runs at a time, so a double click moves one lesson. After every call the tour is read again.
- A call or read that fails shows its error in the bar.

**Earlier lessons (#1330).** Every lesson message stays open in the chat, in order, after Next, Skip, and Finish.

---

## End of §6 replacement.

---

## Post-onboarding greeting (#1223, v0.65.54)

> **Amended #1541 (fixed template):** the greeting is a fixed string, not a model-generated introduction. It is **not an AI call** — it does not call `ai_chat_stream` for generation and does not dispatch through either provider path (§29). No smart-routing decision applies (smart-routing.md §27.6.5 is retired). See the ADR-0039 supplement (2026-07-15).

After onboarding completes with no Pane Help tour (§6.5.3), `ChatSidebar.svelte` seeds a fixed greeting as the first message in the Home chat:

1. **Fixed template, not generated.** The greeting text is the fixed string:
 > Hey there, I'm [agent]. Very nice to meet you. What would you like to do first?

 `[agent]` is the main agent's display name, read from `ai_agents.name WHERE is_main = 1`. If the name is empty or unavailable, the fallback is `Pane` (unchanged from ADR-0039). The agent does not improvise its own introduction; the template contains no persona claims, so the greeting cannot confabulate identity or personality text — this is the #1541 fix. IDENTITY.md still carries the name into the system prompt for all subsequent (real) messages.

2. **Persists as the first assistant message.** The greeting is saved and displayed as a `role: 'assistant'` message and remains in the thread (scroll-back-able) — it is **not** removed after render. The prior behavior (generate, then hide from history) is removed.

---

## Project greeting (#1541)

> **Status:** SPEC'D — new for #1541. No project greeting existed previously; project chats showed only the static fresh-session hint (`FRESH_SESSION_HINT`) with no agent message.

When a project's chat thread is opened with **no prior messages** (empty thread), Pane seeds a fixed greeting as the first message in that thread. Like the Home greeting, it is a fixed template — **not a model call** — and does not dispatch through either provider path (§29).

**Text:**
> Hey there, I'm [agent]. I'm here to help with [project-name]. Where would you like to start?

**Variables:**
- `[agent]` — main agent display name, `ai_agents.name WHERE is_main = 1`. Fallback `Pane` if empty/unavailable (per ADR-0039).
- `[project-name]` — the project's name, `projects.name` (via `context.projectName`).

**Fire trigger (behavioral rule):** Evaluated **when a project's chat is opened** — i.e. the user navigates into that project's chat and its thread loads. This is the project analogue of the Home greeting's `pane-onboarding-complete` trigger. At that moment Pane checks the empty-thread condition: if the thread for that `project_id` has zero user/assistant messages, seed the greeting as the first message; otherwise do nothing. Seeding makes the thread non-empty, so on any later open the condition no longer holds and the greeting does not re-fire. The trigger is the empty-thread state at open time, not a persisted per-project "first-ever" flag (self-healing, no new schema). If a user later clears a project thread back to empty, the next open re-seeds the greeting — accepted: a fresh project thread gets a fresh greeting.

**Render:** Saved and displayed as a `role: 'assistant'` message, the first message in the project thread. Renders as an agent bubble with the agent-name header — same mechanism as the Home greeting. No render changes.

**Relationship to the fresh-session hint:** The project greeting *supplements* `FRESH_SESSION_HINT`, it does not remove it. Once the greeting seeds the first message, the thread is no longer empty, so the hint (shown on empty/fresh threads) does not display for that thread. The hint's behavior is unchanged wherever no greeting seeds.

**Fallback (cannot render broken):** If `[project-name]` does not resolve (missing/empty project context), Pane does **not** render `"...help with ."` — it skips the greeting and falls through to the existing `FRESH_SESSION_HINT`. If `[agent]` does not resolve, the `Pane` fallback name is used and the greeting still renders. The greeting seeds only when a valid `[project-name]` is present.

---

## Workshop screen — note persistence and user editing (#1225, v0.65.55)

> **#1305:** first-run setup no longer has a workshop. This contract is for New agent (`AgentCreateOverlay.svelte`), the only place that opens `WorkshopReview.svelte`. Notes below that name `Onboarding.svelte`, `processUpload`, `processQuestions`, or `saveAndComplete` are history.

Before entering the workshop screen, the component calls `ensureNote()` for both documents (Memory, Soul). This function:
1. Searches existing notes in the **workshop sentinel scope** (agents.md §24.10.1e — a reserved `project_id` not backed by a `projects` row; no default project exists) for a note with the matching title.
2. If found, updates its content and returns the ID.
3. If not found, creates a new note and returns the ID.

The returned IDs are stored in `memoryNoteId` and `soulNoteId`. The AI receives these IDs in its navigation context and uses `edit_note` to apply changes — this requires the IDs to be populated before the screen renders. (Rules is no longer authored — ADR-0060 D3.)

**User editing:** The left panel renders a `<textarea>` (not `{@html marked(...)}`). The textarea binds one-way via `value` attribute and updates the correct content variable on `oninput`. A 500ms debounce (`debouncedSave()`) writes the updated content to the DB via `update_note`. During AI animation (`animatingDoc && displayContent`), the read-only markdown view is shown instead so the streaming diff animation works correctly.

Both user edits and AI edits are supported simultaneously — AI changes update the content variables via note polling, and user changes write through the debounce path.

**Workshop note cleanup (v0.68.54, #2213; RULES removed, sentinel scope #2030):** On completion (`saveAndComplete`), after system files are written to `.pane/system/{UUID}/` via `ensureAgentFile()`, both workshop notes are purged via `purge_note()`. The notes exist only for the duration of the workshop in the sentinel scope (§24.10.1e) — write-through scaffolding so the AI can use `edit_note`, not permanent user notes. Purge-at-completion is required so nothing user-visible is left behind (#2216 discipline).

**Transcript persistence param fix (#2308, STATUS: FIXED):** `saveAndComplete`'s transcript-save block previously called `invoke('save_chat_message'/'load_chat_messages')` directly with `{ projectId, role, content }` / `{ projectId, limit }` — omitting the required `threadId` (save) and `sessionId` (load) keys the Rust commands (`src-tauri/src/ai/chat.rs`) actually expect, so every save/verify call failed silently at the Tauri invoke layer. Now routes through the shared `api.ts` wrappers (`getActiveSession`, `sendChatMessage`, `saveAssistantMessage`, `getChatMessages`) used by every other chat-persistence call site, which resolve a real thread id and pass the correct keys.

**Tool call result parsing (v0.68.23, #2049):** When the AI stream completes with tool results, the done handler must extract `note_id` from tool call arguments using the canonical backend format `{ id, name, params }`. All three argument key paths must be checked: `tc.function?.arguments` (legacy/provider format), `tc.input` (alternate provider format), and `tc.params` (canonical format). If `note_id` is successfully extracted and matches one of the workshop note IDs, the handler fetches the updated note content from the backend and refreshes the corresponding Svelte state variable (`memoryContent`, `soulContent`, or `rulesContent`). This refresh is critical because `saveAndComplete` reads these state variables when writing the final system files — stale state means the AI's edits are silently discarded.

**Workshop chat session (#2618, STATUS: FIXED):** The workshop's chat rail calls `ai_chat_stream` to let the AI refine the Memory/Soul documents. Prior to this fix, that call passed `context.projectId = WORKSHOP_SCOPE_ID` (the DB-only-notes sentinel described above) but no `sessionId`. Post-ADR-0062, `ai_chat_stream`'s dispatch is session-first: with no explicit `sessionId`, the backend's fallback path (`ai::chat`) resolved (and then treated as a literal session id) the sentinel string itself, which never existed as a `chat_sessions` row — `agents.rs::resolve_and_selfheal_session_agent` threw `"Session __workshop__ does not exist"` before the AI could respond, for every brand-new agent in both onboarding and Settings → Create Agent.

`WorkshopReview.svelte` now takes a required `sessionId` prop, threaded directly into `ai_chat_stream`'s top-level `sessionId` argument (the same pattern `ChatSidebar.svelte` uses for its own session-bound chat), which bypasses the buggy fallback path entirely. Both callers (`Onboarding.svelte`'s `processUpload`/`processQuestions`, and `AgentCreateOverlay.svelte`'s `handleUploadConfirm`/`handleInterviewFinish`) resolve this session **before** entering the workshop screen, via a new shared helper: `createWorkshopSession(agentId)` (`src/lib/onboarding/workshopSession.ts`), which calls `api.createSession(WORKSHOP_SESSION_SCOPE_ID, agentId)` to create a real, disposable `chat_sessions` row explicitly bound to the just-created/just-resolved agent.

`WORKSHOP_SESSION_SCOPE_ID` (`constants.ts`) is a distinct sentinel from `WORKSHOP_SCOPE_ID` above — the latter remains notes-only (DB-only workshop notes, no backing `projects` row); conflating the two would misuse a notes-scoping concept as a session id again, the same category of bug this fix resolves. `api.createSession` (not `api.getActiveSession`) is used deliberately: `getActiveSession` would silently reuse a pre-existing session without rebinding its immutable `agent_id`, which in the create-agent-from-Settings flow (where a prior workshop session may already exist from an earlier agent) would refine the *wrong* agent's Memory/Soul. Session rows created under this scope are never explicitly cleaned up — this mirrors the app's existing "New Session" behavior elsewhere (inactive `chat_sessions` rows persist after a new session is created) and is harmless, since nothing lists or surfaces sessions scoped to `WORKSHOP_SESSION_SCOPE_ID` in the UI.

**Agent-before-synthesis ordering invariant (#2634, D10, STATUS: FIXED):** `ensureMainAgent()` (which calls `upsert_agent`, creating the first `ai_agents` row) **MUST** be called and awaited **before** any `streamAndCollect()` / `ai_chat_stream` invocation in every onboarding path — `processUpload` and `processQuestions` both build an extraction prompt and then need a real agent to dispatch against. Agent creation is a *precondition* for synthesis, not a post-step: `ai_chat_stream`'s dispatch resolves session→agent via `resolve_and_selfheal_session_agent` (`agents.rs`), which returns a hard `Err("No agent is set up yet...")` when zero `ai_agents` rows exist — the exact state before the first agent is created on a fresh install. Both functions previously called `streamAndCollect(extractionPrompt)` before `ensureMainAgent()`, so every fresh-install upload/questions run hit this `Err` immediately; `processUpload`'s catch block then mislabeled it as a generic "Processing took too long" (logged correctly to console but shown to the user as a fabricated timeout message), while `processQuestions`'s catch block didn't even log it. Fixed by moving `ensureMainAgent()` (and the `ocMainAgentName`/`ocMainAgentId` assignment) above the `streamAndCollect()` call in both functions — the same ordering `AgentCreateOverlay.svelte`'s `handleCreate()`→`handleUploadConfirm()` sequence already used correctly (agent created in Step 1, synthesis only runs in Step 2 once `createdAgent` exists). `processUpload`'s fallback message now surfaces the real error (`Synthesis failed: <message>`) instead of the generic timeout text; `processQuestions`'s catch block now logs to console, matching `processUpload`. Verified no duplicate-agent risk from the reorder: the later agent-rename step (`proceedFromAgentNames`, `agent-names` screen) calls `update_agent` on the existing row, never a second `upsert_agent`/`create_local_agent`, so naming after creation cannot mint a duplicate; and `createWorkshopSession(agent.id)` (called after the reorder, same as before) still binds to the exact id `ensureMainAgent()` returned in the same function call — no id drift, covered by `Onboarding.workshopSession.test.ts`. See `docs/audits/2026-08-21-d10-upload-synthesis-ordering.md` for the full root-cause trace.

**Amended 2026-08-23, D26/PR-B (#2673):** `createWorkshopSession` now runs **before** `streamAndCollect`, not merely before the later workshop-review chat step. Root cause: `streamAndCollect` previously took no session identity at all, so `ai_chat_stream`'s dispatch fell back to whichever session happened to be active in that project scope — confirmed via live logs to dispatch create-agent synthesis through the WRONG agent's runtime (e.g. an existing OpenClaw-runtime agent instead of the newly created Anthropic-runtime agent). `streamAndCollect` now takes a **required** `sessionId` argument (`src/lib/onboarding/seedGeneration.ts`), threaded into `ai_chat_stream` as a top-level `sessionId` field (same pattern `WorkshopReview.svelte` already used for the review-chat step, §2618 above). Both `processUpload`/`processQuestions` (this file) and `AgentCreateOverlay.svelte`'s `handleUploadConfirm`/`handleInterviewFinish` now call `createWorkshopSession(agent.id)` immediately after the agent exists and **before** calling `streamAndCollect(extractionPrompt, workshopSessionId)` — one session, created once, used for both synthesis and the subsequent review chat. See `docs/spec/sessions.md` §30.7.1a for the normative session-binding rule this fix implements.

---

## Greeting edge cases — no provider and stream failure (#1227, v0.65.57)

> **Status: OBSOLETE as of #1541.** Both cases this section described are gone under the fixed-template greeting, and no unique normative content remains — the seeding mechanics are covered by "Post-onboarding greeting (#1223)" and the no-provider / skipped / unverified state by §6.5.1/§6.5.3. Heading retained for anchor stability. **Seeding behavioral contract** has moved to §6.5.6 (successor subsection, #2030 / ADR-0060).
>
> - **Case 1 (no AI provider):** the “check provider, skip the stream” mechanism is moot — there is no stream to skip in any path; the greeting is always a static seed. But Case 1’s user-facing static setup message is **preserved, not lost** — it now lives in §6.5.3 as the `skipped` / no-provider home message (with the banner). The mechanism moved (no stream check); the message stayed.
> - **Case 2 (stream failure):** unreachable. The greeting is not a model call and never streams, so there is no `ai_chat_stream` throw and no catch to handle. Retired.

*Historical (pre-#1541):* `handleOnboardingComplete` called `ai_chat_stream` to generate the greeting and handled two edge cases — a no-provider skip that showed a static setup message, and a stream-failure catch that showed a graceful fallback. Retained here as history only.

---

## Ollama minimum model recommendation (#1240, v0.65.57)

Ollama models under 14B parameters are not reliably capable of memory extraction or message classification.

**Settings (Smart Features section):** When `internalProvider === 'ollama'`, an advisory appears below the model pickers:

> ⚠️ Model Size Recommendation — Models under 14B parameters may produce unreliable results for extraction and classification. We recommend `qwen2.5:14b` or larger.
