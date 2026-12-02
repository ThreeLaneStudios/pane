import { test, expect, type Page } from '@playwright/test';
import { getTauriMockScript } from './tauri-mock';

/**
 * #553 (§41 build PR 1) — Settings, Connections tab: Secrets list.
 *
 * Visual baselines for all 11 screens of the approved design
 * (`docs/design/connections/secrets-list-design.html`, approved by Matt
 * 2026-11-30). WebKit only, same reasoning as this directory's other
 * visual specs (c65-sidebar-overlay-visual.spec.ts, c57, c64): Tauri on
 * macOS is WKWebView, not Chromium, and these are real rendered pixels,
 * not a DOM measurement.
 *
 * Harness: `vite dev` + mocked `window.__TAURI_INTERNALS__.invoke`, same
 * mechanism as `home-fixtures.ts`'s `setupHomeView` (never launches the
 * real app binary, #3179). Extends the base mock with the five
 * `secrets_*` commands `SecretsPanel.svelte` calls, backed by an
 * in-memory array exposed on `window.__PANE_SECRETS_TEST__` so each test
 * can configure add/replace/rename/delete behaviour (pending, success,
 * or a specific error string) without a second navigation — Playwright's
 * `addInitScript` only re-runs on navigation, so all per-test
 * configurability has to live in state the already-injected script reads
 * at call time, not in a second init script.
 *
 * `created_at` values are fixed, explicit ISO strings (not relative to
 * "now") so every date rendered in a baseline is deterministic across
 * runs/days.
 *
 * `connections_list` (#574 fix session 2, Reed finding 3): `ConnectionsPanel`
 * mounts above the Secrets section in the real app (§41.8, build PR 2) and
 * this mock never stubbed it, so it fell through to the shared base mock's
 * `default:` case, which answers any unhandled command with `null`. That
 * froze the panel on its "Loading…" state in every one of these 11
 * baselines (see `ConnectionsPanel.test.ts`'s Group A for the component-
 * level repro and fix — a non-array response is now a visible load error
 * instead of a permanent hang, but this screen's user genuinely has zero
 * connections configured, so the correct fix *here* is a real, well-formed
 * answer that renders the panel's actual empty state, not an error).
 * Stubbed to the real "No connections yet" shape these 11 secrets-focused
 * screens should show.
 */

const SECRETS_SETTINGS_SEED = `
  (function() {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;

    // Per-test configurable behaviour for the four mutating commands.
    // Tests set these via page.evaluate() before triggering the action.
    window.__PANE_SECRETS_TEST__ = {
      secrets: [],
      addPending: false,   // secrets_add never resolves (screen 7)
      addError: null,      // secrets_add rejects with this string (screen 8)
    };

    function nowIso() {
      return new Date().toISOString().replace('T', ' ').slice(0, 19);
    }

    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      const t = window.__PANE_SECRETS_TEST__;
      if (cmd === 'get_startup_status') return { phase: 'ready', message: null };
      if (cmd === 'should_show_onboarding') return false;
      if (cmd === 'get_agents') return [];
      if (cmd === 'list_scheduled_jobs') return [];

      if (cmd === 'secrets_list') return t.secrets;

      // §41 build PR 2's ConnectionsPanel mounts above this section in the
      // real app; this spec's user has zero connections configured.
      if (cmd === 'connections_list') return [];

      if (cmd === 'secrets_add') {
        if (t.addError) throw t.addError;
        if (t.addPending) return new Promise(() => {}); // never resolves — screen 7
        const created = {
          id: 'new-' + Math.random().toString(36).slice(2),
          name: args.name,
          kind: 'api_key',
          connection_id: null,
          bound_origin: null,
          created_at: nowIso(),
          updated_at: nowIso(),
          last_used_at: null,
        };
        t.secrets = [created, ...t.secrets];
        return created;
      }

      if (cmd === 'secrets_replace') {
        const row = t.secrets.find((s) => s.id === args.secretId);
        if (row) row.updated_at = nowIso();
        return null;
      }

      if (cmd === 'secrets_rename') {
        const row = t.secrets.find((s) => s.id === args.secretId);
        if (row) { row.name = args.name; row.updated_at = nowIso(); }
        return null;
      }

      if (cmd === 'secrets_delete') {
        t.secrets = t.secrets.filter((s) => s.id !== args.secretId);
        return null;
      }

      return originalInvoke(cmd, args);
    };
  })();
`;

async function setupSecretsSettings(page: Page, secrets: unknown[] = []) {
  const seedScript = `
    ${getTauriMockScript()}
    ${SECRETS_SETTINGS_SEED}
  `;
  await page.addInitScript({ content: seedScript });
  await page.goto('http://localhost:5173');
  await page.waitForSelector('[data-testid="app-loaded"]', { timeout: 15000 });

  // Seed the secrets list for this test before opening Settings.
  await page.evaluate((s) => {
    (window as any).__PANE_SECRETS_TEST__.secrets = s;
  }, secrets);

  await page.click('button[title="Settings"]');
  await page.waitForSelector('.segmented-control', { timeout: 10000 });
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
}

function secret(id: string, name: string, createdAt: string) {
  return {
    id,
    name,
    kind: 'api_key',
    connection_id: null,
    bound_origin: null,
    created_at: createdAt,
    updated_at: createdAt,
    last_used_at: null,
  };
}

const THREE_SECRETS = [
  secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00'),
  secret('s2', 'Basecamp token', '2026-11-28 10:00:00'),
  secret('s3', 'X API key', '2026-11-21 10:00:00'),
];

const NINE_SECRETS = [
  secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00'),
  secret('s2', 'Basecamp token', '2026-11-28 10:00:00'),
  secret('s3', 'X API key', '2026-11-21 10:00:00'),
  secret('s4', 'Riverside developer key for the weekly clips job on the studio account, do not rotate before January', '2026-11-20 10:00:00'),
  secret('s5', 'Mailbox.org app password', '2026-11-18 10:00:00'),
  secret('s6', 'Stripe restricted key (read only)', '2026-11-14 10:00:00'),
  secret('s7', 'Cloudflare API token', '2026-11-09 10:00:00'),
  secret('s8', 'Resend API key', '2026-11-02 10:00:00'),
  secret('s9', 'Discord webhook, House of Pane', '2026-10-30 10:00:00'),
];

test.describe('#553 secrets list — visual (design screens 1-11)', () => {
  test('1. Connections tab, secrets saved', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, THREE_SECRETS);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await expect(page).toHaveScreenshot('01-secrets-saved.png', { fullPage: false });
  });

  test('2. Connections tab, no secrets yet', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, []);
    await page.waitForSelector('[data-testid="secrets-empty-state"]');
    await expect(page).toHaveScreenshot('02-no-secrets-yet.png', { fullPage: false });
  });

  test('3. Add secret', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, THREE_SECRETS);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="add-secret-btn"]');
    await page.waitForSelector('[data-testid="add-secret-dialog"]');
    await page.fill('[data-testid="add-secret-value-input"]', 'ghp_exampleexample1234');
    await expect(page).toHaveScreenshot('03-add-secret.png', { fullPage: false });
  });

  test('4. Add secret, errors', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00')]);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="add-secret-btn"]');
    await page.waitForSelector('[data-testid="add-secret-dialog"]');
    // Local validation only — a case-insensitive name collision AND a
    // short value, both shown at once, no backend round trip (screen 4).
    await page.fill('[data-testid="add-secret-name-input"]', 'GitHub token (agent)');
    await page.fill('[data-testid="add-secret-value-input"]', 'abc12');
    await page.click('[data-testid="add-secret-save-btn"]');
    await page.waitForSelector('text=A secret must be at least 8 characters.');
    await expect(page).toHaveScreenshot('04-add-secret-errors.png', { fullPage: false });
  });

  test('5. Replace a secret', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s2', 'Basecamp token', '2026-11-28 10:00:00')]);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="replace-secret-btn"]');
    await page.waitForSelector('[data-testid="replace-secret-dialog"]');
    await page.fill('[data-testid="replace-secret-value-input"]', 'bc_exampleexample9876');
    await expect(page).toHaveScreenshot('05-replace-secret.png', { fullPage: false });
  });

  test('6. Delete a secret', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s3', 'X API key', '2026-11-21 10:00:00')]);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="delete-secret-btn"]');
    await page.waitForSelector('text=Delete "X API key"?');
    await expect(page).toHaveScreenshot('06-delete-secret.png', { fullPage: false });
  });

  test('7. Add secret, saving', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00')]);
    await page.evaluate(() => { (window as any).__PANE_SECRETS_TEST__.addPending = true; });
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="add-secret-btn"]');
    await page.waitForSelector('[data-testid="add-secret-dialog"]');
    await page.fill('[data-testid="add-secret-name-input"]', 'GitHub token (agent) 2');
    await page.fill('[data-testid="add-secret-value-input"]', 'ghp_exampleexample1234');
    await page.click('[data-testid="add-secret-save-btn"]');
    await page.waitForSelector('[data-testid="add-secret-save-btn"]:disabled');
    await expect(page).toHaveScreenshot('07-add-secret-saving.png', { fullPage: false });
  });

  test('8. Add secret, save failed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s1', 'GitHub token (agent)', '2026-11-30 10:00:00')]);
    await page.evaluate(() => {
      (window as any).__PANE_SECRETS_TEST__.addError =
        "Couldn't save to your system keychain. Nothing was stored. Try again.";
    });
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="add-secret-btn"]');
    await page.waitForSelector('[data-testid="add-secret-dialog"]');
    await page.fill('[data-testid="add-secret-name-input"]', 'GitHub token (agent) 2');
    await page.fill('[data-testid="add-secret-value-input"]', 'ghp_exampleexample1234');
    await page.click('[data-testid="add-secret-save-btn"]');
    await page.waitForSelector('[data-testid="add-secret-form-error"]');
    await expect(page).toHaveScreenshot('08-add-secret-save-failed.png', { fullPage: false });
  });

  test('9. Rename a secret', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupSecretsSettings(page, [secret('s3', 'X API key', '2026-11-21 10:00:00')]);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await page.click('[data-testid="rename-secret-btn"]');
    await page.waitForSelector('[data-testid="rename-secret-dialog"]');
    await page.fill('[data-testid="rename-secret-name-input"]', 'X API key (posting)');
    await expect(page).toHaveScreenshot('09-rename-secret.png', { fullPage: false });
  });

  test('10. Many secrets, one long name', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 960 });
    await setupSecretsSettings(page, NINE_SECRETS);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await expect(page).toHaveScreenshot('10-many-secrets-long-name.png', { fullPage: false });
  });

  test('11. Narrow window', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    await setupSecretsSettings(page, THREE_SECRETS);
    await page.waitForSelector('[data-testid="secrets-list"]');
    await expect(page).toHaveScreenshot('11-narrow-window.png', { fullPage: false });
  });
});
