import { describe, it, expect } from 'vitest';
import {
  normalizeConnectionName,
  connectionBadge,
  lastUsedLabel,
  lastUsedPhrase,
  formatDate,
  activityTimeLabel,
  toolMatchesQuickFilter,
  filterTools,
  toolDisplayName,
  autoKeyNamePreview,
  needsReauthListNotice,
  oauthMetaLine,
  oauthNeedsReauthBannerBody,
  toolListNotSavedReason,
  signedInToolListNotSavedNotice,
  signedInErrorNotice,
  savedSignInUnreadable,
  type QuickFilter,
} from './connectionsHelpers';
import type { ConnectionSummary, ConnectionToolRow } from './types';
import helpersSource from './connectionsHelpers.ts?raw';

/**
 * §41 build PR 2 (#553) — pure-logic helpers behind the 16 connections
 * screens. Red-first: this file was written and run against a
 * not-yet-created `./connectionsHelpers` module (a hard import-time
 * failure, the loudest possible red) before `connectionsHelpers.ts`
 * existed at all; every test below failed with "Cannot find module"
 * before the implementation was added.
 */

function tool(overrides: Partial<ConnectionToolRow> = {}): ConnectionToolRow {
  return {
    remote_name: overrides.pane_name ?? 'search_issues',
    pane_name: 'search_issues',
    description: 'Search issues and pull requests across repositories.',
    label: 'reads',
    label_source: 'service',
    enabled: true,
    changed: false,
    ...overrides,
  };
}

function conn(overrides: Partial<ConnectionSummary> = {}): ConnectionSummary {
  return {
    id: 'c1',
    name: 'GitHub',
    slug: 'github',
    url: 'https://api.githubcopilot.com',
    origin: 'https://api.githubcopilot.com',
    auth_type: 'api_key',
    enabled: true,
    status: 'connected',
    last_error: null,
    created_at: '2026-11-30 10:00:00',
    last_used_at: null,
    secret_name: 'GitHub token (agent)',
    tool_count: 42,
    changed_tool_count: 0,
    oauth_signed_in_at: null,
    oauth_expires_at: null,
    tool_list_unreadable: false,
    tool_list_not_saved: false,
    saved_sign_in_unreadable: false,
    jobs_may_act: false,
    ...overrides,
  };
}

describe('normalizeConnectionName (ruling 10 — same rules as secret names)', () => {
  it('trims whitespace', () => {
    expect(normalizeConnectionName('  GitHub  ')).toEqual({ ok: true, value: 'GitHub' });
  });

  it('rejects empty-after-trim', () => {
    const r = normalizeConnectionName('   ');
    expect(r.ok).toBe(false);
  });

  it('caps at 80 characters', () => {
    const r = normalizeConnectionName('x'.repeat(200));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.length).toBe(80);
  });
});

describe('connectionBadge', () => {
  it('shows "Off" (grey) when enabled is false, regardless of status', () => {
    const b = connectionBadge(conn({ enabled: false, status: 'connected' }));
    expect(b.text).toBe('Off');
  });

  it('shows "Connected" (teal) when enabled and status connected', () => {
    const b = connectionBadge(conn({ enabled: true, status: 'connected' }));
    expect(b.text).toBe('Connected');
  });

  it('shows "Needs key" (amber) for needs_reauth', () => {
    const b = connectionBadge(conn({ status: 'needs_reauth' }));
    expect(b.text).toBe('Needs key');
  });

  it('shows "Error" (red) for error', () => {
    const b = connectionBadge(conn({ status: 'error' }));
    expect(b.text).toBe('Error');
  });

  it('shows "Sign in again" (not "Needs key") for an oauth connection in needs_reauth (piece 7, #553)', () => {
    const b = connectionBadge(conn({ auth_type: 'oauth', status: 'needs_reauth' }));
    expect(b.text).toBe('Sign in again');
  });

  it('an oauth connection still shows "Needs key"\'s own colours scheme reused, not a new palette', () => {
    const oauthBadge = connectionBadge(conn({ auth_type: 'oauth', status: 'needs_reauth' }));
    const apiKeyBadge = connectionBadge(conn({ auth_type: 'api_key', status: 'needs_reauth' }));
    expect(oauthBadge.bg).toBe(apiKeyBadge.bg);
    expect(oauthBadge.border).toBe(apiKeyBadge.border);
    expect(oauthBadge.color).toBe(apiKeyBadge.color);
  });
});

describe('needsReauthListNotice (design screen 1, piece 7, #553)', () => {
  it('shows the literal sign-in-ended line for an oauth connection, with no name or date', () => {
    expect(needsReauthListNotice(conn({ auth_type: 'oauth', status: 'needs_reauth' }))).toBe(
      'Your sign-in ended. Sign in again to use this connection',
    );
  });

  it('keeps the existing api_key wording unchanged', () => {
    expect(needsReauthListNotice(conn({ auth_type: 'api_key', status: 'needs_reauth' }))).toBe(
      'Re-enter the key to use this connection',
    );
  });
});

describe('oauthMetaLine (design screens 2-3, piece 7, #553)', () => {
  const now = new Date('2026-12-02T18:00:00Z');

  it('screen 2 (needs_reauth): "Signed in <date> · Last used <date>", no expiry clause', () => {
    const line = oauthMetaLine(
      conn({
        auth_type: 'oauth',
        status: 'needs_reauth',
        oauth_signed_in_at: '2026-11-23 10:00:00',
        oauth_expires_at: '2026-11-30T12:00:00Z',
        last_used_at: '2026-11-30 10:00:00',
      }),
      now,
    );
    expect(line).toBe('Signed in Nov 23, 2026 · Last used Nov 30, 2026');
  });

  it('screen 3 (connected): includes "Sign-in lasts until <date>" in the middle', () => {
    const line = oauthMetaLine(
      conn({
        auth_type: 'oauth',
        status: 'connected',
        oauth_signed_in_at: '2026-12-02 10:00:00',
        oauth_expires_at: '2026-12-09T12:00:00Z',
        last_used_at: '2026-12-02 17:55:00',
      }),
      now,
    );
    expect(line).toBe('Signed in Dec 2, 2026 · Sign-in lasts until Dec 9, 2026 · Last used 5 minutes ago');
  });

  it('omits the sign-in-lasts-until clause when no expiry is known, without rendering "null"', () => {
    const line = oauthMetaLine(
      conn({ auth_type: 'oauth', status: 'connected', oauth_signed_in_at: '2026-12-02 10:00:00', oauth_expires_at: null, last_used_at: null }),
      now,
    );
    expect(line).not.toContain('null');
    expect(line).not.toContain('Sign-in lasts until');
  });
});

describe('oauthNeedsReauthBannerBody (design screen 2, piece 7, #553)', () => {
  it('renders the literal shipped copy when a known expiry is available', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Riverside', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: '2026-11-30T12:00:00Z' }),
    );
    expect(body).toBe(
      "Your Riverside sign-in ended on Nov 30, 2026. Agents can't use Riverside until you sign in again. Your tool choices are still saved.",
    );
  });

  it('falls back to ruling 15\'s second reason line (Matt-authorized, never invented) when no expiry is known', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Riverside', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: null }),
    );
    expect(body).toBe(
      "Riverside stopped accepting your sign-in. Agents can't use Riverside until you sign in again. Your tool choices are still saved.",
    );
  });

  // #811: the date line is a claim that the sign-in ended, so it only
  // appears when the stored expiry has passed. Otherwise the stored reason
  // is shown, never a reason the screen invents.
  const NOW = new Date('2026-12-11T15:00:00Z');

  it('never says the sign-in ended when the stored expiry is still in the future', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Basecamp', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: '2026-12-11T20:00:00Z', last_error: null }),
      NOW,
    );
    expect(body).not.toContain('ended');
    expect(body).toBe(
      "Basecamp stopped accepting your sign-in. Agents can't use Basecamp until you sign in again. Your tool choices are still saved.",
    );
  });

  it('shows the stored reason when the expiry is in the future', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({
        name: 'Basecamp',
        auth_type: 'oauth',
        status: 'needs_reauth',
        oauth_expires_at: '2026-12-11T20:00:00Z',
        last_error: "Basecamp's sign-in pages changed since you connected. Sign in again to confirm.",
      }),
      NOW,
    );
    expect(body).toBe(
      "Basecamp's sign-in pages changed since you connected. Sign in again to confirm. Agents can't use Basecamp until you sign in again. Your tool choices are still saved.",
    );
  });

  it('shows the stored reason when no expiry is known', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Basecamp', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: null, last_error: 'Basecamp refused the sign-in. Nothing was saved.' }),
      NOW,
    );
    expect(body).toBe(
      "Basecamp refused the sign-in. Nothing was saved. Agents can't use Basecamp until you sign in again. Your tool choices are still saved.",
    );
  });

  it('treats a blank stored reason as no reason', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Basecamp', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: null, last_error: '   ' }),
      NOW,
    );
    expect(body).toBe(
      "Basecamp stopped accepting your sign-in. Agents can't use Basecamp until you sign in again. Your tool choices are still saved.",
    );
  });

  it('keeps the date line when the stored expiry has passed', () => {
    const body = oauthNeedsReauthBannerBody(
      conn({ name: 'Basecamp', auth_type: 'oauth', status: 'needs_reauth', oauth_expires_at: '2026-12-10T12:00:00Z', last_error: 'anything' }),
      NOW,
    );
    expect(body).toBe(
      "Your Basecamp sign-in ended on Dec 10, 2026. Agents can't use Basecamp until you sign in again. Your tool choices are still saved.",
    );
  });
});

describe('lastUsedLabel', () => {
  it('reads "never" when null', () => {
    expect(lastUsedLabel(null, new Date('2026-12-01T18:00:00Z'))).toBe('never');
  });

  it('reads a relative time under 24 hours', () => {
    // 2 hours before "now".
    expect(lastUsedLabel('2026-12-01 16:00:00', new Date('2026-12-01T18:00:00Z'))).toBe('2 hours ago');
  });

  it('reads an absolute date at or beyond 24 hours', () => {
    expect(lastUsedLabel('2026-11-12 10:00:00', new Date('2026-12-01T18:00:00Z'))).toBe('Nov 12, 2026');
  });
});

describe('lastUsedPhrase', () => {
  it('renders "Last used: never" — WITH a colon — when there is no last-used timestamp', () => {
    // Design quirk, verified against every "never" occurrence in
    // connections-design.html's connections screens (not the secrets
    // screens, which are a different, always-colon pattern already
    // covered by SecretsPanel's own literal copy).
    expect(lastUsedPhrase(null, new Date('2026-12-01T18:00:00Z'))).toBe('Last used: never');
  });

  it('renders "Last used <relative time>" — NO colon — for a real timestamp under 24 hours old', () => {
    expect(lastUsedPhrase('2026-12-01 16:00:00', new Date('2026-12-01T18:00:00Z'))).toBe('Last used 2 hours ago');
  });

  it('renders "Last used <absolute date>" — NO colon — for a real timestamp 24+ hours old', () => {
    expect(lastUsedPhrase('2026-11-12 10:00:00', new Date('2026-12-01T18:00:00Z'))).toBe('Last used Nov 12, 2026');
  });
});

describe('formatDate', () => {
  it('always renders an absolute date, never relative', () => {
    expect(formatDate('2026-11-30 10:00:00')).toBe('Nov 30, 2026');
  });
});

describe('activityTimeLabel', () => {
  // Stored timestamps are UTC (SQLite's datetime('now'), per
  // `parseStoredTimestamp`'s own doc comment). `activityTimeLabel` itself
  // intentionally renders via `.toLocaleTimeString()`/`.toDateString()`
  // with no explicit `timeZone` — correct production behavior (show the
  // user their OWN device's wall clock). A fixed expected string like
  // "Today, 1:42 PM" is therefore only ever correct under ONE specific
  // TZ: this file's previous version assumed America/New_York, which
  // happens to match a local dev machine but not CI's actual TZ=UTC (the
  // default for every frontend suite in CI, per `utils/time.test.ts`'s
  // own C44 doc comment) — so it passed locally while failing in CI from
  // the commit that introduced it (`96ef623`) until this fix.
  //
  // Pinning `process.env.TZ` mid-test isn't reliable here either —
  // Vitest's jsdom worker pool doesn't reliably pick up a reassignment
  // once `Date`/`Intl` has already been touched in that worker, same
  // reasoning `NotificationPanel.relativeTime.test.ts` documents. Instead:
  // derive the expected time-of-day SUFFIX via the exact same
  // `toLocaleTimeString` call `activityTimeLabel` itself makes, so the
  // assertion is correct under whatever TZ actually runs it (CI's UTC,
  // a contributor's local TZ, anything) — only the "Today"/"Yesterday"
  // PREFIX logic (the thing this test actually exists to check) is
  // hardcoded, because day-boundary labeling is what's under test, not
  // locale time formatting (`Intl`'s own concern, not this function's).
  const now = new Date('2026-12-01T18:42:00Z');
  // Matches parseStoredTimestamp's own UTC-assumed parse of the naive
  // (no 'Z'/offset) SQLite string passed to activityTimeLabel below —
  // NOT a plain `new Date('2026-11-30 21:18:00')`, which V8 parses as
  // LOCAL time for a non-ISO string and would silently disagree with
  // what the function under test actually computes internally.
  const yesterday = new Date('2026-11-30T21:18:00Z');

  function timeOfDay(d: Date): string {
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  it('labels same-day entries "Today, h:mm AM/PM"', () => {
    expect(activityTimeLabel('2026-12-01 18:42:00', now)).toBe(`Today, ${timeOfDay(now)}`);
  });

  it('labels the previous calendar day "Yesterday, h:mm AM/PM"', () => {
    expect(activityTimeLabel('2026-11-30 21:18:00', now)).toBe(`Yesterday, ${timeOfDay(yesterday)}`);
  });
});

describe('toolMatchesQuickFilter / filterTools (ruling 19 — no bulk on/off)', () => {
  const tools: ConnectionToolRow[] = [
    tool({ pane_name: 'search_issues', label: 'reads', description: 'Search issues and pull requests across repositories.' }),
    tool({ pane_name: 'create_issue', label: 'acts', changed: true, description: 'Open a new issue in a repository.' }),
    tool({ pane_name: 'delete_branch', label: 'deletes', description: 'Delete a branch from a repository.' }),
    tool({ pane_name: 'merge_pull_request', label: 'acts', enabled: false, description: 'Merge a pull request.' }),
  ];

  it.each<[QuickFilter, string[]]>([
    ['all', ['search_issues', 'create_issue', 'delete_branch', 'merge_pull_request']],
    ['reads', ['search_issues']],
    ['acts', ['create_issue', 'merge_pull_request']],
    ['deletes', ['delete_branch']],
    ['off', ['merge_pull_request']],
    ['changed', ['create_issue']],
  ])('quick filter %s selects the right tools', (filter, expected) => {
    const matched = tools.filter((t) => toolMatchesQuickFilter(t, filter)).map((t) => t.pane_name);
    expect(matched).toEqual(expected);
  });

  it('filterTools combines the text filter with the quick filter (both must match)', () => {
    const result = filterTools(tools, 'issue', 'acts');
    expect(result.map((t) => t.pane_name)).toEqual(['create_issue']);
  });

  it('filterTools text search matches the description too, case-insensitively', () => {
    const result = filterTools(tools, 'MERGE A PULL', 'all');
    expect(result.map((t) => t.pane_name)).toEqual(['merge_pull_request']);
  });
});

describe('autoKeyNamePreview (ruling 12 — client-side preview only; backend re-derives/re-checks)', () => {
  it('previews "<Connection name> key" with no existing collisions', () => {
    expect(autoKeyNamePreview('GitHub', [])).toBe('GitHub key');
  });

  it('collides to " key 2", " key 3" against already-known secret names', () => {
    expect(autoKeyNamePreview('GitHub', ['GitHub key'])).toBe('GitHub key 2');
    expect(autoKeyNamePreview('GitHub', ['GitHub key', 'GitHub key 2'])).toBe('GitHub key 3');
  });

  it('collision check is case-insensitive, matching secret-name uniqueness rules', () => {
    expect(autoKeyNamePreview('GitHub', ['github key'])).toBe('GitHub key 2');
  });
});

describe('tool names in Settings (§41.8 v21, Matt ruling 2, #811)', () => {
  const prefixed = tool({
    remote_name: 'save_issue_with_a_long_tail',
    pane_name: 'linear__save_issue_with_a_lo1a2b3c',
    description: 'Save an issue.',
  });

  it('shows the tool by its own name, not the name the agent uses', () => {
    expect(toolDisplayName(prefixed)).toBe('save_issue_with_a_long_tail');
  });

  it('filterTools matches the tool by its own name', () => {
    expect(filterTools([prefixed], 'long_tail', 'all')).toEqual([prefixed]);
  });

  it('filterTools still matches the name the agent uses', () => {
    expect(filterTools([prefixed], 'LINEAR__SAVE', 'all')).toEqual([prefixed]);
  });

  it('filterTools matches neither name for an unrelated query', () => {
    expect(filterTools([prefixed], 'basecamp', 'all')).toEqual([]);
  });
});

describe('a failed local save, add flow last screen (§41.5 v21, #811 PR B2)', () => {
  it('stores and shows Matt\'s approved wordings word for word', () => {
    expect(toolListNotSavedReason('Basecamp')).toBe(
      "Basecamp signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is still saved. Press Test again to try once more.",
    );
    expect(signedInToolListNotSavedNotice('Basecamp')).toBe("Basecamp is signed in, but Pane couldn't save its tool list. Press Test again.");
  });

  it('gives the short line when the stored reason is the tool-list-not-saved reason', () => {
    const c = conn({ name: 'Basecamp', status: 'error', last_error: toolListNotSavedReason('Basecamp') });
    expect(signedInErrorNotice(c)).toBe("Basecamp is signed in, but Pane couldn't save its tool list. Press Test again.");
  });

  it('gives any other stored reason as it is', () => {
    const reason = "Basecamp signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.";
    expect(signedInErrorNotice(conn({ name: 'Basecamp', status: 'error', last_error: reason }))).toBe(reason);
  });

  it('falls back to the banner\'s own "couldn\'t reach" title when no reason is stored', () => {
    expect(signedInErrorNotice(conn({ name: 'Basecamp', status: 'error', last_error: '  ' }))).toBe("Pane couldn't reach Basecamp");
  });

  it('tells the saved-sign-in reason apart for the Sign in again button (ruling 12)', () => {
    const reason = "Basecamp signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.";
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', last_error: reason }))).toBe(true);
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', last_error: toolListNotSavedReason('Basecamp') }))).toBe(false);
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'api_key', status: 'error', last_error: reason }))).toBe(false);
  });

  it('still offers Sign in again for the reason stored by 1.0.96, before the wording changed (#817)', () => {
    const legacy = "Basecamp signed you in, but Pane couldn't read its saved sign-in on this computer. Press Sign in again to try once more.";
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', last_error: legacy }))).toBe(true);
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'api_key', status: 'error', last_error: legacy }))).toBe(false);
    expect(savedSignInUnreadable(conn({ name: 'Linear', auth_type: 'oauth', status: 'error', last_error: legacy }))).toBe(false);
  });
});

describe('flags replace text compares (#817 items 12 and 13)', () => {
  it('signedInErrorNotice gives the short line from the flag, whatever the stored text says', () => {
    const c = conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', tool_list_not_saved: true, last_error: 'Some other words.' });
    expect(signedInErrorNotice(c)).toBe("Basecamp is signed in, but Pane couldn't save its tool list. Press Test again.");
  });

  it('signedInErrorNotice gives the stored reason when the flag is false, even for the not-saved text', () => {
    const text = "Basecamp signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is still saved. Press Test again to try once more.";
    expect(signedInErrorNotice(conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', tool_list_not_saved: false, last_error: text }))).toBe(text);
  });

  it('savedSignInUnreadable follows the flag, not the text', () => {
    expect(savedSignInUnreadable(conn({ auth_type: 'oauth', status: 'error', saved_sign_in_unreadable: true, last_error: 'anything' }))).toBe(true);
    const text = "Basecamp signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.";
    expect(savedSignInUnreadable(conn({ name: 'Basecamp', auth_type: 'oauth', status: 'error', saved_sign_in_unreadable: false, last_error: text }))).toBe(false);
  });

  // A scan of this file's own source. Mutation: put a stored reason's
  // wording back into connectionsHelpers.ts, this reddens.
  it('connectionsHelpers.ts holds no copy of a reason the backend stores', () => {
    expect(helpersSource).not.toContain('signed you in, but');
    expect(helpersSource).not.toContain("couldn't read its saved sign-in");
    expect(helpersSource).not.toContain('Your sign-in is still saved');
    expect(helpersSource).not.toContain('Your sign-in is kept');
  });
});
