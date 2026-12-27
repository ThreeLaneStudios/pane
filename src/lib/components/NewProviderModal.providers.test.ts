/**
 * #1305: the provider list and key links live in `$lib/utils/providers`, which
 * the modal shares with the Connect screen. The module is replaced here with
 * made-up entries, so these tests fail if the modal holds a copy of its own.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte/svelte5';
import NewProviderModal from './NewProviderModal.svelte';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

vi.mock('$lib/utils/providers', () => ({
  PROVIDER_ROWS: [{ id: 'anthropic', logo: 'ZZ', name: 'Shared Name', desc: 'Shared description.' }],
  API_PROVIDER_META: {
    anthropic: {
      hasApiKey: true,
      apiKeyHint: 'Shared key link',
      baseUrlDefault: 'https://shared.example/v1',
      hasBaseUrl: true,
    },
  },
}));

// As in NewProviderModal.test.ts: the vitest-setup window mock has no
// addEventListener, which <svelte:window onkeydown> needs.
if (typeof (globalThis.window as any).addEventListener !== 'function') {
  (globalThis.window as any).addEventListener = () => {};
}
if (typeof (globalThis.window as any).removeEventListener !== 'function') {
  (globalThis.window as any).removeEventListener = () => {};
}

describe('NewProviderModal reads the shared provider module (#1305)', () => {
  it('lists the rows from the module', () => {
    render(NewProviderModal, { props: { onClose: vi.fn() } });

    const rows = screen.getAllByRole('radio');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Shared Name');
    expect(rows[0].textContent).toContain('Shared description.');
  });

  it('takes the key link and default address from the module', async () => {
    render(NewProviderModal, { props: { onClose: vi.fn() } });

    await fireEvent.click(screen.getByRole('radio'));
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(screen.getByText('Shared key link')).toBeTruthy();
    expect(screen.getByLabelText('Base URL').getAttribute('placeholder')).toBe('https://shared.example/v1');
  });
});
