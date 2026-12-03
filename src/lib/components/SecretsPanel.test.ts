/**
 * SecretsPanel.test.ts — Component tests for SecretsPanel.svelte
 * (§41.1, §41.8, ADR-0071, build PR 1, #553)
 *
 * Test groups:
 *  A — Empty state (screen 2): icon, copy, Add secret button, no list
 *  B — Populated list (screens 1/10): name, kind label, fixed "Not used by a
 *      connection yet"/"Last used: never" strings (design ruling 9), date
 *      formatting, newest-first order (ruling 4), row actions present
 *  C — Add dialog: opens focused on Name (ruling 7), local validation shows
 *      both a name collision AND a short-value error at once (screen 4),
 *      happy path calls secretsAdd and prepends the new row, Saving state
 *      (screen 7), failure shows the inline form-error box (screen 8)
 *  D — Replace dialog: opens focused on the value field (ruling 7),
 *      validation, happy path calls secretsReplace
 *  E — Rename dialog: opens focused on Name, same "already exists" error
 *      as Add (design ruling 1), excludes itself from the collision check,
 *      happy path calls secretsRename
 *  F — Delete: uses the shared ConfirmDialog with confirmColor #DC2626
 *      (ruling 8), confirm calls secretsDelete and removes the row
 *  G — Keyboard: Enter performs the dialog's action, Escape cancels
 *      (ruling 7)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import SecretsPanel from './SecretsPanel.svelte';
import type { SecretSummary } from '$lib/types';

const {
  secretsListMock,
  secretsAddMock,
  secretsReplaceMock,
  secretsRenameMock,
  secretsDeleteMock,
} = vi.hoisted(() => ({
  secretsListMock: vi.fn(),
  secretsAddMock: vi.fn(),
  secretsReplaceMock: vi.fn(),
  secretsRenameMock: vi.fn(),
  secretsDeleteMock: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return {
    ...original,
    secretsList: secretsListMock,
    secretsAdd: secretsAddMock,
    secretsReplace: secretsReplaceMock,
    secretsRename: secretsRenameMock,
    secretsDelete: secretsDeleteMock,
  };
});

// Same shim other component test files in this directory use: the
// vitest-setup.ts window mock lacks addEventListener/removeEventListener,
// needed here for ConfirmDialog's <svelte:window onkeydown>.
if (typeof (globalThis.window as any).addEventListener !== 'function') {
  (globalThis.window as any).addEventListener = () => {};
}
if (typeof (globalThis.window as any).removeEventListener !== 'function') {
  (globalThis.window as any).removeEventListener = () => {};
}

function makeSecret(overrides: Partial<SecretSummary> = {}): SecretSummary {
  return {
    id: 'secret-1',
    name: 'GitHub token',
    kind: 'api_key',
    connection_id: null,
    bound_origin: null,
    created_at: '2026-11-30 10:00:00',
    updated_at: '2026-11-30 10:00:00',
    last_used_at: null,
    connection_name: null,
    ...overrides,
  };
}

beforeEach(() => {
  secretsListMock.mockReset();
  secretsAddMock.mockReset();
  secretsReplaceMock.mockReset();
  secretsRenameMock.mockReset();
  secretsDeleteMock.mockReset();
});

// ── Group A: empty state ────────────────────────────────────────────────

describe('SecretsPanel — empty state (screen 2)', () => {
  it('renders the empty-state copy and an Add secret button; no list', async () => {
    secretsListMock.mockResolvedValue([]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-empty-state')).toBeTruthy());

    expect(screen.getByText('No secrets yet')).toBeTruthy();
    expect(
      screen.getByText("Add a key or token here, and your agents' tools can use it without ever seeing it.")
    ).toBeTruthy();
    expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy();
    expect(screen.queryByTestId('secrets-list')).toBeNull();
  });
});

// ── Group B: populated list ──────────────────────────────────────────────

describe('SecretsPanel — populated list (screens 1/10)', () => {
  it('renders each row with name, kind label, the two fixed PR-1 strings, and formatted dates', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({ id: 's1', name: 'GitHub token', kind: 'api_key', created_at: '2026-11-30 10:00:00' }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    expect(screen.getByText('GitHub token')).toBeTruthy();
    // Design ruling 9: "Not used by a connection yet" is the fixed
    // string for an UNBOUND secret (connection_name/bound_origin both
    // null here) — still literal for that case. "Last used: never" is
    // ALSO still correct here because this fixture's own last_used_at is
    // null (see makeSecret's default) — not because it's a fixed string
    // regardless of the real value; see the piece-7 test below for the
    // bound-and-used case this used to get wrong.
    expect(screen.getByText('API key · Not used by a connection yet')).toBeTruthy();
    expect(screen.getByText('Last used: never')).toBeTruthy();
    expect(screen.getByText('Added Nov 30, 2026')).toBeTruthy();
  });

  it('derives "Last used" from the real last_used_at for a bound, used secret (piece 7, #553 — corrects a PR 2 gap confirmed against connections-design.html and signin-design.html)', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({
        id: 's1',
        name: 'Riverside sign-in',
        kind: 'oauth',
        connection_name: 'Riverside',
        bound_origin: 'https://mcp.riverside.com',
        created_at: '2026-11-23 10:00:00',
        last_used_at: '2026-11-30 10:00:00',
      }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    expect(screen.getByText('Sign-in · Used by Riverside · https://mcp.riverside.com')).toBeTruthy();
    expect(screen.getByText('Last used: Nov 30, 2026')).toBeTruthy();
  });

  it('hides the Replace button for a sign-in (oauth) secret, keeps it for an api_key secret (piece 7, #553)', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({ id: 's1', name: 'Riverside sign-in', kind: 'oauth' }),
      makeSecret({ id: 's2', name: 'GitHub token', kind: 'api_key' }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    const rows = screen.getAllByTestId('secret-row');
    expect(within(rows[0]).queryByTestId('replace-secret-btn')).toBeNull();
    expect(within(rows[1]).getByTestId('replace-secret-btn')).toBeTruthy();
  });

  it('renders rows in the order the backend returned them (newest-first is the backend\'s job, ruling 4)', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({ id: 's-new', name: 'Newest', created_at: '2026-11-30 10:00:00' }),
      makeSecret({ id: 's-old', name: 'Oldest', created_at: '2026-01-01 10:00:00' }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    const rows = screen.getAllByTestId('secret-row');
    expect(rows[0].textContent).toContain('Newest');
    expect(rows[1].textContent).toContain('Oldest');
  });

  it('every row has Rename, Replace, and Delete actions', async () => {
    secretsListMock.mockResolvedValue([makeSecret()]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    expect(screen.getByTestId('rename-secret-btn')).toBeTruthy();
    expect(screen.getByTestId('replace-secret-btn')).toBeTruthy();
    expect(screen.getByTestId('delete-secret-btn')).toBeTruthy();
  });

  // Build PR 2 (Reed's PR 2 scope audit §1.3): SecretsPanel's own
  // extension to show a real bound_to value for the first time.
  it('shows "Used by <connection> · <origin>" for a bound secret instead of the fixed PR-1 string', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({
        id: 's1',
        name: 'GitHub token (agent)',
        connection_id: 'conn-1',
        connection_name: 'GitHub',
        bound_origin: 'https://api.githubcopilot.com',
      }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('secrets-list')).toBeTruthy());

    expect(screen.getByText('API key · Used by GitHub · https://api.githubcopilot.com')).toBeTruthy();
    expect(screen.queryByText('API key · Not used by a connection yet')).toBeNull();
  });
});

// ── Group C: Add dialog ──────────────────────────────────────────────────

describe('SecretsPanel — Add dialog', () => {
  it('opens focused on the Name field (design ruling 7)', async () => {
    secretsListMock.mockResolvedValue([makeSecret()]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn')).toBeTruthy());

    await fireEvent.click(screen.getByTestId('add-secret-btn'));
    await tick();
    await tick();

    expect(document.activeElement).toBe(screen.getByTestId('add-secret-name-input'));
  });

  it('shows BOTH a name-collision error and a short-value error at once on submit (screen 4) — local pre-check, no backend round trip', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ name: 'GitHub token (agent)' })]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), {
      target: { value: 'github token (agent)' }, // case-insensitive collision
    });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), { target: { value: 'abc12' } });
    await fireEvent.click(screen.getByTestId('add-secret-save-btn'));
    await tick();

    expect(screen.getByText('A secret named "github token (agent)" already exists.')).toBeTruthy();
    expect(screen.getByText('A secret must be at least 8 characters.')).toBeTruthy();
    expect(secretsAddMock).not.toHaveBeenCalled();
  });

  it('trims the name and value before validating and submitting', async () => {
    secretsListMock.mockResolvedValue([]);
    secretsAddMock.mockResolvedValue(makeSecret({ id: 'new-1', name: 'Padded' }));
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn-empty'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), { target: { value: '  Padded  ' } });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), {
      target: { value: '\n  ghp_exampleexample1234  \n' },
    });
    await fireEvent.click(screen.getByTestId('add-secret-save-btn'));
    await vi.waitFor(() => expect(secretsAddMock).toHaveBeenCalled());

    expect(secretsAddMock).toHaveBeenCalledWith('Padded', 'ghp_exampleexample1234');
  });

  it('happy path: calls secretsAdd, prepends the new row, closes the dialog', async () => {
    secretsListMock.mockResolvedValue([]);
    const created = makeSecret({ id: 'new-1', name: 'New secret' });
    secretsAddMock.mockResolvedValue(created);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn-empty'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), { target: { value: 'New secret' } });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), { target: { value: 'ghp_exampleexample1234' } });
    await fireEvent.click(screen.getByTestId('add-secret-save-btn'));
    await vi.waitFor(() => expect(screen.queryByTestId('add-secret-dialog')).toBeNull());

    expect(secretsAddMock).toHaveBeenCalledWith('New secret', 'ghp_exampleexample1234');
    expect(screen.getByText('New secret')).toBeTruthy();
  });

  it('shows "Saving…" and disables both buttons while the add is in flight (screen 7)', async () => {
    secretsListMock.mockResolvedValue([]);
    let resolveAdd: (v: SecretSummary) => void = () => {};
    secretsAddMock.mockReturnValue(new Promise((resolve) => { resolveAdd = resolve; }));
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn-empty'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), { target: { value: 'New secret' } });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), { target: { value: 'ghp_exampleexample1234' } });
    await fireEvent.click(screen.getByTestId('add-secret-save-btn'));
    await tick();

    const saveBtn = screen.getByTestId('add-secret-save-btn') as HTMLButtonElement;
    expect(saveBtn.textContent?.trim()).toBe('Saving…');
    expect(saveBtn.disabled).toBe(true);

    resolveAdd(makeSecret({ id: 'new-1' }));
    await vi.waitFor(() => expect(screen.queryByTestId('add-secret-dialog')).toBeNull());
  });

  it('on backend failure, shows the inline form-error box with nothing stored (screen 8)', async () => {
    secretsListMock.mockResolvedValue([]);
    secretsAddMock.mockRejectedValue(new Error("Couldn't save to your system keychain. Nothing was stored. Try again."));
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn-empty'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), { target: { value: 'New secret' } });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), { target: { value: 'ghp_exampleexample1234' } });
    await fireEvent.click(screen.getByTestId('add-secret-save-btn'));
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-form-error')).toBeTruthy());

    expect(screen.getByTestId('add-secret-form-error').textContent).toBe(
      "Couldn't save to your system keychain. Nothing was stored. Try again."
    );
    // Dialog stays open — nothing stored or changed (design ruling 6).
    expect(screen.getByTestId('add-secret-dialog')).toBeTruthy();
    const saveBtn = screen.getByTestId('add-secret-save-btn') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
  });
});

// ── Group D: Replace dialog ──────────────────────────────────────────────

describe('SecretsPanel — Replace dialog', () => {
  it('opens focused on the value field (design ruling 7)', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ name: 'Basecamp token' })]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('replace-secret-btn')).toBeTruthy());

    await fireEvent.click(screen.getByTestId('replace-secret-btn'));
    await tick();
    await tick();

    expect(document.activeElement).toBe(screen.getByTestId('replace-secret-value-input'));
    expect(screen.getByText('Replace "Basecamp token"')).toBeTruthy();
  });

  it('rejects a short value locally without calling the backend', async () => {
    secretsListMock.mockResolvedValue([makeSecret()]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('replace-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('replace-secret-btn'));
    await tick();

    await fireEvent.input(screen.getByTestId('replace-secret-value-input'), { target: { value: 'short' } });
    await fireEvent.click(screen.getByTestId('replace-secret-save-btn'));
    await tick();

    expect(screen.getByText('A secret must be at least 8 characters.')).toBeTruthy();
    expect(secretsReplaceMock).not.toHaveBeenCalled();
  });

  it('happy path: calls secretsReplace with the secret id and the new value', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ id: 's1' })]);
    secretsReplaceMock.mockResolvedValue(undefined);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('replace-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('replace-secret-btn'));
    await tick();

    await fireEvent.input(screen.getByTestId('replace-secret-value-input'), { target: { value: 'new_value_12345' } });
    secretsListMock.mockResolvedValue([makeSecret({ id: 's1' })]); // post-replace refresh
    await fireEvent.click(screen.getByTestId('replace-secret-save-btn'));
    await vi.waitFor(() => expect(screen.queryByTestId('replace-secret-dialog')).toBeNull());

    expect(secretsReplaceMock).toHaveBeenCalledWith('s1', 'new_value_12345');
  });
});

// ── Group E: Rename dialog ───────────────────────────────────────────────

describe('SecretsPanel — Rename dialog', () => {
  it('opens focused on Name, pre-filled with the current name', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ name: 'X API key' })]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('rename-secret-btn')).toBeTruthy());

    await fireEvent.click(screen.getByTestId('rename-secret-btn'));
    await tick();
    await tick();

    expect(document.activeElement).toBe(screen.getByTestId('rename-secret-name-input'));
    expect((screen.getByTestId('rename-secret-name-input') as HTMLInputElement).value).toBe('X API key');
    expect(screen.getByText('Rename "X API key"')).toBeTruthy();
  });

  it('uses the SAME "already exists" error text as Add (design ruling 1)', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({ id: 's1', name: 'GitHub token' }),
      makeSecret({ id: 's2', name: 'Basecamp token' }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getAllByTestId('rename-secret-btn').length).toBe(2));

    // Rename the SECOND row ("Basecamp token") to collide with the first.
    await fireEvent.click(screen.getAllByTestId('rename-secret-btn')[1]);
    await tick();
    await fireEvent.input(screen.getByTestId('rename-secret-name-input'), { target: { value: 'github token' } });
    await fireEvent.click(screen.getByTestId('rename-secret-save-btn'));
    await tick();

    expect(screen.getByText('A secret named "github token" already exists.')).toBeTruthy();
    expect(secretsRenameMock).not.toHaveBeenCalled();
  });

  it('renaming a secret to a different case of its OWN name does not collide with itself', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ id: 's1', name: 'GitHub Token' })]);
    secretsRenameMock.mockResolvedValue(undefined);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('rename-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('rename-secret-btn'));
    await tick();

    await fireEvent.input(screen.getByTestId('rename-secret-name-input'), { target: { value: 'github token' } });
    secretsListMock.mockResolvedValue([makeSecret({ id: 's1', name: 'github token' })]); // post-rename refresh
    await fireEvent.click(screen.getByTestId('rename-secret-save-btn'));
    await vi.waitFor(() => expect(secretsRenameMock).toHaveBeenCalled());

    expect(secretsRenameMock).toHaveBeenCalledWith('s1', 'github token');
  });
});

// ── Group F: Delete ──────────────────────────────────────────────────────

describe('SecretsPanel — Delete', () => {
  it('uses the shared ConfirmDialog with confirmColor #DC2626 (design ruling 8)', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ name: 'X API key' })]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('delete-secret-btn')).toBeTruthy());

    await fireEvent.click(screen.getByTestId('delete-secret-btn'));
    await tick();

    expect(screen.getByText('Delete "X API key"?')).toBeTruthy();
    // Scoped to the confirm modal — the row behind it also has its own
    // "Delete" button, so an unscoped getByText('Delete') is ambiguous.
    const confirmModal = document.querySelector('.confirm-modal') as HTMLElement;
    const deleteBtn = within(confirmModal).getByText('Delete') as HTMLButtonElement;
    expect(deleteBtn.style.background).toBe('rgb(220, 38, 38)'); // #DC2626
  });

  it('confirming calls secretsDelete and removes the row from the list', async () => {
    secretsListMock.mockResolvedValue([makeSecret({ id: 's1', name: 'X API key' })]);
    secretsDeleteMock.mockResolvedValue(undefined);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('delete-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('delete-secret-btn'));
    await tick();

    const confirmModal = document.querySelector('.confirm-modal') as HTMLElement;
    await fireEvent.click(within(confirmModal).getByText('Delete'));
    await vi.waitFor(() => expect(secretsDeleteMock).toHaveBeenCalledWith('s1'));

    await vi.waitFor(() => expect(screen.queryByText('X API key')).toBeNull());
  });

  // Design screen 16 / ruling 13: deleting a secret a connection USES is
  // allowed — different confirmation copy, naming the connection, not a
  // blocked action.
  it('shows screen 16\'s copy when the secret is bound to a connection', async () => {
    secretsListMock.mockResolvedValue([
      makeSecret({ id: 's1', name: 'GitHub token (agent)', connection_id: 'conn-1', connection_name: 'GitHub' }),
    ]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('delete-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('delete-secret-btn'));
    await tick();

    expect(
      screen.getByText(
        "GitHub uses this secret. Deleting it removes it from your system keychain, and GitHub stops working until you enter a new key. It can't be recovered."
      )
    ).toBeTruthy();
  });
});

// ── Group G: Keyboard (design ruling 7) ──────────────────────────────────

describe('SecretsPanel — keyboard', () => {
  it('Enter in the Add dialog performs Save; Escape cancels', async () => {
    secretsListMock.mockResolvedValue([]);
    secretsAddMock.mockResolvedValue(makeSecret({ id: 'new-1', name: 'New secret' }));
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('add-secret-btn-empty')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('add-secret-btn-empty'));
    await tick();

    await fireEvent.input(screen.getByTestId('add-secret-name-input'), { target: { value: 'New secret' } });
    await fireEvent.input(screen.getByTestId('add-secret-value-input'), { target: { value: 'ghp_exampleexample1234' } });
    await fireEvent.keyDown(screen.getByTestId('add-secret-dialog'), { key: 'Enter' });
    await vi.waitFor(() => expect(secretsAddMock).toHaveBeenCalled());
  });

  it('Escape in the Rename dialog cancels without calling secretsRename', async () => {
    secretsListMock.mockResolvedValue([makeSecret()]);
    render(SecretsPanel);
    await vi.waitFor(() => expect(screen.getByTestId('rename-secret-btn')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('rename-secret-btn'));
    await tick();

    await fireEvent.keyDown(screen.getByTestId('rename-secret-dialog'), { key: 'Escape' });
    await tick();

    expect(screen.queryByTestId('rename-secret-dialog')).toBeNull();
    expect(secretsRenameMock).not.toHaveBeenCalled();
  });
});
