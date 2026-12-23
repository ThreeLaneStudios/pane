/**
 * backKey.test.ts: #1222 (part of #799), spec `docs/spec/home-views.md` §42.12. One Cmd+[, two Backs: it
 * undoes the newest move, and only the button it would press says so. The page's own branch is pinned in
 * `src/routes/page.cmdBracket-jobSessionBack.test.ts`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import ChatHeader from '$lib/components/ChatHeader.svelte';
import DeskHeader from '$lib/components/DeskHeader.svelte';
import { navigateTo } from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { recordJobSessionEntry } from '$lib/services/jobSessionBack';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, projects } from '$lib/stores/app';
import { backKeyTarget, pressBackKey, startDeskHistory } from './deskHistory';

const S = { home: mkSession('home-1', HOME), job: mkSession('job-1', HOME, { origin: 'schedule' }) };
let be: PlaceBackend;
let stop: () => void;

beforeAll(() => {
  forwardWindowEvents();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
});
beforeEach(async () => {
  be = makePlaceBackend();
  be.projects = [mkProject('p-a', 'Alpha')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id };
  h.invoke.mockImplementation(be.invoke);
  projects.set(be.projects);
  canvasState.set({ view: 'home', data: {}, context: {} });
  await openSessionInChat(S.home);
  stop = startDeskHistory();
});
afterEach(async () => {
  stop();
  await settle();
  cleanup();
});

/** Opens the job's session, as a row on Jobs does. */
async function visit() {
  recordJobSessionEntry(get(activeChatThreadId), S.job.id);
  await openSessionInChat(S.job);
}
const titles = async () => {
  await tick();
  return ['chat-band-back', 'desk-band-back'].map((id) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute('title') ?? null);
};

it('#1222 Cmd+[ takes the newest: a visit, then a Desk step; only that button says ⌘[', async () => {
  render(ChatHeader, { props: { showBack: true } });
  render(DeskHeader, { props: {} });
  await pressBackKey();
  expect([get(backKeyTarget), get(canvasState).view], 'nothing to undo').toEqual([null, 'home']);

  await navigateTo({ view: 'kanban', projectId: 'p-a' });
  await navigateTo({ view: 'jobs' });
  expect([get(backKeyTarget), await titles()]).toEqual(['desk', ['Back', 'Back (⌘[)']]);
  await visit();
  expect([get(backKeyTarget), await titles()], 'the visit is newer').toEqual(['job', ['Back (⌘[)', 'Back']]);
  await navigateTo({ view: 'trash' });
  expect([get(backKeyTarget), await titles()], 'then the Desk moved').toEqual(['desk', ['Back', 'Back (⌘[)']]);

  await pressBackKey();
  expect([get(canvasState).view, get(activeChatThreadId)], 'one press, one Back').toEqual(['jobs', S.job.id]);
  expect(get(backKeyTarget), 'the visit is the newest again').toBe('job');
  await pressBackKey();
  expect([get(canvasState).view, get(activeChatThreadId)]).toEqual(['jobs', S.home.id]);
  expect([get(backKeyTarget), await titles()]).toEqual(['desk', ['Back', 'Back (⌘[)']]);
  await pressBackKey();
  expect([get(canvasState).view, get(backKeyTarget)]).toEqual(['kanban', null]);
});

it('on Home only a visit can be undone', async () => {
  await visit();
  expect(get(backKeyTarget)).toBe('job');
  // The session on screen is not a job's: no Back shows, so the key does nothing.
  await openSessionInChat(S.home);
  expect(get(backKeyTarget)).toBeNull();
});
