/**
 * ConnectionDetail.onePress.test.ts (#938, Part 2): one press of Test sends
 * one `connection_test` command. The real component and the real api layer
 * run; only the Tauri `invoke` is mocked, and the calls are counted by
 * command name.
 *
 * Measured on main before this file was added: one press counts 1. So this
 * is a regression guard, not a red test. Kitteh's scope for #938 says to ask
 * for a timed log of a production build if the count is 1, and to make no fix.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
  emit: vi.fn().mockResolvedValue(undefined),
}));

const SUMMARY = {
  id: 'c1', name: 'Linear', slug: 'linear', url: 'https://mcp.linear.app/mcp', origin: 'https://mcp.linear.app',
  auth_type: 'oauth', enabled: true, status: 'connected', last_error: null, created_at: '2026-12-07 10:00:00',
  last_used_at: null, secret_name: null, tool_count: 0, changed_tool_count: 0,
  oauth_signed_in_at: '2026-12-07 10:00:00', oauth_expires_at: null, oauth_has_refresh_token: false, tool_list_unreadable: false, jobs_may_act: false,
};
const count = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd).length;

beforeEach(() => {
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === 'connection_detail') return { summary: SUMMARY, tools: [], recent_activity: [] };
    if (cmd === 'connection_test') return SUMMARY;
    return null;
  });
});

describe('ConnectionDetail: one press of Test (#938)', () => {
  it('sends connection_test once for one press of the header Test button', async () => {
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const btn = await view.findByTestId('test-btn');
    await fireEvent.click(btn);
    await vi.waitFor(() => expect(count('connection_test')).toBeGreaterThan(0));
    await vi.waitFor(() => expect(view.getByTestId('test-btn').textContent).toBe('Test'));
    expect(count('connection_test')).toBe(1);
  });
});
