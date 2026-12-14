/**
 * ConnectionDetail.changedLink.test.ts (#838)
 *
 * The "tools changed" banner must lead to the changed tools: a "Show changed
 * tools" link turns on the Changed filter, clears the search, shows every
 * matching row, and scrolls the list into view. Mark as reviewed returns the
 * filter to All.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionSummary, ConnectionDetail as ConnectionDetailType, ConnectionToolRow } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionDetail: vi.fn(),
  connectionMarkToolsReviewed: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return { ...original, ...mocks };
});

function summary(changed: number): ConnectionSummary {
  return {
    id: 'c1', name: 'Basecamp', slug: 'basecamp', url: 'https://mcp.basecamp.com/mcp',
    origin: 'https://mcp.basecamp.com', auth_type: 'oauth', enabled: true, status: 'connected',
    last_error: null, created_at: '2026-12-11 10:00:00', last_used_at: null, secret_name: null,
    tool_count: 10, changed_tool_count: changed, oauth_signed_in_at: '2026-12-11 10:00:00',
    oauth_expires_at: null, oauth_has_refresh_token: false, tool_list_unreadable: false, jobs_may_act: false,
  } as ConnectionSummary;
}

// Ten tools; the two changed ones sit at the END so they are outside the
// first six rows the list shows by default.
function tools(changedFlags: boolean): ConnectionToolRow[] {
  return Array.from({ length: 10 }, (_, i) => ({
    remote_name: `tool_${i}`, pane_name: `basecamp__tool_${i}`, description: `Tool ${i}`,
    label: 'reads', label_source: 'service', enabled: true, changed: changedFlags && i >= 8,
  })) as ConnectionToolRow[];
}

function detail(changed: number): ConnectionDetailType {
  return { summary: summary(changed), tools: tools(changed > 0), recent_activity: [] } as unknown as ConnectionDetailType;
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  scrollIntoView.mockReset();
  // jsdom has no scrollIntoView.
  (Element.prototype as any).scrollIntoView = scrollIntoView;
});

describe('ConnectionDetail, Show changed tools link (#838)', () => {
  it('opens the Changed filter and lists exactly the changed tools', async () => {
    mocks.connectionDetail.mockResolvedValue(detail(2));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const banner = await view.findByTestId('tools-changed-banner');
    expect(banner.textContent).toContain('2 tools changed since you connected.');
    expect(banner.textContent).not.toContain('marked below');

    // Before the click the Changed filter is off and only the first six rows show.
    expect(view.getByTestId('tool-quick-filter-changed').getAttribute('aria-pressed')).toBe('false');
    expect(view.getByTestId('tools-list').querySelectorAll('.tool-row').length).toBe(6);

    await fireEvent.input(view.getByTestId('tool-filter-input'), { target: { value: 'zzz' } });
    await fireEvent.click(view.getByTestId('show-changed-tools-btn'));

    await vi.waitFor(() =>
      expect(view.getByTestId('tool-quick-filter-changed').getAttribute('aria-pressed')).toBe('true'),
    );
    const rows = Array.from(view.getByTestId('tools-list').querySelectorAll('.tool-name')).map((n) =>
      n.textContent?.trim().split(/\s/)[0],
    );
    expect(rows).toEqual(['tool_8', 'tool_9']);
    expect((view.getByTestId('tool-filter-input') as HTMLInputElement).value).toBe('');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('uses the singular for one changed tool', async () => {
    mocks.connectionDetail.mockResolvedValue(detail(1));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const banner = await view.findByTestId('tools-changed-banner');
    expect(banner.textContent).toContain('1 tool changed since you connected.');
  });

  it('Mark as reviewed returns the filter to All', async () => {
    mocks.connectionDetail.mockResolvedValueOnce(detail(2)).mockResolvedValue(detail(0));
    mocks.connectionMarkToolsReviewed.mockResolvedValue(undefined);
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('tools-changed-banner');
    await fireEvent.click(view.getByTestId('show-changed-tools-btn'));
    await vi.waitFor(() =>
      expect(view.getByTestId('tool-quick-filter-changed').getAttribute('aria-pressed')).toBe('true'),
    );

    await fireEvent.click(view.getByTestId('mark-reviewed-btn'));

    await vi.waitFor(() => expect(view.queryByTestId('tools-changed-banner')).toBeNull());
    expect(view.getByTestId('tool-quick-filter-all').getAttribute('aria-pressed')).toBe('true');
    expect(view.getByTestId('tools-list').querySelectorAll('.tool-row').length).toBeGreaterThan(0);
  });
});
