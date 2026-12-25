import { test, expect, type Page } from '@playwright/test';
import { getTauriMockScript } from './tauri-mock';

/**
 * #553 (§41 build PR 2) — Settings, Connections tab: the connections list,
 * connection detail, Add-connection flow, Edit address, Disconnect, and the
 * secrets-list interaction with a bound secret. 16 design screens
 * (`docs/design/connections/connections-design.html`, approved by Matt
 * 2026-12-01). WebKit only — same reasoning as 553-secrets-list-visual.spec.ts
 * (real rendered pixels, Tauri on macOS is WKWebView, not Chromium).
 *
 * Harness: identical mechanism to 553-secrets-list-visual.spec.ts — `vite
 * dev` + a mocked `window.__TAURI_INTERNALS__.invoke`, extended here with
 * every `connection_*`/`secrets_*` command `ConnectionsPanel.svelte`,
 * `ConnectionDetail.svelte`, `AddConnectionFlow.svelte`, and
 * `SecretsPanel.svelte` call. Per-test configurable state lives on
 * `window.__PANE_CONN_TEST__` (connections, their tools/activity, and the
 * five "what should the next call do" knobs: probeOutcome, probePending,
 * createError, testOutcome, rebindError) for the same reason
 * `__PANE_SECRETS_TEST__` exists: `addInitScript` only re-runs on
 * navigation, so all per-test behaviour has to live in already-injected
 * state a single mocked `invoke` reads at call time.
 */

const CONNECTIONS_SETTINGS_SEED = `
  (function() {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;

    function nowIso() {
      return new Date().toISOString().replace('T', ' ').slice(0, 19);
    }

    // The 6 tools design screen 3 actually renders, in order, followed by
    // enough synthetic filler tools to reproduce its exact quick-filter
    // counts (All 42, Reads 30, Acts 10, Deletes 2, Off 1, Changed 3) —
    // the first 6 are what "Showing 6 of 42" displays; the rest exist only
    // to make the counts accurate (never rendered themselves, since they
    // sort past the 6-tool default page).
    function githubTools() {
      const named = [
        { remote_name: 'search_issues', pane_name: 'search_issues', description: 'Search issues and pull requests across repositories.', label: 'reads', label_source: 'service', enabled: true, changed: false },
        { remote_name: 'get_file_contents', pane_name: 'get_file_contents', description: 'Read a file or directory from a repository.', label: 'reads', label_source: 'service', enabled: true, changed: false },
        { remote_name: 'create_issue', pane_name: 'create_issue', description: 'Open a new issue in a repository.', label: 'acts', label_source: 'service', enabled: true, changed: true },
        { remote_name: 'add_issue_comment', pane_name: 'add_issue_comment', description: 'Add a comment to an issue or pull request.', label: 'acts', label_source: 'service', enabled: true, changed: false },
        { remote_name: 'merge_pull_request', pane_name: 'merge_pull_request', description: 'Merge a pull request.', label: 'acts', label_source: 'service', enabled: false, changed: false },
        { remote_name: 'delete_branch', pane_name: 'delete_branch', description: 'Delete a branch from a repository.', label: 'deletes', label_source: 'service', enabled: true, changed: true },
      ];
      const filler = [];
      for (let i = 0; i < 28; i++) {
        filler.push({ remote_name: 'read_tool_' + i, pane_name: 'read_tool_' + i, description: 'A read-only tool.', label: 'reads', label_source: 'service', enabled: true, changed: i === 0 });
      }
      for (let i = 0; i < 7; i++) {
        filler.push({ remote_name: 'act_tool_' + i, pane_name: 'act_tool_' + i, description: 'An action tool.', label: 'acts', label_source: 'service', enabled: true, changed: false });
      }
      filler.push({ remote_name: 'delete_tool_extra', pane_name: 'delete_tool_extra', description: 'Another delete tool.', label: 'deletes', label_source: 'service', enabled: true, changed: false });
      return named.concat(filler);
    }

    function githubActivity() {
      return [
        { pane_name: 'search_issues', agent_name: 'Brit', project_name: 'Pane Dev', outcome: 'ok', created_at: nowIso() },
        { pane_name: 'create_issue', agent_name: 'Brit', project_name: 'Pane Dev', outcome: 'ok', created_at: nowIso() },
        { pane_name: 'merge_pull_request', agent_name: 'Captain', project_name: 'Home', outcome: 'refused', created_at: nowIso() },
        { pane_name: 'get_file_contents', agent_name: 'Brit', project_name: 'Pane Dev', outcome: 'error', created_at: nowIso() },
      ];
    }

    window.__PANE_CONN_TEST__ = {
      connections: [],
      secrets: [],
      toolsByConnection: {},
      activityByConnection: {},
      probeOutcome: 'ApiKeyRequired',
      probePending: false,
      createError: null,
      checkNameAddressError: null,
      rebindError: null,
      githubTools,
      githubActivity,
    };

    function summaryFor(c) {
      // Only override tool_count from a loaded tools array when the test
      // actually populated toolsByConnection[c.id] (screens 3 and 6,
      // which assert the tools list itself and need the count to track
      // exactly what's rendered there). Screens that only render the
      // connections LIST (1, 2, 14, 15, 16) never populate
      // toolsByConnection — the real backend's connections_list command
      // returns tool_count as a DB column independent of whether the
      // full tool rows are loaded anywhere, so c's own tool_count (set
      // by the test's connSummary() fixture) is the correct source
      // there. Previously this always defaulted to an empty array,
      // silently zeroing every list row's tool count to 0 regardless of
      // what the fixture asked for — caught comparing baseline 1 against
      // design screen 1's "42 tools" / "18 tools" / "9 tools".
      const tools = window.__PANE_CONN_TEST__.toolsByConnection[c.id];
      if (tools) return Object.assign({}, c, { tool_count: tools.length });
      return c;
    }

    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      const t = window.__PANE_CONN_TEST__;
      if (cmd === 'get_startup_status') return { phase: 'ready', message: null };
      if (cmd === 'should_show_onboarding') return false;
      if (cmd === 'get_agents') return [];
      if (cmd === 'list_scheduled_jobs') return [];

      if (cmd === 'secrets_list') return t.secrets;
      if (cmd === 'secrets_add' || cmd === 'secrets_replace' || cmd === 'secrets_rename') return null;
      if (cmd === 'secrets_delete') {
        t.secrets = t.secrets.filter((s) => s.id !== args.secretId);
        return null;
      }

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

      if (cmd === 'connection_check_name_and_address') {
        if (t.checkNameAddressError) throw t.checkNameAddressError;
        return null;
      }

      if (cmd === 'connection_probe_address') {
        if (t.probePending) return new Promise(() => {}); // never resolves — screen 9
        return t.probeOutcome;
      }

      if (cmd === 'connection_create') {
        if (t.createError) throw t.createError;
        const id = 'new-' + Math.random().toString(36).slice(2);
        const tools = t.githubTools();
        const summary = {
          id,
          name: args.name,
          slug: args.name.toLowerCase(),
          url: args.address,
          origin: args.address,
          auth_type: args.keySource.kind === 'None' ? 'none' : 'api_key',
          enabled: true,
          status: 'connected',
          last_error: null,
          created_at: nowIso(),
          last_used_at: null,
          secret_name: args.keySource.kind === 'NewKey' ? (args.name + ' key') : null,
          tool_count: tools.length,
          changed_tool_count: 0,
        };
        t.connections = [summary, ...t.connections];
        t.toolsByConnection[id] = tools;
        t.activityByConnection[id] = [];
        return summary;
      }

      if (cmd === 'connection_rename') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) c.name = args.name;
        return null;
      }

      if (cmd === 'connection_set_enabled') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) c.enabled = args.enabled;
        return null;
      }

      if (cmd === 'connection_check_address_origin') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        try {
          const newOrigin = new URL(args.newAddress).origin;
          const curOrigin = new URL(c.url).origin;
          return { same_origin: newOrigin === curOrigin };
        } catch {
          return { same_origin: true };
        }
      }

      if (cmd === 'connection_edit_address') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) c.url = args.newAddress;
        return summaryFor(c);
      }

      if (cmd === 'connection_delete') {
        t.connections = t.connections.filter((x) => x.id !== args.connectionId);
        return null;
      }

      if (cmd === 'connection_test') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        return summaryFor(c);
      }

      if (cmd === 'connection_rebind_key') {
        if (t.rebindError) throw t.rebindError;
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) { c.status = 'connected'; c.last_error = null; }
        return summaryFor(c);
      }

      if (cmd === 'connection_set_tool_labels') {
        const tools = t.toolsByConnection[args.connectionId] || [];
        const named = args.paneNames.map((name) => tools.find((x) => x.pane_name === name));
        if (named.length === 0 || named.includes(undefined)) throw 'No label was changed.';
        for (const tool of named) { tool.label = args.label; tool.label_source = 'user'; }
        return null;
      }

      if (cmd === 'connection_set_tool_enabled') {
        const tools = t.toolsByConnection[args.connectionId] || [];
        const tool = tools.find((x) => x.pane_name === args.paneName);
        if (tool) tool.enabled = args.enabled;
        return null;
      }

      if (cmd === 'connection_mark_tools_reviewed') {
        const c = t.connections.find((x) => x.id === args.connectionId);
        if (c) c.changed_tool_count = 0;
        return null;
      }

      return originalInvoke(cmd, args);
    };
  })();
`;

async function setupConnectionsSettings(page: Page, seed: Partial<Record<string, unknown>> = {}) {
  const seedScript = `
    ${getTauriMockScript()}
    ${CONNECTIONS_SETTINGS_SEED}
  `;
  await page.addInitScript({ content: seedScript });
  await page.goto('http://localhost:5173');
  await page.waitForSelector('[data-testid="app-loaded"]', { timeout: 15000 });

  await page.evaluate((s) => {
    Object.assign((window as any).__PANE_CONN_TEST__, s);
  }, seed);

  await page.click('button[title="Settings"]');
  await page.waitForSelector('.segmented-control', { timeout: 10000 });
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
}

function connSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c-github',
    name: 'GitHub',
    slug: 'github',
    url: 'https://api.githubcopilot.com',
    origin: 'https://api.githubcopilot.com',
    auth_type: 'api_key',
    enabled: true,
    status: 'connected',
    last_error: null,
    created_at: '2026-11-30 10:00:00',
    last_used_at: '2026-12-01 16:00:00', // "2 hours ago" relative to the frozen clock below
    secret_name: 'GitHub token (agent)',
    tool_count: 42,
    changed_tool_count: 0,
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

// Freezes "now" so every relative/absolute time rendered is deterministic.
// 2026-12-01 18:00:00 UTC — matches lastUsedLabel's own test fixtures.
const FROZEN_NOW = '2026-12-01T18:00:00Z';

async function freezeClock(page: Page) {
  await page.clock.install({ time: new Date(FROZEN_NOW) });
}

test.describe('#553 connections — visual (design screens 1-16)', () => {
  test('1. Connections tab, connections above secrets', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [
        connSummary({ changed_tool_count: 3 }),
        connSummary({
          id: 'c-wiki', name: 'Team wiki', slug: 'team-wiki', url: 'https://mcp.wiki.example.com',
          origin: 'https://mcp.wiki.example.com', status: 'needs_reauth', secret_name: null,
          created_at: '2026-11-12 10:00:00', last_used_at: '2026-11-12 10:00:00', tool_count: 18,
        }),
        connSummary({
          id: 'c-analytics', name: 'Analytics', slug: 'analytics', url: 'https://mcp.analytics.example.com',
          origin: 'https://mcp.analytics.example.com', enabled: false, secret_name: 'Analytics key',
          created_at: '2026-12-01 09:00:00', last_used_at: null, tool_count: 9,
        }),
      ],
      secrets: [
        secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00', { connection_id: 'c-github', connection_name: 'GitHub', bound_origin: 'https://api.githubcopilot.com', last_used_at: '2026-12-01 16:00:00' }),
        secret('s2', 'X API key', '2026-11-21 10:00:00'),
      ],
    });
    await page.waitForSelector('[data-testid="connections-list"]');
    await expect(page).toHaveScreenshot('01-connections-and-secrets.png', { fullPage: false });
  });

  test('2. No connections yet', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [],
      secrets: [secret('s2', 'X API key', '2026-11-21 10:00:00')],
    });
    await page.waitForSelector('[data-testid="connections-empty-state"]');
    await expect(page).toHaveScreenshot('02-no-connections-yet.png', { fullPage: false });
  });

  test('3. One connection: tools and activity', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1450 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [connSummary({ changed_tool_count: 3 })],
    });
    // toolsByConnection/activityByConnection carry generator FUNCTIONS
    // (githubTools/githubActivity) that can't cross page.evaluate's
    // structured-clone boundary as part of the seed object — called from
    // inside the page instead, after the seed above already ran.
    await page.evaluate(() => {
      const t = (window as any).__PANE_CONN_TEST__;
      t.toolsByConnection['c-github'] = t.githubTools();
      t.activityByConnection['c-github'] = t.githubActivity();
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="connection-detail"]');
    await page.waitForSelector('[data-testid="tools-list"]');
    await expect(page).toHaveScreenshot('03-connection-tools-and-activity.png', { fullPage: false });
  });

  test('4. One connection: key missing after a restore', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [connSummary({ status: 'needs_reauth', secret_name: null, last_used_at: '2026-11-12 10:00:00' })],
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="needs-reauth-banner"]');
    await expect(page).toHaveScreenshot('04-needs-reauth.png', { fullPage: false });
  });

  test("5. One connection: can't be reached", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [connSummary({ status: 'error' })],
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="error-banner"]');
    await expect(page).toHaveScreenshot('05-error-banner.png', { fullPage: false });
  });

  test('6. One connection: no tools, no activity', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [connSummary({
        id: 'c-analytics', name: 'Analytics', slug: 'analytics', url: 'https://mcp.analytics.example.com',
        origin: 'https://mcp.analytics.example.com', secret_name: 'Analytics key',
        created_at: '2026-12-01 10:00:00', last_used_at: null, tool_count: 0,
      })],
    });
    await page.evaluate(() => {
      const t = (window as any).__PANE_CONN_TEST__;
      t.toolsByConnection['c-analytics'] = [];
      t.activityByConnection['c-analytics'] = [];
    });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="connection-detail"]');
    await page.waitForSelector('text=This service didn\'t list any tools. Press Test to check again.');
    await expect(page).toHaveScreenshot('06-no-tools-no-activity.png', { fullPage: false });
  });

  test('7. Add connection: name and address', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [connSummary()] });
    await page.click('[data-testid="add-connection-btn"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await expect(page).toHaveScreenshot('07-add-connection-name-address.png', { fullPage: false });
  });

  test('8. Add connection: errors', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [connSummary({ name: 'GitHub' })] });
    await page.click('[data-testid="add-connection-btn"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'http://192.168.1.20/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('text=A connection named "GitHub" already exists.');
    await expect(page).toHaveScreenshot('08-add-connection-errors.png', { fullPage: false });
  });

  test('9. Add connection: checking the address', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [], probePending: true });
    await page.click('[data-testid="add-connection-btn-empty"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'https://api.githubcopilot.com/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('[role="status"]:has-text("Checking what this service needs")');
    await expect(page).toHaveScreenshot('09-add-connection-checking.png', { fullPage: false });
  });

  test('10. Add connection: paste a key', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [], probeOutcome: 'ApiKeyRequired' });
    await page.click('[data-testid="add-connection-btn-empty"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'https://api.githubcopilot.com/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('[data-testid="add-connection-key-dialog"]');
    await page.fill('[data-testid="add-connection-key-input"]', 'ghp_exampleexample1234');
    await expect(page).toHaveScreenshot('10-add-connection-paste-key.png', { fullPage: false });
  });

  test('11. Add connection: use a saved secret', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [],
      probeOutcome: 'ApiKeyRequired',
      secrets: [
        secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00'),
        secret('s2', 'X API key', '2026-11-21 10:00:00'),
      ],
    });
    await page.click('[data-testid="add-connection-btn-empty"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'https://api.githubcopilot.com/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('[data-testid="add-connection-key-dialog"]');
    await page.getByText('Use a secret I already saved').click();
    await expect(page).toHaveScreenshot('11-add-connection-saved-secret.png', { fullPage: false });
  });

  test('12. Add connection: key rejected', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [],
      probeOutcome: 'ApiKeyRequired',
      createError: "GitHub didn't accept this key. Check it and try again. Nothing was saved.",
    });
    await page.click('[data-testid="add-connection-btn-empty"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'https://api.githubcopilot.com/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('[data-testid="add-connection-key-dialog"]');
    await page.fill('[data-testid="add-connection-key-input"]', 'ghp_exampleexample1234');
    await page.click('[data-testid="add-connection-save-btn"]');
    await page.waitForSelector('[data-testid="add-connection-key-error"]');
    await expect(page).toHaveScreenshot('12-add-connection-key-rejected.png', { fullPage: false });
  });

  test('13. Add connection: connected', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [], probeOutcome: 'ApiKeyRequired' });
    await page.click('[data-testid="add-connection-btn-empty"]');
    await page.waitForSelector('[data-testid="add-connection-dialog"]');
    await page.fill('[data-testid="add-connection-name-input"]', 'GitHub');
    await page.fill('[data-testid="add-connection-address-input"]', 'https://api.githubcopilot.com/mcp');
    await page.click('[data-testid="add-connection-continue-btn"]');
    await page.waitForSelector('[data-testid="add-connection-key-dialog"]');
    await page.fill('[data-testid="add-connection-key-input"]', 'ghp_exampleexample1234');
    await page.click('[data-testid="add-connection-save-btn"]');
    await page.waitForSelector('[data-testid="add-connection-done-dialog"]');
    await expect(page).toHaveScreenshot('13-add-connection-connected.png', { fullPage: false });
  });

  test('14. Edit address', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [connSummary()] });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="edit-address-btn"]');
    await page.click('[data-testid="edit-address-btn"]');
    await page.waitForSelector('[data-testid="edit-address-dialog"]');
    await page.fill('[data-testid="edit-address-input"]', 'https://mcp.github-enterprise.example.com/mcp');
    await page.waitForSelector('[data-testid="edit-address-origin-warning"]');
    await expect(page).toHaveScreenshot('14-edit-address.png', { fullPage: false });
  });

  test('15. Disconnect', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, { connections: [connSummary()] });
    await page.click('[data-testid="connection-row"]');
    await page.waitForSelector('[data-testid="disconnect-btn"]');
    await page.click('[data-testid="disconnect-btn"]');
    await page.waitForSelector('text=Disconnect GitHub?');
    await expect(page).toHaveScreenshot('15-disconnect.png', { fullPage: false });
  });

  test('16. Delete a secret a connection uses', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await freezeClock(page);
    await setupConnectionsSettings(page, {
      connections: [connSummary()],
      secrets: [secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00', { connection_id: 'c-github', connection_name: 'GitHub', bound_origin: 'https://api.githubcopilot.com' })],
    });
    await page.waitForSelector('[data-testid="delete-secret-btn"]');
    await page.click('[data-testid="delete-secret-btn"]');
    await page.waitForSelector('text=Delete "GitHub token (agent)"?');
    await expect(page).toHaveScreenshot('16-delete-secret-in-use.png', { fullPage: false });
  });
});
