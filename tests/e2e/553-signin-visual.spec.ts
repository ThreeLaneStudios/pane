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
 *   - Session 1 (this one): screens 1-3 (the connections-tab list row
 *     and the per-connection detail states) — this file's own `test()`
 *     blocks below.
 *   - Session 2: screens 4-8 (Add connection's sign-in sub-flow). Add a
 *     new `test()` block per screen to THIS file's existing
 *     `describe` (or a second `describe` in this same file — either is
 *     fine, just don't duplicate the seed/mock machinery below). Extend
 *     `SIGNIN_SETTINGS_SEED`'s mocked `invoke` with whatever NEW
 *     `connection_*` commands the Add-connection oauth sub-flow needs —
 *     none exist as real backend commands yet (session 1 found and
 *     reported this; see the PR body/handoff), so session 2 will also
 *     need to decide, with Matt if this isn't already ruled on, what
 *     the mocked shape of that not-yet-built command surface is.
 *   - Session 3: screen 9 (Disconnect a sign-in connection). Reuses
 *     `connectionSummary()`/`secret()`/`setupSigninSettings()` below
 *     exactly as session 1 does for screens 2-3 — an oauth connection's
 *     Disconnect dialog is the SAME `ConfirmDialog` component PR 2's
 *     own screen 15 already drives, just opened from an oauth
 *     connection's detail page, so no new mock command should be
 *     needed; confirm this directly against `ConnectionDetail.svelte`
 *     before assuming it.
 *
 * Harness mechanism: identical to the other two 553 visual specs —
 * `vite dev` + a mocked `window.__TAURI_INTERNALS__.invoke`, with
 * per-test state on `window.__PANE_SIGNIN_TEST__` (not
 * `__PANE_CONN_TEST__` — a SEPARATE global, scoped to this file's own
 * seed, so sessions 2/3 extending this file never collide with the
 * other 553 spec's state shape). `addInitScript` only re-runs on
 * navigation, so all per-test behaviour must live in already-injected
 * state the mocked `invoke` reads at call time — never captured in a
 * closure over a `page.evaluate` call's own arguments.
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
