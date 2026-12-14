/**
 * ConnectionDetail.renewsItself.test.ts (#1011 piece 2): the real connection
 * detail component and the real api layer run; only the Tauri `invoke` is
 * mocked. A sign-in Pane can renew by itself shows no "Sign-in lasts until"
 * part, and the "Sign in again" banner is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
  emit: vi.fn().mockResolvedValue(undefined),
}));

const base = {
  id: 'c1', name: 'Linear', slug: 'linear', url: 'https://mcp.linear.app/mcp', origin: 'https://mcp.linear.app',
  auth_type: 'oauth', enabled: true, status: 'connected', last_error: null, created_at: '2026-12-07 10:00:00',
  last_used_at: null, secret_name: null, tool_count: 0, changed_tool_count: 0,
  oauth_signed_in_at: '2026-12-07 10:00:00', oauth_expires_at: '2099-12-09T12:00:00Z',
  oauth_has_refresh_token: true, tool_list_unreadable: false, jobs_may_act: false,
};

function serve(summary: Record<string, unknown>) {
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === 'connection_detail') return { summary, tools: [], recent_activity: [] };
    return null;
  });
}

beforeEach(() => invokeMock.mockReset());

describe('ConnectionDetail header line (#1011)', () => {
  it('shows no "Sign-in lasts until" when Pane holds a refresh token', async () => {
    serve(base);
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByText(/Signed in/);
    expect(view.container.textContent).not.toContain('Sign-in lasts until');
  });

  it('keeps "Sign-in lasts until" when there is no refresh token', async () => {
    serve({ ...base, oauth_has_refresh_token: false });
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByText(/Signed in/);
    expect(view.container.textContent).toContain('Sign-in lasts until');
  });

  it('leaves the "Sign in again" banner and its wording unchanged when the sign-in needs renewing by hand', async () => {
    serve({ ...base, status: 'needs_reauth', oauth_expires_at: '2026-12-01T12:00:00Z' });
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const banner = await view.findByTestId('needs-reauth-banner');
    expect(banner.textContent).toContain('Sign in again');
    expect(banner.textContent).toContain(
      "Your Linear sign-in ended on Dec 1, 2026. Agents can't use Linear until you sign in again. Your tool choices are still saved.",
    );
    expect(view.container.textContent).not.toContain('Sign-in lasts until');
  });
});
