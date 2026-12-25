/**
 * ConnectionDetail.serviceLabel.test.ts (#1220)
 *
 * A tool's row says what the service says about it, only when Pane knows it
 * and it differs from the label in use.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionDetail as ConnectionDetailType, ConnectionToolRow } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionDetail: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return { ...original, ...mocks };
});

async function rowFor(label: string, serviceLabel: string | null | undefined): Promise<HTMLElement> {
  const tool: ConnectionToolRow = {
    remote_name: 'tidy_shelf', pane_name: 'acme__tidy_shelf', description: 'Tidies one shelf',
    label, label_source: 'user', service_label: serviceLabel, enabled: true, changed: false,
  };
  mocks.connectionDetail.mockResolvedValue({
    summary: {
      id: 'c1', name: 'Acme', slug: 'acme', url: 'https://mcp.acme.example', origin: 'https://mcp.acme.example',
      auth_type: 'none', enabled: true, status: 'connected', last_error: null, created_at: '2026-12-11 10:00:00',
      last_used_at: null, secret_name: null, tool_count: 1, changed_tool_count: 0, tool_list_unreadable: false,
      jobs_may_act: false,
    },
    tools: [tool],
    recent_activity: [],
  } as unknown as ConnectionDetailType);
  const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
  const list = await view.findByTestId('tools-list');
  return list.querySelector('.tool-row') as HTMLElement;
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe('ConnectionDetail, "Service says" (#1220)', () => {
  it.each([
    ['acts', 'deletes', 'Service says: Deletes'],
    ['reads', 'acts', 'Service says: Acts'],
    ['deletes', 'reads', 'Service says: Reads'],
  ])('a %s tool the service calls %s shows "%s"', async (label, serviceLabel, line) => {
    const row = await rowFor(label, serviceLabel);
    expect(row.querySelector('[data-testid="tool-service-label"]')?.textContent?.trim()).toBe(line);
  });

  it.each([
    ['the same as the label', 'deletes'],
    ['not known', null],
    ['missing', undefined],
    ['not a label', 'sometimes'],
  ])('shows no line when what the service says is %s', async (_what, serviceLabel) => {
    const row = await rowFor('deletes', serviceLabel);
    expect(row.textContent).toContain('tidy_shelf');
    expect(row.textContent).not.toContain('Service says');
  });
});
