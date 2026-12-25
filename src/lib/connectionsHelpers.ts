// Pane — Connections: pure-logic helpers behind the 16 connections
// screens (§41.2, §41.8, build PR 2, #553). No Tauri/`invoke` calls live
// here on purpose: everything in this file is a plain function of its
// arguments, so it's testable in `connectionsHelpers.test.ts` without a
// mocked backend, the same split `SecretsPanel.svelte`'s own inline
// `nameCollides`/`formatDate` never had but should have (this file is
// the PR 2 correction of that — logic here is shared by
// `ConnectionsPanel.svelte`, `ConnectionDetail.svelte`, and
// `AddConnectionFlow.svelte` rather than copy-pasted three times).
//
// Every rule mirrored here from the Rust backend (name normalization,
// the auto-key-name preview) is a CLIENT-SIDE PREVIEW ONLY — the backend
// re-derives and re-checks each one authoritatively (`mcp_connections.rs`'s
// `normalize_name`/`name_taken`, `secrets.rs`'s
// `generate_unique_secret_name`), exactly the same "local pre-check,
// backend is the real gate" split `SecretsPanel.svelte`'s own
// `validateAddForm` doc comment already documents for secrets.

import type { ConnectionSummary, ConnectionToolRow } from './types';
import { parseStoredTimestamp } from './utils/time';

const MAX_NAME_LENGTH = 80;

export type NameCheckResult = { ok: true; value: string } | { ok: false; error: string };

/** Ruling 10: connection names follow the same rules as secret names —
 *  trimmed, not empty, 80 characters at most. (Uniqueness is checked
 *  against the already-loaded list by the caller, same split
 *  `SecretsPanel.svelte`'s `nameCollides` already uses, not duplicated
 *  here since it needs the caller's own list.) */
export function normalizeConnectionName(raw: string): NameCheckResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'A connection needs a name.' };
  }
  return { ok: true, value: trimmed.slice(0, MAX_NAME_LENGTH) };
}

export interface Badge {
  text: string;
  bg: string;
  border: string;
  color: string;
}

const BADGE_CONNECTED: Badge = { text: 'Connected', bg: 'rgba(0,228,228,0.1)', border: 'rgba(0,228,228,0.3)', color: '#7df3f3' };
const BADGE_NEEDS_KEY: Badge = { text: 'Needs key', bg: 'rgba(245,158,11,0.1)', border: 'rgba(245,158,11,0.35)', color: '#fcd34d' };
/** Piece 7 (#553, signin-design.html screens 1-2): same amber styling as
 *  `BADGE_NEEDS_KEY`, different text — an `oauth` connection's needs_
 *  reauth badge reads "Sign in again," never "Needs key" (there is no
 *  key to re-enter for a sign-in connection). */
const BADGE_SIGN_IN_AGAIN: Badge = { text: 'Sign in again', bg: 'rgba(245,158,11,0.1)', border: 'rgba(245,158,11,0.35)', color: '#fcd34d' };
const BADGE_ERROR: Badge = { text: 'Error', bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.35)', color: '#fca5a5' };
const BADGE_OFF: Badge = { text: 'Off', bg: 'rgba(255,255,255,0.05)', border: 'rgba(255,255,255,0.12)', color: '#b4b4be' };

/** Ruling 9: the connection-level "Agents can use this connection" switch
 *  is a SEPARATE axis from `status` — "Off" (design screen 1) wins over
 *  whatever `status` currently says, because an off connection calls
 *  nothing regardless of whether its key/tools are otherwise fine. */
export function connectionBadge(summary: ConnectionSummary): Badge {
  if (!summary.enabled) return BADGE_OFF;
  switch (summary.status) {
    case 'needs_reauth':
      return summary.auth_type === 'oauth' ? BADGE_SIGN_IN_AGAIN : BADGE_NEEDS_KEY;
    case 'error':
      return BADGE_ERROR;
    default:
      return BADGE_CONNECTED;
  }
}

/** Design screen 1's connections-list notice line for a `needs_reauth`
 *  row: literal, unparameterized text for `oauth` (signin-design.html,
 *  the Riverside row — no name, no date, unlike the detail page's own
 *  banner) vs. the existing `api_key` wording PR 2 already ships. */
export function needsReauthListNotice(summary: ConnectionSummary): string {
  return summary.auth_type === 'oauth'
    ? 'Your sign-in ended. Sign in again to use this connection'
    : 'Re-enter the key to use this connection';
}

/** Design screens 2-3's header meta line for an `oauth` connection:
 *  "Signed in <date>" always first when known; "Sign-in lasts until
 *  <date>" (ruling 10) only when a stated, not-yet-omitted expiry is
 *  known and Pane holds no refresh token to renew it with (#1011; never shown at all on screen 2, since a `needs_reauth`
 *  connection's sign-in has already ended); then the same `lastUsedPhrase`
 *  every other connection screen already uses. Falls back to just the
 *  last-used phrase if `oauth_signed_in_at` is somehow unknown — no
 *  design screen depicts that state, but this must never render the
 *  literal string "null" into a date slot. */
export function oauthMetaLine(summary: ConnectionSummary, now: Date = new Date()): string {
  const parts: string[] = [];
  if (summary.oauth_signed_in_at) {
    parts.push(`Signed in ${formatDate(summary.oauth_signed_in_at)}`);
  }
  // #1011: the date is when the current access token ends. With a refresh
  // token Pane renews it by itself, so the date would be misleading.
  if (summary.status !== 'needs_reauth' && summary.oauth_expires_at && !summary.oauth_has_refresh_token) {
    parts.push(`Sign-in lasts until ${formatDate(summary.oauth_expires_at)}`);
  }
  parts.push(lastUsedPhrase(summary.last_used_at, now));
  return parts.join(' · ');
}

/** Design screen 2's needs_reauth banner body for an `oauth` connection:
 *  the literal shipped copy ("Your <Name> sign-in ended on <date>...")
 *  when a known expiry is available to fill `<date>` — the real,
 *  common case a refresh failure or an expired token produces
 *  (ruling 15's own first reason line, same date source). Falls back to
 *  ruling 15's second line ("<Name> stopped accepting your sign-in."),
 *  Matt-authorized text from the same ruling, never invented, for the
 *  one case no numbered screen depicts: no stated expiry to name a date
 *  from. Both end in the same fixed policy sentence the design always
 *  appends, regardless of which reason line precedes it.
 *
 *  §41.5 v20 (#811): the date line only when the stored expiry has
 *  passed. Otherwise the stored reason (`last_error`), and only when none
 *  is stored, the "stopped accepting" line. `now` is injectable for tests. */
export function oauthNeedsReauthBannerBody(summary: ConnectionSummary, now: Date = new Date()): string {
  const expiry = summary.oauth_expires_at;
  const expired = expiry !== null && parseStoredTimestamp(expiry).getTime() <= now.getTime();
  // Same blank check as the error banner in ConnectionDetail.svelte.
  const stored = summary.last_error?.trim();
  const reason = expired
    ? `Your ${summary.name} sign-in ended on ${formatDate(expiry)}.`
    : stored || `${summary.name} stopped accepting your sign-in.`;
  return `${reason} Agents can't use ${summary.name} until you sign in again. Your tool choices are still saved.`;
}

/** Design screen 3's "Connected Nov 30, 2026" — always absolute, never
 *  relative, unlike `lastUsedLabel`. */
export function formatDate(iso: string): string {
  return formatAbsoluteDate(iso);
}

function formatAbsoluteDate(iso: string): string {
  const d = parseStoredTimestamp(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Design screens 1 & 3's "Last used" line: "never" when null, a relative
 *  time under 24 hours old, an absolute date at or beyond that — matching
 *  the two examples the design shows ("Last used 2 hours ago" vs.
 *  "Last used Nov 12, 2026"). `now` is injectable for deterministic tests
 *  and deterministic Playwright baselines (production omits it). */
export function lastUsedLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'never';
  const then = parseStoredTimestamp(iso);
  const diffMs = now.getTime() - then.getTime();
  const diffHours = diffMs / (1000 * 60 * 60);
  if (diffHours < 24) {
    const diffMins = Math.floor(diffMs / (1000 * 60));
    if (diffMins < 60) {
      return diffMins <= 1 ? 'just now' : `${diffMins} minutes ago`;
    }
    const hours = Math.floor(diffHours);
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  return formatAbsoluteDate(iso);
}

/** Design screens 1, 3-6's full "Last used" phrase. Every "never"
 *  occurrence in `connections-design.html`'s connections screens (lines
 *  78 and 454: "9 tools · Last used: never", "Key: Analytics key ·
 *  Connected Dec 1, 2026 · Last used: never") has a colon before "never"
 *  that NONE of the non-never occurrences have (lines 54/66/220/344/399:
 *  "Last used 2 hours ago", "Last used Nov 12, 2026" — no colon). Not a
 *  typo: checked every instance. `lastUsedLabel` alone can't express
 *  this, since it returns the same plain "never" string whether or not a
 *  colon belongs before it in the caller's sentence — this wraps it with
 *  the punctuation the design actually ships. */
export function lastUsedPhrase(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'Last used: never';
  return `Last used ${lastUsedLabel(iso, now)}`;
}

/** Design screen 3's "Recent activity" table: "Today, 1:42 PM" /
 *  "Yesterday, 4:18 PM" / an absolute date+time fallback beyond that.
 *  `now` is injectable, same reasoning as `lastUsedLabel`. */
export function activityTimeLabel(iso: string, now: Date = new Date()): string {
  const then = parseStoredTimestamp(iso);
  const time = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const sameDay = then.toDateString() === now.toDateString();
  if (sameDay) return `Today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return `${formatAbsoluteDate(iso)}, ${time}`;
}

export type QuickFilter = 'all' | 'reads' | 'acts' | 'deletes' | 'off' | 'changed';

/** Ruling 19: text filter plus quick filters All/Reads/Acts/Deletes/
 *  Off/Changed — deliberately no bulk on/off control (#1220 added bulk
 *  LABELS only), so this file has
 *  no "set all tools' enabled" function at all (not merely unexposed in
 *  the UI — there is nothing here to call). */
export function toolMatchesQuickFilter(tool: ConnectionToolRow, filter: QuickFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'reads':
      return tool.label === 'reads';
    case 'acts':
      return tool.label === 'acts';
    case 'deletes':
      return tool.label === 'deletes';
    case 'off':
      return !tool.enabled;
    case 'changed':
      return tool.changed;
  }
}

/** Printable ASCII only. Any other character can hide or look like another. */
const PLAIN_TOOL_NAME = /^[\x20-\x7e]*$/;

/** A tool's own identifier as Pane shows it: exactly what the service calls
 *  it, with every character outside printable ASCII escaped (`\u{202e}`), so
 *  a hidden or look-alike character is always seen. */
export function shownRawToolName(raw: string): string {
  if (PLAIN_TOOL_NAME.test(raw)) return raw;
  return Array.from(raw, (c) => (PLAIN_TOOL_NAME.test(c) ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`)).join('');
}

/** §41.8 (#1220): the name Pane shows for a tool, made from the tool's own
 *  identifier and nothing else, never from a title or description the service
 *  sends. Two identifiers can read the same, so it is always shown with
 *  `shownRawToolName` beside it. No word list: the only rules are where words
 *  split and which letters are capitals. */
export function readableToolName(raw: string): string {
  if (!PLAIN_TOOL_NAME.test(raw)) return shownRawToolName(raw);
  const words = (/[a-z]/.test(raw) ? raw : raw.toLowerCase())
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[_\-./: ]+/)
    .filter((w) => w.length > 0)
    // A word all in capitals is an abbreviation in a mixed-case name, and stays.
    .map((w) => (/[a-z]/.test(w) ? w.toLowerCase() : w));
  if (words.length === 0) return raw;
  const sentence = words.join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Both names in one line, for a control's spoken label. */
export function toolNameWithRaw(raw: string): string {
  return `${readableToolName(raw)} (${shownRawToolName(raw)})`;
}

const LABEL_WORDS: Record<string, string> = { reads: 'Reads', acts: 'Acts', deletes: 'Deletes' };

export function labelWord(label: string): string | null {
  return LABEL_WORDS[label] ?? null;
}

/** The labels from the least strict to the strictest. */
export const TOOL_LABELS = ['reads', 'acts', 'deletes'];

/** #1220: whether giving `tool` this label makes it less strict. A stored
 *  label Pane does not know is refused in a job, so it counts as the strictest. */
export function loosensLabel(tool: ConnectionToolRow, label: string): boolean {
  const current = TOOL_LABELS.indexOf(tool.label);
  return current === -1 || TOOL_LABELS.indexOf(label) < current;
}

export function filterTools(tools: ConnectionToolRow[], query: string, filter: QuickFilter): ConnectionToolRow[] {
  const q = query.trim().toLowerCase();
  return tools.filter((t) => {
    if (!toolMatchesQuickFilter(t, filter)) return false;
    if (q.length === 0) return true;
    return (
      t.remote_name.toLowerCase().includes(q) ||
      readableToolName(t.remote_name).toLowerCase().includes(q) ||
      t.pane_name.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q)
    );
  });
}

export function quickFilterCounts(tools: ConnectionToolRow[]): Record<QuickFilter, number> {
  return {
    all: tools.length,
    reads: tools.filter((t) => t.label === 'reads').length,
    acts: tools.filter((t) => t.label === 'acts').length,
    deletes: tools.filter((t) => t.label === 'deletes').length,
    off: tools.filter((t) => !t.enabled).length,
    changed: tools.filter((t) => t.changed).length,
  };
}

/** Ruling 12's client-side PREVIEW of the auto-generated secret name
 *  ("<Connection name> key", colliding to " key 2", " key 3", ...). The
 *  backend's `secrets::generate_unique_secret_name` is the real,
 *  authoritative generator (re-checked against the live DB at save
 *  time, closing any race this preview can't see) — this exists only so
 *  design screen 10's hint line ("Saved to your system keychain as a
 *  secret named...") can show the name BEFORE the user saves, from the
 *  secret names already loaded into the Add-connection dialog. */
export function autoKeyNamePreview(connectionName: string, existingSecretNames: string[]): string {
  const base = `${connectionName.trim()} key`;
  const lower = new Set(existingSecretNames.map((n) => n.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  let n = 2;
  while (lower.has(`${base} ${n}`.toLowerCase())) {
    n += 1;
  }
  return `${base} ${n}`;
}

/** #719: the add flow's last screen when sign-in worked but the tool list
 *  could not be read. Shown instead of "Pane found N tools", with no
 *  counters. */
export function signedInToolListUnreadableNotice(name: string): string {
  return `${name} is signed in, but Pane couldn't read its tool list. Press Review tools, then Test again.`;
}

/** §41.5 v21 (#811 PR B2, Matt's ruling 5), verbatim: the add flow's last
 *  screen when the tool list could not be saved. */
export function signedInToolListNotSavedNotice(name: string): string {
  return `${name} is signed in, but Pane couldn't save its tool list. Press Test again.`;
}

/** §41.5 (#830 ruling 12, #817 item 12): the backend flags a saved sign-in that
 *  could not be read back (for old and new wording alike), so the banner offers
 *  Sign in again. This never reads text. */
export function savedSignInUnreadable(summary: ConnectionSummary): boolean {
  return summary.saved_sign_in_unreadable === true;
}

/** §41.5 v21: the add flow's last screen for a signed-in connection left in
 *  `error`. The backend's `tool_list_not_saved` flag gets the approved short
 *  line; any other case shows the stored reason, never "Pane found N tools". */
export function signedInErrorNotice(summary: ConnectionSummary): string {
  if (summary.tool_list_not_saved === true && summary.auth_type === 'oauth') return signedInToolListNotSavedNotice(summary.name);
  return summary.last_error?.trim() || `Pane couldn't reach ${summary.name}`;
}

/** #719: the Test banner title when the service was reached and only the
 *  tool list could not be read. */
export function toolListUnreadableBannerTitle(name: string): string {
  return `Pane reached ${name} but couldn't read its tool list.`;
}
