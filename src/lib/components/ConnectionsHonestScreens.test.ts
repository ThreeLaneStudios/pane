/**
 * ConnectionsHonestScreens.test.ts (#719, PR B of the SSE fix)
 *
 * Sign-in worked but the tool list could not be read: the add flow's last
 * screen and the Test banner must say so, not "found 0 tools" and not
 * "couldn't reach".
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import AddConnectionFlow from './AddConnectionFlow.svelte';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionSummary, ConnectionDetail as ConnectionDetailType } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionCheckNameAndAddress: vi.fn(),
  connectionProbeAddress: vi.fn(),
  connectionOauthSignInStart: vi.fn(),
  connectionDetail: vi.fn(),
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
    oauth_expires_at: null,
    tool_list_unreadable: false,
    jobs_may_act: false,
    ...overrides,
  };
}

function detailOf(s: ConnectionSummary): ConnectionDetailType {
  return { summary: s, tools: [], recent_activity: [] } as unknown as ConnectionDetailType;
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
});

async function signInThroughAddFlow(signed: ConnectionSummary, tools: Array<{ label: string }> = []) {
  mocks.connectionCheckNameAndAddress.mockResolvedValue(undefined);
  mocks.connectionProbeAddress.mockResolvedValue('OAuthRequired');
  mocks.connectionOauthSignInStart.mockResolvedValue({ kind: 'Signed', connection: signed });
  mocks.connectionDetail.mockResolvedValue({ ...detailOf(signed), tools });
  const view = render(AddConnectionFlow, { props: { existingNames: [], unboundSecrets: [], onDone: vi.fn(), onCancel: vi.fn() } });
  await fireEvent.input(view.getByTestId('add-connection-name-input'), { target: { value: 'Linear' } });
  await fireEvent.input(view.getByTestId('add-connection-address-input'), { target: { value: 'https://mcp.linear.app/mcp' } });
  await fireEvent.click(view.getByTestId('add-connection-continue-btn'));
  await fireEvent.click(await view.findByTestId('add-connection-oauth-start-btn'));
  await view.findByTestId('add-connection-done-dialog');
  return view;
}

describe('add flow, last screen', () => {
  it('says the tool list could not be read, and shows no counters, when sign-in worked but reading failed', async () => {
    const view = await signInThroughAddFlow(summary({ status: 'error', tool_list_unreadable: true, last_error: "Pane reached Linear but couldn't read its tool list." }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain("Linear is signed in, but Pane couldn't read its tool list. Press Review tools, then Test again.");
    expect(dialog.textContent).not.toContain('Press Test to try again');
    expect(dialog.textContent).not.toContain('Pane found');
    expect(dialog.textContent).not.toContain('Reads');
    expect(dialog.textContent).not.toContain('Acts');
    expect(dialog.textContent).not.toContain('Deletes');
    expect(dialog.textContent).not.toContain('All 0 are on');
  });

  it('keeps the existing success wording and counters for a real success', async () => {
    const view = await signInThroughAddFlow(summary({ tool_count: 2 }), [{ label: 'reads' }, { label: 'acts' }]);
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain("You're signed in. Pane found");
    expect(dialog.textContent).toContain("You're signed in. Pane found 2 tools.");
    expect(dialog.textContent).toContain('Reads');
  });

  it('keeps "Pane found 0 tools" for a real zero-tool success', async () => {
    const view = await signInThroughAddFlow(summary({ tool_count: 0 }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain("You're signed in. Pane found 0 tools.");
    expect(dialog.textContent).not.toContain("couldn't read its tool list");
  });
});

describe('connection detail, Test banner', () => {
  async function renderDetail(s: ConnectionSummary) {
    mocks.connectionDetail.mockResolvedValue(detailOf(s));
    const view = render(ConnectionDetail, { props: { connectionId: s.id, onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    return view;
  }

  it('says Pane reached the service but could not read its tool list', async () => {
    const view = await renderDetail(summary({ status: 'error', tool_list_unreadable: true, last_error: "Pane reached Linear but couldn't read its tool list." }));
    const banner = view.getByTestId('error-banner');
    expect(banner.textContent).toContain("Pane reached Linear but couldn't read its tool list.");
    expect(banner.textContent).not.toContain("couldn't reach");
    expect(banner.textContent).not.toContain("didn't answer");
  });

  // Spec v20 §41.5 (#811, Matt's ruling 5): a stored reason is shown, not
  // replaced by the banner's own "couldn't reach" guess.
  it('shows the stored reason for a real unreachable failure', async () => {
    const view = await renderDetail(summary({ status: 'error', tool_list_unreadable: false, last_error: "Pane couldn't reach this address." }));
    const banner = view.getByTestId('error-banner');
    expect(banner.textContent).toContain("Pane couldn't reach this address.");
    expect(banner.textContent).not.toContain("The service didn't answer the last time Pane tried.");
  });

  it('shows the refused-after-sign-in reason word for word (#811)', async () => {
    const refused = "Linear signed you in, but then refused Pane's first request. Some services need an account owner or administrator to approve a new app before it can connect. Ask the owner, then try again.";
    const view = await renderDetail(summary({ status: 'error', tool_list_unreadable: false, last_error: refused }));
    const banner = view.getByTestId('error-banner');
    expect(banner.textContent).toContain(refused);
    expect(banner.textContent).not.toContain("Pane couldn't reach Linear");
    expect(banner.textContent).not.toContain("didn't answer");
  });

  it('keeps the "couldn\'t reach" wording when no reason is stored', async () => {
    const view = await renderDetail(summary({ status: 'error', tool_list_unreadable: false, last_error: null }));
    const banner = view.getByTestId('error-banner');
    expect(banner.textContent).toContain("Pane couldn't reach Linear");
    expect(banner.textContent).toContain("The service didn't answer the last time Pane tried.");
  });

  it('keeps the "couldn\'t reach" wording when the stored reason is blank', async () => {
    const view = await renderDetail(summary({ status: 'error', tool_list_unreadable: false, last_error: '   ' }));
    const banner = view.getByTestId('error-banner');
    expect(banner.textContent).toContain("Pane couldn't reach Linear");
    expect(banner.textContent).toContain("The service didn't answer the last time Pane tried.");
  });
});

describe('connection detail, Tools help text', () => {
  it('says Deletes can remove or overwrite things, and that some services mark every change this way', async () => {
    const s = summary();
    mocks.connectionDetail.mockResolvedValue(detailOf(s));
    const view = render(ConnectionDetail, { props: { connectionId: s.id, onBack: vi.fn() } });
    const help = await view.findByText(/What agents may do here/);
    expect(help.textContent).toContain('remove or overwrite things');
    expect(help.textContent).toContain('some services mark every change this way');
    expect(help.textContent).not.toContain('Deletes remove things.');
  });
});
