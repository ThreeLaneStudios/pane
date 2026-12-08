/**
 * #756 A1: a screen that throws while drawing must show a plain fallback
 * with a Reload button, not a blank white window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/svelte/svelte5';
import { createRawSnippet } from 'svelte';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@tauri-apps/plugin-process', () => ({ exit: vi.fn() }));

import Layout from './+layout.svelte';

function throwingChild(message: string) {
  return createRawSnippet(() => ({
    render: () => {
      throw new Error(message);
    },
  }));
}

function okChild() {
  return createRawSnippet(() => ({
    render: () => `<div data-testid="real-app">App Content</div>`,
  }));
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) =>
    cmd === 'get_startup_status' ? { phase: 'ready', message: null } : null,
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('+layout error boundary', () => {
  it('renders the app normally when nothing throws', async () => {
    render(Layout, { props: { children: okChild() } });
    await screen.findByTestId('real-app');
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('shows the fallback and a Reload button when a screen throws while drawing', async () => {
    render(Layout, { props: { children: throwingChild('boom: draw failed') } });

    await screen.findByText('Something went wrong');
    expect(screen.getByText('Pane could not draw this screen.')).toBeTruthy();
    const reload = screen.getByRole('button', { name: 'Reload' });
    expect(reload).toBeTruthy();
    // Only one button: no Reset in this PR.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    // The error message is shown so a user can report it.
    expect(screen.getByText('boom: draw failed')).toBeTruthy();
  });

  it('Reload reloads the window', async () => {
    const reloadSpy = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload: reloadSpy },
    });
    try {
      render(Layout, { props: { children: throwingChild('x') } });
      const reload = await screen.findByRole('button', { name: 'Reload' });
      reload.click();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('never shows a stack or file paths, only the message', async () => {
    const err = new Error('short message');
    err.stack = 'Error: short message\n    at /home/someone/secret/file.ts:1:1';
    const child = createRawSnippet(() => ({
      render: () => {
        throw err;
      },
    }));
    const { container } = render(Layout, { props: { children: child } });
    await screen.findByText('Something went wrong');
    expect(container.textContent).not.toContain('/home/someone');
    expect(container.textContent).not.toContain(' at ');
  });
});
