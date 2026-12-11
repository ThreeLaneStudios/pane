/**
 * ConnectionDetail.toolNames.test.ts (#811 PR B1, Kitteh's audit of #827, finding 2)
 *
 * Spec 41.8 v21 and Matt's ruling 2: Settings shows a tool by its own plain
 * name (`remote_name`). Only the agent uses the prefixed `pane_name`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionSummary, ConnectionDetail as ConnectionDetailType, ConnectionToolRow } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionDetail: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return { ...original, ...mocks };
});

function summary(): ConnectionSummary {
  return {
    id: 'c1',
    name: 'Basecamp',
    slug: 'basecamp',
    url: 'https://mcp.basecamp.com/mcp',
    origin: 'https://mcp.basecamp.com',
    auth_type: 'oauth',
    enabled: true,
    status: 'connected',
    last_error: null,
    created_at: '2026-12-11 10:00:00',
    last_used_at: null,
    secret_name: null,
    tool_count: 1,
    changed_tool_count: 0,
    oauth_signed_in_at: '2026-12-11 10:00:00',
    oauth_expires_at: null,
    tool_list_unreadable: false,
    jobs_may_act: false,
  } as ConnectionSummary;
}

function tool(): ConnectionToolRow {
  return {
    remote_name: 'list_projects',
    pane_name: 'basecamp__list_projects',
    description: 'Lists your projects',
    label: 'reads',
    label_source: 'service',
    enabled: true,
    changed: false,
  };
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe('ConnectionDetail, tool names (41.8 v21, Matt ruling 2, #811)', () => {
  it("shows the tool's own name in the row and the switch, never the name the agent uses", async () => {
    mocks.connectionDetail.mockResolvedValue({
      summary: summary(),
      tools: [tool()],
      recent_activity: [],
    } as unknown as ConnectionDetailType);
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const list = await view.findByTestId('tools-list');

    const name = list.querySelector('.tool-name') as HTMLElement;
    expect(name.textContent?.trim()).toBe('list_projects');
    expect(list.textContent).not.toContain('basecamp__list_projects');
    expect(view.getByTestId('tool-enabled-switch').getAttribute('aria-label')).toBe(
      'Allow agents to use list_projects',
    );
  });
});
