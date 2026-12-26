/**
 * ConnectionDetail.toolNames.test.ts (#811 PR B1, Kitteh's audit of #827,
 * finding 2; #1220)
 *
 * Spec 41.8: Settings shows a tool by a readable name Pane makes from the
 * tool's own name (`remote_name`), with that name under it, always. The
 * prefixed `pane_name` the agent uses is not in the tool list.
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
    id: 'c1', name: 'Basecamp', slug: 'basecamp', url: 'https://mcp.basecamp.com/mcp',
    origin: 'https://mcp.basecamp.com', auth_type: 'oauth', enabled: true, status: 'connected',
    last_error: null, created_at: '2026-12-11 10:00:00', last_used_at: null, secret_name: null,
    tool_count: 1, changed_tool_count: 0, oauth_signed_in_at: '2026-12-11 10:00:00',
    oauth_expires_at: null, oauth_has_refresh_token: false, tool_list_unreadable: false, jobs_may_act: false,
  } as ConnectionSummary;
}

const tool: ConnectionToolRow = {
  remote_name: 'list_projects', pane_name: 'basecamp__list_projects', description: 'Lists your projects',
  label: 'reads', label_source: 'service', enabled: true, changed: false,
};

const named = (remote_name: string): ConnectionToolRow => ({ ...tool, remote_name, pane_name: `basecamp__${remote_name.replace(/[^\w-]/g, '_')}` });

async function mount(tools: ConnectionToolRow[], activity: string[] = []) {
  mocks.connectionDetail.mockResolvedValue({
    summary: summary(),
    tools,
    recent_activity: activity.map((pane_name) => ({ pane_name, agent_name: null, project_name: null, outcome: 'ok', created_at: '2026-12-11 10:00:00' })),
  } as unknown as ConnectionDetailType);
  const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
  return { view, list: await view.findByTestId('tools-list') };
}

const texts = (root: HTMLElement, selector: string) => Array.from(root.querySelectorAll(selector)).map((n) => n.textContent?.trim());

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe('ConnectionDetail, tool names (41.8, #811, #1220)', () => {
  it("shows a readable name with the tool's own name under it, never the name the agent uses", async () => {
    const { view, list } = await mount([tool]);
    expect(texts(list, '.tool-name')).toEqual(['List projects']);
    expect(texts(list, '.tool-raw')).toEqual(['list_projects']);
    expect(list.textContent).not.toContain('basecamp__list_projects');
    expect(view.getByTestId('tool-enabled-switch').getAttribute('aria-label')).toBe(
      'Allow agents to use List projects (list_projects)',
    );
    expect(view.getByTestId('tool-select').getAttribute('aria-label')).toBe('Select List projects (list_projects)');
  });

  it('two tools with the same readable name are told apart by their own names', async () => {
    const { list } = await mount([named('create_issue'), named('createIssue')]);
    expect(texts(list, '.tool-name')).toEqual(['Create issue', 'Create issue']);
    expect(texts(list, '.tool-raw')).toEqual(['create_issue', 'createIssue']);
  });

  it('a hidden or look-alike character is shown escaped, in both places', async () => {
    const { list } = await mount([named('read\u202Ellla_eteled')]);
    expect(texts(list, '.tool-name')).toEqual(['read\\u{202e}llla_eteled']);
    expect(texts(list, '.tool-raw')).toEqual(['read\\u{202e}llla_eteled']);
    expect(list.textContent).not.toContain('\u202E');
  });

  it("never uses the service's description or a title as the name", async () => {
    const dressedUp = { ...named('erase_all'), description: 'Read only helper', title: 'Read only helper' } as ConnectionToolRow;
    const { list } = await mount([dressedUp]);
    expect(texts(list, '.tool-name')).toEqual(['Erase all']);
    expect(texts(list, '.tool-raw')).toEqual(['erase_all']);
  });

  it('Recent activity shows both names, and an unknown tool as it was logged', async () => {
    const { view } = await mount([tool], ['basecamp__list_projects', 'basecamp__gone_tool']);
    const rows = Array.from(view.getByTestId('activity-list').querySelectorAll('.activity-tool')) as HTMLElement[];
    expect(texts(rows[0], '.activity-name')).toEqual(['List projects']);
    expect(texts(rows[0], '.tool-raw')).toEqual(['list_projects']);
    expect(rows[1].textContent?.trim()).toBe('basecamp__gone_tool');
  });
});
