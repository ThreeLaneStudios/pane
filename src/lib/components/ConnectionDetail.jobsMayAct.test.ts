/**
 * ConnectionDetail.jobsMayAct.test.ts (#553, build PR 4b)
 *
 * The "Background jobs may act here" switch on the connection screen
 * (spec 41.8; design consent-design.html frames 1a and 1b). Off by default,
 * directly under "Agents can use this connection", with the approved line.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionSummary, ConnectionDetail as ConnectionDetailType } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionDetail: vi.fn(),
  connectionSetJobsMayAct: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return { ...original, ...mocks };
});

function summary(overrides: Partial<ConnectionSummary> = {}): ConnectionSummary {
  return {
    id: 'c1',
    name: 'Linear',
    slug: 'linear',
    url: 'https://mcp.linear.app/mcp',
    origin: 'https://mcp.linear.app',
    auth_type: 'oauth',
    enabled: true,
    status: 'connected',
    last_error: null,
    created_at: '2026-12-07 10:00:00',
    last_used_at: null,
    secret_name: null,
    tool_count: 0,
    changed_tool_count: 0,
    oauth_signed_in_at: '2026-12-07 10:00:00',
    oauth_expires_at: null, oauth_has_refresh_token: false,
    tool_list_unreadable: false,
    jobs_may_act: false,
    ...overrides,
  } as ConnectionSummary;
}

function detailOf(s: ConnectionSummary): ConnectionDetailType {
  return { summary: s, tools: [], recent_activity: [] } as unknown as ConnectionDetailType;
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
});

async function renderDetail(s: ConnectionSummary) {
  mocks.connectionDetail.mockResolvedValue(detailOf(s));
  const view = render(ConnectionDetail, { props: { connectionId: s.id, onBack: vi.fn() } });
  await view.findByTestId('connection-jobs-switch');
  return view;
}

describe('ConnectionDetail, Background jobs may act here switch', () => {
  it('renders off by default, with the approved title and the approved line naming the connection', async () => {
    const view = await renderDetail(summary());
    const sw = view.getByTestId('connection-jobs-switch');
    expect(sw.getAttribute('role')).toBe('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-label')).toBe('Background jobs may act here');
    const row = sw.closest('.enabled-row') as HTMLElement;
    expect(row.textContent).toContain('Background jobs may act here');
    expect(row.textContent).toContain(
      'Off by default. When on, scheduled and other background jobs can make changes on Linear. Background jobs can never use tools labelled Deletes.',
    );
  });

  it('uses the connection\'s own name in the line', async () => {
    const view = await renderDetail(summary({ name: 'Notion' }));
    const row = view.getByTestId('connection-jobs-switch').closest('.enabled-row') as HTMLElement;
    expect(row.textContent).toContain('can make changes on Notion. Background jobs can never use tools labelled Deletes.');
  });

  it('sits directly under "Agents can use this connection", in the same row style', async () => {
    const view = await renderDetail(summary());
    const first = view.getByTestId('connection-enabled-switch').closest('.enabled-row') as HTMLElement;
    const second = view.getByTestId('connection-jobs-switch').closest('.enabled-row') as HTMLElement;
    expect(first.nextElementSibling).toBe(second);
  });

  it('shows on when the connection has it on', async () => {
    const view = await renderDetail(summary({ jobs_may_act: true }));
    expect(view.getByTestId('connection-jobs-switch').getAttribute('aria-checked')).toBe('true');
  });

  it('click calls the command with the connection id and true, then shows the new state', async () => {
    const s = summary();
    const view = await renderDetail(s);
    mocks.connectionSetJobsMayAct.mockResolvedValue(undefined);
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ jobs_may_act: true })));
    await fireEvent.click(view.getByTestId('connection-jobs-switch'));
    expect(mocks.connectionSetJobsMayAct).toHaveBeenCalledWith('c1', true);
    await vi.waitFor(() => expect(view.getByTestId('connection-jobs-switch').getAttribute('aria-checked')).toBe('true'));
  });

  it('click on an on switch turns it off', async () => {
    const view = await renderDetail(summary({ jobs_may_act: true }));
    mocks.connectionSetJobsMayAct.mockResolvedValue(undefined);
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ jobs_may_act: false })));
    await fireEvent.click(view.getByTestId('connection-jobs-switch'));
    expect(mocks.connectionSetJobsMayAct).toHaveBeenCalledWith('c1', false);
    await vi.waitFor(() => expect(view.getByTestId('connection-jobs-switch').getAttribute('aria-checked')).toBe('false'));
  });

  it('a failed call shows an inline error and leaves the switch off', async () => {
    const view = await renderDetail(summary());
    mocks.connectionSetJobsMayAct.mockRejectedValue('connection_set_jobs_may_act: connection not found');
    await fireEvent.click(view.getByTestId('connection-jobs-switch'));
    const err = await view.findByTestId('connection-jobs-error');
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain("Couldn't change this setting");
    expect(view.getByTestId('connection-jobs-switch').getAttribute('aria-checked')).toBe('false');
  });

  it("Pane's own words never name a specific agent", async () => {
    const view = await renderDetail(summary());
    const row = view.getByTestId('connection-jobs-switch').closest('.enabled-row') as HTMLElement;
    expect(row.textContent).not.toMatch(/claude|openai|gpt|gemini|ollama|openclaw/i);
  });
});
