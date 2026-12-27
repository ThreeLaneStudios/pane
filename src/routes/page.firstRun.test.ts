/**
 * #1305 (`docs/spec/onboarding.md` §6.3A): who sees setup at launch. Mounts the real page.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { settle, press } from '$lib/components/onboardingTestKit';
import { activeChatThreadId } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import Page from './+page.svelte';

const { shouldShow, tourState, session } = vi.hoisted(() => ({
  shouldShow: vi.fn(),
  tourState: vi.fn(),
  session: (id: string) => ({ id, project_id: 'workspace', title: id, origin: 'user', created_at: '2026-01-01T00:00:00Z', last_active_at: '2026-01-01T00:00:00Z' }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any = {}) => {
    if (cmd === 'should_show_onboarding') return shouldShow();
    if (cmd === 'help_tour_state') return tourState();
    if (cmd === 'check_fresh_install') return true;
    if (cmd === 'get_active_session') return session('launch-session');
    if (cmd === 'switch_session') return session(args.sessionId);
    return [];
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));

const TOUR = { status: 'active', session_id: 'tour-session', lesson_id: 'one', lesson_number: 1, lesson_count: 1, list_title: 'Getting started', lessons: [] };

async function mountPage() {
  const page = render(Page);
  await page.findByTestId('app-loaded');
  await settle();
  return page.container;
}

beforeEach(() => {
  shouldShow.mockReset();
  tourState.mockReset().mockResolvedValue(null);
  activeChatThreadId.set(null);
});
afterEach(cleanup);

describe('setup at launch', () => {
  it('an existing install sees no setup screen', async () => {
    shouldShow.mockResolvedValue(false);
    const c = await mountPage();
    expect(c.querySelector('.onboarding-overlay')).toBeNull();
    expect(c.textContent).not.toContain('Welcome to Pane');
    expect(c.querySelector('[data-testid="lesson-bar"]')).toBeNull();
  });

  it('a fresh install sees Welcome', async () => {
    shouldShow.mockResolvedValue(true);
    const c = await mountPage();
    expect(c.textContent).toContain('Welcome to Pane');
    expect(c.textContent).toContain('Start fresh');
  });
});

describe('a cut-off setup that cannot be finished', () => {
  it('shows the error. Try again opens the finished tour', async () => {
    shouldShow.mockRejectedValueOnce('The session could not be made').mockResolvedValue(false);
    const c = await mountPage();
    expect(c.querySelector('[role="alertdialog"]')?.textContent).toContain('The session could not be made');
    tourState.mockResolvedValue(TOUR);
    await press(c, 'Try again');
    expect(c.querySelector('[role="alertdialog"]')).toBeNull();
    expect(get(activeChatThreadId)).toBe('tour-session');
    expect(get(canvasState).view).toBe('getting_started');
  });

  it('keeps the error when Try again fails too', async () => {
    shouldShow.mockRejectedValue('Still broken');
    const c = await mountPage();
    await press(c, 'Try again');
    expect(c.querySelector('[role="alertdialog"]')?.textContent).toContain('Still broken');
    expect(shouldShow).toHaveBeenCalledTimes(2);
  });

  it('Continue goes to the app with no setup screen', async () => {
    shouldShow.mockRejectedValue('Still broken');
    const c = await mountPage();
    await press(c, 'Continue');
    expect(c.querySelector('[role="alertdialog"]')).toBeNull();
    expect(c.querySelector('.onboarding-overlay')).toBeNull();
  });
});
