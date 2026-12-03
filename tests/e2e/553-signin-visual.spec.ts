import { test, expect, type Page } from '@playwright/test';
import { getTauriMockScript } from './tauri-mock';

/**
 * #553 (§41 build PR 3, piece 7) — Settings, Connections tab: the
 * sign-in (`oauth`) connection screens from
 * `docs/design/connections/signin-design.html` (9 screens, approved by
 * Matt 2026-12-02). WebKit only — same reasoning as
 * `553-secrets-list-visual.spec.ts`/`553-connections-visual.spec.ts`:
 * real rendered pixels, Tauri on macOS is WKWebView, not Chromium.
 *
 * **This is the SHARED harness for all nine signin-design.html screens,
 * split across three frontend sessions of piece 7:**
 *   - Session 1: screens 1-3 (the connections-tab list row and the
 *     per-connection detail states) — this file's first `describe`
 *     block.
 *   - Session 2 (this one): screens 4-8 (`AddConnectionFlow.svelte`'s
 *     oauth sub-flow — `connection_probe_address` answering
 *     `OAuthRequired` through screen 4's consent, screen 5's wait,
 *     screen 6's failure, screen 7's pasted-client-id pause, and
 *     screen 8's `Signed` completion). The three commands session 1
 *     found missing (`connection_oauth_sign_in_start`/`_cancel`/
 *     `_submit_pasted_client_id`) now exist for real (landed `9210cba`
 *     through `de45feb`) — this session's own second `describe` block
 *     below, plus `SIGNIN_SETTINGS_SEED`'s extended mock, drives them.
 *   - Session 3 (this session): screen 9 (Disconnect a sign-in
 *     connection). Reuses `connectionSummary()`/`secret()`/
 *     `setupSigninSettings()` below exactly as session 1 does for
 *     screens 2-3. Confirmed directly against `ConnectionDetail.svelte`:
 *     it IS the same `ConfirmDialog` component PR 2's own screen 15
 *     already drives (no new mock command needed — `connection_delete`
 *     is never invoked by this screen's own test, same as screen 15's),
 *     but NOT the same body copy — screen 9's own text names the
 *     best-effort revocation step ("Pane asks Riverside to cancel the
 *     sign-in") an api_key connection never has, so
 *     `ConnectionDetail.svelte` now branches that one paragraph on
 *     `auth_type`, same shape as `AddConnectionFlow.svelte`'s own
 *     `created.auth_type` branch for screen 8 vs screen 13's one line.
 *
 * Harness mechanism: identical to the other two 553 visual specs —
 * `vite dev` + a mocked `window.__TAURI_INTERNALS__.invoke`, with
 * per-test state on `window.__PANE_SIGNIN_TEST__` (not
 * `__PANE_CONN_TEST__` — a SEPARATE global, scoped to this file's own
 * seed, so sessions 2/3 extending this file never collide with the
 * other 553 spec's state shape). `addInitScript` only re-runs on
 * navigation, so all per-test behaviour must live in already-injected
 * state the mocked `invoke` reads at call time — never captured in a
 * closure over a `page.evaluate` call's own arguments. Screens 4-8's
 * own tests below follow that same rule: `t.connections`/`t.tools
 * ByConnection` for a connection the oauth flow is ABOUT to create are
 * pushed via a mid-test `page.evaluate` (after `ConnectionsPanel` has
 * already mounted and fetched its own initial `connections_list`, so
 * the dialog's `existingNames` prop never sees the new row and never
 * false-positives a name collision), never baked into `setupSigninSettings`'s
 * own initial seed.
 */

const SIGNIN_SETTINGS_SEED = `
  (function() {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;

    window.__PANE_SIGNIN_TEST__ = {
      connections: [],
      secrets: [],
      toolsByConnection: {},
      activityByConnection: {},
      reauthError: null, // string -> connection_reauth_oauth rejects with this message

      // Screens 4-8 (piece 7 session 2, #553): AddConnectionFlow's oauth
      // sub-flow. \`connection_check_name_and_address\` and
      // \`connection_probe_address\` are the SAME two step-1 calls the
      // api_key path already drives (session 1 never needed them —
      // screens 1-3 never open AddConnectionFlow at all).
      checkNameAndAddressError: null, // string -> connection_check_name_and_address rejects with this
      probeOutcome: 'OAuthRequired', // connection_probe_address's return value
      oauthStartOutcome: null, // { kind: 'Signed', connection } | { kind: 'RequiresPastedClientId', connection_id }
      oauthStartError: null, // string -> connection_oauth_sign_in_start rejects with this (ruling 14/4's exact copy)
      oauthStartNeverResolves: false, // screen 5: leaves the call pending so the waiting screen holds still for its screenshot
      oauthCancelCalled: false, // set true by the mock when connection_oauth_sign_in_cancel fires — proves screen 5's Cancel reaches the command
      // OAuthSubmitOutcome (ruling 2, screens follow-up round, #553,
      // 2026-12-03) -> connection_oauth_sign_in_submit_pasted_client_id
      // resolves with this ALWAYS (it never rejects for a named sign-in
      // failure any more — the real command returns Ok(Failed {...}),
      // never Err, for every named failure; only a genuinely unexpected
      // error would reject, which this mock has no reason to model).
      // { kind: 'Signed', connection } | { kind: 'Failed', message, retryable, connection_survived }.
      oauthSubmitOutcome: null,
    };

    function summaryFor(c) { return c; }

    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      const t = window.__PANE_SIGNIN_TEST__;
      if (cmd === 'get_startup_status') return { phase: 'ready', message: null };
      if (cmd === 'should_show_onboarding') return false;
      if (cmd === 'get_agents') return [];
      if (cmd === 'list_scheduled_jobs') return [];

      if (cmd === 'secrets_list') return t.secrets;

      if (cmd === 'connections_list') return t.connections.map(summaryFor);

      if (cmd === 'connection_detail') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (!c) throw 'Connection not found.';
        return {
          summary: summaryFor(c),
          tools: t.toolsByConnection[c.id] || [],
          recent_activity: t.activityByConnection[c.id] || [],
        };
      }

      // Design screen 2's "Sign in again" button (piece 7, #553) —
      // mirrors \`connection_reauth_oauth\`'s own two outcomes: a
      // rejection (whatever \`t.reauthError\` names, matching
      // \`SignInError::user_message\`'s shape) or a flip to
      // \`connected\` with a fresh \`oauth_signed_in_at\`.
      if (cmd === 'connection_reauth_oauth') {
        if (t.reauthError) throw t.reauthError;
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) {
          c.status = 'connected';
          c.last_error = null;
          c.oauth_signed_in_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
        }
        return summaryFor(c);
      }

      if (cmd === 'connection_test') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        return summaryFor(c);
      }

      if (cmd === 'connection_set_enabled') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) c.enabled = args.enabled;
        return null;
      }

      if (cmd === 'connection_mark_tools_reviewed') return null;

      // Screens 4-8 (piece 7 session 2, #553). \`connection_check_name_
      // and_address\`/\`connection_probe_address\` mirror the real step-1
      // gate \`AddConnectionFlow.svelte\` already calls before ever
      // reaching screen 4.
      if (cmd === 'connection_check_name_and_address') {
        if (t.checkNameAndAddressError) throw t.checkNameAndAddressError;
        return null;
      }

      if (cmd === 'connection_probe_address') return t.probeOutcome;

      // Design screens 4-8's whole sub-flow start (screen 4's "Sign in
      // with your browser"). \`oauthStartNeverResolves\` models screen 5's
      // own real shape — this is one long await on the real command, not
      // a polled status — by returning a promise the test never
      // resolves, so the waiting screen's own screenshot is taken while
      // genuinely pending, not merely before a resolved mock settles.
      if (cmd === 'connection_oauth_sign_in_start') {
        if (t.oauthStartNeverResolves) return new Promise(() => {});
        if (t.oauthStartError) throw t.oauthStartError;
        return t.oauthStartOutcome;
      }

      if (cmd === 'connection_oauth_sign_in_cancel') {
        t.oauthCancelCalled = true;
        return true;
      }

      if (cmd === 'connection_oauth_sign_in_submit_pasted_client_id') {
        return t.oauthSubmitOutcome;
      }

      return originalInvoke(cmd, args);
    };
  })();
`;

async function setupSigninSettings(page: Page, seed: Partial<Record<string, unknown>> = {}) {
  const seedScript = `
    ${getTauriMockScript()}
    ${SIGNIN_SETTINGS_SEED}
  `;
  await page.addInitScript({ content: seedScript });
  await page.goto('http://localhost:5173');
  await page.waitForSelector('[data-testid="app-loaded"]', { timeout: 15000 });

  await page.evaluate((s) => {
    Object.assign((window as any).__PANE_SIGNIN_TEST__, s);
  }, seed);

  await page.click('button[title="Settings"]');
  await page.waitForSelector('.segmented-control', { timeout: 10000 });
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
}

/** Mirrors the backend's `ConnectionSummary` shape 1:1, including the
 *  two piece-7 fields (`oauth_signed_in_at`/`oauth_expires_at`) —
 *  `null` defaults match an `api_key` connection's own real values. */
function connectionSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c-riverside',
    name: 'Riverside',
    slug: 'riverside',
    url: 'https://mcp.riverside.com',
    origin: 'https://mcp.riverside.com',
    auth_type: 'oauth',
    enabled: true,
    status: 'needs_reauth',
    last_error: null,
    created_at: '2026-11-23 10:00:00',
    last_used_at: '2026-11-30 10:00:00',
    secret_name: null,
    tool_count: 140,
    changed_tool_count: 0,
    oauth_signed_in_at: '2026-11-23 10:00:00',
    oauth_expires_at: '2026-11-30T12:00:00Z',
    ...overrides,
  };
}

/** A minimal `ConnectionToolRow` — screen 8's stats row only ever reads
 *  `.label` (`completeWithSummary`, `AddConnectionFlow.svelte`), so the
 *  other fields are filled with harmless placeholders rather than
 *  omitted, keeping the shape honest for anything that later reads it. */
function toolRow(label: 'reads' | 'acts' | 'deletes', remoteName: string) {
  return {
    remote_name: remoteName,
    pane_name: remoteName,
    description: '',
    label,
    label_source: 'default',
    enabled: true,
    changed: false,
  };
}

function secret(id: string, name: string, createdAt: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    kind: 'api_key',
    connection_id: null,
    bound_origin: null,
    connection_name: null,
    created_at: createdAt,
    updated_at: createdAt,
    last_used_at: null,
    ...overrides,
  };
}

// Freezes "now" so every relative/absolute time rendered is
// deterministic. 2026-12-02 18:00:00 UTC, matching the design's own
// screen-3 "Last used 5 minutes ago" example.
const FROZEN_NOW = '2026-12-02T18:00:00Z';

async function freezeClock(page: Page) {
  await page.clock.install({ time: new Date(FROZEN_NOW) });
}

test.describe('#553 sign-in connections — visual (design screens 1-3)', () => {
  test('1. Connections tab with a sign-in connection', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await freezeClock(page);
    await setupSigninSettings(page, {
      connections: [
        connectionSummary(),
        connectionSummary({
          id: 'c-github',
          name: 'GitHub',
          slug: 'github',
          url: 'https://api.githubcopilot.com',
          origin: 'https://api.githubcopilot.com',
          auth_type: 'api_key',
          status: 'connected',
          secret_name: 'GitHub token (agent)',
          created_at: '2026-11-30 10:00:00',
          last_used_at: '2026-12-02 16:00:00', // "2 hours ago" relative to the frozen clock below
          tool_count: 42,
          oauth_signed_in_at: null,
          oauth_expires_at: null,
        }),
      ],
      secrets: [
        secret('s1', 'Riverside sign-in', '2026-11-23 10:00:00', {
          kind: 'oauth',
          connection_id: 'c-riverside',
          connection_name: 'Riverside',
          bound_origin: 'https://mcp.riverside.com',
          last_used_at: '2026-11-30 10:00:00',
        }),
        secret('s2', 'GitHub token (agent)', '2026-11-30 10:00:00', {
          connection_id: 'c-github',
          connection_name: 'GitHub',
          bound_origin: 'https://api.githubcopilot.com',
          last_used_at: '2026-12-02 16:00:00',
        }),
      ],
    });
    await page.waitForSelector('[data-testid="connections-list"]');
    await expect(page).toHaveScreenshot('01-connections-tab-with-signin.png', { fullPage: false });
  });

  test('2. One connection: sign in again', async ({ page }) => {
    // The real app always mounts SecretsPanel below the connection
    // detail (same structure PR 2's own screens 4-5 baselines show a
    // sliver of) — signin-design.html screen 2's own image has NOTHING
    // below the banner at all (its 640px frame is mostly trailing
    // padding, not more content), so the viewport is cropped tight
    // enough that the "SECRETS" section never enters frame, matching
    // what the design actually shows.
    await page.setViewportSize({ width: 1280, height: 405 });
    await freezeClock(page);
    await setupSigninSettings(page, {
      connections: [connectionSummary()],
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="needs-reauth-banner"]');
    await expect(page).toHaveScreenshot('02-sign-in-again.png', { fullPage: false });
  });

  test('3. One connection: signed in', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await freezeClock(page);
    await setupSigninSettings(page, {
      connections: [
        connectionSummary({
          status: 'connected',
          last_error: null,
          created_at: '2026-12-02 10:00:00',
          last_used_at: '2026-12-02 17:55:00', // "5 minutes ago" relative to the frozen clock below
          oauth_signed_in_at: '2026-12-02 10:00:00',
          oauth_expires_at: '2026-12-09T12:00:00Z',
        }),
      ],
    });
    await page.evaluate(() => {
      const t = (window as any).__PANE_SIGNIN_TEST__;
      t.toolsByConnection['c-riverside'] = [];
      t.activityByConnection['c-riverside'] = [];
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="connection-detail"]');
    await page.waitForSelector('text=This service didn\'t list any tools. Press Test to check again.');
    await expect(page).toHaveScreenshot('03-signed-in.png', { fullPage: false });
  });
});

/** Screens 4-8 (piece 7 session 2, #553): `AddConnectionFlow.svelte`'s
 *  oauth sub-flow, entered from an empty connections list's own "Add
 *  connection" button (`add-connection-btn-empty` — the SAME element
 *  `553-connections-visual.spec.ts`'s screens 9-13 already open from).
 *  1280x900, matching every api_key-path Add-connection screen in that
 *  same sibling spec, NOT `signin-design.html`'s own 520px mockup frame
 *  — `AddConnectionFlow.svelte` is one real, fixed-position dialog over
 *  whatever Settings page is behind it, same as the api_key screens
 *  already committed under that sibling spec's baselines; there is no
 *  separate 520px-isolated rendering mode to match instead. */
async function openAddConnectionDialog(page: Page, seed: Partial<Record<string, unknown>> = {}) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setupSigninSettings(page, { connections: [], secrets: [], probeOutcome: 'OAuthRequired', ...seed });
  await page.click('[data-testid="add-connection-btn-empty"]');
  await page.waitForSelector('[data-testid="add-connection-dialog"]');
}

async function submitNameAndAddress(page: Page, name = 'Riverside', address = 'https://mcp.riverside.com') {
  await page.fill('[data-testid="add-connection-name-input"]', name);
  await page.fill('[data-testid="add-connection-address-input"]', address);
  await page.click('[data-testid="add-connection-continue-btn"]');
}

test.describe('#553 sign-in connections — visual (design screens 4-8, Add connection oauth sub-flow)', () => {
  test('4. Add connection: this service uses sign-in', async ({ page }) => {
    await openAddConnectionDialog(page);
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await expect(page).toHaveScreenshot('04-oauth-uses-sign-in.png', { fullPage: false });
  });

  test('5. Add connection: waiting for the browser', async ({ page }) => {
    // `oauthStartNeverResolves`: `connection_oauth_sign_in_start` is one
    // long await on the real command (bind -> register -> open browser
    // -> wait up to 5 minutes), not a polled status — this screen's own
    // screenshot is only honest if it's taken while that call is
    // GENUINELY still pending, not merely before an already-resolved
    // mock settles.
    await openAddConnectionDialog(page, { oauthStartNeverResolves: true });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-waiting-dialog"]');
    await expect(page).toHaveScreenshot('05-oauth-waiting.png', { fullPage: false });
  });

  test('5b. Cancel on the waiting screen reaches connection_oauth_sign_in_cancel', async ({ page }) => {
    // Not one of the five design-shot baselines (no screenshot here) —
    // a real-assertion proof that screen 5's Cancel button is actually
    // wired to the command, not just styled to look like a button.
    await openAddConnectionDialog(page, { oauthStartNeverResolves: true });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-waiting-dialog"]');
    await page.click('[data-testid="add-connection-oauth-cancel-btn"]');
    await page.waitForFunction(() => (window as any).__PANE_SIGNIN_TEST__.oauthCancelCalled === true);
  });

  test('6. Add connection: sign-in did not finish', async ({ page }) => {
    // Ruling 14's TimedOut copy, verbatim — screen 6 is screen 4's own
    // template plus whatever message `connection_oauth_sign_in_start`
    // rejected with; this is the one `signin-design.html`'s own image
    // happens to show, not a second string invented for the test.
    await openAddConnectionDialog(page, {
      oauthStartError: "Sign-in didn't finish. The 5-minute wait ended before Riverside sent you back. Nothing was saved.",
    });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-error-dialog"]');
    await expect(page).toHaveScreenshot('06-oauth-did-not-finish.png', { fullPage: false });
  });

  test('7. Add connection: service needs an app ID', async ({ page }) => {
    // Ruling 12: not a failure — `connection_oauth_sign_in_start`
    // resolves (never rejects) to this outcome.
    await openAddConnectionDialog(page, {
      oauthStartOutcome: { kind: 'RequiresPastedClientId', connection_id: 'c-riverside-provisional' },
    });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-client-id-dialog"]');
    await expect(page).toHaveScreenshot('07-oauth-needs-app-id.png', { fullPage: false });
  });

  test('7b. A retryable client-id rejection stays on screen 7, not rolled back', async ({ page }) => {
    // Ruling 1 (previous round, #553, 2026-12-03) + ruling 2 (this
    // round): `retryable: true` is read directly off the structured
    // `OAuthSubmitOutcome`, never inferred from the message text (the
    // removed `"Connection not found."` workaround used to do exactly
    // that). Not one of the nine design-shot baselines — a real-assertion
    // proof that the wiring, not just the pixels, is correct.
    await openAddConnectionDialog(page, {
      oauthStartOutcome: { kind: 'RequiresPastedClientId', connection_id: 'c-riverside-provisional' },
    });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-client-id-dialog"]');
    await page.fill('[data-testid="add-connection-oauth-client-id-input"]', 'wrong-id');
    await page.evaluate(() => {
      const t = (window as any).__PANE_SIGNIN_TEST__;
      t.oauthSubmitOutcome = {
        kind: 'Failed',
        message: "Riverside didn't recognize that client ID.",
        retryable: true,
        connection_survived: true,
      };
    });
    await page.click('[data-testid="add-connection-oauth-client-id-submit-btn"]');
    // Still screen 7 — the error renders on the SAME dialog, never a
    // bounce back to screen 1 (`add-connection-dialog`).
    await page.waitForSelector('[data-testid="add-connection-oauth-client-id-error"]');
    await expect(page.locator('[data-testid="add-connection-oauth-client-id-error"]')).toHaveText(
      "Riverside didn't recognize that client ID.",
    );
    await expect(page.locator('[data-testid="add-connection-oauth-client-id-dialog"]')).toBeVisible();
    await expect(page.locator('[data-testid="add-connection-dialog"]')).toHaveCount(0);
  });

  test('7c. A non-retryable submit failure rolls back to screen 1', async ({ page }) => {
    // The mirror case: `retryable: false` sends the user back to screen 1
    // (`add-connection-dialog`) with `outcome.message` shown verbatim as
    // the address error, same destination as the OLD `"Connection not
    // found."` text-sniffing workaround used to land on, now reached
    // through the structured field instead of a message-text match.
    await openAddConnectionDialog(page, {
      oauthStartOutcome: { kind: 'RequiresPastedClientId', connection_id: 'c-riverside-provisional' },
    });
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-oauth-client-id-dialog"]');
    await page.fill('[data-testid="add-connection-oauth-client-id-input"]', 'some-id');
    await page.evaluate(() => {
      const t = (window as any).__PANE_SIGNIN_TEST__;
      t.oauthSubmitOutcome = {
        kind: 'Failed',
        message: 'Connection not found.',
        retryable: false,
        connection_survived: false,
      };
    });
    await page.click('[data-testid="add-connection-oauth-client-id-submit-btn"]');
    // Back on screen 1 — the name/address dialog — with the outcome's own
    // message shown verbatim as the address error, never reformatted.
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.waitForSelector('text=Connection not found.');
    await expect(page.locator('[data-testid="add-connection-oauth-client-id-dialog"]')).toHaveCount(0);
  });

  test('8. Add connection: connected', async ({ page }) => {
    // Ruling 3: screen 8 shows a REAL tool count — `connection_oauth_
    // sign_in_start`'s mocked `Signed` outcome resolves with `tool_
    // count: 140`, and the `connection_detail` breakdown this screen's
    // own stats row fetches afterward is seeded to add up to exactly
    // that (96 reads + 38 acts + 6 deletes), matching the design's own
    // numbers — never a mock seeded to zero, which would silently hide
    // the one real gap this piece's own backend session named (reaching
    // the `Signed` branch live is structurally untestable today; see
    // this session's own report).
    const summary = connectionSummary({
      id: 'c-riverside-new',
      name: 'Riverside',
      slug: 'riverside',
      url: 'https://mcp.riverside.com',
      origin: 'https://mcp.riverside.com',
      auth_type: 'oauth',
      status: 'connected',
      created_at: '2026-12-03 10:00:00',
      last_used_at: null,
      tool_count: 140,
      oauth_signed_in_at: '2026-12-03 10:00:00',
      oauth_expires_at: '2026-12-10T12:00:00Z',
    });
    await openAddConnectionDialog(page, { oauthStartOutcome: { kind: 'Signed', connection: summary } });
    // Seeded AFTER `openAddConnectionDialog` (see this describe block's
    // own header comment) so `ConnectionsPanel`'s already-completed
    // initial `connections_list` fetch, and the `existingNames` prop it
    // already handed `AddConnectionFlow`, never see this row — only
    // `connection_oauth_sign_in_start`'s mocked `Signed` outcome above,
    // and the later `connection_detail` call below, do.
    await page.evaluate(
      (args) => {
        const t = (window as any).__PANE_SIGNIN_TEST__;
        t.connections.push(args.summary);
        t.toolsByConnection[args.summary.id] = args.tools;
      },
      {
        summary,
        tools: [
          ...Array.from({ length: 96 }, (_, i) => toolRow('reads', `read_tool_${i}`)),
          ...Array.from({ length: 38 }, (_, i) => toolRow('acts', `act_tool_${i}`)),
          ...Array.from({ length: 6 }, (_, i) => toolRow('deletes', `delete_tool_${i}`)),
        ],
      },
    );
    await submitNameAndAddress(page);
    await page.waitForSelector('[data-testid="add-connection-oauth-consent-dialog"]');
    await page.click('[data-testid="add-connection-oauth-start-btn"]');
    await page.waitForSelector('[data-testid="add-connection-done-dialog"]');
    await page.waitForSelector("text=You're signed in. Pane found 140 tools.");
    await expect(page).toHaveScreenshot('08-oauth-connected.png', { fullPage: false });
  });
});

/** Screen 9 (piece 7 session 3, #553): an oauth connection's Disconnect
 *  confirmation. Confirmed directly against `ConnectionDetail.svelte`
 *  (per this describe block's own header note, and session 2's comment
 *  above) that this is NOT the byte-identical `ConfirmDialog` message
 *  `553-connections-visual.spec.ts`'s own screen 15 already commits —
 *  screen 9's own copy names the best-effort revocation step
 *  ("Pane asks Riverside to cancel the sign-in") an api_key connection
 *  never has, so no new mock command is needed (`connection_delete`
 *  is never invoked by this test — same as screen 15's own test, which
 *  only opens the dialog and screenshots it, never confirms), but the
 *  dialog's BODY TEXT is a real, auth_type-branched difference. */
test.describe('#553 sign-in connections — visual (design screen 9, Disconnect)', () => {
  test('9. Disconnect a sign-in connection', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupSigninSettings(page, {
      connections: [connectionSummary()],
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="disconnect-btn"]');
    await page.click('[data-testid="disconnect-btn"]');
    await page.waitForSelector('text=Disconnect Riverside?');
    await page.waitForSelector(
      "text=Agents lose Riverside's tools right away. Pane asks Riverside to cancel the sign-in, removes it from your system keychain, and deletes your tool choices and activity history for this connection. This can't be undone.",
    );
    await expect(page).toHaveScreenshot('09-disconnect-signin.png', { fullPage: false });
  });
});
