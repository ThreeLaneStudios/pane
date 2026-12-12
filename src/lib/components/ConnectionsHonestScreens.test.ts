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
import detailSource from './ConnectionDetail.svelte?raw';
import type { ConnectionSummary, ConnectionDetail as ConnectionDetailType } from '$lib/types';

const mocks = vi.hoisted(() => ({
  connectionCheckNameAndAddress: vi.fn(),
  connectionProbeAddress: vi.fn(),
  connectionOauthSignInStart: vi.fn(),
  connectionDetail: vi.fn(),
  connectionReauthOauth: vi.fn(),
  connectionCreate: vi.fn(),
  connectionTest: vi.fn(),
  connectionRebindKey: vi.fn(),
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
    tool_list_not_saved: false,
    saved_sign_in_unreadable: false,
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

// Spec v21 §41.5 (#811 PR B2, Matt's ruling 5): the three approved wordings.
const NOT_SAVED_REASON = "Linear signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is still saved. Press Test again to try once more.";
const NOT_SAVED_ADD_FLOW = "Linear is signed in, but Pane couldn't save its tool list. Press Test again.";
const SIGN_IN_UNREADABLE_REASON = "Linear signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.";

describe('add flow, last screen, a failed local save (#811 PR B2)', () => {
  it('shows the approved short line and no counters when the tool list could not be saved', async () => {
    const view = await signInThroughAddFlow(summary({ status: 'error', tool_list_unreadable: false, tool_list_not_saved: true, last_error: NOT_SAVED_REASON }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain('Linear is signed in');
    expect(dialog.textContent).toContain(NOT_SAVED_ADD_FLOW);
    expect(dialog.textContent).not.toContain('Pane found');
    expect(dialog.textContent).not.toContain('Linear is connected');
    expect(dialog.textContent).not.toContain('Reads');
    expect(dialog.textContent).not.toContain("couldn't read its tool list");
  });

  it('shows the stored reason, never "Pane found N tools", for any other error with the flag false', async () => {
    const view = await signInThroughAddFlow(summary({ status: 'error', tool_list_unreadable: false, last_error: SIGN_IN_UNREADABLE_REASON }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain(SIGN_IN_UNREADABLE_REASON);
    expect(dialog.textContent).not.toContain('Pane found');
    expect(dialog.textContent).not.toContain('Linear is connected');
    expect(dialog.textContent).not.toContain('Reads');
  });
});

describe('connection detail, a re-sign-in that fails (#811 PR B2)', () => {
  it('reloads the connection, so the banner shows the stored status and reason, not the one loaded before', async () => {
    const before = summary({ status: 'needs_reauth', last_error: null, oauth_expires_at: '2026-12-11 08:00:00' });
    const after = summary({ status: 'error', last_error: NOT_SAVED_REASON });
    mocks.connectionDetail.mockResolvedValueOnce(detailOf(before)).mockResolvedValue(detailOf(after));
    mocks.connectionReauthOauth.mockRejectedValue(new Error('Linear refused the sign-in. Nothing was saved.'));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    expect((await view.findByTestId('needs-reauth-banner')).textContent).toContain('sign-in ended on');

    await fireEvent.click(view.getByTestId('sign-in-again-btn'));

    const banner = await view.findByTestId('error-banner');
    expect(mocks.connectionDetail).toHaveBeenCalledTimes(2);
    expect(banner.textContent).toContain(NOT_SAVED_REASON);
    expect(view.queryByTestId('needs-reauth-banner')).toBeNull();
    expect(view.container.textContent).not.toContain('sign-in ended on');
  });
});

// Matt's ruling 12 on #830: the saved-sign-in reason says "Press Sign in
// again", so the error banner has a Sign in again button for that reason.
describe('connection detail, error banner, saved sign-in unreadable (#811 PR B2)', () => {
  it('shows Sign in again for the saved-sign-in reason, runs the re-sign-in, and shows its error', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', saved_sign_in_unreadable: true, last_error: SIGN_IN_UNREADABLE_REASON })));
    mocks.connectionReauthOauth.mockRejectedValue(new Error('Linear refused the sign-in. Nothing was saved.'));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    const banner = await view.findByTestId('error-banner');
    expect(banner.textContent).toContain(SIGN_IN_UNREADABLE_REASON);
    expect(view.getByTestId('test-again-btn')).toBeTruthy();

    await fireEvent.click(view.getByTestId('error-sign-in-again-btn'));

    expect(mocks.connectionReauthOauth).toHaveBeenCalledWith('c1');
    expect((await view.findByTestId('reauth-error')).textContent).toBe('Linear refused the sign-in. Nothing was saved.');
  });

  it('shows no Sign in again button for the tool-list reason', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', last_error: NOT_SAVED_REASON })));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    expect(view.queryByTestId('error-sign-in-again-btn')).toBeNull();
  });
});

// #817 items 12 and 13: the screens follow the backend's flags and never
// compare the stored text.
describe('the screens follow the flags, not the stored text (#817)', () => {
  const LEGACY_REASON = "Linear signed you in, but Pane couldn't read its saved sign-in on this computer. Press Sign in again to try once more.";

  it('shows Sign in again when the flag is true, whatever the stored text says', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', saved_sign_in_unreadable: true, last_error: 'Linear needs another look.' })));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    expect(view.getByTestId('error-sign-in-again-btn')).toBeTruthy();
  });

  it('shows no Sign in again button when the flag is false, even if the text is the saved-sign-in line', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', saved_sign_in_unreadable: false, last_error: SIGN_IN_UNREADABLE_REASON })));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    expect(view.queryByTestId('error-sign-in-again-btn')).toBeNull();
  });

  // #841: a row saved by 1.0.96 holds the old wording. The backend flags it
  // (Rust test `the_summary_flags_follow_the_stored_reason_and_not_the_screen`),
  // so the button shows because of the flag alone.
  it('shows Sign in again for a row holding the 1.0.96 text once the backend flags it', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', saved_sign_in_unreadable: true, last_error: LEGACY_REASON })));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    expect(view.getByTestId('error-sign-in-again-btn')).toBeTruthy();
  });

  it('shows no Sign in again button for the 1.0.96 text when the backend does not flag it', async () => {
    mocks.connectionDetail.mockResolvedValue(detailOf(summary({ status: 'error', saved_sign_in_unreadable: false, last_error: LEGACY_REASON })));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await view.findByTestId('error-banner');
    expect(view.queryByTestId('error-sign-in-again-btn')).toBeNull();
  });

  it('add flow: the short not-saved line follows the flag, whatever the stored text says', async () => {
    const view = await signInThroughAddFlow(summary({ status: 'error', tool_list_not_saved: true, last_error: 'Linear stored some other words.' }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain(NOT_SAVED_ADD_FLOW);
    expect(dialog.textContent).not.toContain('Linear stored some other words.');
  });

  it('add flow: with the flag false the stored reason shows, even if it is the not-saved text', async () => {
    const view = await signInThroughAddFlow(summary({ status: 'error', tool_list_not_saved: false, last_error: NOT_SAVED_REASON }));
    const dialog = view.getByTestId('add-connection-done-dialog');
    expect(dialog.textContent).toContain(NOT_SAVED_REASON);
    expect(dialog.textContent).not.toContain(NOT_SAVED_ADD_FLOW);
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

// #817: pin the four banner lines in the detail screen that say "still saved".
describe('connection detail, banner wording (#817)', () => {
  it('says "still saved" and never "kept" in the banner lines', () => {
    expect(detailSource).toContain("Agents can't use {detail.summary.name} until you add it again. Your tool choices are still saved.");
    expect(detailSource.match(/Agents can't use it until a test succeeds\. Your key and tool choices are still saved\./g)?.length).toBe(3);
    expect(detailSource).toContain("The service didn't answer the last time Pane tried. Agents can't use it until a test succeeds. Your key and tool choices are still saved.");
    expect(detailSource).not.toMatch(/(is|are) kept/);
  });
});

// #817 PR 3 (items 10 and 11): API-key and keyless connections show the
// approved plain lines (Matt's Q2 and Q3), never internal text.
const KEY_NOT_SAVED_REASON = "Pane couldn't save Linear's tool list on this computer. Your key is still saved. Press Test again to try once more.";
const CREATE_NOT_SAVED = "Pane couldn't save Linear on this computer. Nothing was saved. Try again.";

describe('API-key connections, a failed local save (#817)', () => {
  it('reloads after a Test that fails, so the banner shows the stored status and reason', async () => {
    const before = summary({ auth_type: 'api_key', oauth_signed_in_at: null });
    const after = summary({ auth_type: 'api_key', oauth_signed_in_at: null, status: 'error', last_error: KEY_NOT_SAVED_REASON });
    mocks.connectionDetail.mockResolvedValueOnce(detailOf(before)).mockResolvedValue(detailOf(after));
    mocks.connectionTest.mockRejectedValue(new Error('Linear could not be shown.'));
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });

    await fireEvent.click(await view.findByTestId('test-btn'));

    const banner = await view.findByTestId('error-banner');
    expect(mocks.connectionDetail).toHaveBeenCalledTimes(2);
    expect(banner.textContent).toContain(KEY_NOT_SAVED_REASON);
  });

  it('closes the Re-enter key dialog and shows the stored reason when the new key is saved but the tool list is not', async () => {
    const before = summary({ auth_type: 'api_key', oauth_signed_in_at: null, status: 'needs_reauth' });
    const after = summary({ auth_type: 'api_key', oauth_signed_in_at: null, status: 'error', last_error: KEY_NOT_SAVED_REASON });
    mocks.connectionDetail.mockResolvedValueOnce(detailOf(before)).mockResolvedValue(detailOf(after));
    mocks.connectionRebindKey.mockResolvedValue(after);
    const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
    await fireEvent.click(await view.findByTestId('reenter-key-btn'));
    await fireEvent.input(view.getByTestId('reenter-key-input'), { target: { value: 'lin_api_new_key_456' } });

    await fireEvent.click(view.getByTestId('reenter-key-save-btn'));

    expect((await view.findByTestId('error-banner')).textContent).toContain(KEY_NOT_SAVED_REASON);
    expect(view.queryByTestId('reenter-key-dialog')).toBeNull();
  });

  it('shows the create line on the key step when a create saves nothing', async () => {
    mocks.connectionCheckNameAndAddress.mockResolvedValue(undefined);
    mocks.connectionProbeAddress.mockResolvedValue('ApiKeyRequired');
    mocks.connectionCreate.mockRejectedValue(CREATE_NOT_SAVED);
    const view = render(AddConnectionFlow, { props: { existingNames: [], unboundSecrets: [], onDone: vi.fn(), onCancel: vi.fn() } });
    await fireEvent.input(view.getByTestId('add-connection-name-input'), { target: { value: 'Linear' } });
    await fireEvent.input(view.getByTestId('add-connection-address-input'), { target: { value: 'https://mcp.linear.app/mcp' } });
    await fireEvent.click(view.getByTestId('add-connection-continue-btn'));
    await fireEvent.input(await view.findByTestId('add-connection-key-input'), { target: { value: 'lin_api_exampleexample' } });

    await fireEvent.click(view.getByTestId('add-connection-save-btn'));

    expect((await view.findByTestId('add-connection-key-error')).textContent).toBe(CREATE_NOT_SAVED);
  });
});
